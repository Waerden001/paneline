//! Uses a private tmux server and a synthetic terminal program. Does not read
//! or write to the developer's default tmux server, shell profile or agents.
#![cfg(unix)]
use paneline_lib::tmux::{EventSink, Manager, friends};
use paneline_lib::types::{ConnTarget, EV_RESTORE, EV_STATE};
use std::{
    fs,
    path::Path,
    process::Command,
    sync::{Arc, Mutex},
    time::Duration,
};

#[derive(Default)]
struct Log(Mutex<Vec<(String, serde_json::Value)>>);
impl EventSink for Log {
    fn emit(&self, event: &str, data: serde_json::Value) {
        self.0.lock().unwrap().push((event.into(), data))
    }
}
impl Log {
    async fn wait(&self, id: &str, event: &str, status: &str) {
        for _ in 0..125 {
            if self.0.lock().unwrap().iter().any(|(e, v)| {
                e == event && v["connId"] == id && (status.is_empty() || v["status"] == status)
            }) {
                return;
            }
            tokio::time::sleep(Duration::from_millis(40)).await;
        }
        panic!(
            "missing event {event} {status}: {:?}",
            self.0.lock().unwrap()
        );
    }
}

#[test]
fn isolated_tmux() {
    // A new process allows the test to set HOME and TMUX_TMPDIR without mutating
    // the multithreaded runner's environment.
    let root =
        std::path::PathBuf::from("/tmp").join(format!("pl-{}", uuid::Uuid::new_v4().simple()));
    fs::create_dir(&root).unwrap();
    let fixture = root.join(".local/bin");
    fs::create_dir_all(&fixture).unwrap();
    let src = root.join("terminal.c");
    fs::write(&src,r#"
#include <termios.h>
#include <unistd.h>
#include <stdio.h>
#include <fcntl.h>
#include <string.h>
int main(void) {
  struct termios tty;
  if(tcgetattr(0,&tty)<0)return 1;
  cfmakeraw(&tty);
  tcsetattr(0,TCSANOW,&tty);
  int fd=open("input.bin",O_CREAT|O_WRONLY|O_TRUNC,0600);
  if(fd<0)return 2;
  printf("\033[?2004h");
  if(access("approval",F_OK)==0)printf("Would you like to run the following command?\r\n1. Yes, proceed\r\n");
  printf("❯ ");fflush(stdout);
  char buf[1024];int n;
  while((n=read(0,buf,sizeof buf))>0) { if(write(fd,buf,n)!=n)return 3; }
  return 0;
}
"#).unwrap();
    assert!(
        Command::new("cc")
            .arg(src)
            .arg("-o")
            .arg(fixture.join("codex"))
            .status()
            .unwrap()
            .success()
    );
    let isolated = |program: &std::ffi::OsStr| {
        let mut cmd = Command::new(program);
        cmd.env("HOME", &root)
            .env("TMUX_TMPDIR", &root)
            .env("PL_TEST_ROOT", &root)
            .env_remove("TMUX")
            .env_remove("TMUX_PANE")
            .env_remove("XDG_CONFIG_HOME");
        cmd
    };
    // The server is started with an empty config. Guard cleanup by the exact socket path.
    let info = isolated("tmux".as_ref())
        .args([
            "-f",
            "/dev/null",
            "new-session",
            "-d",
            "-P",
            "-F",
            "#{socket_path}",
            "-s",
            "base",
            "sleep 60",
        ])
        .output()
        .unwrap();
    let socket = String::from_utf8(info.stdout).unwrap();
    assert!(
        info.status.success()
            && Path::new(socket.trim())
                .canonicalize()
                .unwrap()
                .starts_with(root.canonicalize().unwrap()),
        "{socket} {:?}",
        info.stderr
    );
    let run = isolated(std::env::current_exe().unwrap().as_os_str())
        .args(["--exact", "exercise_private_server", "--nocapture"])
        .status();
    let _ = Command::new("tmux")
        .args(["-S", socket.trim(), "kill-server"])
        .status();
    fs::remove_dir_all(&root).unwrap();
    assert!(run.unwrap().success());
}

#[tokio::test]
async fn exercise_private_server() {
    let Ok(root) = std::env::var("PL_TEST_ROOT") else {
        return;
    };
    assert!(root.starts_with("/tmp/pl-") && std::env::var("TMUX_TMPDIR").unwrap() == root);
    let target = ConnTarget::Local;
    let log = Arc::new(Log::default());
    let manager = Manager::new(log.clone());
    let draft = "中文段落\n第二行 \t$HOME # ' \u{1f3b6}";
    let file = format!("{root}/资料 '$(x).md");
    fs::write(&file, draft).unwrap();
    assert_eq!(friends::read_draft(&target, &file).await.unwrap(), draft);
    let mut targets = Vec::new();
    for name in ["review", "ready"] {
        let dir = format!("{root}/{name} 中文");
        fs::create_dir(&dir).unwrap();
        if name == "review" {
            fs::write(format!("{dir}/approval"), "").unwrap();
        }
        let peer = friends::create(&target, name, &dir, "codex").await.unwrap();
        assert!(friends::create(&target, name, &dir, "codex").await.is_err());
        for _ in 0..50 {
            if Path::new(&format!("{dir}/input.bin")).exists() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(30)).await;
        }
        assert!(
            friends::discover(&target)
                .await
                .unwrap()
                .iter()
                .any(|p| p.identity == peer.identity && p.command == "codex"),
            "{peer:?}"
        );
        let id = manager.open_friend(target.clone(), peer.clone()).unwrap();
        log.wait(&id, EV_RESTORE, "").await;
        let review = manager.preview(&id).await.unwrap();
        if name == "review" {
            assert!(manager.needs_review(&id).await.unwrap());
            assert!(review.problem.as_deref().unwrap().contains("权限"));
            assert!(
                manager
                    .send_input(&id, &peer.pane_id, draft, true, true)
                    .await
                    .is_err()
            );
            assert!(
                manager
                    .forward(&id, draft, &review.token, &review.screen)
                    .await
                    .is_err()
            );
        } else {
            assert!(!manager.needs_review(&id).await.unwrap());
            assert!(review.problem.is_none(), "{review:?}");
            assert!(
                manager
                    .forward(&id, draft, "wrong", &review.screen)
                    .await
                    .is_err()
            );
            assert!(
                manager
                    .forward(&id, draft, &review.token, "wrong")
                    .await
                    .is_err()
            );
            assert!(manager.send_raw(&id, "%0", "x").await.is_err());
            manager
                .forward(&id, &draft.repeat(206), &review.token, &review.screen)
                .await
                .unwrap();
            assert!(
                manager
                    .forward(&id, draft, &review.token, &review.screen)
                    .await
                    .is_err(),
                "duplicate submit"
            );
        }
        targets.push((peer, id, dir));
    }
    tokio::time::sleep(Duration::from_millis(150)).await;
    for (peer, id, dir) in targets {
        let actual = fs::read(format!("{dir}/input.bin")).unwrap();
        if peer.session == "review" {
            assert!(actual.is_empty())
        } else {
            let expected = format!(
                "\x1b[200~{}\x1b[201~\r",
                draft.repeat(206).replace('\n', "\r")
            );
            assert_eq!(
                actual.len(),
                expected.len(),
                "{:?}",
                &actual[..actual.len().min(48)]
            );
            assert_eq!(actual, expected.as_bytes());
        }
        manager.disconnect(&id).await.unwrap();
        assert!(
            friends::discover(&target)
                .await
                .unwrap()
                .iter()
                .any(|p| p.identity == peer.identity)
        );
        assert!(
            Command::new("tmux")
                .args(["kill-session", "-t", &peer.session_id])
                .status()
                .unwrap()
                .success()
        );
        let replacement = friends::create(&target, &peer.session, &dir, "codex")
            .await
            .unwrap();
        assert_ne!(peer.identity, replacement.identity);
        let id = manager.open_friend(target.clone(), peer).unwrap();
        log.wait(&id, EV_STATE, "error").await;
        assert!(manager.preview(&id).await.is_err());
    }
}
