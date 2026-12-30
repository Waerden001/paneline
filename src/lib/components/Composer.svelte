<script lang="ts">
  import { primaryKey, windows } from "$lib/platform";
  import { tick, untrack, onDestroy } from "svelte";
  import { app, activePane, type Conn } from "$lib/stores/app.svelte";
  import { api, mockMode } from "$lib/backend";
  import QuickKeys from "./QuickKeys.svelte";

  let { conn }: { conn: Conn } = $props();

  let ta = $state<HTMLTextAreaElement | null>(null);
  const MAX_LINES = 12;
  let keys = $state(false);
  let listening = $state(false);
  let finishing = $state(false);
  let english = $state(false);
  let cancelled = false;
  function cancelVoice() {
    if (!listening) return;
    cancelled = true;
    void api.stopDictation(true).catch(() => {});
  }
  onDestroy(cancelVoice);
  async function dictate() {
    if (listening) {
      finishing = true;
      try {
        await api.stopDictation(false);
      } catch {
        cancelVoice();
      }
      return;
    }
    const owner = conn,
      initial = owner.draft;
    const position = ta?.selectionStart ?? initial.length;
    listening = true;
    cancelled = false;
    try {
      const text = await api.dictate(english);
      if (!text || cancelled || !app.conns.includes(owner)) return;
      const where = owner.draft === initial ? position : owner.draft.length;
      app.editDraft(
        owner,
        owner.draft.slice(0, where) + text + owner.draft.slice(where),
      );
      await tick();
      ta?.focus();
      ta?.setSelectionRange(where + text.length, where + text.length);
    } catch (e) {
      if (!cancelled) app.flash(String(e));
    } finally {
      listening = false;
      finishing = false;
    }
  }
  let sending = $state(false);

  const count = $derived(
    app.letters.filter((l) => l.from === conn.friend?.id && l.status !== "sent")
      .length,
  );

  const connected = $derived(conn.status === "connected" && !!activePane(conn));
  const raw = $derived(app.raw);

  function grow() {
    if (!ta) return;
    const cs = getComputedStyle(ta);
    const line = parseFloat(cs.lineHeight) || 20;
    const pad = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom);
    const border =
      parseFloat(cs.borderTopWidth) + parseFloat(cs.borderBottomWidth);
    if (ta.value === "") {
      // Empty: one line, even when the placeholder wraps in a narrow window.
      ta.style.height = `${line + pad + border}px`;
      ta.style.overflowY = "hidden";
      return;
    }
    ta.style.height = "auto";
    const max = line * MAX_LINES + pad;
    ta.style.height = `${Math.min(ta.scrollHeight, max) + border}px`;
    ta.style.overflowY = ta.scrollHeight > max ? "auto" : "hidden";
  }

  $effect(() => {
    void conn.draft;
    void tick().then(grow);
  });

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
    const origin = conn;
    const text = origin.draft;
    if (
      !connected ||
      sending ||
      listening ||
      app.shown !== origin ||
      !text.trim()
    )
      return;
    sending = true;
    try {
      const ok = await app.send(text);
      if (ok && origin.draft === text) app.setDraft(origin, "");
    } finally {
      sending = false;
    }
  }

  function onkeydown(e: KeyboardEvent) {
    if (!ta || e.isComposing || e.keyCode === 229) return;
    if (
      e.key === "Enter" &&
      !e.shiftKey &&
      !e.altKey &&
      !e.metaKey &&
      !e.ctrlKey
    ) {
      e.preventDefault();
      if (!e.repeat) void submit();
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

<div class="composer">
  <div class="strip">
    <button
      class="quiet"
      disabled={listening}
      title={"转发选中文字、输入框内容或文件 (" + primaryKey + "J)"}
      onmousedown={(e) => e.preventDefault()}
      onclick={() => app.startReview(conn)}
    >
      <svg
        width="17"
        height="17"
        viewBox="0 0 20 20"
        fill="none"
        stroke="currentColor"
        stroke-width="1.6"
        stroke-linejoin="round"
        aria-hidden="true"
      >
        <path d="M11 3l7 6-7 6v-4c-5 0-7 1-9 5 0-7 4-10 9-10Z" />
      </svg>
      转发文稿{count ? " · " + count : ""}
    </button>
    <button
      class="quiet"
      class:enabled={keys}
      aria-pressed={keys}
      onclick={() => (keys = !keys)}
    >
      快捷键
    </button>
    {#if !raw && windows}
      <button
        class="quiet"
        title="聚焦草稿，然后按 Win + H 启用 Windows 语音输入"
        onclick={() => {
          ta?.focus();
          app.flash("请按 Win + H 打开系统语音输入，核对草稿后再发送。");
        }}
      >
        听写 · Win+H
      </button>
    {:else if !raw}
      <button
        class="quiet"
        disabled={finishing}
        class:recording={listening}
        title="在 Mac 上离线听写，停止后写入草稿"
        onmousedown={(e) => e.preventDefault()}
        onclick={dictate}
      >
        <svg
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="1.7"
          stroke-linecap="round"
          aria-hidden="true"
        >
          <rect x="9" y="2" width="6" height="13" rx="3" /><path
            d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3m-3 0h6"
          />
        </svg>{finishing
          ? "正在转写…"
          : listening
            ? "停止听写"
            : mockMode
              ? "模拟听写"
              : "听写"}
      </button>
      {#if listening}
        <button class="quiet" onclick={cancelVoice}>取消</button>
      {:else}
        <button
          class="quiet language"
          title="切换听写语言"
          onclick={() => (english = !english)}
        >
          {english ? "EN" : "中"}
        </button>
      {/if}
    {/if}
    <div class="spacer"></div>
    <button
      type="button"
      class="mode"
      class:on={raw}
      aria-pressed={raw}
      title="Raw mode: keys go straight to the terminal (Ctrl+`)"
      disabled={!connected || listening}
      onmousedown={(e) => e.preventDefault()}
      onclick={() => app.toggleRaw()}
    >
      <span class="led" aria-hidden="true"></span>直通 <kbd>⌃`</kbd>
    </button>
  </div>
  {#if keys || raw}<QuickKeys disabled={!connected} />{/if}
  {#if raw}
    <!-- The input line is hidden in raw mode (keys go to the terminal); its draft is kept. -->
    <div class="raw-bar" role="status">
      <span class="led" aria-hidden="true"></span>
      <span class="raw-text">直通模式 · 按键直接发往终端</span>
      <span class="raw-hint"><kbd>⌃`</kbd> 返回</span>
      <div class="spacer"></div>
      <button
        type="button"
        class="btn back"
        disabled={!connected}
        onmousedown={(e) => e.preventDefault()}
        onclick={() => app.toggleRaw()}
      >
        返回编辑
      </button>
    </div>
  {:else}
    <div class="input-row">
      <textarea
        bind:this={ta}
        bind:value={() => conn.draft, (v) => app.editDraft(conn, v)}
        rows="1"
        aria-label="消息草稿"
        placeholder={"发消息给 " +
          (conn.friend?.name ?? conn.label) +
          "　·　⇧ Enter 换行"}
        spellcheck="false"
        autocomplete="off"
        autocapitalize="off"
        {onkeydown}></textarea>
      <button
        type="button"
        class="btn primary send"
        title="发送 (Enter)"
        disabled={!connected || sending || listening || !conn.draft.trim()}
        onmousedown={(e) => e.preventDefault()}
        onclick={submit}
      >
        {sending ? "发送中" : "发送"}
      </button>
    </div>
  {/if}
</div>

<style>
  .composer {
    flex: none;
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 10px 16px 16px;
    border-top: 1px solid var(--border);
    background: var(--surface-2);
  }
  .strip {
    flex-wrap: wrap;
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .recording {
    color: var(--red);
  }
  .language {
    padding: 3px;
    font-size: 11px;
    border: 1px solid var(--border);
    margin-left: -9px;
  }
  .enabled {
    background: var(--accent-soft);
  }
  .spacer {
    flex: 1;
  }
  .mode {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 24px;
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
  .mode.on {
    border-color: color-mix(in srgb, var(--accent) 45%, var(--border));
    background: var(--accent-soft);
    color: var(--accent-strong);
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
  .mode.on .led {
    background: var(--accent);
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
  textarea::placeholder {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  textarea {
    flex: 1;
    resize: none;
    min-width: 0;
    min-height: 80px;
    padding: 8px 10px;
    border: 1px solid var(--border-strong);
    border-radius: var(--radius);
    background: var(--surface);
    color: var(--text-1);
    font-family: var(--font);
    font-size: 14px;
    line-height: 22px;
    outline: none;
    overflow-y: hidden;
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
    height: 38px;
  }
</style>
