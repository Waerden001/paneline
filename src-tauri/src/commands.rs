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
    out.insert(
        0,
        HostEntry {
            id: "local".into(),
            name: if cfg!(windows) {
                "本机 · WSL"
            } else {
                "本机"
            }
            .into(),
            source: HostSource::Local,
            target: ConnTarget::Local,
        },
    );
    for s in state.store.list()? {
        out.push(HostEntry {
            id: s.id,
            name: s.name,
            source: HostSource::Saved,
            target: s.target,
        });
    }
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
pub async fn request_restore(
    state: State<'_, AppState>,
    conn_id: String,
    pane_id: String,
) -> AppResult<()> {
    state.tmux.request_restore(&conn_id, &pane_id).await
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
        #[cfg(windows)]
        {
            let icon = if count > 0 {
                let mut pixels = vec![0; 16 * 16 * 4];
                for y in 0..16_i32 {
                    for x in 0..16_i32 {
                        if (2 * x - 15).pow(2) + (2 * y - 15).pow(2) <= 196 {
                            let i = ((y * 16 + x) * 4) as usize;
                            pixels[i..i + 4].copy_from_slice(&[239, 68, 68, 255]);
                        }
                    }
                }
                Some(tauri::image::Image::new_owned(pixels, 16, 16))
            } else {
                None
            };
            w.set_overlay_icon(icon)
                .map_err(|e| crate::error::AppError::Invalid(e.to_string()))?;
        }
        #[cfg(not(windows))]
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

use crate::tmux::friends::{self, Peer, Preview};

#[tauri::command]
pub async fn discover(target: ConnTarget) -> AppResult<Vec<Peer>> {
    friends::discover(&target).await
}

#[tauri::command]
pub async fn create_friend(
    target: ConnTarget,
    name: String,
    directory: String,
    program: String,
) -> AppResult<Peer> {
    friends::create(&target, &name, &directory, &program).await
}

#[tauri::command]
pub async fn open_friend(
    state: State<'_, AppState>,
    target: ConnTarget,
    peer: Peer,
) -> AppResult<String> {
    state.tmux.open_friend(target, peer)
}

#[tauri::command]
pub async fn read_draft(target: ConnTarget, path: String) -> AppResult<String> {
    friends::read_draft(&target, &path).await
}

#[tauri::command]
pub async fn needs_review(state: State<'_, AppState>, conn_id: String) -> AppResult<bool> {
    state.tmux.needs_review(&conn_id).await
}

#[tauri::command]
pub async fn preview_forward(state: State<'_, AppState>, conn_id: String) -> AppResult<Preview> {
    state.tmux.preview(&conn_id).await
}

#[tauri::command]
pub async fn forward(
    state: State<'_, AppState>,
    conn_id: String,
    text: String,
    token: String,
    screen: String,
) -> AppResult<()> {
    state.tmux.forward(&conn_id, &text, &token, &screen).await
}

#[tauri::command]
pub fn save_contacts(state: State<'_, AppState>, book: serde_json::Value) -> AppResult<()> {
    state
        .settings
        .update(|settings| settings.contacts = Some(book))?;
    Ok(())
}
