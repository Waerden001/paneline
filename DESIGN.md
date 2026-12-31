# PaneLine — design

PaneLine is instant messaging where the friends are agents in tmux sessions: a desktop client
(Tauri 2 + SvelteKit SPA + TypeScript) forked from PaneLine 0.4.0, whose **persistent remote
terminals with lag-free typing** it keeps unchanged as the chat view. What the product is: `README.md`.
This file is the code-level contract. The sections up to "UI" describe the
PaneLine base (still accurate); "PaneLine additions" at the end describes what was added.

- **Persistence** comes from tmux on the server. The app holds one long-lived
  `ssh <target> -- tmux -C new-session -A -s <session>` process per connection and speaks
  **tmux control mode** over its stdin/stdout. Closing the app or losing the network never
  kills anything on the server; reconnecting re-attaches.
- **Low lag** comes from a **local input line** (the composer). You type and edit locally;
  Enter sends the whole line in one write. Raw mode passes individual keys through for
  Ctrl-C, arrows, Tab, full-screen programs and menus.
- PaneLine runs the **system `ssh`** (never an SSH library): if `ssh <args>` works in the
  user's terminal it works in the app, with the same error text when it doesn't.
- Server requirements: `sshd` + `tmux` (3.x). Nothing else is installed on the server.

Non-goals (for now): mosh-style prediction, remote file editing, Claude-specific modes,
a dark app theme (the terminal has colour presets, `src/lib/themes.ts`), mobile.

## Layout

```
src-tauri/src/
  lib.rs, state.rs, commands.rs, error.rs, types.rs   architect (shared contract)
  ssh/   mod.rs config.rs parse.rs store.rs           agent "ssh"
  tmux/  mod.rs protocol.rs (+ more files as needed)  agent "tmux"
src/
  lib/api.ts                                           architect (contract, mirrors types.rs)
  lib/**  routes/**  (all other UI files)              agent "ui"
```

Rules for everyone:

- Do not change `types.rs`, `api.ts`, `commands.rs`, `lib.rs`, `state.rs`, `error.rs` or the
  public signatures in `ssh/mod.rs` / `tmux/mod.rs`. If the contract is wrong, say so in your
  final report instead of changing it.
- Do not edit files owned by another agent. Adding a dependency is fine (`cargo add` /
  `npm install`), mention it in your report.
- No listening sockets, no TCP servers. The Vite dev server is loopback-only (`127.0.0.1:1420`).
- App chrome is light only; terminal colours come from presets in `src/lib/themes.ts`
  (saved as `terminalTheme` in settings.json).
- Do not commit; the architect commits.

## Backend contract

Commands (`commands.rs`, invoked from `api.ts`): `list_hosts`, `resolve_host`,
`parse_ssh_command`, `save_connection`, `delete_connection`, `test_connection`, `list_sessions`,
`kill_session`, `connect`,
`disconnect`, `send_input`, `send_raw`, `resize`, `tmux_action`, `request_restore`.

Events (backend → UI), payloads in `types.rs`:

- `pl://state` `{connId, status, message}` — connecting / connected / reconnecting / disconnected / error
- `pl://layout` `{connId, sessionName, windows[{id,index,name,active,panes[...]}]}` — full snapshot, sent on every change
- `pl://restore` `{connId, paneId, dataB64, cursorX, cursorY, alternate}` — full redraw of a pane
- `pl://output` `{connId, paneId, dataB64}` — raw pane output bytes

### ssh

- `ssh_program()`, `base_options()` (`BatchMode=yes`, `ConnectTimeout=10`,
  `ServerAliveInterval=15`, `ServerAliveCountMax=3`), `target_args()`, `build_command()`
  are implemented in `ssh/mod.rs` and used by the tmux agent.
- `config::list_hosts`: `Host` names from `~/.ssh/config` and `Include`d files (globs,
  relative to `~/.ssh`), skipping patterns containing `*`, `?` or starting with `!`.
  `Match` blocks are ignored for listing. Order as in the file, de-duplicated.
- `resolve`: run `ssh -G <target_args>` and read `hostname`, `user`, `port`,
  `identityfile` (all), `proxyjump`.
- `parse::parse`: split like a shell (`shell-words`), accept an optional leading `ssh`,
  flags `-p -i -l -J -o` (also attached forms like `-p2222`, `-oKey=Value`), `user@host`,
  `host`, ignore `-t/-T/-A/-v/-4/-6/-C`. Reject anything else, a remote command, and `-o` keys not on the allowlist
  (`Port, User, IdentityFile, IdentitiesOnly, ProxyJump, ServerAliveInterval,
ServerAliveCountMax, ConnectTimeout, StrictHostKeyChecking, UserKnownHostsFile,
HostKeyAlias, AddKeysToAgent, Compression, IPQoS`). Never allow `ProxyCommand`,
  `LocalCommand`, `PermitLocalCommand`, `KnownHostsCommand`, `Match`.
  If the result has only a host (no other flags) and that host is a ~/.ssh/config alias,
  return `Alias`, else `Manual`.
- `store::Store`: JSON array in `<app config dir>/connections.json`, atomic write
  (temp file + rename).
- `test_connection`: one `ssh` round trip with a remote script printing markers
  (`uname -sm`, `/etc/os-release` PRETTY_NAME, `tmux -V`, `claude --version`), 20 s timeout;
  `error` = ssh's stderr verbatim when it fails.

### tmux (control mode)

- Spawn: `ssh::build_command(target, &[], "tmux -C new-session -A -s <session>")` with
  stdin/stdout/stderr piped. Verify empirically whether `-C` works without a TTY; if a TTY
  is needed use `-tt` + `-CC` and handle the DCS wrapper (`ESC P1000p` … `ESC \`) and CRLF.
  Validate `session` (letters, digits, `-`, `_`, `.`).
- Protocol: replies are `%begin <ts> <num> <flags>` … `%end|%error <ts> <num> <flags>`, one per
  command, in order. Notifications: `%output %<pane> <data>` (octal escapes `\ooo` for bytes
  < 0x20 and `\\`), `%extended-output`, `%window-add`, `%window-close`, `%unlinked-window-*`,
  `%window-renamed`, `%layout-change`, `%session-changed`, `%session-window-changed`,
  `%window-pane-changed`, `%pane-mode-changed`, `%sessions-changed`, `%exit`, `%pause`,
  `%continue`. Unknown lines are ignored.
- Layout snapshot via `list-windows -F` and `list-panes -s -F` with a safe separator; emit
  `pl://layout` after attach and whenever a window/pane/layout notification arrives (debounced).
- Restore a pane: `capture-pane -p -e -N -t <pane> -S -2000` (and `-a` if `#{alternate_on}`),
  `display -p -t <pane> '#{cursor_x} #{cursor_y} #{alternate_on}'`; emit `pl://restore`.
  Lines from capture-pane are joined with `\r\n`.
- Input: typed text and raw keys go through `send-keys -t <pane> -H <hex bytes>`, chunked
  (≤ 1024 bytes per command). `send_input(bracketed=true)` means "deliver as a paste":
  `set-buffer` (octal-escaped double-quoted chunks) + `paste-buffer -p -d`, so tmux adds
  bracketed-paste markers only if the pane's program enabled them. `send_raw`: xterm data as-is.
  The UI sends everything for a connection through one ordered queue and merges raw keys
  while a send is in flight.
- Size: `refresh-client -C <cols>,<rows>` (tmux 3.x syntax; verify `x` vs `,`).
- Reconnect: if ssh dies and the user didn't disconnect, emit `reconnecting`, retry with
  backoff 1, 2, 5, 10, 10 … s (reset only after an attach that lasted 30 s), re-attach,
  re-send the last size, re-emit layout and restore every pane. A bare `%exit` (session
  killed, last window closed, detached elsewhere) ends in `disconnected` instead of silently
  creating a new session. `disconnect` sends `detach-client` (then kills ssh) and emits
  `disconnected`. Reply blocks with flags 0 (from the user's tmux hooks) are ignored.
- Flow control: `refresh-client -f pause-after=…` is optional; not required for v1.

### sessions

- `list_sessions` / `kill_session` run a one-off `ssh -T` call (not the control-mode
  connection) with the same remote preamble as attach (`~/.local/bin` first on PATH, tmux
  version check, UTF-8). "No server running" means an empty list. Kill uses the exact-match
  target `-t "=name"` (quoted for zsh login shells).
- The default session name is `paneline` (`tmux::DEFAULT_SESSION`).

### settings

- `get_settings`, `set_host_hidden`, `mark_host_working`; stored in
  `<app config dir>/settings.json` (`hiddenHosts`, `workingHosts`, host ids from `HostEntry.id`).
- The UI only runs `list_sessions` automatically for hosts in `workingHosts`; a host is added
  after a successful Test, session listing or connect.

## UI

- Left sidebar: Hosts (from ssh config + saved), "New connection" (form / paste-a-command
  tab, Test button showing ssh's own error text), active connection with status dot.
- Main: tab bar of tmux windows (+ new window), pane switcher when a window has several panes
  (only the active pane is rendered in v1), xterm.js terminal (fit addon), reconnect banner.
- Bottom: composer. Enter sends, Shift+Enter newline, local history (↑/↓ at the edges).
  Single-line short text is sent as keys + CR; long or multi-line text as bracketed paste
  when the pane has bracketed paste on (xterm `modes.bracketedPasteMode`), then CR.
  Raw-mode toggle (Ctrl+`), auto-on while the pane is on the alternate screen; quick keys:
  Esc, Ctrl-C, Tab, ↑, ↓, 1, 2, 3, ⏎.
- Light, clean, native-feeling: system UI font for chrome, SF Mono/Menlo for terminal.

## PaneLine additions

### Build: the `app` cargo feature

`src-tauri` builds two ways. With the default feature `app` it is the Tauri application
(`commands.rs`, `state.rs`, `tray.rs`, `run()`). Without it (`--no-default-features`) it is the
plain backend library: ssh, tmux, roster, address book, files. That builds and tests on a Linux
box with no WebKit, which is where most development happens:

```bash
cd src-tauri
cargo test --no-default-features                      # unit + end-to-end tests (needs tmux)
cargo clippy --no-default-features --all-targets -- -D warnings
cd .. && scripts/check-mac.sh    # type-check and lint the Tauri layer for macOS, from Linux
scripts/check-win.sh             # the same for Windows
```

### Whose size, and what stays behind

tmux's default `window-size latest` lets one client decide a window's size: among terminal
clients the one typed in last; a control client only when it attaches. So a chat connection
that attached before another client could never resize the window again. `Conn::resize`
therefore follows the size with `switch-client` (no target: its own session again), which
makes it the deciding client without detaching anyone, and the UI asks again (`claim`) when
a chat comes into view or the app comes back to the front.

No client of ours may stay attached once we are gone: an orphan keeps a session's size
pinned for days. Three layers: `RunEvent::Exit` detaches every chat and link; on Windows,
where children outlive a parent that is killed, `job.rs` puts the process in a kill-on-close
job; and `tauri-plugin-single-instance` keeps a second launch from becoming a second set of
connections.

### The mouse

A program may ask the terminal to report the mouse (Codex does). In raw mode xterm does as
asked. In input-box mode `terminals.ts` notes the request but keeps it from xterm (a CSI
hook), so dragging selects text; a wheel listener turns the wheel into mouse reports for the
program, which scrolls its own view. `syncMouse` applies the right state when raw mode
changes or a pane is redrawn; its own mode changes carry a marker parameter so the hook
doesn't take them for the program's.

### When raw mode switches on by itself

Raw mode (every key goes to the pane) is what the user chose, else automatic: on while a
program that _switched_ to the alternate screen is up (vim, less, htop). A pane that was
already on the alternate screen when it was drawn from tmux is the agent's own interface
(Codex draws there) and keeps the input box; so does a friend for whom the user went back to
the input box under a full-screen program before (`paneline.preferInput` in localStorage).
A redraw resets xterm to the normal screen and puts it back: `terminals.ts` reports no
screen switch for that (`restoring`), otherwise every resize would undo the user's choice.

### Speech to text (`voice.rs`)

The UI records in the webview (`getUserMedia` + `MediaRecorder`), resamples to a WAV (PCM,
16 kHz, 16 bit, mono) and calls `transcribe(audioB64)`; the text comes back and is inserted
into the input line. Nothing is sent by voice.

- `local` engine: whisper.cpp through `whisper-rs`, behind the cargo feature `voice`. Release
  builds turn it on (`build.features` in `tauri.conf.json`); plain `cargo` commands and the
  cross-checks leave it off, so they need no C++ toolchain for the target. On macOS it runs on
  the GPU (Metal). The loaded model is kept between recordings. Two things were measured to
  matter: the encoder is given only the frames that hold audio (`audio_ctx`), about three times
  faster for a 10 s recording on a CPU; and the initial prompt, in simplified Chinese with the
  user's vocabulary, fixes script, punctuation and the spelling of terms.
- `server` engine: an OpenAI-compatible `/audio/transcriptions` endpoint. The request is made
  by the system `curl`, with its config (URL, key, form fields) on stdin so the key is not on a
  command line. A server on this machine or a private network is reached without a proxy.
- Models (`small`, `large-v3-turbo`, quantised) are downloaded by the system `curl` into
  `<app local data dir>/models`, from Hugging Face or, when that doesn't answer, hf-mirror.com;
  progress is `pl://voice-download`. A file is installed only when its size matches.
- Recordings shorter than 0.3 s, longer than 5 min, or silent are refused with a message.
- Try it from a shell: `cargo run --no-default-features --features voice --example voice_check`
  (see the file's header). Building with `voice` on a machine without libclang needs
  `WHISPER_DONT_GENERATE_BINDINGS=1`.

### Languages

Chinese (default) and English, chosen in the appearance popover and stored as
`settings.language`. The UI words its own texts (`src/lib/i18n.svelte.ts`, `t(zh, en)` at each
string). The backend words only a few (`lang.rs`): validation errors of the address book, new
agents, forwarding and draft files, the tray menu and the local host's name; `set_language`
switches them and re-labels the tray. What ssh and tmux say is shown as it arrives.

### Platforms and releases

macOS and Windows. Platform differences live in a few places: `src/lib/platform.ts` (the
shortcut modifier: ⌘ on a Mac, Ctrl+Shift elsewhere, since plain Ctrl combinations belong to
the program in the terminal), `ssh::no_console` (no console window per ssh process on Windows),
`tray.rs` (template icon on macOS, app icon elsewhere), `lib.rs` (the Dock reopen event is
macOS-only), and `list_hosts` (the local host exists on Unix only).

`.github/workflows/claude-release.yml` runs on a tag `claude-v<version>`: it checks the tag
against `tauri.conf.json`, creates a pre-release, then builds on GitHub's macOS and Windows
machines in parallel and uploads `PaneLine-<version>-universal.dmg` / `.zip` and
`PaneLine-<version>-windows-x64-setup.exe`. `claude-ci.yml` runs on pushes to `claude-dev`: formatting, types and the backend tests
(with tmux) on Linux; that the app compiles and passes clippy on macOS and Windows.
The branch `main` and tags `v*` of this repository belong to another PaneLine variant with its
own `release.yml`; a tag runs only the workflows of the commit it points to, so the two never
trigger each other.

### The local host

`ConnTarget::Local { tmux_socket }` runs commands with `sh -c` on this machine instead of
`ssh`. Which tmux server they reach is decided by `$TMUX` alone (removed = the default server;
set to `tmux_socket` = that server). `list_hosts` ends with a built-in entry `local` ("本机").

**Test safety rule.** The machines this is developed on hold real work in their default tmux
server. Under `cfg(test)`, `ssh::local_command` refuses every socket that is not inside a
`pl-e2e-*` directory under the temp dir, and the test harness names its socket with `tmux -S`.
`TMUX_TMPDIR` must not be used for isolation: tmux silently falls back to the default socket
when that directory is missing.

### Roster: one link per host (`tmux/roster.rs`)

`watch_hosts(hosts)` sets the hosts to keep a link to. A link is a control-mode connection to
the idle session `_paneline` (created on first use, never listed as an agent). A control client
sees every session of the server and can act on any of them; only pane output is limited to its
own session. Every 2 s (and after our own actions) the link runs `list-panes -a` and emits
`pl://roster {hostId, status, message, agents[]}` when anything changed.

- One agent = one tmux **session group** (sessions made with `new-session -t <group>` share
  their windows) or a lone session. `key` = group or session name; `sessions` = members, most
  recently used first; `sessions[0]` is the one to attach to.
- `working` / `turnEnd` come from how `window_activity` moves between polls (`Tracker`), never
  from a clock. A spell of output counts once new output was seen in at least 2 polls (one
  quiet poll in between is allowed): the agent is `working` from then until 2 polls pass
  without output, and `turnEnd` becomes the activity time at which it went quiet. A single
  poll with output is a blip and changes nothing: an idle Codex redraws itself about once a
  minute, a status line refreshes, a resize causes a repaint. First seen quiet:
  `turnEnd = activity`. (The UI shows a friend as working at once for a few seconds after a
  message is sent to it, to cover the two polls.)
- A full-screen program (`fullscreen`: the shown pane is on the alternate screen, as Codex is)
  gets no `turnEnd` from the time before the link saw it: such programs redraw while idle, so
  their last output is no sign of a turn. Turns seen live count for every program.
- The chat list is ordered by the last interaction on the UI's own clock: a message you sent
  (`lastUsed`; keys typed in raw mode count) or a turn the UI saw end (`repliedAt`, kept in
  localStorage). Host-reported times don't order the list.
- `bell` = tmux's `window_bell_flag`.
- A link never gives up: `status: error` with ssh's or tmux's message, then retries (3 s … 60 s).
- Actions over the link: `create_agent` (name must be free as a session and as a group; `~/` is
  resolved against the server's HOME; the command is typed into the new shell), `kill_agent`,
  `tag_agent` (`@paneline_id` = friend id on the session, so a renamed agent is found again).

Looking at an agent is a separate connection (`connect(target, session, attachOnly = true)`):
`attach-session -t =name`, which fails instead of creating the session.

### Address book (`book.rs`)

`friends.json` = `{friends[], groups[]}`; `drafts.json` = unsent composer text per friend;
`sent.jsonl` = one line per forwarded message (who, to whom, how long; not the text). All in the
app config dir, atomic writes. Friend names are unique case-insensitively; a taken name becomes
`name@host`, then `name-2`. A new friend counts as seen now. Removing a friend removes it from
its groups and drops its draft; it never touches the session.

### Forwarding

- `deliver(hostId, session, text, note)` pastes `text` into the active pane of `session` over
  the link and presses Enter. It refuses, sending nothing, when the pane runs a shell
  (`shell`), is in copy mode (`copyMode`), or shows a prompt where Enter would choose something
  (`waitingApproval`, with the prompt's text). The prompt check (`protocol::approval_menu`) looks
  at shape only: the bottom-most line starting with a cursor (`❯ › >`) is a numbered option
  directly followed by the next number; or the last line asks `(y/n)`. It runs again after the
  paste, before the Enter.
- `read_remote_text(target, cwd, path)`: a draft file's text (up to 400 KB, UTF-8), one
  short-lived ssh, path sent on stdin.
- Cards from agents: `resources/paneline.sh`, installed as `~/.local/bin/paneline` by
  `install_cli`. `paneline send <friend> -f <file>` puts one base64 line into a tmux buffer
  named `paneline-out-<id>`; the link's poll picks such buffers up, deletes them and emits
  `pl://card {hostId, id, from, to, source, body}`. The command delivers nothing itself.
  `paneline who` prints the names published with `publish_friends`.
