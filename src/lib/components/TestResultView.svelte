<script lang="ts">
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
        ? "连接成功，未找到 tmux"
        : tmuxOk
          ? "连接成功"
          : "连接成功，tmux 版本过低"}
    </div>
    <dl class="result">
      <dt>延迟</dt>
      <dd>{result.latencyMs != null ? `${result.latencyMs} ms` : "—"}</dd>
      <dt>系统</dt>
      <dd>{result.os ?? "—"}</dd>
      <dt>tmux</dt>
      <dd class:missing={!tmuxOk}>
        {result.tmuxVersion
          ? tmuxOk
            ? result.tmuxVersion
            : `${result.tmuxVersion} — 需要 tmux 3.0 或更高版本`
          : "需要安装 tmux 3.x"}
      </dd>
      <dt>claude</dt>
      <dd class:dim={!result.claudeVersion}>
        {result.claudeVersion ?? "未找到"}
      </dd>
    </dl>
  </div>
{:else}
  <ErrorView title="连接失败" text={result.error} {target} {hostId} />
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
