//! Shared types between the Rust backend and the web UI.
//! OWNER: architect. Change only by agreement; mirrored in `src/lib/api.ts`.
use serde::{Deserialize, Serialize};

/// Where to SSH to. Either an alias from ~/.ssh/config, or manually entered fields.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ConnTarget {
    /// `ssh <alias>`; everything else comes from ~/.ssh/config.
    #[serde(rename_all = "camelCase")]
    Alias { alias: String },
    /// Manually entered: `ssh [-l user] [-p port] [-i identity] [-J jump] [-o K=V]... host`
    #[serde(rename_all = "camelCase")]
    Manual {
        host: String,
        user: Option<String>,
        port: Option<u16>,
        identity_file: Option<String>,
        proxy_jump: Option<String>,
        /// Allowlisted `-o Key=Value` options only (see ssh::parse).
        #[serde(default)]
        options: Vec<(String, String)>,
    },
    /// This machine's own tmux (no ssh).
    #[serde(rename_all = "camelCase")]
    Local {
        /// Socket of an isolated tmux server (tests). None = the user's default server.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        tmux_socket: Option<String>,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum HostSource {
    SshConfig,
    Saved,
    /// The built-in "this Mac" entry (`ConnTarget::Local`).
    Local,
}

/// `HostEntry.id` of the built-in local host.
pub const LOCAL_HOST_ID: &str = "local";

/// One row in the connection picker.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HostEntry {
    /// Stable id: `cfg:<alias>` for ssh_config hosts, the saved connection's uuid otherwise.
    pub id: String,
    pub name: String,
    pub source: HostSource,
    pub target: ConnTarget,
}

/// Effective settings as OpenSSH resolves them (`ssh -G`).
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HostDetails {
    pub hostname: String,
    pub user: String,
    pub port: u16,
    pub identity_files: Vec<String>,
    pub proxy_jump: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedConnection {
    pub id: String,
    pub name: String,
    pub target: ConnTarget,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TestResult {
    pub ok: bool,
    pub latency_ms: Option<u64>,
    pub os: Option<String>,
    pub tmux_version: Option<String>,
    pub claude_version: Option<String>,
    /// ssh's own stderr (verbatim, trimmed) when the test failed.
    pub error: Option<String>,
}

/// One tmux session on a host (for the session manager in host details).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionInfo {
    pub name: String,
    pub windows: u32,
    /// Number of clients attached right now (PaneLine's own connection counts).
    pub attached: u32,
    /// Unix seconds.
    pub created: i64,
    /// Unix seconds of the last activity.
    pub activity: i64,
}

// ---------- tmux / live session ----------

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaneInfo {
    pub id: String, // "%3"
    pub index: u32,
    pub active: bool,
    pub width: u16,
    pub height: u16,
    pub title: String,
    pub current_command: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowInfo {
    pub id: String, // "@1"
    pub index: u32,
    pub name: String,
    pub active: bool,
    pub panes: Vec<PaneInfo>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ConnStatus {
    Connecting,
    Connected,
    Reconnecting,
    Disconnected,
    Error,
}

/// Actions on the tmux session.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum TmuxAction {
    NewWindow,
    #[serde(rename_all = "camelCase")]
    SelectWindow {
        window_id: String,
    },
    #[serde(rename_all = "camelCase")]
    SelectPane {
        pane_id: String,
    },
    #[serde(rename_all = "camelCase")]
    KillWindow {
        window_id: String,
    },
    #[serde(rename_all = "camelCase")]
    RenameWindow {
        window_id: String,
        name: String,
    },
}

// ---------- roster: every agent on a host, seen over the host link ----------

/// One agent = one tmux session group (sessions created with `new-session -t <group>` share
/// their windows), or a single session that has no group.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentInfo {
    /// Session group name, or the session name when it has no group. Unique per host.
    pub key: String,
    /// Member session names, most recently active first; `sessions[0]` is the one to attach to.
    pub sessions: Vec<String>,
    /// The `@paneline_id` user option (the friend id, set when the agent was added), if any.
    pub aid: Option<String>,
    /// Clients attached across member sessions (PaneLine's own chat connection counts).
    pub attached: u32,
    /// Unix seconds.
    pub created: i64,
    /// Unix seconds of the last output in any of its windows (the host's clock).
    pub activity: i64,
    /// Output kept coming over the last polls: the agent is busy.
    pub working: bool,
    /// `activity` at the moment it last went from working to quiet (a turn ended: it finished
    /// or is asking something). When first seen quiet: `activity`, unless it is a full-screen
    /// program, whose last output says nothing (those redraw themselves while idle).
    pub turn_end: Option<i64>,
    /// A window rang the bell and hasn't been looked at since.
    pub bell: bool,
    /// The shown pane is on the alternate screen: a full-screen program (Codex, vim).
    pub fullscreen: bool,
    /// Active pane of the active window, and what runs there.
    pub pane_id: String,
    pub command: String,
    pub cwd: String,
    pub title: String,
    pub windows: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LinkStatus {
    Connecting,
    Connected,
    /// Not reachable right now; the link keeps retrying. `message` says why.
    Error,
}

/// A host to keep a link to (`watch_hosts`).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HostRef {
    pub id: String,
    pub target: ConnTarget,
}

// ---------- address book: friends and groups (friends.json) ----------

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Friend {
    pub id: String,
    /// `HostEntry.id` of the host it lives on.
    pub host_id: String,
    /// `AgentInfo.key` on that host.
    pub key: String,
    /// Display name, unique among friends (case-insensitive).
    pub name: String,
    /// Emoji shown as the avatar; None = initials on a colour derived from the name.
    #[serde(default)]
    pub avatar: Option<String>,
    #[serde(default)]
    pub pinned: bool,
    #[serde(default)]
    pub muted: bool,
    /// Unix seconds when its chat was last on screen (unread = a turn ended after this).
    #[serde(default)]
    pub last_seen: i64,
    /// Unix seconds of the last message you sent it (ordering of the chat list).
    #[serde(default)]
    pub last_used: i64,
    #[serde(default)]
    pub added_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Group {
    pub id: String,
    /// Unique among groups (case-insensitive).
    pub name: String,
    /// Friend ids. A friend may be in any number of groups.
    #[serde(default)]
    pub members: Vec<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Book {
    pub friends: Vec<Friend>,
    pub groups: Vec<Group>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewFriend {
    pub host_id: String,
    pub key: String,
    /// Wanted display name; made unique by appending `@host` / a number when taken.
    pub name: String,
    /// Shown in a disambiguated name (`name@host_name`).
    pub host_name: String,
}

/// Fields to change on a friend; absent = keep.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct FriendPatch {
    pub name: Option<String>,
    /// `Some("")` clears the avatar.
    pub avatar: Option<String>,
    pub pinned: Option<bool>,
    pub muted: Option<bool>,
    /// The agent was renamed on the host (found again by its `@paneline_id`).
    pub key: Option<String>,
    pub last_used: Option<i64>,
}

// ---------- events (backend -> UI) ----------
pub const EV_OUTPUT: &str = "pl://output";
pub const EV_STATE: &str = "pl://state";
pub const EV_LAYOUT: &str = "pl://layout";
pub const EV_RESTORE: &str = "pl://restore";
pub const EV_ROSTER: &str = "pl://roster";
pub const EV_CARD: &str = "pl://card";

/// A message an agent prepared with `paneline send`, waiting for the human to review and send.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CardEvent {
    pub host_id: String,
    /// Unique per host.
    pub id: String,
    /// `AgentInfo.key` of the agent that prepared it.
    pub from: String,
    /// The recipient as the agent wrote it (a friend's name, to be matched by the UI).
    pub to: String,
    /// Absolute path of the file the text came from, if it came from one.
    pub source: Option<String>,
    pub body: String,
}

/// What happened to a forwarded message (`deliver`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum Delivery {
    /// Pasted into the recipient's input and entered.
    Delivered,
    /// Not sent: the recipient is at a prompt where Enter would choose something (a
    /// permission or plan menu, a yes/no question). `excerpt` is that prompt.
    #[serde(rename_all = "camelCase")]
    WaitingApproval { excerpt: String },
    /// Not sent: the pane runs a shell, which would execute the text.
    #[serde(rename_all = "camelCase")]
    Shell { command: String },
    /// Not sent: the pane is in tmux copy mode, where keys don't reach the program.
    CopyMode,
}

/// One line of the sent log (`sent.jsonl`).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SentNote {
    /// Friend name the text came from (a forwarded card); None = written by you.
    pub from: Option<String>,
    /// Friend name it went to.
    pub to: String,
    /// File the text came from, if any.
    pub source: Option<String>,
}

/// Everything known about one host's agents; sent whenever anything in it changes.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RosterEvent {
    pub host_id: String,
    pub status: LinkStatus,
    pub message: Option<String>,
    /// Empty unless `status` is connected.
    pub agents: Vec<AgentInfo>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OutputEvent {
    pub conn_id: String,
    pub pane_id: String,
    /// Raw pane bytes, base64 (may split UTF-8 sequences; the UI writes bytes to xterm).
    pub data_b64: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StateEvent {
    pub conn_id: String,
    pub status: ConnStatus,
    pub message: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LayoutEvent {
    pub conn_id: String,
    pub session_name: String,
    pub windows: Vec<WindowInfo>,
}

/// Full redraw of one pane (on attach / reconnect / explicit request).
/// The UI resets the terminal, writes `data_b64`, then moves the cursor.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreEvent {
    pub conn_id: String,
    pub pane_id: String,
    pub data_b64: String,
    pub cursor_x: u16,
    pub cursor_y: u16,
    pub alternate: bool,
}
