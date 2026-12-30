<script lang="ts">
  // "转发": take text from a friend's chat (a terminal selection, typed text, or a draft file
  // read from its host) and choose who gets it. The result is one card per recipient in the
  // outbox; nothing is sent from here.
  import { tick } from "svelte";
  import { api } from "$lib/backend";
  import { app, errText } from "$lib/stores/app.svelte";
  import { outbox } from "$lib/stores/outbox.svelte";
  import { shortPath, tailPath } from "$lib/friends";
  import Avatar from "./Avatar.svelte";
  import Modal from "./Modal.svelte";

  const isOpen = () => outbox.forward !== null;

  let fromId = $state<string | null>(null);
  let text = $state("");
  let source = $state<string | null>(null);
  let path = $state("");
  let reading = $state(false);
  let readError = $state<string | null>(null);
  let filter = $state("");
  let picked = $state<Record<string, boolean>>({});
  let textEl = $state<HTMLTextAreaElement | null>(null);

  const from = $derived(app.friend(fromId));
  const fromAgent = $derived(from && app.agentOf(from));
  const fromHost = $derived(from && app.host(from.hostId));
  const q = $derived(filter.trim().toLowerCase());
  const candidates = $derived(
    app.friendsSorted.filter(
      (f) =>
        f.id !== fromId &&
        (!q ||
          f.name.toLowerCase().includes(q) ||
          f.key.toLowerCase().includes(q) ||
          app.hostName(f.hostId).toLowerCase().includes(q) ||
          app.groupsOf(f.id).some((g) => g.name.toLowerCase().includes(q))),
    ),
  );
  const chosen = $derived(
    app.book.friends.filter((f) => f.id !== fromId && picked[f.id]),
  );
  const valid = $derived(text.trim() !== "" && chosen.length > 0);

  function reset() {
    const d = outbox.forward;
    fromId = d?.fromId ?? null;
    text = d?.text ?? "";
    source = null;
    path = "";
    reading = false;
    readError = null;
    filter = "";
    picked = {};
    void tick().then(() => textEl?.focus());
  }

  /** The path as the backend resolves it, to show where the text came from. */
  function absolute(p: string, cwd: string): string {
    if (p.startsWith("/") || p.startsWith("~")) return p;
    return `${cwd.replace(/\/+$/, "")}/${p.replace(/^\.\//, "")}`;
  }

  async function read(e?: SubmitEvent) {
    e?.preventDefault();
    const p = path.trim();
    if (!p || reading || !fromHost || !fromAgent) return;
    reading = true;
    readError = null;
    try {
      text = await api.readRemoteText(
        $state.snapshot(fromHost.target),
        fromAgent.cwd,
        p,
      );
      source = absolute(p, fromAgent.cwd);
      void tick().then(() => textEl?.focus());
    } catch (err) {
      readError = errText(err);
    } finally {
      reading = false;
    }
  }

  function add() {
    if (!valid || !fromId) return;
    outbox.addCards({
      fromId,
      text,
      source,
      to: chosen.map((f) => f.id),
    });
  }
</script>

<Modal
  bind:open={
    isOpen,
    (v) => {
      if (!v && isOpen()) outbox.forward = null;
    }
  }
  title={from ? `转发 · 来自 ${from.name}` : "转发"}
  width={600}
  onopen={reset}
>
  <form class="file" onsubmit={read}>
    <label class="field grow">
      <span>
        从文稿读取{#if fromAgent}（相对 {shortPath(
            fromAgent.cwd,
          )}，或绝对路径、~/…）{/if}
      </span>
      <input
        class="input mono"
        bind:value={path}
        placeholder="例如 drafts/builder-release-checklist.md"
        spellcheck="false"
        autocomplete="off"
        disabled={!fromAgent}
      />
    </label>
    <button
      type="submit"
      class="btn"
      disabled={!path.trim() || reading || !fromAgent}
    >
      {reading ? "读取中…" : "读取"}
    </button>
  </form>
  {#if !fromAgent}
    <p class="hint">
      {from?.name ?? "这位好友"} 离线，暂时不能从它的主机读取文件。
    </p>
  {/if}
  {#if readError}<p class="field-error">{readError}</p>{/if}

  <label class="field">
    <span>正文（可编辑；发出去的就是这里的内容）</span>
    <textarea
      class="input mono body"
      bind:this={textEl}
      bind:value={text}
      rows="9"
      placeholder="在聊天里选中文字后点“转发”，或在上面读取一份文稿，或直接输入。"
      spellcheck="false"
      autocomplete="off"></textarea>
  </label>
  {#if source}
    <p class="source">
      <span class="label">来源</span>
      <span class="mono path" title={source}>{tailPath(source)}</span>
      <button
        type="button"
        class="clear"
        title="不再标注来源"
        aria-label="不再标注来源"
        onclick={() => (source = null)}
      >
        ✕
      </button>
    </p>
  {/if}

  <div class="field">
    <div class="to-head">
      <span>收件人{chosen.length ? `（${chosen.length}）` : ""}</span>
      <input
        class="input small"
        type="text"
        placeholder="筛选好友"
        aria-label="筛选好友"
        spellcheck="false"
        autocomplete="off"
        bind:value={filter}
      />
    </div>
    {#if candidates.length === 0}
      <p class="hint">
        {q ? "没有匹配的好友。" : "还没有其他好友可以转发。"}
      </p>
    {:else}
      <ul>
        {#each candidates as f (f.id)}
          {@const st = app.statusOf(f)}
          <li>
            <label class="who" class:on={picked[f.id]}>
              <input type="checkbox" bind:checked={picked[f.id]} />
              <Avatar
                name={f.name}
                emoji={f.avatar}
                command={app.agentOf(f)?.command ?? ""}
                size={26}
                dim={st === "offline"}
              />
              <span class="name">{f.name}</span>
              {#if st === "offline"}
                <span class="state">离线</span>
              {:else if st === "working"}
                <span class="state busy">工作中</span>
              {/if}
              <span class="host">{app.hostName(f.hostId)}</span>
            </label>
          </li>
        {/each}
      </ul>
    {/if}
  </div>

  {#snippet footer()}
    <span class="note">加入待发送后，逐张确认才会发出。</span>
    <span class="spacer"></span>
    <button type="button" class="btn" onclick={() => (outbox.forward = null)}>
      取消
    </button>
    <button type="button" class="btn primary" disabled={!valid} onclick={add}>
      {chosen.length > 1 ? `加入待发送（${chosen.length} 张）` : "加入待发送"}
    </button>
  {/snippet}
</Modal>

<style>
  .file {
    display: flex;
    align-items: flex-end;
    gap: 8px;
  }
  .grow {
    flex: 1;
    min-width: 0;
  }
  .body {
    resize: vertical;
    min-height: 120px;
    max-height: 46vh;
    line-height: 1.5;
    white-space: pre-wrap;
  }
  .source {
    display: flex;
    align-items: center;
    gap: 8px;
    margin: -6px 0 0;
    color: var(--text-3);
    font-size: 12px;
    min-width: 0;
  }
  .source .label {
    flex: none;
  }
  .path {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 11.5px;
    color: var(--text-2);
  }
  .clear {
    flex: none;
    width: 18px;
    height: 18px;
    padding: 0;
    border: none;
    border-radius: 4px;
    background: transparent;
    color: var(--text-3);
    font-size: 11px;
    cursor: default;
  }
  .clear:hover {
    background: var(--grey-150);
    color: var(--text-1);
  }
  .to-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    min-height: 24px;
  }
  .input.small {
    height: 24px;
    width: 160px;
    font-size: 12px;
  }
  ul {
    list-style: none;
    margin: 0;
    padding: 0;
    max-height: 190px;
    overflow-y: auto;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    --avatar-ring: var(--surface);
  }
  li + li {
    border-top: 1px solid var(--border);
  }
  .who {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 6px 12px;
    color: var(--text-1);
    font-size: 13px;
  }
  .who:hover {
    background: var(--grey-100);
    --avatar-ring: var(--grey-100);
  }
  .who.on {
    background: color-mix(in srgb, var(--accent) 6%, white);
    --avatar-ring: color-mix(in srgb, var(--accent) 6%, white);
  }
  .name {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .state {
    flex: none;
    color: var(--text-3);
    font-size: 11px;
  }
  .state.busy {
    color: #17733d;
  }
  .host {
    flex: none;
    margin-left: auto;
    color: var(--text-3);
    font-size: 11.5px;
  }
  .note {
    color: var(--text-3);
    font-size: 12px;
  }
</style>
