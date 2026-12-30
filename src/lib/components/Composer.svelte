<script lang="ts">
  import { tick, untrack } from "svelte";
  import { activePane, app, type Conn } from "$lib/stores/app.svelte";
  import { outbox } from "$lib/stores/outbox.svelte";
  import { terminals } from "$lib/terminals";
  import { t } from "$lib/i18n.svelte";

  let { conn }: { conn: Conn } = $props();

  let root = $state<HTMLDivElement | null>(null);
  let ta = $state<HTMLTextAreaElement | null>(null);
  /** Text taller than the chosen height still grows the input, up to this many lines. */
  const MAX_LINES = 8;
  /** Height of terminal that must stay visible above the input (about five rows). */
  const MIN_TERMINAL_PX = 110;
  /** The input may take at most this share of the main area. */
  const MAX_SHARE = 0.6;
  const DEFAULT_LINES = 3;
  const HEIGHT_KEY = "paneline.composerHeight";

  const connected = $derived(conn.status === "connected");
  const raw = $derived(app.raw);

  /** Height the user chose by dragging the top edge (px); null = the default. */
  let chosen = $state<number | null>(readChosen());
  let dragging = $state(false);

  function readChosen(): number | null {
    try {
      const v = Number(localStorage.getItem(HEIGHT_KEY));
      return Number.isFinite(v) && v > 0 ? v : null;
    } catch {
      return null;
    }
  }
  function saveChosen() {
    try {
      if (chosen === null) localStorage.removeItem(HEIGHT_KEY);
      else localStorage.setItem(HEIGHT_KEY, String(Math.round(chosen)));
    } catch {
      // Kept for this run only.
    }
  }

  /** One line of text, and what padding and border add to the box. */
  function metrics(el: HTMLTextAreaElement) {
    const cs = getComputedStyle(el);
    const line = parseFloat(cs.lineHeight) || 20;
    const pad = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom);
    const border =
      parseFloat(cs.borderTopWidth) + parseFloat(cs.borderBottomWidth);
    return { line, pad, border, min: line + pad + border };
  }

  /** Tallest the input may be now: a share of the main area, and the terminal keeps its rows. */
  function maxHeight(min: number): number {
    const main = root?.parentElement;
    if (!root || !ta || !main) return 9999;
    // Everything in the main area that is neither the terminal nor the input box itself.
    let fixed = root.offsetHeight - ta.offsetHeight;
    for (const el of Array.from(main.children) as HTMLElement[])
      if (el !== root && !el.classList.contains("wrap"))
        fixed += el.offsetHeight;
    const room = main.clientHeight - fixed - MIN_TERMINAL_PX;
    return Math.max(min, Math.min(main.clientHeight * MAX_SHARE, room));
  }

  /** Size the input: the chosen height, or its text if that is taller, within the limits. */
  function layout() {
    if (!ta) return;
    const { line, pad, border, min } = metrics(ta);
    const max = maxHeight(min);
    const want = chosen ?? line * DEFAULT_LINES + pad + border;
    ta.style.height = "auto";
    const text =
      ta.value === ""
        ? min // one line, even when the placeholder wraps in a narrow window
        : Math.min(ta.scrollHeight, line * MAX_LINES + pad) + border;
    const h = Math.round(Math.max(min, Math.min(max, Math.max(want, text))));
    ta.style.height = `${h}px`;
    ta.style.overflowY =
      ta.scrollHeight > ta.clientHeight + 1 ? "auto" : "hidden";
  }

  $effect(() => {
    void conn.draft;
    void chosen;
    void ta;
    void tick().then(layout);
  });

  // The window (or something else in the main area) changed size: the limits moved.
  $effect(() => {
    const main = root?.parentElement;
    if (!main) return;
    const ro = new ResizeObserver(() => layout());
    ro.observe(main);
    return () => ro.disconnect();
  });

  // ---- dragging the top edge ----
  let dragFrom = { y: 0, h: 0 };

  function onGripDown(e: PointerEvent) {
    if (e.button !== 0 || !ta) return;
    e.preventDefault();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    dragFrom = { y: e.clientY, h: ta.offsetHeight };
    dragging = true;
  }
  function onGripMove(e: PointerEvent) {
    if (!dragging || !ta) return;
    const { min } = metrics(ta);
    chosen = Math.max(
      min,
      Math.min(maxHeight(min), dragFrom.h + (dragFrom.y - e.clientY)),
    );
    layout();
  }
  function onGripUp(e: PointerEvent) {
    if (!dragging) return;
    dragging = false;
    const el = e.currentTarget as HTMLElement;
    if (el.hasPointerCapture(e.pointerId))
      el.releasePointerCapture(e.pointerId);
    saveChosen();
  }
  function resetHeight() {
    chosen = null;
    saveChosen();
  }
  /** The handle is focusable: ↑ / ↓ move it by a line. */
  function onGripKey(e: KeyboardEvent) {
    if (!ta || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
    e.preventDefault();
    const { line, min } = metrics(ta);
    const step = e.key === "ArrowUp" ? line : -line;
    chosen = Math.max(min, Math.min(maxHeight(min), ta.offsetHeight + step));
    saveChosen();
  }

  // Focus the composer when it appears (also when raw mode ends and the input line comes back)
  // or another connection is shown. The terminal takes focus instead while its pane is in raw
  // mode; TerminalView handles that on attach.
  $effect(() => {
    void conn.uid;
    const el = ta;
    untrack(() => {
      if (el && !app.raw) el.focus();
    });
  });

  $effect(() => {
    app.focusComposer = () => ta?.focus();
    return () => {
      app.focusComposer = () => {};
    };
  });

  // `conn` is a prop: its draft and history state change through the store, never directly.

  /** After a history step: caret at the end of the (new) text. */
  async function caretToEnd() {
    await tick();
    if (!ta) return;
    const pos = ta.value.length;
    ta.setSelectionRange(pos, pos);
  }

  async function submit() {
    const text = conn.draft;
    app.setDraft(conn, "");
    const ok = await app.send(text);
    if (!ok && conn.draft === "") app.setDraft(conn, text);
  }

  /** Forward what is selected in the terminal (or nothing yet) to other friends. */
  function forward() {
    const p = activePane(conn);
    const sel =
      conn.id && p
        ? (terminals.get(conn.id, p.id)?.term.getSelection() ?? "")
        : "";
    outbox.openForward(conn.friendId, sel);
  }

  function onkeydown(e: KeyboardEvent) {
    if (!ta || e.isComposing) return;
    if (
      e.key === "Enter" &&
      !e.shiftKey &&
      !e.altKey &&
      !e.metaKey &&
      !e.ctrlKey
    ) {
      e.preventDefault();
      void submit();
      return;
    }
    if (e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return;
    const { selectionStart: s, selectionEnd: end, value } = ta;
    if (s !== end) return;
    const step =
      e.key === "ArrowUp" && !value.slice(0, s).includes("\n")
        ? app.historyBack(conn, value)
        : e.key === "ArrowDown" &&
          !value.slice(s).includes("\n") &&
          app.historyForward(conn);
    if (step) {
      e.preventDefault();
      void caretToEnd();
    }
  }
</script>

{#snippet forwardButton()}
  <button
    type="button"
    class="mode fwd"
    title={t(
      "转发：把终端里选中的文字或一份文稿交给其他好友（先进入待发送，确认后才发出）",
      "Forward: hand the text selected in the terminal, or a draft file, to other friends. It goes to To send first; nothing is sent until you confirm.",
    )}
    aria-label={t("转发", "Forward")}
    onmousedown={(e) => e.preventDefault()}
    onclick={forward}
  >
    <svg width="12" height="12" viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M9.5 3.5L14 8l-4.5 4.5M14 8H6.5A4.5 4.5 0 0 0 2 12.5"
        fill="none"
        stroke="currentColor"
        stroke-width="1.5"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
    </svg>
    <span class="fwd-label">{t("转发", "Forward")}</span>
  </button>
{/snippet}

<div class="composer" class:dragging bind:this={root}>
  {#if raw}
    <!-- The input is hidden in raw mode (keys go to the terminal); its draft is kept. -->
    <div class="raw-bar" role="status">
      <span class="led" aria-hidden="true"></span>
      <span class="raw-text">
        {t(
          "直通模式 — 按键直接发给终端",
          "Raw mode: keys go straight to the terminal",
        )}
      </span>
      <span class="raw-hint">
        <kbd>⌃`</kbd>
        {t("切回输入框", "back to the input")}
      </span>
      <div class="spacer"></div>
      {@render forwardButton()}
      <button
        type="button"
        class="btn back"
        disabled={!connected}
        onmousedown={(e) => e.preventDefault()}
        onclick={() => app.toggleRaw()}
      >
        {t("用输入框", "Use the input")}
      </button>
    </div>
  {:else}
    <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
    <div
      class="grip"
      role="separator"
      aria-orientation="horizontal"
      aria-label={t("调整输入框高度", "Resize the input")}
      title={t(
        "拖动调整输入框高度，双击恢复默认",
        "Drag to resize the input; double-click for the default height",
      )}
      tabindex="0"
      onpointerdown={onGripDown}
      onpointermove={onGripMove}
      onpointerup={onGripUp}
      onpointercancel={onGripUp}
      ondblclick={resetHeight}
      onkeydown={onGripKey}
    ></div>
    <div class="input-row">
      <textarea
        bind:this={ta}
        bind:value={() => conn.draft, (v) => app.editDraft(conn, v)}
        rows="1"
        class="mono"
        placeholder={t(
          "输入消息 — Enter 发送，⇧Enter 换行，↑ 历史",
          "Message: Enter sends, ⇧Enter starts a new line, ↑ recalls history",
        )}
        spellcheck="false"
        autocomplete="off"
        autocapitalize="off"
        {onkeydown}></textarea>
      <div class="actions">
        {@render forwardButton()}
        <button
          type="button"
          class="mode"
          aria-pressed={false}
          title={t(
            "直通模式：按键直接发给终端（Ctrl+`）",
            "Raw mode: keys go straight to the terminal (Ctrl+`)",
          )}
          disabled={!connected}
          onmousedown={(e) => e.preventDefault()}
          onclick={() => app.toggleRaw()}
        >
          <span class="led" aria-hidden="true"></span>{t("直通", "Raw")}
          <kbd>⌃`</kbd>
        </button>
        <button
          type="button"
          class="btn primary send"
          title={t("发送（Enter）", "Send (Enter)")}
          disabled={!connected}
          onmousedown={(e) => e.preventDefault()}
          onclick={submit}
        >
          {t("发送", "Send")}
        </button>
      </div>
    </div>
  {/if}
</div>

<style>
  .composer {
    position: relative;
    flex: none;
    display: flex;
    flex-direction: column;
    padding: 10px 12px 12px;
    border-top: 1px solid var(--border);
    background: var(--surface-2);
  }
  /* The top edge is the handle: a wide, invisible strip over the border. */
  .grip {
    position: absolute;
    left: 0;
    right: 0;
    top: -4px;
    height: 9px;
    cursor: row-resize;
    touch-action: none;
    outline: none;
  }
  .grip::after {
    content: "";
    position: absolute;
    left: 50%;
    top: 3px;
    width: 36px;
    height: 3px;
    margin-left: -18px;
    border-radius: 2px;
    background: var(--border-strong);
    opacity: 0;
    transition: opacity 120ms ease;
  }
  .grip:hover::after,
  .grip:focus-visible::after,
  .composer.dragging .grip::after {
    opacity: 1;
  }
  .composer.dragging .grip::after {
    background: var(--accent);
  }
  .spacer {
    flex: 1;
  }
  .mode {
    flex: none;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 28px;
    padding: 0 8px;
    border: 1px solid var(--border);
    border-radius: 6px;
    background: var(--surface);
    color: var(--text-2);
    font: inherit;
    font-size: 12px;
    cursor: default;
  }
  .mode:hover:not(:disabled) {
    border-color: var(--border-strong);
    color: var(--text-1);
  }
  .mode:disabled {
    opacity: 0.45;
  }
  .led {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--grey-400);
  }
  kbd {
    font-family: var(--term-mono, var(--mono));
    font-size: 10px;
    color: var(--text-3);
  }
  .input-row {
    display: flex;
    align-items: flex-end;
    gap: 8px;
  }
  .actions {
    flex: none;
    display: flex;
    align-items: center;
    gap: 6px;
    height: 38px;
  }
  textarea::placeholder {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  textarea {
    flex: 1;
    resize: none;
    min-height: 38px;
    padding: 8px 10px;
    border: 1px solid var(--border-strong);
    border-radius: var(--radius);
    background: var(--surface);
    color: var(--text-1);
    font-size: 13px;
    line-height: 20px;
    outline: none;
    overflow-y: hidden;
    min-width: 0;
  }
  textarea:focus {
    border-color: var(--accent);
    box-shadow: 0 0 0 3px var(--accent-soft);
  }
  .raw-bar {
    display: flex;
    align-items: center;
    gap: 8px;
    height: 30px;
    padding: 0 4px 0 10px;
    border: 1px solid color-mix(in srgb, var(--accent) 30%, var(--border));
    border-radius: var(--radius);
    background: var(--accent-soft);
    color: var(--accent-strong);
    font-size: 12px;
    white-space: nowrap;
    overflow: hidden;
  }
  .raw-bar .led {
    flex: none;
    background: var(--accent);
  }
  .raw-text {
    font-weight: 500;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .raw-hint {
    color: color-mix(in srgb, var(--accent-strong) 60%, var(--text-3));
  }
  .raw-hint kbd {
    color: inherit;
    font-size: 11px;
  }
  @media (max-width: 820px) {
    .raw-hint {
      display: none;
    }
  }
  .back {
    flex: none;
    height: 22px;
    padding: 0 9px;
    font-size: 12px;
  }
  .send {
    height: 28px;
  }
  .raw-bar .mode {
    height: 22px;
    background: transparent;
  }
  /* A narrow window leaves the input little width: the buttons shrink before it does. */
  @media (max-width: 900px) {
    .mode kbd {
      display: none;
    }
    .actions {
      gap: 4px;
    }
  }
  @media (max-width: 820px) {
    .actions .fwd .fwd-label {
      display: none;
    }
    .actions .mode {
      padding: 0 7px;
    }
  }
</style>
