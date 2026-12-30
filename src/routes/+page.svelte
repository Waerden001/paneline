<script lang="ts">
  import { t } from "$lib/i18n.svelte";
  import { isMac, isMod, shortcut, shortcutKey } from "$lib/platform";
  import { onMount } from "svelte";
  import { activeWindow, app } from "$lib/stores/app.svelte";
  import { outbox } from "$lib/stores/outbox.svelte";
  import { voice } from "$lib/stores/voice.svelte";
  import VoiceDialog from "$lib/components/VoiceDialog.svelte";
  import ForwardDialog from "$lib/components/ForwardDialog.svelte";
  import OutboxPanel from "$lib/components/OutboxPanel.svelte";
  import ChatList from "$lib/components/ChatList.svelte";
  import ChatHeader from "$lib/components/ChatHeader.svelte";
  import HostsPage from "$lib/components/HostsPage.svelte";
  import OfflineView from "$lib/components/OfflineView.svelte";
  import FriendMenu from "$lib/components/FriendMenu.svelte";
  import FriendDialogs from "$lib/components/FriendDialogs.svelte";
  import AddFriendsDialog from "$lib/components/AddFriendsDialog.svelte";
  import NewAgentDialog from "$lib/components/NewAgentDialog.svelte";
  import GroupDialog from "$lib/components/GroupDialog.svelte";
  import NewConnectionDialog from "$lib/components/NewConnectionDialog.svelte";
  import WindowTabs from "$lib/components/WindowTabs.svelte";
  import TerminalView from "$lib/components/TerminalView.svelte";
  import Composer from "$lib/components/Composer.svelte";
  import ConnectionError from "$lib/components/ConnectionError.svelte";
  import ErrorView from "$lib/components/ErrorView.svelte";

  const friend = $derived(app.shownFriend);
  const shown = $derived(app.shown);
  // The window / pane strip is only worth its row when there is something to switch between.
  const showTabs = $derived(
    !!shown &&
      (shown.windows.length > 1 ||
        (activeWindow(shown)?.panes.length ?? 0) > 1),
  );

  onMount(() => {
    void app.init();
    void outbox.init();
    void voice.init();
  });

  function onkeydown(e: KeyboardEvent) {
    // Shortcuts only with a modifier, never while composing text (IME) or while a modal is up.
    if (e.isComposing || e.keyCode === 229) return;
    if (app.dialog || document.querySelector("dialog[open]")) return;
    // Ctrl+` toggles raw mode (also while the terminal has focus).
    if (
      e.ctrlKey &&
      !e.metaKey &&
      !e.altKey &&
      !e.shiftKey &&
      (e.key === "`" || e.code === "Backquote")
    ) {
      if (!shown) return;
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) app.toggleRaw();
      return;
    }
    // Everything else needs the app's modifier: ⌘ on a Mac, Ctrl+Shift elsewhere (see
    // platform.ts). Keys are read from the physical key, so Shift doesn't change them.
    if (!isMod(e)) return;
    const k = shortcutKey(e);
    // Mod + / − / 0: terminal font size (⌘+ is ⌘⇧= on most Mac layouts, so before the
    // no-Shift rule below).
    if (k === "+" || k === "-" || k === "0") {
      e.preventDefault();
      e.stopPropagation();
      app.bumpFontSize(k === "0" ? 0 : k === "-" ? -1 : 1);
      return;
    }
    if (isMac && e.shiftKey) return;
    if (k === "n") {
      // New friend (a new agent session).
      e.preventDefault();
      e.stopPropagation();
      app.dialog = { kind: "newAgent" };
      return;
    }
    if (k === "k") {
      // Search friends, hosts, groups.
      e.preventDefault();
      e.stopPropagation();
      app.focusSearch();
      return;
    }
    if (!shown) return;
    if (k === "t") {
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) app.newWindow();
    } else if (k === "j") {
      e.preventDefault();
      e.stopPropagation();
      // The input line is hidden in raw mode: bring it back (it takes focus when it appears).
      if (app.raw) app.toggleRaw();
      else app.focusComposer();
    } else if (k === "d") {
      // Voice input: start, or finish and transcribe (the input box is hidden in raw mode).
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat && !app.raw) void voice.toggle();
    } else if (/^[1-9]$/.test(k)) {
      e.preventDefault();
      e.stopPropagation();
      app.selectWindowAt(Number(k) - 1);
    }
  }
</script>

<svelte:window onkeydowncapture={onkeydown} />

<div class="app">
  <ChatList />

  {#snippet notice()}
    {#if app.notice}
      <div class="banner err" role="alert">
        <span class="icon" aria-hidden="true">!</span>
        <span class="msg"><ErrorView inline text={app.notice} /></span>
        <button type="button" class="link" onclick={() => (app.notice = null)}>
          {t("关闭", "Dismiss")}
        </button>
      </div>
    {/if}
  {/snippet}

  <main>
    {#if friend}
      <ChatHeader {friend} />
      {#if shown}
        {#if showTabs}<WindowTabs conn={shown} />{/if}
        {@render notice()}
        {#if shown.status === "error"}
          <ConnectionError conn={shown} />
        {:else}
          {#if shown.status === "reconnecting"}
            <div class="banner warn" role="status">
              <span class="spin" aria-hidden="true"></span>
              <div class="text">
                <span class="title">
                  {t(
                    `正在重新连接 ${friend.name}…`,
                    `Reconnecting to ${friend.name}…`,
                  )}
                </span>
                {#if shown.message}<span class="msg">
                    <ErrorView inline text={shown.message} />
                  </span>{/if}
              </div>
              <button
                type="button"
                class="link"
                onclick={() => app.close(shown.uid)}
              >
                {t("断开", "Disconnect")}
              </button>
            </div>
          {:else if shown.status === "disconnected"}
            <div class="banner" role="status">
              <span class="icon" aria-hidden="true">–</span>
              <div class="text">
                <span class="title">
                  {t(
                    `与 ${friend.name} 的连接已断开`,
                    `Disconnected from ${friend.name}`,
                  )}
                </span>
                {#if shown.message}<span class="msg">
                    <ErrorView inline text={shown.message} />
                  </span>{/if}
              </div>
              <button
                type="button"
                class="link"
                onclick={() => app.reconnect(shown.uid)}
              >
                {t("重新连接", "Reconnect")}
              </button>
              <button
                type="button"
                class="link"
                onclick={() => app.close(shown.uid)}
              >
                {t("关闭", "Close")}
              </button>
            </div>
          {/if}
          <TerminalView conn={shown} />
          <Composer conn={shown} />
        {/if}
      {:else}
        {@render notice()}
        <OfflineView {friend} />
      {/if}
    {:else if app.view.kind === "hosts"}
      {@render notice()}
      <HostsPage />
    {:else}
      {@render notice()}
      <div class="empty">
        <div class="empty-mark" aria-hidden="true">&gt;_</div>
        {#if app.bookLoaded && app.book.friends.length === 0}
          <h1>{t("添加第一个好友", "Add your first friend")}</h1>
          <p>
            {t(
              "好友就是各台主机上 tmux 会话里的 agent。把已有的会话加进来，或新建一个，然后像聊天一样和它们说话。",
              "Friends are the agents in tmux sessions on your hosts. Add sessions that already exist, or start a new one, then talk to them as in a chat.",
            )}
          </p>
          <div class="empty-actions">
            <button
              type="button"
              class="btn primary"
              onclick={() => (app.dialog = { kind: "addFriends" })}
            >
              {t("添加已有会话…", "Add existing sessions…")}
            </button>
            <button
              type="button"
              class="btn"
              onclick={() => (app.dialog = { kind: "newAgent" })}
            >
              {t("新建好友…", "New friend…")} <kbd>{shortcut("N")}</kbd>
            </button>
          </div>
        {:else}
          <h1>
            {t("选择一个好友开始聊天", "Pick a friend to start chatting")}
          </h1>
          <p>
            {t("左边是你的好友。", "Your friends are on the left.")}
            <kbd class="inline">{shortcut("K")}</kbd>
            {t("搜索，", "searches,")}
            <kbd class="inline">{shortcut("N")}</kbd>
            {t("新建。", "starts a new one.")}
          </p>
        {/if}
      </div>
    {/if}
  </main>

  <OutboxPanel />
</div>

<FriendMenu />
<ForwardDialog />
<VoiceDialog />
<FriendDialogs />
<AddFriendsDialog />
<NewAgentDialog />
<GroupDialog />
<NewConnectionDialog
  bind:open={
    () => app.dialog?.kind === "newConnection",
    (v) => {
      if (v) app.dialog = { kind: "newConnection" };
      else if (app.dialog?.kind === "newConnection") app.dialog = null;
    }
  }
/>

<style>
  .app {
    position: relative;
    display: flex;
    height: 100vh;
    min-height: 0;
  }
  main {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    min-height: 0;
    background: var(--surface);
  }
  .banner {
    display: flex;
    align-items: flex-start;
    gap: 10px;
    padding: 7px 10px 7px 14px;
    font-size: 12px;
    line-height: 18px;
    border-bottom: 1px solid var(--border);
    background: var(--grey-100);
    color: var(--text-2);
    flex: none;
  }
  .banner.warn {
    background: var(--warn-bg);
    border-bottom-color: var(--warn-border);
    color: var(--warn-text);
  }
  .banner.err {
    background: var(--err-bg);
    border-bottom-color: var(--err-border);
    color: var(--err-text);
  }
  .text {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .title {
    font-weight: 600;
  }
  .msg {
    flex: 1;
    min-width: 0;
    max-height: 72px;
    overflow: auto;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    font-size: 11.5px;
    user-select: text;
    -webkit-user-select: text;
  }
  .banner.err > .msg {
    font-size: 12px;
  }
  .icon {
    flex: none;
    width: 14px;
    height: 14px;
    margin-top: 2px;
    border-radius: 50%;
    background: currentColor;
    display: grid;
    place-items: center;
    font-size: 10px;
    font-weight: 700;
    line-height: 1;
  }
  .banner.err .icon {
    background: var(--red);
    color: var(--on-red);
  }
  .banner:not(.err) .icon {
    background: var(--grey-400);
    color: var(--surface);
  }
  .link {
    flex: none;
    border: none;
    background: transparent;
    color: inherit;
    font-weight: 600;
    font-size: 12px;
    line-height: 18px;
    padding: 0 6px;
    border-radius: 5px;
    cursor: default;
  }
  .link:hover {
    background: var(--hover-veil);
  }
  .link:focus-visible {
    outline: 2px solid var(--focus-ring);
    outline-offset: 0;
  }
  .spin {
    flex: none;
    width: 11px;
    height: 11px;
    margin-top: 3.5px;
    border: 1.5px solid currentColor;
    border-top-color: transparent;
    border-radius: 50%;
    animation: spin 0.9s linear infinite;
  }
  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }
  .empty {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 8px;
    padding: 32px;
    text-align: center;
  }
  /* The app icon's look: blue gradient tile, prompt in the top-left. */
  .empty-mark {
    box-sizing: border-box;
    width: 44px;
    height: 44px;
    margin-bottom: 8px;
    padding: 6px 0 0 7px;
    border: 1px solid #2a5bd0;
    border-radius: 10px;
    display: grid;
    place-items: start;
    font-family: var(--mono);
    font-size: 15px;
    font-weight: 600;
    line-height: 1;
    letter-spacing: -0.06em;
    color: #ffffff;
    background: linear-gradient(150deg, #4e8dff 0%, #3065e1 100%);
    box-shadow:
      inset 0 1px 0 rgba(255, 255, 255, 0.22),
      0 2px 6px rgba(48, 101, 225, 0.22);
  }
  .empty h1 {
    margin: 0;
    font-size: 16px;
    font-weight: 600;
  }
  .empty p {
    max-width: 360px;
    margin: 0 0 8px;
    color: var(--text-3);
    line-height: 1.5;
  }
  .empty-actions {
    display: flex;
    gap: 8px;
  }
  kbd {
    margin-left: 8px;
    font-family: var(--font);
    font-size: 12px;
    color: var(--text-3);
  }
  kbd.inline {
    margin: 0 2px;
  }
</style>
