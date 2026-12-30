<script lang="ts">
  import { tick } from "svelte";
  import type { ConnTarget, TestResult } from "$lib/api";
  import { api } from "$lib/backend";
  import { app, errText } from "$lib/stores/app.svelte";
  import TestResultView from "./TestResultView.svelte";

  let {
    open = $bindable(false),
    onsaved,
  }: { open?: boolean; onsaved?: (id: string) => void } = $props();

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

  function showTab(t: "form" | "paste") {
    tab = t;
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
      const t = await api.parseSshCommand(cmdline);
      if (t.kind === "local") return;
      if (t.kind === "alias") {
        host = t.alias;
        user = port = identityFile = proxyJump = "";
        options = [];
      } else {
        host = t.host;
        user = t.user ?? "";
        port = t.port != null ? String(t.port) : "";
        identityFile = t.identityFile ?? "";
        proxyJump = t.proxyJump ?? "";
        options = t.options;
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
      onsaved?.(s.id);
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
      <h2>配置 SSH 连接</h2>
      <div class="tabs" role="tablist" aria-label="Input method">
        <button
          type="button"
          role="tab"
          aria-selected={tab === "form"}
          class:on={tab === "form"}
          onclick={() => showTab("form")}
        >
          填写信息
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "paste"}
          class:on={tab === "paste"}
          onclick={() => showTab("paste")}
        >
          粘贴命令
        </button>
      </div>
    </header>

    {#if tab === "paste"}
      <div class="body">
        <label class="field">
          <span>SSH 命令</span>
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
          支持 <code>-p -i -l -J</code> 和部分 <code>-o</code> 选项。 只导入连接参数。
        </p>
        {#if parseError}
          <pre class="parse-error">{parseError}</pre>
        {/if}
        <div class="row end">
          <button type="button" class="btn" onclick={() => (open = false)}>
            取消
          </button>
          <button
            type="button"
            class="btn primary"
            onclick={parse}
            disabled={parsing || !cmdline.trim()}
          >
            {parsing ? "解析中…" : "填入表单"}
          </button>
        </div>
      </div>
    {:else}
      <form class="body" onsubmit={save}>
        <div class="grid">
          <label class="field span2">
            <span>显示名称</span>
            <input
              class="input"
              bind:value={name}
              placeholder={host || "我的机器"}
              autocomplete="off"
            />
          </label>
          <label class="field">
            <span>主机</span>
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
            <span>用户</span>
            <input
              class="input mono"
              bind:value={user}
              placeholder="默认"
              spellcheck="false"
              autocomplete="off"
            />
          </label>
          <label class="field">
            <span>端口</span>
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
            <span>跳板机</span>
            <input
              class="input mono"
              bind:value={proxyJump}
              placeholder="无"
              spellcheck="false"
              autocomplete="off"
            />
          </label>
          <label class="field span2">
            <span>私钥文件路径</span>
            <input
              class="input mono"
              bind:value={identityFile}
              placeholder="~/.ssh/id_ed25519"
              spellcheck="false"
              autocomplete="off"
            />
          </label>
        </div>

        <p class="hint">使用系统 SSH，需提前信任主机密钥。只保存密钥路径。</p>
        {#if options.length}
          <div class="options">
            {#each options as [k, v], i (k + i)}
              <span class="chip mono">
                -o {k}={v}
                <button
                  type="button"
                  aria-label="移除选项"
                  onclick={() => options.splice(i, 1)}
                >
                  ✕
                </button>
              </span>
            {/each}
          </div>
        {/if}

        {#if !portValid}<p class="field-error">
            端口必须在 1 到 65535 之间。
          </p>{/if}

        {#if testing}
          <p class="hint">正在测试 SSH…</p>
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
            {testing ? "测试中…" : "测试"}
          </button>
          <div class="spacer"></div>
          <button type="button" class="btn" onclick={() => (open = false)}>
            取消
          </button>
          <button type="submit" class="btn primary" disabled={!valid || saving}>
            保存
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
    background: var(--surface);
    color: var(--text-1);
    box-shadow: 0 12px 32px rgba(15, 23, 42, 0.12);
  }
  dialog::backdrop {
    background: rgba(15, 23, 42, 0.18);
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
    background: color-mix(in srgb, var(--red) 4%, white);
    color: #a32626;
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
