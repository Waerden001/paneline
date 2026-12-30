<script lang="ts">
  import { tick, untrack } from "svelte";
  import { activePane, app, type Conn } from "$lib/stores/app.svelte";
  import { outbox } from "$lib/stores/outbox.svelte";
  import { voice } from "$lib/stores/voice.svelte";
  import { shortcut } from "$lib/platform";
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

  // ---- voice input ----
  const recording = $derived(voice.phase === "recording");
  const transcribing = $derived(voice.phase === "transcribing");
  /** Elapsed recording time as m:ss. */
  const clock = $derived(
    `${Math.floor(voice.elapsed / 60)}:${String(Math.floor(voice.elapsed % 60)).padStart(2, "0")}`,
  );

  /**
   * Put recognised text at the caret (replacing a selection). A space separates it from a
   * Latin letter or digit next to it; Chinese text is joined as it is.
   */
  async function insertText(text: string) {
    const value = conn.draft;
    const from = ta ? ta.selectionStart : value.length;
    const to = ta ? ta.selectionEnd : value.length;
    const before = value.slice(0, from);
    const after = value.slice(to);
    const word = (c: string) => /[A-Za-z0-9]/.test(c);
    const lead = before && word(before.slice(-1)) ? " " : "";
    const trail = after && word(after[0]) && word(text.slice(-1)) ? " " : "";
    app.editDraft(conn, before + lead + text + trail + after);
    await tick();
    if (!ta) return;
    const caret = before.length + lead.length + text.length + trail.length;
    ta.focus();
    ta.setSelectionRange(caret, caret);
  }

  // The input box on screen is where recognised text goes. Another friend's chat, or this
  // box going away, ends a recording: its words would land in the wrong place.
  $effect(() => {
    void conn.uid;
    voice.target = insertText;
    return () => {
      voice.cancel();
      voice.target = null;
    };
  });
  $effect(() => {
    if (raw) untrack(() => voice.cancel());
  });
  // Esc gives a recording up, wherever the focus is.
  $effect(() => {
    if (!recording) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      voice.cancel();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  });

  /** A press on the box outside its controls (the padding, the gaps of the button row). */
  function boxMouseDown(e: MouseEvent) {
    const el = e.target as HTMLElement;
    if (el === ta || el.closest("button")) return;
    e.preventDefault();
    ta?.focus();
  }

  function onkeydown(e: KeyboardEvent) {
    if (!ta || e.isComposing) return;
    // Shift+Enter sends; plain Enter is a new line, so a message can be written and
    // rearranged over several lines without sending it by accident.
    if (
      e.key === "Enter" &&
      e.shiftKey &&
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
    {#if voice.error}
      <div class="voice-err" role="alert">
        <span class="voice-err-text">{t(voice.error.zh, voice.error.en)}</span>
        <button
          type="button"
          class="voice-err-x"
          aria-label={t("关闭", "Dismiss")}
          onmousedown={(e) => e.preventDefault()}
          onclick={() => voice.dismissError()}
        >
          ×
        </button>
      </div>
    {/if}
    <!-- One box: the text on top, the buttons inside it at the bottom right. A click on the
         empty part of the button row goes to the text. -->
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div class="box" onmousedown={boxMouseDown}>
      <textarea
        bind:this={ta}
        bind:value={() => conn.draft, (v) => app.editDraft(conn, v)}
        rows="1"
        class="mono"
        placeholder={recording
          ? t(
              "正在听… 再点一次麦克风结束，Esc 取消",
              "Listening… click the microphone again to finish, Esc cancels",
            )
          : transcribing
            ? t("正在识别…", "Transcribing…")
            : t(
                "输入消息 — Enter 换行，⇧Enter 发送，↑ 历史",
                "Message: Enter starts a new line, ⇧Enter sends, ↑ recalls history",
              )}
        spellcheck="false"
        autocomplete="off"
        autocapitalize="off"
        {onkeydown}></textarea>
      <div class="bar">
        <div class="actions">
          <div class="voice" class:rec={recording}>
            <button
              type="button"
              class="mode mic"
              class:rec={recording}
              aria-pressed={recording}
              aria-label={recording
                ? t("结束录音并识别", "Finish and transcribe")
                : t("语音输入", "Voice input")}
              title={recording
                ? t(
                    `再点一次结束并识别（${shortcut("D")}），Esc 取消`,
                    `Click again to finish and transcribe (${shortcut("D")}); Esc cancels`,
                  )
                : t(
                    `语音输入：点一下开始说，再点一下结束，文字进入输入框（${shortcut("D")}）`,
                    `Voice input: click, speak, click again; the words go into the input (${shortcut("D")})`,
                  )}
              disabled={transcribing}
              onmousedown={(e) => e.preventDefault()}
              onclick={() => void voice.toggle()}
            >
              {#if transcribing}
                <span class="spin" aria-hidden="true"></span>
                <span class="mic-text">{t("识别中", "Transcribing")}</span>
              {:else if recording}
                <span
                  class="meter"
                  style:--level={voice.level.toFixed(2)}
                  aria-hidden="true"
                ></span>
                <span class="mic-text time">{clock}</span>
              {:else}
                <svg
                  width="13"
                  height="13"
                  viewBox="0 0 16 16"
                  aria-hidden="true"
                >
                  <rect
                    x="5.75"
                    y="1.5"
                    width="4.5"
                    height="8"
                    rx="2.25"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="1.4"
                  />
                  <path
                    d="M3.5 7.5a4.5 4.5 0 0 0 9 0M8 12v2.5M5.5 14.5h5"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="1.4"
                    stroke-linecap="round"
                  />
                </svg>
              {/if}
            </button>
            {#if voice.phase === "idle"}
              <button
                type="button"
                class="mode gear"
                aria-label={t("语音设置", "Voice settings")}
                title={t("语音设置", "Voice settings")}
                onmousedown={(e) => e.preventDefault()}
                onclick={() => voice.openSettings()}
              >
                <svg
                  width="11"
                  height="11"
                  viewBox="0 0 16 16"
                  aria-hidden="true"
                >
                  <path
                    d="M2 4.5h7M12 4.5h2M2 11.5h2M7 11.5h7"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="1.5"
                    stroke-linecap="round"
                  />
                  <circle
                    cx="10.5"
                    cy="4.5"
                    r="1.6"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="1.4"
                  />
                  <circle
                    cx="5.5"
                    cy="11.5"
                    r="1.6"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="1.4"
                  />
                </svg>
              </button>
            {/if}
          </div>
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
            title={t("发送（⇧Enter）", "Send (⇧Enter)")}
            disabled={!connected}
            onmousedown={(e) => e.preventDefault()}
            onclick={submit}
          >
            {t("发送", "Send")}
          </button>
        </div>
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
  .box {
    display: flex;
    flex-direction: column;
    border: 1px solid var(--border-strong);
    border-radius: var(--radius);
    background: var(--surface);
    cursor: text;
  }
  .box:focus-within {
    border-color: var(--accent);
    box-shadow: 0 0 0 3px var(--accent-soft);
  }
  /* The button row, inside the box under the text. */
  .bar {
    flex: none;
    display: flex;
    justify-content: flex-end;
    padding: 0 6px 6px;
  }
  /* In the box the buttons are quiet until pointed at; Send keeps its colour. */
  .bar .mode {
    border-color: transparent;
    background: transparent;
  }
  .bar .mode:hover:not(:disabled) {
    border-color: transparent;
    background: var(--hover-veil);
  }
  /* The microphone and its settings: one control in two parts. */
  .voice {
    display: inline-flex;
    align-items: center;
  }
  .voice .mic {
    min-width: 30px;
    justify-content: center;
    padding: 0 7px;
  }
  .voice .gear {
    width: 20px;
    padding: 0;
    justify-content: center;
    margin-left: -1px;
    border-top-left-radius: 0;
    border-bottom-left-radius: 0;
    color: var(--text-3);
  }
  .voice:not(.rec) .mic:not(:only-child) {
    border-top-right-radius: 0;
    border-bottom-right-radius: 0;
  }
  .mic.rec,
  .mic.rec:hover:not(:disabled) {
    border-color: var(--red);
    background: var(--red);
    color: var(--on-red);
  }
  .mic-text {
    font-variant-numeric: tabular-nums;
  }
  /* A dot that swells with what the microphone hears. */
  .meter {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: currentColor;
    transform: scale(calc(0.7 + var(--level, 0) * 1.1));
    transition: transform 80ms linear;
  }
  .spin {
    width: 10px;
    height: 10px;
    border: 1.5px solid currentColor;
    border-top-color: transparent;
    border-radius: 50%;
    animation: voice-spin 0.9s linear infinite;
  }
  @keyframes voice-spin {
    to {
      transform: rotate(360deg);
    }
  }
  .voice-err {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    margin-bottom: 8px;
    padding: 6px 6px 6px 10px;
    border: 1px solid var(--err-border);
    border-radius: 6px;
    background: var(--err-bg);
    color: var(--err-text);
    font-size: 12px;
    line-height: 18px;
  }
  .voice-err-text {
    flex: 1;
    min-width: 0;
    overflow-wrap: anywhere;
    user-select: text;
    -webkit-user-select: text;
  }
  .voice-err-x {
    flex: none;
    width: 18px;
    height: 18px;
    padding: 0;
    border: none;
    border-radius: 4px;
    background: transparent;
    color: inherit;
    font: inherit;
    font-size: 14px;
    line-height: 16px;
    cursor: default;
  }
  .voice-err-x:hover {
    background: var(--hover-veil);
  }
  .actions {
    flex: none;
    display: flex;
    align-items: center;
    gap: 4px;
    height: 28px;
    cursor: default;
  }
  textarea::placeholder {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  textarea {
    flex: none;
    width: 100%;
    resize: none;
    min-height: 32px;
    padding: 8px 10px 4px;
    border: none;
    border-radius: var(--radius) var(--radius) 0 0;
    background: transparent;
    color: var(--text-1);
    font-size: 13px;
    line-height: 20px;
    outline: none;
    overflow-y: hidden;
    min-width: 0;
  }
  /* The focus ring is the box's (`.box:focus-within`). */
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
    .actions .fwd .fwd-label,
    .voice .gear,
    .mic-text:not(.time) {
      display: none;
    }
    .voice:not(.rec) .mic:not(:only-child) {
      border-radius: 6px;
    }
    .actions .mode {
      padding: 0 7px;
    }
  }
</style>
