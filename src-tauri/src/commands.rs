//! Thin #[tauri::command] layer. OWNER: architect.
use crate::error::AppResult;
use crate::ssh;
use crate::state::AppState;
use crate::types::*;
use tauri::State;

#[tauri::command]
pub async fn list_hosts(state: State<'_, AppState>) -> AppResult<Vec<HostEntry>> {
    let mut out = match ssh::default_config_path() {
        Some(p) if p.exists() => ssh::list_config_hosts(&p)?,
        _ => vec![],
    };
    for s in state.store.list()? {
        out.push(HostEntry {
            id: s.id,
            name: s.name,
            source: HostSource::Saved,
            target: s.target,
        });
    }
    // This machine's own tmux, last: most agents live on servers. Not on Windows, which has
    // neither `sh` nor tmux outside WSL.
    #[cfg(unix)]
    out.push(HostEntry {
        id: LOCAL_HOST_ID.into(),
        name: crate::lang::tr("本机", "This computer").into(),
        source: HostSource::Local,
        target: ConnTarget::Local { tmux_socket: None },
    });
    Ok(out)
}

#[tauri::command]
pub async fn resolve_host(target: ConnTarget) -> AppResult<HostDetails> {
    ssh::resolve(&target).await
}

#[tauri::command]
pub fn parse_ssh_command(cmdline: String) -> AppResult<ConnTarget> {
    ssh::parse_ssh_command(&cmdline)
}

#[tauri::command]
pub fn save_connection(
    state: State<'_, AppState>,
    conn: SavedConnection,
) -> AppResult<SavedConnection> {
    state.store.save(conn)
}

#[tauri::command]
pub fn delete_connection(state: State<'_, AppState>, id: String) -> AppResult<()> {
    state.store.delete(&id)
}

#[tauri::command]
pub async fn test_connection(target: ConnTarget) -> AppResult<TestResult> {
    ssh::test_connection(&target).await
}

#[tauri::command]
pub async fn connect(
    state: State<'_, AppState>,
    target: ConnTarget,
    session: Option<String>,
    attach_only: Option<bool>,
) -> AppResult<String> {
    let session = session
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| crate::tmux::DEFAULT_SESSION.into());
    state
        .tmux
        .connect_with(target, session, attach_only.unwrap_or(false))
        .await
}

// ---------- roster ----------

/// The hosts to keep a link to (replaces the previous set). Each link emits `pl://roster`.
#[tauri::command]
pub async fn watch_hosts(state: State<'_, AppState>, hosts: Vec<HostRef>) -> AppResult<()> {
    state.roster.watch(hosts)
}

#[tauri::command]
pub async fn refresh_roster(state: State<'_, AppState>, host_id: String) -> AppResult<()> {
    state.roster.refresh(&host_id);
    Ok(())
}

#[tauri::command]
pub async fn create_agent(
    state: State<'_, AppState>,
    host_id: String,
    name: String,
    cwd: Option<String>,
    command: Option<String>,
) -> AppResult<()> {
    state
        .roster
        .create_agent(&host_id, &name, cwd.as_deref(), command.as_deref())
        .await
}

#[tauri::command]
pub async fn kill_agent(
    state: State<'_, AppState>,
    host_id: String,
    sessions: Vec<String>,
) -> AppResult<()> {
    state.roster.kill_agent(&host_id, &sessions).await
}

#[tauri::command]
pub async fn tag_agent(
    state: State<'_, AppState>,
    host_id: String,
    sessions: Vec<String>,
    aid: String,
) -> AppResult<()> {
    state.roster.tag_agent(&host_id, &sessions, &aid).await
}

// ---------- address book ----------

fn unix_now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs() as i64)
}

#[tauri::command]
pub fn get_book(state: State<'_, AppState>) -> AppResult<Book> {
    state.book.get()
}

#[tauri::command]
pub fn add_friends(state: State<'_, AppState>, items: Vec<NewFriend>) -> AppResult<Book> {
    state.book.add_friends(items, unix_now())
}

#[tauri::command]
pub fn update_friend(
    state: State<'_, AppState>,
    id: String,
    patch: FriendPatch,
) -> AppResult<Book> {
    state.book.update_friend(&id, patch)
}

#[tauri::command]
pub fn remove_friend(state: State<'_, AppState>, id: String) -> AppResult<Book> {
    state.book.remove_friend(&id)
}

#[tauri::command]
pub fn save_group(
    state: State<'_, AppState>,
    id: Option<String>,
    name: String,
    members: Vec<String>,
) -> AppResult<Book> {
    state.book.save_group(id.as_deref(), &name, members)
}

#[tauri::command]
pub fn delete_group(state: State<'_, AppState>, id: String) -> AppResult<Book> {
    state.book.delete_group(&id)
}

/// Times are Unix seconds; fractions (JavaScript's `Date.now() / 1000`) are dropped.
#[tauri::command]
pub fn mark_seen(
    state: State<'_, AppState>,
    seen: std::collections::HashMap<String, f64>,
) -> AppResult<()> {
    state
        .book
        .mark_seen(seen.into_iter().map(|(k, v)| (k, v as i64)).collect())
}

#[tauri::command]
pub fn get_drafts(
    state: State<'_, AppState>,
) -> AppResult<std::collections::HashMap<String, String>> {
    state.book.drafts()
}

#[tauri::command]
pub fn set_draft(state: State<'_, AppState>, friend_id: String, text: String) -> AppResult<()> {
    state.book.set_draft(&friend_id, &text)
}

#[tauri::command]
pub async fn disconnect(state: State<'_, AppState>, conn_id: String) -> AppResult<()> {
    state.tmux.disconnect(&conn_id).await
}

#[tauri::command]
pub async fn send_input(
    state: State<'_, AppState>,
    conn_id: String,
    pane_id: String,
    text: String,
    bracketed: bool,
    submit: bool,
) -> AppResult<()> {
    state
        .tmux
        .send_input(&conn_id, &pane_id, &text, bracketed, submit)
        .await
}

#[tauri::command]
pub async fn send_raw(
    state: State<'_, AppState>,
    conn_id: String,
    pane_id: String,
    data: String,
) -> AppResult<()> {
    state.tmux.send_raw(&conn_id, &pane_id, &data).await
}

#[tauri::command]
pub async fn resize(
    state: State<'_, AppState>,
    conn_id: String,
    cols: u16,
    rows: u16,
) -> AppResult<()> {
    state.tmux.resize(&conn_id, cols, rows).await
}

#[tauri::command]
pub async fn tmux_action(
    state: State<'_, AppState>,
    conn_id: String,
    action: TmuxAction,
) -> AppResult<()> {
    state.tmux.action(&conn_id, action).await
}

#[tauri::command]
pub async fn request_restore(
    state: State<'_, AppState>,
    conn_id: String,
    pane_id: String,
) -> AppResult<()> {
    state.tmux.request_restore(&conn_id, &pane_id).await
}

#[tauri::command]
pub async fn list_sessions(target: ConnTarget) -> AppResult<Vec<SessionInfo>> {
    crate::tmux::sessions::list(&target).await
}

#[tauri::command]
pub async fn kill_session(target: ConnTarget, name: String) -> AppResult<()> {
    crate::tmux::sessions::kill(&target, &name).await
}

#[tauri::command]
pub fn get_settings(state: State<'_, AppState>) -> AppResult<crate::settings::Settings> {
    state.settings.get()
}

/// Hide or unhide a host in the sidebar. Returns the updated settings.
#[tauri::command]
pub fn set_host_hidden(
    state: State<'_, AppState>,
    id: String,
    hidden: bool,
) -> AppResult<crate::settings::Settings> {
    state
        .settings
        .update(|s| crate::settings::set_hidden(s, &id, hidden))
}

/// Mute or unmute a host's notifications (bell / OSC 9 / 777). Returns the updated settings.
#[tauri::command]
pub fn set_host_muted(
    state: State<'_, AppState>,
    id: String,
    muted: bool,
) -> AppResult<crate::settings::Settings> {
    state
        .settings
        .update(|s| crate::settings::set_muted(s, &id, muted))
}

/// Remember that a host connected / listed sessions successfully. Returns the updated settings.
#[tauri::command]
pub fn mark_host_working(
    state: State<'_, AppState>,
    id: String,
) -> AppResult<crate::settings::Settings> {
    state
        .settings
        .update(|s| crate::settings::mark_working(s, &id))
}

/// Pick the terminal colour preset (None = default). Returns the updated settings.
#[tauri::command]
pub fn set_terminal_theme(
    state: State<'_, AppState>,
    id: Option<String>,
) -> AppResult<crate::settings::Settings> {
    if let Some(t) = id.as_ref().filter(|t| !crate::settings::valid_theme_id(t)) {
        return Err(crate::error::AppError::Invalid(format!(
            "bad theme id: {t:?}"
        )));
    }
    state.settings.update(|s| s.terminal_theme = id)
}

/// Post a macOS notification (a background pane rang the bell or sent OSC 9 / 777).
#[tauri::command]
pub fn notify(app: tauri::AppHandle, title: String, body: String) -> AppResult<()> {
    use tauri_plugin_notification::NotificationExt as _;
    let clip = |s: &str, n: usize| s.chars().take(n).collect::<String>();
    app.notification()
        .builder()
        .title(clip(&title, 120))
        .body(clip(&body, 400))
        .show()
        .map_err(|e| crate::error::AppError::Invalid(format!("notification failed: {e}")))
}

/// Dock badge: number of windows waiting for attention (0 clears it).
#[tauri::command]
pub fn set_attention_count(app: tauri::AppHandle, count: u32) -> AppResult<()> {
    use tauri::Manager as _;
    if let Some(w) = app.get_webview_window("main") {
        w.set_badge_count((count > 0).then_some(i64::from(count)))
            .map_err(|e| crate::error::AppError::Invalid(format!("badge failed: {e}")))?;
    }
    Ok(())
}

/// Status line of the menu-bar icon's menu: how many connections are up.
#[tauri::command]
pub fn set_tray_status(tray: State<'_, crate::tray::Tray>, connected: u32, total: u32) {
    tray.set_status(connected, total);
}

/// Pick the terminal font (None = system monospace) and size (None = default). Returns the
/// updated settings.
#[tauri::command]
pub fn set_terminal_font(
    state: State<'_, AppState>,
    font: Option<String>,
    size: Option<u8>,
) -> AppResult<crate::settings::Settings> {
    if let Some(f) = font
        .as_ref()
        .filter(|f| !crate::settings::valid_theme_id(f))
    {
        return Err(crate::error::AppError::Invalid(format!(
            "bad font id: {f:?}"
        )));
    }
    if let Some(n) = size.filter(|n| !crate::settings::FONT_SIZES.contains(n)) {
        return Err(crate::error::AppError::Invalid(format!(
            "font size {n} out of range"
        )));
    }
    state.settings.update(|s| {
        s.terminal_font = font;
        s.terminal_font_size = size;
    })
}

// ---------- forwarding ----------

/// Forward `text` to an agent on a linked host (see `Roster::deliver` for when it is refused).
/// A delivered message is noted in the sent log.
#[tauri::command]
pub async fn deliver(
    state: State<'_, AppState>,
    host_id: String,
    session: String,
    text: String,
    note: SentNote,
) -> AppResult<Delivery> {
    let outcome = state.roster.deliver(&host_id, &session, &text).await?;
    if outcome == Delivery::Delivered {
        // The message is out; a full disk must not turn that into an error.
        let _ = state
            .book
            .log_sent(&note, text.trim_end().chars().count(), unix_now());
    }
    Ok(outcome)
}

/// Names agents on a host can pass to `paneline send` (shown by `paneline who`).
#[tauri::command]
pub async fn publish_friends(
    state: State<'_, AppState>,
    host_id: String,
    names: Vec<String>,
) -> AppResult<()> {
    state.roster.publish_friends(&host_id, &names).await
}

/// The text of a file on a host: `path` absolute, `~/…`, or relative to `cwd`.
#[tauri::command]
pub async fn read_remote_text(target: ConnTarget, cwd: String, path: String) -> AppResult<String> {
    crate::files::read_text(&target, &cwd, &path).await
}

/// Install or update the `paneline` command in `~/.local/bin` on a host.
#[tauri::command]
pub async fn install_cli(target: ConnTarget) -> AppResult<()> {
    crate::files::install_cli(&target, None).await
}

#[tauri::command]
pub async fn cli_installed(target: ConnTarget) -> AppResult<bool> {
    crate::files::cli_installed(&target).await
}

/// Interface language: "zh", "en", or None for the default (Chinese). The backend's own texts
/// (validation errors, the tray menu, the local host's name) follow it. Returns the settings.
#[tauri::command]
pub fn set_language(
    state: State<'_, AppState>,
    tray: State<'_, crate::tray::Tray>,
    language: Option<String>,
) -> AppResult<crate::settings::Settings> {
    if let Some(l) = language.as_ref().filter(|l| !crate::lang::valid(l)) {
        return Err(crate::error::AppError::Invalid(format!(
            "bad language: {l:?}"
        )));
    }
    let s = state.settings.update(|s| s.language = language)?;
    crate::lang::set(s.language.as_deref());
    tray.relabel();
    Ok(s)
}

// ---------- speech to text ----------

/// What this build can recognise with, which models are installed, and a download in progress.
#[tauri::command]
pub fn voice_status(state: State<'_, AppState>) -> crate::voice::VoiceStatus {
    state.voice.status()
}

/// Start downloading a model; progress and the outcome arrive as `pl://voice-download`.
#[tauri::command]
pub async fn voice_download(state: State<'_, AppState>, id: String) -> AppResult<()> {
    state.voice.start_download(&id)
}

#[tauri::command]
pub fn voice_cancel_download(state: State<'_, AppState>) {
    state.voice.cancel_download();
}

#[tauri::command]
pub fn voice_delete_model(state: State<'_, AppState>, id: String) -> AppResult<()> {
    state.voice.delete_model(&id)
}

/// Engine, model, language, vocabulary and server of the speech recognition. Returns the settings.
#[tauri::command]
pub fn set_voice_settings(
    state: State<'_, AppState>,
    voice: crate::settings::VoiceSettings,
) -> AppResult<crate::settings::Settings> {
    voice.check().map_err(crate::error::AppError::Invalid)?;
    state.settings.update(|s| s.voice = voice)
}

/// Text of a recording: `audio_b64` is a WAV (16 kHz, 16 bit, mono), base64.
#[tauri::command]
pub async fn transcribe(state: State<'_, AppState>, audio_b64: String) -> AppResult<String> {
    use base64::Engine as _;
    let wav = base64::engine::general_purpose::STANDARD
        .decode(audio_b64.as_bytes())
        .map_err(|_| crate::error::AppError::Invalid("the recording is not valid base64".into()))?;
    let settings = state.settings.get()?.voice;
    state.voice.transcribe(wav, &settings).await
}
