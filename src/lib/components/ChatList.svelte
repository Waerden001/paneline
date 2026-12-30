<script lang="ts">
  import { shortcut } from "$lib/platform";
  // The left column: search, group filters and the list of friends (agents), most recent on
  // top with pinned ones first — like the chat list of a messenger.
  import type { AgentInfo, Friend, HostEntry } from "$lib/api";
  import { app } from "$lib/stores/app.svelte";
  import { outbox } from "$lib/stores/outbox.svelte";
  import { agentSubtitle, fmtWhen } from "$lib/friends";
  import Avatar from "./Avatar.svelte";
  import AppearancePicker from "./AppearancePicker.svelte";
  import ContextMenu, { type MenuItem } from "./ContextMenu.svelte";

  let query = $state("");
  let searchEl = $state<HTMLInputElement | null>(null);
  let plusBtn = $state<HTMLButtonElement | null>(null);
  let plusMenu = $state<{ x: number; y: number } | null>(null);
  let now = $state(Date.now());
  let listEl = $state<HTMLDivElement | null>(null);

  const q = $derived(query.trim().toLowerCase());
  const shownId = $derived(app.view.kind === "friend" ? app.view.id : null);
  const filter = $derived(app.filter);
  /** The group the list is filtered to, if it still exists. */
  const filterGroup = $derived(
    filter.kind === "group"
      ? app.book.groups.find((g) => g.id === filter.id)
      : undefined,
  );

  $effect(() => {
    const t = setInterval(() => (now = Date.now()), 30_000);
    return () => clearInterval(t);
  });

  // A chat opened from elsewhere (search, a dialog, a notification): bring its row into view.
  $effect(() => {
    const id = shownId;
    void rows.length;
    if (!id || !listEl) return;
    const sel = listEl.querySelector<HTMLElement>(".row.selected");
    sel?.scrollIntoView({ block: "nearest" });
  });

  $effect(() => {
    app.focusSearch = () => {
      searchEl?.focus();
      searchEl?.select();
    };
    return () => {
      app.focusSearch = () => {};
    };
  });

  const has = (s: string | undefined) => !!s && s.toLowerCase().includes(q);

  function matchesFriend(f: Friend): boolean {
    const a = app.agentOf(f);
    return (
      has(f.name) ||
      has(f.key) ||
      has(app.hostName(f.hostId)) ||
      has(a?.cwd) ||
      has(a?.title) ||
      app.groupsOf(f.id).some((g) => has(g.name))
    );
  }

  /** How well a friend matches the search: its own name first, then its group, then the rest. */
  function rank(f: Friend): number {
    const name = f.name.toLowerCase();
    if (name.startsWith(q) || f.key.toLowerCase().startsWith(q)) return 0;
    if (has(f.name) || has(f.key)) return 1;
    return app.groupsOf(f.id).some((g) => has(g.name)) ? 2 : 3;
  }

  // A search looks at every friend; without one, the selected chip narrows the list.
  const rows = $derived.by(() => {
    const all = app.friendsSorted;
    if (q)
      return all
        .filter(matchesFriend)
        .map((f, i) => ({ f, i, r: rank(f) }))
        .sort((a, b) => a.r - b.r || a.i - b.i)
        .map((x) => x.f);
    if (filter.kind === "group") {
      const members = new Set(filterGroup?.members ?? []);
      return all.filter((f) => members.has(f.id));
    }
    if (filter.kind === "host")
      return all.filter((f) => f.hostId === filter.hostId);
    return all;
  });

  /** Agents on watched hosts that match the search but aren't friends yet. */
  const strangers = $derived.by(() => {
    if (!q) return [];
    const out: { host: HostEntry; agent: AgentInfo }[] = [];
    for (const { host, agents } of app.strangers)
      for (const agent of agents)
        if (
          has(agent.key) ||
          has(host.name) ||
          has(agent.cwd) ||
          has(agent.title)
        )
          out.push({ host, agent });
    return out.slice(0, 30);
  });

  const linkTrouble = $derived(
    Object.values(app.rosters).some((r) => r.status === "error"),
  );

  function open(f: Friend) {
    app.openFriend(f.id);
  }

  function rowMenu(e: MouseEvent, f: Friend) {
    e.preventDefault();
    let { clientX: x, clientY: y } = e;
    if (x === 0 && y === 0) {
      const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
      x = r.left + 40;
      y = r.bottom - 8;
    }
    app.friendMenu = { id: f.id, x, y };
  }

  /** A menu closes on pointerdown; the click that follows on its own button must not reopen it. */
  const justClosed = (at: number | undefined) =>
    at !== undefined && performance.now() - at < 400;

  function moreMenu(e: MouseEvent, f: Friend) {
    e.stopPropagation();
    const closed = app.friendMenuClosed;
    if (closed?.id === f.id && justClosed(closed.at)) return;
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    app.friendMenu = { id: f.id, x: r.left, y: r.bottom + 2 };
  }

  let plusClosedAt: number | undefined;

  function togglePlus() {
    if (justClosed(plusClosedAt)) return;
    const r = plusBtn?.getBoundingClientRect();
    if (r) plusMenu = { x: r.left, y: r.bottom + 4 };
  }

  const plusItems: MenuItem[] = [
    { label: "新建好友…", onselect: () => (app.dialog = { kind: "newAgent" }) },
    {
      label: "添加已有会话…",
      onselect: () => (app.dialog = { kind: "addFriends" }),
    },
    {
      label: "新建群组…",
      onselect: () => (app.dialog = { kind: "group", id: null }),
    },
    { label: "", separator: true },
    {
      label: "管理主机",
      onselect: () => (app.view = { kind: "hosts", hostId: null }),
    },
  ];

  function onSearchKey(e: KeyboardEvent) {
    if (e.isComposing) return;
    if (e.key === "Escape") {
      e.preventDefault();
      if (query) query = "";
      else if (app.shown) app.focusComposer();
      else searchEl?.blur();
    } else if (e.key === "Enter") {
      e.preventDefault();
      const first = rows[0];
      if (first) open(first);
      else if (strangers[0])
        void app.addAndOpen(strangers[0].host.id, strangers[0].agent);
      else return;
      query = "";
    }
  }

  function addStranger(host: HostEntry, agent: AgentInfo) {
    void app.addAndOpen(host.id, agent);
    query = "";
  }
</script>

<aside class="chatlist">
  <div class="top">
    <label class="search">
      <svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true">
        <circle
          cx="7"
          cy="7"
          r="4.6"
          fill="none"
          stroke="currentColor"
          stroke-width="1.5"
        />
        <path
          d="M10.6 10.6L14 14"
          stroke="currentColor"
          stroke-width="1.5"
          stroke-linecap="round"
        />
      </svg>
      <input
        bind:this={searchEl}
        bind:value={query}
        type="text"
        placeholder="搜索"
        aria-label="搜索好友、主机、群组、目录"
        spellcheck="false"
        autocomplete="off"
        onkeydown={onSearchKey}
      />
      {#if !query}<kbd>{shortcut("K")}</kbd>{/if}
    </label>
    <button
      type="button"
      class="plus"
      bind:this={plusBtn}
      title="新建好友、添加已有会话、新建群组"
      aria-label="添加"
      aria-haspopup="menu"
      aria-expanded={plusMenu !== null}
      onclick={togglePlus}
    >
      <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
        <path
          d="M7 2v10M2 7h10"
          stroke="currentColor"
          stroke-width="1.5"
          stroke-linecap="round"
        />
      </svg>
    </button>
  </div>

  {#if !q && (app.book.groups.length > 0 || app.friendHosts.length > 1)}
    <div class="chips" role="tablist" aria-label="群组">
      <button
        type="button"
        role="tab"
        class="chip"
        class:on={filter.kind === "all"}
        aria-selected={filter.kind === "all"}
        onclick={() => (app.filter = { kind: "all" })}
      >
        全部
      </button>
      {#each app.book.groups as g (g.id)}
        {@const on = filter.kind === "group" && filter.id === g.id}
        <button
          type="button"
          role="tab"
          class="chip"
          class:on
          aria-selected={on}
          title={`${g.name}（${g.members.length} 个成员）— 右键管理`}
          onclick={() => (app.filter = { kind: "group", id: g.id })}
          oncontextmenu={(e) => {
            e.preventDefault();
            app.dialog = { kind: "group", id: g.id };
          }}
          ondblclick={() => (app.dialog = { kind: "group", id: g.id })}
        >
          {g.name}
        </button>
      {/each}
      {#each app.friendHosts as h (h.id)}
        {@const on = filter.kind === "host" && filter.hostId === h.id}
        <button
          type="button"
          role="tab"
          class="chip host"
          class:on
          aria-selected={on}
          title={`主机 ${h.name} 上的好友`}
          onclick={() => (app.filter = { kind: "host", hostId: h.id })}
        >
          <span class="at" aria-hidden="true">@</span>{h.name}
        </button>
      {/each}
    </div>
  {/if}

  <div class="scroll" bind:this={listEl}>
    {#if filterGroup && !q}
      <div class="group-bar">
        <span>{filterGroup.members.length} 个成员</span>
        <button
          type="button"
          class="link"
          onclick={() => (app.dialog = { kind: "group", id: filterGroup.id })}
        >
          管理群组
        </button>
      </div>
    {/if}

    <ul>
      {#each rows as f (f.id)}
        {@const a = app.agentOf(f)}
        {@const st = app.statusOf(f)}
        {@const when = app.whenOf(f)}
        <li>
          <div
            class="row"
            class:selected={shownId === f.id}
            class:pinned={f.pinned}
            class:offline={st === "offline"}
            class:menu-open={app.friendMenu?.id === f.id}
            role="button"
            tabindex="0"
            title={a
              ? `${f.name} — ${app.hostName(f.hostId)} · ${a.cwd}`
              : f.name}
            onclick={() => open(f)}
            oncontextmenu={(e) => rowMenu(e, f)}
            onkeydown={(e) => {
              if (e.target !== e.currentTarget) return;
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                open(f);
              }
            }}
          >
            <span class="avatar-wrap">
              <Avatar
                name={f.name}
                emoji={f.avatar}
                command={a?.command ?? ""}
                dim={st === "offline"}
              />
              {#if st === "unread"}
                <span
                  class="unread"
                  class:quiet={f.muted}
                  role="img"
                  aria-label="有新消息"
                ></span>
              {/if}
            </span>
            <span class="text">
              <span class="line1">
                <span class="name">{f.name}</span>
                {#if f.pinned}
                  <svg
                    class="pin"
                    width="10"
                    height="10"
                    viewBox="0 0 16 16"
                    role="img"
                    aria-label="已置顶"
                  >
                    <path
                      d="M9.8 1.6l4.6 4.6-1.5.4-2.6 2.6.2 3.3-1.2 1.2L6 10.4 2.2 14.2l-.4-.4L5.6 10 2.3 6.7l1.2-1.2 3.3.2 2.6-2.6z"
                      fill="currentColor"
                    />
                  </svg>
                {/if}
                {#if when}<span class="when">{fmtWhen(when, now)}</span>{/if}
              </span>
              <span class="line2">
                <span class="sub">{app.subtitleOf(f)}</span>
                {#if st === "working"}
                  <span class="typing" role="img" aria-label="工作中">
                    <i></i><i></i><i></i>
                  </span>
                {/if}
                {#if f.muted}
                  <svg
                    class="muted"
                    width="12"
                    height="12"
                    viewBox="0 0 16 16"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="1.4"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                    role="img"
                    aria-label="消息免打扰"
                  >
                    <path
                      d="M4.5 6.5a3.5 3.5 0 0 1 6.2-2.2M11.5 7v2.5l1.5 2H5.5"
                    />
                    <path d="M6.8 13.5a1.4 1.4 0 0 0 2.4 0" />
                    <path d="M2.5 2.5l11 11" />
                  </svg>
                {/if}
              </span>
            </span>
            <button
              type="button"
              class="more"
              title="更多操作"
              aria-label={`${f.name} 的更多操作`}
              aria-haspopup="menu"
              onclick={(e) => moreMenu(e, f)}
              onkeydown={(e) => e.stopPropagation()}
            >
              <svg
                width="14"
                height="14"
                viewBox="0 0 16 16"
                aria-hidden="true"
              >
                <circle cx="3.5" cy="8" r="1.3" fill="currentColor" />
                <circle cx="8" cy="8" r="1.3" fill="currentColor" />
                <circle cx="12.5" cy="8" r="1.3" fill="currentColor" />
              </svg>
            </button>
          </div>
        </li>
      {/each}
    </ul>

    {#if q && strangers.length > 0}
      <h3>未添加</h3>
      <ul>
        {#each strangers as s (s.host.id + "\u0000" + s.agent.key)}
          <li>
            <div
              class="row stranger"
              role="button"
              tabindex="0"
              title={`加为好友并打开 — ${s.host.name} · ${s.agent.cwd}`}
              onclick={() => addStranger(s.host, s.agent)}
              onkeydown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  addStranger(s.host, s.agent);
                }
              }}
            >
              <span class="avatar-wrap">
                <Avatar name={s.agent.key} command={s.agent.command} />
              </span>
              <span class="text">
                <span class="line1">
                  <span class="name">{s.agent.key}</span>
                  <span class="when">{s.host.name}</span>
                </span>
                <span class="line2">
                  <span class="sub">{agentSubtitle(s.agent)}</span>
                  <span class="add" aria-hidden="true">＋ 添加</span>
                </span>
              </span>
            </div>
          </li>
        {/each}
      </ul>
    {/if}

    {#if rows.length === 0 && strangers.length === 0}
      {#if q}
        <p class="hint">没有匹配 “{query.trim()}” 的好友或会话。</p>
      {:else if app.bookLoaded && app.book.friends.length === 0}
        <div class="empty">
          <p>还没有好友。把主机上已有的 tmux 会话加进来，或新建一个。</p>
          <button
            type="button"
            class="btn"
            onclick={() => (app.dialog = { kind: "addFriends" })}
          >
            添加已有会话…
          </button>
        </div>
      {:else if filterGroup}
        <p class="hint">这个群组还没有成员。</p>
      {:else if filter.kind !== "all"}
        <p class="hint">这里没有好友。</p>
      {/if}
    {/if}
  </div>

  <footer>
    <button
      type="button"
      class="btn hosts"
      class:active={app.view.kind === "hosts"}
      title="管理主机：ssh 连接、测试、每台主机上的会话"
      onclick={() => (app.view = { kind: "hosts", hostId: null })}
    >
      <svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true">
        <rect
          x="2"
          y="2.5"
          width="12"
          height="4.6"
          rx="1.2"
          fill="none"
          stroke="currentColor"
          stroke-width="1.3"
        />
        <rect
          x="2"
          y="8.9"
          width="12"
          height="4.6"
          rx="1.2"
          fill="none"
          stroke="currentColor"
          stroke-width="1.3"
        />
        <circle cx="4.6" cy="4.8" r="0.8" fill="currentColor" />
        <circle cx="4.6" cy="11.2" r="0.8" fill="currentColor" />
      </svg>
      主机
      {#if linkTrouble}
        <span
          class="trouble"
          role="img"
          aria-label="有主机连接不上"
          title="有主机连接不上"
        ></span>
      {/if}
    </button>
    <button
      type="button"
      class="btn outbox-btn"
      class:active={outbox.open}
      title="待发送：等你确认后才发出的转发文稿"
      aria-label={`待发送${outbox.cards.length ? `（${outbox.cards.length}）` : ""}`}
      aria-pressed={outbox.open}
      onclick={() => (outbox.open = !outbox.open)}
    >
      <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
        <path
          d="M14 2L7.2 8.8M14 2l-4.4 12-2.4-5.2L2 6.4z"
          fill="none"
          stroke="currentColor"
          stroke-width="1.3"
          stroke-linecap="round"
          stroke-linejoin="round"
        />
      </svg>
      {#if outbox.cards.length > 0}
        <span class="count">{outbox.cards.length}</span>
      {/if}
    </button>
    <AppearancePicker />
  </footer>
</aside>

{#if plusMenu}
  <ContextMenu
    x={plusMenu.x}
    y={plusMenu.y}
    items={plusItems}
    onclose={(restore) => {
      plusMenu = null;
      if (restore) plusBtn?.focus();
      else plusClosedAt = performance.now();
    }}
  />
{/if}

<style>
  .chatlist {
    width: 272px;
    flex: none;
    display: flex;
    flex-direction: column;
    background: var(--sidebar-bg);
    border-right: 1px solid var(--border);
    min-height: 0;
    --avatar-ring: var(--sidebar-bg);
  }
  .top {
    flex: none;
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 12px 12px 8px;
  }
  .search {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 6px;
    height: 28px;
    padding: 0 8px;
    border: 1px solid transparent;
    border-radius: 7px;
    background: var(--grey-150);
    color: var(--text-3);
  }
  .search:focus-within {
    border-color: var(--accent);
    background: var(--surface);
    box-shadow: 0 0 0 3px var(--accent-soft);
  }
  .search svg {
    flex: none;
  }
  .search input {
    flex: 1;
    min-width: 0;
    border: none;
    outline: none;
    background: transparent;
    color: var(--text-1);
    font: inherit;
    font-size: 13px;
  }
  .search input::placeholder {
    color: var(--text-3);
  }
  kbd {
    flex: none;
    font-family: var(--font);
    font-size: 11px;
    color: var(--text-3);
  }
  .plus {
    flex: none;
    display: grid;
    place-items: center;
    width: 28px;
    height: 28px;
    padding: 0;
    border: none;
    border-radius: 7px;
    background: var(--grey-150);
    color: var(--text-2);
    cursor: default;
  }
  .plus:hover,
  .plus[aria-expanded="true"] {
    background: var(--grey-200);
    color: var(--text-1);
  }
  .plus:focus-visible {
    outline: 2px solid var(--focus-ring);
  }
  .chips {
    flex: none;
    display: flex;
    flex-wrap: wrap;
    gap: 5px 6px;
    max-height: 104px;
    padding: 0 12px 8px;
    overflow-y: auto;
  }
  .chip {
    flex: none;
    height: 22px;
    padding: 0 9px;
    border: 1px solid var(--border);
    border-radius: 11px;
    background: var(--surface);
    color: var(--text-2);
    font-size: 12px;
    white-space: nowrap;
    cursor: default;
  }
  .chip:hover {
    border-color: var(--border-strong);
    color: var(--text-1);
  }
  .chip.on {
    border-color: var(--accent);
    background: var(--accent);
    color: #fff;
  }
  .chip:focus-visible {
    outline: 2px solid var(--focus-ring);
    outline-offset: 1px;
  }
  .chip .at {
    opacity: 0.6;
  }
  .scroll {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding: 0 6px 8px;
  }
  .group-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 2px 8px 6px;
    color: var(--text-3);
    font-size: 11.5px;
  }
  .link {
    padding: 0;
    border: none;
    background: none;
    color: var(--accent);
    font-size: 11.5px;
    cursor: default;
  }
  .link:hover {
    text-decoration: underline;
  }
  ul {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  h3 {
    margin: 10px 0 4px;
    padding: 0 8px;
    font-size: 11px;
    font-weight: 500;
    color: var(--text-3);
  }
  .row {
    position: relative;
    display: flex;
    align-items: center;
    gap: 10px;
    height: 58px;
    padding: 0 8px;
    border-radius: 8px;
    color: var(--text-1);
    cursor: default;
    user-select: none;
  }
  .row.pinned {
    background: color-mix(in srgb, var(--grey-150) 70%, var(--sidebar-bg));
    --avatar-ring: color-mix(in srgb, var(--grey-150) 70%, var(--sidebar-bg));
  }
  .row:hover {
    background: var(--grey-150);
    --avatar-ring: var(--grey-150);
  }
  .row.selected {
    background: var(--selected-bg);
    --avatar-ring: var(--selected-bg);
  }
  .row:focus-visible {
    outline: 2px solid var(--focus-ring);
    outline-offset: -2px;
  }
  li + li .row {
    margin-top: 1px;
  }
  .avatar-wrap {
    position: relative;
    flex: none;
    display: flex;
  }
  .unread {
    position: absolute;
    top: -4px;
    right: -4px;
    width: 10px;
    height: 10px;
    border-radius: 50%;
    background: #f04444;
    box-shadow: 0 0 0 2px var(--avatar-ring);
  }
  .unread.quiet {
    background: var(--grey-400);
  }
  .text {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 3px;
  }
  .line1,
  .line2 {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
  }
  .name {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 13.5px;
    font-weight: 500;
  }
  .pin {
    flex: none;
    color: var(--text-3);
  }
  .when {
    flex: none;
    margin-left: auto;
    max-width: 45%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--text-3);
    font-size: 11px;
    font-variant-numeric: tabular-nums;
  }
  .sub {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--text-3);
    font-size: 12px;
  }
  .row.offline .name {
    color: var(--text-2);
  }
  .muted {
    flex: none;
    color: var(--grey-400);
  }
  /* "Typing": three dots, while the agent is working. */
  .typing {
    flex: none;
    display: inline-flex;
    align-items: center;
    gap: 2.5px;
    height: 12px;
  }
  .typing i {
    width: 4px;
    height: 4px;
    border-radius: 50%;
    background: var(--green);
    animation: typing 1.2s ease-in-out infinite;
  }
  .typing i:nth-child(2) {
    animation-delay: 0.15s;
  }
  .typing i:nth-child(3) {
    animation-delay: 0.3s;
  }
  @keyframes typing {
    0%,
    60%,
    100% {
      opacity: 0.3;
      transform: translateY(0);
    }
    30% {
      opacity: 1;
      transform: translateY(-2px);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .typing i {
      animation: none;
      opacity: 0.8;
    }
  }
  .more {
    position: absolute;
    right: 6px;
    bottom: 7px;
    display: none;
    width: 22px;
    height: 20px;
    padding: 0;
    border: none;
    border-radius: 5px;
    background: var(--grey-200);
    color: var(--text-2);
    cursor: default;
  }
  .more svg {
    display: block;
    margin: auto;
  }
  .row:hover .more,
  .row.menu-open .more,
  .more:focus-visible {
    display: block;
  }
  .more:hover {
    color: var(--text-1);
  }
  .more:focus-visible {
    outline: 2px solid var(--focus-ring);
  }
  /* The "⋯" button takes the place of the row's right-hand marks while it shows. */
  .row:hover .typing,
  .row:hover .muted,
  .row.menu-open .typing,
  .row.menu-open .muted {
    visibility: hidden;
  }
  .add {
    flex: none;
    color: var(--accent);
    font-size: 11.5px;
  }
  .hint {
    margin: 12px 10px;
    color: var(--text-3);
    font-size: 12px;
    line-height: 1.5;
  }
  .empty {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 10px;
    margin: 12px 10px;
  }
  .empty p {
    margin: 0;
    color: var(--text-3);
    font-size: 12px;
    line-height: 1.5;
  }
  footer {
    position: relative;
    flex: none;
    display: flex;
    gap: 6px;
    padding: 10px 12px;
    border-top: 1px solid var(--border);
  }
  .hosts {
    flex: 1;
    min-width: 0;
    gap: 6px;
    color: var(--text-2);
  }
  .hosts.active {
    background: var(--grey-150);
    color: var(--text-1);
  }
  .trouble {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--amber);
  }
  .outbox-btn {
    position: relative;
    flex: none;
    width: 34px;
    padding: 0;
    color: var(--text-2);
  }
  .outbox-btn.active {
    background: var(--grey-150);
    color: var(--text-1);
  }
  .outbox-btn .count {
    position: absolute;
    top: -6px;
    right: -6px;
    min-width: 16px;
    height: 16px;
    padding: 0 4px;
    border-radius: 8px;
    background: #f04444;
    box-shadow: 0 0 0 2px var(--sidebar-bg);
    color: #fff;
    font-size: 10.5px;
    font-weight: 600;
    line-height: 16px;
    text-align: center;
  }
</style>
