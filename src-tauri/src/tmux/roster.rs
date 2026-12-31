//! One link per watched host: a control-mode connection to the idle session `_paneline`, kept
//! for as long as the host is watched. A control client sees every session of the tmux server
//! (`list-panes -a`) and can act on any of them, whichever session it is attached to; only pane
//! *output* is limited to its own session. So the link gives, for all agents of a host at once:
//! who is there, who is busy, whose turn ended; and it creates, ends and tags sessions.
//! (Looking at an agent's terminal is a separate connection, see `Manager::connect_with`.)
//!
//! A link never gives up: when the host is unreachable it reports `error` and retries.
use super::client::{self, Conn};
use super::{EventSink, protocol};
use crate::error::{AppError, AppResult};
use crate::lang::{english, tr};
use crate::types::{
    AgentInfo, CardEvent, ConnStatus, ConnTarget, Delivery, EV_CARD, EV_ROSTER, EV_STATE, HostRef,
    LinkStatus, RosterEvent, StateEvent,
};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::sync::{Notify, mpsc, watch};

/// Time between polls of a host.
const POLL: Duration = Duration::from_secs(2);
/// Pauses before trying an unreachable host again.
const RETRY: [Duration; 5] = [
    Duration::from_secs(3),
    Duration::from_secs(5),
    Duration::from_secs(10),
    Duration::from_secs(30),
    Duration::from_secs(60),
];
/// Polls without new output after which a busy agent counts as quiet.
const QUIET_POLLS: u8 = 2;
/// Polls with new output, within one spell, that make the agent count as working (and the
/// spell, once it ends, as a turn). Fewer is a blip and shows nothing: an idle Codex redraws
/// its interface about once a minute, a status line refreshes, a resize causes a repaint.
const TURN_POLLS: u8 = 2;

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

// ---------- busy / turn tracking ----------

struct Track {
    activity: i64,
    /// Polls with new output in the current busy spell.
    changed: u8,
    /// Polls without new output in a row.
    quiet: u8,
    working: bool,
    /// Seen once so far: nothing to compare with yet.
    fresh: bool,
    turn_end: Option<i64>,
}

/// Derives `working` and `turn_end` from how each agent's `activity` moves between polls.
/// It compares polls with each other, never with a clock, so the host's time doesn't matter.
#[derive(Default)]
pub struct Tracker {
    agents: HashMap<String, Track>,
}

impl Tracker {
    pub fn apply(&mut self, agents: &mut [AgentInfo]) {
        self.agents
            .retain(|k, _| agents.iter().any(|a| &a.key == k));
        for a in agents {
            let t = match self.agents.get_mut(&a.key) {
                None => {
                    self.agents.insert(
                        a.key.clone(),
                        Track {
                            activity: a.activity,
                            changed: 0,
                            quiet: 0,
                            working: false,
                            fresh: true,
                            turn_end: None,
                        },
                    );
                    continue;
                }
                Some(t) => t,
            };
            if a.activity != t.activity {
                t.activity = a.activity;
                t.fresh = false;
                t.quiet = 0;
                t.changed = t.changed.saturating_add(1);
                t.working = t.changed >= TURN_POLLS;
            } else {
                t.quiet = t.quiet.saturating_add(1);
                // What it did before we looked: for a program that writes line by line, its
                // last output is when it last said something. A full-screen program redraws
                // itself while idle, so its last output says nothing: no baseline for it.
                if t.fresh {
                    // Quiet when first seen.
                    t.fresh = false;
                    if !a.fullscreen {
                        t.turn_end = Some(a.activity);
                    }
                }
                if t.quiet >= QUIET_POLLS {
                    // A turn ended; or it has settled for the first time since we saw it.
                    if t.working || (t.turn_end.is_none() && !a.fullscreen) {
                        t.turn_end = Some(a.activity);
                    }
                    t.working = false;
                    t.changed = 0;
                }
            }
            a.working = t.working;
            a.turn_end = t.turn_end;
        }
    }
}

// ---------- link ----------

/// Forwards the link connection's state changes to the link task; drops everything else (the
/// layout and output of the idle session are of no interest).
struct LinkSink {
    tx: mpsc::UnboundedSender<StateEvent>,
}

impl EventSink for LinkSink {
    fn emit(&self, event: &str, payload: serde_json::Value) {
        if event == EV_STATE
            && let Ok(e) = serde_json::from_value::<StateEvent>(payload)
        {
            let _ = self.tx.send(e);
        }
    }
}

struct Link {
    host_id: String,
    target: ConnTarget,
    stop: watch::Sender<bool>,
    /// Poll now.
    kick: Notify,
    /// Send the next roster even if it equals the last one (the UI asked again, e.g. after
    /// its page reloaded and lost what it had).
    resend: AtomicBool,
    /// The attached control connection, while there is one.
    conn: Mutex<Option<Arc<Conn>>>,
}

impl Link {
    fn live(&self) -> AppResult<Arc<client::Session>> {
        match lock(&self.conn).as_ref() {
            Some(c) => c.live(),
            None => Err(AppError::NotConnected(format!(
                "host {} (no link right now)",
                self.host_id
            ))),
        }
    }
}

async fn poll(conn: &Conn, tracker: &mut Tracker) -> AppResult<Vec<AgentInfo>> {
    let line = format!(
        "list-panes -a -F {}",
        protocol::quote(&protocol::roster_format())
    );
    let replies = conn.live()?.exec(line).await?;
    let mut agents = protocol::build_roster(&replies[0].lines);
    tracker.apply(&mut agents);
    Ok(agents)
}

fn lossy(line: &[u8]) -> String {
    String::from_utf8_lossy(line)
        .trim_end_matches('\r')
        .to_string()
}

/// Messages agents left with `paneline send`: tmux buffers named `paneline-out-*`, one base64
/// line each. A buffer is deleted once read, readable or not, so nothing is offered twice.
async fn take_cards(conn: &Conn, host_id: &str) -> Vec<CardEvent> {
    let Ok(sess) = conn.live() else {
        return Vec::new();
    };
    let Ok(listing) = sess
        .exec("list-buffers -F '#{buffer_name}'".to_string())
        .await
    else {
        return Vec::new();
    };
    let mut cards = Vec::new();
    for name in listing[0]
        .lines
        .iter()
        .map(|l| lossy(l))
        .filter(|n| protocol::is_outbox_buffer(n))
    {
        let Ok(shown) = sess.exec(format!("show-buffer -b {name}")).await else {
            continue;
        };
        let _ = sess.exec(format!("delete-buffer -b {name}")).await;
        let b64: String = shown[0].lines.iter().map(|l| lossy(l)).collect();
        if let Some(c) = protocol::parse_card(&b64) {
            cards.push(CardEvent {
                host_id: host_id.to_string(),
                id: name[protocol::OUTBOX_PREFIX.len()..].to_string(),
                from: c.from,
                to: c.to,
                source: c.source,
                body: c.body,
            });
        }
    }
    cards
}

/// The prompt the pane is stopped at, if Enter would choose something there.
async fn menu_on(sess: &client::Session, pane: &str) -> AppResult<Option<String>> {
    let shot = sess.exec(format!("capture-pane -p -t {pane}")).await?;
    let screen: Vec<String> = shot[0].lines.iter().map(|l| lossy(l)).collect();
    Ok(protocol::approval_menu(&screen.join("\n")))
}

async fn run_link(link: Arc<Link>, sink: Arc<dyn EventSink>) {
    let mut stop_rx = link.stop.subscribe();
    let mut last: Option<RosterEvent> = None;
    let mut publish = |status: LinkStatus, message: Option<String>, agents: Vec<AgentInfo>| {
        let ev = RosterEvent {
            host_id: link.host_id.clone(),
            status,
            message,
            agents,
        };
        if link.resend.swap(false, Ordering::SeqCst) || last.as_ref() != Some(&ev) {
            if let Ok(v) = serde_json::to_value(&ev) {
                sink.emit(EV_ROSTER, v);
            }
            last = Some(ev);
        }
    };
    publish(LinkStatus::Connecting, None, Vec::new());
    let mut attempt = 0usize;
    loop {
        let (tx, mut rx) = mpsc::unbounded_channel();
        let conn = Arc::new(Conn::new(
            uuid::Uuid::new_v4().to_string(),
            protocol::LINK_SESSION.to_string(),
            false,
            Arc::new(LinkSink { tx }),
        ));
        // The supervisor re-attaches by itself after a drop; it ends (and reports `error` or
        // `disconnected`) when the first attempt fails or tmux closes the session.
        tokio::spawn(client::supervise(
            conn.clone(),
            link.target.clone(),
            client::ConnMap::default(),
        ));
        let mut tracker = Tracker::default();
        let mut connected = false;
        let mut tick = tokio::time::interval(POLL);
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        let ended: Option<String> = loop {
            let do_poll = tokio::select! {
                ev = rx.recv() => match ev.map(|e| (e.status, e.message)) {
                    None => break None,
                    Some((ConnStatus::Connecting, _)) => false,
                    Some((ConnStatus::Connected, _)) => {
                        connected = true;
                        attempt = 0;
                        // Polls from before the drop say nothing about what happened during it.
                        tracker = Tracker::default();
                        *lock(&link.conn) = Some(conn.clone());
                        tick.reset();
                        true
                    }
                    Some((ConnStatus::Reconnecting, message)) => {
                        connected = false;
                        *lock(&link.conn) = None;
                        publish(LinkStatus::Error, message, Vec::new());
                        false
                    }
                    Some((ConnStatus::Error | ConnStatus::Disconnected, message)) => break message,
                },
                _ = tick.tick(), if connected => true,
                _ = link.kick.notified(), if connected => true,
                _ = client::stopped(&mut stop_rx) => {
                    *lock(&link.conn) = None;
                    conn.stop().await;
                    return;
                }
            };
            if do_poll && let Ok(agents) = poll(&conn, &mut tracker).await {
                publish(LinkStatus::Connected, None, agents);
                for card in take_cards(&conn, &link.host_id).await {
                    if let Ok(v) = serde_json::to_value(&card) {
                        sink.emit(EV_CARD, v);
                    }
                }
            }
        };
        *lock(&link.conn) = None;
        publish(LinkStatus::Error, ended, Vec::new());
        let delay = RETRY[attempt.min(RETRY.len() - 1)];
        attempt += 1;
        tokio::select! {
            _ = tokio::time::sleep(delay) => {}
            _ = link.kick.notified() => {} // "retry now" from the UI
            _ = client::stopped(&mut stop_rx) => return,
        }
    }
}

// ---------- public API ----------

pub struct Roster {
    sink: Arc<dyn EventSink>,
    links: Mutex<HashMap<String, Arc<Link>>>,
}

impl Roster {
    pub fn new(sink: Arc<dyn EventSink>) -> Self {
        Self {
            sink,
            links: Mutex::new(HashMap::new()),
        }
    }

    /// The hosts to keep a link to; replaces the previous set. Links to hosts that are no
    /// longer listed (or whose target changed) are closed. Each link emits `EV_ROSTER`; a link
    /// that was already there emits its roster again.
    /// Must be called from within the tokio runtime.
    pub fn watch(&self, hosts: Vec<HostRef>) -> AppResult<()> {
        for h in &hosts {
            if h.id.is_empty() {
                return Err(AppError::Invalid("empty host id".into()));
            }
            crate::ssh::validate(&h.target)?;
        }
        let mut links = lock(&self.links);
        links.retain(|id, link| {
            let keep = hosts.iter().any(|h| &h.id == id && h.target == link.target);
            if keep {
                // Watched again: report where it stands, whether or not anything changed.
                link.resend.store(true, Ordering::SeqCst);
                link.kick.notify_one();
            } else {
                link.stop.send_replace(true);
            }
            keep
        });
        for h in hosts {
            if links.contains_key(&h.id) {
                continue;
            }
            let link = Arc::new(Link {
                host_id: h.id.clone(),
                target: h.target,
                stop: watch::channel(false).0,
                kick: Notify::new(),
                resend: AtomicBool::new(false),
                conn: Mutex::new(None),
            });
            links.insert(h.id, link.clone());
            tokio::spawn(run_link(link, self.sink.clone()));
        }
        Ok(())
    }

    /// Close every link (the app is quitting) and wait until they have detached.
    pub async fn shutdown(&self) {
        let links: Vec<Arc<Link>> = lock(&self.links).drain().map(|(_, l)| l).collect();
        let mut stops = tokio::task::JoinSet::new();
        for link in links {
            link.stop.send_replace(true);
            if let Some(conn) = lock(&link.conn).clone() {
                stops.spawn(async move { conn.stop().await });
            }
        }
        while stops.join_next().await.is_some() {}
    }

    fn link(&self, host_id: &str) -> AppResult<Arc<Link>> {
        lock(&self.links)
            .get(host_id)
            .cloned()
            .ok_or_else(|| AppError::NotConnected(format!("host {host_id} (not watched)")))
    }

    /// Poll a host now instead of at the next tick; for a host that is unreachable, retry now.
    /// Nothing happens for a host that is not watched.
    pub fn refresh(&self, host_id: &str) {
        if let Ok(l) = self.link(host_id) {
            l.kick.notify_one();
        }
    }

    /// New detached session `name`, started in `cwd` (`~/…` and empty mean the home directory),
    /// then `command` typed into its shell and entered. Fails when a session or session group
    /// of that name exists.
    pub async fn create_agent(
        &self,
        host_id: &str,
        name: &str,
        cwd: Option<&str>,
        command: Option<&str>,
    ) -> AppResult<()> {
        if !protocol::is_valid_session(name) || name.starts_with('_') {
            return Err(AppError::Invalid(if english() {
                format!(
                    "the name {name:?} can't be used: letters, digits, '-', '.', '_' only, not starting with '-' or '_'"
                )
            } else {
                format!(
                    "名字 {name:?} 不可用：只能用字母、数字、'-'、'.'、'_'，且不能以 '-' 或 '_' 开头"
                )
            }));
        }
        let command = command.map(str::trim).filter(|c| !c.is_empty());
        if command.is_some_and(|c| c.chars().any(char::is_control)) {
            return Err(AppError::Invalid(
                tr(
                    "启动命令里有控制字符",
                    "the command contains a control character",
                )
                .into(),
            ));
        }
        let cwd = cwd.unwrap_or("").trim();
        protocol::start_dir_arg(cwd).map_err(AppError::Invalid)?; // validate before any round trip
        let link = self.link(host_id)?;
        let sess = link.live()?;

        let names = sess
            .exec(format!(
                "list-sessions -F {}",
                protocol::quote(&format!(
                    "#{{session_name}}{}#{{session_group}}",
                    protocol::SEP
                ))
            ))
            .await?;
        let taken = names[0].lines.iter().any(|l| {
            String::from_utf8_lossy(l)
                .split(protocol::SEP)
                .any(|f| f == name)
        });
        if taken {
            return Err(AppError::Invalid(if english() {
                format!("a session named {name:?} already exists on this host")
            } else {
                format!("这台主机上已有名为 {name:?} 的会话")
            }));
        }

        // `~` is resolved here, against the tmux server's HOME: tmux itself resolves a relative
        // `-c` against the client's directory, which is only the home directory over ssh.
        let home = sess
            .exec("show-environment -g HOME".to_string())
            .await
            .ok()
            .and_then(|r| r[0].lines.first().cloned())
            .and_then(|l| {
                String::from_utf8_lossy(&l)
                    .strip_prefix("HOME=")
                    .map(str::to_string)
            })
            .filter(|h| h.starts_with('/'));
        let dir = match (cwd, home.as_deref()) {
            ("" | "~" | "~/", Some(h)) => h.to_string(),
            (d, Some(h)) if d.starts_with("~/") => {
                format!("{}/{}", h.trim_end_matches('/'), &d[2..])
            }
            (d, _) => d.to_string(),
        };
        let mut cmd = format!("new-session -d -s {name}");
        if let Some(arg) = protocol::start_dir_arg(&dir).map_err(AppError::Invalid)? {
            cmd.push_str(" -c ");
            cmd.push_str(&arg);
        }
        sess.exec(cmd).await?;
        if let Some(c) = command {
            sess.exec_all(vec![
                format!("send-keys -t ={name}: -l -- {}", protocol::quote(c)),
                format!("send-keys -t ={name}: Enter"),
            ])
            .await?;
        }
        link.kick.notify_one();
        Ok(())
    }

    /// End tmux sessions (all members of one agent). Their programs are terminated.
    pub async fn kill_agent(&self, host_id: &str, sessions: &[String]) -> AppResult<()> {
        check_sessions(sessions)?;
        let link = self.link(host_id)?;
        let sess = link.live()?;
        let mut first_err = None;
        for s in sessions {
            if let Err(e) = sess.exec(format!("kill-session -t ={s}")).await {
                first_err.get_or_insert(e);
            }
        }
        link.kick.notify_one();
        first_err.map_or(Ok(()), Err)
    }

    /// Write the friend id on an agent's sessions (`@paneline_id`), so the agent is recognised
    /// after its session is renamed.
    pub async fn tag_agent(&self, host_id: &str, sessions: &[String], aid: &str) -> AppResult<()> {
        check_sessions(sessions)?;
        if !protocol::is_agent_id(aid) {
            return Err(AppError::Invalid(format!("bad agent id: {aid:?}")));
        }
        let link = self.link(host_id)?;
        let sess = link.live()?;
        sess.exec_all(
            sessions
                .iter()
                .map(|s| format!("set-option -t ={s}: @paneline_id {aid}"))
                .collect(),
        )
        .await?;
        link.kick.notify_one();
        Ok(())
    }
}

impl Roster {
    /// Forward `text` to an agent: paste it into the active pane of `session` and press Enter,
    /// as if typed there. Refused (nothing is sent) when the pane runs a shell, is in copy
    /// mode, or is stopped at a prompt where Enter would choose something: see `Delivery`.
    pub async fn deliver(&self, host_id: &str, session: &str, text: &str) -> AppResult<Delivery> {
        check_sessions(std::slice::from_ref(&session.to_string()))?;
        let text = text.trim_end();
        if text.trim().is_empty() {
            return Err(AppError::Invalid(
                tr("没有可发送的内容", "there is nothing to send").into(),
            ));
        }
        let sess = self.link(host_id)?.live()?;
        let fmt = ["#{pane_id}", "#{pane_in_mode}", "#{pane_current_command}"]
            .join(&protocol::SEP.to_string());
        let reply = sess
            .exec(format!(
                "display-message -p -t ={session}: {}",
                protocol::quote(&fmt)
            ))
            .await?;
        let line = reply[0].lines.first().map(|l| lossy(l)).unwrap_or_default();
        let f: Vec<&str> = line.splitn(3, protocol::SEP).collect();
        if f.len() != 3 || !protocol::is_pane_id(f[0]) {
            return Err(AppError::Tmux(format!(
                "unexpected reply from tmux: {line:?}"
            )));
        }
        let (pane, in_mode, command) = (f[0], f[1] == "1", f[2]);
        if protocol::is_shell(command) {
            return Ok(Delivery::Shell {
                command: command.to_string(),
            });
        }
        if in_mode {
            return Ok(Delivery::CopyMode);
        }
        if let Some(excerpt) = menu_on(&sess, pane).await? {
            return Ok(Delivery::WaitingApproval { excerpt });
        }
        let buffer = format!("paneline-{}", uuid::Uuid::new_v4().simple());
        let pasted = sess
            .exec_all(protocol::paste_commands(
                pane,
                text,
                &buffer,
                super::PASTE_CHUNK,
            ))
            .await;
        if pasted.is_err() {
            // paste-buffer -d deletes only on success; don't leave the text on the server.
            let _ = sess.exec(format!("delete-buffer -b {buffer}")).await;
        }
        pasted?;
        tokio::time::sleep(super::SUBMIT_GAP).await;
        // A prompt that came up in the meantime must not get the Enter.
        if let Some(excerpt) = menu_on(&sess, pane).await? {
            return Ok(Delivery::WaitingApproval { excerpt });
        }
        sess.exec_all(protocol::send_keys_commands(pane, b"\r", 16))
            .await?;
        Ok(Delivery::Delivered)
    }

    /// Tell agents on a host whom they can write to: `paneline who` prints this list.
    pub async fn publish_friends(&self, host_id: &str, names: &[String]) -> AppResult<()> {
        let list = names.join(", ");
        if list.chars().any(char::is_control) {
            return Err(AppError::Invalid(
                "a name contains a control character".into(),
            ));
        }
        let sess = self.link(host_id)?.live()?;
        sess.exec(format!(
            "set-option -s @paneline_friends {}",
            protocol::quote(&list)
        ))
        .await
        .map(|_| ())
    }
}

fn check_sessions(sessions: &[String]) -> AppResult<()> {
    if sessions.is_empty() {
        return Err(AppError::Invalid("no session given".into()));
    }
    match sessions
        .iter()
        .find(|s| !protocol::is_valid_session(s) || s.as_str() == protocol::LINK_SESSION)
    {
        Some(bad) => Err(AppError::Invalid(format!("bad session name: {bad:?}"))),
        None => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn agent(key: &str, activity: i64) -> AgentInfo {
        AgentInfo {
            key: key.into(),
            sessions: vec![key.into()],
            aid: None,
            attached: 0,
            created: 0,
            activity,
            working: false,
            turn_end: None,
            bell: false,
            fullscreen: false,
            pane_id: "%0".into(),
            command: "claude".into(),
            cwd: "/".into(),
            title: String::new(),
            windows: 1,
        }
    }

    /// Feed one agent's activity poll by poll; returns (working, turn_end) after each.
    fn run(activities: &[i64]) -> Vec<(bool, Option<i64>)> {
        let mut t = Tracker::default();
        activities
            .iter()
            .map(|&a| {
                let mut v = [agent("a", a)];
                t.apply(&mut v);
                (v[0].working, v[0].turn_end)
            })
            .collect()
    }

    #[test]
    fn quiet_when_first_seen() {
        // Nothing is known at the first poll; quiet at the second: its last turn ended at 100.
        assert_eq!(
            run(&[100, 100, 100]),
            [(false, None), (false, Some(100)), (false, Some(100))]
        );
    }

    #[test]
    fn a_turn_ends_when_output_stops() {
        let r = run(&[100, 100, 102, 104, 106, 106, 106, 106]);
        assert_eq!(r[1], (false, Some(100)));
        assert_eq!(r[2], (false, Some(100))); // one poll with output could be a blip
        assert_eq!(r[3], (true, Some(100))); // two: it is working
        assert_eq!(r[4], (true, Some(100)));
        assert_eq!(r[5], (true, Some(100))); // one quiet poll is not the end yet
        assert_eq!(r[6], (false, Some(106))); // two are
        assert_eq!(r[7], (false, Some(106)));
    }

    #[test]
    fn a_blip_shows_nothing() {
        // One poll with new output, then quiet (an idle Codex redrawing itself once a minute,
        // a status line, a repaint after a resize): never working, no turn.
        let r = run(&[100, 100, 130, 130, 130, 130, 190, 190, 190]);
        assert!(r.iter().all(|x| !x.0), "{r:?}");
        assert!(r[1..].iter().all(|x| x.1 == Some(100)), "{r:?}");
    }

    #[test]
    fn sparse_output_is_one_turn() {
        // Output every other poll: one spell; working from its second poll with output.
        let r = run(&[100, 100, 102, 102, 106, 106, 106]);
        assert!(!r[2].0 && !r[3].0 && r[4].0 && r[5].0);
        assert_eq!(r[6], (false, Some(106)));
    }

    #[test]
    fn busy_when_first_seen() {
        let r = run(&[100, 102, 104, 104, 104]);
        assert_eq!(r[0], (false, None));
        assert_eq!(r[1], (false, None));
        assert_eq!(r[2], (true, None));
        assert_eq!(r[4], (false, Some(104)));
    }

    #[test]
    fn a_blip_when_first_seen_still_gives_a_baseline() {
        // Its shell was still starting up: once it settles, that is where it stands.
        let r = run(&[100, 102, 102, 102, 102]);
        assert_eq!(r[1], (false, None));
        assert_eq!(r[3], (false, Some(102)));
        assert_eq!(r[4], (false, Some(102)));
    }

    #[test]
    fn a_fullscreen_program_has_no_baseline() {
        // Codex idles on the alternate screen and redraws about once a minute: when first
        // seen, its last output is no sign of a turn. A turn seen live still counts.
        let mut t = Tracker::default();
        let mut seen = Vec::new();
        for a in [100, 100, 100, 160, 160, 160, 200, 202, 204, 204, 204] {
            let mut v = [agent("codex", a)];
            v[0].fullscreen = true;
            t.apply(&mut v);
            seen.push((v[0].working, v[0].turn_end));
        }
        assert!(seen[..7].iter().all(|x| *x == (false, None)), "{seen:?}");
        assert_eq!(seen[7], (true, None));
        assert_eq!(seen[10], (false, Some(204)));
    }

    #[test]
    fn gone_agents_are_forgotten() {
        let mut t = Tracker::default();
        let mut v = [agent("a", 1), agent("b", 1)];
        t.apply(&mut v);
        t.apply(&mut v[..1]);
        assert_eq!(t.agents.len(), 1);
    }

    #[test]
    fn session_names_are_checked() {
        assert!(check_sessions(&["songbook-54".into()]).is_ok());
        assert!(check_sessions(&[]).is_err());
        assert!(check_sessions(&["a b".into()]).is_err());
        assert!(check_sessions(&["_paneline".into()]).is_err());
    }
}
