<script lang="ts">
  // The bar above a chat: who you are talking to, what it is doing, where it lives.
  import type { Friend } from "$lib/api";
  import { app } from "$lib/stores/app.svelte";
  import { shortPath } from "$lib/friends";
  import Avatar from "./Avatar.svelte";

  let { friend }: { friend: Friend } = $props();

  const agent = $derived(app.agentOf(friend));
  const status = $derived(app.statusOf(friend));
  const groups = $derived(app.groupsOf(friend.id));

  function menu(e: MouseEvent) {
    const closed = app.friendMenuClosed;
    if (closed?.id === friend.id && performance.now() - closed.at < 400) return;
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    app.friendMenu = { id: friend.id, x: r.right - 170, y: r.bottom + 4 };
  }
</script>

<header class="head">
  <Avatar
    name={friend.name}
    emoji={friend.avatar}
    command={agent?.command ?? ""}
    size={32}
    dim={status === "offline"}
  />
  <div class="who">
    <div class="line1">
      <h1 title={friend.name}>{friend.name}</h1>
      {#if status === "working"}
        <span class="status working">
          <span class="typing" aria-hidden="true"><i></i><i></i><i></i></span>
          工作中
        </span>
      {:else if status === "offline"}
        <span class="status offline">离线</span>
      {:else}
        <span class="status waiting">等待你</span>
      {/if}
      {#if friend.pinned}<span class="mark">置顶</span>{/if}
      {#if friend.muted}<span class="mark">免打扰</span>{/if}
    </div>
    <div class="line2">
      <span class="host">{app.hostName(friend.hostId)}</span>
      {#if agent}
        <span class="dot">·</span>
        <span class="cwd mono" title={agent.cwd}>{shortPath(agent.cwd)}</span>
      {/if}
      {#if friend.name !== friend.key}
        <span class="dot">·</span>
        <span class="mono" title="tmux 会话（组）名">{friend.key}</span>
      {/if}
      {#each groups as g (g.id)}
        <button
          type="button"
          class="group"
          title={`群组 ${g.name}：在好友列表中查看`}
          onclick={() => (app.filter = { kind: "group", id: g.id })}
        >
          {g.name}
        </button>
      {/each}
    </div>
  </div>
  <button
    type="button"
    class="more"
    title="更多操作"
    aria-label={`${friend.name} 的更多操作`}
    aria-haspopup="menu"
    onmousedown={(e) => e.preventDefault()}
    onclick={menu}
  >
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="3" cy="8" r="1.4" fill="currentColor" />
      <circle cx="8" cy="8" r="1.4" fill="currentColor" />
      <circle cx="13" cy="8" r="1.4" fill="currentColor" />
    </svg>
  </button>
</header>

<style>
  .head {
    flex: none;
    display: flex;
    align-items: center;
    gap: 10px;
    height: 52px;
    padding: 0 12px 0 16px;
    border-bottom: 1px solid var(--border);
    background: var(--surface);
    --avatar-ring: var(--surface);
  }
  .who {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .line1,
  .line2 {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }
  h1 {
    margin: 0;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 14.5px;
    font-weight: 600;
    letter-spacing: -0.01em;
  }
  .status {
    flex: none;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: 11.5px;
  }
  .status.working {
    color: #17733d;
  }
  .status.waiting {
    color: var(--text-3);
  }
  .status.offline {
    color: var(--text-3);
  }
  .typing {
    display: inline-flex;
    align-items: center;
    gap: 2.5px;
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
  .mark {
    flex: none;
    padding: 0 5px;
    border-radius: 4px;
    background: var(--grey-150);
    color: var(--text-3);
    font-size: 10.5px;
    line-height: 15px;
  }
  .line2 {
    gap: 5px;
    color: var(--text-3);
    font-size: 11.5px;
    white-space: nowrap;
  }
  .host {
    flex: none;
  }
  .cwd {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .line2 .mono {
    font-size: 11px;
  }
  .dot {
    flex: none;
    opacity: 0.6;
  }
  .group {
    flex: none;
    height: 16px;
    margin-left: 2px;
    padding: 0 6px;
    border: 1px solid var(--border);
    border-radius: 8px;
    background: var(--surface);
    color: var(--text-2);
    font-size: 10.5px;
    line-height: 14px;
    cursor: default;
  }
  .group:hover {
    border-color: var(--accent);
    color: var(--accent);
  }
  .more {
    flex: none;
    display: grid;
    place-items: center;
    width: 28px;
    height: 28px;
    padding: 0;
    border: none;
    border-radius: 7px;
    background: transparent;
    color: var(--text-2);
    cursor: default;
  }
  .more:hover {
    background: var(--grey-150);
    color: var(--text-1);
  }
  .more:focus-visible {
    outline: 2px solid var(--focus-ring);
  }
</style>
