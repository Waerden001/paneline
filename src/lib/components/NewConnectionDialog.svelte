<script lang="ts">
  import { i18n, t } from "$lib/i18n.svelte";
  import { tick } from "svelte";
  import type { ConnTarget, TestResult } from "$lib/api";
  import { api } from "$lib/backend";
  import { app, errText } from "$lib/stores/app.svelte";
  import TestResultView from "./TestResultView.svelte";

  let { open = $bindable(false) }: { open?: boolean } = $props();

  let dialog = $state<HTMLDialogElement | null>(null);
  let hostInput = $state<HTMLInputElement | null>(null);
  let cmdInput = $state<HTMLTextAreaElement | null>(null);
  let tab = $state<"form" | "paste">("form");

  let name = $state("");
  let host = $state("");
  let user = $state("");
  let port = $state("");
  let identityFile = $state("");
  let proxyJump = $state("");
  let options = $state<[string, string][]>([]);

  let cmdline = $state("");
  let parseError = $state<string | null>(null);
  let parsing = $state(false);

  let testing = $state(false);
  let test = $state<TestResult | null>(null);
  let saving = $state(false);
  let saveError = $state<string | null>(null);

  const portNum = $derived(port.trim() === "" ? null : Number(port.trim()));
  const portValid = $derived(
    portNum === null ||
      (Number.isInteger(portNum) && portNum >= 1 && portNum <= 65535),
  );
  const valid = $derived(
    host.trim() !== "" && !/\s/.test(host.trim()) && portValid,
  );

  $effect(() => {
    if (!dialog) return;
    if (open && !dialog.open) {
      reset();
      dialog.showModal();
      void focusTab();
    } else if (!open && dialog.open) dialog.close();
  });

  /** Focus the first field of the current tab (the dialog would focus the tab switcher). */
  async function focusTab() {
    await tick();
    if (tab === "paste") cmdInput?.focus();
    else hostInput?.focus();
  }

  function showTab(which: "form" | "paste") {
    tab = which;
    void focusTab();
  }

  function reset() {
    tab = "form";
    name = host = user = port = identityFile = proxyJump = cmdline = "";
    options = [];
    parseError = saveError = null;
    test = null;
  }

  const opt = (s: string) => (s.trim() === "" ? null : s.trim());

  function target(): ConnTarget {
    const h = host.trim();
    const isAlias = app.hosts.some(
      (x) =>
        x.source === "sshConfig" &&
        x.target.kind === "alias" &&
        x.target.alias === h,
    );
    if (
      isAlias &&
      !opt(user) &&
      portNum === null &&
      !opt(identityFile) &&
      !opt(proxyJump) &&
      options.length === 0
    )
      return { kind: "alias", alias: h };
    return {
      kind: "manual",
      host: h,
      user: opt(user),
      port: portNum,
      identityFile: opt(identityFile),
      proxyJump: opt(proxyJump),
      options: options.map(([k, v]) => [k, v] as [string, string]),
    };
  }

  async function parse() {
    if (!cmdline.trim()) return;
    parsing = true;
    parseError = null;
    try {
      const tg = await api.parseSshCommand(cmdline);
      if (tg.kind === "alias") {
        host = tg.alias;
        user = port = identityFile = proxyJump = "";
        options = [];
      } else if (tg.kind === "manual") {
        host = tg.host;
        user = tg.user ?? "";
        port = tg.port != null ? String(tg.port) : "";
        identityFile = tg.identityFile ?? "";
        proxyJump = tg.proxyJump ?? "";
        options = tg.options;
      }
      if (!name.trim()) name = host;
      test = null;
      showTab("form");
    } catch (e) {
      parseError = errText(e);
    } finally {
      parsing = false;
    }
  }

  async function runTest() {
    if (!valid) return;
    testing = true;
    test = null;
    try {
      test = await api.testConnection(target());
    } catch (e) {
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

  async function save(e: SubmitEvent) {
    e.preventDefault();
    if (!valid || saving) return;
    saving = true;
    saveError = null;
    try {
      const s = await api.saveConnection({
        id: "",
        name: name.trim() || host.trim(),
        target: target(),
      });
      await app.refreshHosts();
      app.view = { kind: "hosts", hostId: s.id };
      open = false;
    } catch (err) {
      saveError = errText(err);
    } finally {
      saving = false;
    }
  }
</script>

<dialog
  bind:this={dialog}
  onclose={() => (open = false)}
  onclick={(e) => {
    if (e.target === dialog) open = false;
  }}
>
  <div class="panel">
    <header>
      <h2>{t("新建连接", "New connection")}</h2>
      <div
        class="tabs"
        role="tablist"
        aria-label={t("填写方式", "Input method")}
      >
        <button
          type="button"
          role="tab"
          aria-selected={tab === "form"}
          class:on={tab === "form"}
          onclick={() => showTab("form")}
        >
          {t("表单", "Form")}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "paste"}
          class:on={tab === "paste"}
          onclick={() => showTab("paste")}
        >
          {t("粘贴命令", "Paste command")}
        </button>
      </div>
    </header>

    {#if tab === "paste"}
      <div class="body">
        <label class="field">
          <span>{t("ssh 命令", "ssh command")}</span>
          <textarea
            class="input mono"
            bind:this={cmdInput}
            rows="3"
            bind:value={cmdline}
            placeholder="ssh -p 2222 -J bastion deploy@staging.example.com"
            spellcheck="false"
            autocomplete="off"
            onkeydown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void parse();
              }
            }}></textarea>
        </label>
        <p class="hint">
          {#if i18n.lang === "en"}
            Understands <code>-p -i -l -J</code> and allow-listed
            <code>-o</code> options. Remote commands aren’t allowed.
          {:else}
            支持 <code>-p -i -l -J</code> 和白名单内的 <code>-o</code> 选项，不能带远程命令。
          {/if}
        </p>
        {#if parseError}
          <pre class="parse-error">{parseError}</pre>
        {/if}
        <div class="row end">
          <button type="button" class="btn" onclick={() => (open = false)}>
            {t("取消", "Cancel")}
          </button>
          <button
            type="button"
            class="btn primary"
            onclick={parse}
            disabled={parsing || !cmdline.trim()}
          >
            {parsing ? t("解析中…", "Parsing…") : t("填入表单", "Fill form")}
          </button>
        </div>
      </div>
    {:else}
      <form class="body" onsubmit={save}>
        <div class="grid">
          <label class="field span2">
            <span>{t("名字", "Name")}</span>
            <input
              class="input"
              bind:value={name}
              placeholder={host || t("我的服务器", "My server")}
              autocomplete="off"
            />
          </label>
          <label class="field">
            <span>{t("主机", "Host")}</span>
            <input
              class="input mono"
              bind:this={hostInput}
              bind:value={host}
              placeholder="example.com"
              spellcheck="false"
              autocomplete="off"
              required
            />
          </label>
          <label class="field">
            <span>{t("用户", "User")}</span>
            <input
              class="input mono"
              bind:value={user}
              placeholder={t("默认", "default")}
              spellcheck="false"
              autocomplete="off"
            />
          </label>
          <label class="field">
            <span>{t("端口", "Port")}</span>
            <input
              class="input mono"
              bind:value={port}
              placeholder="22"
              inputmode="numeric"
              aria-invalid={!portValid}
              autocomplete="off"
            />
          </label>
          <label class="field">
            <span>{t("跳板机", "Jump host")}</span>
            <input
              class="input mono"
              bind:value={proxyJump}
              placeholder={t("无", "none")}
              spellcheck="false"
              autocomplete="off"
            />
          </label>
          <label class="field span2">
            <span>{t("密钥文件", "Identity file")}</span>
            <input
              class="input mono"
              bind:value={identityFile}
              placeholder="~/.ssh/id_ed25519"
              spellcheck="false"
              autocomplete="off"
            />
          </label>
        </div>

        {#if options.length}
          <div class="options">
            {#each options as [k, v], i (k + i)}
              <span class="chip mono">
                -o {k}={v}
                <button
                  type="button"
                  aria-label={t("移除这个选项", "Remove option")}
                  onclick={() => options.splice(i, 1)}
                >
                  ✕
                </button>
              </span>
            {/each}
          </div>
        {/if}

        {#if !portValid}<p class="field-error">
            {t(
              "端口必须是 1 到 65535 之间的数字。",
              "Port must be a number between 1 and 65535.",
            )}
          </p>{/if}

        {#if testing}
          <p class="hint">
            {t("正在做一次 ssh 往返…", "Running an ssh round trip…")}
          </p>
        {:else if test}
          <TestResultView result={test} target={target()} />
        {/if}
        {#if saveError}<pre class="parse-error">{saveError}</pre>{/if}

        <div class="row">
          <button
            type="button"
            class="btn"
            onclick={runTest}
            disabled={!valid || testing}
          >
            {testing ? t("测试中…", "Testing…") : t("测试", "Test")}
          </button>
          <div class="spacer"></div>
          <button type="button" class="btn" onclick={() => (open = false)}>
            {t("取消", "Cancel")}
          </button>
          <button type="submit" class="btn primary" disabled={!valid || saving}>
            {t("保存", "Save")}
          </button>
        </div>
      </form>
    {/if}
  </div>
</dialog>

<style>
  dialog {
    padding: 0;
    border: 1px solid var(--border-strong);
    border-radius: 12px;
    width: min(520px, calc(100vw - 48px));
    background: var(--float-bg);
    color: var(--text-1);
    box-shadow: 0 12px 32px var(--shadow-color);
  }
  dialog::backdrop {
    background: var(--overlay);
  }
  .panel {
    display: flex;
    flex-direction: column;
  }
  header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 16px 20px 0;
  }
  h2 {
    margin: 0;
    font-size: 15px;
    font-weight: 600;
  }
  .tabs {
    display: inline-flex;
    padding: 2px;
    border-radius: 7px;
    background: var(--grey-150);
  }
  .tabs button {
    border: none;
    background: transparent;
    font: inherit;
    font-size: 12px;
    color: var(--text-2);
    padding: 3px 10px;
    border-radius: 5px;
    cursor: default;
  }
  .tabs button:focus-visible {
    outline: 2px solid var(--focus-ring);
    outline-offset: -1px;
  }
  .tabs button.on {
    background: var(--surface);
    color: var(--text-1);
    box-shadow: 0 0 0 1px var(--border);
  }
  .body {
    display: flex;
    flex-direction: column;
    gap: 14px;
    padding: 16px 20px 20px;
  }
  .grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 12px;
  }
  .span2 {
    grid-column: span 2;
  }
  .field {
    display: flex;
    flex-direction: column;
    gap: 5px;
    font-size: 12px;
    color: var(--text-2);
  }
  textarea {
    resize: vertical;
    min-height: 64px;
  }
  .hint {
    margin: 0;
    font-size: 12px;
    line-height: 1.45;
    color: var(--text-3);
  }
  .hint code {
    font-family: var(--mono);
    font-size: 11px;
    color: var(--text-2);
  }
  .parse-error {
    margin: 0;
    padding: 10px 12px;
    border: 1px solid color-mix(in srgb, var(--red) 25%, var(--border));
    border-radius: var(--radius);
    background: var(--err-bg);
    color: var(--err-text);
    font-family: var(--mono);
    font-size: 12px;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .field-error {
    margin: 0;
    color: var(--red);
    font-size: 12px;
  }
  .options {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .chip {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 2px 4px 2px 8px;
    border: 1px solid var(--border);
    border-radius: 6px;
    font-size: 11px;
    background: var(--surface-2);
  }
  .chip button {
    border: none;
    background: transparent;
    color: var(--text-3);
    font-size: 10px;
    padding: 0 2px;
  }
  .row {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .row.end {
    justify-content: flex-end;
  }
  .spacer {
    flex: 1;
  }
</style>
