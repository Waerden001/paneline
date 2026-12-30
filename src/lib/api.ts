// Typed wrapper around the Rust backend. OWNER: architect.
// Mirrors src-tauri/src/types.rs and commands.rs — keep in sync.
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

export type ConnTarget =
  | { kind: "alias"; alias: string }
  | {
      kind: "manual";
      host: string;
      user: string | null;
      port: number | null;
      identityFile: string | null;
      proxyJump: string | null;
      options: [string, string][];
    }
  /** This machine's own tmux (no ssh). */
  | { kind: "local" };

export type HostSource = "sshConfig" | "saved" | "local";
/** `HostEntry.id` of the built-in local host. */
export const LOCAL_HOST_ID = "local";
export interface HostEntry {
  id: string;
  name: string;
  source: HostSource;
  target: ConnTarget;
}
export interface HostDetails {
  hostname: string;
  user: string;
  port: number;
  identityFiles: string[];
  proxyJump: string | null;
}
export interface SavedConnection {
  id: string;
  name: string;
  target: ConnTarget;
}
export interface TestResult {
  ok: boolean;
  latencyMs: number | null;
  os: string | null;
  tmuxVersion: string | null;
  claudeVersion: string | null;
  error: string | null;
}

/** One tmux session on a host. `created`/`activity` are Unix seconds; `attached` counts clients (incl. PaneLine). */
export interface SessionInfo {
  name: string;
  windows: number;
  attached: number;
  created: number;
  activity: number;
}
/** Per-Mac settings (<app config dir>/settings.json). Host ids are HostEntry.id. */
export interface Settings {
  hiddenHosts: string[];
  /** Hosts that post no macOS notifications / Dock badge. */
  mutedHosts: string[];
  workingHosts: string[];
  terminalTheme: string | null;
  /** Terminal font id (see fonts.ts); null = system monospace. */
  terminalFont: string | null;
  /** Terminal font size in points (10–20); null = default. */
  terminalFontSize: number | null;
  /** Interface language; null = Chinese (the default). */
  language: Language | null;
  /** Speech to text for the input line. */
  voice: VoiceSettings;
}

// ---------- speech to text ----------

/**
 * How a recording becomes text. `local`: whisper.cpp inside the app with a downloaded model;
 * the audio never leaves this computer. `server`: an OpenAI-compatible transcription endpoint
 * the user names (their own machine with a GPU, typically).
 */
export interface VoiceSettings {
  /** null = "local". */
  engine: "local" | "server" | null;
  /** Local model id (`VoiceModel.id`); null = the recommended one if installed, else any. */
  model: string | null;
  /** What is spoken; null = the interface language. "auto" detects it (slower). */
  language: "zh" | "en" | "auto" | null;
  /** `http://host:8000/v1`, or the full `…/audio/transcriptions` URL. */
  serverUrl: string | null;
  /** Sent as `Authorization: Bearer …` when not empty. */
  serverKey: string | null;
  /** The request's `model` field; null = "whisper-1". */
  serverModel: string | null;
  /**
   * Words the recogniser should spell right (names, technical terms), separated by commas.
   * null = the built-in list (`tmux, session, agent, Claude Code, Codex, GitHub, release`).
   */
  vocabulary: string | null;
}
export interface VoiceModel {
  /** "small" (fast, more typos) or "large-v3-turbo" (accurate; slow without a GPU). */
  id: string;
  sizeMb: number;
  installed: boolean;
  recommended: boolean;
}
export interface VoiceStatus {
  /** This build can recognise speech locally. False = only a server can be used. */
  local: boolean;
  models: VoiceModel[];
  /** A model download in progress (bytes; `total` is 0 while unknown). */
  downloading: { id: string; done: number; total: number } | null;
}
/** Progress of a model download. `state`: progress → done | cancelled | error (`message`). */
export interface VoiceDownloadEvent {
  id: string;
  done: number;
  total: number;
  state: "progress" | "done" | "cancelled" | "error";
  message: string | null;
}
export type Language = "zh" | "en";
export interface PaneInfo {
  id: string;
  index: number;
  active: boolean;
  width: number;
  height: number;
  title: string;
  currentCommand: string;
}
export interface WindowInfo {
  id: string;
  index: number;
  name: string;
  active: boolean;
  panes: PaneInfo[];
}
export type ConnStatus =
  "connecting" | "connected" | "reconnecting" | "disconnected" | "error";

export type TmuxAction =
  | { type: "newWindow" }
  | { type: "selectWindow"; windowId: string }
  | { type: "selectPane"; paneId: string }
  | { type: "killWindow"; windowId: string }
  | { type: "renameWindow"; windowId: string; name: string };

export interface OutputEvent {
  connId: string;
  paneId: string;
  dataB64: string;
}
export interface StateEvent {
  connId: string;
  status: ConnStatus;
  message: string | null;
}
export interface LayoutEvent {
  connId: string;
  sessionName: string;
  windows: WindowInfo[];
}
export interface RestoreEvent {
  connId: string;
  paneId: string;
  dataB64: string;
  cursorX: number;
  cursorY: number;
  alternate: boolean;
}

// ---------- roster: every agent on a host, seen over the host link ----------

/**
 * One agent = one tmux session group (sessions made with `new-session -t <group>` share their
 * windows), or a single session without a group. Times are Unix seconds on the host's clock.
 */
export interface AgentInfo {
  /** Session group name, or the session name when it has no group. Unique per host. */
  key: string;
  /** Member session names, most recently active first; `sessions[0]` is the one to attach to. */
  sessions: string[];
  /** The `@paneline_id` user option (the friend id, set when it was added), if any. */
  aid: string | null;
  /** Clients attached across member sessions (PaneLine's own chat connection counts). */
  attached: number;
  created: number;
  /** Last output in any of its windows. */
  activity: number;
  /** Output kept coming over the last polls: the agent is busy. */
  working: boolean;
  /**
   * `activity` at the moment it last went from working to quiet (a turn ended: it finished or
   * is asking something). When first seen quiet: `activity`, unless it is a full-screen
   * program (those redraw themselves while idle, so their last output says nothing).
   * Unread = this is later than the friend's `lastSeen`.
   */
  turnEnd: number | null;
  /** A window rang the bell and hasn't been looked at since. */
  bell: boolean;
  /** The shown pane is on the alternate screen: a full-screen program (Codex, vim). */
  fullscreen: boolean;
  /** Active pane of the active window, and what runs there. */
  paneId: string;
  /** e.g. "claude", "codex", "bash". */
  command: string;
  cwd: string;
  /** The pane title the program set (Claude Code / Codex put the current topic there). */
  title: string;
  windows: number;
}
export type LinkStatus = "connecting" | "connected" | "error";
export interface HostRef {
  id: string;
  target: ConnTarget;
}
/** Everything known about one host's agents; sent whenever anything in it changes. */
export interface RosterEvent {
  hostId: string;
  status: LinkStatus;
  /** Why the host isn't reachable (`error`); the link keeps retrying. */
  message: string | null;
  /** Empty unless `status` is "connected". */
  agents: AgentInfo[];
}

// ---------- address book: friends and groups ----------

export interface Friend {
  id: string;
  /** `HostEntry.id` of the host it lives on. */
  hostId: string;
  /** `AgentInfo.key` on that host. */
  key: string;
  /** Display name, unique among friends (case-insensitive). */
  name: string;
  /** Emoji shown as the avatar; null = initials on a colour derived from the name. */
  avatar: string | null;
  pinned: boolean;
  muted: boolean;
  /** Unix seconds when its chat was last on screen. */
  lastSeen: number;
  /** Unix seconds of the last message you sent it (orders the chat list). */
  lastUsed: number;
  addedAt: number;
}
export interface Group {
  id: string;
  name: string;
  /** Friend ids. A friend may be in any number of groups. */
  members: string[];
}
export interface Book {
  friends: Friend[];
  groups: Group[];
}
export interface NewFriend {
  hostId: string;
  key: string;
  /** Wanted display name; the backend makes it unique (`name@hostName`, then a number). */
  name: string;
  hostName: string;
}
/** Fields to change on a friend; absent = keep. `avatar: ""` clears it. */
export interface FriendPatch {
  name?: string;
  avatar?: string;
  pinned?: boolean;
  muted?: boolean;
  key?: string;
  lastUsed?: number;
}

// ---------- forwarding ----------

/** A message an agent prepared with `paneline send`, waiting for you to review and send. */
export interface CardEvent {
  hostId: string;
  /** Unique per host. */
  id: string;
  /** `AgentInfo.key` of the agent that prepared it. */
  from: string;
  /** The recipient as the agent wrote it: a friend's name, to be matched here. */
  to: string;
  /** Absolute path of the file the text came from, if it came from one. */
  source: string | null;
  body: string;
}
/**
 * What happened to a forwarded message. Only "delivered" sent anything; the others refused:
 * - waitingApproval: the recipient is at a prompt where Enter would choose something
 *   (permission or plan menu, yes/no question); `excerpt` is that prompt's text.
 * - shell: its pane runs a shell (`command`), which would execute the text.
 * - copyMode: its pane is in tmux copy mode, where keys don't reach the program.
 */
export type Delivery =
  | { status: "delivered" }
  | { status: "waitingApproval"; excerpt: string }
  | { status: "shell"; command: string }
  | { status: "copyMode" };
/** For the sent log: friend names, and the file the text came from. `from` null = you. */
export interface SentNote {
  from: string | null;
  to: string;
  source: string | null;
}

export const api = {
  // ---- speech to text ----
  voiceStatus: () => invoke<VoiceStatus>("voice_status"),
  /** Start downloading a model (one at a time); follow it with `events.onVoiceDownload`. */
  voiceDownload: (id: string) => invoke<void>("voice_download", { id }),
  voiceCancelDownload: () => invoke<void>("voice_cancel_download"),
  voiceDeleteModel: (id: string) => invoke<void>("voice_delete_model", { id }),
  setVoiceSettings: (voice: VoiceSettings) =>
    invoke<Settings>("set_voice_settings", { voice }),
  /**
   * The text of a recording. `audioB64`: a WAV file (PCM, 16 kHz, 16 bit, mono), base64.
   * Rejects with a message for the user when nothing usable was recorded (too short, silence),
   * no model is installed, or the server refuses.
   */
  transcribe: (audioB64: string) => invoke<string>("transcribe", { audioB64 }),
  // ---- forwarding ----
  /**
   * Paste `text` into the active pane of `session` on a linked host and press Enter, unless
   * the pane can't take a message right now (see `Delivery`). Rejects when the host has no
   * link or the session is gone.
   */
  deliver: (hostId: string, session: string, text: string, note: SentNote) =>
    invoke<Delivery>("deliver", { hostId, session, text, note }),
  /** Names agents on a linked host may pass to `paneline send` (`paneline who` prints them). */
  publishFriends: (hostId: string, names: string[]) =>
    invoke<void>("publish_friends", { hostId, names }),
  /**
   * The text of a file on a host (UTF-8, up to 400 KB). `path` is absolute, `~/…`, or
   * relative to `cwd` (an agent's working directory). One ssh round trip.
   */
  readRemoteText: (target: ConnTarget, cwd: string, path: string) =>
    invoke<string>("read_remote_text", { target, cwd, path }),
  /** Install or update the `paneline` command in `~/.local/bin` on a host. */
  installCli: (target: ConnTarget) => invoke<void>("install_cli", { target }),
  /** Whether agents on the host can run `paneline`. */
  cliInstalled: (target: ConnTarget) =>
    invoke<boolean>("cli_installed", { target }),
  // ---- roster ----
  /** The hosts to keep a link to (replaces the previous set). Each emits `pl://roster`. */
  watchHosts: (hosts: HostRef[]) => invoke<void>("watch_hosts", { hosts }),
  /** Poll a host now (after creating / ending an agent). */
  refreshRoster: (hostId: string) => invoke<void>("refresh_roster", { hostId }),
  /**
   * New tmux session `name` on a linked host, started in `cwd` (null = home), then `command`
   * typed into its shell (null = just the shell). Fails if the name is taken there.
   */
  createAgent: (
    hostId: string,
    name: string,
    cwd: string | null,
    command: string | null,
  ) => invoke<void>("create_agent", { hostId, name, cwd, command }),
  /** End these tmux sessions (all members of an agent). Their programs are terminated. */
  killAgent: (hostId: string, sessions: string[]) =>
    invoke<void>("kill_agent", { hostId, sessions }),
  /** Write `@paneline_id` on an agent's sessions so it is recognised after a rename. */
  tagAgent: (hostId: string, sessions: string[], aid: string) =>
    invoke<void>("tag_agent", { hostId, sessions, aid }),
  // ---- address book ----
  getBook: () => invoke<Book>("get_book"),
  /** Add agents as friends (already-added ones are skipped). */
  addFriends: (items: NewFriend[]) => invoke<Book>("add_friends", { items }),
  /** Fails if `patch.name` is empty or taken. */
  updateFriend: (id: string, patch: FriendPatch) =>
    invoke<Book>("update_friend", { id, patch }),
  /** Remove from the list (and from every group). The tmux session is not touched. */
  removeFriend: (id: string) => invoke<Book>("remove_friend", { id }),
  /** Create (`id` null) or replace a group. Fails if the name is empty or taken. */
  saveGroup: (id: string | null, name: string, members: string[]) =>
    invoke<Book>("save_group", { id, name, members }),
  deleteGroup: (id: string) => invoke<Book>("delete_group", { id }),
  /** Friend id -> Unix seconds its chat was last on screen (only moves forward). */
  markSeen: (seen: Record<string, number>) =>
    invoke<void>("mark_seen", { seen }),
  /** Unsent composer text per friend id. */
  getDrafts: () => invoke<Record<string, string>>("get_drafts"),
  setDraft: (friendId: string, text: string) =>
    invoke<void>("set_draft", { friendId, text }),

  listHosts: () => invoke<HostEntry[]>("list_hosts"),
  resolveHost: (target: ConnTarget) =>
    invoke<HostDetails>("resolve_host", { target }),
  parseSshCommand: (cmdline: string) =>
    invoke<ConnTarget>("parse_ssh_command", { cmdline }),
  saveConnection: (conn: SavedConnection) =>
    invoke<SavedConnection>("save_connection", { conn }),
  deleteConnection: (id: string) => invoke<void>("delete_connection", { id }),
  testConnection: (target: ConnTarget) =>
    invoke<TestResult>("test_connection", { target }),
  /** tmux sessions on the host (empty if no tmux server runs there). One ssh round trip. */
  listSessions: (target: ConnTarget) =>
    invoke<SessionInfo[]>("list_sessions", { target }),
  /** End a tmux session on the host (`kill-session`). Its programs are terminated. */
  killSession: (target: ConnTarget, name: string) =>
    invoke<void>("kill_session", { target, name }),
  getSettings: () => invoke<Settings>("get_settings"),
  setHostMuted: (id: string, muted: boolean) =>
    invoke<Settings>("set_host_muted", { id, muted }),
  setHostHidden: (id: string, hidden: boolean) =>
    invoke<Settings>("set_host_hidden", { id, hidden }),
  markHostWorking: (id: string) =>
    invoke<Settings>("mark_host_working", { id }),
  /** Terminal colour preset id (lowercase slug, see themes.ts); null = default light theme. */
  setTerminalTheme: (id: string | null) =>
    invoke<Settings>("set_terminal_theme", { id }),
  /** Terminal font id (slug, see fonts.ts) and size (10–20); null = default for either. */
  /** macOS notification. */
  notify: (title: string, body: string) =>
    invoke<void>("notify", { title, body }),
  /** Dock badge count (0 clears it). */
  setAttentionCount: (count: number) =>
    invoke<void>("set_attention_count", { count }),
  /** Menu-bar menu status line. */
  setTrayStatus: (connected: number, total: number) =>
    invoke<void>("set_tray_status", { connected, total }),
  setTerminalFont: (font: string | null, size: number | null) =>
    invoke<Settings>("set_terminal_font", { font, size }),
  /**
   * Interface language (null = the default, Chinese). The backend's own messages (validation
   * errors, the tray menu, the local host's name) follow it too.
   */
  setLanguage: (language: Language | null) =>
    invoke<Settings>("set_language", { language }),
  /**
   * `attachOnly`: fail when the session doesn't exist instead of creating it (chats with
   * friends: a vanished agent must not come back as an empty shell).
   */
  connect: (target: ConnTarget, session?: string, attachOnly?: boolean) =>
    invoke<string>("connect", {
      target,
      session: session ?? null,
      attachOnly: attachOnly ?? false,
    }),
  disconnect: (connId: string) => invoke<void>("disconnect", { connId }),
  sendInput: (
    connId: string,
    paneId: string,
    text: string,
    bracketed: boolean,
    submit: boolean,
  ) => invoke<void>("send_input", { connId, paneId, text, bracketed, submit }),
  sendRaw: (connId: string, paneId: string, data: string) =>
    invoke<void>("send_raw", { connId, paneId, data }),
  resize: (connId: string, cols: number, rows: number) =>
    invoke<void>("resize", { connId, cols, rows }),
  tmuxAction: (connId: string, action: TmuxAction) =>
    invoke<void>("tmux_action", { connId, action }),
  requestRestore: (connId: string, paneId: string) =>
    invoke<void>("request_restore", { connId, paneId }),
};

export const events = {
  onOutput: (cb: (e: OutputEvent) => void): Promise<UnlistenFn> =>
    listen<OutputEvent>("pl://output", (e) => cb(e.payload)),
  onState: (cb: (e: StateEvent) => void): Promise<UnlistenFn> =>
    listen<StateEvent>("pl://state", (e) => cb(e.payload)),
  onLayout: (cb: (e: LayoutEvent) => void): Promise<UnlistenFn> =>
    listen<LayoutEvent>("pl://layout", (e) => cb(e.payload)),
  onRestore: (cb: (e: RestoreEvent) => void): Promise<UnlistenFn> =>
    listen<RestoreEvent>("pl://restore", (e) => cb(e.payload)),
  onRoster: (cb: (e: RosterEvent) => void): Promise<UnlistenFn> =>
    listen<RosterEvent>("pl://roster", (e) => cb(e.payload)),
  onCard: (cb: (e: CardEvent) => void): Promise<UnlistenFn> =>
    listen<CardEvent>("pl://card", (e) => cb(e.payload)),
  onVoiceDownload: (cb: (e: VoiceDownloadEvent) => void): Promise<UnlistenFn> =>
    listen<VoiceDownloadEvent>("pl://voice-download", (e) => cb(e.payload)),
};

/** base64 -> bytes (for xterm.write). */
export function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
