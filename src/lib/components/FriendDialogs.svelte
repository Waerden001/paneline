<script lang="ts">
  // The small dialogs behind a friend's menu: rename, avatar, remove, end its session.
  import { t } from "$lib/i18n.svelte";
  import { tick } from "svelte";
  import { app } from "$lib/stores/app.svelte";
  import Avatar from "./Avatar.svelte";
  import ConfirmDialog from "./ConfirmDialog.svelte";
  import Modal from "./Modal.svelte";

  type Kind = "rename" | "avatar" | "remove" | "kill";
  const is = (k: Kind) => app.dialog?.kind === k;
  const closer = (k: Kind) => (v: boolean) => {
    if (!v && is(k)) app.dialog = null;
  };

  /** The friend the open dialog is about (kept while it closes). */
  let friendId = $state<string | null>(null);
  $effect(() => {
    const d = app.dialog;
    if (
      d &&
      (d.kind === "rename" ||
        d.kind === "avatar" ||
        d.kind === "remove" ||
        d.kind === "kill")
    )
      friendId = d.friendId;
  });
  const friend = $derived(app.friend(friendId));
  const agent = $derived(friend && app.agentOf(friend));

  // ---- rename ----
  let name = $state("");
  let nameError = $state<string | null>(null);
  let nameInput = $state<HTMLInputElement | null>(null);
  let busy = $state(false);

  function openRename() {
    const d = app.dialog;
    const f = d?.kind === "rename" ? app.friend(d.friendId) : undefined;
    name = f?.name ?? "";
    nameError = null;
    busy = false;
    void tick().then(() => {
      nameInput?.focus();
      nameInput?.select();
    });
  }

  async function saveName(e?: SubmitEvent) {
    e?.preventDefault();
    const f = friend;
    const n = name.trim();
    if (!f || !n || busy) return;
    if (n === f.name) {
      app.dialog = null;
      return;
    }
    busy = true;
    const err = await app.patchFriend(f.id, { name: n });
    busy = false;
    if (err) nameError = err;
    else app.dialog = null;
  }

  // ---- avatar ----
  const EMOJIS = [
    "🤖",
    "🧠",
    "🦉",
    "🦊",
    "🐙",
    "🐳",
    "🦄",
    "🐝",
    "🚀",
    "📈",
    "💹",
    "🏦",
    "🧮",
    "📐",
    "🔬",
    "🧪",
    "🎹",
    "🎸",
    "🎼",
    "📦",
    "🛠️",
    "🧰",
    "🗂️",
    "📝",
    "🌐",
    "🏠",
    "🛰️",
    "⚙️",
    "🔥",
    "🌙",
    "⭐",
    "🍀",
  ];
  let emoji = $state("");

  function openAvatar() {
    const d = app.dialog;
    const f = d?.kind === "avatar" ? app.friend(d.friendId) : undefined;
    emoji = f?.avatar ?? "";
  }

  /** The first grapheme of what was typed (one emoji, possibly a multi-codepoint one). */
  function firstGrapheme(s: string): string {
    const t = s.trim();
    if (!t) return "";
    if (typeof Intl !== "undefined" && "Segmenter" in Intl) {
      const seg = new Intl.Segmenter(undefined, { granularity: "grapheme" });
      for (const g of seg.segment(t)) return g.segment;
    }
    return Array.from(t)[0] ?? "";
  }

  async function saveAvatar(value: string) {
    const f = friend;
    if (!f) return;
    app.dialog = null;
    await app.setFriend(f.id, { avatar: firstGrapheme(value) });
  }

  const killMessage = $derived.by(() => {
    const n = agent?.sessions.length ?? 1;
    let m = t(
      "会终止这个 tmux 会话里运行的所有程序（Claude Code / Codex、shell、正在跑的任务），无法撤销。好友也会从列表中移除。",
      "This terminates everything running in this tmux session (Claude Code / Codex, shells, running jobs) and can’t be undone. The friend is removed from the list too.",
    );
    if (n > 1)
      m += t(
        ` 这个 agent 有 ${n} 个同组会话，会一并结束。`,
        ` This agent has ${n} sessions in its group; all of them are ended.`,
      );
    return m;
  });
</script>

<Modal
  bind:open={() => is("rename"), closer("rename")}
  title={t("修改备注名", "Rename")}
  width={360}
  onopen={openRename}
>
  <form id="rename-form" onsubmit={saveName}>
    <label class="field">
      <span>
        {friend && agent
          ? t(
              `备注名（会话 ${agent.key} · ${app.hostName(friend.hostId)}）`,
              `Name (session ${agent.key} · ${app.hostName(friend.hostId)})`,
            )
          : t("备注名", "Name")}
      </span>
      <input
        class="input"
        bind:this={nameInput}
        bind:value={name}
        spellcheck="false"
        autocomplete="off"
        aria-invalid={!!nameError}
      />
    </label>
  </form>
  <p class="hint">
    {t(
      "只改 PaneLine 里显示的名字，主机上的 tmux 会话名不变。名字在好友中必须唯一。",
      "This only changes the name shown in PaneLine; the tmux session on the host keeps its name. No two friends can share a name.",
    )}
  </p>
  {#if nameError}<p class="field-error">{nameError}</p>{/if}
  {#snippet footer()}
    <button type="button" class="btn" onclick={() => (app.dialog = null)}>
      {t("取消", "Cancel")}
    </button>
    <button
      type="submit"
      form="rename-form"
      class="btn primary"
      disabled={busy || !name.trim()}
    >
      {t("保存", "Save")}
    </button>
  {/snippet}
</Modal>

<Modal
  bind:open={() => is("avatar"), closer("avatar")}
  title={t("设置头像", "Set avatar")}
  width={372}
  onopen={openAvatar}
>
  <div class="avatar-row">
    <Avatar
      name={friend?.name ?? ""}
      emoji={firstGrapheme(emoji) || null}
      size={44}
    />
    <label class="field grow">
      <span>
        {t("输入一个表情，或从下面选", "Type an emoji, or pick one below")}
      </span>
      <input
        class="input"
        bind:value={emoji}
        placeholder={t("留空 = 名字缩写", "Empty = initials")}
        autocomplete="off"
        onkeydown={(e) => {
          if (e.key === "Enter" && !e.isComposing) {
            e.preventDefault();
            void saveAvatar(emoji);
          }
        }}
      />
    </label>
  </div>
  <div class="emojis" role="listbox" aria-label={t("表情", "Emoji")}>
    {#each EMOJIS as em (em)}
      <button
        type="button"
        role="option"
        aria-selected={emoji === em}
        class:on={emoji === em}
        onclick={() => (emoji = em)}
        ondblclick={() => saveAvatar(em)}
      >
        {em}
      </button>
    {/each}
  </div>
  {#snippet footer()}
    <button type="button" class="btn" onclick={() => saveAvatar("")}>
      {t("恢复默认", "Use initials")}
    </button>
    <span class="spacer"></span>
    <button type="button" class="btn" onclick={() => (app.dialog = null)}>
      {t("取消", "Cancel")}
    </button>
    <button type="button" class="btn primary" onclick={() => saveAvatar(emoji)}>
      {t("保存", "Save")}
    </button>
  {/snippet}
</Modal>

<ConfirmDialog
  bind:open={() => is("remove"), closer("remove")}
  title={t(
    `删除好友 “${friend?.name ?? ""}”？`,
    `Remove “${friend?.name ?? ""}” from your friends?`,
  )}
  message={t(
    "只是从好友列表（和所有群组）中移除。主机上的 tmux 会话和里面的程序照常运行，之后可以从“添加已有会话”再加回来。",
    "It is only taken off the friend list (and out of every group). Its tmux session and the programs in it keep running, and you can add it back from “Add existing sessions”.",
  )}
  confirmLabel={t("删除好友", "Remove friend")}
  cancelLabel={t("取消", "Cancel")}
  onconfirm={() => friend && void app.removeFriend(friend.id)}
/>

<ConfirmDialog
  bind:open={() => is("kill"), closer("kill")}
  title={t(
    `结束 “${friend?.name ?? ""}” 的会话？`,
    `End “${friend?.name ?? ""}”’s session?`,
  )}
  message={killMessage}
  confirmLabel={t("结束会话", "End session")}
  cancelLabel={t("取消", "Cancel")}
  destructive
  onconfirm={() => friend && void app.killFriend(friend.id)}
/>

<style>
  .avatar-row {
    display: flex;
    align-items: flex-end;
    gap: 12px;
  }
  .grow {
    flex: 1;
    min-width: 0;
  }
  .emojis {
    display: grid;
    grid-template-columns: repeat(8, 1fr);
    gap: 4px;
  }
  .emojis button {
    height: 34px;
    border: 1px solid transparent;
    border-radius: 7px;
    background: transparent;
    font-size: 19px;
    line-height: 1;
    cursor: default;
  }
  .emojis button:hover {
    background: var(--grey-150);
  }
  .emojis button.on {
    border-color: var(--accent);
    background: var(--accent-soft);
  }
  .emojis button:focus-visible {
    outline: 2px solid var(--focus-ring);
  }
</style>
