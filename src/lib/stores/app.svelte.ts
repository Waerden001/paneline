// Application state. The view model is the address book: friends (agents in tmux sessions),
// the groups they are sorted into, and what the host links report about them (rosters). A chat
// with a friend is one backend connection (`Conn`) attached to its session; several stay open
// at once, one is shown. Also here: per-pane mode (composer vs raw) and the glue between
// backend events, the terminal registry and the UI.
import { untrack } from "svelte";
import type {
  AgentInfo,
  Book,
  ConnStatus,
  ConnTarget,
  Friend,
  FriendPatch,
  Group,
  HostEntry,
  Language,
  LayoutEvent,
  NewFriend,
  PaneInfo,
  RosterEvent,
  Settings,
  VoiceSettings,
  StateEvent,
  TmuxAction,
  WindowInfo,
} from "$lib/api";
import { api, events, initBackend, mockScenario } from "$lib/backend";
import { terminals } from "$lib/terminals";
import {
  DEFAULT_THEME_ID,
  applyChrome,
  presetById,
  type TerminalPreset,
} from "$lib/themes";
import { i18n, t } from "$lib/i18n.svelte";
import { AlertScanner, type Alert } from "$lib/alerts";
import { agentSubtitle } from "$lib/friends";
import {
  DEFAULT_FONT_ID,
  FONT_SIZE_DEFAULT,
  FONT_SIZE_MAX,
  FONT_SIZE_MIN,
  fontById,
  fontSize,
  type TerminalFont,
} from "$lib/fonts";

/** A chat: the connection to one friend's tmux session. */
export interface Conn {
  /** Local id, stable for the lifetime of the entry (survives user-triggered reconnects). */
  uid: number;
  /** HostEntry.id of the host the friend lives on. */
  hostId: string;
  /** Friend.id this chat belongs to. */
  friendId: string;
  /** Backend connection id; null while `connect` is in flight. */
  id: string | null;
  /** The friend's name when the chat was opened (for messages about the connection). */
  label: string;
  target: ConnTarget;
  session: string;
  status: ConnStatus;
  message: string | null;
  sessionName: string;
  windows: WindowInfo[];
  history: string[];
  /** Position while browsing history (null = editing the draft). */
  histIdx: number | null;
  /** Draft saved when history browsing started. */
  histDraft: string;
  draft: string;
  /** When it was last on screen (ms); the least recently shown chats are closed first. */
  lastShown: number;
}

export type View =
  | { kind: "none" }
  | { kind: "friend"; id: string }
  /** Host management: the host list, and one host's details. */
  | { kind: "hosts"; hostId: string | null };

/**
 * What a friend is doing, as far as the host link can tell:
 * offline = its host isn't reachable or its session is gone; working = output keeps coming;
 * unread = it went quiet (finished, or is asking something) or rang the bell since you last
 * looked; idle = nothing new.
 */
export type FriendStatus = "offline" | "working" | "unread" | "idle";

export type ListFilter =
  | { kind: "all" }
  | { kind: "group"; id: string }
  | { kind: "host"; hostId: string };

/** The modal that is open, if any (one at a time). */
export type Dialog =
  | null
  | { kind: "addFriends"; hostId?: string }
  | { kind: "newAgent" }
  | { kind: "group"; id: string | null }
  | { kind: "rename"; friendId: string }
  | { kind: "avatar"; friendId: string }
  | { kind: "remove"; friendId: string }
  | { kind: "kill"; friendId: string }
  | { kind: "newConnection" };

/** Voice settings before any were saved: every field at its default. */
export const NO_VOICE: VoiceSettings = {
  engine: null,
  model: null,
  language: null,
  serverUrl: null,
  serverKey: null,
  serverModel: null,
  vocabulary: null,
};

export const SESSION_RE = /^[A-Za-z0-9_.-]+$/;
/** The link's own idle session on every host; never listed as an agent. */
export const LINK_SESSION = "_paneline";
const HISTORY_MAX = 200;
const RESIZE_DEBOUNCE_MS = 100;
/** Chats with friends that aren't pinned kept connected at once. */
export const MAX_CHATS = 8;
const SEEN_FLUSH_MS = 2000;
const DRAFT_SAVE_MS = 500;
const PUBLISH_DEBOUNCE_MS = 600;

export function errText(e: unknown): string {
  if (typeof e === "string") return e;
  if (e instanceof Error) return e.message;
  return String(e);
}

export const paneKey = (connId: string, paneId: string) =>
  `${connId}/${paneId}`;

export function sameTarget(a: ConnTarget, b: ConnTarget): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** The connection is attached or trying to be (not ended). */
export const isLive = (c: Conn) =>
  c.status !== "disconnected" && c.status !== "error";

export function activeWindow(c: Conn): WindowInfo | undefined {
  return c.windows.find((w) => w.active) ?? c.windows[0];
}
export function activePane(c: Conn): PaneInfo | undefined {
  const w = activeWindow(c);
  return w?.panes.find((p) => p.active) ?? w?.panes[0];
}

const nowSec = () => Math.floor(Date.now() / 1000);

/** How long a friend counts as working after a message to it, unless the host link agrees. */
const EXPECT_REPLY_MS = 6000;
const REPLIED_AT_KEY = "paneline.repliedAt";
function loadRepliedAt(): Record<string, number> {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(REPLIED_AT_KEY) ?? "{}");
    if (v && typeof v === "object" && !Array.isArray(v))
      return Object.fromEntries(
        Object.entries(v).filter(([, t]) => typeof t === "number"),
      ) as Record<string, number>;
  } catch {
    // No storage, or not what we wrote: start empty.
  }
  return {};
}
const PREFER_INPUT_KEY = "paneline.preferInput";
function loadPreferInput(): Record<string, boolean> {
  try {
    const ids: unknown = JSON.parse(
      localStorage.getItem(PREFER_INPUT_KEY) ?? "[]",
    );
    if (Array.isArray(ids))
      return Object.fromEntries(
        ids.filter((x) => typeof x === "string").map((id) => [id, true]),
      );
  } catch {
    // No storage, or not what we wrote: start empty.
  }
  return {};
}

type SendItem =
  | { kind: "raw"; paneId: string; data: string }
  | {
      kind: "job";
      run: () => Promise<void>;
      resolve: () => void;
      reject: (e: unknown) => void;
    };

class AppStore {
  hosts = $state<HostEntry[]>([]);
  hostsError = $state<string | null>(null);
  hostsLoaded = $state(false);
  settings = $state<Settings>({
    hiddenHosts: [],
    mutedHosts: [],
    workingHosts: [],
    terminalTheme: null,
    terminalFont: null,
    terminalFontSize: null,
    language: null,
    voice: { ...NO_VOICE },
  });
  /** Hosts page: "Hidden" group expanded (remembered for the session only). */
  hiddenOpen = $state(false);

  /** Friends and groups, as last returned by the backend. */
  book = $state<Book>({ friends: [], groups: [] });
  bookLoaded = $state(false);
  /** Host id -> the last roster its link sent. */
  rosters = $state<Record<string, RosterEvent>>({});
  /** Friend id -> last-seen time not yet reflected in `book` (see `seenOf`). */
  seen = $state<Record<string, number>>({});
  /** Hosts watched because the user picked them in "add friends" (until they count as working). */
  extraWatch = $state<string[]>([]);
  /**
   * Friends that refused a forwarded message because they are waiting for an answer from you
   * (a permission prompt, a question): shown as unread until their chat is viewed.
   */
  needsYou = $state<Record<string, true>>({});
  /** Which friends the chat list shows. */
  filter = $state<ListFilter>({ kind: "all" });
  dialog = $state<Dialog>(null);
  /** The friend whose action menu is open, and where. */
  friendMenu = $state<{ id: string; x: number; y: number } | null>(null);
  /** The friend whose menu just closed (a click on its "⋯" must not reopen it). */
  friendMenuClosed: { id: string; at: number } | null = null;

  conns = $state<Conn[]>([]);
  view = $state<View>({ kind: "none" });
  /** Transient notice for failed actions, shown in the main area. */
  notice = $state<string | null>(null);
  /** paneKey -> pane is on the alternate screen. */
  alt = $state<Record<string, boolean>>({});
  /**
   * `${conn uid}:${window id}` -> what happened in a window that isn't in view: "output" (new
   * output) or "bell" (a bell / OSC 9 / OSC 777 notification). Cleared when the window is viewed.
   */
  attention = $state<Record<string, "output" | "bell">>({});
  /** The PaneLine window is visible and focused. */
  appActive = $state(true);
  /** paneKey -> manual raw-mode choice; cleared on the next screen switch. */
  rawOverride = $state<Record<string, boolean>>({});
  /** Friend id -> when it last finished a turn in front of us (Unix seconds, this clock). */
  repliedAt = $state<Record<string, number>>(loadRepliedAt());
  /** Friend ids a message was sent to in the last few seconds (see `expectReply`). */
  expecting = $state<Record<string, boolean>>({});
  private expectTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** paneKey -> the pane was already on the alternate screen when it was (re)drawn. */
  altBase = $state<Record<string, boolean>>({});
  /** Friend ids whose full-screen program the user talks to through the input box. */
  preferInput = $state<Record<string, boolean>>(loadPreferInput());

  /** Registered by the Composer / TerminalView / ChatList components. */
  focusComposer: () => void = () => {};
  focusTerminal: () => void = () => {};
  focusSearch: () => void = () => {};

  private nextUid = 1;
  private started = false;
  /** Hosts, settings and the book are loaded: the set of hosts to watch is known. */
  private ready = $state(false);
  private noticeTimer: ReturnType<typeof setTimeout> | undefined;
  private pendingState = new Map<string, StateEvent>();
  private pendingLayout = new Map<string, LayoutEvent>();
  private inFlight = 0;
  private lastSize = new Map<
    string,
    { cols: number; rows: number; sent: boolean }
  >();
  private resizeTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** Settings as last confirmed by the backend, and the fields with a write in flight. */
  private saved: Settings = {
    hiddenHosts: [],
    mutedHosts: [],
    workingHosts: [],
    terminalTheme: null,
    terminalFont: null,
    terminalFontSize: null,
    language: null,
    voice: { ...NO_VOICE },
  };
  private saving = new Set<keyof Settings>();
  private scanners = new Map<string, AlertScanner>();
  private lastNotified = new Map<string, number>();
  /** The host list last sent to `watchHosts` (JSON), to send it only when it changes. */
  private watchKey = "";
  /** Hosts whose link has reported a roster at least once in this run. */
  private rosterSeen = new Set<string>();
  /** Friends a chat was opened for automatically since their agent last appeared. */
  private autoTried = new Set<string>();
  /** Friends with a `key` update (rename tracking) in flight. */
  private rekeying = new Set<string>();
  /** Host id -> the friend-name list (JSON) last published to it. */
  private published = new Map<string, string>();
  private publishTimer: ReturnType<typeof setTimeout> | undefined;
  private seenDirty: Record<string, number> = {};
  private seenTimer: ReturnType<typeof setTimeout> | undefined;
  /** Unsent composer text per friend; survives closing the chat connection and restarts. */
  private drafts = new Map<string, string>();
  private draftTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** Composer history per friend, kept while the chat connection is closed. */
  private histories = new Map<string, string[]>();

  // ---------- the address book ----------

  friend(id: string | null | undefined): Friend | undefined {
    return id ? this.book.friends.find((f) => f.id === id) : undefined;
  }

  /** The friend whose chat is in view. */
  get shownFriend(): Friend | undefined {
    const v = this.view;
    return v.kind === "friend" ? this.friend(v.id) : undefined;
  }

  host(id: string): HostEntry | undefined {
    return this.hosts.find((h) => h.id === id);
  }

  hostName(id: string): string {
    return this.host(id)?.name ?? id;
  }

  /** The agents a host's link reports; empty unless the link is connected. */
  agentsOn(hostId: string): AgentInfo[] {
    const r = this.rosters[hostId];
    return r?.status === "connected"
      ? r.agents.filter((a) => a.key !== LINK_SESSION)
      : [];
  }

  /** What the host link says about a friend right now; undefined = offline. */
  agentOf(f: Friend): AgentInfo | undefined {
    return this.agentsOn(f.hostId).find((a) => a.key === f.key);
  }

  friendOfAgent(hostId: string, key: string): Friend | undefined {
    return this.book.friends.find((f) => f.hostId === hostId && f.key === key);
  }

  connOfFriend(id: string): Conn | undefined {
    return this.conns.find((c) => c.friendId === id);
  }

  /** When the friend's chat was last looked at (host clock, like `AgentInfo.turnEnd`). */
  seenOf(f: Friend): number {
    return Math.max(f.lastSeen, this.seen[f.id] ?? 0);
  }

  private onScreen(friendId: string): boolean {
    return (
      this.view.kind === "friend" && this.view.id === friendId && this.appActive
    );
  }

  statusOf(f: Friend): FriendStatus {
    const a = this.agentOf(f);
    const c = this.connOfFriend(f.id);
    if (!a) return c?.status === "connected" ? "idle" : "offline";
    const inView = this.onScreen(f.id);
    if (this.needsYou[f.id] && !inView) return "unread";
    if (a.working || this.expecting[f.id]) return "working";
    if (inView) return "idle";
    const seen = this.seenOf(f);
    if ((a.turnEnd ?? 0) > seen || (a.bell && a.activity > seen))
      return "unread";
    if (c && this.connAttention(c) === "bell") return "unread";
    return "idle";
  }

  /** A forwarded message was refused because this friend is waiting for you: flag it. */
  flagNeedsYou(id: string): void {
    if (!this.onScreen(id)) this.needsYou[id] = true;
  }

  /** One line under a friend's name: its topic, or why it is offline. */
  subtitleOf(f: Friend): string {
    const a = this.agentOf(f);
    if (a) return agentSubtitle(a);
    const r = this.rosters[f.hostId];
    if (!r || r.status === "connecting")
      return t("正在连接主机…", "Connecting to the host…");
    if (r.status === "error") return t("主机未连接", "Host not reachable");
    return t("会话已结束", "Session ended");
  }

  /** The time shown on a friend's row: the last time it said something, or you did. */
  whenOf(f: Friend): number {
    const a = this.agentOf(f);
    return Math.max(a?.turnEnd ?? 0, a?.working ? a.activity : 0, f.lastUsed);
  }

  /** Pinned first, then the most recent exchange (yours or the agent's) on top. */
  get friendsSorted(): Friend[] {
    // The last interaction, on this computer's clock: you sent it something (`lastUsed`),
    // or it finished a turn while the app was watching (`repliedAt`). What a host reports
    // about the time before we looked doesn't count: it is on another clock, and for some
    // programs it is only their own idle redraw.
    const rank = (f: Friend) =>
      Math.max(f.lastUsed, this.repliedAt[f.id] ?? 0, f.addedAt);
    return [...this.book.friends].sort(
      (a, b) =>
        Number(b.pinned) - Number(a.pinned) ||
        rank(b) - rank(a) ||
        a.name.localeCompare(b.name),
    );
  }

  groupsOf(friendId: string): Group[] {
    return this.book.groups.filter((g) => g.members.includes(friendId));
  }

  /** Hosts that have at least one friend, in host-list order (the automatic host groups). */
  get friendHosts(): HostEntry[] {
    const ids = new Set(this.book.friends.map((f) => f.hostId));
    return this.hosts.filter((h) => ids.has(h.id));
  }

  /** Agents on watched hosts that aren't friends yet, per host. */
  get strangers(): { host: HostEntry; agents: AgentInfo[] }[] {
    return this.hosts
      .map((host) => ({
        host,
        agents: this.agentsOn(host.id).filter(
          (a) => !this.friendOfAgent(host.id, a.key),
        ),
      }))
      .filter((x) => x.agents.length > 0);
  }

  async loadBook(): Promise<void> {
    try {
      const [book, drafts] = await Promise.all([
        api.getBook(),
        api.getDrafts(),
      ]);
      this.book = book;
      for (const [id, text] of Object.entries(drafts))
        this.drafts.set(id, text);
    } catch (e) {
      this.flash(
        t(
          `读取好友列表失败：${errText(e)}`,
          `Couldn’t read the friend list: ${errText(e)}`,
        ),
      );
    } finally {
      this.bookLoaded = true;
    }
  }

  /**
   * Add agents as friends (already-added ones are skipped by the backend). Returns the new
   * friends. Each is tagged on its host so a later rename is recognised, and starts as read.
   */
  async addFriends(
    items: { hostId: string; agent: AgentInfo; name?: string }[],
  ): Promise<Friend[]> {
    if (items.length === 0) return [];
    const before = new Set(this.book.friends.map((f) => f.id));
    const req: NewFriend[] = items.map((x) => ({
      hostId: x.hostId,
      key: x.agent.key,
      name: x.name ?? x.agent.key,
      hostName: this.hostName(x.hostId),
    }));
    this.book = await api.addFriends(req);
    const added = this.book.friends.filter((f) => !before.has(f.id));
    for (const f of added) {
      const a =
        this.agentOf(f) ??
        items.find((x) => x.hostId === f.hostId && x.agent.key === f.key)
          ?.agent;
      if (!a) continue;
      this.markSeen(f.id, Math.max(a.activity, a.turnEnd ?? 0));
      api.tagAgent(f.hostId, a.sessions, f.id).catch(() => {
        // Not worth a notice: without the tag only rename tracking is lost.
      });
    }
    return added;
  }

  /** Add one agent and open its chat (search results, host details). */
  async addAndOpen(hostId: string, agent: AgentInfo): Promise<void> {
    try {
      const f =
        this.friendOfAgent(hostId, agent.key) ??
        (await this.addFriends([{ hostId, agent }]))[0];
      if (f) this.openFriend(f.id);
    } catch (e) {
      this.flash(errText(e));
    }
  }

  /** Change a friend. Returns an error text instead of throwing (shown by the caller's form). */
  async patchFriend(id: string, patch: FriendPatch): Promise<string | null> {
    try {
      this.book = await api.updateFriend(id, patch);
      if (patch.pinned) {
        const f = this.friend(id);
        if (f) this.ensureChat(f, false);
      }
      const c = this.connOfFriend(id);
      if (c && patch.name) c.label = patch.name;
      return null;
    } catch (e) {
      return errText(e);
    }
  }

  /** `patchFriend` for one-click actions: a failure becomes a notice. */
  async setFriend(id: string, patch: FriendPatch): Promise<void> {
    const err = await this.patchFriend(id, patch);
    if (err) this.flash(err);
  }

  /** Remove from the list (and its groups). The tmux session keeps running. */
  async removeFriend(id: string): Promise<void> {
    const c = this.connOfFriend(id);
    if (c) await this.close(c.uid);
    try {
      this.book = await api.removeFriend(id);
    } catch (e) {
      this.flash(errText(e));
      return;
    }
    this.forgetFriend(id);
  }

  private forgetFriend(id: string): void {
    if (this.view.kind === "friend" && this.view.id === id)
      this.view = { kind: "none" };
    delete this.seen[id];
    delete this.seenDirty[id];
    delete this.needsYou[id];
    this.histories.delete(id);
    this.autoTried.delete(id);
    if (this.drafts.get(id)) this.saveDraft(id, "");
    this.drafts.delete(id);
  }

  /** End the friend's tmux session(s) — its programs are terminated — then remove it. */
  async killFriend(id: string): Promise<void> {
    const f = this.friend(id);
    if (!f) return;
    const a = this.agentOf(f);
    try {
      if (a) await api.killAgent(f.hostId, a.sessions);
    } catch (e) {
      this.flash(
        t(
          `结束会话失败：${errText(e)}`,
          `Couldn’t end the session: ${errText(e)}`,
        ),
      );
      return;
    }
    await this.removeFriend(id);
    api.refreshRoster(f.hostId).catch(() => {});
  }

  /** Create (`id` null) or replace a group. Returns an error text instead of throwing. */
  async saveGroup(
    id: string | null,
    name: string,
    members: string[],
  ): Promise<string | null> {
    try {
      const before = new Set(this.book.groups.map((g) => g.id));
      this.book = await api.saveGroup(id, name, members);
      if (!id) {
        const made = this.book.groups.find((g) => !before.has(g.id));
        if (made) this.filter = { kind: "group", id: made.id };
      }
      return null;
    } catch (e) {
      return errText(e);
    }
  }

  async deleteGroup(id: string): Promise<void> {
    try {
      this.book = await api.deleteGroup(id);
      if (this.filter.kind === "group" && this.filter.id === id)
        this.filter = { kind: "all" };
    } catch (e) {
      this.flash(errText(e));
    }
  }

  /** Put a friend into a group, or take it out. */
  async toggleMember(groupId: string, friendId: string): Promise<void> {
    const g = this.book.groups.find((x) => x.id === groupId);
    if (!g) return;
    const members = g.members.includes(friendId)
      ? g.members.filter((m) => m !== friendId)
      : [...g.members, friendId];
    const err = await this.saveGroup(g.id, g.name, members);
    if (err) this.flash(err);
  }

  /**
   * A new tmux session on a watched host, started in `cwd` with `command` typed into its
   * shell; once the host's roster shows it, it becomes a friend (optionally in a group) and
   * its chat opens. Throws with a readable message.
   */
  async createAgent(p: {
    hostId: string;
    name: string;
    cwd: string | null;
    command: string | null;
    groupId: string | null;
  }): Promise<void> {
    await api.createAgent(p.hostId, p.name, p.cwd, p.command);
    const agent = await this.waitAgent(p.hostId, (a) => a.key === p.name);
    if (!agent)
      throw new Error(
        t(
          `会话已创建，但 ${this.hostName(p.hostId)} 的花名册里还没有出现 “${p.name}”。稍后可在“添加已有会话”里找到它。`,
          `The session was created, but “${p.name}” hasn’t shown up on ${this.hostName(p.hostId)} yet. You can find it later under “Add existing sessions”.`,
        ),
      );
    const [f] = await this.addFriends([{ hostId: p.hostId, agent }]);
    if (!f) return;
    if (p.groupId) await this.toggleMember(p.groupId, f.id);
    this.openFriend(f.id);
  }

  /** Wait until a watched host's roster has an agent matching `pick` (polling it meanwhile). */
  private async waitAgent(
    hostId: string,
    pick: (a: AgentInfo) => boolean,
    timeoutMs = 8000,
  ): Promise<AgentInfo | undefined> {
    const until = Date.now() + timeoutMs;
    let nextPoll = 0;
    for (;;) {
      const a = this.agentsOn(hostId).find(pick);
      if (a) return a;
      if (Date.now() > until) return undefined;
      if (Date.now() >= nextPoll) {
        nextPoll = Date.now() + 1500;
        api.refreshRoster(hostId).catch(() => {});
      }
      await new Promise((r) => setTimeout(r, 120));
    }
  }

  /** Host details: make the agent that owns tmux session `session` a friend and open it. */
  async openSession(host: HostEntry, session: string): Promise<void> {
    this.watchHost(host.id);
    const agent = await this.waitAgent(
      host.id,
      (a) => a.sessions.includes(session) || a.key === session,
      6000,
    );
    if (!agent) {
      const r = this.rosters[host.id];
      this.flash(
        r?.status === "error" && r.message
          ? t(
              `无法连接 ${host.name}：${r.message}`,
              `Can’t reach ${host.name}: ${r.message}`,
            )
          : t(
              `${host.name} 上没有找到会话 “${session}”。`,
              `No session “${session}” was found on ${host.name}.`,
            ),
      );
      return;
    }
    await this.addAndOpen(host.id, agent);
  }

  // ---------- rosters (host links) ----------

  /** Start watching a host the user picked (it counts as working after its first roster). */
  watchHost(id: string): void {
    if (!this.extraWatch.includes(id))
      this.extraWatch = [...this.extraWatch, id];
  }

  /** The host has a link (or is about to). */
  isWatched(id: string): boolean {
    return (
      this.book.friends.some((f) => f.hostId === id) ||
      (!this.isHidden(id) &&
        (this.isWorking(id) || this.extraWatch.includes(id)))
    );
  }

  /** Ids of the hosts whose link is connected (sorted, joined): changes only when the set does. */
  private linkedHosts = $derived(
    Object.values(this.rosters)
      .filter((r) => r.status === "connected")
      .map((r) => r.hostId)
      .sort()
      .join("\n"),
  );

  /**
   * Publish the friend names to the hosts that don't have this list yet (debounced; a host
   * whose link dropped gets it again when it is back). Failures are ignored: the next change
   * or reconnect tries again.
   */
  private schedulePublish(names: string[]): void {
    clearTimeout(this.publishTimer);
    this.publishTimer = setTimeout(() => {
      const key = JSON.stringify(names);
      for (const hostId of this.linkedHosts.split("\n").filter(Boolean)) {
        if (this.published.get(hostId) === key) continue;
        this.published.set(hostId, key);
        api.publishFriends(hostId, names).catch(() => {
          if (this.published.get(hostId) === key) this.published.delete(hostId);
        });
      }
    }, PUBLISH_DEBOUNCE_MS);
  }

  private onRoster(e: RosterEvent): void {
    const mine = this.book.friends.filter((f) => f.hostId === e.hostId);
    const wasUnread = new Set(
      mine.filter((f) => this.statusOf(f) === "unread").map((f) => f.id),
    );
    const wasWorking = new Set(
      mine.filter((f) => this.agentOf(f)?.working).map((f) => f.id),
    );
    this.rosters[e.hostId] = e;
    if (e.status !== "connected") {
      this.published.delete(e.hostId);
      return;
    }
    // A friend that was working and now is not has just finished a turn: an interaction.
    let replied = false;
    for (const f of mine) {
      const a = this.agentOf(f);
      if (wasWorking.has(f.id) && a && !a.working && a.turnEnd !== null) {
        this.repliedAt[f.id] = nowSec();
        replied = true;
      }
    }
    if (replied) this.saveRepliedAt();
    const first = !this.rosterSeen.has(e.hostId);
    this.rosterSeen.add(e.hostId);
    this.markWorking(e.hostId);
    this.reconcile(e.hostId);
    this.touchSeen();
    // What was already waiting when the link came up is shown as unread, not announced.
    if (first) return;
    for (const f of mine) {
      if (!f.pinned || f.muted || wasUnread.has(f.id)) continue;
      if (this.statusOf(f) !== "unread") continue;
      const a = this.agentOf(f);
      api
        .notify(f.name, a ? agentSubtitle(a) : t("有新消息", "New message"))
        .catch(() => {});
    }
  }

  /** After a roster: follow renames, open chats that were waiting for their agent. */
  private reconcile(hostId: string): void {
    const agents = this.agentsOn(hostId);
    for (const f of this.book.friends) {
      if (f.hostId !== hostId) continue;
      const a = agents.find((x) => x.key === f.key);
      if (!a) {
        this.autoTried.delete(f.id);
        const renamed = agents.find((x) => x.aid === f.id);
        if (
          renamed &&
          !this.rekeying.has(f.id) &&
          !this.friendOfAgent(hostId, renamed.key)
        ) {
          this.rekeying.add(f.id);
          api
            .updateFriend(f.id, { key: renamed.key })
            .then((b) => (this.book = b))
            .catch(() => {})
            .finally(() => this.rekeying.delete(f.id));
        }
        // A chat whose session is gone has nothing left to show.
        const c = this.connOfFriend(f.id);
        if (c && !isLive(c) && !renamed) void this.close(c.uid);
        continue;
      }
      const shown = this.view.kind === "friend" && this.view.id === f.id;
      if (f.pinned || shown) this.ensureChat(f, false);
    }
  }

  /**
   * Make sure a friend has a chat connection, if its agent is there. `manual` = the user asked
   * (opened it, pressed Retry): reconnect one that ended. Otherwise each friend is tried once
   * per appearance of its agent, so a failing connection isn't retried on every roster.
   */
  ensureChat(f: Friend, manual: boolean): void {
    const a = this.agentOf(f);
    if (!a) return;
    const c = this.connOfFriend(f.id);
    if (c) {
      if (manual && !isLive(c)) {
        c.session = a.sessions[0];
        void this.reconnect(c.uid);
      }
      return;
    }
    if (!manual && this.autoTried.has(f.id)) return;
    this.autoTried.add(f.id);
    const host = this.host(f.hostId);
    if (!host) return;
    void this.connect(host, f, a.sessions[0]);
  }

  /** Show a friend's chat (connecting it if its agent is there). */
  openFriend(id: string): void {
    const f = this.friend(id);
    if (!f) return;
    if (!(this.view.kind === "friend" && this.view.id === id)) {
      this.flushSeen();
      this.view = { kind: "friend", id };
    }
    const c = this.connOfFriend(id);
    if (c) c.lastShown = Date.now();
    this.ensureChat(f, true);
    this.touchSeen();
    if (this.raw) this.focusTerminal();
    else this.focusComposer();
  }

  /** While a chat is on screen, everything its agent has said so far counts as seen. */
  private touchSeen(): void {
    const f = this.shownFriend;
    if (!f || !this.appActive) return;
    const a = this.agentOf(f);
    if (!a) return;
    const v = Math.max(a.activity, a.turnEnd ?? 0);
    if (v > this.seenOf(f)) this.markSeen(f.id, v);
  }

  private markSeen(id: string, at: number): void {
    this.seen[id] = at;
    this.seenDirty[id] = at;
    if (!this.seenTimer)
      this.seenTimer = setTimeout(() => this.flushSeen(), SEEN_FLUSH_MS);
  }

  /** Persist pending last-seen times now (also called when leaving a chat). */
  flushSeen(): void {
    clearTimeout(this.seenTimer);
    this.seenTimer = undefined;
    const dirty = this.seenDirty;
    if (Object.keys(dirty).length === 0) return;
    this.seenDirty = {};
    api.markSeen(dirty).catch(() => {
      // Kept locally for this run; the next change tries again.
    });
  }

  // ---------- chats ----------

  get shown(): Conn | undefined {
    const v = this.view;
    return v.kind === "friend" ? this.connOfFriend(v.id) : undefined;
  }

  /** Colour preset of the terminal area (unknown ids fall back to the default). */
  get termPreset(): TerminalPreset {
    return presetById(this.settings.terminalTheme);
  }

  /** Terminal font (unknown ids fall back to the system monospace). */
  get termFont(): TerminalFont {
    return fontById(this.settings.terminalFont);
  }

  /** Terminal font size in points. */
  get termFontSize(): number {
    return fontSize(this.settings.terminalFontSize);
  }

  /** Attention state of one window (see `attention`). */
  windowAttention(c: Conn, windowId: string): "output" | "bell" | undefined {
    return this.attention[`${c.uid}:${windowId}`];
  }

  /** Strongest attention state among a connection's windows. */
  connAttention(c: Conn): "output" | "bell" | undefined {
    let best: "output" | "bell" | undefined;
    for (const w of c.windows) {
      const a = this.attention[`${c.uid}:${w.id}`];
      if (a === "bell") return a;
      if (a) best = a;
    }
    return best;
  }

  /** Output from a pane: mark its window if it isn't in view; notify on a background bell. */
  private onPaneOutput(
    connId: string,
    paneId: string,
    bytes: Uint8Array,
  ): void {
    const pk = paneKey(connId, paneId);
    let sc = this.scanners.get(pk);
    if (!sc) this.scanners.set(pk, (sc = new AlertScanner()));
    const alerts = sc.feed(bytes);
    const c = this.conns.find((x) => x.id === connId);
    const w = c?.windows.find((x) => x.panes.some((p) => p.id === paneId));
    if (!c || !w) return;
    const inView =
      this.view.kind === "friend" && this.view.id === c.friendId && w.active;
    const k = `${c.uid}:${w.id}`;
    if (alerts.length > 0) {
      if (inView && this.appActive) return;
      if (this.attention[k] !== "bell") this.attention[k] = "bell";
      if (!this.friend(c.friendId)?.muted)
        this.notifyAlert(c, w.name, pk, alerts[alerts.length - 1]);
    } else if (!inView && !this.attention[k]) {
      this.attention[k] = "output";
    }
  }

  /** One notification per pane per few seconds (a burst of bells is one event). */
  private notifyAlert(c: Conn, windowName: string, pk: string, a: Alert): void {
    const now = Date.now();
    if (now - (this.lastNotified.get(pk) ?? 0) < 4000) return;
    this.lastNotified.set(pk, now);
    const name = this.friend(c.friendId)?.name ?? c.label;
    const where = c.windows.length > 1 ? `${name} · ${windowName}` : name;
    const title = a.title ? `${a.title} — ${where}` : where;
    const body =
      a.body ?? (a.title ? "" : t("在等你（响铃）", "Waiting for you (bell)"));
    api.notify(title, body).catch(() => {});
  }

  get selectedHost(): HostEntry | undefined {
    const v = this.view;
    return v.kind === "hosts" && v.hostId ? this.host(v.hostId) : undefined;
  }

  byId(connId: string): Conn | undefined {
    return this.conns.find((c) => c.id === connId);
  }

  /**
   * Raw mode of a pane: what the user chose, else automatic. It is automatic while a program
   * that *switched* to the alternate screen is up (vim, less, htop: they need every key).
   * A program that was already there when the chat connected is the agent's own interface
   * (Codex draws on the alternate screen), and gets the input box like any other agent; so
   * does a friend for whom the user has gone back to the input box before.
   */
  isRaw(connId: string, paneId: string): boolean {
    const k = paneKey(connId, paneId);
    const chosen = this.rawOverride[k];
    if (chosen !== undefined) return chosen;
    if (!this.alt[k] || this.altBase[k]) return false;
    const friendId = this.byId(connId)?.friendId;
    return !(friendId && this.preferInput[friendId]);
  }

  /** Raw mode of the shown connection's active pane. */
  get raw(): boolean {
    const c = this.shown;
    const p = c && activePane(c);
    return !!(c?.id && p && this.isRaw(c.id, p.id));
  }

  toggleRaw(): void {
    const c = this.shown;
    const p = c && activePane(c);
    if (!c?.id || !p) return;
    const k = paneKey(c.id, p.id);
    const next = !this.isRaw(c.id, p.id);
    this.rawOverride[k] = next;
    // Back to the input box under a full-screen program: this friend's program is one to
    // talk to, not one to drive. Remember it, so raw mode doesn't come back by itself.
    if (!next && this.alt[k] && !this.preferInput[c.friendId]) {
      this.preferInput[c.friendId] = true;
      try {
        localStorage.setItem(
          PREFER_INPUT_KEY,
          JSON.stringify(Object.keys(this.preferInput)),
        );
      } catch {
        // Kept for this run only.
      }
    }
    if (next) this.focusTerminal();
    else this.focusComposer();
  }

  flash(msg: string): void {
    this.notice = msg;
    clearTimeout(this.noticeTimer);
    this.noticeTimer = setTimeout(() => (this.notice = null), 6000);
  }

  async init(): Promise<void> {
    if (this.started) return;
    this.started = true;
    await initBackend();
    $effect.root(() => {
      // The terminals follow the selected preset, including optimistic changes from the picker,
      // and so does the rest of the window (see chromeVars in themes.ts).
      $effect(() => terminals.setTheme(this.termPreset.theme));
      $effect(() => applyChrome(this.termPreset));
      $effect(() => i18n.set(this.settings.language));
      // Viewing a window clears its mark (once the app is in front).
      $effect(() => {
        const c = this.shown;
        if (!c || !this.appActive) return;
        const w = activeWindow(c);
        if (!w) return;
        const k = `${c.uid}:${w.id}`;
        if (untrack(() => this.attention[k])) delete this.attention[k];
      });
      // Coming back to the app with a chat open: what it shows is now seen.
      $effect(() => {
        void this.appActive;
        void this.view;
        untrack(() => {
          this.touchSeen();
          const f = this.shownFriend;
          if (f && this.appActive && this.needsYou[f.id])
            delete this.needsYou[f.id];
        });
      });
      // Tell every reachable host the names agents may address with `paneline send`.
      $effect(() => {
        if (!this.ready) return;
        const names = this.book.friends.map((f) => f.name);
        void this.linkedHosts;
        untrack(() => this.schedulePublish(names));
      });
      // Dock badge: friends waiting for you (muted ones don't count).
      $effect(() => {
        const n = this.book.friends.filter(
          (f) => !f.muted && this.statusOf(f) === "unread",
        ).length;
        api.setAttentionCount(n).catch(() => {});
      });
      // Menu-bar menu: "N connected".
      $effect(() => {
        const total = this.conns.length;
        const up = this.conns.filter((c) => c.status === "connected").length;
        api.setTrayStatus(up, total).catch(() => {});
      });
      $effect(() => terminals.setFont(this.termFont.css, this.termFontSize));
      $effect(() =>
        document.documentElement.style.setProperty(
          "--term-mono",
          this.termFont.css,
        ),
      );
      // Keep a link to every host that has a friend, and to the other hosts that work.
      $effect(() => {
        if (!this.ready) return;
        const refs = this.hosts
          .filter((h) => this.isWatched(h.id))
          .map((h) => ({ id: h.id, target: $state.snapshot(h.target) }));
        const key = JSON.stringify(refs);
        untrack(() => {
          if (key === this.watchKey) return;
          this.watchKey = key;
          const ids = new Set(refs.map((r) => r.id));
          for (const id of Object.keys(this.rosters))
            if (!ids.has(id)) {
              delete this.rosters[id];
              this.rosterSeen.delete(id);
            }
          api
            .watchHosts(refs)
            .catch((e) =>
              this.flash(
                t(
                  `无法开始监视主机：${errText(e)}`,
                  `Couldn’t start watching the hosts: ${errText(e)}`,
                ),
              ),
            );
        });
      });
    });
    terminals.hooks = {
      isRaw: (connId, paneId) => this.isRaw(connId, paneId),
      onAltChange: (connId, paneId, alternate, restored) => {
        const k = paneKey(connId, paneId);
        this.alt[k] = alternate;
        if (restored) {
          // Seen in a redraw: the pane was already like this. Nothing the user chose changes.
          this.altBase[k] = alternate;
        } else {
          // The program switched screens just now: the automatic choice applies afresh.
          this.altBase[k] = false;
          delete this.rawOverride[k];
        }
        const c = this.shown;
        const p = c && activePane(c);
        if (c?.id === connId && p?.id === paneId) {
          if (this.isRaw(connId, paneId)) this.focusTerminal();
          else this.focusComposer();
        }
      },
      redirectToComposer: () => this.focusComposer(),
      onData: (connId, paneId, data) => this.queueRaw(connId, paneId, data),
      // Scrolling a program's own view is reading, not an interaction.
      onWheel: (connId, paneId, data) =>
        this.queueRaw(connId, paneId, data, false),
      onOutput: (connId, paneId, bytes) =>
        this.onPaneOutput(connId, paneId, bytes),
    };
    const syncActive = () => {
      this.appActive =
        document.visibilityState === "visible" && document.hasFocus();
    };
    syncActive();
    window.addEventListener("focus", syncActive);
    window.addEventListener("blur", syncActive);
    document.addEventListener("visibilitychange", syncActive);
    window.addEventListener("beforeunload", () => this.flushSeen());
    await Promise.all([
      events.onOutput((e) => terminals.output(e.connId, e.paneId, e.dataB64)),
      events.onRestore((e) => terminals.restore(e)),
      events.onState((e) => this.onState(e)),
      events.onLayout((e) => this.onLayout(e)),
      events.onRoster((e) => this.onRoster(e)),
    ]);
    await Promise.all([
      this.refreshHosts(),
      this.loadSettings(),
      this.loadBook(),
    ]);
    this.ready = true;
    if (mockScenario) await mockScenario();
  }

  async refreshHosts(): Promise<void> {
    try {
      this.hosts = await api.listHosts();
      this.hostsError = null;
    } catch (e) {
      this.hostsError = errText(e);
    } finally {
      this.hostsLoaded = true;
    }
  }

  async loadSettings(): Promise<void> {
    try {
      const s = await api.getSettings();
      this.saved = s;
      this.adopt(s);
    } catch (e) {
      this.flash(
        t(
          `读取 PaneLine 的设置失败：${errText(e)}`,
          `Couldn’t read PaneLine’s settings: ${errText(e)}`,
        ),
      );
    }
  }

  /** Take settings returned by the backend, keeping choices that are still being saved. */
  private adopt(s: Settings): void {
    const next = { ...s, voice: { ...NO_VOICE, ...s.voice } };
    for (const k of this.saving)
      (next as unknown as Record<string, unknown>)[k] = this.settings[k];
    this.settings = next;
  }

  /**
   * Persist the current values of `keys` with `write` (which reads them when called). The UI has
   * already applied them. Changing them again while a write is in flight sends one more write
   * with the latest values afterwards, so what is saved is always the last choice. On failure
   * the fields go back to the last saved values.
   */
  private async persist(
    keys: (keyof Settings)[],
    write: () => Promise<Settings>,
    what: string,
  ): Promise<void> {
    if (keys.some((k) => this.saving.has(k))) return;
    const snap = () => JSON.stringify(keys.map((k) => this.settings[k]));
    for (const k of keys) this.saving.add(k);
    try {
      for (;;) {
        const sending = snap();
        let s: Settings;
        try {
          s = await write();
        } catch (e) {
          for (const k of keys)
            (this.settings as unknown as Record<string, unknown>)[k] =
              this.saved[k];
          this.flash(
            t(
              `保存${what}失败：${errText(e)}`,
              `Couldn’t save ${what}: ${errText(e)}`,
            ),
          );
          return;
        }
        this.saved = s;
        if (snap() === sending) {
          for (const k of keys) this.saving.delete(k);
          this.adopt(s);
          return;
        }
      }
    } finally {
      for (const k of keys) this.saving.delete(k);
    }
  }

  /** Switch the terminal colour preset: applied at once (live), then saved. Default = `null`. */
  async setTerminalTheme(id: string): Promise<void> {
    this.settings.terminalTheme =
      presetById(id).id === DEFAULT_THEME_ID ? null : id;
    await this.persist(
      ["terminalTheme"],
      () => api.setTerminalTheme(this.settings.terminalTheme),
      t("配色", "the colours"),
    );
  }

  /** Switch the interface language: applied at once, then saved. Chinese is stored as `null`. */
  async setLanguage(lang: Language): Promise<void> {
    this.settings.language = lang === "en" ? "en" : null;
    await this.persist(
      ["language"],
      () => api.setLanguage(this.settings.language),
      t("语言设置", "the language"),
    );
    // The backend names the local host in the interface language.
    await this.refreshHosts();
  }

  /** Change how speech becomes text (engine, model, language, words, server): applied, then saved. */
  async setVoice(voice: VoiceSettings): Promise<void> {
    this.settings.voice = voice;
    await this.persist(
      ["voice"],
      () => api.setVoiceSettings($state.snapshot(this.settings.voice)),
      t("语音设置", "the voice settings"),
    );
  }

  /** Switch the terminal font and/or size (live), then save. Defaults are stored as `null`. */
  async setTerminalFont(change: {
    font?: string;
    size?: number;
  }): Promise<void> {
    if (change.font !== undefined)
      this.settings.terminalFont =
        fontById(change.font).id === DEFAULT_FONT_ID ? null : change.font;
    if (change.size !== undefined) {
      const n = fontSize(change.size);
      this.settings.terminalFontSize = n === FONT_SIZE_DEFAULT ? null : n;
    }
    await this.persist(
      ["terminalFont", "terminalFontSize"],
      () =>
        api.setTerminalFont(
          this.settings.terminalFont,
          this.settings.terminalFontSize,
        ),
      t("终端字体", "the terminal font"),
    );
  }

  /** ⌘+ / ⌘− / ⌘0. */
  bumpFontSize(delta: 1 | -1 | 0): void {
    const now = this.termFontSize;
    const next =
      delta === 0
        ? FONT_SIZE_DEFAULT
        : Math.min(FONT_SIZE_MAX, Math.max(FONT_SIZE_MIN, now + delta));
    if (next !== now) void this.setTerminalFont({ size: next });
  }

  isHidden(id: string): boolean {
    return this.settings.hiddenHosts.includes(id);
  }

  isWorking(id: string): boolean {
    return this.settings.workingHosts.includes(id);
  }

  /** Hide / unhide a host in the host list (optimistic, persisted by the backend). */
  async setHidden(id: string, hidden: boolean): Promise<void> {
    if (this.isHidden(id) === hidden) return;
    const before = this.settings.hiddenHosts;
    this.settings.hiddenHosts = hidden
      ? [...before, id]
      : before.filter((x) => x !== id);
    try {
      this.adopt(await api.setHostHidden(id, hidden));
    } catch (e) {
      this.settings.hiddenHosts = before;
      this.flash(
        `Couldn’t ${hidden ? "hide" : "unhide"} the host: ${errText(e)}`,
      );
    }
  }

  /** Remember that ssh worked for this host (it then gets a link and session listings). Once per host. */
  markWorking(id: string): void {
    if (this.isWorking(id)) return;
    this.settings.workingHosts = [...this.settings.workingHosts, id];
    api
      .markHostWorking(id)
      .then((s) => this.adopt(s))
      .catch(() => {
        // Not worth a notice: the host just won't be watched automatically next time.
      });
  }

  async deleteHost(id: string): Promise<void> {
    try {
      await api.deleteConnection(id);
      if (this.view.kind === "hosts" && this.view.hostId === id)
        this.view = { kind: "hosts", hostId: null };
      await this.refreshHosts();
    } catch (e) {
      this.flash(errText(e));
    }
  }

  /** Open a chat connection to `session` (the friend's tmux session) and start attaching. */
  private async connect(
    host: HostEntry,
    f: Friend,
    session: string,
  ): Promise<void> {
    const c: Conn = {
      uid: this.nextUid++,
      hostId: host.id,
      friendId: f.id,
      id: null,
      label: f.name,
      target: host.target,
      session,
      status: "connecting",
      message: null,
      sessionName: session,
      windows: [],
      history: this.histories.get(f.id) ?? [],
      histIdx: null,
      histDraft: "",
      draft: this.drafts.get(f.id) ?? "",
      lastShown: Date.now(),
    };
    this.conns.push(c);
    this.trimChats();
    await this.startConnect(c.uid);
  }

  /** Close the least recently shown chats of friends that aren't pinned, beyond `MAX_CHATS`. */
  private trimChats(): void {
    const shownId = this.view.kind === "friend" ? this.view.id : null;
    const loose = this.conns
      .filter((c) => !this.friend(c.friendId)?.pinned)
      .sort((a, b) => a.lastShown - b.lastShown);
    let over = loose.length - MAX_CHATS;
    for (const c of loose) {
      if (over <= 0) break;
      if (c.friendId === shownId) continue;
      over--;
      void this.close(c.uid);
    }
  }

  /** The chat for `session` on `target`, preferring a live one. */
  connFor(target: ConnTarget, session: string): Conn | undefined {
    const matches = this.conns.filter(
      (c) =>
        sameTarget(c.target, target) &&
        (c.sessionName === session || c.session === session),
    );
    return matches.find(isLive) ?? matches[0];
  }

  /** Reconnect an entry that ended (error / disconnected) as a fresh backend connection. */
  async reconnect(uid: number): Promise<void> {
    const c = this.conns.find((x) => x.uid === uid);
    if (!c) return;
    // The agent may have another member session by now (the one it had may be gone).
    const f = this.friend(c.friendId);
    const a = f && this.agentOf(f);
    if (a && !a.sessions.includes(c.session)) c.session = a.sessions[0];
    if (c.id) terminals.disposeConn(c.id);
    c.id = null;
    c.windows = [];
    c.status = "connecting";
    c.message = null;
    await this.startConnect(uid);
  }

  private async startConnect(uid: number): Promise<void> {
    const entry = () => this.conns.find((x) => x.uid === uid);
    const c = entry();
    if (!c) return;
    this.inFlight++;
    try {
      // Attach only: a session that vanished must not come back as an empty shell.
      const id = await api.connect($state.snapshot(c.target), c.session, true);
      const now = entry();
      if (!now) {
        // Closed while connecting.
        api.disconnect(id).catch(() => {});
        terminals.disposeConn(id);
        return;
      }
      now.id = id;
      const st = this.pendingState.get(id);
      const lay = this.pendingLayout.get(id);
      this.pendingState.delete(id);
      this.pendingLayout.delete(id);
      if (st) this.onState(st);
      if (lay) this.onLayout(lay);
    } catch (e) {
      const now = entry();
      if (now) {
        now.status = "error";
        now.message = errText(e);
      }
    } finally {
      this.inFlight--;
      if (this.inFlight === 0) {
        this.pendingState.clear();
        this.pendingLayout.clear();
      }
    }
  }

  /** Disconnect (if live) and remove the chat. The friend stays; its session keeps running. */
  async close(uid: number): Promise<void> {
    const idx = this.conns.findIndex((x) => x.uid === uid);
    if (idx < 0) return;
    const c = this.conns[idx];
    const id = c.id;
    const live = isLive(c);
    this.histories.set(c.friendId, $state.snapshot(c.history));
    this.conns.splice(idx, 1);
    for (const k of Object.keys(this.attention))
      if (k.startsWith(`${uid}:`)) delete this.attention[k];
    if (id) {
      terminals.disposeConn(id);
      this.lastSize.delete(id);
      for (const k of Object.keys(this.alt))
        if (k.startsWith(id + "/")) delete this.alt[k];
      for (const k of Object.keys(this.rawOverride))
        if (k.startsWith(id + "/")) delete this.rawOverride[k];
      for (const k of Object.keys(this.altBase))
        if (k.startsWith(id + "/")) delete this.altBase[k];
      if (live) {
        try {
          await api.disconnect(id);
        } catch (e) {
          this.flash(errText(e));
        }
      }
    }
  }

  private onState(e: StateEvent): void {
    const c = this.byId(e.connId);
    if (!c) {
      if (this.inFlight > 0) this.pendingState.set(e.connId, e);
      return;
    }
    const was = c.status;
    c.status = e.status;
    c.message = e.message;
    if (e.status === "connected" && was !== "connected") {
      this.markWorking(c.hostId);
      // Re-send the last known size (once after connect / re-attach).
      const s = this.lastSize.get(e.connId);
      if (s) this.sendResize(e.connId, s.cols, s.rows);
    }
  }

  private onLayout(e: LayoutEvent): void {
    const c = this.byId(e.connId);
    if (!c) {
      if (this.inFlight > 0) this.pendingLayout.set(e.connId, e);
      return;
    }
    c.sessionName = e.sessionName;
    c.windows = [...e.windows].sort((a, b) => a.index - b.index);
    const live = new Set<string>();
    for (const w of e.windows)
      for (const p of w.panes) {
        live.add(p.id);
        terminals.noteSize(e.connId, p.id, p.width, p.height);
      }
    terminals.prune(e.connId, live);
  }

  /** Debounced client resize for a connection. */
  /**
   * `claim`: send it even if the size is the one sent last. tmux lets only one client decide
   * a window's size, the one that attached or asked last (see `Conn::resize` in client.rs);
   * a chat that comes into view, or the app coming back to the front, asks again so the
   * pane follows this window rather than another client's.
   */
  requestResize(
    connId: string,
    cols: number,
    rows: number,
    claim = false,
  ): void {
    const prev = this.lastSize.get(connId);
    if (!claim && prev && prev.sent && prev.cols === cols && prev.rows === rows)
      return;
    this.lastSize.set(connId, { cols, rows, sent: false });
    clearTimeout(this.resizeTimers.get(connId));
    this.resizeTimers.set(
      connId,
      setTimeout(() => {
        this.resizeTimers.delete(connId);
        const s = this.lastSize.get(connId);
        if (s) this.sendResize(connId, s.cols, s.rows);
      }, RESIZE_DEBOUNCE_MS),
    );
  }

  private sendResize(connId: string, cols: number, rows: number): void {
    const c = this.byId(connId);
    if (!c || c.status !== "connected") return;
    this.lastSize.set(connId, { cols, rows, sent: true });
    api.resize(connId, cols, rows).catch((e) => this.flash(errText(e)));
  }

  async tmux(c: Conn, action: TmuxAction): Promise<void> {
    if (!c.id) return;
    // Optimistic selection so tab / pane switches feel instant; the next layout snapshot wins.
    if (action.type === "selectWindow") {
      for (const w of c.windows) w.active = w.id === action.windowId;
    } else if (action.type === "selectPane") {
      const w = activeWindow(c);
      if (w) for (const p of w.panes) p.active = p.id === action.paneId;
    }
    try {
      await api.tmuxAction(c.id, action);
    } catch (e) {
      this.flash(errText(e));
    }
  }

  selectWindowAt(position: number): void {
    const c = this.shown;
    const w = c?.windows[position];
    if (c && w) void this.tmux(c, { type: "selectWindow", windowId: w.id });
  }

  newWindow(): void {
    const c = this.shown;
    if (c?.status === "connected") void this.tmux(c, { type: "newWindow" });
  }

  /** Send a composer message to the shown chat's active pane. */
  async send(raw: string): Promise<boolean> {
    const c = this.shown;
    const p = c && activePane(c);
    if (!c?.id || !p || c.status !== "connected") return false;
    // Trailing newlines/spaces would land in the program's input (e.g. an extra line in
    // Claude Code's prompt) before the Enter; Send means "this, then Enter".
    const text = raw.replace(/\s+$/, "");
    const short = !text.includes("\n") && text.length <= 200;
    // Long or multi-line text goes as a paste: the backend uses tmux `paste-buffer -p`,
    // which adds bracketed-paste markers only if the pane's program asked for them.
    const bracketed = !short;
    try {
      const connId = c.id,
        paneId = p.id;
      await this.queueJob(connId, () =>
        api.sendInput(connId, paneId, text, bracketed, true),
      );
    } catch (e) {
      this.flash(errText(e));
      return false;
    }
    if (text.trim() && c.history[c.history.length - 1] !== text) {
      c.history.push(text);
      if (c.history.length > HISTORY_MAX)
        c.history.splice(0, c.history.length - HISTORY_MAX);
    }
    c.histIdx = null;
    terminals.get(c.id, p.id)?.term.scrollToBottom();
    if (text.trim()) this.touchUsed(c.friendId);
    return true;
  }

  /**
   * You just wrote to this friend (or forwarded it something): it moves up the chat list.
   * Messages typed in quick succession are written once; `force` writes regardless.
   */
  touchUsed(friendId: string, force = false, expect = true): void {
    if (expect) this.expectReply(friendId);
    const f = this.friend(friendId);
    const now = nowSec();
    if (!f || (!force && now - f.lastUsed < 5)) return;
    f.lastUsed = now;
    api
      .updateFriend(friendId, { lastUsed: now })
      .then((b) => (this.book = b))
      .catch(() => {});
  }

  private saveRepliedAt(): void {
    const known = new Set(this.book.friends.map((f) => f.id));
    for (const id of Object.keys(this.repliedAt))
      if (!known.has(id)) delete this.repliedAt[id];
    try {
      localStorage.setItem(REPLIED_AT_KEY, JSON.stringify(this.repliedAt));
    } catch {
      // Kept for this run only.
    }
  }

  /**
   * A message has just gone to this friend: show it as working at once. The host link only
   * says so after two polls with output (a single one is a blip, see roster.rs), which
   * would leave a gap of a few seconds right after sending.
   */
  private expectReply(friendId: string): void {
    this.expecting[friendId] = true;
    clearTimeout(this.expectTimers.get(friendId));
    this.expectTimers.set(
      friendId,
      setTimeout(() => {
        this.expectTimers.delete(friendId);
        delete this.expecting[friendId];
      }, EXPECT_REPLY_MS),
    );
  }

  // ---- composer draft and local history ----
  // Components get the Conn as a prop and must not mutate it; these do it on their behalf.

  setDraft(c: Conn, text: string): void {
    c.draft = text;
    this.saveDraft(c.friendId, text);
  }

  /** The user edited the input line: stop browsing history. */
  editDraft(c: Conn, text: string): void {
    c.draft = text;
    c.histIdx = null;
    this.saveDraft(c.friendId, text);
  }

  /** Keep a friend's unsent text (debounced write; it survives closing the chat and restarts). */
  private saveDraft(friendId: string, text: string): void {
    if ((this.drafts.get(friendId) ?? "") === text) return;
    this.drafts.set(friendId, text);
    clearTimeout(this.draftTimers.get(friendId));
    this.draftTimers.set(
      friendId,
      setTimeout(() => {
        this.draftTimers.delete(friendId);
        api.setDraft(friendId, this.drafts.get(friendId) ?? "").catch(() => {});
      }, DRAFT_SAVE_MS),
    );
  }

  /** ↑ at the first line: show the previous history entry. False if there is none. */
  historyBack(c: Conn, current: string): boolean {
    const h = c.history;
    if (h.length === 0) return false;
    if (c.histIdx === null) {
      c.histDraft = current;
      c.histIdx = h.length - 1;
    } else if (c.histIdx > 0) c.histIdx--;
    else return false;
    c.draft = h[c.histIdx];
    return true;
  }

  /** ↓ at the last line while browsing history: the next entry, or back to the draft. */
  historyForward(c: Conn): boolean {
    if (c.histIdx === null) return false;
    if (c.histIdx < c.history.length - 1) {
      c.histIdx++;
      c.draft = c.history[c.histIdx];
    } else {
      c.histIdx = null;
      c.draft = c.histDraft;
    }
    return true;
  }

  // ---- ordered input ----
  // Tauri runs commands concurrently, so two un-awaited sends can reach tmux in either
  // order. Every send for a connection goes through one queue. While a send is in flight,
  // further raw keys for the same pane are merged into one chunk, so typing in raw mode
  // never waits a round trip per key and keys always arrive in order.
  private sendQueues = new Map<string, SendItem[]>();
  private sendBusy = new Set<string>();

  private queueRaw(
    connId: string,
    paneId: string,
    data: string,
    interaction = true,
  ): void {
    // Keys typed straight into the pane are an interaction too (they don't announce a reply).
    const friendId = this.byId(connId)?.friendId;
    if (friendId && interaction) this.touchUsed(friendId, false, false);
    const q = this.sendQueues.get(connId) ?? [];
    const last = q[q.length - 1];
    if (last?.kind === "raw" && last.paneId === paneId) last.data += data;
    else q.push({ kind: "raw", paneId, data });
    this.sendQueues.set(connId, q);
    void this.pump(connId);
  }

  private queueJob(connId: string, run: () => Promise<void>): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const q = this.sendQueues.get(connId) ?? [];
      q.push({ kind: "job", run, resolve, reject });
      this.sendQueues.set(connId, q);
      void this.pump(connId);
    });
  }

  private async pump(connId: string): Promise<void> {
    if (this.sendBusy.has(connId)) return;
    this.sendBusy.add(connId);
    try {
      for (;;) {
        const item = this.sendQueues.get(connId)?.shift();
        if (!item) break;
        if (item.kind === "raw") {
          try {
            await api.sendRaw(connId, item.paneId, item.data);
          } catch (e) {
            this.flash(errText(e));
          }
        } else {
          try {
            await item.run();
            item.resolve();
          } catch (e) {
            item.reject(e);
          }
        }
      }
    } finally {
      this.sendBusy.delete(connId);
      if (!this.sendQueues.get(connId)?.length) this.sendQueues.delete(connId);
    }
  }
}

export const app = new AppStore();
