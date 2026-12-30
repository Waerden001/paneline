<script lang="ts">
  // The main area for a friend without a chat connection: its host can't be reached, its
  // session is gone, or the connection was dismissed.
  import type { Friend } from "$lib/api";
  import { api } from "$lib/backend";
  import { app } from "$lib/stores/app.svelte";
  import ErrorView from "./ErrorView.svelte";

  let { friend }: { friend: Friend } = $props();

  const host = $derived(app.host(friend.hostId));
  const hostName = $derived(app.hostName(friend.hostId));
  const link = $derived(app.rosters[friend.hostId]);
  const agent = $derived(app.agentOf(friend));

  function retry() {
    api.refreshRoster(friend.hostId).catch(() => {});
  }
</script>

<div class="page">
  <div class="card">
    {#if !host}
      <h2>找不到这位好友的主机</h2>
      <p>
        主机 “{friend.hostId}” 已不在主机列表里（可能从 ~/.ssh/config
        或已保存的连接中删掉了）。会话本身不受影响；把主机加回来，或删除这位好友。
      </p>
      <div class="row">
        <button
          type="button"
          class="btn"
          onclick={() => (app.dialog = { kind: "remove", friendId: friend.id })}
        >
          删除好友…
        </button>
        <button
          type="button"
          class="btn primary"
          onclick={() => (app.view = { kind: "hosts", hostId: null })}
        >
          管理主机
        </button>
      </div>
    {:else if agent}
      <h2>未连接</h2>
      <p>{friend.name} 的会话还在 {hostName} 上运行。</p>
      <div class="row">
        <button
          type="button"
          class="btn primary"
          onclick={() => app.ensureChat(friend, true)}
        >
          连接
        </button>
      </div>
    {:else if !link || link.status === "connecting"}
      <h2>
        <span class="spinner" aria-hidden="true"></span>正在连接 {hostName}…
      </h2>
      <p>连上主机后，这里会显示 {friend.name} 的聊天。</p>
    {:else if link.status === "error"}
      <h2>无法连接 {hostName}</h2>
      <p>
        {friend.name}
        所在的主机现在连不上。它的会话不受影响；PaneLine 会一直重试，连上后自动恢复。
      </p>
      <ErrorView
        alert={false}
        text={link.message}
        target={host.target}
        hostId={host.id}
      />
      <div class="row">
        <button
          type="button"
          class="btn"
          onclick={() => (app.view = { kind: "hosts", hostId: host.id })}
        >
          查看主机
        </button>
        <button type="button" class="btn primary" onclick={retry}>
          立即重试
        </button>
      </div>
    {:else}
      <h2>会话已结束</h2>
      <p>
        {hostName} 上已经没有会话 “{friend.key}”。它可能被结束了，或者主机重启过。
        同名会话重新出现时，这位好友会自动恢复。
      </p>
      <div class="row">
        <button
          type="button"
          class="btn"
          onclick={() => (app.dialog = { kind: "remove", friendId: friend.id })}
        >
          删除好友…
        </button>
        <button type="button" class="btn" onclick={retry}>刷新</button>
      </div>
    {/if}
  </div>
</div>

<style>
  .page {
    flex: 1;
    min-height: 0;
    overflow: auto;
    display: flex;
    align-items: flex-start;
    justify-content: center;
    padding: 64px 32px 32px;
  }
  .card {
    width: 100%;
    max-width: 520px;
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  h2 {
    display: flex;
    align-items: center;
    gap: 10px;
    margin: 0;
    font-size: 15px;
    font-weight: 600;
  }
  p {
    margin: 0;
    color: var(--text-2);
    line-height: 1.55;
  }
  .row {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    margin-top: 4px;
  }
  .spinner {
    flex: none;
    width: 13px;
    height: 13px;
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
