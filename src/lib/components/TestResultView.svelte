<script lang="ts">
  import { t } from "$lib/i18n.svelte";
  import type { ConnTarget, TestResult } from "$lib/api";
  import ErrorView from "./ErrorView.svelte";

  let {
    result,
    target = null,
    hostId = null,
  }: {
    result: TestResult;
    target?: ConnTarget | null;
    hostId?: string | null;
  } = $props();
  // "3.6a", "next-3.7", "master" are fine; "1.8", "2.9a" are too old for control mode.
  const tmuxOk = $derived.by(() => {
    const v = result.tmuxVersion;
    if (!v) return false;
    const m = v.match(/(\d+)\./);
    return !m || Number(m[1]) >= 3;
  });
</script>

{#if result.ok}
  <div>
    <div class="ok-title" class:warn={!tmuxOk}>
      {!result.tmuxVersion
        ? t("已连上，但没有 tmux", "Connected, but tmux is missing")
        : tmuxOk
          ? t("连接正常", "Connection works")
          : t("已连上，但 tmux 太旧", "Connected, but tmux is too old")}
    </div>
    <dl class="result">
      <dt>{t("延迟", "Latency")}</dt>
      <dd>{result.latencyMs != null ? `${result.latencyMs} ms` : "—"}</dd>
      <dt>{t("系统", "OS")}</dt>
      <dd>{result.os ?? "—"}</dd>
      <dt>tmux</dt>
      <dd class:missing={!tmuxOk}>
        {result.tmuxVersion
          ? tmuxOk
            ? result.tmuxVersion
            : t(
                `${result.tmuxVersion} — PaneLine 需要 tmux 3.0 或更新的版本`,
                `${result.tmuxVersion} — PaneLine needs tmux 3.0 or newer`,
              )
          : t("未找到 — 需要 tmux 3.x", "not found — tmux 3.x is required")}
      </dd>
      <dt>claude</dt>
      <dd class:dim={!result.claudeVersion}>
        {result.claudeVersion ?? t("未安装", "not installed")}
      </dd>
    </dl>
  </div>
{:else}
  <ErrorView
    title={t("连接失败", "Connection failed")}
    text={result.error}
    {target}
    {hostId}
  />
{/if}

<style>
  .result {
    display: grid;
    grid-template-columns: 72px 1fr;
    gap: 6px 12px;
    margin: 0;
    padding: 12px 14px;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--surface-2);
    font-size: 13px;
  }
  dt {
    color: var(--text-3);
  }
  dd {
    margin: 0;
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .missing {
    color: var(--red);
  }
  .dim {
    color: var(--text-3);
  }
  .ok-title {
    font-size: 12px;
    font-weight: 600;
    color: var(--green);
    margin-bottom: 6px;
  }
  .ok-title.warn {
    color: var(--red);
  }
</style>
