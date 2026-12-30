//! OWNER: architect.
use crate::ssh::Store;
use crate::tmux::{EventSink, Manager};
use tauri::{AppHandle, Emitter};

pub struct AppState {
    pub store: Store,
    pub settings: crate::settings::SettingsStore,
    pub book: crate::book::BookStore,
    /// Chat connections: one per agent whose terminal is open.
    pub tmux: Manager,
    /// Host links: every agent on every watched host.
    pub roster: crate::tmux::roster::Roster,
    /// Speech to text for the input line.
    pub voice: crate::voice::Voice,
}

pub struct TauriSink(pub AppHandle);

impl EventSink for TauriSink {
    fn emit(&self, event: &str, payload: serde_json::Value) {
        let _ = self.0.emit(event, payload);
    }
}
