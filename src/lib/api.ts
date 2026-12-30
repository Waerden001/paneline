// Typed wrapper around the Rust backend. OWNER: architect.
// Mirrors src-tauri/src/types.rs and commands.rs — keep in sync.
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

import type { Book, Peer, Preview } from "./contacts";

export type ConnTarget =
  | { kind: "local" }
  | { kind: "alias"; alias: string }
  | {
      kind: "manual";
      host: string;
      user: string | null;
      port: number | null;
      identityFile: string | null;
      proxyJump: string | null;
      options: [string, string][];
    };

export type HostSource = "local" | "sshConfig" | "saved";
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

/** Per-Mac settings (<app config dir>/settings.json). Host ids are HostEntry.id. */
export interface Settings {
  contacts?: Book | null;
  hiddenHosts: string[];
  /** Hosts that post no macOS notifications / Dock badge. */
  mutedHosts: string[];
  workingHosts: string[];
  terminalTheme: string | null;
  /** Terminal font id (see fonts.ts); null = system monospace. */
  terminalFont: string | null;
  /** Terminal font size in points (10–20); null = default. */
  terminalFontSize: number | null;
}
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

export const api = {
  dictate: (english: boolean) => invoke<string>("dictate", { english }),
  stopDictation: (cancel: boolean) =>
    invoke<void>("stop_dictation", { cancel }),
  saveContacts: (book: Book) => invoke<void>("save_contacts", { book }),
  discover: (target: ConnTarget) => invoke<Peer[]>("discover", { target }),
  createFriend: (
    target: ConnTarget,
    name: string,
    directory: string,
    program: string,
  ) => invoke<Peer>("create_friend", { target, name, directory, program }),
  openFriend: (target: ConnTarget, peer: Peer) =>
    invoke<string>("open_friend", { target, peer }),
  readDraft: (target: ConnTarget, path: string) =>
    invoke<string>("read_draft", { target, path }),
  needsReview: (connId: string) => invoke<boolean>("needs_review", { connId }),
  previewForward: (connId: string) =>
    invoke<Preview>("preview_forward", { connId }),
  forward: (connId: string, text: string, token: string, screen: string) =>
    invoke<void>("forward", { connId, text, token, screen }),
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
};

/** base64 -> bytes (for xterm.write). */
export function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
