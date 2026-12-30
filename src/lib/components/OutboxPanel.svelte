<script lang="ts">
  // The outbox ("待发送" / "To send"): the cards waiting for your confirmation. Each shows who it is from, who gets it
  // and the exact text that will be sent, which can still be edited. A drawer over the right
  // side of the window, so the chat list stays usable (and no terminal is resized).
  import { i18n, t } from "$lib/i18n.svelte";
  import { tick } from "svelte";
  import { app } from "$lib/stores/app.svelte";
  import { outbox, type Card } from "$lib/stores/outbox.svelte";
  import { tailPath } from "$lib/friends";
  import Avatar from "./Avatar.svelte";

  const cards = $derived(outbox.cards);
  const ready = $derived(outbox.ready.length);
  const friendsByName = $derived(
    [...app.book.friends].sort((a, b) => a.name.localeCompare(b.name)),
  );

  let panel = $state<HTMLElement | null>(null);

  // Opening (also by an agent's card arriving) moves focus into the drawer.
  $effect(() => {
    if (outbox.open) void tick().then(() => panel?.focus());
  });

  /** Grow a textarea with its text, up to its CSS max-height (then it scrolls). */
  function autogrow(el: HTMLTextAreaElement, _text: string) {
    const fit = () => {
      el.style.height = "auto";
      el.style.height = `${el.scrollHeight + 2}px`;
    };
    fit();
    return { update: fit };
  }

  function onkeydown(e: KeyboardEvent) {
    if (e.key !== "Escape" || e.isComposing) return;
    if (document.querySelector("dialog[open]")) return;
    e.preventDefault();
    e.stopPropagation();
    outbox.open = false;
  }

  /** Go and answer whatever the recipient is waiting for; the card stays in the outbox. */
  function goTo(c: Card) {
    if (!c.toId) return;
    outbox.open = false;
    app.openFriend(c.toId);
  }
</script>

{#if outbox.open}
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
  <aside
    class="outbox"
    aria-label={t("待发送", "To send")}
    tabindex="-1"
    bind:this={panel}
    {onkeydown}
  >
    <header>
      <h2>
        {t("待发送", "To send")}{cards.length
          ? t(`（${cards.length}）`, ` (${cards.length})`)
          : ""}
      </h2>
      <span class="spacer"></span>
      <button
        type="button"
        class="btn primary"
        disabled={ready === 0 || outbox.sendingAll}
        title={t(
          "逐张发送所有已选好收件人的文稿",
          "Send every card that has a recipient, one after another",
        )}
        onclick={() => outbox.sendAll()}
      >
        {outbox.sendingAll
          ? t("正在发送…", "Sending…")
          : t(
              `全部发送${ready ? `（${ready}）` : ""}`,
              `Send all${ready ? ` (${ready})` : ""}`,
            )}
      </button>
      <button
        type="button"
        class="close"
        title={t("关闭（文稿会保留）", "Close (the cards are kept)")}
        aria-label={t("关闭待发送", "Close To send")}
        onclick={() => (outbox.open = false)}
      >
        ✕
      </button>
    </header>

    <div class="scroll">
      {#each outbox.sent as s (s.id)}
        <p class="sent" role="status">
          <span class="tick" aria-hidden="true">✓</span>{t(s.zh, s.en)}
        </p>
      {/each}

      {#if cards.length === 0}
        <div class="empty">
          <p>{t("没有待发送的文稿。", "Nothing to send.")}</p>
          <p class="how">
            {#if i18n.lang === "en"}
              Press Forward next to a chat’s input to hand selected text or a
              draft file to other friends; an agent can also prepare one with
              <code>paneline send</code>. Everything lands here first and goes
              out only when you confirm.
            {:else}
              在聊天的输入框旁点“转发”，把选中的文字或一份文稿交给其他好友；agent
              也可以用 <code>paneline send</code> 备好文稿。它们都先到这里，由你确认后才发出。
            {/if}
          </p>
        </div>
      {/if}

      {#each cards as c (c.id)}
        {@const from = app.friend(c.fromId)}
        {@const to = app.friend(c.toId)}
        <article class="card" class:busy={c.sending} class:bad={!!c.problem}>
          <div class="route">
            <span
              class="from"
              title={t(
                `来自 ${outbox.senderName(c)}`,
                `From ${outbox.senderName(c)}`,
              )}
            >
              <Avatar
                name={from?.name ?? c.fromLabel ?? "?"}
                emoji={from?.avatar ?? null}
                size={22}
              />
              <span class="name">{outbox.senderName(c)}</span>
            </span>
            <span class="arrow" aria-hidden="true">→</span>
            <select
              class="input to"
              class:unset={!to}
              aria-label={t("收件人", "Recipient")}
              disabled={c.sending}
              value={to?.id ?? ""}
              onchange={(e) =>
                outbox.setRecipient(c.id, e.currentTarget.value || null)}
            >
              <option value="">
                {t("选择收件人…", "Choose a recipient…")}
              </option>
              {#each friendsByName as f (f.id)}
                {#if f.id !== c.fromId}
                  <option value={f.id}>{f.name}</option>
                {/if}
              {/each}
            </select>
          </div>
          {#if !to && c.toTyped}
            <p class="note warn">
              {t(
                `未找到好友 “${c.toTyped}”，请选择收件人。`,
                `No friend is named “${c.toTyped}”. Choose a recipient.`,
              )}
            </p>
          {/if}
          {#if c.source}
            <p class="note" title={c.source}>
              <span class="label">{t("来源", "From file")}</span>
              <span class="mono">{tailPath(c.source)}</span>
            </p>
          {/if}
          <textarea
            class="input mono text"
            aria-label={t("正文", "Text")}
            spellcheck="false"
            autocomplete="off"
            disabled={c.sending}
            value={c.text}
            oninput={(e) => outbox.setText(c.id, e.currentTarget.value)}
            use:autogrow={c.text}></textarea>
          {#if c.problem}
            <div class="problem" role="alert">
              <p>{t(c.problem.zh, c.problem.en)}</p>
              {#if c.problem.excerpt}
                <pre class="mono">{c.problem.excerpt}</pre>
              {/if}
              {#if c.problem.kind === "waitingApproval" && to}
                <button type="button" class="link" onclick={() => goTo(c)}>
                  {t(
                    `去 ${to.name} 的聊天处理`,
                    `Go to ${to.name}’s chat to answer it`,
                  )}
                </button>
              {/if}
            </div>
          {/if}
          <div class="actions">
            <button
              type="button"
              class="btn sm"
              disabled={c.sending}
              onclick={() => outbox.discard(c.id)}
            >
              {t("丢弃", "Discard")}
            </button>
            <button
              type="button"
              class="btn sm primary"
              disabled={c.sending || outbox.sendingAll}
              onclick={() => outbox.send(c.id)}
            >
              {c.sending ? t("正在发送…", "Sending…") : t("发送", "Send")}
            </button>
          </div>
        </article>
      {/each}
    </div>
  </aside>
{/if}

<style>
  .outbox {
    position: absolute;
    top: 0;
    right: 0;
    bottom: 0;
    z-index: 30;
    width: min(480px, calc(100% - 272px));
    display: flex;
    flex-direction: column;
    background: var(--surface-2);
    border-left: 1px solid var(--border-strong);
    box-shadow: -12px 0 32px var(--shadow-color);
    outline: none;
  }
  header {
    flex: none;
    display: flex;
    align-items: center;
    gap: 8px;
    height: 52px;
    padding: 0 10px 0 16px;
    border-bottom: 1px solid var(--border);
    background: var(--surface);
  }
  h2 {
    margin: 0;
    font-size: 14.5px;
    font-weight: 600;
  }
  .spacer {
    flex: 1;
  }
  .close {
    flex: none;
    width: 28px;
    height: 28px;
    padding: 0;
    border: none;
    border-radius: 7px;
    background: transparent;
    color: var(--text-2);
    font-size: 13px;
    cursor: default;
  }
  .close:hover {
    background: var(--grey-150);
    color: var(--text-1);
  }
  .close:focus-visible {
    outline: 2px solid var(--focus-ring);
  }
  .scroll {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 12px;
  }
  .sent {
    display: flex;
    align-items: center;
    gap: 8px;
    margin: 0;
    padding: 7px 12px;
    border: 1px solid var(--ok-border);
    border-radius: var(--radius);
    background: var(--ok-bg);
    color: var(--ok-text);
    font-size: 12.5px;
  }
  .tick {
    font-weight: 700;
  }
  .empty {
    margin: 28px 12px;
    color: var(--text-2);
    text-align: center;
  }
  .empty p {
    margin: 0 0 8px;
  }
  .empty .how {
    color: var(--text-3);
    font-size: 12px;
    line-height: 1.6;
  }
  code {
    font-family: var(--mono);
    font-size: 11.5px;
  }
  .card {
    flex: none;
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 12px;
    border: 1px solid var(--border);
    border-radius: 10px;
    background: var(--surface);
  }
  .card.bad {
    border-color: color-mix(in srgb, var(--red) 35%, var(--border));
  }
  .card.busy {
    opacity: 0.7;
  }
  .route {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }
  .from {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    min-width: 0;
    flex: 0 1 auto;
  }
  .from .name {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-weight: 600;
  }
  .arrow {
    flex: none;
    color: var(--text-3);
  }
  .to {
    flex: 1 1 140px;
    min-width: 110px;
    height: 26px;
    padding: 0 6px;
    font-weight: 600;
  }
  .to.unset {
    border-color: var(--amber);
    color: var(--text-2);
    font-weight: 400;
  }
  .note {
    display: flex;
    align-items: baseline;
    gap: 8px;
    margin: 0;
    min-width: 0;
    color: var(--text-3);
    font-size: 12px;
  }
  .note .label {
    flex: none;
  }
  .note .mono {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 11.5px;
    color: var(--text-2);
  }
  .note.warn {
    color: var(--warn-text);
  }
  .text {
    width: 100%;
    min-height: 64px;
    max-height: 260px;
    resize: none;
    line-height: 1.5;
    white-space: pre-wrap;
    overflow-y: auto;
  }
  .problem {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 6px;
    padding: 8px 10px;
    border: 1px solid color-mix(in srgb, var(--red) 22%, var(--border));
    border-radius: var(--radius);
    background: var(--err-bg);
  }
  .problem p {
    margin: 0;
    color: var(--err-text);
    font-size: 12.5px;
    font-weight: 500;
    overflow-wrap: anywhere;
  }
  .problem pre {
    align-self: stretch;
    margin: 0;
    padding: 6px 8px;
    border-radius: 6px;
    background: var(--surface);
    border: 1px solid var(--border);
    color: var(--text-2);
    font-size: 11.5px;
    line-height: 1.45;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    max-height: 120px;
    overflow: auto;
    user-select: text;
    -webkit-user-select: text;
  }
  .link {
    padding: 0;
    border: none;
    background: none;
    color: var(--accent);
    font-size: 12px;
    cursor: default;
  }
  .link:hover {
    text-decoration: underline;
  }
  .actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
  }
  .btn.sm {
    height: 26px;
    padding: 0 12px;
    font-size: 12.5px;
  }
</style>
