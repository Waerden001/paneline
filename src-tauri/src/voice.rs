//! Speech to text for the input line.
//!
//! The UI records in the webview and hands over a WAV (16 kHz, 16-bit, mono). It is turned into
//! text by one of two engines, chosen in the settings:
//! - `local` (default): whisper.cpp compiled into the app (cargo feature `voice`), with a model
//!   file downloaded once into `<app data dir>/models`. The audio never leaves the machine.
//! - `server`: an OpenAI-compatible `/audio/transcriptions` endpoint the user names, typically
//!   their own machine with a GPU. The upload is done by the system `curl`.
//!
//! Model downloads use the system `curl` too (macOS and Windows 10+ ship it): no HTTP stack is
//! compiled in, and a proxy configured for the system is honoured.
use crate::error::{AppError, AppResult};
use crate::lang::{english, tr};
use crate::settings::VoiceSettings;
use crate::tmux::EventSink;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::io::AsyncWriteExt as _;

pub const EV_VOICE_DOWNLOAD: &str = "pl://voice-download";

/// Sample rate the recogniser works at; the UI resamples to it.
pub const SAMPLE_RATE: u32 = 16_000;
/// Longest recording accepted (seconds).
const MAX_SECONDS: usize = 300;
/// Shortest recording worth transcribing (seconds).
const MIN_SECONDS: f32 = 0.3;
/// A recording whose loudest sample is below this is silence: the microphone gave nothing.
const SILENCE_PEAK: f32 = 0.004;

/// A model that can be downloaded for the local engine.
pub struct ModelSpec {
    pub id: &'static str,
    pub file: &'static str,
    /// Approximate download size, for the UI (the exact size comes from the server).
    pub size_mb: u32,
}

/// Quantised whisper.cpp models, smallest first. Measured on an 8-thread CPU with 10–15 s
/// recordings of Mandarin mixed with English terms: `small` answers in about 2 s but misspells
/// several words per sentence; `large-v3-turbo` takes 6–8 s there (about a second with a GPU)
/// and gets them right. `medium` was no faster than turbo and less accurate, so it isn't offered.
pub const MODELS: &[ModelSpec] = &[
    ModelSpec {
        id: "small",
        file: "ggml-small-q5_1.bin",
        size_mb: 190,
    },
    ModelSpec {
        id: "large-v3-turbo",
        file: "ggml-large-v3-turbo-q5_0.bin",
        size_mb: 574,
    },
];

/// Where the model files are fetched from, in order: the first that answers is used. The
/// second is a mirror reachable where the first is not.
const SOURCES: &[&str] = &[
    "https://huggingface.co/ggerganov/whisper.cpp/resolve/main",
    "https://hf-mirror.com/ggerganov/whisper.cpp/resolve/main",
];

/// The model to use unless the user picks another: the accurate one. The text is read and
/// corrected before it is sent, so fewer corrections is worth the wait on a machine without
/// a GPU; `small` is there for those who prefer speed.
pub fn recommended_model() -> &'static str {
    "large-v3-turbo"
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceModel {
    pub id: String,
    pub size_mb: u32,
    pub installed: bool,
    pub recommended: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Downloading {
    pub id: String,
    /// Bytes on disk so far, and the full size (0 while unknown).
    pub done: u64,
    pub total: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceStatus {
    /// This build can recognise speech locally (it was built with the `voice` feature).
    pub local: bool,
    pub models: Vec<VoiceModel>,
    pub downloading: Option<Downloading>,
}

/// Progress of a model download (`EV_VOICE_DOWNLOAD`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadEvent {
    pub id: String,
    pub done: u64,
    pub total: u64,
    /// "progress", "done", "cancelled" or "error".
    pub state: String,
    /// Why it failed (`state` = "error").
    pub message: Option<String>,
}

fn spec(id: &str) -> AppResult<&'static ModelSpec> {
    MODELS
        .iter()
        .find(|m| m.id == id)
        .ok_or_else(|| AppError::Invalid(format!("unknown speech model: {id:?}")))
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// The system's `curl` (Windows: the one in System32, so a console build on PATH is not used).
fn curl() -> tokio::process::Command {
    #[cfg(windows)]
    let program = std::env::var_os("WINDIR")
        .map(|w| PathBuf::from(w).join("System32").join("curl.exe"))
        .filter(|p| p.exists())
        .unwrap_or_else(|| PathBuf::from("curl.exe"));
    #[cfg(not(windows))]
    let program = PathBuf::from("curl");
    let mut cmd = tokio::process::Command::new(program);
    cmd.kill_on_drop(true);
    crate::ssh::no_console(&mut cmd);
    cmd
}

// ---------- audio ----------

/// Samples (-1..1) of a WAV as the UI produces it: PCM, 16 bit, 16 kHz, mono or stereo.
pub fn parse_wav(bytes: &[u8]) -> AppResult<Vec<f32>> {
    let bad = |m: &str| AppError::Invalid(format!("bad recording: {m}"));
    if bytes.len() < 12 || &bytes[..4] != b"RIFF" || &bytes[8..12] != b"WAVE" {
        return Err(bad("not a WAV file"));
    }
    let u16_at = |i: usize| u16::from_le_bytes([bytes[i], bytes[i + 1]]);
    let u32_at =
        |i: usize| u32::from_le_bytes([bytes[i], bytes[i + 1], bytes[i + 2], bytes[i + 3]]);
    let mut format: Option<(u16, u32)> = None; // (channels, rate)
    let mut at = 12;
    while at + 8 <= bytes.len() {
        let id = &bytes[at..at + 4];
        let len = u32_at(at + 4) as usize;
        let body = at + 8;
        let end = body.saturating_add(len).min(bytes.len());
        match id {
            b"fmt " => {
                if end - body < 16 {
                    return Err(bad("short format chunk"));
                }
                let (kind, channels, rate, bits) = (
                    u16_at(body),
                    u16_at(body + 2),
                    u32_at(body + 4),
                    u16_at(body + 14),
                );
                if kind != 1 || bits != 16 || !(1..=2).contains(&channels) {
                    return Err(bad("expected 16-bit PCM, mono or stereo"));
                }
                if rate != SAMPLE_RATE {
                    return Err(bad("expected 16 kHz"));
                }
                format = Some((channels, rate));
            }
            b"data" => {
                let (channels, _) = format.ok_or_else(|| bad("no format chunk"))?;
                let frame = 2 * channels as usize;
                let samples: Vec<f32> = bytes[body..end]
                    .chunks_exact(frame)
                    .map(|f| {
                        let sum: i32 = f
                            .as_chunks::<2>()
                            .0
                            .iter()
                            .map(|s| i16::from_le_bytes(*s) as i32)
                            .sum();
                        sum as f32 / (channels as f32 * 32768.0)
                    })
                    .collect();
                return Ok(samples);
            }
            _ => {}
        }
        at = end + (len & 1); // chunks are padded to an even length
    }
    Err(bad("no audio data"))
}

/// Refuse what can't be transcribed, with a message the user can act on.
fn check_audio(samples: &[f32]) -> AppResult<()> {
    let seconds = samples.len() as f32 / SAMPLE_RATE as f32;
    if seconds < MIN_SECONDS {
        return Err(AppError::Invalid(
            tr("录音太短，没有可识别的内容", "the recording is too short").into(),
        ));
    }
    if samples.len() > MAX_SECONDS * SAMPLE_RATE as usize {
        return Err(AppError::Invalid(if english() {
            format!("the recording is longer than {} minutes", MAX_SECONDS / 60)
        } else {
            format!("录音超过 {} 分钟", MAX_SECONDS / 60)
        }));
    }
    let peak = samples.iter().fold(0f32, |m, s| m.max(s.abs()));
    if peak < SILENCE_PEAK {
        return Err(AppError::Invalid(
            tr(
                "没有录到声音：请检查麦克风和系统的麦克风权限",
                "no sound was recorded: check the microphone and the system's microphone permission",
            )
            .into(),
        ));
    }
    Ok(())
}

/// The recognition language: what the settings say, else the interface language.
fn language_of(settings: &VoiceSettings) -> &str {
    match settings.language.as_deref() {
        Some("zh") => "zh",
        Some("en") => "en",
        Some("auto") => "auto",
        _ if english() => "en",
        _ => "zh",
    }
}

/// Words every user of this app says and a recogniser tends to misspell.
pub const DEFAULT_VOCABULARY: &str = "tmux, session, agent, Claude Code, Codex, GitHub, release";

/// The text handed to the recogniser as what was "said before". It follows the script and
/// punctuation of this text (so a prompt in simplified characters keeps the output simplified)
/// and spells the words in it the way they are written here.
fn prompt_for(settings: &VoiceSettings, language: &str) -> String {
    let words: Vec<&str> = settings
        .vocabulary
        .as_deref()
        .unwrap_or(DEFAULT_VOCABULARY)
        .split([',', '，', '、', '\n'])
        .map(str::trim)
        .filter(|w| !w.is_empty())
        .take(60)
        .collect();
    match (language, words.is_empty()) {
        ("zh", true) => "以下是普通话的句子，可能夹杂英文的技术词汇。".to_string(),
        ("zh", false) => format!(
            "以下是普通话的句子，可能夹杂英文的技术词汇，例如：{}。",
            words.join("、")
        ),
        (_, true) => String::new(),
        (_, false) => format!("Glossary: {}.", words.join(", ")),
    }
}

fn tidy(text: &str, language: &str) -> String {
    let t = text.trim();
    let is_cjk = |c: char| matches!(c, '\u{3000}'..='\u{303f}' | '\u{4e00}'..='\u{9fff}' | '\u{ff00}'..='\u{ffef}');
    // Chinese is recognised by what came out, so that "auto" is tidied like "zh".
    if language == "en" || !t.chars().any(is_cjk) {
        return t.split_whitespace().collect::<Vec<_>>().join(" ");
    }
    // Whisper often writes Chinese with ASCII punctuation: use the full-width form after a
    // Chinese character.
    let mut chars: Vec<char> = Vec::with_capacity(t.len());
    for c in t.chars() {
        let wide = match c {
            ',' => Some('，'),
            '?' => Some('？'),
            '!' => Some('！'),
            ':' => Some('：'),
            ';' => Some('；'),
            _ => None,
        };
        let after_cjk = chars
            .iter()
            .rev()
            .find(|c| **c != ' ')
            .is_some_and(|p| is_cjk(*p));
        chars.push(match wide {
            Some(w) if after_cjk => w,
            _ => c,
        });
    }
    // Drop the spaces that touch a Chinese character on both sides; keep those around Latin
    // words.
    let mut out = String::with_capacity(t.len());
    for (i, &c) in chars.iter().enumerate() {
        if c == ' ' {
            let prev = chars[..i].iter().rev().find(|c| **c != ' ');
            let next = chars[i + 1..].iter().find(|c| **c != ' ');
            let keep = match (prev, next) {
                (Some(&p), Some(&n)) => !(is_cjk(p) && is_cjk(n)),
                _ => false,
            };
            if !keep || out.ends_with(' ') {
                continue;
            }
        }
        out.push(c);
    }
    out
}

// ---------- local engine (whisper.cpp) ----------

#[cfg(feature = "voice")]
mod local {
    use super::*;
    use whisper_rs::{FullParams, SamplingStrategy, WhisperContext, WhisperContextParameters};

    /// The loaded model, kept between recordings: loading takes about a second.
    static LOADED: Mutex<Option<(PathBuf, Arc<WhisperContext>)>> = Mutex::new(None);

    fn context(model: &Path) -> Result<Arc<WhisperContext>, String> {
        let mut loaded = lock(&LOADED);
        if let Some((path, ctx)) = loaded.as_ref()
            && path == model
        {
            return Ok(ctx.clone());
        }
        // whisper.cpp reports through stderr; route it to whisper-rs's hooks, which drop it.
        whisper_rs::install_logging_hooks();
        let path = model.to_str().ok_or("the model path is not valid UTF-8")?;
        let ctx = WhisperContext::new_with_params(path, WhisperContextParameters::default())
            .map_err(|e| format!("couldn't load the speech model: {e}"))?;
        let ctx = Arc::new(ctx);
        *loaded = Some((model.to_path_buf(), ctx.clone()));
        Ok(ctx)
    }

    /// Forget the loaded model (its file is about to be deleted or replaced).
    pub fn unload(model: &Path) {
        let mut loaded = lock(&LOADED);
        if loaded.as_ref().is_some_and(|(p, _)| p == model) {
            *loaded = None;
        }
    }

    pub fn run(
        model: &Path,
        samples: &[f32],
        language: &str,
        prompt: &str,
    ) -> Result<String, String> {
        let ctx = context(model)?;
        let mut state = ctx
            .create_state()
            .map_err(|e| format!("speech recognition failed to start: {e}"))?;
        let mut params = FullParams::new(SamplingStrategy::Greedy { best_of: 1 });
        let threads = std::thread::available_parallelism().map_or(4, |n| n.get());
        params.set_n_threads(threads.clamp(1, 8) as i32);
        params.set_language(Some(language));
        if !prompt.is_empty() {
            params.set_initial_prompt(prompt);
        }
        // The encoder works on a 30 s window whatever the recording's length, and it is most
        // of the cost on a CPU. Give it only the part that holds audio (50 frames a second,
        // plus a margin): a 10 s recording then takes about a third of the time.
        if std::env::var_os("PANELINE_VOICE_FULL_WINDOW").is_none() {
            let frames = samples.len() / (SAMPLE_RATE as usize / 50) + 96;
            params.set_audio_ctx(frames.clamp(256, 1500) as i32);
        }
        params.set_translate(false);
        params.set_no_context(true);
        params.set_no_timestamps(true);
        params.set_suppress_blank(true);
        params.set_suppress_nst(true);
        params.set_print_special(false);
        params.set_print_progress(false);
        params.set_print_realtime(false);
        params.set_print_timestamps(false);
        state
            .full(params, samples)
            .map_err(|e| format!("speech recognition failed: {e}"))?;
        let mut text = String::new();
        for segment in state.as_iter() {
            if let Ok(s) = segment.to_str_lossy() {
                text.push_str(&s);
            }
        }
        Ok(text)
    }
}

// ---------- server engine ----------

/// One line of a curl config file: `name = "value"`, with the value's quotes and backslashes
/// escaped. Secrets travel in this file on curl's stdin, not on its command line.
fn curl_line(name: &str, value: &str) -> AppResult<String> {
    if value.chars().any(char::is_control) {
        return Err(AppError::Invalid(format!(
            "the {name} setting contains a control character"
        )));
    }
    Ok(format!(
        "{name} = \"{}\"\n",
        value.replace('\\', "\\\\").replace('"', "\\\"")
    ))
}

/// The transcription URL for what the user typed: a base such as `http://host:8000/v1`, or
/// the full path.
fn endpoint(url: &str) -> AppResult<String> {
    let u = url.trim().trim_end_matches('/');
    if !(u.starts_with("http://") || u.starts_with("https://")) {
        return Err(AppError::Invalid(
            tr(
                "识别服务的地址要以 http:// 或 https:// 开头",
                "the recognition server's address must start with http:// or https://",
            )
            .into(),
        ));
    }
    Ok(if u.ends_with("/audio/transcriptions") {
        u.to_string()
    } else {
        format!("{u}/audio/transcriptions")
    })
}

/// The host of an http(s) URL when it is on this machine or a private network: such a
/// server is reached directly, never through a proxy from the environment.
fn private_host(url: &str) -> Option<&str> {
    let rest = url.split_once("://")?.1;
    let authority = rest.split(['/', '?', '#']).next()?;
    let authority = authority.rsplit('@').next()?;
    let host = match authority.strip_prefix('[') {
        Some(v6) => v6.split(']').next()?,
        None => authority.split(':').next()?,
    };
    let octets: Vec<u8> = host.split('.').filter_map(|p| p.parse().ok()).collect();
    let private = host == "localhost"
        || host == "::1"
        || host.ends_with(".local")
        || (octets.len() == 4
            && host.split('.').count() == 4
            && matches!(
                (octets[0], octets[1]),
                (127, _) | (10, _) | (192, 168) | (172, 16..=31) | (169, 254) | (100, 64..=127)
            ));
    private.then_some(host)
}

async fn transcribe_server(
    wav: &[u8],
    settings: &VoiceSettings,
    language: &str,
) -> AppResult<String> {
    let url = endpoint(settings.server_url.as_deref().unwrap_or(""))?;
    let file = std::env::temp_dir().join(format!("paneline-voice-{}.wav", uuid::Uuid::new_v4()));
    std::fs::write(&file, wav)?;
    let result = async {
        let path = file.to_string_lossy();
        if path.contains('"') || path.contains(';') {
            return Err(AppError::Invalid(
                "the temp directory's path can't be used".into(),
            ));
        }
        let mut config = curl_line("url", &url)?;
        if let Some(host) = private_host(&url) {
            config += &curl_line("noproxy", host)?;
        }
        if let Some(key) = settings
            .server_key
            .as_deref()
            .filter(|k| !k.trim().is_empty())
        {
            config += &curl_line("header", &format!("Authorization: Bearer {}", key.trim()))?;
        }
        config += &curl_line("form", &format!("file=@{path};type=audio/wav"))?;
        let model = settings
            .server_model
            .as_deref()
            .map(str::trim)
            .filter(|m| !m.is_empty())
            .unwrap_or("whisper-1");
        config += &curl_line("form-string", &format!("model={model}"))?;
        if language != "auto" {
            config += &curl_line("form-string", &format!("language={language}"))?;
        }
        let prompt = prompt_for(settings, language);
        if !prompt.is_empty() {
            config += &curl_line("form-string", &format!("prompt={prompt}"))?;
        }
        config += &curl_line("form-string", "response_format=json")?;
        let mut cmd = curl();
        cmd.args([
            "-sS",
            "--max-time",
            "120",
            "-w",
            "\n%{http_code}",
            "-K",
            "-",
        ])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
        let mut child = cmd.spawn()?;
        if let Some(mut stdin) = child.stdin.take() {
            let _ = stdin.write_all(config.as_bytes()).await;
            let _ = stdin.shutdown().await;
        }
        let out = child.wait_with_output().await?;
        let stdout = String::from_utf8_lossy(&out.stdout);
        let (body, code) = stdout.rsplit_once('\n').unwrap_or((stdout.as_ref(), ""));
        if !out.status.success() {
            let e = String::from_utf8_lossy(&out.stderr).trim().to_string();
            return Err(AppError::Ssh(if e.is_empty() {
                format!("curl exited with {}", out.status)
            } else {
                e
            }));
        }
        if code.trim() != "200" {
            let shown: String = body.trim().chars().take(400).collect();
            return Err(AppError::Ssh(format!(
                "the recognition server answered {}: {shown}",
                code.trim()
            )));
        }
        let json: serde_json::Value = serde_json::from_str(body.trim())
            .map_err(|_| AppError::Ssh("the recognition server's answer is not JSON".into()))?;
        json.get("text")
            .and_then(|t| t.as_str())
            .map(str::to_string)
            .ok_or_else(|| AppError::Ssh("the recognition server's answer has no text".into()))
    }
    .await;
    let _ = std::fs::remove_file(&file);
    result
}

// ---------- models and the public API ----------

struct Download {
    id: String,
    cancel: tokio::sync::watch::Sender<bool>,
    progress: Arc<Mutex<(u64, u64)>>,
}

pub struct Voice {
    /// `<app data dir>/models`.
    dir: PathBuf,
    sink: Arc<dyn EventSink>,
    download: Arc<Mutex<Option<Download>>>,
}

/// Size the server announces for a file (following redirects), if it answers.
async fn remote_size(url: &str) -> Option<u64> {
    let out = curl()
        .args(["-sIL", "--connect-timeout", "8", "--max-time", "20", url])
        .stdin(Stdio::null())
        .output()
        .await
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&out.stdout).to_lowercase();
    // The last response in the redirect chain must be a success, and names the size.
    let last = text.rsplit("http/").next()?;
    if !last.split_whitespace().nth(1)?.starts_with('2') {
        return None;
    }
    let field = |name: &str| {
        last.lines()
            .find_map(|l| l.strip_prefix(name))
            .and_then(|v| v.trim().parse::<u64>().ok())
    };
    field("content-length:")
        .or_else(|| field("x-linked-size:"))
        .filter(|n| *n > 0)
}

impl Voice {
    pub fn new(dir: PathBuf, sink: Arc<dyn EventSink>) -> Self {
        Self {
            dir,
            sink,
            download: Arc::new(Mutex::new(None)),
        }
    }

    fn path(&self, m: &ModelSpec) -> PathBuf {
        self.dir.join(m.file)
    }

    pub fn status(&self) -> VoiceStatus {
        VoiceStatus {
            local: cfg!(feature = "voice"),
            models: MODELS
                .iter()
                .map(|m| VoiceModel {
                    id: m.id.to_string(),
                    size_mb: m.size_mb,
                    installed: self.path(m).is_file(),
                    recommended: m.id == recommended_model(),
                })
                .collect(),
            downloading: lock(&self.download).as_ref().map(|d| {
                let (done, total) = *lock(&d.progress);
                Downloading {
                    id: d.id.clone(),
                    done,
                    total,
                }
            }),
        }
    }

    /// The model file to recognise with: the chosen one, else the recommended one, else any
    /// that is installed (largest first).
    fn model_for(&self, settings: &VoiceSettings) -> AppResult<PathBuf> {
        let wanted = [settings.model.as_deref(), Some(recommended_model())];
        wanted
            .into_iter()
            .flatten()
            .filter_map(|id| MODELS.iter().find(|m| m.id == id))
            .chain(MODELS.iter().rev())
            .map(|m| self.path(m))
            .find(|p| p.is_file())
            .ok_or_else(|| {
                AppError::Invalid(
                    tr(
                        "还没有下载语音模型：请先在语音设置里下载一个",
                        "no speech model is installed yet: download one in the voice settings",
                    )
                    .into(),
                )
            })
    }

    /// Start downloading a model in the background. Progress and the outcome arrive as
    /// `EV_VOICE_DOWNLOAD`. One download at a time. Must be called within the tokio runtime.
    pub fn start_download(&self, id: &str) -> AppResult<()> {
        let m = spec(id)?;
        let mut slot = lock(&self.download);
        if slot.is_some() {
            return Err(AppError::Invalid(
                tr("已有模型正在下载", "a model is already being downloaded").into(),
            ));
        }
        std::fs::create_dir_all(&self.dir)?;
        let (cancel, cancelled) = tokio::sync::watch::channel(false);
        let progress = Arc::new(Mutex::new((0u64, 0u64)));
        *slot = Some(Download {
            id: id.to_string(),
            cancel,
            progress: progress.clone(),
        });
        let (target, sink, slot_ref) = (self.path(m), self.sink.clone(), self.download.clone());
        let (id, file) = (id.to_string(), m.file);
        tokio::spawn(async move {
            let outcome = fetch(file, &target, &id, &sink, &progress, cancelled).await;
            let (done, total) = *lock(&progress);
            *lock(&slot_ref) = None; // before the event: a status read after it sees no download
            let (state, message) = match outcome {
                Ok(true) => ("done", None),
                Ok(false) => ("cancelled", None),
                Err(e) => ("error", Some(e.to_string())),
            };
            emit(&sink, &id, done, total, state, message);
        });
        Ok(())
    }

    pub fn cancel_download(&self) {
        if let Some(d) = lock(&self.download).as_ref() {
            d.cancel.send_replace(true);
        }
    }

    pub fn delete_model(&self, id: &str) -> AppResult<()> {
        let path = self.path(spec(id)?);
        #[cfg(feature = "voice")]
        local::unload(&path);
        match std::fs::remove_file(&path) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(e.into()),
        }
    }

    /// Turn a recording (WAV: 16 kHz, 16 bit, mono) into text with the engine in `settings`.
    pub async fn transcribe(&self, wav: Vec<u8>, settings: &VoiceSettings) -> AppResult<String> {
        let samples = parse_wav(&wav)?;
        check_audio(&samples)?;
        let language = language_of(settings).to_string();
        let text = if settings.engine.as_deref() == Some("server") {
            transcribe_server(&wav, settings, &language).await?
        } else {
            self.transcribe_local(samples, settings, &language).await?
        };
        Ok(tidy(&text, &language))
    }

    #[cfg(feature = "voice")]
    async fn transcribe_local(
        &self,
        samples: Vec<f32>,
        settings: &VoiceSettings,
        language: &str,
    ) -> AppResult<String> {
        let model = self.model_for(settings)?;
        let prompt = prompt_for(settings, language);
        let language = language.to_string();
        tokio::task::spawn_blocking(move || local::run(&model, &samples, &language, &prompt))
            .await
            .map_err(|e| AppError::Invalid(format!("speech recognition crashed: {e}")))?
            .map_err(AppError::Invalid)
    }

    #[cfg(not(feature = "voice"))]
    async fn transcribe_local(
        &self,
        _samples: Vec<f32>,
        settings: &VoiceSettings,
        _language: &str,
    ) -> AppResult<String> {
        let _ = self.model_for(settings);
        Err(AppError::Invalid(
            tr(
                "这个版本没有内置本地语音识别，请在语音设置里改用识别服务",
                "this build has no local speech recognition: use a recognition server in the voice settings",
            )
            .into(),
        ))
    }
}

fn emit(
    sink: &Arc<dyn EventSink>,
    id: &str,
    done: u64,
    total: u64,
    state: &str,
    message: Option<String>,
) {
    let ev = DownloadEvent {
        id: id.to_string(),
        done,
        total,
        state: state.to_string(),
        message,
    };
    if let Ok(v) = serde_json::to_value(&ev) {
        sink.emit(EV_VOICE_DOWNLOAD, v);
    }
}

/// Download `file` to `target` (through `target.part`). Ok(true) = installed, Ok(false) =
/// cancelled.
async fn fetch(
    file: &str,
    target: &Path,
    id: &str,
    sink: &Arc<dyn EventSink>,
    progress: &Mutex<(u64, u64)>,
    mut cancelled: tokio::sync::watch::Receiver<bool>,
) -> AppResult<bool> {
    let mut source = None;
    for base in SOURCES {
        let url = format!("{base}/{file}");
        if let Some(total) = remote_size(&url).await {
            source = Some((url, total));
            break;
        }
        if *cancelled.borrow() {
            return Ok(false);
        }
    }
    let (url, total) = source.ok_or_else(|| {
        AppError::Ssh(
            tr(
                "连不上模型下载站（huggingface.co 和 hf-mirror.com 都没有应答）",
                "the model servers can't be reached (neither huggingface.co nor hf-mirror.com answered)",
            )
            .into(),
        )
    })?;
    *lock(progress) = (0, total);
    emit(sink, id, 0, total, "progress", None);

    let part = target.with_extension("bin.part");
    let _ = std::fs::remove_file(&part);
    let mut child = curl()
        .args(["-fsSL", "--connect-timeout", "10", "--retry", "2", "-o"])
        .arg(&part)
        .arg(&url)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()?;
    let mut tick = tokio::time::interval(Duration::from_millis(500));
    let status = loop {
        tokio::select! {
            st = child.wait() => break st?,
            _ = tick.tick() => {
                let done = std::fs::metadata(&part).map_or(0, |m| m.len());
                *lock(progress) = (done, total);
                emit(sink, id, done, total, "progress", None);
            }
            _ = cancelled.changed() => {
                let _ = child.start_kill();
                let _ = child.wait().await;
                let _ = std::fs::remove_file(&part);
                return Ok(false);
            }
        }
    };
    let done = std::fs::metadata(&part).map_or(0, |m| m.len());
    *lock(progress) = (done, total);
    if !status.success() || done != total {
        let mut err = String::new();
        if let Some(mut e) = child.stderr.take() {
            use tokio::io::AsyncReadExt as _;
            let _ = e.read_to_string(&mut err).await;
        }
        let _ = std::fs::remove_file(&part);
        let err = err.trim();
        return Err(AppError::Ssh(if err.is_empty() {
            tr("下载没有完成", "the download didn't complete").to_string()
        } else {
            err.to_string()
        }));
    }
    #[cfg(feature = "voice")]
    local::unload(target);
    std::fs::rename(&part, target)?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A WAV like the UI's: 16 kHz, 16 bit.
    pub(crate) fn wav(samples: &[i16], channels: u16, rate: u32) -> Vec<u8> {
        let data: Vec<u8> = samples.iter().flat_map(|s| s.to_le_bytes()).collect();
        let mut v = Vec::new();
        v.extend_from_slice(b"RIFF");
        v.extend_from_slice(&(36 + data.len() as u32).to_le_bytes());
        v.extend_from_slice(b"WAVEfmt ");
        v.extend_from_slice(&16u32.to_le_bytes());
        v.extend_from_slice(&1u16.to_le_bytes());
        v.extend_from_slice(&channels.to_le_bytes());
        v.extend_from_slice(&rate.to_le_bytes());
        v.extend_from_slice(&(rate * 2 * channels as u32).to_le_bytes());
        v.extend_from_slice(&(2 * channels).to_le_bytes());
        v.extend_from_slice(&16u16.to_le_bytes());
        v.extend_from_slice(b"data");
        v.extend_from_slice(&(data.len() as u32).to_le_bytes());
        v.extend_from_slice(&data);
        v
    }

    #[test]
    fn wav_parsing() {
        let s = parse_wav(&wav(&[0, 16384, -32768], 1, 16_000)).unwrap();
        assert_eq!(s, [0.0, 0.5, -1.0]);
        // stereo is averaged
        let s = parse_wav(&wav(&[16384, 0, -16384, -16384], 2, 16_000)).unwrap();
        assert_eq!(s, [0.25, -0.5]);
        // an extra chunk before the data is skipped
        let mut with_list = wav(&[1000], 1, 16_000);
        let data_at = with_list.windows(4).position(|w| w == b"data").unwrap();
        with_list.splice(data_at..data_at, *b"LIST\x03\x00\x00\x00abc\x00");
        assert_eq!(parse_wav(&with_list).unwrap().len(), 1);
        assert!(parse_wav(&wav(&[0], 1, 44_100)).is_err(), "wrong rate");
        assert!(parse_wav(b"RIFF....WAVE").is_err());
        assert!(parse_wav(b"not a wav at all").is_err());
        assert!(parse_wav(&[]).is_err());
    }

    #[test]
    fn unusable_recordings_are_refused() {
        let tone = |n: usize, amp: f32| -> Vec<f32> {
            (0..n).map(|i| amp * (i as f32 * 0.3).sin()).collect()
        };
        assert!(check_audio(&tone(16_000, 0.3)).is_ok());
        assert!(check_audio(&tone(1_000, 0.3)).is_err(), "too short");
        assert!(check_audio(&tone(16_000, 0.0005)).is_err(), "silence");
        assert!(
            check_audio(&vec![0.2; (MAX_SECONDS + 1) * 16_000]).is_err(),
            "too long"
        );
    }

    #[test]
    fn text_is_tidied() {
        assert_eq!(tidy(" 先 确认 目标 平台 ", "zh"), "先确认目标平台");
        assert_eq!(
            tidy("把 tmux session 重启一下 ， 好吗", "zh"),
            "把 tmux session 重启一下，好吗"
        );
        assert_eq!(tidy("用 Rust  和 Tauri 写", "zh"), "用 Rust 和 Tauri 写");
        assert_eq!(
            tidy("  restart   the tmux\nsession ", "en"),
            "restart the tmux session"
        );
        assert_eq!(tidy("", "zh"), "");
        assert_eq!(
            tidy("先看日志,确认通过了吗? 用 a, b 两个分支!", "zh"),
            "先看日志，确认通过了吗？用 a, b 两个分支！"
        );
        assert_eq!(tidy("Wait, what? OK: fine", "en"), "Wait, what? OK: fine");
        assert_eq!(tidy("先看日志,再说", "auto"), "先看日志，再说");
        assert_eq!(tidy("just  English, here", "auto"), "just English, here");

        let v = |w: Option<&str>| VoiceSettings {
            vocabulary: w.map(str::to_string),
            ..Default::default()
        };
        assert!(prompt_for(&v(None), "zh").contains("tmux、session"));
        assert_eq!(
            prompt_for(&v(Some("PaneLine， 好友列表\n  ")), "zh"),
            "以下是普通话的句子，可能夹杂英文的技术词汇，例如：PaneLine、好友列表。"
        );
        assert_eq!(
            prompt_for(&v(Some("")), "zh"),
            "以下是普通话的句子，可能夹杂英文的技术词汇。"
        );
        assert_eq!(
            prompt_for(&v(Some("tmux, Tauri")), "en"),
            "Glossary: tmux, Tauri."
        );
        assert_eq!(prompt_for(&v(Some(" ")), "auto"), "");
    }

    /// The server engine against a stand-in for an OpenAI-compatible endpoint: the request
    /// carries the key, the file and the fields; the answer's `text` comes back.
    #[tokio::test(flavor = "multi_thread")]
    async fn server_engine_posts_the_recording() {
        use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let seen = Arc::new(Mutex::new(Vec::<String>::new()));
        let seen2 = seen.clone();
        tokio::spawn(async move {
            loop {
                let Ok((mut sock, _)) = listener.accept().await else {
                    return;
                };
                let seen = seen2.clone();
                tokio::spawn(async move {
                    // Read the head, then exactly the body the head announces.
                    let mut buf = Vec::new();
                    let mut chunk = [0u8; 65536];
                    let (head_end, length) = loop {
                        let n = sock.read(&mut chunk).await.unwrap_or(0);
                        if n == 0 {
                            return;
                        }
                        buf.extend_from_slice(&chunk[..n]);
                        if let Some(i) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                            let head = String::from_utf8_lossy(&buf[..i]).to_lowercase();
                            let len = head
                                .lines()
                                .find_map(|l| l.strip_prefix("content-length:"))
                                .and_then(|v| v.trim().parse::<usize>().ok())
                                .unwrap_or(0);
                            if head.contains("expect: 100-continue") {
                                let _ = sock.write_all(b"HTTP/1.1 100 Continue\r\n\r\n").await;
                            }
                            break (i + 4, len);
                        }
                    };
                    while buf.len() < head_end + length {
                        let n = sock.read(&mut chunk).await.unwrap_or(0);
                        if n == 0 {
                            break;
                        }
                        buf.extend_from_slice(&chunk[..n]);
                    }
                    let request = String::from_utf8_lossy(&buf).into_owned();
                    let ok = request.contains("Bearer secret-key");
                    seen.lock().unwrap().push(request);
                    let (status, body) = if ok {
                        ("200 OK", r#"{"text":" 先 确认 tmux session "}"#)
                    } else {
                        ("401 Unauthorized", r#"{"error":"bad key"}"#)
                    };
                    let reply = format!(
                        "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                        body.len()
                    );
                    let _ = sock.write_all(reply.as_bytes()).await;
                    let _ = sock.shutdown().await;
                });
            }
        });

        let tone: Vec<i16> = (0..16_000)
            .map(|i| ((i as f32 * 0.2).sin() * 8000.0) as i16)
            .collect();
        let recording = wav(&tone, 1, 16_000);
        let voice = Voice::new(std::env::temp_dir().join("pl-voice-none"), Arc::new(NoSink));
        let mut settings = VoiceSettings {
            engine: Some("server".into()),
            server_url: Some(format!("http://127.0.0.1:{port}/v1")),
            server_key: Some("secret-key".into()),
            server_model: Some("my-model".into()),
            ..Default::default()
        };
        let text = voice
            .transcribe(recording.clone(), &settings)
            .await
            .unwrap();
        assert_eq!(text, "先确认 tmux session");
        let request = seen.lock().unwrap()[0].clone();
        assert!(
            request.starts_with("POST /v1/audio/transcriptions "),
            "{}",
            &request[..60]
        );
        for part in [
            "name=\"file\"",
            "audio/wav",
            "name=\"model\"\r\n\r\nmy-model",
            "name=\"language\"\r\n\r\nzh",
            "name=\"response_format\"\r\n\r\njson",
            "RIFF",
        ] {
            assert!(request.contains(part), "the request lacks {part:?}");
        }

        // A refusal is reported with the server's status and words.
        settings.server_key = Some("wrong".into());
        let e = voice
            .transcribe(recording.clone(), &settings)
            .await
            .unwrap_err()
            .to_string();
        assert!(e.contains("401") && e.contains("bad key"), "{e}");
        // Nothing listening: curl's own message.
        settings.server_url = Some("http://127.0.0.1:1/v1".into());
        assert!(
            voice
                .transcribe(recording.clone(), &settings)
                .await
                .is_err()
        );
        // Silence never reaches the server.
        let before = seen.lock().unwrap().len();
        let silent = wav(&vec![0i16; 16_000], 1, 16_000);
        assert!(voice.transcribe(silent, &settings).await.is_err());
        assert_eq!(seen.lock().unwrap().len(), before);
    }

    struct NoSink;
    impl EventSink for NoSink {
        fn emit(&self, _event: &str, _payload: serde_json::Value) {}
    }

    #[test]
    fn models_and_status() {
        let dir = std::env::temp_dir().join(format!("pl-voice-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).unwrap();
        let voice = Voice::new(dir.clone(), Arc::new(NoSink));
        let st = voice.status();
        assert_eq!(st.local, cfg!(feature = "voice"));
        assert!(st.downloading.is_none());
        assert!(st.models.iter().all(|m| !m.installed));
        assert_eq!(st.models.iter().filter(|m| m.recommended).count(), 1);
        assert!(
            voice.model_for(&VoiceSettings::default()).is_err(),
            "nothing installed"
        );
        // The chosen model if it is there, else whatever is installed.
        std::fs::write(dir.join("ggml-small-q5_1.bin"), b"x").unwrap();
        let chosen = VoiceSettings {
            model: Some("large-v3-turbo".into()),
            ..Default::default()
        };
        assert!(
            voice
                .model_for(&chosen)
                .unwrap()
                .ends_with("ggml-small-q5_1.bin")
        );
        std::fs::write(dir.join("ggml-large-v3-turbo-q5_0.bin"), b"x").unwrap();
        assert!(
            voice
                .model_for(&chosen)
                .unwrap()
                .ends_with("ggml-large-v3-turbo-q5_0.bin")
        );
        assert!(
            voice
                .status()
                .models
                .iter()
                .any(|m| m.id == "small" && m.installed)
        );
        voice.delete_model("large-v3-turbo").unwrap();
        voice.delete_model("large-v3-turbo").unwrap(); // already gone is fine
        assert!(
            voice
                .model_for(&chosen)
                .unwrap()
                .ends_with("ggml-small-q5_1.bin")
        );
        assert!(voice.delete_model("nope").is_err());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn settings_pick_language_and_endpoint() {
        let s = |l: Option<&str>| VoiceSettings {
            language: l.map(str::to_string),
            ..Default::default()
        };
        assert_eq!(language_of(&s(Some("en"))), "en");
        assert_eq!(language_of(&s(Some("auto"))), "auto");
        assert_eq!(
            language_of(&s(None)),
            "zh",
            "follows the interface language"
        );
        assert_eq!(language_of(&s(Some("xx"))), "zh");

        assert_eq!(
            endpoint(" http://gpu:8000/v1/ ").unwrap(),
            "http://gpu:8000/v1/audio/transcriptions"
        );
        assert_eq!(
            endpoint("https://x/v1/audio/transcriptions").unwrap(),
            "https://x/v1/audio/transcriptions"
        );
        assert!(endpoint("gpu:8000").is_err());
        assert_eq!(private_host("http://127.0.0.1:8000/v1"), Some("127.0.0.1"));
        assert_eq!(
            private_host("http://192.168.1.20/v1/x?y"),
            Some("192.168.1.20")
        );
        assert_eq!(
            private_host("http://user@localhost:9/v1"),
            Some("localhost")
        );
        assert_eq!(private_host("http://[::1]:8000/v1"), Some("::1"));
        assert_eq!(
            private_host("http://gpu-box.local:8000"),
            Some("gpu-box.local")
        );
        assert_eq!(private_host("http://100.101.2.3:8000"), Some("100.101.2.3"));
        assert_eq!(private_host("https://api.example.com/v1"), None);
        assert_eq!(private_host("http://172.32.0.1/"), None);
        assert_eq!(private_host("http://8.8.8.8/"), None);
        assert!(endpoint("").is_err());

        assert_eq!(
            curl_line("header", r#"Authorization: Bearer a"b\c"#).unwrap(),
            "header = \"Authorization: Bearer a\\\"b\\\\c\"\n"
        );
        assert!(curl_line("url", "http://x\nurl = http://evil").is_err());
        assert!(spec("small").is_ok() && spec("nope").is_err());
        assert!(MODELS.iter().any(|m| m.id == recommended_model()));
    }
}
