<script lang="ts">
  // The main area for a friend without a chat connection: its host can't be reached, its
  // session is gone, or the connection was dismissed.
  import { t } from "$lib/i18n.svelte";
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
      <h2>{t("找不到这位好友的主机", "This friend’s host is gone")}</h2>
      <p>
        {t(
          `主机 “${friend.hostId}” 已不在主机列表里（可能从 ~/.ssh/config 或已保存的连接中删掉了）。会话本身不受影响；把主机加回来，或删除这位好友。`,
          `Host “${friend.hostId}” is no longer in the host list (it may have been removed from ~/.ssh/config or from the saved connections). The session itself is untouched: add the host back, or remove this friend.`,
        )}
      </p>
      <div class="row">
        <button
          type="button"
          class="btn"
          onclick={() => (app.dialog = { kind: "remove", friendId: friend.id })}
        >
          {t("删除好友…", "Remove friend…")}
        </button>
        <button
          type="button"
          class="btn primary"
          onclick={() => (app.view = { kind: "hosts", hostId: null })}
        >
          {t("管理主机", "Manage hosts")}
        </button>
      </div>
    {:else if agent}
      <h2>{t("未连接", "Not connected")}</h2>
      <p>
        {t(
          `${friend.name} 的会话还在 ${hostName} 上运行。`,
          `${friend.name}’s session is still running on ${hostName}.`,
        )}
      </p>
      <div class="row">
        <button
          type="button"
          class="btn primary"
          onclick={() => app.ensureChat(friend, true)}
        >
          {t("连接", "Connect")}
        </button>
      </div>
    {:else if !link || link.status === "connecting"}
      <h2>
        <span class="spinner" aria-hidden="true"></span>{t(
          `正在连接 ${hostName}…`,
          `Connecting to ${hostName}…`,
        )}
      </h2>
      <p>
        {t(
          `连上主机后，这里会显示 ${friend.name} 的聊天。`,
          `${friend.name}’s chat will appear here once the host is reached.`,
        )}
      </p>
    {:else if link.status === "error"}
      <h2>{t(`无法连接 ${hostName}`, `Can’t reach ${hostName}`)}</h2>
      <p>
        {t(
          `${friend.name} 所在的主机现在连不上。它的会话不受影响；PaneLine 会一直重试，连上后自动恢复。`,
          `The host ${friend.name} lives on can’t be reached right now. Its session is unaffected; PaneLine keeps retrying and picks up by itself.`,
        )}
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
          {t("查看主机", "Show host")}
        </button>
        <button type="button" class="btn primary" onclick={retry}>
          {t("立即重试", "Retry now")}
        </button>
      </div>
    {:else}
      <h2>{t("会话已结束", "Session ended")}</h2>
      <p>
        {t(
          `${hostName} 上已经没有会话 “${friend.key}”。它可能被结束了，或者主机重启过。同名会话重新出现时，这位好友会自动恢复。`,
          `There is no session “${friend.key}” on ${hostName} any more. It may have been ended, or the host restarted. If a session of that name comes back, so does this friend.`,
        )}
      </p>
      <div class="row">
        <button
          type="button"
          class="btn"
          onclick={() => (app.dialog = { kind: "remove", friendId: friend.id })}
        >
          {t("删除好友…", "Remove friend…")}
        </button>
        <button type="button" class="btn" onclick={retry}>
          {t("刷新", "Refresh")}
        </button>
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
