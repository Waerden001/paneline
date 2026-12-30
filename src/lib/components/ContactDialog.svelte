<script lang="ts">
  import { windows } from "$lib/platform";
  import { onMount } from "svelte";
  import { app, errText } from "$lib/stores/app.svelte";
  import { api } from "$lib/backend";
  import {
    newId,
    canonical,
    uniqueName,
    validName,
    type Contact,
    type Peer,
  } from "$lib/contacts";
  import Avatar, { icons } from "./Avatar.svelte";
  import NewConnectionDialog from "./NewConnectionDialog.svelte";

  let {
    editing = null,
    close,
  }: { editing?: Contact | null; close: () => void } = $props();
  let modal: HTMLDialogElement;
  let mode = $state<"edit" | "import" | "create">("import");
  let hostId = $state("local");
  let selectedHost = $derived(app.host(hostId));
  let newHost = $state(false);
  let error = $state("");
  let busy = $state(false);
  let loaded = $state(false);
  let search = $state("");
  let confirmRemove = $state(false);
  let name = $state("");
  let avatar = $state("");
  let directory = $state("~");
  let session = $state("");
  let program = $state("codex");
  let groups = $state<string[]>([]);
  let pinned = $state(false);
  let muted = $state(false);
  let choices = $state<
    { peer: Peer; selected: boolean; alias: string; existing: boolean }[]
  >([]);
  const filtered = $derived(
    choices.filter(({ peer }) =>
      [peer.session, peer.command, peer.directory]
        .join(" ")
        .toLowerCase()
        .includes(search.toLowerCase().trim()),
    ),
  );
  let selected = $derived(choices.filter((c) => c.selected));
  onMount(() => {
    if (editing) {
      mode = "edit";
      hostId = editing.hostId;
      name = editing.name;
      avatar = editing.avatar;
      groups = [...editing.groups];
      pinned = !!editing.pin;
      muted = editing.muted;
    }
    modal.showModal();
  });
  function clear() {
    choices = [];
    search = "";
    loaded = false;
    error = "";
    confirmRemove = false;
  }
  async function load() {
    if (!selectedHost || busy) return;
    clear();
    busy = true;
    try {
      const peers = await api.discover(selectedHost.target);
      const names = app.book.friends.map((f) => f.name);
      choices = peers.map((peer) => {
        const existing = app.book.friends.some(
          (f) =>
            f.peer.identity === peer.identity ||
            (f.id !== editing?.id &&
              f.hostId === hostId &&
              f.peer.sessionId === peer.sessionId &&
              f.peer.identity.split("|").slice(0, 6).join("|") ===
                peer.identity.split("|").slice(0, 6).join("|")),
        );
        const alias = uniqueName(peer.session, names);
        if (!existing) names.push(alias);
        return { peer, existing, alias, selected: false };
      });
      loaded = true;
    } catch (e) {
      error = errText(e);
    } finally {
      busy = false;
    }
  }
  function toggle(choice: (typeof choices)[number], value: boolean) {
    if (value)
      for (const item of choices)
        if (editing || choice.peer.sessionId === item.peer.sessionId)
          item.selected = false;
    choice.selected = value;
  }
  function selectAll() {
    // A session with several panes needs an explicit choice if the agent is ambiguous.
    const grouped = new Map<string, typeof choices>();
    for (const item of filtered) {
      const id = item.peer.sessionId;
      const group = grouped.get(id) ?? [];
      group.push(item);
      grouped.set(id, group);
    }
    let skipped = 0;
    for (const group of grouped.values()) {
      if (group.some((c) => c.existing || c.selected)) continue;
      const candidates =
        group.length === 1
          ? group
          : group.filter((c) => /^(claude|codex)$/.test(c.peer.command));
      if (candidates.length === 1) toggle(candidates[0], true);
      else skipped++;
    }
    error = skipped
      ? "另有 " + skipped + " 个多窗格会话，请手动选择目标窗格"
      : "";
  }
  function validate(names: string[]) {
    const used = app.book.friends
      .filter((f) => f.id !== editing?.id)
      .map((f) => canonical(f.name));
    for (const n of names) {
      if (!validName(n)) throw new Error("好友名请填写 1 至 24 个字符");
      if (used.includes(canonical(n))) throw new Error("好友名重复 · " + n);
      used.push(canonical(n));
    }
  }
  async function save() {
    if (busy) return;
    busy = true;
    error = "";
    try {
      let drafts = selected.map((c) => ({
        peer: c.peer,
        name: c.alias.trim(),
      }));
      if (editing) {
        if (mode === "import") {
          if (selected.length !== 1) throw new Error("请选择一个新窗格");
          const next = selected[0].peer;
          await app.detach(editing);
          editing.hostId = hostId;
          editing.peer = next;
        } else {
          validate([name]);
          Object.assign(editing, {
            name: name.trim(),
            avatar,
            groups,
            muted,
            pin: pinned ? editing.pin || Date.now() : 0,
          });
          const c = app.connection(editing.id);
          if (c) c.label = editing.name;
        }
        app.saveBook();
        if (mode === "import" || editing.id === app.book.selected)
          void app.select(editing);
        else if (editing.pin)
          void app.ensure(editing).catch((e) => app.flash(errText(e)));
      } else {
        if (!selectedHost) throw new Error("请选择机器");
        if (mode === "create") {
          validate([name]);
          const tmux = session.trim() || name.trim();
          if (!/^[a-zA-Z0-9_][a-zA-Z0-9_-]{0,63}$/.test(tmux))
            throw new Error("请指定英文、数字、连字符或下划线组成的会话名");
          const peer = await api.createFriend(
            selectedHost.target,
            tmux,
            directory.trim(),
            program,
          );
          drafts = [{ peer, name: name.trim() }];
        }
        if (!drafts.length) throw new Error("请先选择要加入的会话");
        validate(drafts.map((c) => c.name));
        const rows = drafts.map((d) => ({
          id: newId(),
          name: d.name,
          avatar: mode === "create" ? avatar : "",
          hostId,
          peer: d.peer,
          groups: [...groups],
          pin: 0,
          muted: false,
          recent: 0,
        }));
        app.book.friends.push(...rows);
        await app.select(app.friend(rows[0].id)!);
      }
      close();
    } catch (e) {
      error = errText(e);
    } finally {
      busy = false;
    }
  }
</script>

<dialog
  bind:this={modal}
  class="sheet"
  oncancel={(e) => {
    e.preventDefault();
    if (!busy) close();
  }}
>
  <header class="edge">
    <h2>
      {editing
        ? mode === "import"
          ? "重新绑定 · " + editing.name
          : "好友详情"
        : "添加好友"}
    </h2>
    <button class="quiet" disabled={busy} onclick={close} aria-label="关闭">
      ✕
    </button>
  </header>
  <div class="stack">
    {#if !editing}
      <div class="line">
        <button
          class="btn"
          class:primary={mode === "import"}
          disabled={busy}
          onclick={() => {
            mode = "import";
            clear();
          }}
        >
          加入已有会话
        </button>
        <button
          class="btn"
          class:primary={mode === "create"}
          disabled={busy}
          onclick={() => {
            mode = "create";
            clear();
          }}
        >
          新建会话
        </button>
      </div>
    {/if}
    {#if mode !== "edit"}
      {#if windows && hostId === "local"}<p class="hint">
          本机使用默认 WSL 发行版内的 tmux 和 Linux 路径。只连接远程主机时，无需
          WSL。
        </p>{/if}
      <div class="line">
        <select
          class="input grow"
          aria-label="机器"
          bind:value={hostId}
          disabled={busy}
          onchange={clear}
        >
          {#each app.hosts as h}<option value={h.id}>{h.name}</option>{/each}
        </select>
        <button class="btn" disabled={busy} onclick={() => (newHost = true)}>
          配置 SSH
        </button>
        {#if mode === "import"}<button
            class="btn"
            disabled={busy || !selectedHost}
            onclick={load}
          >
            {busy ? "读取中…" : "读取会话"}
          </button>{/if}
      </div>
      {#if app.hostsError}<div class="danger">{app.hostsError}</div>{/if}
    {/if}
    {#if mode === "import"}
      {#if !loaded}
        <p class="hint">
          {editing
            ? "选择新机器和窗格。重新绑定后，旧的转交确认失效。"
            : "读取所选机器的 tmux 会话，选择 Agent 所在的窗格并为它取一个简短的名字。"}
        </p>
      {:else if !choices.length}<p class="hint">没有找到会话，可以新建一个。</p>
      {:else}
        <input
          class="input"
          placeholder="搜索会话、程序或项目目录"
          bind:value={search}
        />
        {#if !editing}
          <div class="line">
            <span class="grow">已选 {selected.length} 个</span>
            <button class="quiet" onclick={selectAll}>全选当前列表</button>
            <button
              class="quiet"
              onclick={() => choices.forEach((c) => (c.selected = false))}
            >
              清空
            </button>
          </div>
        {/if}
        <div class="choices">
          {#each filtered as choice (choice.peer.identity)}
            <div class="option">
              <label class="line grow">
                <input
                  type="checkbox"
                  checked={choice.selected}
                  disabled={choice.existing || busy}
                  onchange={(e) => toggle(choice, e.currentTarget.checked)}
                />
                <span class="grow">
                  <strong>{choice.peer.session}</strong> · {choice.peer.command} ·
                  {choice.peer.paneId}
                  <span class="hint path">{choice.peer.directory}</span>
                </span>
              </label>
              {#if choice.existing}<span class="hint">已加入</span>
              {:else if !editing}<input
                  class="input alias"
                  aria-label="好友名"
                  bind:value={choice.alias}
                  maxlength="24"
                  disabled={busy}
                />{/if}
            </div>
          {/each}
        </div>
      {/if}
    {:else}
      <div class="line">
        <Avatar name={name || "PL"} {avatar} size={49} />
        <label class="field grow">
          好友名<input
            class="input"
            placeholder="例如 小鹿、UX、设计组"
            bind:value={name}
            disabled={busy}
            maxlength="24"
          />
        </label>
      </div>
      <div class="icons">
        <button
          class="quiet"
          aria-pressed={!avatar}
          onclick={() => (avatar = "")}
        >
          自动
        </button>
        {#each icons as icon}
          <button
            title={icon.name}
            aria-label={icon.name}
            aria-pressed={avatar === icon.id}
            class="quiet"
            onclick={() => (avatar = icon.id)}
          >
            <Avatar {name} avatar={icon.id} size={30} />
          </button>
        {/each}
      </div>
      {#if mode === "edit" && editing}
        <div class="hint">
          {selectedHost?.name ?? "机器配置已移除"} · {editing.peer.session} · {editing
            .peer.paneId} · {editing.peer.command}<br />{editing.peer.directory}
        </div>
        <div class="line">
          <label class="check">
            <input type="checkbox" bind:checked={pinned} />置顶并常驻
          </label>
          <label class="check">
            <input type="checkbox" bind:checked={muted} />通知静音
          </label>
          <button
            class="quiet"
            onclick={() => {
              mode = "import";
              clear();
            }}
          >
            重新绑定
          </button>
        </div>
      {:else}
        <label class="field">
          tmux 会话名<input
            class="input"
            bind:value={session}
            placeholder="默认与好友名相同"
            disabled={busy}
          />
        </label>
        <label class="field">
          项目目录<input
            class="input"
            bind:value={directory}
            placeholder="~/Projects/homepage"
            disabled={busy}
          />
        </label>
        <label class="field">
          启动程序<select class="input" bind:value={program} disabled={busy}>
            <option value="codex">Codex</option><option value="claude">
              Claude Code
            </option><option value="shell">仅创建终端</option>
          </select>
        </label>
      {/if}
    {/if}
    {#if app.book.groups.length && !(editing && mode === "import")}
      <h3>加入分组</h3>
      <div class="line">
        {#each app.book.groups as g}<label class="check">
            <input type="checkbox" value={g} bind:group={groups} />{g}
          </label>{/each}
      </div>
    {/if}
    {#if editing && mode === "edit"}
      {#if confirmRemove}
        <p class="hint">移除后清除本地草稿及分组关系，远端会话继续运行。</p>
        <button
          class="btn danger"
          onclick={() => {
            if (editing) void app.removeFriend(editing.id);
            close();
          }}
        >
          确认移出好友
        </button>
      {:else}
        <div>
          <button class="quiet danger" onclick={() => (confirmRemove = true)}>
            移出好友
          </button>
        </div>
      {/if}
    {/if}
    {#if error}<div class="danger" role="alert">{error}</div>{/if}
  </div>
  <footer class="edge">
    <button class="btn" disabled={busy} onclick={close}>取消</button>
    <button
      class="btn primary"
      disabled={busy || (mode === "import" && !selected.length)}
      onclick={save}
    >
      {mode === "edit"
        ? "保存"
        : editing
          ? "确认重新绑定"
          : mode === "create"
            ? "创建并打开"
            : "加入好友"}
    </button>
  </footer>
</dialog>
<NewConnectionDialog
  bind:open={newHost}
  onsaved={(id) => {
    hostId = id;
    clear();
  }}
/>

<style>
  .choices {
    max-height: 42vh;
    overflow: auto;
  }
  .option {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 9px 0;
    border-bottom: 1px solid var(--border);
    overflow-wrap: anywhere;
  }
  .alias {
    width: 145px;
  }
  .path {
    display: block;
  }
  .icons {
    display: flex;
    flex-wrap: wrap;
    gap: 3px;
  }
  .icons button {
    font-size: 17px;
    border: 1px solid transparent;
    padding: 3px;
  }
  .icons button:first-child {
    font-size: 12px;
  }
  .icons button[aria-pressed="true"] {
    background: var(--accent-soft);
    border-color: var(--accent);
  }
</style>
