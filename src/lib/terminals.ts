// Registry of xterm.js instances, one per (connection, pane). Terminals are created lazily the
// first time a pane is shown, kept while the user switches windows/panes, and disposed when the
// pane disappears from the layout or the connection is closed. Output for panes that have no
// terminal yet is buffered (bounded) and flushed on creation.
//
// Deliberately framework-free: the hot path (output events -> term.write) never touches Svelte
// reactivity. The UI learns about alternate-screen switches through `hooks.onAltChange`.
//
// A terminal here is a mirror of a tmux pane, fed with the pane's raw output. That only works
// while both have the same size: on a size change tmux and xterm each reflow their own copy and
// the copies differ, so whatever the program then repaints lands in the wrong place. Hence the
// rule: after any size change the pane is restored (redrawn from tmux's copy): see `noteSize`,
// `resize` and the `stale` flag.
import { isMac } from "$lib/platform";
import { Terminal, type ITheme } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebglAddon } from "@xterm/addon-webgl";
import type { RestoreEvent } from "./api";
import { b64ToBytes } from "./api";
import { presetById } from "./themes";
import { fontById, fontSize } from "./fonts";

export interface TermEntry {
  key: string;
  connId: string;
  paneId: string;
  term: Terminal;
  fit: FitAddon;
  /** Host element the terminal is opened into; moved between containers when re-shown. */
  el: HTMLDivElement;
  alternate: boolean;
  /** The pane changed size since this terminal was last redrawn from tmux: it needs a restore. */
  stale: boolean;
  /**
   * A restore is being written: the terminal is reset to the normal screen and then put back
   * on the screen the pane is on. Those switches are ours, not the program's.
   */
  restoring: boolean; /**
   * What the pane's program asked of the mouse: a tracking mode (DECSET 1000 / 1002 / 1003; 9 is
   * the old click-only one) and SGR coordinates (1006). In raw mode xterm does as asked. In
   * input-box mode it is not told: the mouse then selects and scrolls here, and only the
   * wheel is passed on (see `create`).
   */
  mouse: { tracking: number | null; sgr: boolean };
  /** Wheel movement not yet turned into a report (pixels). */
  wheel: number;
}

export interface TerminalHooks {
  /** Whether keystrokes typed into this pane's terminal should go to the server. */
  isRaw(connId: string, paneId: string): boolean;
  /**
   * The pane is on / off the alternate screen. `restored`: this was learned from a redraw
   * (the pane was already like that when we looked), not from the program switching just now.
   */
  onAltChange(
    connId: string,
    paneId: string,
    alternate: boolean,
    restored: boolean,
  ): void;
  /** A key was typed into the terminal while in composer mode: move focus to the composer. */
  redirectToComposer(): void;
  /** Raw-mode keystrokes / data. */
  onData(connId: string, paneId: string, data: string): void;
  /** Live output of a pane (not restores), for activity and bell detection. */
  onOutput(connId: string, paneId: string, bytes: Uint8Array): void;
  /**
   * The wheel was turned over a pane whose program takes the mouse, in input-box mode: mouse
   * reports for the program (it scrolls its own view; the terminal has nothing to scroll).
   */
  onWheel(connId: string, paneId: string, data: string): void;
}

/** DECSET modes that make a terminal report the mouse to the program. */
const MOUSE_TRACKING = [9, 1000, 1002, 1003];
/** A private-mode number no program uses: marks the mode changes this file writes itself. */
const OWN_MARK = 99999;
/** Wheel pixels per report: about one notch of a mouse wheel. */
const WHEEL_STEP = 40;

/** localStorage key: "dom" keeps the DOM renderer everywhere (an escape hatch for a bad GPU driver). */
const RENDERER_KEY = "paneline.renderer";

/**
 * WebGL is for the app on Windows / Linux. Not on the Mac (the DOM renderer is fine at its
 * integer display scales), not in a plain browser (the mock: nothing to gain, and headless
 * browsers have no GPU), and not when switched off with `RENDERER_KEY`.
 */
function wantsWebgl(): boolean {
  if (isMac || !("__TAURI_INTERNALS__" in window)) return false;
  try {
    return localStorage.getItem(RENDERER_KEY) !== "dom";
  } catch {
    return true;
  }
}

let webglProbe: boolean | null = null;

/**
 * Whether WebGL 2 with real hardware behind it works here (asked once): a context can be made,
 * and something drawn with it can be read back. A software fallback doesn't count (it is
 * slower than the DOM renderer), and neither does a context that comes up but never draws,
 * as happens without a working GPU process.
 */
function hardwareWebgl(): boolean {
  if (webglProbe !== null) return webglProbe;
  webglProbe = false;
  try {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 4;
    const gl = canvas.getContext("webgl2", {
      failIfMajorPerformanceCaveat: true,
    });
    if (gl && !gl.isContextLost()) {
      gl.clearColor(1, 0, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      const px = new Uint8Array(4);
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      webglProbe =
        px[0] === 255 && px[3] === 255 && gl.getError() === gl.NO_ERROR;
    }
  } catch {
    // No WebGL: the DOM renderer.
  }
  return webglProbe;
}

const MAX_PENDING = 2 * 1024 * 1024;
/** After the last size change of a pane, how long until it is redrawn from tmux. */
const RESYNC_MS = 200;
const keyOf = (connId: string, paneId: string) => `${connId}\u0000${paneId}`;

interface Pending {
  chunks: (Uint8Array | string)[];
  size: number;
  /** A restore was seen, so the buffer holds a full redraw and no restore must be requested. */
  restored: boolean;
}

class TerminalRegistry {
  private entries = new Map<string, TermEntry>();
  private pending = new Map<string, Pending>();
  private closed = new Set<string>();
  /** Last known size of each pane (from layout snapshots), as "cols x rows". */
  private sizes = new Map<string, { cols: number; rows: number }>();
  /** Restores waiting for a pane's size to settle: key -> timer and what to run. */
  private resyncs = new Map<
    string,
    { timer: ReturnType<typeof setTimeout>; run: () => void }
  >();
  hooks: TerminalHooks | null = null;
  /** Colours for every terminal (see themes.ts); set by the store from the settings. */
  private theme: ITheme = presetById(null).theme;
  /** Font for every terminal (see fonts.ts); set by the store from the settings. */
  private fontFamily = fontById(null).css;
  private fontSize = fontSize(null);

  /** Switch all terminals, open or hidden, to `theme`; new ones are created with it. */
  setTheme(theme: ITheme): void {
    if (theme === this.theme) return;
    this.theme = theme;
    for (const entry of this.entries.values()) entry.term.options.theme = theme;
  }

  /** Switch all terminals to `family` / `size`; the view refits the visible one. */
  setFont(family: string, size: number): void {
    if (family === this.fontFamily && size === this.fontSize) return;
    this.fontFamily = family;
    this.fontSize = size;
    for (const entry of this.entries.values()) {
      entry.term.options.fontFamily = family;
      entry.term.options.fontSize = size;
    }
  }

  get(connId: string, paneId: string): TermEntry | undefined {
    return this.entries.get(keyOf(connId, paneId));
  }

  /**
   * A layout snapshot says pane `paneId` is `cols` x `rows`. If that is a change, what this
   * side holds for the pane (a terminal, or output buffered for one) was laid out for the old
   * size and is no longer a faithful copy.
   */
  noteSize(connId: string, paneId: string, cols: number, rows: number): void {
    if (cols <= 0 || rows <= 0) return;
    const key = keyOf(connId, paneId);
    const was = this.sizes.get(key);
    this.sizes.set(key, { cols, rows });
    if (!was || (was.cols === cols && was.rows === rows)) return;
    const entry = this.entries.get(key);
    if (entry) entry.stale = true;
    // Buffered output for a pane never shown: drop it, the pane is restored when first shown.
    else this.pending.delete(key);
  }

  /**
   * Size a pane's terminal to the pane. If that changes its size, `resync` (a restore request)
   * runs once the size has been stable for a moment: a window being dragged changes it many
   * times.
   */
  resize(
    entry: TermEntry,
    cols: number,
    rows: number,
    resync: () => void,
  ): void {
    if (entry.term.cols === cols && entry.term.rows === rows) return;
    entry.term.resize(cols, rows);
    entry.stale = true;
    const key = entry.key;
    clearTimeout(this.resyncs.get(key)?.timer);
    this.resyncs.set(key, {
      run: resync,
      timer: setTimeout(
        () => this.flushResync(entry.connId, entry.paneId),
        RESYNC_MS,
      ),
    });
  }

  /** The settle delay is over: run the pending resync. */
  private flushResync(connId: string, paneId: string): void {
    const key = keyOf(connId, paneId);
    const r = this.resyncs.get(key);
    if (!r) return;
    this.resyncs.delete(key);
    r.run();
  }

  /**
   * Drop a pending resync; true if there was one. For a caller that restores the pane right
   * away instead (a pane coming into view should not wait for the settle delay).
   */
  cancelResync(connId: string, paneId: string): boolean {
    const key = keyOf(connId, paneId);
    const r = this.resyncs.get(key);
    if (!r) return false;
    clearTimeout(r.timer);
    this.resyncs.delete(key);
    return true;
  }

  /** Get or create the terminal for a pane and open it inside `container` (visible). */
  attach(
    connId: string,
    paneId: string,
    container: HTMLElement,
  ): { entry: TermEntry; fresh: boolean; needsRestore: boolean } {
    const key = keyOf(connId, paneId);
    let entry = this.entries.get(key);
    let fresh = false;
    let needsRestore = false;
    if (!entry) {
      entry = this.create(connId, paneId);
      fresh = true;
    }
    for (const child of Array.from(container.children)) {
      if (child !== entry.el) child.remove();
    }
    if (entry.el.parentElement !== container) container.appendChild(entry.el);
    if (fresh) {
      entry.term.open(entry.el);
      this.useWebgl(entry);
      const p = this.pending.get(key);
      this.pending.delete(key);
      const e = entry;
      if (p?.restored) {
        // The buffered chunks begin with a restore: where it ends up is the pane's state.
        e.restoring = true;
        p.chunks.forEach((c, i) =>
          e.term.write(
            c,
            i === p.chunks.length - 1 ? () => this.endRestore(e) : undefined,
          ),
        );
      } else {
        if (p) for (const c of p.chunks) e.term.write(c);
        this.syncAlt(e);
      }
      needsRestore = !p?.restored;
    } else {
      entry.term.refresh(0, entry.term.rows - 1);
      // Resized while it was out of view: what it shows was laid out for another size.
      needsRestore = entry.stale;
    }
    return { entry, fresh, needsRestore };
  }

  output(connId: string, paneId: string, dataB64: string): void {
    if (this.closed.has(connId)) return;
    const key = keyOf(connId, paneId);
    const bytes = b64ToBytes(dataB64);
    this.hooks?.onOutput(connId, paneId, bytes);
    const entry = this.entries.get(key);
    if (entry) {
      entry.term.write(bytes);
      return;
    }
    const p = this.pending.get(key) ?? { chunks: [], size: 0, restored: false };
    p.chunks.push(bytes);
    p.size += bytes.length;
    // Bounded: drop the oldest chunks; the pane will be restored on creation instead.
    while (p.size > MAX_PENDING && p.chunks.length > 1) {
      const c = p.chunks.shift()!;
      p.size -= typeof c === "string" ? c.length : c.length;
      p.restored = false;
    }
    this.pending.set(key, p);
  }

  restore(e: RestoreEvent): void {
    if (this.closed.has(e.connId)) return;
    const key = keyOf(e.connId, e.paneId);
    // The backend's restore data is self-contained: normal screen, then (if active) the
    // switch to the alternate screen and its contents, then the pane's terminal modes.
    // Writing it as-is reproduces the pane, so the UI must not switch buffers itself.
    const pre = "";
    const post = `\x1b[${e.cursorY + 1};${e.cursorX + 1}H`;
    const data = b64ToBytes(e.dataB64);
    const entry = this.entries.get(key);
    if (entry) {
      entry.stale = false;
      entry.restoring = true;
      entry.mouse = { tracking: null, sgr: false }; // the redraw says again what is on
      entry.term.reset();
      if (pre) entry.term.write(pre);
      entry.term.write(data);
      entry.term.write(post, () => this.endRestore(entry));
      return;
    }
    this.pending.set(key, {
      chunks: pre ? [pre, data, post] : [data, post],
      size: data.length,
      restored: true,
    });
  }

  /** Dispose terminals and buffers of panes that are no longer in the layout. */
  prune(connId: string, livePaneIds: Set<string>): void {
    for (const [key, entry] of this.entries) {
      if (entry.connId === connId && !livePaneIds.has(entry.paneId))
        this.disposeKey(key);
    }
    const prefix = connId + "\u0000";
    for (const key of this.pending.keys()) {
      if (key.startsWith(prefix) && !livePaneIds.has(key.slice(prefix.length)))
        this.pending.delete(key);
    }
    for (const key of this.sizes.keys()) {
      if (key.startsWith(prefix) && !livePaneIds.has(key.slice(prefix.length)))
        this.sizes.delete(key);
    }
  }

  /** Dispose everything belonging to a connection and ignore its later events. */
  disposeConn(connId: string): void {
    this.closed.add(connId);
    for (const [key, entry] of this.entries)
      if (entry.connId === connId) this.disposeKey(key);
    const prefix = connId + "\u0000";
    for (const key of this.pending.keys())
      if (key.startsWith(prefix)) this.pending.delete(key);
    for (const key of this.sizes.keys())
      if (key.startsWith(prefix)) this.sizes.delete(key);
  }

  private disposeKey(key: string) {
    const entry = this.entries.get(key);
    if (!entry) return;
    this.entries.delete(key);
    clearTimeout(this.resyncs.get(key)?.timer);
    this.resyncs.delete(key);
    entry.term.dispose();
    entry.el.remove();
  }

  /**
   * In the app, off the Mac, draw with WebGL. The DOM renderer lays every row out as text; on Windows
   * (fractional display scaling, CJK glyphs from a fallback font) rows shift by a pixel as
   * they are reused, which shows as jitter while scrolling. WebGL draws each cell on the pixel
   * grid. Where hardware WebGL is not available, or its context is lost, the DOM renderer
   * carries on.
   */
  private useWebgl(entry: TermEntry): void {
    if (!wantsWebgl() || !hardwareWebgl()) return;
    try {
      const gl = new WebglAddon();
      gl.onContextLoss(() => gl.dispose());
      entry.term.loadAddon(gl);
    } catch {
      // The DOM renderer stays.
    }
  }

  private syncAlt(entry: TermEntry, restored = false) {
    if (entry.restoring) return;
    const alt = entry.term.buffer.active.type === "alternate";
    if (alt === entry.alternate) return;
    entry.alternate = alt;
    this.hooks?.onAltChange(entry.connId, entry.paneId, alt, restored);
  }

  /** The last chunk of a restore has been parsed: report the screen the pane is on, once. */
  private endRestore(entry: TermEntry) {
    entry.restoring = false;
    this.syncAlt(entry, true);
    this.syncMouse(entry.connId, entry.paneId);
  }

  /**
   * Make xterm's mouse reporting match the mode: on, as the program asked, in raw mode; off in
   * input-box mode. Call when raw mode changes for the pane.
   */
  syncMouse(connId: string, paneId: string): void {
    const entry = this.entries.get(keyOf(connId, paneId));
    if (!entry || !this.hooks) return;
    const want = this.hooks.isRaw(connId, paneId) ? entry.mouse.tracking : null;
    // Resetting any tracking mode turns reporting off; the mark tells our parser hook that
    // this is not the program speaking.
    entry.term.write(
      want === null ? `\x1b[?1000;${OWN_MARK}l` : `\x1b[?${want};${OWN_MARK}h`,
    );
  }

  private create(connId: string, paneId: string): TermEntry {
    // Start at the pane's size when it is known, so buffered output is laid out as tmux has it.
    const size = this.sizes.get(keyOf(connId, paneId));
    const term = new Terminal({
      ...(size ? { cols: size.cols, rows: size.rows } : {}),
      fontFamily: this.fontFamily,
      fontSize: this.fontSize,
      lineHeight: 1.15,
      theme: this.theme,
      scrollback: 5000,
      smoothScrollDuration: 0,
      cursorBlink: false,
      cursorStyle: "block",
      cursorInactiveStyle: "outline",
      allowProposedApi: false,
      macOptionClickForcesSelection: true,
      minimumContrastRatio: 3,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    const el = document.createElement("div");
    el.className = "term-host";
    const entry: TermEntry = {
      key: keyOf(connId, paneId),
      connId,
      paneId,
      term,
      fit,
      el,
      alternate: false,
      stale: false,
      restoring: false,
      mouse: { tracking: null, sgr: false },
      wheel: 0,
    };

    // xterm draws no cursor until the terminal has been focused or switched screens once. In
    // composer mode it is rarely focused, so mark the cursor initialised with a no-op "use the
    // normal screen" on the still-empty terminal; the inactive (outlined) cursor then shows where
    // the remote cursor is. It is queued before any restore / output, so it never alters them.
    term.write("\x1b[?47l");

    // tmux is the terminal the remote program talks to and already answers its queries.
    // Swallow the queries in the forwarded output so xterm doesn't answer a second time
    // (its replies would otherwise be injected into the pane as keystrokes in raw mode).
    const swallow = () => true;
    term.parser.registerCsiHandler({ final: "c" }, swallow); // DA1
    term.parser.registerCsiHandler({ prefix: ">", final: "c" }, swallow); // DA2
    term.parser.registerCsiHandler({ prefix: "=", final: "c" }, swallow); // DA3
    term.parser.registerCsiHandler(
      { final: "n" },
      (p) => p[0] === 5 || p[0] === 6,
    ); // DSR / CPR
    term.parser.registerCsiHandler({ prefix: "?", final: "n" }, swallow);
    term.parser.registerCsiHandler({ intermediates: "$", final: "p" }, swallow); // DECRQM
    term.parser.registerCsiHandler(
      { prefix: "?", intermediates: "$", final: "p" },
      swallow,
    );
    term.parser.registerCsiHandler({ prefix: ">", final: "q" }, swallow); // XTVERSION
    term.parser.registerDcsHandler({ intermediates: "$", final: "q" }, swallow); // DECRQSS
    for (const osc of [4, 10, 11, 12])
      term.parser.registerOscHandler(osc, (data) => data.includes("?"));

    term.buffer.onBufferChange(() => this.syncAlt(entry));
    term.onWriteParsed(() => this.syncAlt(entry));

    // The mouse. A program such as Codex asks the terminal to report the mouse to it; xterm
    // then stops selecting text and scrolling. That is right in raw mode. In input-box mode
    // the user is reading: the request is noted but kept from xterm, so dragging selects (and
    // the selection can be copied or forwarded), and the wheel is passed on by hand below.
    const privateMode = (set: boolean) => (params: (number | number[])[]) => {
      const ps = params.map((x) => (Array.isArray(x) ? x[0] : x));
      if (ps.includes(OWN_MARK)) return false; // written by syncMouse: let xterm act on it
      const tracking = ps.filter((x) => MOUSE_TRACKING.includes(x));
      if (tracking.length > 0)
        entry.mouse.tracking = set ? tracking[tracking.length - 1] : null;
      if (ps.includes(1006)) entry.mouse.sgr = set;
      if (!set || tracking.length === 0) return false;
      if (this.hooks?.isRaw(connId, paneId)) return false;
      if (tracking.length === ps.length) return true; // only mouse modes: xterm never hears
      // Mixed with other modes: xterm must see those, so it turns reporting on; undo that.
      queueMicrotask(() => this.syncMouse(connId, paneId));
      return false;
    };
    term.parser.registerCsiHandler(
      { prefix: "?", final: "h" },
      privateMode(true),
    );
    term.parser.registerCsiHandler(
      { prefix: "?", final: "l" },
      privateMode(false),
    );
    el.addEventListener(
      "wheel",
      (ev) => {
        if (!this.hooks || this.hooks.isRaw(connId, paneId)) return; // xterm reports it
        const mode = entry.mouse.tracking;
        if (mode === null || mode === 9) return; // the program doesn't take the wheel
        ev.preventDefault();
        ev.stopPropagation();
        entry.wheel +=
          ev.deltaMode === 1
            ? ev.deltaY * WHEEL_STEP
            : ev.deltaMode === 2
              ? ev.deltaY * WHEEL_STEP * term.rows
              : ev.deltaY;
        const steps = Math.trunc(entry.wheel / WHEEL_STEP);
        if (steps === 0) return;
        entry.wheel -= steps * WHEEL_STEP;
        // The cell under the pointer, 1-based.
        const r = (
          el.querySelector(".xterm-screen") ?? el
        ).getBoundingClientRect();
        const cell = (pos: number, size: number, n: number) =>
          Math.min(n, Math.max(1, Math.floor((pos / (size || 1)) * n) + 1));
        const col = cell(ev.clientX - r.left, r.width, term.cols);
        const row = cell(ev.clientY - r.top, r.height, term.rows);
        const button = steps < 0 ? 64 : 65; // wheel up / down
        const one = entry.mouse.sgr
          ? `\x1b[<${button};${col};${row}M`
          : `\x1b[M${String.fromCharCode(32 + button, 32 + Math.min(col, 223), 32 + Math.min(row, 223))}`;
        this.hooks.onWheel(
          connId,
          paneId,
          one.repeat(Math.min(Math.abs(steps), 5)),
        );
      },
      { capture: true, passive: false },
    );

    term.onData((data) => {
      if (this.hooks?.isRaw(connId, paneId))
        this.hooks.onData(connId, paneId, data);
    });
    term.attachCustomKeyEventHandler((ev) => {
      if (ev.type !== "keydown" || !this.hooks) return true;
      // Off the Mac, Ctrl+C belongs to the remote program in raw mode: Ctrl+Shift+C copies.
      if (!isMac && ev.ctrlKey && ev.shiftKey && ev.code === "KeyC") {
        const text = term.getSelection();
        if (text) void navigator.clipboard?.writeText(text).catch(() => {});
        return false;
      }
      if (this.hooks.isRaw(connId, paneId)) return true;
      // Composer mode: keep copy / select-all on the terminal, send everything else to the
      // composer. Focus moves during keydown, so the character (or a paste) lands there.
      if (["Meta", "Shift", "Control", "Alt", "CapsLock"].includes(ev.key))
        return false;
      // (⌘C / ⌘A on a Mac; Ctrl+C / Ctrl+A elsewhere, where nothing is sent in this mode.)
      const mod = isMac ? ev.metaKey : ev.ctrlKey && !ev.shiftKey;
      if (mod && (ev.key === "c" || ev.key === "a")) return true;
      this.hooks.redirectToComposer();
      return false;
    });

    this.entries.set(entry.key, entry);
    return entry;
  }
}

export const terminals = new TerminalRegistry();
