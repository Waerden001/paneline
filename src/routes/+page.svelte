<script lang="ts">
  import { primaryModifier, primaryKey, windows } from "$lib/platform";
  import { onMount } from "svelte";
  import { app, activePane, errText } from "$lib/stores/app.svelte";
  import type { Contact } from "$lib/contacts";
  import Sidebar from "$lib/components/Sidebar.svelte";
  import ContactDialog from "$lib/components/ContactDialog.svelte";
  import ForwardDialog from "$lib/components/ForwardDialog.svelte";
  import Groups from "$lib/components/Groups.svelte";
  import Avatar from "$lib/components/Avatar.svelte";
  import TerminalView from "$lib/components/TerminalView.svelte";
  import Composer from "$lib/components/Composer.svelte";
  let dialog = $state<"contact" | "groups" | null>(null);
  let editing = $state<Contact | null>(null);
  let sidebar: Sidebar;
  let loaded = $state(false);
  const shown = $derived(app.shown);
  const friend = $derived(app.selected);
  const broken = $derived(
    shown?.status === "error" ||
      shown?.status === "disconnected" ||
      (shown?.status === "connected" &&
        shown.windows.length > 0 &&
        !activePane(shown)),
  );
  onMount(() => {
    void app
      .init()
      .catch((e) => (app.bookError = errText(e)))
      .finally(() => (loaded = true));
  });
  function edit(f: Contact | null = null) {
    editing = f;
    dialog = "contact";
  }
  function onkeydown(e: KeyboardEvent) {
    if (
      e.isComposing ||
      e.keyCode === 229 ||
      dialog ||
      app.reviewOpen ||
      document.querySelector("dialog[open]")
    )
      return;
    if (
      e.ctrlKey &&
      !e.metaKey &&
      !e.altKey &&
      e.code === "Backquote" &&
      shown
    ) {
      e.preventDefault();
      if (!e.repeat) app.toggleRaw();
      return;
    }
    if (!primaryModifier(e) || (windows && app.raw)) return;
    const k = e.key.toLowerCase();
    if (["+", "=", "-", "0"].includes(k)) {
      e.preventDefault();
      app.bumpFontSize(k === "0" ? 0 : k === "-" ? -1 : 1);
      return;
    }
    if (k === "n" && !app.bookError) {
      e.preventDefault();
      edit();
    }
    if (k === "f") {
      e.preventDefault();
      sidebar.focus();
    }
    if (!shown) return;
    if (k === "k") {
      e.preventDefault();
      if (app.raw) app.toggleRaw();
      else app.focusComposer();
    }
    if (k === "j") {
      e.preventDefault();
      app.startReview(shown);
    }
  }
</script>

<svelte:window onkeydowncapture={onkeydown} />
<div class="app">
  <Sidebar
    bind:this={sidebar}
    onadd={() => edit()}
    ongroups={() => (dialog = "groups")}
    onedit={edit}
  />
  <main>
    {#if friend}
      <header>
        <Avatar name={friend.name} avatar={friend.avatar} size={31} />
        <h1>{friend.name}</h1>
        <span
          class="state"
          class:online={shown?.status === "connected" && !broken}
        >
          {broken
            ? "连接异常"
            : shown?.status === "connected"
              ? "已连接"
              : shown
                ? "连接中"
                : "未连接"}
        </span>
        <div class="spacer"></div>
        <button
          class="quiet"
          onclick={() => {
            if (friend) {
              friend.pin = friend.pin ? 0 : Date.now();
              app.saveBook();
            }
          }}
        >
          {friend.pin ? "取消置顶" : "置顶"}
        </button>
        <button
          class="quiet more"
          aria-label="好友详情"
          title="好友详情"
          onclick={() => edit(friend)}
        >
          •••
        </button>
      </header>
    {/if}
    {#if app.bookError || app.saveError}
      <div class="banner danger" role="alert">
        {app.bookError || app.saveError}
        {#if app.saveError}<button class="btn" onclick={() => app.saveBook()}>
            重试
          </button>{/if}
      </div>
    {/if}
    {#if app.notice}<div class="banner" role="status">
        {app.notice}<button class="quiet" onclick={() => (app.notice = null)}>
          ✕
        </button>
      </div>{/if}
    {#if shown && friend}
      {#if broken}
        <div class="empty">
          <h2>暂时无法连接 {friend.name}</h2>
          <p>{shown.message || "原窗格已关闭，请在好友详情中重新绑定。"}</p>
          <div>
            <button class="btn" onclick={() => edit(friend)}>好友详情</button>
            <button
              class="btn primary"
              onclick={() => app.reconnect(shown.uid)}
            >
              重新连接
            </button>
          </div>
        </div>
      {:else}
        {#if shown.status === "reconnecting"}<div class="banner">
            正在重连，原会话和草稿已保留
          </div>{/if}
        {#key shown.uid}<TerminalView conn={shown} />{/key}
      {/if}
      {#key shown.uid}<Composer conn={shown} />{/key}
    {:else if loaded && !app.bookError}
      <div class="empty">
        <div class="mark" aria-hidden="true">
          <svg
            width="33"
            height="33"
            viewBox="0 0 32 32"
            stroke="currentColor"
            stroke-width="2"
            fill="none"
            stroke-linejoin="round"
            stroke-linecap="round"
          >
            <path d="M5 5h22v17H15l-7 5v-5H5Z" /><path
              d="m10 10 4 4-4 4m7-1h5"
            />
          </svg>
        </div>
        <h2>{friend ? "找不到连接配置" : "PaneLine"}</h2>
        <p>
          {friend
            ? "请检查这位好友的机器和会话。"
            : "从本机或 SSH 主机加入已有的 tmux 会话，也可以创建一位新好友。"}
        </p>
        <button class="btn primary" onclick={() => edit(friend ?? null)}>
          {friend ? "好友详情" : "添加好友　" + primaryKey + "N"}
        </button>
      </div>
    {/if}
  </main>
</div>
{#if dialog === "contact"}<ContactDialog
    {editing}
    close={() => (dialog = null)}
  />{/if}
{#if dialog === "groups"}<Groups close={() => (dialog = null)} />{/if}
{#if app.reviewOpen && friend}<ForwardDialog source={friend} />{/if}

<style>
  .app {
    display: flex;
    height: 100vh;
  }
  main {
    flex: 1;
    min-height: 0;
    min-width: 0;
    display: flex;
    flex-direction: column;
    background: var(--surface);
  }
  header,
  .banner {
    display: flex;
    flex: none;
    align-items: center;
    gap: 10px;
    padding: 14px 19px;
    border-bottom: 1px solid var(--border);
  }
  .banner {
    padding: 8px 15px;
    justify-content: space-between;
    overflow-wrap: anywhere;
    white-space: pre-wrap;
    user-select: text;
    max-height: 125px;
    overflow: auto;
    background: var(--surface-2);
  }
  .spacer {
    flex: 1;
  }
  h1,
  h2 {
    margin: 0;
    font-size: 16px;
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .state {
    font-size: 12px;
    color: var(--text-2);
    white-space: nowrap;
  }
  .online:before {
    content: "";
    display: inline-block;
    width: 6px;
    height: 6px;
    border-radius: 100%;
    background: var(--green);
    margin-right: 5px;
    vertical-align: 2px;
  }
  .more {
    letter-spacing: 2px;
  }
  .empty {
    display: flex;
    flex: 1;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 12px;
    padding: 22px;
    text-align: center;
    overflow: auto;
  }
  .mark {
    display: grid;
    place-items: center;
    width: 62px;
    height: 62px;
    border-radius: 17px;
    background: var(--accent);
    color: white;
  }
  .empty p {
    max-width: 390px;
    color: var(--text-2);
    line-height: 1.7;
    margin: 0 0 6px;
    word-break: break-word;
    user-select: text;
    white-space: pre-wrap;
  }
  .empty button {
    height: 33px;
  }
</style>
