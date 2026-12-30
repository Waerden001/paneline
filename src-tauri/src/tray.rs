//! Menu-bar (tray) icon and the Mac-style window lifecycle: closing the window hides it while
//! the app and its connections keep running; the Dock icon or the tray's "Show PaneLine" brings
//! it back; ⌘Q or the tray's "Quit PaneLine" exits.
use crate::lang::{english, tr};
use std::sync::Mutex;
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

/// The tray menu: its status line is updated from the UI, its labels follow the language.
pub struct Tray {
    show: MenuItem<Wry>,
    status: MenuItem<Wry>,
    quit: MenuItem<Wry>,
    /// (connected, total) as last reported, to re-word the status line in another language.
    counts: Mutex<(u32, u32)>,
}

fn show_label() -> &'static str {
    tr("显示 PaneLine", "Show PaneLine")
}

fn quit_label() -> &'static str {
    tr("退出 PaneLine", "Quit PaneLine")
}

fn status_label(connected: u32, total: u32) -> String {
    match (connected, total, english()) {
        (_, 0, true) => "No connections".to_string(),
        (_, 0, false) => "没有连接".to_string(),
        (c, t, true) if c == t => format!("{t} connected"),
        (c, t, false) if c == t => format!("{t} 个已连接"),
        (c, t, true) => format!("{c} of {t} connected"),
        (c, t, false) => format!("{t} 个中 {c} 个已连接"),
    }
}

impl Tray {
    pub fn set_status(&self, connected: u32, total: u32) {
        *self.counts.lock().unwrap_or_else(|e| e.into_inner()) = (connected, total);
        let _ = self.status.set_text(status_label(connected, total));
    }

    /// Re-word the menu after the language changed.
    pub fn relabel(&self) {
        let (connected, total) = *self.counts.lock().unwrap_or_else(|e| e.into_inner());
        let _ = self.show.set_text(show_label());
        let _ = self.quit.set_text(quit_label());
        let _ = self.status.set_text(status_label(connected, total));
    }
}

pub fn setup(app: &AppHandle) -> tauri::Result<Tray> {
    let show = MenuItem::with_id(app, "show", show_label(), true, None::<&str>)?;
    let status = MenuItem::with_id(app, "status", status_label(0, 0), false, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", quit_label(), true, None::<&str>)?;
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
    Ok(Tray {
        show,
        status,
        quit,
        counts: Mutex::new((0, 0)),
    })
}

/// Bring the main window back (after a close-to-hide or a minimise) and focus it.
pub fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}
