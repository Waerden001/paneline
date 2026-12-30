<script lang="ts">
  // Host management: the list of hosts (ssh config, saved connections, this machine) on the
  // left, one host's details and tmux sessions on the right. Friends live on these hosts; the
  // chat list never shows them as such.
  import { t } from "$lib/i18n.svelte";
  import type { HostEntry, LinkStatus } from "$lib/api";
  import { app } from "$lib/stores/app.svelte";
  import ConfirmDialog from "./ConfirmDialog.svelte";
  import ContextMenu, { type MenuItem } from "./ContextMenu.svelte";
  import HostDetails from "./HostDetails.svelte";

  const visibleHosts = $derived(app.hosts.filter((h) => !app.isHidden(h.id)));
  const hiddenHosts = $derived(app.hosts.filter((h) => app.isHidden(h.id)));
  const localHosts = $derived(visibleHosts.filter((h) => h.source === "local"));
  const configHosts = $derived(
    visibleHosts.filter((h) => h.source === "sshConfig"),
  );
  const savedHosts = $derived(visibleHosts.filter((h) => h.source === "saved"));
  const selectedId = $derived(
    app.view.kind === "hosts" ? app.view.hostId : null,
  );
  const host = $derived(app.selectedHost);

  // ---- right-click menu on host rows ----
  let menu = $state<{
    x: number;
    y: number;
    host: HostEntry;
    row: HTMLElement;
  } | null>(null);
  let deleteTarget = $state<HostEntry | null>(null);
  let deleteOpen = $state(false);
  let lastClosed: { id: string; at: number } | null = null;

  function openMenu(e: MouseEvent, h: HostEntry) {
    e.preventDefault();
    const row = e.currentTarget as HTMLElement;
    let { clientX: x, clientY: y } = e;
    if (x === 0 && y === 0) {
      // Context-menu key / Shift+F10: no pointer position.
      const r = row.getBoundingClientRect();
      x = r.left + 24;
      y = r.bottom;
    }
    menu = { x, y, host: h, row };
  }

  /** The row's "⋯" button: the same menu, opened under the button. */
  function openMenuFrom(btn: HTMLElement, h: HostEntry) {
    // A click on "⋯" while its menu is open: the menu already closed on pointerdown.
    if (lastClosed?.id === h.id && performance.now() - lastClosed.at < 400)
      return;
    const r = btn.getBoundingClientRect();
    menu = { x: r.left, y: r.bottom + 2, host: h, row: btn };
  }

  function closeMenu(restoreFocus: boolean) {
    const row = menu?.row;
    if (menu) lastClosed = { id: menu.host.id, at: performance.now() };
    menu = null;
    if (restoreFocus) row?.focus();
  }

  function menuItems(h: HostEntry): MenuItem[] {
    const hidden = app.isHidden(h.id);
    const items: MenuItem[] = [
      {
        label: t("添加这台主机上的会话…", "Add sessions from this host…"),
        onselect: () => (app.dialog = { kind: "addFriends", hostId: h.id }),
      },
      {
        label: hidden
          ? t("取消隐藏", "Unhide host")
          : t("隐藏主机", "Hide host"),
        onselect: () => void app.setHidden(h.id, !hidden),
      },
    ];
    if (h.source === "saved")
      items.push({
        label: t("删除连接…", "Delete connection…"),
        destructive: true,
        onselect: () => {
          deleteTarget = h;
          deleteOpen = true;
        },
      });
    return items;
  }

  function selectHost(h: HostEntry) {
    app.view = { kind: "hosts", hostId: h.id };
  }

  function describe(h: HostEntry): string {
    const tg = h.target;
    if (tg.kind === "alias") return tg.alias;
    if (tg.kind === "local") return t("这台电脑", "this computer");
    return `${tg.user ? tg.user + "@" : ""}${tg.host}${tg.port ? ":" + tg.port : ""}`;
  }

  /** The host link's state, for the dot on its row; undefined = not watched. */
  function linkOf(h: HostEntry): LinkStatus | undefined {
    return app.isWatched(h.id)
      ? (app.rosters[h.id]?.status ?? "connecting")
      : undefined;
  }
  const LINK_TEXT = $derived<Record<LinkStatus, string>>({
    connected: t(
      "已连接：PaneLine 在监视这台主机上的会话",
      "Connected: PaneLine is watching the sessions on this host",
    ),
    connecting: t("正在连接", "Connecting"),
    error: t("连接不上（会一直重试）", "Can’t be reached (it keeps retrying)"),
  });
  const friendCount = (h: HostEntry) =>
    app.book.friends.filter((f) => f.hostId === h.id).length;
</script>

{#snippet hostRow(h: HostEntry, hidden: boolean)}
  {@const link = linkOf(h)}
  {@const n = friendCount(h)}
  <li>
    <div
      class="item"
      class:selected={selectedId === h.id}
      class:dimmed={hidden}
      class:menu-open={menu?.host.id === h.id}
      role="button"
      tabindex="0"
      title={h.source === "saved" ? `${h.name} — ${describe(h)}` : h.name}
      onclick={() => selectHost(h)}
      oncontextmenu={(e) => openMenu(e, h)}
      onkeydown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          selectHost(h);
        }
      }}
    >
      {#if h.source === "saved"}
        <span class="badge saved" aria-hidden="true">★</span>
      {:else if h.source === "local"}
        <span class="badge local" aria-hidden="true">⌂</span>
      {:else}
        <span class="badge ssh" aria-hidden="true">&gt;_</span>
      {/if}
      <span class="name">{h.name}</span>
      {#if n > 0}
        <span
          class="count"
          title={t(`${n} 个好友`, `${n} ${n === 1 ? "friend" : "friends"}`)}
        >
          {n}
        </span>
      {/if}
      {#if link}
        <span
          class="link {link}"
          role="img"
          title={LINK_TEXT[link]}
          aria-label={LINK_TEXT[link]}
        ></span>
      {/if}
      <button
        type="button"
        class="icon-btn more hover-only"
        title={t("更多操作", "More")}
        aria-label={t(`${h.name} 的更多操作`, `More for ${h.name}`)}
        aria-haspopup="menu"
        aria-expanded={menu?.host.id === h.id}
        onclick={(e) => {
          e.stopPropagation();
          openMenuFrom(e.currentTarget, h);
        }}
        onkeydown={(e) => e.stopPropagation()}
      >
        <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
          <circle cx="3.5" cy="8" r="1.3" fill="currentColor" />
          <circle cx="8" cy="8" r="1.3" fill="currentColor" />
          <circle cx="12.5" cy="8" r="1.3" fill="currentColor" />
        </svg>
      </button>
    </div>
  </li>
{/snippet}

<div class="hosts-page">
  <nav class="hostlist" aria-label={t("主机", "Hosts")}>
    <div class="section-head">
      <h2>{t("主机", "Hosts")}</h2>
      <button
        type="button"
        class="icon-btn add"
        title={t("新建连接", "New connection")}
        aria-label={t("新建连接", "New connection")}
        onclick={() => (app.dialog = { kind: "newConnection" })}
      >
        +
      </button>
    </div>

    <div class="scroll">
      {#if app.hostsError}
        <p class="error">{app.hostsError}</p>
      {/if}

      {#if localHosts.length > 0}
        <ul>
          {#each localHosts as h (h.id)}{@render hostRow(h, false)}{/each}
        </ul>
      {/if}

      {#if configHosts.length > 0}
        <h3>~/.ssh/config</h3>
        <ul>
          {#each configHosts as h (h.id)}{@render hostRow(h, false)}{/each}
        </ul>
      {/if}

      {#if savedHosts.length > 0}
        <h3>{t("已保存", "Saved")}</h3>
        <ul>
          {#each savedHosts as h (h.id)}{@render hostRow(h, false)}{/each}
        </ul>
      {/if}

      {#if hiddenHosts.length > 0}
        <button
          type="button"
          class="group-toggle"
          aria-expanded={app.hiddenOpen}
          title={app.hiddenOpen
            ? t("收起已隐藏的主机", "Collapse hidden hosts")
            : t("显示已隐藏的主机", "Show hidden hosts")}
          onclick={() => (app.hiddenOpen = !app.hiddenOpen)}
        >
          <svg
            class="chev"
            class:open={app.hiddenOpen}
            width="10"
            height="10"
            viewBox="0 0 10 10"
            aria-hidden="true"
          >
            <path
              d="M3.5 2l3 3-3 3"
              fill="none"
              stroke="currentColor"
              stroke-width="1.4"
              stroke-linecap="round"
              stroke-linejoin="round"
            />
          </svg>
          {t(
            `已隐藏（${hiddenHosts.length}）`,
            `Hidden (${hiddenHosts.length})`,
          )}
        </button>
        {#if app.hiddenOpen}
          <ul class="hidden-list">
            {#each hiddenHosts as h (h.id)}{@render hostRow(h, true)}{/each}
          </ul>
        {/if}
      {/if}

      {#if app.hostsLoaded && app.hosts.length === 0 && !app.hostsError}
        <p class="hint">
          {t(
            "还没有主机。~/.ssh/config 里的主机会出现在这里；其他主机用“新建连接”添加。",
            "No hosts yet. Hosts from ~/.ssh/config show up here; add others with “New connection”.",
          )}
        </p>
      {/if}
    </div>

    <div class="foot">
      <button
        type="button"
        class="btn new"
        onclick={() => (app.dialog = { kind: "newConnection" })}
      >
        {t("新建连接", "New connection")}
      </button>
    </div>
  </nav>

  <div class="detail">
    {#if host}
      <HostDetails {host} />
    {:else}
      <div class="pick">
        <h1>
          {app.hosts.length
            ? t("选择一台主机", "Pick a host")
            : t("添加第一台主机", "Add your first host")}
        </h1>
        <p>
          {t(
            "好友（agent）运行在这些主机的 tmux 会话里。在这里测试连接、查看每台主机上的会话；已连通的主机会被持续监视，它上面的会话可以随时加为好友。",
            "Your friends (agents) run in tmux sessions on these hosts. Test a connection here and look at the sessions on each host; a host that works is watched from then on, and its sessions can be added as friends at any time.",
          )}
        </p>
      </div>
    {/if}
  </div>
</div>

{#if menu}
  <ContextMenu
    x={menu.x}
    y={menu.y}
    items={menuItems(menu.host)}
    onclose={closeMenu}
  />
{/if}

<ConfirmDialog
  bind:open={deleteOpen}
  title={t(
    `删除 “${deleteTarget?.name ?? ""}”？`,
    `Delete “${deleteTarget?.name ?? ""}”?`,
  )}
  message={t(
    "只是把这条已保存的连接从 PaneLine 里删掉。主机上什么都不会变，它的 tmux 会话照常运行。",
    "The saved connection is removed from PaneLine. Nothing changes on the host, and its tmux sessions keep running.",
  )}
  confirmLabel={t("删除", "Delete")}
  cancelLabel={t("取消", "Cancel")}
  destructive
  onconfirm={() => deleteTarget && app.deleteHost(deleteTarget.id)}
/>

<style>
  .hosts-page {
    flex: 1;
    min-height: 0;
    display: flex;
  }
  .hostlist {
    width: 220px;
    flex: none;
    display: flex;
    flex-direction: column;
    min-height: 0;
    border-right: 1px solid var(--border);
    background: var(--surface-2);
  }
  .detail {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    min-height: 0;
  }
  .scroll {
    flex: 1;
    overflow-y: auto;
    padding: 0 8px 8px;
  }
  .section-head {
    flex: none;
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 12px 12px 6px 8px;
  }
  h2 {
    margin: 0;
    padding: 0 8px;
    font-size: 13px;
    font-weight: 600;
  }
  h3 {
    margin: 8px 0 2px;
    padding: 0 8px;
    font-size: 11px;
    font-weight: 500;
    color: var(--text-3);
  }
  ul {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  .item {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    height: 28px;
    padding: 0 6px 0 8px;
    border: none;
    border-radius: 6px;
    background: transparent;
    color: var(--text-1);
    font: inherit;
    font-size: 13px;
    text-align: left;
    cursor: default;
    user-select: none;
  }
  .item:hover {
    background: var(--grey-150);
  }
  .item.selected {
    background: var(--selected-bg);
  }
  .item:focus-visible {
    outline: 2px solid var(--focus-ring);
    outline-offset: -2px;
  }
  .name {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .count {
    flex: none;
    padding: 0 5px;
    border-radius: 8px;
    background: var(--grey-150);
    color: var(--text-2);
    font-size: 10.5px;
    line-height: 15px;
  }
  .item.selected .count,
  .item:hover .count {
    background: var(--grey-200);
  }
  /* The host link: green = watched and reachable, amber = connecting, red = unreachable. */
  .link {
    flex: none;
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--grey-400);
  }
  .link.connected {
    background: var(--green);
  }
  .link.connecting {
    background: var(--amber);
    animation: pulse 1.2s ease-in-out infinite;
  }
  .link.error {
    background: var(--red);
  }
  @keyframes pulse {
    50% {
      opacity: 0.35;
    }
  }
  /* Host-kind badges: same rounded tile, different glyph and colour. */
  .badge {
    flex: none;
    display: grid;
    place-items: center;
    box-sizing: border-box;
    width: 18px;
    height: 18px;
    border: 1px solid;
    border-radius: 5px;
    font-family: var(--mono);
    font-weight: 600;
    line-height: 1;
    letter-spacing: -0.02em;
  }
  /* A tiny copy of the app icon: its blue gradient, prompt in the top-left. */
  .badge.ssh {
    place-items: start;
    padding: 2px 0 0 2.5px;
    border-color: #2a5bd0;
    background: linear-gradient(150deg, #4e8dff 0%, #3065e1 100%);
    box-shadow: inset 0 0.5px 0 rgba(255, 255, 255, 0.3);
    color: #ffffff;
    text-shadow: 0 0.5px 0 rgba(16, 40, 110, 0.35);
    font-size: 8px;
    letter-spacing: -0.06em;
  }
  .badge.saved {
    border-color: color-mix(in srgb, var(--accent) 40%, var(--border));
    background: color-mix(in srgb, var(--accent) 8%, var(--surface));
    color: var(--accent);
    font-family: var(--font);
    font-size: 11px;
  }
  .badge.local {
    border-color: var(--border-strong);
    background: var(--grey-100);
    color: var(--text-2);
    font-family: var(--font);
    font-size: 12px;
  }
  .item :global(.hover-only) {
    display: none;
  }
  .item:hover :global(.hover-only),
  .item:focus-within :global(.hover-only),
  .item.menu-open :global(.hover-only),
  .item :global(.hover-only:focus-visible) {
    display: block;
  }
  .icon-btn {
    flex: none;
    border: none;
    background: transparent;
    color: var(--text-3);
    border-radius: 5px;
    width: 20px;
    height: 20px;
    font-size: 12px;
    line-height: 20px;
    padding: 0;
    cursor: default;
  }
  .icon-btn:focus-visible {
    outline: 2px solid var(--focus-ring);
    outline-offset: -1px;
  }
  .icon-btn:hover {
    background: var(--grey-200);
    color: var(--text-1);
  }
  .icon-btn svg {
    display: block;
    margin: auto;
  }
  .icon-btn.more[aria-expanded="true"] {
    background: var(--grey-200);
    color: var(--text-1);
  }
  .item.dimmed .badge,
  .item.dimmed .name {
    opacity: 0.5;
  }
  .group-toggle {
    display: flex;
    align-items: center;
    gap: 4px;
    width: 100%;
    margin: 10px 0 2px;
    padding: 3px 8px;
    border: none;
    border-radius: 5px;
    background: transparent;
    color: var(--text-3);
    font-size: 11px;
    font-weight: 500;
    text-align: left;
    cursor: default;
  }
  .group-toggle:hover {
    color: var(--text-2);
    background: var(--grey-150);
  }
  .group-toggle:focus-visible {
    outline: 2px solid var(--focus-ring);
    outline-offset: -2px;
  }
  .chev {
    flex: none;
    transition: transform 120ms ease;
  }
  .chev.open {
    transform: rotate(90deg);
  }
  .icon-btn.add {
    font-size: 16px;
  }
  .error {
    margin: 4px 8px;
    color: var(--red);
    font-size: 12px;
  }
  .hint {
    margin: 4px 8px;
    color: var(--text-3);
    font-size: 12px;
    line-height: 1.45;
  }
  .foot {
    flex: none;
    display: flex;
    padding: 10px 12px;
    border-top: 1px solid var(--border);
  }
  .new {
    flex: 1;
    min-width: 0;
  }
  .pick {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 8px;
    padding: 32px;
    text-align: center;
  }
  .pick h1 {
    margin: 0;
    font-size: 16px;
    font-weight: 600;
  }
  .pick p {
    max-width: 380px;
    margin: 0;
    color: var(--text-3);
    line-height: 1.55;
  }
</style>
