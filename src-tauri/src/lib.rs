//! OWNER: architect.
pub mod book;
#[cfg(feature = "app")]
mod commands;
#[cfg(all(test, unix))]
mod e2e;
pub mod error;
pub mod files;
#[cfg(all(feature = "app", windows))]
mod job;
pub mod lang;
pub mod settings;
pub mod ssh;
#[cfg(feature = "app")]
mod state;
pub mod tmux;
#[cfg(feature = "app")]
mod tray;
pub mod types;
pub mod voice;

#[cfg(feature = "app")]
use std::sync::Arc;
#[cfg(feature = "app")]
use tauri::{Manager as _, RunEvent, WindowEvent};

#[cfg(feature = "app")]
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(windows)]
    job::end_children_with_us();
    tauri::Builder::default()
        // First: a second launch shows the window of the one already running, instead of
        // becoming another PaneLine with its own connections to the same sessions.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            tray::show_main(app);
        }))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .setup(|app| {
            let dir = app.path().app_config_dir()?;
            std::fs::create_dir_all(&dir)?;
            let store = ssh::Store::new(dir.join("connections.json"));
            let settings = settings::SettingsStore::new(dir.join("settings.json"));
            // Before anything words a message or a menu.
            lang::set(settings.get().ok().and_then(|s| s.language).as_deref());
            let sink = Arc::new(state::TauriSink(app.handle().clone()));
            app.manage(state::AppState {
                store,
                settings,
                book: book::BookStore::new(
                    dir.join("friends.json"),
                    dir.join("drafts.json"),
                    dir.join("sent.jsonl"),
                ),
                roster: tmux::roster::Roster::new(sink.clone()),
                // Model files are large: the local (not roaming) data directory.
                voice: voice::Voice::new(
                    app.path().app_local_data_dir()?.join("models"),
                    sink.clone(),
                ),
                tmux: tmux::Manager::new(sink),
            });
            app.manage(tray::setup(app.handle())?);
            Ok(())
        })
        // Closing the window hides it; the app keeps running (and connected) in the Dock and
        // the menu bar until ⌘Q or the tray's Quit.
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event
                && window.label() == "main"
                && !tray::quitting()
            {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::list_hosts,
            commands::resolve_host,
            commands::parse_ssh_command,
            commands::save_connection,
            commands::delete_connection,
            commands::test_connection,
            commands::connect,
            commands::disconnect,
            commands::send_input,
            commands::send_raw,
            commands::resize,
            commands::tmux_action,
            commands::request_restore,
            commands::list_sessions,
            commands::kill_session,
            commands::get_settings,
            commands::set_host_hidden,
            commands::set_host_muted,
            commands::mark_host_working,
            commands::set_terminal_theme,
            commands::set_terminal_font,
            commands::set_tray_status,
            commands::notify,
            commands::set_attention_count,
            commands::watch_hosts,
            commands::refresh_roster,
            commands::create_agent,
            commands::kill_agent,
            commands::tag_agent,
            commands::get_book,
            commands::add_friends,
            commands::update_friend,
            commands::remove_friend,
            commands::save_group,
            commands::delete_group,
            commands::mark_seen,
            commands::get_drafts,
            commands::set_draft,
            commands::deliver,
            commands::publish_friends,
            commands::read_remote_text,
            commands::install_cli,
            commands::cli_installed,
            commands::set_language,
            commands::voice_status,
            commands::voice_download,
            commands::voice_cancel_download,
            commands::voice_delete_model,
            commands::set_voice_settings,
            commands::transcribe,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| match event {
            // Dock icon clicked while the window is hidden (the event exists on macOS only;
            // elsewhere the tray icon brings the window back).
            #[cfg(target_os = "macos")]
            RunEvent::Reopen { .. } => tray::show_main(app),
            RunEvent::ExitRequested { .. } => tray::set_quitting(),
            // Leaving: detach from every session and host first, so that no client of ours
            // stays attached there. (What a clean exit can't cover is job.rs's part.)
            RunEvent::Exit => {
                let state = app.state::<state::AppState>();
                state.voice.cancel_download();
                tauri::async_runtime::block_on(async {
                    let _ = tokio::time::timeout(std::time::Duration::from_secs(3), async {
                        tokio::join!(state.tmux.disconnect_all(), state.roster.shutdown());
                    })
                    .await;
                });
            }
            _ => {
                let _ = app;
            }
        });
}
