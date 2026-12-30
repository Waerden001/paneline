//! tmux control-mode client. One long-lived `ssh <target> -- tmux -C attach-session -E -t <id>`
//! process per connection; all panes/windows of that session are multiplexed over it.
//!
//! OWNER: agent "tmux". Public signatures of `Manager` are the contract; keep them.
//!
//! Structure: `Manager` keeps an `Arc<Mutex<HashMap<conn id, Conn>>>`. Each `Conn` has a
//! supervisor task (`client::supervise`) that runs one `Session` per ssh process and reconnects
//! with backoff. A session = writer task (command queue -> stdin) + reader loop (stdout ->
//! replies / notifications / events) + layout debouncer. See `client.rs` for the event-ordering
//! guarantees the UI can rely on.
use crate::error::{AppError, AppResult};
use crate::types::{ConnTarget, TmuxAction};
use friends::{Peer, Preview};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};

mod client;
pub mod friends;
mod guard;
pub mod protocol;
pub mod sessions; // list / kill sessions over a one-off ssh call // control-mode line parser (%begin/%end/%error, %output, notifications)

/// Session name used when the user doesn't pick one.
pub const DEFAULT_SESSION: &str = "paneline";

/// Bytes of pasted text per `set-buffer` command (each byte may become 4 characters).
const PASTE_CHUNK: usize = 4096;
/// Gap between delivering composed text and the submitting Enter. Sent in the same burst, a
/// TUI such as Claude Code reads text+CR as one paste and inserts a newline instead of
/// submitting; a short pause makes the CR arrive as its own keypress.
const SUBMIT_GAP: std::time::Duration = std::time::Duration::from_millis(150);

/// Abstraction over "emit an event to the UI" so the manager is testable without Tauri.
pub trait EventSink: Send + Sync + 'static {
    fn emit(&self, event: &str, payload: serde_json::Value);
}

pub struct Manager {
    sink: Arc<dyn EventSink>,
    conns: client::ConnMap,
}

fn check_pane(pane_id: &str) -> AppResult<()> {
    if protocol::is_pane_id(pane_id) {
        Ok(())
    } else {
        Err(AppError::Invalid(format!("bad pane id: {pane_id:?}")))
    }
}

fn check_window(window_id: &str) -> AppResult<()> {
    if protocol::is_window_id(window_id) {
        Ok(())
    } else {
        Err(AppError::Invalid(format!("bad window id: {window_id:?}")))
    }
}

impl Manager {
    pub fn new(sink: Arc<dyn EventSink>) -> Self {
        Self {
            sink,
            conns: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    fn conn(&self, conn_id: &str) -> AppResult<Arc<client::Conn>> {
        let map = self.conns.lock().unwrap_or_else(|e| e.into_inner());
        map.get(conn_id)
            .cloned()
            .ok_or_else(|| AppError::NotConnected(conn_id.into()))
    }

    /// Attach to an existing tmux session `session` on `target`. Returns a new conn id.
    /// Emits EV_STATE (connecting -> connected), EV_LAYOUT, EV_RESTORE for every pane,
    /// then EV_OUTPUT as output arrives. Reconnects automatically (with backoff) if the
    /// ssh process dies unexpectedly, until `disconnect`.
    pub async fn connect(&self, target: ConnTarget, session: String) -> AppResult<String> {
        if !protocol::is_valid_session(&session) {
            return Err(AppError::Invalid(format!(
                "bad session name {session:?} (letters, digits, '-', '_', '.')"
            )));
        }
        crate::ssh::target_args(&target)?; // validate before returning an id
        let id = uuid::Uuid::new_v4().to_string();
        self.start(id, target, session, None)
    }

    pub fn open_friend(&self, target: ConnTarget, peer: Peer) -> AppResult<String> {
        friends::validate(&peer)?;
        crate::ssh::target_args(&target)?;
        self.start(
            uuid::Uuid::new_v4().to_string(),
            target,
            peer.session.clone(),
            Some(peer),
        )
    }
    fn start(
        &self,
        id: String,
        target: ConnTarget,
        session: String,
        peer: Option<Peer>,
    ) -> AppResult<String> {
        let mut conn = client::Conn::new(id.clone(), session, self.sink.clone());
        conn.peer = peer;
        let conn = Arc::new(conn);
        self.conns
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(id.clone(), conn.clone());
        tokio::spawn(client::supervise(conn, target, self.conns.clone()));
        Ok(id)
    }

    /// Detach (tmux session keeps running on the server) and stop reconnecting.
    pub async fn disconnect(&self, conn_id: &str) -> AppResult<()> {
        self.conn(conn_id)?.stop().await;
        Ok(())
    }

    /// Send composed text to a pane.
    /// `bracketed` = deliver as a paste: via a tmux buffer and `paste-buffer -p`, so tmux
    /// adds bracketed-paste markers only when the pane's program enabled them (the UI
    /// can't know after a restore). Otherwise the text is typed as keys (`send-keys -H`).
    /// `submit`: press Enter (CR) afterwards, as a separate keypress after `SUBMIT_GAP`.
    pub async fn send_input(
        &self,
        conn_id: &str,
        pane_id: &str,
        text: &str,
        bracketed: bool,
        submit: bool,
    ) -> AppResult<()> {
        check_pane(pane_id)?;
        let conn = self.conn(conn_id)?;
        let _writer = conn.input.lock().await;
        let s = conn.live()?;
        if let Some(peer) = &conn.peer {
            guard::validate_text(text).map_err(|e| AppError::Invalid(e.into()))?;
            friends::check_composer(&s, peer, pane_id, bracketed).await?;
            s.invalidate_reviews();
        }
        Self::deliver(&s, pane_id, text, bracketed, submit, None).await
    }

    /// Return only a hint, not the contents of background terminals.
    pub async fn needs_review(&self, conn_id: &str) -> AppResult<bool> {
        let conn = self.conn(conn_id)?;
        let peer = conn
            .peer
            .as_ref()
            .ok_or_else(|| AppError::Invalid(friends::STALE.into()))?;
        let live = conn.live()?;
        let screen = friends::screen(&live, &peer.pane_id).await?;
        Ok(guard::needs_review(&screen))
    }

    pub async fn preview(&self, conn_id: &str) -> AppResult<Preview> {
        let conn = self.conn(conn_id)?;
        let peer = conn
            .peer
            .as_ref()
            .ok_or_else(|| AppError::Invalid(friends::STALE.into()))?;
        let _writer = conn.input.lock().await;
        let s = conn.live()?;
        let mut preview = friends::preview(&s, peer).await?;
        if preview.problem.is_none() {
            preview.token = s.offer(&preview.screen)
        }
        Ok(preview)
    }

    // Explicit human confirmation is paired with a particular live target snapshot.
    // Never retry an uncertain write, even if the connection recovered.
    pub async fn forward(
        &self,
        conn_id: &str,
        text: &str,
        token: &str,
        screen: &str,
    ) -> AppResult<()> {
        guard::validate_text(text).map_err(|e| AppError::Invalid(e.into()))?;
        let conn = self.conn(conn_id)?;
        let peer = conn
            .peer
            .as_ref()
            .ok_or_else(|| AppError::Invalid(friends::STALE.into()))?;
        let _writer = conn.input.lock().await;
        let s = conn.live()?;
        s.claim(token, screen)?;
        friends::require_same_screen(&s, peer, screen).await?;
        Self::deliver(&s, &peer.pane_id, text, true, true, Some((peer, screen))).await
    }

    async fn deliver(
        s: &client::Session,
        pane_id: &str,
        text: &str,
        bracketed: bool,
        submit: bool,
        forward: Option<(&Peer, &str)>,
    ) -> AppResult<()> {
        let uncertain = |e: AppError| AppError::Tmux(format!("结果未知，请核对目标终端。{e}"));
        if !text.is_empty() {
            if bracketed {
                let buf = format!("paneline-{}", uuid::Uuid::new_v4().simple());
                let mut steps = protocol::paste_commands(pane_id, text, &buf, PASTE_CHUNK);
                let paste = steps
                    .pop()
                    .ok_or_else(|| AppError::Invalid("空文稿".into()))?;
                // Do not paste a partially populated buffer when any chunk failed.
                let result = async {
                    s.exec_all(steps).await?;
                    if let Some((peer, screen)) = forward {
                        friends::require_same_screen(s, peer, screen).await?;
                    }
                    s.exec(paste).await.map_err(uncertain)?;
                    Ok::<(), AppError>(())
                }
                .await;
                if result.is_err() {
                    let _ = s.exec(format!("delete-buffer -b {buf}")).await;
                }
                result?;
            } else {
                s.exec_all(protocol::send_keys_commands(pane_id, text.as_bytes(), 1024))
                    .await?;
            }
            if submit {
                tokio::time::sleep(SUBMIT_GAP).await;
            }
        }
        if submit {
            if let Some((peer, _)) = forward {
                friends::after_paste(s, peer).await.map_err(uncertain)?;
            }
            // Keep the same Session Arc: a reconnect cannot swallow the final Enter.
            s.exec_all(protocol::send_keys_commands(pane_id, b"\r", 1024))
                .await
                .map_err(uncertain)?;
        }
        Ok(())
    }

    /// Raw keystroke data exactly as xterm.js `onData` produced it (may contain escapes).
    pub async fn send_raw(&self, conn_id: &str, pane_id: &str, data: &str) -> AppResult<()> {
        check_pane(pane_id)?;
        let conn = self.conn(conn_id)?;
        let _writer = conn.input.lock().await;
        let s = conn.live()?;
        if let Some(peer) = &conn.peer {
            friends::verify(&s, peer, pane_id, false).await?;
            s.invalidate_reviews();
        }
        s.exec_all(protocol::send_keys_commands(pane_id, data.as_bytes(), 1024))
            .await
    }

    /// Client size in cells (`refresh-client -C cols,rows`).
    pub async fn resize(&self, conn_id: &str, cols: u16, rows: u16) -> AppResult<()> {
        if !(1..=10000).contains(&cols) || !(1..=10000).contains(&rows) {
            return Err(AppError::Invalid(format!("bad size {cols}x{rows}")));
        }
        self.conn(conn_id)?.resize(cols, rows).await
    }

    pub async fn action(&self, conn_id: &str, action: TmuxAction) -> AppResult<()> {
        let cmd = match &action {
            TmuxAction::NewWindow => "new-window".to_string(),
            TmuxAction::SelectWindow { window_id } => {
                check_window(window_id)?;
                format!("select-window -t {window_id}")
            }
            TmuxAction::SelectPane { pane_id } => {
                check_pane(pane_id)?;
                format!("select-pane -t {pane_id}")
            }
            TmuxAction::KillWindow { window_id } => {
                check_window(window_id)?;
                format!("kill-window -t {window_id}")
            }
            TmuxAction::RenameWindow { window_id, name } => {
                check_window(window_id)?;
                let arg = protocol::window_name_arg(name).ok_or_else(|| {
                    AppError::Invalid(
                        "window name must be non-empty, without control characters".into(),
                    )
                })?;
                format!("rename-window -t {window_id} -- {arg}") // `--`: a name like "-t@0" is not flags
            }
        };
        let sess = self.conn(conn_id)?.live()?;
        let r = sess.exec(cmd).await;
        sess.kick_layout(); // not every action produces a notification for our own client
        r.map(|_| ())
    }

    /// Re-capture a pane and emit EV_RESTORE.
    pub async fn request_restore(&self, conn_id: &str, pane_id: &str) -> AppResult<()> {
        check_pane(pane_id)?;
        self.conn(conn_id)?.restore(pane_id).await
    }
}
