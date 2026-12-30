// Application state: hosts, open connections (several at once, one shown), per-pane mode
// (composer vs raw) and the glue between backend events, the terminal registry and the UI.
import { untrack, tick } from "svelte";
import {
  checkBook,
  emptyBook,
  order,
  newLetter,
  ready,
  fixed,
  dispatch,
  resetRecipient,
  normalizeText,
  textProblem,
  type Contact,
  type Book,
  type Letter,
} from "../contacts";
import type {
  ConnStatus,
  ConnTarget,
  HostEntry,
  LayoutEvent,
  PaneInfo,
  Settings,
  StateEvent,
  WindowInfo,
} from "$lib/api";
import { api, events, initBackend } from "$lib/backend";
import { terminals } from "$lib/terminals";
import { presetById, type TerminalPreset } from "$lib/themes";
import { AlertScanner } from "$lib/alerts";
import {
  DEFAULT_FONT_ID,
  FONT_SIZE_DEFAULT,
  FONT_SIZE_MAX,
  FONT_SIZE_MIN,
  fontById,
  fontSize,
  type TerminalFont,
} from "$lib/fonts";

export interface Conn {
  friend: Contact;
  /** Local id, stable for the lifetime of the entry (survives user-triggered reconnects). */
  uid: number;
  /** HostEntry.id this connection was opened from. */
  hostId: string;
  /** Backend connection id; null while `connect` is in flight. */
  id: string | null;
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
}

export type View = { kind: "none" } | { kind: "conn"; uid: number };

const HISTORY_MAX = 200;
const RESIZE_DEBOUNCE_MS = 100;

export function errText(e: unknown): string {
  if (typeof e === "string") return e;
  if (e instanceof Error) return e.message;
  return String(e);
}

export const paneKey = (connId: string, paneId: string) =>
  `${connId}/${paneId}`;

/** The connection is attached or trying to be (not ended). */
export const isLive = (c: Conn) =>
  c.status !== "disconnected" && c.status !== "error";

export function activeWindow(c: Conn): WindowInfo | undefined {
  return c.windows.find((w) =>
    w.panes.some((p) => p.id === c.friend.peer.paneId),
  );
}
export function activePane(c: Conn): PaneInfo | undefined {
  const w = activeWindow(c);
  return w?.panes.find((p) => p.id === c.friend.peer.paneId);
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
  book = $state<Book>(emptyBook());
  bookError = $state("");
  saveError = $state("");
  letters = $state<Letter[]>([]);
  reviewOpen = $state(false);
  private writes = Promise.resolve();
  private lastOpened = new Map<string, number>();
  private storedDrafts = $state<Record<string, string>>({});
  get selected() {
    return this.friend(this.book.selected);
  }
  friend(id: string | null) {
    return this.book.friends.find((f) => f.id === id);
  }
  host(id: string) {
    return this.hosts.find((h) => h.id === id);
  }
  connection(id: string) {
    return this.conns.find((c) => c.friend?.id === id);
  }
  draft(id: string) {
    return this.connection(id)?.draft ?? this.storedDrafts[id] ?? "";
  }
  saveBook() {
    if (this.bookError) return;
    checkBook(this.book);
    const copy = $state.snapshot(this.book);
    this.writes = this.writes.then(async () => {
      try {
        await api.saveContacts(copy);
        this.saveError = "";
      } catch (e) {
        this.saveError = "通讯录保存失败 · " + errText(e);
      }
    });
  }
  async removeFriend(id: string) {
    const conn = this.connection(id);
    this.book.friends = this.book.friends.filter((f) => f.id !== id);
    this.letters = this.letters.filter((l) => l.from !== id);
    for (const l of this.letters) if (l.to === id) resetRecipient(l, "");
    delete this.storedDrafts[id];
    this.lastOpened.delete(id);
    if (this.book.selected === id) {
      this.book.selected = null;
      this.view = { kind: "none" };
    }
    this.saveBook();
    if (conn) await this.close(conn.uid);
    if (!this.selected) {
      const first = [...this.book.friends].sort(order)[0];
      if (first) await this.select(first);
    }
  }
  async detach(f: Contact) {
    const c = this.connection(f.id);
    if (!c) return;
    this.storedDrafts[f.id] = c.draft;
    if (this.shown === c) this.view = { kind: "none" };
    for (const l of this.letters) if (l.to === f.id) resetRecipient(l, l.to);
    await this.close(c.uid);
  }
  async ensure(f: Contact): Promise<Conn> {
    const host = this.host(f.hostId);
    if (!host) throw new Error("找不到机器配置，请重新绑定");
    this.lastOpened.set(f.id, Date.now());
    let c = this.connection(f.id);
    if (!c) {
      this.conns.push({
        friend: f,
        uid: this.nextUid++,
        hostId: host.id,
        id: null,
        label: f.name,
        target: host.target,
        session: f.peer.session,
        status: "connecting",
        message: null,
        sessionName: f.peer.session,
        windows: [],
        history: [],
        histIdx: null,
        histDraft: "",
        draft: this.storedDrafts[f.id] ?? "",
      });
      c = this.connection(f.id)!;
      delete this.storedDrafts[f.id];
      void this.startConnect(c.uid);
    } else if (!isLive(c)) {
      void this.reconnect(c.uid);
    }
    this.trimConnections(f.id);
    return c;
  }
  private trimConnections(except: string) {
    // Only idle, unpinned connections are reclaimable. Do not interrupt pending deliveries.
    const idle = this.conns.filter(
      (c) =>
        c.friend &&
        !c.friend.pin &&
        c.friend.id !== except &&
        c.friend.id !== this.book.selected &&
        this.connAttention(c) !== "bell" &&
        !this.sendBusy.has(c.id ?? "") &&
        !this.letters.some(
          (l) =>
            l.to === c.friend?.id &&
            ["checking", "sending", "ready"].includes(l.status),
        ),
    );
    idle.sort(
      (a, b) =>
        (this.lastOpened.get(a.friend!.id) ?? 0) -
        (this.lastOpened.get(b.friend!.id) ?? 0),
    );
    while (this.conns.length > 12 && idle.length)
      void this.detach(idle.shift()!.friend!);
  }
  async select(f: Contact) {
    this.book.selected = f.id;
    this.saveBook();
    try {
      const c = await this.ensure(f);
      if (this.book.selected !== f.id) return;
      this.rawOverride = {};
      this.view = { kind: "conn", uid: c.uid };
      await tick();
      if (!document.querySelector("dialog[open]")) this.focusComposer();
    } catch (e) {
      if (this.book.selected === f.id) this.view = { kind: "none" };
      this.flash(errText(e));
    }
  }
  selection(c: Conn) {
    const p = activePane(c);
    return c.id && p
      ? (terminals.get(c.id, p.id)?.term.getSelection() ?? "")
      : "";
  }
  startReview(c: Conn) {
    if (!c.friend) return;
    const text = this.selection(c);
    const existing = this.letters.some(
      (l) => l.from === c.friend?.id && l.status !== "sent",
    );
    if (!existing || text.trim())
      this.letters.push(
        newLetter(
          c.friend.id,
          text || c.draft,
          text ? "终端选文" : c.draft ? "输入框副本" : "新文稿",
        ),
      );
    if (text && c.id)
      terminals.get(c.id, c.friend.peer.paneId)?.term.clearSelection();
    this.reviewOpen = true;
  }
  async inspectLetter(l: Letter, to: string) {
    if (fixed(l)) return;
    resetRecipient(l, to);
    const f = this.friend(to);
    if (!f || f.id === l.from) return;
    const revision = l.revision;
    l.status = "checking";
    l.identity = f.peer.identity;
    try {
      const c = await this.ensure(f);
      const until = Date.now() + 20000;
      while (
        (!c.id || c.status !== "connected" || !activePane(c)) &&
        isLive(c) &&
        Date.now() < until
      ) {
        if (revision !== l.revision) return;
        await new Promise((r) => setTimeout(r, 80));
      }
      if (revision !== l.revision) return;
      if (c.status !== "connected" || !c.id || !activePane(c))
        throw new Error(c.message || "目标未连接或窗格已变化");
      l.connection = c.id;
      const preview = await api.previewForward(c.id);
      if (revision !== l.revision) return;
      l.preview = preview;
      l.reason = preview.problem ?? "";
      l.status = l.reason ? "blocked" : "ready";
    } catch (e) {
      if (revision === l.revision) {
        l.status = "blocked";
        l.reason = errText(e);
      }
    }
  }
  async sendLetters(batch: Letter[]) {
    await dispatch(batch.filter(ready), async (l) => {
      const c = this.connection(l.to);
      if (
        !c ||
        c.status !== "connected" ||
        c.id !== l.connection ||
        !c.friend ||
        c.friend.peer.identity !== l.identity ||
        !activePane(c)
      )
        throw new Error("好友绑定或连接已变化，请重新检查");
      const id = c.id!,
        preview = l.preview!;
      await this.queueJob(id, () =>
        api.forward(id, l.text, preview.token, preview.screen),
      );
      c.friend.recent = Date.now();
      this.saveBook();
    });
  }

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
  });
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
  /** The Paneline window is visible and focused. */
  appActive = $state(true);
  /** paneKey -> manual raw-mode choice; cleared on the next screen switch. */
  rawOverride = $state<Record<string, boolean>>({});

  /** Registered by the Composer / TerminalView components. */
  focusComposer: () => void = () => {};
  focusTerminal: () => void = () => {};

  private nextUid = 1;
  private started = false;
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
  };
  private saving = new Set<keyof Settings>();
  private pendingChecks = new Map<string, ReturnType<typeof setTimeout>>();
  private checkAfterOutput(connId: string, paneId: string) {
    const c = this.byId(connId);
    if (!c || c.friend.peer.paneId !== paneId) return;
    clearTimeout(this.pendingChecks.get(connId));
    this.pendingChecks.set(
      connId,
      setTimeout(async () => {
        this.pendingChecks.delete(connId);
        const hidden = () =>
          this.shown !== c || !this.appActive || this.reviewOpen;
        const w = activeWindow(c);
        if (!w || !hidden() || c.status !== "connected" || c.id !== connId)
          return;
        const k = paneKey(connId, paneId);
        const since = this.lastNotified.get(k) ?? 0;
        if (this.connAttention(c) === "bell" || Date.now() - since < 5000)
          return;
        const pending = await api.needsReview(connId).catch(() => false);
        if (
          !pending ||
          !hidden() ||
          this.byId(connId) !== c ||
          c.status !== "connected"
        )
          return;
        this.attention[c.uid + ":" + w.id] = "bell";
        c.friend.recent = Date.now();
        this.saveBook();
        if (!c.friend.muted) this.notifyAlert(c, k);
      }, 1400),
    );
  }
  private scanners = new Map<string, AlertScanner>();
  private lastNotified = new Map<string, number>();

  get shown(): Conn | undefined {
    const v = this.view;
    return v.kind === "conn"
      ? this.conns.find((c) => c.uid === v.uid)
      : undefined;
  }

  /** Colour preset of the terminal area (unknown ids fall back to the default). */
  get termPreset(): TerminalPreset {
    return presetById(
      this.settings.terminalTheme ??
        (typeof window !== "undefined" &&
        window.matchMedia("(prefers-color-scheme: dark)").matches
          ? "one-dark"
          : null),
    );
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
    if (!c || !w || c.friend.peer.paneId !== paneId) return;
    this.checkAfterOutput(connId, paneId);
    const onScreen =
      this.view.kind === "conn" &&
      this.view.uid === c.uid &&
      activePane(c)?.id === paneId &&
      this.appActive &&
      !document.querySelector("dialog[open]");
    const k = `${c.uid}:${w.id}`;
    if (alerts.length > 0) {
      if (onScreen && this.appActive) return;
      if (this.attention[k] !== "bell") this.attention[k] = "bell";
      if (Date.now() - c.friend.recent > 4000) {
        c.friend.recent = Date.now();
        this.saveBook();
      }
      if (!c.friend.muted) this.notifyAlert(c, pk);
    } else if (!onScreen && !this.attention[k]) {
      this.attention[k] = "output";
    }
  }

  /** One notification per pane per few seconds (a burst of bells is one event). */
  private notifyAlert(c: Conn, pk: string): void {
    const now = Date.now();
    if (now - (this.lastNotified.get(pk) ?? 0) < 4000) return;
    this.lastNotified.set(pk, now);
    api
      .notify(c.friend?.name ?? c.label, "有新的终端提醒，请查看")
      .catch(() => {});
  }

  byId(connId: string): Conn | undefined {
    return this.conns.find((c) => c.id === connId);
  }

  isRaw(connId: string, paneId: string): boolean {
    const k = paneKey(connId, paneId);
    return this.rawOverride[k] ?? false;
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
    // The terminals follow the selected preset, including optimistic changes from the picker.
    $effect.root(() => {
      $effect(() => terminals.setTheme(this.termPreset.theme));
      // Viewing a window clears its mark (once the app is in front).
      $effect(() => {
        const v = this.view;
        if (v.kind !== "conn" || !this.appActive || this.reviewOpen) return;
        const c = this.conns.find((x) => x.uid === v.uid);
        const w = c && activeWindow(c);
        if (!c || !w) return;
        const k = `${c.uid}:${w.id}`;
        if (untrack(() => this.attention[k])) delete this.attention[k];
      });
      // Dock badge: windows that asked for attention (muted hosts don't count).
      $effect(() => {
        const live = new Set(
          this.conns
            .filter((c) => !c.friend.muted)
            .flatMap((c) => c.windows.map((w) => `${c.uid}:${w.id}`)),
        );
        const n = Object.entries(this.attention).filter(
          ([k, v]) => v === "bell" && live.has(k),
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
    });
    terminals.hooks = {
      isRaw: (connId, paneId) => this.isRaw(connId, paneId),
      onAltChange: (connId, paneId, alternate) => {
        const k = paneKey(connId, paneId);
        this.alt[k] = alternate;
        delete this.rawOverride[k];
        const c = this.shown;
        const p = c && activePane(c);
        if (c?.id === connId && p?.id === paneId) {
          this.focusComposer();
        }
      },
      redirectToComposer: () => this.focusComposer(),
      onData: (connId, paneId, data) => this.queueRaw(connId, paneId, data),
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
    await Promise.all([
      events.onOutput((e) => terminals.output(e.connId, e.paneId, e.dataB64)),
      events.onRestore((e) => {
        terminals.restore(e);
        this.checkAfterOutput(e.connId, e.paneId);
      }),
      events.onState((e) => this.onState(e)),
      events.onLayout((e) => this.onLayout(e)),
    ]);
    await Promise.all([this.refreshHosts(), this.loadSettings()]);

    const saved = this.settings.contacts;
    if (saved) {
      try {
        checkBook(saved);
        this.book = saved;
      } catch (e) {
        this.bookError = errText(e);
        return;
      }
      const first = this.selected ?? [...this.book.friends].sort(order)[0];
      if (first) void this.select(first);
      for (const f of this.book.friends.filter((f) => f.pin && f !== first))
        void this.ensure(f).catch((e) => this.flash(errText(e)));
    }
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
      this.bookError = errText(e);
    }
  }

  /** Take settings returned by the backend, keeping choices that are still being saved. */
  private adopt(s: Settings): void {
    const next = { ...s };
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
          this.flash(`Couldn’t save ${what}: ${errText(e)}`);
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
    this.settings.terminalTheme = presetById(id).id;
    await this.persist(
      ["terminalTheme"],
      () => api.setTerminalTheme(this.settings.terminalTheme),
      "the terminal colours",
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
      "the terminal font",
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

  /** Hide / unhide a host in the sidebar's host list (optimistic, persisted by the backend). */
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

  /** Remember that ssh worked for this host (it then gets automatic session listings). Once per host. */
  markWorking(id: string): void {
    if (this.isWorking(id)) return;
    this.settings.workingHosts = [...this.settings.workingHosts, id];
    api
      .markHostWorking(id)
      .then((s) => this.adopt(s))
      .catch(() => {
        // Not worth a notice: the host just won't auto-list sessions next time.
      });
  }

  async deleteHost(id: string): Promise<void> {
    try {
      await api.deleteConnection(id);

      await this.refreshHosts();
    } catch (e) {
      this.flash(errText(e));
    }
  }

  /** Reconnect an entry that ended (error / disconnected) as a fresh backend connection. */
  async reconnect(uid: number): Promise<void> {
    const c = this.conns.find((x) => x.uid === uid);
    if (!c) return;
    if (c.id) {
      const old = c.id;
      terminals.disposeConn(old);
      if (isLive(c)) void api.disconnect(old).catch(() => {});
    }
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
      const id = await api.openFriend(c.target, c.friend.peer);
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

  /** Disconnect (if live) and remove the entry. */
  async close(uid: number): Promise<void> {
    const idx = this.conns.findIndex((x) => x.uid === uid);
    if (idx < 0) return;
    const c = this.conns[idx];
    const id = c.id;
    const live = isLive(c);
    this.conns.splice(idx, 1);
    if (this.view.kind === "conn" && this.view.uid === uid) {
      const next = this.conns[Math.min(idx, this.conns.length - 1)];
      this.view = next ? { kind: "conn", uid: next.uid } : { kind: "none" };
    }
    if (id) {
      terminals.disposeConn(id);
      clearTimeout(this.pendingChecks.get(id));
      this.pendingChecks.delete(id);
      for (const key of this.scanners.keys())
        if (key.startsWith(id + "/")) {
          this.scanners.delete(key);
          this.lastNotified.delete(key);
        }
      for (const key of Object.keys(this.attention))
        if (key.startsWith(uid + ":")) delete this.attention[key];
      this.lastSize.delete(id);
      for (const k of Object.keys(this.alt))
        if (k.startsWith(id + "/")) delete this.alt[k];
      for (const k of Object.keys(this.rawOverride))
        if (k.startsWith(id + "/")) delete this.rawOverride[k];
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
    if (e.status !== "connected") {
      for (const l of this.letters)
        if (l.connection === e.connId && !fixed(l)) resetRecipient(l, l.to);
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
    if (
      c.friend &&
      c.friend.peer.session !== e.sessionName &&
      e.windows.some((w) => w.panes.some((p) => p.id === c.friend?.peer.paneId))
    ) {
      c.friend.peer.session = e.sessionName;
      this.saveBook();
    }
    c.windows = [...e.windows].sort((a, b) => a.index - b.index);
    const live = new Set<string>();
    for (const w of e.windows) for (const p of w.panes) live.add(p.id);
    terminals.prune(e.connId, live);
  }

  /** Debounced client resize for a connection. */
  requestResize(connId: string, cols: number, rows: number): void {
    const prev = this.lastSize.get(connId);
    if (prev && prev.sent && prev.cols === cols && prev.rows === rows) return;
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

  /** Send a composer line to the shown connection's active pane. */
  async send(raw: string): Promise<boolean> {
    const c = this.shown;
    const p = c && activePane(c);
    if (!c?.id || !p || c.status !== "connected") return false;
    const text = normalizeText(raw);
    const why = textProblem(text);
    if (why) {
      this.flash(why);
      return false;
    }
    const bracketed = /[\n\t]/.test(text) || text.length > 200;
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
    if (c.friend) {
      c.friend.recent = Date.now();
      this.saveBook();
    }
    if (text.trim() && c.history[c.history.length - 1] !== text) {
      c.history.push(text);
      if (c.history.length > HISTORY_MAX)
        c.history.splice(0, c.history.length - HISTORY_MAX);
    }
    c.histIdx = null;
    terminals.get(c.id, p.id)?.term.scrollToBottom();
    return true;
  }

  // ---- composer draft and local history ----
  // Components get the Conn as a prop and must not mutate it; these do it on their behalf.

  setDraft(c: Conn, text: string): void {
    c.draft = text;
  }

  /** The user edited the input line: stop browsing history. */
  editDraft(c: Conn, text: string): void {
    c.draft = text;
    c.histIdx = null;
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

  /** Send raw bytes (quick keys) to the shown connection's active pane. */
  sendRaw(data: string): void {
    const c = this.shown;
    const p = c && activePane(c);
    if (!c?.id || !p || c.status !== "connected") return;
    this.queueRaw(c.id, p.id, data);
  }

  // ---- ordered input ----
  // Tauri runs commands concurrently, so two un-awaited sends can reach tmux in either
  // order. Every send for a connection goes through one queue. While a send is in flight,
  // further raw keys for the same pane are merged into one chunk, so typing in raw mode
  // never waits a round trip per key and keys always arrive in order.
  private sendQueues = new Map<string, SendItem[]>();
  private sendBusy = new Set<string>();

  private queueRaw(connId: string, paneId: string, data: string): void {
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

  /** Whether the shown pane wants application-cursor arrow keys (ESC O A instead of ESC [ A). */
  appCursor(): boolean {
    const c = this.shown;
    const p = c && activePane(c);
    return !!(
      c?.id &&
      p &&
      terminals.get(c.id, p.id)?.term.modes.applicationCursorKeysMode
    );
  }
}

export const app = new AppStore();
