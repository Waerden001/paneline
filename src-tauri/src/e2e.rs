//! End-to-end tests against a real tmux, each on its own throwaway server.
//!
//! SAFETY RULE: the machine these run on may hold real work in its default tmux server. Every
//! tmux command here names its server's socket explicitly, in a fresh `pl-e2e-*` temp
//! directory: the harness with `tmux -S <socket>`, the code under test through
//! `ConnTarget::Local { tmux_socket: Some(..) }`, which puts the socket in `$TMUX`
//! (`ssh::local_command` refuses any other socket under `cfg(test)`). With an explicit socket
//! tmux has nowhere to fall back to: when the socket can't be used, the command fails.
use crate::tmux::roster::Roster;
use crate::tmux::{EventSink, Manager};
use crate::types::{
    AgentInfo, CardEvent, ConnStatus, ConnTarget, Delivery, EV_CARD, EV_LAYOUT, EV_OUTPUT,
    EV_ROSTER, EV_STATE, HostRef, LayoutEvent, LinkStatus, OutputEvent, RosterEvent, StateEvent,
};
use base64::Engine as _;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

const HOST: &str = "h";

struct Server {
    dir: PathBuf,
    socket: PathBuf,
}

impl Server {
    fn new() -> Self {
        // Short: a Unix socket path is limited to about 100 bytes, and macOS temp dirs are long.
        let id = uuid::Uuid::new_v4().simple().to_string();
        let dir = std::env::temp_dir().join(format!("pl-e2e-{}", &id[..12]));
        std::fs::create_dir_all(&dir).unwrap();
        let socket = dir.join("sock");
        Self { dir, socket }
    }

    fn target(&self) -> ConnTarget {
        ConnTarget::Local {
            tmux_socket: Some(self.socket.to_string_lossy().into_owned()),
        }
    }

    /// Run tmux against this server and nothing else. Returns (success, stdout).
    fn tmux(&self, args: &[&str]) -> (bool, String) {
        assert!(
            self.socket.starts_with(std::env::temp_dir())
                && self.socket.to_string_lossy().contains("pl-e2e-"),
            "refusing to run tmux outside the test directory"
        );
        let out = std::process::Command::new("tmux")
            .arg("-S")
            .arg(&self.socket)
            .args(["-f", "/dev/null"])
            .args(args)
            .env_remove("TMUX")
            .env_remove("TMUX_PANE")
            .output()
            .expect("tmux is installed");
        (
            out.status.success(),
            String::from_utf8_lossy(&out.stdout).into_owned(),
        )
    }

    fn ok(&self, args: &[&str]) -> String {
        let (ok, out) = self.tmux(args);
        assert!(ok, "tmux {args:?} failed");
        out
    }

    fn screen(&self, session: &str) -> String {
        self.ok(&["capture-pane", "-p", "-t", &format!("={session}:")])
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        let _ = self.tmux(&["kill-server"]);
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

#[derive(Default)]
struct Sink {
    events: Mutex<Vec<(String, serde_json::Value)>>,
}

impl EventSink for Sink {
    fn emit(&self, event: &str, payload: serde_json::Value) {
        self.events
            .lock()
            .unwrap()
            .push((event.to_string(), payload));
    }
}

impl Sink {
    fn all<T: serde::de::DeserializeOwned>(&self, event: &str) -> Vec<T> {
        self.events
            .lock()
            .unwrap()
            .iter()
            .filter(|(e, _)| e == event)
            .filter_map(|(_, v)| serde_json::from_value(v.clone()).ok())
            .collect()
    }

    fn roster(&self) -> Option<RosterEvent> {
        self.all::<RosterEvent>(EV_ROSTER)
            .into_iter()
            .rfind(|e| e.host_id == HOST)
    }

    /// The agent `key` in the latest roster, if the link is up and it is there.
    fn agent(&self, key: &str) -> Option<AgentInfo> {
        self.roster()
            .filter(|r| r.status == LinkStatus::Connected)?
            .agents
            .into_iter()
            .find(|a| a.key == key)
    }
}

async fn wait<T>(what: &str, secs: u64, mut f: impl FnMut() -> Option<T>) -> T {
    let end = Instant::now() + Duration::from_secs(secs);
    loop {
        if let Some(v) = f() {
            return v;
        }
        assert!(Instant::now() < end, "timed out waiting for {what}");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

fn watch(roster: &Roster, server: &Server) {
    roster
        .watch(vec![HostRef {
            id: HOST.into(),
            target: server.target(),
        }])
        .unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn roster_lists_agents_and_follows_their_turns() {
    let server = Server::new();
    server.ok(&[
        "new-session",
        "-d",
        "-s",
        "solo",
        "-x",
        "80",
        "-y",
        "24",
        "sh",
    ]);
    // Two sessions of one group share their windows: one agent.
    server.ok(&["new-session", "-d", "-t", "grp"]);
    server.ok(&["new-session", "-d", "-t", "grp"]);

    let sink = Arc::new(Sink::default());
    let roster = Roster::new(sink.clone());
    watch(&roster, &server);

    let first = wait("the first roster", 10, || {
        sink.roster().filter(|r| r.status == LinkStatus::Connected)
    })
    .await;
    let keys: Vec<&str> = first.agents.iter().map(|a| a.key.as_str()).collect();
    assert_eq!(
        keys,
        ["grp", "solo"],
        "the link's own session is not an agent"
    );
    let grp = &first.agents[0];
    assert_eq!(grp.sessions.len(), 2);
    assert!(grp.sessions.iter().all(|s| s.starts_with("grp-")));
    assert_eq!(grp.windows, 1);
    assert_eq!(first.agents[1].command, "sh");

    // Quiet at the second poll: its last turn ended at its last output.
    let solo = wait("solo to be seen quiet", 10, || {
        sink.agent("solo").filter(|a| a.turn_end.is_some())
    })
    .await;
    assert!(!solo.working);
    assert_eq!(solo.turn_end, Some(solo.activity));
    let before = solo.activity;

    // The other agent's shell has finished starting up (its prompt counts as output).
    wait("grp to be quiet", 20, || {
        sink.agent("grp")
            .filter(|a| !a.working && a.turn_end.is_some())
    })
    .await;

    // Six seconds of output: busy, then a turn that ended later than the previous one.
    server.ok(&[
        "send-keys",
        "-t",
        "=solo:",
        "for i in 1 2 3 4 5 6; do echo tick $i; sleep 1; done",
        "Enter",
    ]);
    wait("solo to be busy", 10, || {
        sink.agent("solo").filter(|a| a.working)
    })
    .await;
    assert!(!sink.agent("grp").unwrap().working, "only solo is busy");
    let done = wait("solo's turn to end", 20, || {
        sink.agent("solo")
            .filter(|a| !a.working && a.turn_end.is_some_and(|t| t > before))
    })
    .await;
    assert_eq!(done.turn_end, Some(done.activity));

    // A bell in a session nobody is attached to.
    assert!(!done.bell);
    server.ok(&["send-keys", "-t", "=solo:", "printf '\\a'", "Enter"]);
    wait("the bell", 10, || sink.agent("solo").filter(|a| a.bell)).await;

    // Watching the same host again (the UI reloaded) reports its roster again, unchanged or not.
    let seen = sink.all::<RosterEvent>(EV_ROSTER).len();
    watch(&roster, &server);
    wait("the roster again", 10, || {
        (sink.all::<RosterEvent>(EV_ROSTER).len() > seen).then_some(())
    })
    .await;
    assert!(sink.agent("solo").is_some());

    // Unwatching closes the link: nobody is attached to its session any more.
    roster.watch(vec![]).unwrap();
    wait("the link to detach", 10, || {
        server
            .ok(&["list-clients", "-F", "#{client_name}"])
            .trim()
            .is_empty()
            .then_some(())
    })
    .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn create_tag_rename_and_kill_an_agent() {
    let server = Server::new();
    server.ok(&["new-session", "-d", "-t", "grp"]);
    let sink = Arc::new(Sink::default());
    let roster = Roster::new(sink.clone());
    watch(&roster, &server);
    wait("the link", 10, || sink.agent("grp")).await;

    let work = server.dir.join("work dir");
    std::fs::create_dir_all(&work).unwrap();
    let work = work.canonicalize().unwrap();
    roster
        .create_agent(
            HOST,
            "newbie",
            Some(work.to_str().unwrap()),
            Some("echo hello-from-$((40+2))"),
        )
        .await
        .unwrap();
    // (Right after the session is made, tmux can still report the server's own directory for
    // the pane: its shell hasn't started yet. The next poll has the real one.)
    let a = wait("the new agent in its directory", 10, || {
        sink.agent("newbie")
            .filter(|a| a.cwd == work.to_string_lossy())
    })
    .await;
    assert_eq!(a.sessions, ["newbie"]);
    wait("its command to run", 15, || {
        server
            .screen("newbie")
            .contains("hello-from-42")
            .then_some(())
    })
    .await;

    // `~/` is the home directory of the tmux server, whatever the client's directory is.
    roster
        .create_agent(HOST, "at-home", Some("~/"), None)
        .await
        .unwrap();
    let home = PathBuf::from(std::env::var("HOME").unwrap())
        .canonicalize()
        .unwrap();
    wait("the second agent at home", 10, || {
        sink.agent("at-home")
            .filter(|a| PathBuf::from(&a.cwd).canonicalize().ok().as_ref() == Some(&home))
    })
    .await;

    // Names that are taken (by a session or by a group) or malformed are refused.
    for bad in ["newbie", "grp", "a b", "_hidden", ""] {
        assert!(
            roster.create_agent(HOST, bad, None, None).await.is_err(),
            "{bad:?} should be refused"
        );
    }
    assert!(
        roster
            .create_agent(HOST, "x", Some("a\nb"), None)
            .await
            .is_err()
    );
    assert!(
        roster
            .create_agent("other-host", "x", None, None)
            .await
            .is_err()
    );

    // The tag survives a rename on the host, so the friend can be found again.
    let id = "0f3a9c1e-1111-4222-8333-444455556666";
    roster
        .tag_agent(HOST, &["newbie".into()], id)
        .await
        .unwrap();
    wait("the tag", 10, || {
        sink.agent("newbie")
            .filter(|a| a.aid.as_deref() == Some(id))
    })
    .await;
    server.ok(&["rename-session", "-t", "=newbie", "renamed"]);
    let r = wait("the renamed agent", 10, || sink.agent("renamed")).await;
    assert_eq!(r.aid.as_deref(), Some(id));
    assert!(sink.agent("newbie").is_none());
    assert!(
        roster
            .tag_agent(HOST, &["renamed".into()], "not an id")
            .await
            .is_err()
    );

    assert!(
        roster
            .kill_agent(HOST, &["_paneline".into()])
            .await
            .is_err()
    );
    roster.kill_agent(HOST, &["renamed".into()]).await.unwrap();
    wait("the agent to be gone", 10, || {
        sink.roster()
            .filter(|r| r.status == LinkStatus::Connected)
            .filter(|r| !r.agents.iter().any(|a| a.key == "renamed"))
    })
    .await;
    assert!(sink.agent("grp").is_some() && sink.agent("at-home").is_some());
}

#[tokio::test(flavor = "multi_thread")]
async fn a_link_keeps_trying() {
    let server = Server::new();
    // The socket's directory doesn't exist yet: tmux fails, the link reports it and retries.
    let missing = server.dir.join("later");
    let late = Server {
        dir: missing.clone(),
        socket: missing.join("sock"),
    };
    let sink = Arc::new(Sink::default());
    let roster = Roster::new(sink.clone());
    watch(&roster, &late);
    let err = wait("the error", 10, || {
        sink.roster().filter(|r| r.status == LinkStatus::Error)
    })
    .await;
    assert!(err.agents.is_empty());

    std::fs::create_dir_all(&missing).unwrap();
    wait("the link to come up", 20, || {
        sink.roster().filter(|r| r.status == LinkStatus::Connected)
    })
    .await;
    late.ok(&["new-session", "-d", "-s", "worker", "sh"]);
    wait("an agent", 10, || sink.agent("worker")).await;

    // The tmux server dies (a reboot): the link reports it, then comes back by itself.
    let seen = sink.all::<RosterEvent>(EV_ROSTER).len();
    let _ = late.tmux(&["kill-server"]);
    wait("the drop", 10, || {
        sink.all::<RosterEvent>(EV_ROSTER)[seen..]
            .iter()
            .any(|r| r.status == LinkStatus::Error)
            .then_some(())
    })
    .await;
    let back = wait("the link to come back", 20, || {
        sink.roster().filter(|r| r.status == LinkStatus::Connected)
    })
    .await;
    assert!(back.agents.is_empty(), "the worker died with the server");
    roster.watch(vec![]).unwrap();
    drop(late); // kills the server it started, before `server` removes the directory
}

#[tokio::test(flavor = "multi_thread")]
async fn chat_attaches_only_to_sessions_that_exist() {
    let server = Server::new();
    server.ok(&[
        "new-session",
        "-d",
        "-s",
        "solo",
        "-x",
        "80",
        "-y",
        "24",
        "sh",
    ]);
    let sink = Arc::new(Sink::default());
    let manager = Manager::new(sink.clone());
    let state = |id: &str| {
        sink.all::<StateEvent>(EV_STATE)
            .into_iter()
            .rfind(|e| e.conn_id == id)
    };

    // A session that is gone: an error, and no empty session in its place.
    let ghost = manager
        .connect_with(server.target(), "ghost".into(), true)
        .await
        .unwrap();
    let e = wait("the failure", 10, || {
        state(&ghost).filter(|e| e.status == ConnStatus::Error)
    })
    .await;
    assert!(
        e.message.as_deref().unwrap_or("").contains("ghost"),
        "the message names the session: {:?}",
        e.message
    );
    assert!(!server.tmux(&["has-session", "-t", "=ghost"]).0);

    // One that exists: attach, type a line, see its output.
    let id = manager
        .connect_with(server.target(), "solo".into(), true)
        .await
        .unwrap();
    let layout = wait("the layout", 10, || {
        sink.all::<LayoutEvent>(EV_LAYOUT)
            .into_iter()
            .rfind(|e| e.conn_id == id)
    })
    .await;
    assert_eq!(layout.session_name, "solo");
    let pane = layout.windows[0].panes[0].id.clone();
    manager
        .send_input(&id, &pane, "echo chat-$((6*7))", false, true)
        .await
        .unwrap();
    wait("the output", 10, || {
        let text: Vec<u8> = sink
            .all::<OutputEvent>(EV_OUTPUT)
            .into_iter()
            .filter(|e| e.conn_id == id)
            .flat_map(|e| {
                base64::engine::general_purpose::STANDARD
                    .decode(e.data_b64)
                    .unwrap()
            })
            .collect();
        String::from_utf8_lossy(&text)
            .contains("chat-42")
            .then_some(())
    })
    .await;
    manager.disconnect(&id).await.unwrap();
    assert!(
        server.tmux(&["has-session", "-t", "=solo"]).0,
        "detaching ends nothing"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn forwarding_delivers_or_refuses() {
    let server = Server::new();
    // An "agent" that takes text: cat shows every line entered.
    server.ok(&[
        "new-session",
        "-d",
        "-s",
        "reader",
        "-x",
        "100",
        "-y",
        "30",
        "cat",
    ]);
    // One stopped at a permission menu, where Enter would mean "Yes".
    server.ok(&[
        "new-session",
        "-d",
        "-s",
        "asking",
        "-x",
        "100",
        "-y",
        "30",
        "printf 'Do you want to proceed?\\n ❯ 1. Yes\\n   2. No\\n'; exec cat",
    ]);
    // And a plain shell, which would run whatever arrives.
    server.ok(&["new-session", "-d", "-s", "shell", "sh"]);

    let sink = Arc::new(Sink::default());
    let roster = Roster::new(sink.clone());
    watch(&roster, &server);
    wait("the link", 10, || sink.agent("reader")).await;
    wait("the menu to be drawn", 10, || {
        server.screen("asking").contains("2. No").then_some(())
    })
    .await;

    let sent = roster
        .deliver(
            HOST,
            "reader",
            "第一行: 文稿\nsecond line, with 'quotes' and $HOME\n\n",
        )
        .await
        .unwrap();
    assert_eq!(sent, Delivery::Delivered);
    wait("the text to arrive", 10, || {
        let s = server.screen("reader");
        (s.contains("第一行: 文稿") && s.contains("second line, with 'quotes' and $HOME"))
            .then_some(())
    })
    .await;

    match roster
        .deliver(HOST, "asking", "must not arrive")
        .await
        .unwrap()
    {
        Delivery::WaitingApproval { excerpt } => {
            assert!(excerpt.contains("❯ 1. Yes"), "{excerpt}");
            assert!(excerpt.starts_with("Do you want to proceed?"), "{excerpt}");
        }
        other => panic!("expected a refusal, got {other:?}"),
    }
    assert_eq!(
        roster
            .deliver(HOST, "shell", "echo must-not-run")
            .await
            .unwrap(),
        Delivery::Shell {
            command: "sh".into()
        }
    );
    server.ok(&["copy-mode", "-t", "=reader:"]);
    assert_eq!(
        roster
            .deliver(HOST, "reader", "not in copy mode")
            .await
            .unwrap(),
        Delivery::CopyMode
    );
    server.ok(&["send-keys", "-t", "=reader:", "-X", "cancel"]);
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert!(!server.screen("asking").contains("must not arrive"));
    assert!(!server.screen("shell").contains("must-not-run"));
    assert!(!server.screen("reader").contains("not in copy mode"));

    assert!(roster.deliver(HOST, "ghost", "x").await.is_err());
    assert!(roster.deliver(HOST, "reader", " \n ").await.is_err());
    assert!(roster.deliver(HOST, "_paneline", "x").await.is_err());

    roster
        .publish_friends(HOST, &["planner".into(), "it's".into()])
        .await
        .unwrap();
    assert_eq!(
        server
            .ok(&["show-options", "-sqv", "@paneline_friends"])
            .trim(),
        "planner, it's"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn agents_prepare_cards_with_the_paneline_command() {
    let server = Server::new();
    let bin = server.dir.join("bin");
    crate::files::install_cli(&server.target(), Some(bin.to_str().unwrap()))
        .await
        .unwrap();
    let cli = bin.join("paneline");
    let mode =
        std::os::unix::fs::PermissionsExt::mode(&std::fs::metadata(&cli).unwrap().permissions());
    assert_eq!(mode & 0o111, 0o111, "installed executable");
    assert_eq!(
        std::fs::read_to_string(&cli).unwrap(),
        crate::files::CLI_SCRIPT
    );

    let draft = server.dir.join("drafts").join("to reader.md");
    std::fs::create_dir_all(draft.parent().unwrap()).unwrap();
    std::fs::write(&draft, "# 任务\n\n请按 `plan.md` 执行。\n").unwrap();

    server.ok(&["new-session", "-d", "-t", "sender"]); // a session group, like the real ones
    let sink = Arc::new(Sink::default());
    let roster = Roster::new(sink.clone());
    watch(&roster, &server);
    let session = wait("the link", 10, || sink.agent("sender")).await.sessions[0].clone();
    roster
        .publish_friends(HOST, &["reader".into(), "other".into()])
        .await
        .unwrap();

    let cards = || sink.all::<CardEvent>(EV_CARD);
    let run =
        |line: String| server.ok(&["send-keys", "-t", &format!("={session}:"), &line, "Enter"]);
    let cli = cli.to_str().unwrap().to_string();

    // From a file: the card names the sender (its group), the recipient, the file; has the text.
    run(format!(
        "cd '{}' && sh '{cli}' send reader -f 'to reader.md'",
        draft.parent().unwrap().display()
    ));
    let c = wait("the first card", 15, || cards().into_iter().next()).await;
    assert_eq!(
        (c.host_id.as_str(), c.from.as_str(), c.to.as_str()),
        (HOST, "sender", "reader")
    );
    assert_eq!(
        PathBuf::from(c.source.clone().unwrap())
            .canonicalize()
            .unwrap(),
        draft.canonicalize().unwrap()
    );
    assert_eq!(c.body, "# 任务\n\n请按 `plan.md` 执行。");

    // From stdin: no source.
    run(format!("printf 'line1\\nline2\\n' | sh '{cli}' send other"));
    let c2 = wait("the second card", 15, || cards().into_iter().nth(1)).await;
    assert_eq!(
        (c2.to.as_str(), c2.source.clone(), c2.body.as_str()),
        ("other", None, "line1\nline2")
    );
    assert_ne!(c.id, c2.id);

    // Nothing was delivered anywhere, each card came once, and the buffers are gone.
    tokio::time::sleep(Duration::from_secs(3)).await;
    assert_eq!(cards().len(), 2);
    assert!(
        !server
            .ok(&["list-buffers", "-F", "#{buffer_name}"])
            .contains("paneline-out-")
    );

    // `paneline who`, an empty message and a missing file: said on the spot, no card.
    let out = server.dir.join("who.txt");
    run(format!(
        "sh '{cli}' who > '{o}'; : | sh '{cli}' send reader 2>> '{o}'; sh '{cli}' send reader -f /nope 2>> '{o}'; echo done >> '{o}'",
        o = out.display()
    ));
    let said = wait("the command's output", 15, || {
        std::fs::read_to_string(&out)
            .ok()
            .filter(|t| t.contains("done"))
    })
    .await;
    assert!(said.starts_with("reader, other\n"), "{said}");
    assert!(
        said.contains("nothing to send") && said.contains("no such file: /nope"),
        "{said}"
    );
    tokio::time::sleep(Duration::from_secs(3)).await;
    assert_eq!(cards().len(), 2);
}

#[tokio::test(flavor = "multi_thread")]
async fn draft_files_are_read_from_the_host() {
    let server = Server::new();
    let t = server.target();
    let dir = server.dir.join("proj dir");
    std::fs::create_dir_all(dir.join("drafts")).unwrap();
    let cwd = dir.to_str().unwrap();
    std::fs::write(dir.join("drafts/a b.md"), "文稿 one\n$HOME 'x' \"y\"\n").unwrap();
    std::fs::write(dir.join("big.txt"), vec![b'a'; crate::files::TEXT_MAX + 1]).unwrap();
    std::fs::write(dir.join("ok.txt"), vec![b'a'; crate::files::TEXT_MAX]).unwrap();
    std::fs::write(dir.join("bin.dat"), [1u8, 0, 2]).unwrap();
    std::fs::write(dir.join("latin1.txt"), [0xe9u8, b'\n']).unwrap();

    let read = |p: &'static str| crate::files::read_text(&t, cwd, p);
    assert_eq!(
        read("drafts/a b.md").await.unwrap(),
        "文稿 one\n$HOME 'x' \"y\"\n"
    );
    let abs = dir.join("drafts/a b.md");
    assert_eq!(
        crate::files::read_text(&t, "/", abs.to_str().unwrap())
            .await
            .unwrap()
            .len(),
        read("drafts/a b.md").await.unwrap().len()
    );
    assert_eq!(read("ok.txt").await.unwrap().len(), crate::files::TEXT_MAX);
    let err = |r: crate::error::AppResult<String>| r.unwrap_err().to_string();
    assert!(err(read("big.txt").await).contains("文件太长"));
    assert!(err(read("bin.dat").await).contains("不是文本文件"));
    assert!(err(read("latin1.txt").await).contains("UTF-8"));
    assert!(err(read("missing.md").await).contains("no such file: missing.md"));
    assert!(err(read("drafts").await).contains("no such file"));
    assert!(read("").await.is_err());
    assert!(crate::files::read_text(&t, cwd, "a\nb").await.is_err());
    // Whether `paneline` is on this machine's PATH is not ours to assert; the call works.
    crate::files::cli_installed(&t).await.unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn a_resize_takes_the_window_back_from_a_later_client() {
    let server = Server::new();
    server.ok(&[
        "new-session",
        "-d",
        "-s",
        "solo",
        "-x",
        "80",
        "-y",
        "24",
        "sh",
    ]);
    let size = || {
        server
            .ok(&[
                "list-windows",
                "-t",
                "=solo",
                "-F",
                "#{window_width}x#{window_height}",
            ])
            .trim()
            .to_string()
    };
    let sink = Arc::new(Sink::default());
    let manager = Manager::new(sink.clone());
    let connected = |id: String| {
        let sink = sink.clone();
        async move {
            wait("the connection", 10, || {
                sink.all::<StateEvent>(EV_STATE)
                    .into_iter()
                    .rfind(|e| e.conn_id == id && e.status == ConnStatus::Connected)
            })
            .await;
        }
    };

    // An older client (a chat left open, another PaneLine) and a newer one on the same session.
    let old = manager
        .connect_with(server.target(), "solo".into(), true)
        .await
        .unwrap();
    connected(old.clone()).await;
    manager.resize(&old, 100, 30).await.unwrap();
    wait("the first size", 10, || (size() == "100x30").then_some(())).await;

    let new = manager
        .connect_with(server.target(), "solo".into(), true)
        .await
        .unwrap();
    connected(new.clone()).await;
    manager.resize(&new, 120, 40).await.unwrap();
    wait("the newer client's size", 10, || {
        (size() == "120x40").then_some(())
    })
    .await;

    // tmux listens to the client that attached last; a resize from the older one claims the
    // window back (without it the window would stay 120x40).
    manager.resize(&old, 90, 28).await.unwrap();
    wait("the older client's size", 10, || {
        (size() == "90x28").then_some(())
    })
    .await;
    manager.resize(&new, 130, 42).await.unwrap();
    wait("the newer client again", 10, || {
        (size() == "130x42").then_some(())
    })
    .await;

    // Quitting detaches everything we attached.
    manager.disconnect_all().await;
    wait("no client left", 10, || {
        server
            .ok(&["list-clients", "-F", "#{client_name}"])
            .trim()
            .is_empty()
            .then_some(())
    })
    .await;
    assert!(server.tmux(&["has-session", "-t", "=solo"]).0);
}
