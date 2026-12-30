//! Menu-bar (tray) icon and the Mac-style window lifecycle: closing the window hides it while
//! the app and its connections keep running; the Dock icon or the tray's "显示 PaneLine" brings
//! it back; ⌘Q or the tray's "退出 PaneLine" exits.
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Manager as _, Wry};

/// Set once the app is really exiting, so the close handler stops turning closes into hides.
static QUITTING: AtomicBool = AtomicBool::new(false);

pub fn quitting() -> bool {
    QUITTING.load(Ordering::SeqCst)
}

pub fn set_quitting() {
    QUITTING.store(true, Ordering::SeqCst);
}

/// The tray menu's status line, updated from the UI.
pub struct Tray {
    status: MenuItem<Wry>,
}

impl Tray {
    pub fn set_status(&self, connected: u32, total: u32) {
        let text = match (connected, total) {
            (_, 0) => "No connections".to_string(),
            (c, t) if c == t => format!("{t} connected"),
            (c, t) => format!("{c} of {t} connected"),
        };
        let _ = self.status.set_text(text);
    }
}

pub fn setup(app: &AppHandle) -> tauri::Result<Tray> {
    let show = MenuItem::with_id(app, "show", "显示 PaneLine", true, None::<&str>)?;
    let status = MenuItem::with_id(app, "status", "No connections", false, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "退出 PaneLine", true, None::<&str>)?;
    let menu = Menu::with_items(
        app,
        &[
            &show,
            &PredefinedMenuItem::separator(app)?,
            &status,
            &PredefinedMenuItem::separator(app)?,
            &quit,
        ],
    )?;
    let tray = TrayIconBuilder::with_id("main");
    #[cfg(target_os = "macos")]
    let tray = tray.icon_templated(tauri::image::Image::from_bytes(include_bytes!(
        "../icons/tray-template.png"
    ))?);
    #[cfg(not(target_os = "macos"))]
    let tray = tray.icon(tauri::image::Image::from_bytes(include_bytes!(
        "../icons/32x32.png"
    ))?);
    #[cfg(windows)]
    let tray = tray.on_tray_icon_event(|tray, event| {
        use tauri::tray::{MouseButton, MouseButtonState, TrayIconEvent};
        if let TrayIconEvent::Click {
            button: MouseButton::Left,
            button_state: MouseButtonState::Up,
            ..
        } = event
        {
            show_main(tray.app_handle());
        }
    });
    tray.tooltip("PaneLine")
        .menu(&menu)
        .show_menu_on_left_click(!cfg!(windows))
        .on_menu_event(|app, event| match event.id().as_ref() {
            "show" => show_main(app),
            "quit" => {
                set_quitting();
                app.exit(0);
            }
            _ => {}
        })
        .build(app)?;
    Ok(Tray { status })
}

/// Bring the main window back (after a close-to-hide or a minimise) and focus it.
pub fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}
