//! Small per-Mac app settings in <app config dir>/settings.json
//! (~/Library/Application Support/dev.waerden.paneline/settings.json on macOS).
use crate::error::AppResult;
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::Mutex;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    /// Host ids (`HostEntry.id`) hidden from the main host list.
    pub hidden_hosts: Vec<String>,
    /// Host ids whose bells / notifications post no macOS notification and no Dock badge.
    pub muted_hosts: Vec<String>,
    /// Host ids that have connected or answered a session listing at least once; only these
    /// get an automatic session listing when opened.
    pub working_hosts: Vec<String>,
    /// Terminal colour preset id (see src/lib/themes.ts); None = the default light theme.
    pub terminal_theme: Option<String>,
    /// Terminal font id (see src/lib/fonts.ts); None = the system monospace (SF Mono).
    pub terminal_font: Option<String>,
    /// Terminal font size in points; None = the default (13).
    pub terminal_font_size: Option<u8>,
    /// Interface language, "zh" or "en" (see lang.rs); None = Chinese.
    pub language: Option<String>,
    /// Speech to text for the input line (see voice.rs).
    pub voice: VoiceSettings,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct VoiceSettings {
    /// "local" (whisper.cpp in the app; the default) or "server".
    pub engine: Option<String>,
    /// Local model id (voice::MODELS); None = the recommended one if installed, else any.
    pub model: Option<String>,
    /// "zh", "en" or "auto"; None = the interface language.
    pub language: Option<String>,
    /// OpenAI-compatible base URL (`http://host:8000/v1`) or the full transcription URL.
    pub server_url: Option<String>,
    /// Sent as `Authorization: Bearer …` when not empty.
    pub server_key: Option<String>,
    /// The `model` form field; None = "whisper-1".
    pub server_model: Option<String>,
    /// Words the recogniser should know how to write (names, technical terms), separated by
    /// commas or spaces. None = voice::DEFAULT_VOCABULARY.
    pub vocabulary: Option<String>,
}

impl VoiceSettings {
    /// Reject values no UI would send, so the file stays sane.
    pub fn check(&self) -> Result<(), String> {
        let one_of = |v: &Option<String>, allowed: &[&str], what: &str| match v.as_deref() {
            Some(x) if !allowed.contains(&x) => Err(format!("bad voice {what}: {x:?}")),
            _ => Ok(()),
        };
        one_of(&self.engine, &["local", "server"], "engine")?;
        one_of(&self.language, &["zh", "en", "auto"], "language")?;
        if let Some(m) = self.model.as_deref()
            && !crate::voice::MODELS.iter().any(|s| s.id == m)
        {
            return Err(format!("unknown speech model: {m:?}"));
        }
        for v in [
            &self.server_url,
            &self.server_key,
            &self.server_model,
            &self.vocabulary,
        ] {
            if v.as_deref()
                .is_some_and(|s| s.len() > 2000 || s.chars().any(char::is_control))
            {
                return Err("a voice server setting is too long or has a control character".into());
            }
        }
        Ok(())
    }
}

/// Font sizes the UI offers.
pub const FONT_SIZES: std::ops::RangeInclusive<u8> = 10..=20;

pub struct SettingsStore {
    path: PathBuf,
    lock: Mutex<()>,
}

impl SettingsStore {
    pub fn new(path: PathBuf) -> Self {
        Self {
            path,
            lock: Mutex::new(()),
        }
    }

    pub fn get(&self) -> AppResult<Settings> {
        let _g = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        self.read()
    }

    fn read(&self) -> AppResult<Settings> {
        match std::fs::read(&self.path) {
            Ok(b) if !b.iter().all(u8::is_ascii_whitespace) => Ok(serde_json::from_slice(&b)?),
            Ok(_) => Ok(Settings::default()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Settings::default()),
            Err(e) => Err(e.into()),
        }
    }

    /// Read-modify-write with an atomic replace (temp file + rename).
    pub fn update(&self, f: impl FnOnce(&mut Settings)) -> AppResult<Settings> {
        let _g = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        let mut s = self.read()?;
        f(&mut s);
        let tmp = self.path.with_extension("json.tmp");
        std::fs::write(&tmp, serde_json::to_vec_pretty(&s)?)?;
        std::fs::rename(&tmp, &self.path)?;
        Ok(s)
    }
}

fn set_member(list: &mut Vec<String>, id: &str, present: bool) {
    list.retain(|x| x != id);
    if present {
        list.push(id.to_string());
    }
}

pub fn set_hidden(s: &mut Settings, id: &str, hidden: bool) {
    set_member(&mut s.hidden_hosts, id, hidden);
}

pub fn set_muted(s: &mut Settings, id: &str, muted: bool) {
    set_member(&mut s.muted_hosts, id, muted);
}

pub fn mark_working(s: &mut Settings, id: &str) {
    if !s.working_hosts.iter().any(|x| x == id) {
        s.working_hosts.push(id.to_string());
    }
}

/// Theme and font ids are short slugs chosen by the UI; reject anything else so the file stays sane.
pub fn valid_theme_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 40
        && id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trip() {
        let dir = std::env::temp_dir().join(format!("pl-settings-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let st = SettingsStore::new(dir.join("settings.json"));
        assert!(st.get().unwrap().hidden_hosts.is_empty());
        st.update(|s| set_hidden(s, "cfg:git.example.com", true))
            .unwrap();
        st.update(|s| {
            set_hidden(s, "cfg:git.example.com", true);
            mark_working(s, "cfg:c8gn");
            mark_working(s, "cfg:c8gn");
        })
        .unwrap();
        let s = st.get().unwrap();
        assert_eq!(s.hidden_hosts, vec!["cfg:git.example.com"]);
        st.update(|s| set_muted(s, "cfg:c8gn", true)).unwrap();
        assert_eq!(st.get().unwrap().muted_hosts, vec!["cfg:c8gn"]);
        assert_eq!(s.working_hosts, vec!["cfg:c8gn"]);
        st.update(|s| set_hidden(s, "cfg:git.example.com", false))
            .unwrap();
        assert!(st.get().unwrap().hidden_hosts.is_empty());
        st.update(|s| s.terminal_theme = Some("one-dark".into()))
            .unwrap();
        assert_eq!(
            st.get().unwrap().terminal_theme.as_deref(),
            Some("one-dark")
        );
        assert!(valid_theme_id("tokyo-night") && !valid_theme_id("../x") && !valid_theme_id(""));
        st.update(|s| {
            s.terminal_font = Some("jetbrains-mono".into());
            s.terminal_font_size = Some(15);
        })
        .unwrap();
        let s = st.get().unwrap();
        assert_eq!(
            (s.terminal_font.as_deref(), s.terminal_font_size),
            (Some("jetbrains-mono"), Some(15))
        );
        assert_eq!(s.terminal_theme.as_deref(), Some("one-dark"));
        assert_eq!(s.language, None);
        assert_eq!(s.voice, VoiceSettings::default());
        let v = VoiceSettings {
            engine: Some("server".into()),
            server_url: Some("http://gpu:8000/v1".into()),
            ..Default::default()
        };
        assert!(v.check().is_ok());
        st.update(|s| s.voice = v.clone()).unwrap();
        assert_eq!(st.get().unwrap().voice, v);
        for bad in [
            VoiceSettings {
                engine: Some("cloud".into()),
                ..Default::default()
            },
            VoiceSettings {
                language: Some("fr".into()),
                ..Default::default()
            },
            VoiceSettings {
                model: Some("medium".into()),
                ..Default::default()
            },
            VoiceSettings {
                server_key: Some("a\nb".into()),
                ..Default::default()
            },
        ] {
            assert!(bad.check().is_err(), "{bad:?}");
        }
        st.update(|s| s.language = Some("en".into())).unwrap();
        assert_eq!(st.get().unwrap().language.as_deref(), Some("en"));
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
