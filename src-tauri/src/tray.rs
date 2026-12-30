//! Menu-bar (tray) icon and the Mac-style window lifecycle: closing the window hides it while
//! the app and its connections keep running; the Dock icon or the tray's "Show PaneLine" brings
//! it back; ⌘Q or the tray's "Quit PaneLine" exits.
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
    let show = MenuItem::with_id(app, "show", "Show PaneLine", true, None::<&str>)?;
    let status = MenuItem::with_id(app, "status", "No connections", false, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit PaneLine", true, None::<&str>)?;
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
    let builder = TrayIconBuilder::with_id("main");
    // macOS: a template image, recoloured by the menu bar. Elsewhere a black template would
    // vanish on a dark taskbar: use the app icon.
    #[cfg(target_os = "macos")]
    let builder = builder.icon_templated(tauri::image::Image::from_bytes(include_bytes!(
        "../icons/tray-template.png"
    ))?);
    #[cfg(not(target_os = "macos"))]
    let builder = match app.default_window_icon() {
        Some(icon) => builder.icon(icon.clone()),
        None => builder,
    };
    builder
        .tooltip("PaneLine")
        .menu(&menu)
        .show_menu_on_left_click(true)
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
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}
