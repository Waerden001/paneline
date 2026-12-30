<script lang="ts">
  import { primaryKey } from "$lib/platform";
  import { app } from "$lib/stores/app.svelte";
  import { matches, order, type Contact } from "$lib/contacts";
  import { mockMode } from "$lib/backend";
  import AppearancePicker from "./AppearancePicker.svelte";
  import Avatar from "./Avatar.svelte";
  let {
    onadd,
    ongroups,
    onedit,
  }: { onadd: () => void; ongroups: () => void; onedit: (f: Contact) => void } =
    $props();
  let query = $state("");
  let filter = $state("");
  let search: HTMLInputElement;
  export function focus() {
    search.focus();
    search.select();
  }
  const displayed = $derived(
    app.book.friends
      .filter(
        (f) =>
          (!filter ||
            (filter.startsWith("host:")
              ? f.hostId === filter.slice(5)
              : f.groups.includes(filter.slice(2)))) &&
          matches(f, app.host(f.hostId)?.name ?? "", query),
      )
      .sort(order),
  );
  $effect(() => {
    if (filter.startsWith("g:") && !app.book.groups.includes(filter.slice(2)))
      filter = "";
  });
  function time(value: number) {
    if (!value) return "";
    const d = new Date(value);
    return d.toDateString() === new Date().toDateString()
      ? d.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })
      : d.toLocaleDateString("zh-CN", { month: "numeric", day: "numeric" });
  }
  function summary(f: Contact) {
    const c = app.connection(f.id);
    if (c && app.connAttention(c) === "bell") return "需要查看";
    if (c?.status === "error") return "连接失败";
    if (c?.status === "reconnecting") return "正在重连…";
    const drafted = app.letters.filter(
      (l) => l.from === f.id && l.status !== "sent",
    ).length;
    if (drafted) return drafted + " 份转交文稿";
    if (app.draft(f.id)) return "草稿 · " + app.draft(f.id);
    if (query.trim()) return app.host(f.hostId)?.name + " · " + f.peer.session;
    if (c && app.connAttention(c) === "output") return "有新输出";
    if (c?.history.length) return "我 · " + c.history[c.history.length - 1];
    if (c?.status === "connecting") return "连接中…";
    return c?.status === "connected" ? "已连接" : "未连接";
  }
</script>

<aside aria-label="好友列表">
  <header>
    <label class="search">
      <svg
        width="16"
        height="16"
        viewBox="0 0 20 20"
        fill="none"
        stroke="currentColor"
        stroke-width="1.6"
        aria-hidden="true"
      >
        <circle cx="8" cy="8" r="6" /><path d="m12.5 12.5 5 5" />
      </svg>
      <input
        bind:this={search}
        type="search"
        placeholder="搜索好友、机器、分组"
        aria-label="搜索好友"
        bind:value={query}
        onkeydown={(e) => {
          if (e.key === "Enter" && !e.isComposing && displayed[0])
            void app.select(displayed[0]);
        }}
      />
    </label>
    <button
      class="add"
      title={"添加好友 (" + primaryKey + "N)"}
      aria-label="添加好友"
      onclick={onadd}
      disabled={!!app.bookError}
    >
      ＋
    </button>
  </header>
  <div class="filters">
    <select aria-label="筛选好友" bind:value={filter}>
      <option value="">全部好友</option>
      {#if app.book.groups.length}<optgroup label="分组">
          {#each app.book.groups as group}<option value={"g:" + group}>
              {group}
            </option>{/each}
        </optgroup>{/if}
      <optgroup label="机器">
        {#each app.hosts.filter( (h) => app.book.friends.some((f) => f.hostId === h.id) ) as host}<option
            value={"host:" + host.id}
          >
            {host.name}
          </option>{/each}
      </optgroup>
    </select>
    <span>{displayed.length} 位</span>
  </div>
  <div class="friends">
    {#each displayed as f (f.id)}
      {@const c = app.connection(f.id)}
      {@const alert = c && app.connAttention(c)}
      <button
        class="friend"
        class:selected={app.book.selected === f.id}
        aria-current={app.book.selected === f.id ? "true" : undefined}
        onclick={() => app.select(f)}
        oncontextmenu={(e) => {
          e.preventDefault();
          onedit(f);
        }}
      >
        <span class="face">
          <Avatar name={f.name} avatar={f.avatar} />{#if alert}<i
              class:bell={alert === "bell"}
            ></i>{/if}
        </span>
        <span class="body">
          <span class="top">
            <strong>{f.name}</strong>
            {#if f.pin}<svg
                aria-label="已置顶"
                width="13"
                height="13"
                viewBox="0 0 16 16"
                fill="currentColor"
              >
                <path d="M4 1h8v1L11 3v4l2 2v1H9l-1 5-1-5H3V9l2-2V3L4 2Z" />
              </svg>{/if}
            <small>{time(f.recent)}</small>
          </span>
          <span class="note" class:attention={alert === "bell"}>
            {f.muted ? "静音 · " : ""}{summary(f)}
          </span>
        </span>
      </button>
    {:else}
      <div class="empty">
        {app.book.friends.length ? "没有匹配的好友" : "点 + 加入已有会话"}
      </div>
    {/each}
  </div>
  <footer>
    <button class="quiet" onclick={ongroups} disabled={!!app.bookError}>
      管理分组
    </button>
    <span>
      {mockMode
        ? "模拟会话"
        : app.conns.filter((c) => c.status === "connected").length + " 已连接"}
    </span>
    <AppearancePicker />
  </footer>
</aside>

<style>
  aside {
    position: relative;
    display: flex;
    flex-direction: column;
    width: clamp(246px, 24vw, 322px);
    flex: none;
    background: var(--sidebar-bg);
    border-right: 1px solid var(--border);
    min-height: 0;
  }
  header,
  footer,
  .filters,
  .top,
  .search,
  .friend {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  header {
    padding: 17px 14px 7px;
  }
  .search,
  .add {
    border: none;
    background: var(--grey-150);
    border-radius: 7px;
    color: var(--text-2);
    height: 33px;
  }
  .search {
    padding: 0 10px;
    flex: 1;
    min-width: 0;
  }
  .search:focus-within {
    box-shadow: 0 0 0 2px var(--focus-ring);
  }
  input {
    border: none;
    background: none;
    color: var(--text-1);
    font: inherit;
    min-width: 0;
    outline: none;
    flex: 1;
  }
  .add {
    width: 33px;
    font-size: 21px;
    line-height: 1;
  }
  .filters,
  footer {
    justify-content: space-between;
    color: var(--text-2);
    font-size: 12px;
  }
  .filters {
    padding: 4px 15px 9px;
  }
  select {
    background: transparent;
    color: inherit;
    font: inherit;
    border: 0;
    max-width: 75%;
    padding: 4px 0;
  }
  .friends {
    flex: 1;
    min-height: 0;
    overflow: auto;
  }
  .friend {
    width: 100%;
    text-align: left;
    background: none;
    border: 0;
    padding: 12px 15px;
    gap: 12px;
    color: var(--text-1);
  }
  .friend:hover,
  .add:hover {
    background: var(--grey-150);
  }
  .friend.selected {
    background: var(--selected-bg);
  }
  .face {
    position: relative;
  }
  .face i {
    position: absolute;
    width: 11px;
    height: 11px;
    border: 1px solid var(--sidebar-bg);
    border-radius: 50%;
    background: var(--grey-400);
    top: -3px;
    right: -3px;
  }
  .face i.bell {
    background: var(--red);
  }
  .body,
  .note,
  strong {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .body {
    flex: 1;
  }
  .top {
    gap: 5px;
  }
  strong {
    font-weight: 550;
    font-size: 14px;
  }
  small {
    font-size: 11px;
    margin-left: auto;
  }
  svg,
  small,
  .note {
    color: var(--text-2);
    flex: none;
  }
  .note {
    display: block;
    margin-top: 4px;
    font-size: 12px;
    opacity: 0.85;
  }
  .attention {
    color: var(--red);
    opacity: 1;
  }
  .empty {
    padding: 30px 14px;
    color: var(--text-2);
    text-align: center;
  }
  footer {
    padding: 12px 15px;
    border-top: 1px solid var(--border);
  }
</style>
