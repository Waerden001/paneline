<script lang="ts">
  import { i18n, t } from "$lib/i18n.svelte";
  import { untrack } from "svelte";
  import type {
    HostDetails,
    HostEntry,
    SessionInfo,
    TestResult,
  } from "$lib/api";
  import { api } from "$lib/backend";
  import { app, errText, isLive, LINK_SESSION } from "$lib/stores/app.svelte";
  import TestResultView from "./TestResultView.svelte";
  import ConfirmDialog from "./ConfirmDialog.svelte";
  import ErrorView from "./ErrorView.svelte";
  import { explainError } from "$lib/errors";

  let { host }: { host: HostEntry } = $props();

  let details = $state<HostDetails | null>(null);
  let detailsError = $state<string | null>(null);
  let testing = $state(false);
  let test = $state<TestResult | null>(null);
  let connecting = $state(false);
  let showAllIds = $state(false);

  const IDS_SHOWN = 2;
  /** This machine's own tmux: nothing for ssh to resolve or test. */
  const local = $derived(host.target.kind === "local");

  // ---- the `paneline` command on the host (agents prepare forward cards with it) ----
  let cli = $state<"unknown" | "checking" | "yes" | "no" | "error">("unknown");
  let cliError = $state<string | null>(null);
  let installing = $state(false);
  let cliReq = 0;

  async function checkCli() {
    const req = ++cliReq;
    cli = "checking";
    cliError = null;
    try {
      const ok = await api.cliInstalled(host.target);
      if (req === cliReq) cli = ok ? "yes" : "no";
    } catch (e) {
      if (req === cliReq) {
        cli = "error";
        cliError = errText(e);
      }
    }
  }

  async function installCli() {
    if (installing) return;
    const req = ++cliReq;
    installing = true;
    cliError = null;
    try {
      await api.installCli(host.target);
      if (req === cliReq) await checkCli();
    } catch (e) {
      if (req === cliReq) {
        cli = "error";
        cliError = errText(e);
      }
    } finally {
      installing = false;
    }
  }

  // ---- tmux sessions on the host ----
  let sessions = $state<SessionInfo[] | null>(null);
  let sessionsError = $state<string | null>(null);
  let sessionsLoading = $state(false);
  let sessionsReq = 0;
  let killTarget = $state<SessionInfo | null>(null);
  let killOpen = $state(false);
  let killing = $state<string | null>(null);
  let killError = $state<{ name: string; text: string } | null>(null);
  let now = $state(Date.now() / 1000);
  /** The session listing failed the same way as the Test shown above it. */
  const sameAsTest = $derived.by(() => {
    if (!sessionsError || !test || test.ok) return false;
    if (test.error?.trim() === sessionsError.trim()) return true;
    const a = explainError(test.error).kind;
    return (
      a !== "unknown" && a !== "empty" && a === explainError(sessionsError).kind
    );
  });
  /** Sessions were never requested for this host (it isn't known to work yet). */
  const notLoaded = $derived(
    sessions === null && !sessionsError && !sessionsLoading,
  );

  $effect(() => {
    const timer = setInterval(() => (now = Date.now() / 1000), 30_000);
    return () => clearInterval(timer);
  });

  $effect(() => {
    const target = host.target;
    let cancelled = false;
    details = null;
    detailsError = null;
    test = null;
    showAllIds = false;
    sessions = null;
    sessionsError = null;
    killError = null;
    cliReq++;
    cli = "unknown";
    cliError = null;
    installing = false;
    if (target.kind !== "local")
      api
        .resolveHost(target)
        .then((d) => {
          if (!cancelled) details = d;
        })
        .catch((e) => {
          if (!cancelled) detailsError = errText(e);
        });
    // Only hosts where ssh has worked before get an automatic listing: others may be git-only
    // servers that reject commands (and echo PaneLine's script back in a long error).
    untrack(() => {
      if (app.isWorking(host.id)) {
        void loadSessions();
        void checkCli();
      }
    });
    return () => {
      cancelled = true;
    };
  });

  async function loadSessions() {
    const req = ++sessionsReq;
    const target = host.target;
    const id = host.id;
    sessionsLoading = true;
    now = Date.now() / 1000;
    try {
      const list = await api.listSessions(target);
      app.markWorking(id);
      if (req === sessionsReq) {
        // The host link's own idle session is not something to chat with.
        sessions = list.filter((x) => x.name !== LINK_SESSION);
        sessionsError = null;
      }
    } catch (e) {
      if (req === sessionsReq) {
        sessions = null;
        sessionsError = errText(e);
      }
    } finally {
      if (req === sessionsReq) sessionsLoading = false;
    }
  }

  /** PaneLine's live chat connection to `name` on this host, if any. */
  function ours(name: string) {
    const c = app.connFor(host.target, name);
    return c && isLive(c) ? c : undefined;
  }

  /** The friend whose agent owns tmux session `name` on this host, if it has been added. */
  function friendFor(name: string) {
    const a = app
      .agentsOn(host.id)
      .find((x) => x.sessions.includes(name) || x.key === name);
    return app.friendOfAgent(host.id, a?.key ?? name);
  }

  function ago(unix: number): string {
    const d = Math.max(0, now - unix);
    if (d < 45) return t("刚刚", "just now");
    if (d < 3600) {
      const m = Math.max(1, Math.round(d / 60));
      return t(`${m} 分钟前`, `${m} min ago`);
    }
    if (d < 86400) {
      const h = Math.round(d / 3600);
      return t(`${h} 小时前`, `${h} h ago`);
    }
    if (d < 30 * 86400) {
      const days = Math.round(d / 86400);
      return t(`${days} 天前`, `${days} d ago`);
    }
    return new Date(unix * 1000).toLocaleDateString(locale(), {
      year: "numeric",
      month: "short",
      day: "numeric",
    });
  }
  const locale = () => (i18n.lang === "en" ? "en" : "zh-CN");
  const when = (unix: number) => new Date(unix * 1000).toLocaleString(locale());
  /** "3 个窗口" / "3 windows". */
  const windows = (n: number) =>
    t(`${n} 个窗口`, `${n} ${n === 1 ? "window" : "windows"}`);

  function askKill(s: SessionInfo) {
    killError = null;
    killTarget = s;
    killOpen = true;
  }

  const killMessage = $derived.by(() => {
    const s = killTarget;
    if (!s) return "";
    const mine = !!ours(s.name);
    const others = s.attached - (mine ? 1 : 0);
    let m = t(
      `会终止里面运行的所有程序（${windows(s.windows)}）：shell、编辑器、构建、Claude Code。无法撤销。`,
      `This ends every program running in it (${windows(s.windows)}): shells, editors, builds, Claude Code. It can’t be undone.`,
    );
    if (mine)
      m += t(
        " PaneLine 正连着这个会话，这条连接也会结束。",
        " PaneLine is connected to this session: that connection will end.",
      );
    if (others > 0)
      m += t(
        ` 另有 ${others} 个客户端连着它，会被断开。`,
        ` ${others === 1 ? "Another client is" : `${others} other clients are`} attached and will be detached.`,
      );
    return m;
  });

  async function kill() {
    const s = killTarget;
    if (!s) return;
    const id = host.id;
    killing = s.name;
    killError = null;
    try {
      await api.killSession(host.target, s.name);
    } catch (e) {
      if (host.id === id) killError = { name: s.name, text: errText(e) };
    } finally {
      killing = null;
    }
    api.refreshRoster(id).catch(() => {});
    if (host.id === id) await loadSessions();
  }

  async function runTest() {
    const id = host.id;
    testing = true;
    test = null;
    try {
      const r = await api.testConnection(host.target);
      if (r.ok) app.markWorking(id);
      if (host.id === id) {
        test = r;
        if (r.ok) void loadSessions();
      }
    } catch (e) {
      if (host.id === id)
        test = {
          ok: false,
          latencyMs: null,
          os: null,
          tmuxVersion: null,
          claudeVersion: null,
          error: errText(e),
        };
    } finally {
      testing = false;
    }
  }

  /** Make the session's agent a friend (if it isn't one) and open its chat. */
  async function open(name: string) {
    if (connecting) return;
    connecting = true;
    try {
      await app.openSession(host, name);
    } finally {
      connecting = false;
    }
  }
</script>

<div class="page">
  <div class="card">
    <header>
      <div>
        <h1>{host.name}</h1>
        <p class="sub">
          {host.source === "sshConfig"
            ? t("来自 ~/.ssh/config", "From ~/.ssh/config")
            : host.source === "local"
              ? t(
                  "这台电脑自己的 tmux（不经 ssh）",
                  "This computer’s own tmux (no ssh)",
                )
              : t("已保存的连接", "Saved connection")}
          {#if app.isHidden(host.id)}
            · {t("已从主机列表中隐藏", "Hidden from the host list")}
            <button
              type="button"
              class="more inline"
              onclick={() => app.setHidden(host.id, false)}
            >
              {t("取消隐藏", "Unhide")}
            </button>
          {/if}
        </p>
      </div>
    </header>

    {#if local}
      <!-- nothing to resolve -->
    {:else if detailsError}
      <div class="resolve">
        <div class="resolve-title">
          {t(
            "读不到这台主机的 ssh 设置（ssh -G）",
            "Couldn’t read this host’s ssh settings (ssh -G)",
          )}
        </div>
        <pre class="resolve-error">{detailsError}</pre>
      </div>
    {:else}
      <dl class="details" class:loading={!details}>
        <dt>{t("主机名", "Host")}</dt>
        <dd>{details?.hostname ?? "…"}</dd>
        <dt>{t("用户", "User")}</dt>
        <dd>{details?.user ?? "…"}</dd>
        <dt>{t("端口", "Port")}</dt>
        <dd>{details?.port ?? "…"}</dd>
        <dt>{t("密钥", "Identity")}</dt>
        <dd>
          {#if details}
            {@const ids = details.identityFiles}
            {#if ids.length === 0}
              <span
                class="muted"
                title={t(
                  "没有设置密钥文件，或设置的文件都不存在：ssh 会使用 ssh-agent 里的密钥和默认的密钥文件",
                  "No identity file is set or none of the configured files exist: ssh uses keys from ssh-agent and its default key files",
                )}
              >
                {t("ssh-agent / 默认密钥", "ssh-agent / defaults")}
              </span>
            {:else}
              {#each showAllIds ? ids : ids.slice(0, IDS_SHOWN) as f (f)}<div
                  class="id-file"
                  title={f}
                >
                  {f}
                </div>{/each}
              {#if ids.length > IDS_SHOWN}
                <button
                  type="button"
                  class="more"
                  onclick={() => (showAllIds = !showAllIds)}
                >
                  {showAllIds
                    ? t("收起", "Show fewer")
                    : t(
                        `还有 ${ids.length - IDS_SHOWN} 个`,
                        `+${ids.length - IDS_SHOWN} more`,
                      )}
                </button>
              {/if}
            {/if}
          {:else}…{/if}
        </dd>
        <dt>{t("跳板机", "Jump host")}</dt>
        <dd>{details ? (details.proxyJump ?? "—") : "…"}</dd>
      </dl>
    {/if}

    <div class="actions">
      <button
        type="button"
        class="btn"
        onclick={() => (app.dialog = { kind: "addFriends", hostId: host.id })}
      >
        {t("添加这台主机上的会话…", "Add sessions from this host…")}
      </button>
      <div class="spacer"></div>
      {#if !local}
        <button type="button" class="btn" onclick={runTest} disabled={testing}>
          {testing ? t("测试中…", "Testing…") : t("测试", "Test")}
        </button>
      {/if}
    </div>

    {#if testing}
      <p class="testing">
        <span class="spinner" aria-hidden="true"></span>{t(
          "正在做一次 ssh 往返…",
          "Running an ssh round trip…",
        )}
      </p>
    {:else if test}
      <TestResultView result={test} target={host.target} hostId={host.id} />
    {/if}

    <section
      class="cli"
      aria-label={t("paneline 命令", "The paneline command")}
    >
      <div class="cli-line">
        <span class="cli-name">
          {t("paneline 命令：", "The paneline command:")}
        </span>
        {#if cli === "yes"}
          <span class="cli-state ok">{t("已安装", "installed")}</span>
        {:else if cli === "no"}
          <span class="cli-state">{t("未安装", "not installed")}</span>
        {:else if cli === "checking"}
          <span class="cli-state">
            <span class="spinner sm" aria-hidden="true"></span>{t(
              "检查中…",
              "checking…",
            )}
          </span>
        {:else if cli === "error"}
          <span class="cli-state bad">{t("检查失败", "check failed")}</span>
        {:else}
          <span class="cli-state">{t("未检查", "not checked")}</span>
        {/if}
        <div class="spacer"></div>
        {#if cli === "unknown" || cli === "error"}
          <button
            type="button"
            class="btn sm"
            disabled={installing}
            onclick={checkCli}
          >
            {t("检查", "Check")}
          </button>
        {/if}
        {#if cli !== "checking"}
          <button
            type="button"
            class="btn sm"
            disabled={installing}
            onclick={installCli}
          >
            {installing
              ? t("安装中…", "Installing…")
              : cli === "yes"
                ? t("更新", "Update")
                : t("安装", "Install")}
          </button>
        {/if}
      </div>
      <p class="cli-hint">
        {#if i18n.lang === "en"}
          Once installed, agents on this host can run <code>
            paneline send &lt;friend&gt; -f &lt;file&gt;
          </code> to prepare a draft as a card in To send. The command delivers nothing
          itself: you still confirm each card there.
        {:else}
          装好后，这台主机上的 agent 可以运行 <code>
            paneline send &lt;好友&gt; -f &lt;文件&gt;
          </code> 把文稿备成一张待发送卡片；这条命令本身不会投递任何东西，仍由你在“待发送”里确认。
        {/if}
      </p>
      {#if cliError}
        <ErrorView
          title={t("paneline 命令", "The paneline command")}
          text={cliError}
          target={host.target}
          hostId={host.id}
        />
      {/if}
    </section>

    <section class="sessions" aria-labelledby="sessions-title">
      <div class="sec-head">
        <h2 id="sessions-title">{t("会话", "Sessions")}</h2>
        {#if sessions?.length}<span class="count">{sessions.length}</span>{/if}
        <div class="spacer"></div>
        {#if !notLoaded}
          <button
            type="button"
            class="refresh"
            onclick={loadSessions}
            disabled={sessionsLoading}
            title={t(
              "重新列出这台主机上的 tmux 会话",
              "List the tmux sessions on this host again",
            )}
          >
            {#if sessionsLoading}<span class="spinner sm" aria-hidden="true"
              ></span>{/if}
            {sessionsLoading ? t("加载中…", "Loading…") : t("刷新", "Refresh")}
          </button>
        {/if}
      </div>

      {#if sameAsTest}
        <p class="sess-empty">
          {t(
            "列不出会话：ssh 失败，原因见上。",
            "Couldn’t list sessions: ssh failed with the error above.",
          )}
        </p>
      {:else if sessionsError}
        <ErrorView
          title={t("列不出会话", "Couldn’t list sessions")}
          text={sessionsError}
          target={host.target}
          hostId={host.id}
        />
      {:else if notLoaded}
        <div
          class="sess-empty not-loaded"
          title={t(
            "ssh 在这台主机上成功过一次之后，会话会自动列出",
            "Sessions are listed automatically once ssh has worked for this host",
          )}
        >
          <span>{t("还没有加载", "Not loaded yet")}</span>
          <button type="button" class="btn sm" onclick={loadSessions}>
            {t("加载会话", "Load sessions")}
          </button>
        </div>
      {:else if sessions === null}
        <p class="testing">
          <span class="spinner" aria-hidden="true"></span>{t(
            "正在列出 tmux 会话…",
            "Listing tmux sessions…",
          )}
        </p>
      {:else if sessions.length === 0}
        <p class="sess-empty">
          {t(
            "这台主机上没有 tmux 会话。用“新建好友”开一个。",
            "No tmux sessions on this host. “New friend” starts one.",
          )}
        </p>
      {:else}
        <ul class="sess-list" class:stale={sessionsLoading}>
          {#each sessions as s (s.name)}
            {@const mine = ours(s.name)}
            {@const friend = friendFor(s.name)}
            <li class="sess" class:mine>
              <div class="sess-info">
                <div class="sess-line">
                  <span class="sess-name mono" title={s.name}>{s.name}</span>
                  {#if mine}<span
                      class="tag pl"
                      title={t(
                        "PaneLine 正连着这个会话",
                        "PaneLine is connected to this session",
                      )}
                    >
                      PaneLine
                    </span>{/if}
                  {#if s.attached > 0}
                    <span
                      class="tag att"
                      title={t(
                        `${s.attached} 个客户端连着${mine ? "（含 PaneLine）" : ""}`,
                        `${s.attached} ${s.attached === 1 ? "client" : "clients"} attached${mine ? " (incl. PaneLine)" : ""}`,
                      )}
                    >
                      {t("已连接", "attached")}{s.attached > 1
                        ? ` · ${s.attached}`
                        : ""}
                    </span>
                  {/if}
                </div>
                <div class="sess-meta">
                  {windows(s.windows)} ·
                  <span
                    title={t(
                      `创建于 ${when(s.created)}`,
                      `Created ${when(s.created)}`,
                    )}
                  >
                    {t(`创建于 ${ago(s.created)}`, `created ${ago(s.created)}`)}
                  </span>
                  ·
                  <span
                    title={t(
                      `最近活动 ${when(s.activity)}`,
                      `Last activity ${when(s.activity)}`,
                    )}
                  >
                    {t(
                      `活动于 ${ago(s.activity)}`,
                      `active ${ago(s.activity)}`,
                    )}
                  </span>
                </div>
              </div>
              <button
                type="button"
                class="btn sm"
                title={friend
                  ? t(
                      `打开与 “${friend.name}” 的聊天`,
                      `Open the chat with “${friend.name}”`,
                    )
                  : t(
                      `把 “${s.name}” 加为好友并打开聊天`,
                      `Add “${s.name}” as a friend and open its chat`,
                    )}
                disabled={connecting}
                onclick={() => open(s.name)}
              >
                {friend
                  ? t("打开", "Open")
                  : t("加为好友并打开", "Add and open")}
              </button>
              <button
                type="button"
                class="btn sm kill"
                title={t(
                  "结束这个会话和里面的所有程序",
                  "End this session and every program in it",
                )}
                disabled={killing !== null}
                onclick={() => askKill(s)}
              >
                {killing === s.name
                  ? t("结束中…", "Ending…")
                  : t("结束", "End")}
              </button>
            </li>
          {/each}
        </ul>
      {/if}
      {#if killError}
        <ErrorView
          title={t(
            `没能结束 “${killError.name}”`,
            `Couldn’t end “${killError.name}”`,
          )}
          text={killError.text}
          target={host.target}
        />
      {/if}
    </section>
  </div>
</div>

<ConfirmDialog
  bind:open={killOpen}
  title={t(
    `结束会话 “${killTarget?.name ?? ""}”？`,
    `End session “${killTarget?.name ?? ""}”?`,
  )}
  message={killMessage}
  confirmLabel={t("结束会话", "End session")}
  destructive
  onconfirm={kill}
/>

<style>
  .page {
    flex: 1;
    overflow: auto;
    display: flex;
    justify-content: center;
    padding: 48px 32px;
  }
  .card {
    width: 100%;
    max-width: 520px;
    display: flex;
    flex-direction: column;
    gap: 20px;
  }
  h1 {
    margin: 0;
    font-size: 20px;
    font-weight: 600;
    line-height: 1.3;
    letter-spacing: -0.015em;
    overflow-wrap: anywhere;
  }
  .sub {
    margin: 4px 0 0;
    color: var(--text-3);
    font-size: 12px;
  }
  .details {
    display: grid;
    grid-template-columns: 88px 1fr;
    gap: 8px 12px;
    margin: 0;
    padding: 14px 16px;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    font-size: 13px;
  }
  .details.loading dd {
    color: var(--text-3);
  }
  dt {
    color: var(--text-3);
  }
  dd {
    margin: 0;
    font-family: var(--mono);
    font-size: 12px;
    line-height: 18px;
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .resolve-title {
    margin-bottom: 6px;
    font-size: 12px;
    font-weight: 600;
    color: var(--red);
  }
  .resolve-error {
    margin: 0;
    padding: 10px 12px;
    border: 1px solid color-mix(in srgb, var(--red) 22%, var(--border));
    border-radius: var(--radius);
    background: var(--err-bg);
    color: var(--text-1);
    font-family: var(--mono);
    font-size: 12px;
    line-height: 1.5;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    max-height: 220px;
    overflow: auto;
  }
  .actions {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .spacer {
    flex: 1;
  }
  .testing {
    display: flex;
    align-items: center;
    gap: 8px;
    margin: 0;
    color: var(--text-3);
    font-size: 13px;
  }
  .muted {
    color: var(--text-3);
    font-family: var(--font);
    font-size: 12.5px;
  }
  .id-file {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .more {
    margin-top: 2px;
    padding: 0;
    border: none;
    background: none;
    color: var(--accent);
    font-family: var(--font);
    font-size: 12px;
    cursor: default;
  }
  .more.inline {
    margin: 0 0 0 4px;
    line-height: inherit;
    vertical-align: baseline;
  }
  .more:hover {
    text-decoration: underline;
  }
  .cli {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 10px 14px;
    border: 1px solid var(--border);
    border-radius: var(--radius);
  }
  .cli-line {
    display: flex;
    align-items: center;
    gap: 6px;
    min-height: 24px;
    font-size: 13px;
  }
  .cli-name {
    color: var(--text-2);
  }
  .cli-state {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    color: var(--text-2);
    font-weight: 500;
  }
  .cli-state.ok {
    color: var(--ok-text);
  }
  .cli-state.bad {
    color: var(--red);
  }
  .cli-hint {
    margin: 0;
    color: var(--text-3);
    font-size: 12px;
    line-height: 1.55;
  }
  .cli-hint code {
    font-family: var(--mono);
    font-size: 11.5px;
    color: var(--text-2);
  }
  .sessions {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .sec-head {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 24px;
  }
  h2 {
    margin: 0;
    font-size: 13px;
    font-weight: 600;
  }
  .count {
    padding: 0 6px;
    border-radius: 9px;
    background: var(--grey-150);
    color: var(--text-2);
    font-size: 11px;
    line-height: 17px;
  }
  .refresh {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 24px;
    padding: 0 8px;
    border: none;
    border-radius: 6px;
    background: transparent;
    color: var(--accent);
    font-size: 12px;
    font-weight: 500;
    cursor: default;
  }
  .refresh:hover:not(:disabled) {
    background: var(--accent-soft);
  }
  .refresh:disabled {
    color: var(--text-3);
  }
  .refresh:focus-visible {
    outline: 2px solid var(--focus-ring);
  }
  .sess-empty {
    margin: 0;
    padding: 14px 16px;
    border: 1px dashed var(--border-strong);
    border-radius: var(--radius);
    color: var(--text-3);
    font-size: 13px;
  }
  .not-loaded {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding-top: 9px;
    padding-bottom: 9px;
  }
  .sess-list {
    list-style: none;
    margin: 0;
    padding: 0;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    overflow: hidden;
    transition: opacity 120ms ease;
  }
  .sess-list.stale {
    opacity: 0.6;
  }
  .sess {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 9px 10px 9px 14px;
  }
  .sess + .sess {
    border-top: 1px solid var(--border);
  }
  .sess.mine {
    background: color-mix(in srgb, var(--accent) 4%, var(--surface));
    box-shadow: inset 2px 0 0 var(--accent);
  }
  .sess-info {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .sess-line {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
  }
  .sess-name {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 12.5px;
    font-weight: 600;
  }
  .tag {
    flex: none;
    padding: 0 6px;
    border: 1px solid;
    border-radius: 4px;
    font-size: 10.5px;
    font-weight: 500;
    line-height: 15px;
  }
  .tag.pl {
    border-color: color-mix(in srgb, var(--accent) 40%, var(--border));
    background: var(--accent-soft);
    color: var(--accent-strong);
  }
  .tag.att {
    border-color: color-mix(in srgb, var(--green) 40%, var(--border));
    background: var(--ok-bg);
    color: var(--ok-text);
  }
  .sess-meta {
    color: var(--text-3);
    font-size: 12px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .btn.sm {
    flex: none;
    height: 24px;
    padding: 0 10px;
    font-size: 12px;
  }
  .btn.kill {
    color: var(--red);
  }
  .btn.kill:hover:not(:disabled) {
    border-color: color-mix(in srgb, var(--red) 45%, var(--border-strong));
    background: var(--err-bg);
  }
  .spinner.sm {
    width: 10px;
    height: 10px;
  }
  .spinner {
    flex: none;
    width: 12px;
    height: 12px;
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
