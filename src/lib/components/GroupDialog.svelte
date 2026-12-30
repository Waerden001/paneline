<script lang="ts">
  // Create a group, or rename one, pick its members, dissolve it. A group only sorts friends
  // (the chips above the chat list); a friend can be in any number of them.
  import { t } from "$lib/i18n.svelte";
  import { tick } from "svelte";
  import { app } from "$lib/stores/app.svelte";
  import Avatar from "./Avatar.svelte";
  import Modal from "./Modal.svelte";

  const isOpen = () => app.dialog?.kind === "group";

  let groupId = $state<string | null>(null);
  let name = $state("");
  let members = $state<Record<string, boolean>>({});
  let filter = $state("");
  let busy = $state(false);
  let error = $state<string | null>(null);
  let confirmDelete = $state(false);
  let nameInput = $state<HTMLInputElement | null>(null);

  /** Members when the dialog opened: listed first (the order doesn't jump while ticking). */
  let initial = $state<Set<string>>(new Set());

  const q = $derived(filter.trim().toLowerCase());
  const friends = $derived(
    [...app.book.friends]
      .sort(
        (a, b) =>
          Number(initial.has(b.id)) - Number(initial.has(a.id)) ||
          a.name.localeCompare(b.name),
      )
      .filter(
        (f) =>
          !q ||
          f.name.toLowerCase().includes(q) ||
          app.hostName(f.hostId).toLowerCase().includes(q),
      ),
  );
  const count = $derived(app.book.friends.filter((f) => members[f.id]).length);
  const nameError = $derived.by(() => {
    const n = name.trim().toLowerCase();
    if (!n) return null;
    return app.book.groups.some(
      (g) => g.id !== groupId && g.name.toLowerCase() === n,
    )
      ? t("已经有同名的群组。", "A group already has that name.")
      : null;
  });

  function reset() {
    const d = app.dialog;
    groupId = d?.kind === "group" ? d.id : null;
    const g = app.book.groups.find((x) => x.id === groupId);
    name = g?.name ?? "";
    members = Object.fromEntries((g?.members ?? []).map((id) => [id, true]));
    initial = new Set(g?.members ?? []);
    filter = "";
    busy = false;
    error = null;
    confirmDelete = false;
    void tick().then(() => {
      nameInput?.focus();
      if (!g) nameInput?.select();
    });
  }

  async function save(e?: SubmitEvent) {
    e?.preventDefault();
    if (busy || !name.trim() || nameError) return;
    busy = true;
    error = null;
    const ids = app.book.friends.filter((f) => members[f.id]).map((f) => f.id);
    const err = await app.saveGroup(groupId, name.trim(), ids);
    busy = false;
    if (err) error = err;
    else app.dialog = null;
  }

  async function dissolve() {
    if (!groupId) return;
    if (!confirmDelete) {
      confirmDelete = true;
      return;
    }
    const id = groupId;
    app.dialog = null;
    await app.deleteGroup(id);
  }
</script>

<Modal
  bind:open={
    isOpen,
    (v) => {
      if (!v && isOpen()) app.dialog = null;
    }
  }
  title={groupId ? t("管理群组", "Edit group") : t("新建群组", "New group")}
  width={440}
  onopen={reset}
>
  <form id="group-form" class="form" onsubmit={save}>
    <label class="field">
      <span>{t("群组名", "Group name")}</span>
      <input
        class="input"
        bind:this={nameInput}
        bind:value={name}
        placeholder={t("例如 backend", "e.g. backend")}
        spellcheck="false"
        autocomplete="off"
        aria-invalid={!!nameError}
      />
    </label>
    {#if nameError}<p class="field-error">{nameError}</p>{/if}

    <div class="field">
      <div class="members-head">
        <span>{t(`成员（${count}）`, `Members (${count})`)}</span>
        {#if app.book.friends.length > 8}
          <input
            class="input small"
            type="text"
            placeholder={t("筛选好友", "Filter friends")}
            aria-label={t("筛选好友", "Filter friends")}
            spellcheck="false"
            autocomplete="off"
            bind:value={filter}
          />
        {/if}
      </div>
      {#if app.book.friends.length === 0}
        <p class="hint">
          {t(
            "还没有好友。先建好群组，之后可以随时把好友加进来。",
            "No friends yet. Create the group now and add friends to it whenever you like.",
          )}
        </p>
      {:else}
        <ul>
          {#each friends as f (f.id)}
            <li>
              <label class="member" class:on={members[f.id]}>
                <input type="checkbox" bind:checked={members[f.id]} />
                <Avatar name={f.name} emoji={f.avatar} size={26} />
                <span class="name">{f.name}</span>
                <span class="host">{app.hostName(f.hostId)}</span>
              </label>
            </li>
          {/each}
        </ul>
      {/if}
    </div>
    <p class="hint">
      {t(
        "群组只用来整理和查找好友，不影响聊天；解散群组不会删除好友，也不会动任何会话。",
        "Groups only organise and filter your friends; they don’t affect chats. Dissolving a group removes no friend and touches no session.",
      )}
    </p>
    {#if error}<p class="field-error">{error}</p>{/if}
  </form>

  {#snippet footer()}
    {#if groupId}
      <button
        type="button"
        class="btn danger"
        onclick={dissolve}
        onblur={() => (confirmDelete = false)}
      >
        {confirmDelete
          ? t("确认解散？", "Dissolve it?")
          : t("解散群组", "Dissolve group")}
      </button>
    {/if}
    <span class="spacer"></span>
    <button type="button" class="btn" onclick={() => (app.dialog = null)}>
      {t("取消", "Cancel")}
    </button>
    <button
      type="submit"
      form="group-form"
      class="btn primary"
      disabled={busy || !name.trim() || !!nameError}
    >
      {groupId ? t("保存", "Save") : t("创建", "Create")}
    </button>
  {/snippet}
</Modal>

<style>
  .form {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .members-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    min-height: 24px;
  }
  .input.small {
    height: 24px;
    width: 150px;
    font-size: 12px;
  }
  ul {
    list-style: none;
    margin: 0;
    padding: 0;
    max-height: 280px;
    overflow-y: auto;
    border: 1px solid var(--border);
    border-radius: var(--radius);
  }
  li + li {
    border-top: 1px solid var(--border);
  }
  .member {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 6px 12px;
    color: var(--text-1);
    font-size: 13px;
  }
  .member:hover {
    background: var(--grey-100);
  }
  .member.on {
    background: color-mix(in srgb, var(--accent) 6%, var(--surface));
  }
  .name {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .host {
    flex: none;
    color: var(--text-3);
    font-size: 11.5px;
  }
</style>
