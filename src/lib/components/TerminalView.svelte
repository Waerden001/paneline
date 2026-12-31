<script lang="ts">
  import { t } from "$lib/i18n.svelte";
  import { untrack } from "svelte";
  import { api } from "$lib/backend";
  import { activePane, app, errText, type Conn } from "$lib/stores/app.svelte";
  import { terminals } from "$lib/terminals";

  let { conn }: { conn: Conn } = $props();

  let container = $state<HTMLDivElement | null>(null);

  const pane = $derived(activePane(conn));
  const connId = $derived(conn.id);
  const paneId = $derived(pane?.id ?? null);
  const raw = $derived(app.raw);
  // The whole terminal area (padding, the space beside the pane's cells, the scrollbar track and
  // the connecting / waiting states) takes the preset's colours, so there is no frame around it.
  const colors = $derived(app.termPreset.theme);

  // Below this the area is mid-animation (a window being maximised or restored passes through
  // odd sizes) or squeezed: tmux is not asked to follow, the programs there would rewrap for it.
  const MIN_COLS = 20;
  const MIN_ROWS = 5;

  /** Measure the area, request the client size (debounced) and size the terminal to the pane. */
  function fit(claim = false) {
    if (!container || !connId || !paneId) return;
    const entry = terminals.get(connId, paneId);
    if (!entry || container.clientWidth === 0 || container.clientHeight === 0)
      return;
    const dims = entry.fit.proposeDimensions();
    if (
      !dims ||
      !Number.isFinite(dims.cols) ||
      !Number.isFinite(dims.rows) ||
      dims.cols < 2 ||
      dims.rows < 1
    )
      return;
    if (dims.cols >= MIN_COLS && dims.rows >= MIN_ROWS)
      app.requestResize(connId, dims.cols, dims.rows, claim);
    // tmux decides the pane size (splits, other clients); mirror it so wrapping matches.
    const p = pane;
    const cols = p && p.width > 0 ? p.width : dims.cols;
    const rows = p && p.height > 0 ? p.height : dims.rows;
    // A size change makes the terminal's copy of the pane diverge from tmux's (each reflows its
    // own way): once the size settles the pane is redrawn from tmux.
    const id = connId;
    const pid = paneId;
    terminals.resize(entry, cols, rows, () => {
      if (app.byId(id)?.status === "connected")
        api.requestRestore(id, pid).catch(() => {});
    });
  }

  // Attach (lazily create) the active pane's terminal.
  $effect(() => {
    if (!container || !connId || !paneId) return;
    const el = container;
    const id = connId;
    const pid = paneId;
    untrack(() => {
      const { entry, needsRestore } = terminals.attach(id, pid, el);
      // Size it first, so the redraw is laid out for the pane's size; a pane coming into view
      // is redrawn now rather than after the settle delay of a live resize. Coming into view
      // also claims the pane's size for this window (see `app.requestResize`).
      fit(true);
      terminals.syncMouse(id, pid);
      const resized = terminals.cancelResync(id, pid);
      if ((needsRestore || resized) && app.byId(id)?.status === "connected")
        api.requestRestore(id, pid).catch((e) => app.flash(errText(e)));
      // The renderer measures cells asynchronously after open(); fit again once it has.
      requestAnimationFrame(() => fit());
      void document.fonts?.ready.then(() => fit());
      if (app.isRaw(id, pid)) entry.term.focus();
      else app.focusComposer();
    });
  });

  // Back in front with a chat in view: this window decides its pane's size again (another
  // client, e.g. a terminal attached to the same session, may have taken it meanwhile).
  $effect(() => {
    if (app.appActive) untrack(() => fit(true));
  });

  // Raw mode hands the mouse to the pane's program; the input box keeps it here.
  $effect(() => {
    void raw;
    if (connId && paneId) terminals.syncMouse(connId, paneId);
  });

  // Follow pane size changes from layout snapshots.
  $effect(() => {
    void pane?.width;
    void pane?.height;
    void conn.status;
    fit();
  });

  // A font or size change alters the cell size but not the container: refit once xterm has
  // re-measured (and once a newly used font has loaded).
  $effect(() => {
    void app.termFont;
    void app.termFontSize;
    requestAnimationFrame(() => fit());
    void document.fonts?.ready.then(() => fit());
  });

  $effect(() => {
    if (!container) return;
    const ro = new ResizeObserver(() => fit());
    ro.observe(container);
    return () => ro.disconnect();
  });

  $effect(() => {
    app.focusTerminal = () => {
      if (connId && paneId) terminals.get(connId, paneId)?.term.focus();
    };
    return () => {
      app.focusTerminal = () => {};
    };
  });
</script>

<div
  class="wrap"
  class:raw
  style:--term-bg={colors.background}
  style:--term-fg={colors.foreground}
>
  <div class="term" bind:this={container}></div>
  {#if !pane}
    <div class="placeholder">
      {#if conn.status === "connecting" || conn.status === "reconnecting"}
        <span class="spinner" aria-hidden="true"></span>
        <span>
          {conn.status === "connecting"
            ? t(`正在连接 ${conn.label}…`, `Connecting to ${conn.label}…`)
            : t(
                `正在重新连接 ${conn.label}…`,
                `Reconnecting to ${conn.label}…`,
              )}
        </span>
      {:else if conn.status === "error"}
        <span>
          {t(`无法连接 ${conn.label}。`, `Can’t connect to ${conn.label}.`)}
        </span>
      {:else if conn.status === "disconnected"}
        <span>{t("已断开。", "Disconnected.")}</span>
      {:else}
        <span>{t("等待 tmux…", "Waiting for tmux…")}</span>
      {/if}
    </div>
  {/if}
</div>

<style>
  .wrap {
    position: relative;
    flex: 1;
    min-height: 0;
    display: flex;
    padding: 10px 4px 6px 14px;
    background: var(--term-bg);
    box-shadow: inset 2px 0 0 transparent;
    transition: box-shadow 120ms ease;
  }
  .wrap.raw {
    box-shadow: inset 2px 0 0 var(--accent);
  }
  .term {
    flex: 1;
    min-width: 0;
    min-height: 0;
    overflow: hidden;
  }
  .term :global(.term-host) {
    width: 100%;
    height: 100%;
  }
  .term :global(.xterm) {
    height: 100%;
  }
  /* xterm.css paints the viewport black; the area outside the pane's cells must match the theme. */
  .term :global(.xterm-viewport) {
    background-color: var(--term-bg) !important;
  }
  .placeholder {
    position: absolute;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 10px;
    color: color-mix(in srgb, var(--term-fg) 62%, var(--term-bg));
    font-size: 13px;
  }
  .spinner {
    width: 14px;
    height: 14px;
    border: 2px solid color-mix(in srgb, var(--term-fg) 18%, var(--term-bg));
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
