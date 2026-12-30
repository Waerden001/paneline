<script lang="ts">
  // "添加已有会话": every tmux session (agent) on the watched hosts that isn't a friend yet.
  // Pick any number and add them; another host can be brought in from the picker at the bottom.
  import type { AgentInfo, HostEntry } from "$lib/api";
  import { app, errText } from "$lib/stores/app.svelte";
  import { agentSubtitle, shortPath } from "$lib/friends";
  import Avatar from "./Avatar.svelte";
  import ErrorView from "./ErrorView.svelte";
  import Modal from "./Modal.svelte";

  const isOpen = () => app.dialog?.kind === "addFriends";

  let filter = $state("");
  /** `${hostId}\0${key}` of the ticked agents. */
  let picked = $state<Record<string, boolean>>({});
  let busy = $state(false);
  let error = $state<string | null>(null);

  const idOf = (hostId: string, key: string) => `${hostId}\u0000${key}`;
  const q = $derived(filter.trim().toLowerCase());

  /** Hosts with a link, in host-list order. */
  const watched = $derived(app.hosts.filter((h) => app.isWatched(h.id)));
  const others = $derived(
    app.hosts.filter((h) => !app.isWatched(h.id) && !app.isHidden(h.id)),
  );

  function candidates(h: HostEntry): AgentInfo[] {
    const list = app
      .agentsOn(h.id)
      .filter((a) => !app.friendOfAgent(h.id, a.key));
    if (!q) return list;
    return list.filter((a) =>
      [a.key, a.cwd, a.title, a.command].some((s) =>
        s.toLowerCase().includes(q),
      ),
    );
  }

  const chosen = $derived.by(() => {
    const out: { hostId: string; agent: AgentInfo }[] = [];
    for (const h of watched)
      for (const a of candidates(h))
        if (picked[idOf(h.id, a.key)]) out.push({ hostId: h.id, agent: a });
    return out;
  });

  function reset() {
    filter = "";
    picked = {};
    busy = false;
    error = null;
    const d = app.dialog;
    if (d?.kind === "addFriends" && d.hostId) app.watchHost(d.hostId);
  }

  function allPicked(h: HostEntry): boolean {
    const list = candidates(h);
    return list.length > 0 && list.every((a) => picked[idOf(h.id, a.key)]);
  }

  function toggleAll(h: HostEntry) {
    const on = !allPicked(h);
    for (const a of candidates(h)) picked[idOf(h.id, a.key)] = on;
  }

  async function add() {
    if (busy || chosen.length === 0) return;
    busy = true;
    error = null;
    try {
      const added = await app.addFriends(chosen);
      app.dialog = null;
      if (added.length === 1) app.openFriend(added[0].id);
    } catch (e) {
      error = errText(e);
    } finally {
      busy = false;
    }
  }
</script>

<Modal
  bind:open={
    isOpen,
    (v) => {
      if (!v && isOpen()) app.dialog = null;
    }
  }
  title="添加已有会话"
  width={560}
  onopen={reset}
>
  <input
    class="input"
    type="text"
    placeholder="筛选：名字、目录、话题"
    aria-label="筛选会话"
    spellcheck="false"
    autocomplete="off"
    bind:value={filter}
  />

  {#if watched.length === 0}
    <p class="hint">
      还没有可用的主机。从下面选一台主机开始监视，或到“管理主机”里添加并测试一台。
    </p>
  {/if}

  {#each watched as h (h.id)}
    {@const r = app.rosters[h.id]}
    {@const list = candidates(h)}
    <section>
      <div class="host-head">
        <span class="host-name">{h.name}</span>
        {#if !r || r.status === "connecting"}
          <span class="state"><span class="spinner"></span>正在连接…</span>
        {:else if r.status === "error"}
          <span class="state bad">未连接</span>
        {:else}
          <span class="state">{list.length} 个可添加</span>
        {/if}
        <span class="spacer"></span>
        {#if list.length > 1}
          <label class="all">
            <input
              type="checkbox"
              checked={allPicked(h)}
              onchange={() => toggleAll(h)}
            />
            全选
          </label>
        {/if}
      </div>
      {#if r?.status === "error"}
        <ErrorView
          title={`无法连接 ${h.name}`}
          text={r.message}
          target={h.target}
          hostId={h.id}
        />
      {:else if r?.status === "connected"}
        {#if list.length === 0}
          <p class="none">
            {q
              ? "没有匹配的会话。"
              : app.agentsOn(h.id).length === 0
                ? "这台主机上没有 tmux 会话。"
                : "这台主机上的会话都已经是好友。"}
          </p>
        {:else}
          <ul>
            {#each list as a (a.key)}
              {@const id = idOf(h.id, a.key)}
              <li>
                <label class="agent" class:on={picked[id]}>
                  <input type="checkbox" bind:checked={picked[id]} />
                  <Avatar name={a.key} command={a.command} size={32} />
                  <span class="text">
                    <span class="line1">
                      <span class="key">{a.key}</span>
                      {#if a.working}<span class="tag">工作中</span>{/if}
                      {#if a.sessions.length > 1}
                        <span
                          class="tag plain"
                          title={`同组会话：${a.sessions.join("、")}`}
                        >
                          {a.sessions.length} 个入口
                        </span>
                      {/if}
                    </span>
                    <span class="line2" title={a.cwd}>
                      {agentSubtitle(a)}
                      {#if agentSubtitle(a) !== shortPath(a.cwd)}
                        <span class="cwd">· {shortPath(a.cwd)}</span>
                      {/if}
                    </span>
                  </span>
                </label>
              </li>
            {/each}
          </ul>
        {/if}
      {/if}
    </section>
  {/each}

  {#if others.length > 0}
    <label class="field other">
      <span>监视另一台主机</span>
      <select
        class="input"
        onchange={(e) => {
          const id = e.currentTarget.value;
          if (id) app.watchHost(id);
          e.currentTarget.value = "";
        }}
      >
        <option value="">选择主机…</option>
        {#each others as h (h.id)}
          <option value={h.id}>{h.name}</option>
        {/each}
      </select>
    </label>
  {/if}

  {#if error}<p class="field-error">{error}</p>{/if}

  {#snippet footer()}
    <button
      type="button"
      class="btn"
      onclick={() => {
        app.dialog = null;
        app.view = { kind: "hosts", hostId: null };
      }}
    >
      管理主机
    </button>
    <span class="spacer"></span>
    <button type="button" class="btn" onclick={() => (app.dialog = null)}>
      取消
    </button>
    <button
      type="button"
      class="btn primary"
      disabled={busy || chosen.length === 0}
      onclick={add}
    >
      {chosen.length > 0 ? `添加 ${chosen.length} 个好友` : "添加"}
    </button>
  {/snippet}
</Modal>

<style>
  section {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .host-head {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 22px;
  }
  .host-name {
    font-weight: 600;
  }
  .state {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    color: var(--text-3);
    font-size: 12px;
  }
  .state.bad {
    color: var(--red);
  }
  .spacer {
    flex: 1;
  }
  .all {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    color: var(--text-2);
    font-size: 12px;
  }
  ul {
    list-style: none;
    margin: 0;
    padding: 0;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    overflow: hidden;
    --avatar-ring: var(--surface);
  }
  li + li {
    border-top: 1px solid var(--border);
  }
  .agent {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 7px 12px;
  }
  .agent:hover {
    background: var(--grey-100);
    --avatar-ring: var(--grey-100);
  }
  .agent.on {
    background: color-mix(in srgb, var(--accent) 6%, white);
    --avatar-ring: color-mix(in srgb, var(--accent) 6%, white);
  }
  .text {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .line1 {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
  }
  .key {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-weight: 500;
  }
  .line2 {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--text-3);
    font-size: 12px;
  }
  .cwd {
    font-family: var(--mono);
    font-size: 11px;
  }
  .tag {
    flex: none;
    padding: 0 6px;
    border: 1px solid color-mix(in srgb, var(--green) 40%, var(--border));
    border-radius: 4px;
    background: color-mix(in srgb, var(--green) 9%, white);
    color: #17733d;
    font-size: 10.5px;
    line-height: 15px;
  }
  .tag.plain {
    border-color: var(--border);
    background: var(--grey-100);
    color: var(--text-2);
  }
  .none {
    margin: 0;
    padding: 10px 12px;
    border: 1px dashed var(--border-strong);
    border-radius: var(--radius);
    color: var(--text-3);
    font-size: 12px;
  }
  .other select {
    max-width: 240px;
  }
  .spinner {
    width: 10px;
    height: 10px;
    border: 1.5px solid var(--grey-200);
    border-top-color: var(--accent);
    border-radius: 50%;
    animation: spin 0.8s linear infinite;
  }
  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }
</style>
