<script lang="ts">
  // New friend ("新建好友"): a new tmux session on a host, started in a directory with an agent launched in
  // it. Once the host reports it, it becomes a friend and its chat opens.
  import { t } from "$lib/i18n.svelte";
  import { tick } from "svelte";
  import {
    app,
    errText,
    LINK_SESSION,
    SESSION_RE,
  } from "$lib/stores/app.svelte";
  import Modal from "./Modal.svelte";

  const isOpen = () => app.dialog?.kind === "newAgent";

  type Launch = "claude" | "codex" | "shell" | "custom";
  const LAUNCHES = $derived<{ id: Launch; label: string }[]>([
    { id: "claude", label: "claude" },
    { id: "codex", label: "codex" },
    { id: "shell", label: t("仅 shell", "Shell only") },
    { id: "custom", label: t("自定义", "Custom") },
  ]);

  let name = $state("");
  let hostId = $state("");
  let cwd = $state("");
  let launch = $state<Launch>("claude");
  let custom = $state("");
  let groupId = $state("");
  let busy = $state(false);
  let error = $state<string | null>(null);
  let nameInput = $state<HTMLInputElement | null>(null);

  const hosts = $derived(app.hosts.filter((h) => !app.isHidden(h.id)));
  const link = $derived(hostId ? app.rosters[hostId] : undefined);
  const linked = $derived(link?.status === "connected");
  /** Directories agents already work in on this host, as suggestions. */
  const knownDirs = $derived(
    [...new Set(app.agentsOn(hostId).map((a) => a.cwd))].filter(Boolean).sort(),
  );

  const nameError = $derived.by(() => {
    const n = name.trim();
    if (!n) return null;
    if (!SESSION_RE.test(n) || n.startsWith("-") || n.length > 64)
      return t(
        "名字只能包含字母、数字、“-”、“_”、“.”，不超过 64 个字符，且不以“-”开头。",
        "A name may only use letters, digits, “-”, “_” and “.”, at most 64 characters, and can’t start with “-”.",
      );
    if (n === LINK_SESSION)
      return t(
        "这个名字留给 PaneLine 自己使用。",
        "PaneLine keeps this name for itself.",
      );
    if (app.book.friends.some((f) => f.name.toLowerCase() === n.toLowerCase()))
      return t(
        `已经有名为 “${n}” 的好友。`,
        `A friend is already named “${n}”.`,
      );
    if (app.agentsOn(hostId).some((a) => a.key === n || a.sessions.includes(n)))
      return t(
        `这台主机上已经有会话 “${n}”（可在“添加已有会话”里加为好友）。`,
        `This host already has a session “${n}” (you can add it under “Add existing sessions”).`,
      );
    return null;
  });
  const command = $derived(
    launch === "shell" ? "" : launch === "custom" ? custom.trim() : launch,
  );
  const valid = $derived(
    name.trim() !== "" &&
      !nameError &&
      hostId !== "" &&
      linked &&
      (launch !== "custom" || command !== "") &&
      !/[\r\n]/.test(cwd + custom),
  );

  function reset() {
    name = cwd = custom = "";
    launch = "claude";
    busy = false;
    error = null;
    groupId = app.filter.kind === "group" ? app.filter.id : "";
    const prefer =
      app.filter.kind === "host"
        ? app.filter.hostId
        : (app.shownFriend?.hostId ??
          hosts.find((h) => app.isWatched(h.id))?.id ??
          hosts[0]?.id ??
          "");
    hostId = hosts.some((h) => h.id === prefer) ? prefer : "";
    if (hostId) app.watchHost(hostId);
    void tick().then(() => nameInput?.focus());
  }

  async function create(e?: SubmitEvent) {
    e?.preventDefault();
    if (!valid || busy) return;
    busy = true;
    error = null;
    try {
      await app.createAgent({
        hostId,
        name: name.trim(),
        cwd: cwd.trim() || null,
        command: command || null,
        groupId: groupId || null,
      });
      app.dialog = null;
    } catch (err) {
      error = errText(err);
    } finally {
      busy = false;
    }
  }
</script>

<Modal
  bind:open={
    isOpen,
    (v) => {
      if (!v && isOpen()) app.dialog = null;
    }
  }
  title={t("新建好友", "New friend")}
  width={480}
  onopen={reset}
>
  <form id="new-agent" class="form" onsubmit={create}>
    <label class="field">
      <span>{t("名字", "Name")}</span>
      <input
        class="input mono"
        bind:this={nameInput}
        bind:value={name}
        placeholder={t("例如 homepage", "e.g. homepage")}
        spellcheck="false"
        autocomplete="off"
        aria-invalid={!!nameError}
      />
    </label>
    {#if nameError}<p class="field-error">{nameError}</p>{/if}

    <label class="field">
      <span>{t("主机", "Host")}</span>
      <select
        class="input"
        bind:value={hostId}
        onchange={() => hostId && app.watchHost(hostId)}
      >
        {#if !hostId}<option value="">
            {t("选择主机…", "Choose a host…")}
          </option>{/if}
        {#each hosts as h (h.id)}
          <option value={h.id}>{h.name}</option>
        {/each}
      </select>
    </label>
    {#if hostId && !linked}
      {#if link?.status === "error"}
        <p class="field-error">
          {t("无法连接这台主机：", "Can’t reach this host: ")}{link.message ??
            t("未知错误", "unknown error")}
        </p>
      {:else}
        <p class="hint">{t("正在连接这台主机…", "Connecting to this host…")}</p>
      {/if}
    {/if}

    <label class="field">
      <span>{t("工作目录", "Working directory")}</span>
      <input
        class="input mono"
        bind:value={cwd}
        list="new-agent-dirs"
        placeholder={t(
          "~/project 或 /绝对路径；留空为主目录",
          "~/project or /an/absolute/path; empty = home directory",
        )}
        spellcheck="false"
        autocomplete="off"
      />
      <datalist id="new-agent-dirs">
        {#each knownDirs as d (d)}<option value={d}></option>{/each}
      </datalist>
    </label>

    <div class="field">
      <span id="launch-label">{t("启动命令", "Launch command")}</span>
      <div class="seg" role="radiogroup" aria-labelledby="launch-label">
        {#each LAUNCHES as l (l.id)}
          <button
            type="button"
            role="radio"
            aria-checked={launch === l.id}
            class:on={launch === l.id}
            onclick={() => (launch = l.id)}
          >
            {l.label}
          </button>
        {/each}
      </div>
      {#if launch === "custom"}
        <input
          class="input mono"
          bind:value={custom}
          placeholder={t(
            "例如 claude --model opus",
            "e.g. claude --model opus",
          )}
          aria-label={t("自定义启动命令", "Custom launch command")}
          spellcheck="false"
          autocomplete="off"
        />
      {/if}
      <p class="hint">
        {launch === "shell"
          ? t(
              "只打开一个 shell，之后自己在里面启动程序。",
              "Just a shell; start whatever you like in it yourself.",
            )
          : t(
              "会话先打开一个 shell，再把这条命令输入进去并回车。",
              "The session opens a shell, then this command is typed into it and entered.",
            )}
      </p>
    </div>

    {#if app.book.groups.length > 0}
      <label class="field">
        <span>{t("群组（可选）", "Group (optional)")}</span>
        <select class="input" bind:value={groupId}>
          <option value="">{t("不加入群组", "No group")}</option>
          {#each app.book.groups as g (g.id)}
            <option value={g.id}>{g.name}</option>
          {/each}
        </select>
      </label>
    {/if}

    {#if error}<p class="field-error">{error}</p>{/if}
  </form>

  {#snippet footer()}
    <button type="button" class="btn" onclick={() => (app.dialog = null)}>
      {t("取消", "Cancel")}
    </button>
    <button
      type="submit"
      form="new-agent"
      class="btn primary"
      disabled={!valid || busy}
    >
      {busy ? t("正在创建…", "Creating…") : t("创建并打开", "Create and open")}
    </button>
  {/snippet}
</Modal>

<style>
  .form {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .seg {
    display: inline-flex;
    align-self: flex-start;
    padding: 2px;
    border-radius: 7px;
    background: var(--grey-150);
  }
  .seg button {
    border: none;
    background: transparent;
    font: inherit;
    font-size: 12px;
    color: var(--text-2);
    padding: 3px 12px;
    border-radius: 5px;
    cursor: default;
  }
  .seg button.on {
    background: var(--surface);
    color: var(--text-1);
    box-shadow: 0 0 0 1px var(--border);
  }
  .seg button:focus-visible {
    outline: 2px solid var(--focus-ring);
    outline-offset: -1px;
  }
</style>
