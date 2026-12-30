//! Try speech recognition from the command line (needs the `voice` feature for the local engine):
//!   cargo run --no-default-features --features voice --example voice_check -- <dir> download <model>
//!   cargo run --no-default-features --features voice --example voice_check -- <dir> local <model> <wav> [zh|en|auto]
//!   cargo run --no-default-features --example voice_check -- <dir> server <url> <wav> [zh|en|auto]
//! `<dir>` holds the model files; `<wav>` must be 16 kHz, 16-bit PCM
//! (`ffmpeg -i in.mp3 -ar 16000 -ac 1 -c:a pcm_s16le out.wav`).
use paneline_lib::settings::VoiceSettings;
use paneline_lib::tmux::EventSink;
use paneline_lib::voice::{DownloadEvent, EV_VOICE_DOWNLOAD, Voice};
use std::sync::{Arc, Mutex};

#[derive(Default)]
struct Sink(Mutex<Option<DownloadEvent>>);

impl EventSink for Sink {
    fn emit(&self, event: &str, payload: serde_json::Value) {
        if event == EV_VOICE_DOWNLOAD
            && let Ok(e) = serde_json::from_value::<DownloadEvent>(payload)
        {
            *self.0.lock().unwrap() = Some(e);
        }
    }
}

#[tokio::main]
async fn main() {
    let a: Vec<String> = std::env::args().skip(1).collect();
    let arg = |i: usize| a.get(i).cloned().unwrap_or_default();
    let sink = Arc::new(Sink::default());
    let voice = Voice::new(arg(0).into(), sink.clone());
    match arg(1).as_str() {
        "download" => {
            voice.start_download(&arg(2)).expect("start");
            let mut shown = 0;
            loop {
                tokio::time::sleep(std::time::Duration::from_millis(500)).await;
                let Some(e) = sink.0.lock().unwrap().clone() else {
                    continue;
                };
                let pct = if e.total > 0 {
                    e.done * 100 / e.total
                } else {
                    0
                };
                if e.state != "progress" {
                    println!(
                        "{}: {} of {} bytes {:?}",
                        e.state, e.done, e.total, e.message
                    );
                    break;
                }
                if pct >= shown + 10 {
                    shown = pct - pct % 10;
                    println!("{pct}% ({} MB)", e.done / 1_000_000);
                }
            }
            println!("{:?}", voice.status());
        }
        kind @ ("local" | "server") => {
            let wav = std::fs::read(arg(3)).expect("read the wav");
            let language = Some(arg(4)).filter(|l| !l.is_empty());
            let settings = if kind == "local" {
                VoiceSettings {
                    model: Some(arg(2)),
                    language,
                    ..Default::default()
                }
            } else {
                VoiceSettings {
                    engine: Some("server".into()),
                    server_url: Some(arg(2)),
                    server_key: std::env::var("VOICE_KEY").ok(),
                    server_model: std::env::var("VOICE_MODEL").ok(),
                    language,
                    ..Default::default()
                }
            };
            for round in 1..=2 {
                let t = std::time::Instant::now();
                let r = voice.transcribe(wav.clone(), &settings).await;
                println!("round {round}: {:.1} s  {r:?}", t.elapsed().as_secs_f32());
            }
        }
        _ => eprintln!("see the comment at the top of examples/voice_check.rs"),
    }
}
