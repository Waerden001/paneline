//! The interface language, for the few texts the backend produces itself: validation errors of
//! the address book, new agents, forwarding and draft files, the tray menu, and the local
//! host's name. Chinese is the default; English is the other choice. Everything else the user
//! reads is written by the UI (src/lib/i18n) or comes verbatim from ssh and tmux.
use std::sync::atomic::{AtomicBool, Ordering};

static ENGLISH: AtomicBool = AtomicBool::new(false);

/// The languages the settings accept.
pub fn valid(language: &str) -> bool {
    matches!(language, "zh" | "en")
}

/// Switch the backend's texts (`None` = the default, Chinese).
pub fn set(language: Option<&str>) {
    ENGLISH.store(language == Some("en"), Ordering::Relaxed);
}

pub fn english() -> bool {
    ENGLISH.load(Ordering::Relaxed)
}

fn pick<'a>(english: bool, zh: &'a str, en: &'a str) -> &'a str {
    if english { en } else { zh }
}

/// The text for the current language.
pub fn tr<'a>(zh: &'a str, en: &'a str) -> &'a str {
    pick(english(), zh, en)
}

#[cfg(test)]
mod tests {
    use super::*;

    // The switch itself is process-wide and other tests read it, so it is not flipped here.
    #[test]
    fn picks_by_language() {
        assert_eq!(pick(false, "发送", "Send"), "发送");
        assert_eq!(pick(true, "发送", "Send"), "Send");
        assert!(valid("zh") && valid("en") && !valid("fr") && !valid(""));
        assert_eq!(tr("发送", "Send"), "发送", "Chinese unless set otherwise");
    }
}
