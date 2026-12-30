<script lang="ts" module>
  export interface MenuItem {
    label: string;
    /** Not called for a `heading` or `separator`. */
    onselect?: () => void;
    destructive?: boolean;
    /** Shown with a check mark column: true = checked, false = unchecked. */
    checked?: boolean;
    /** A small caption above a block of items (not selectable). */
    heading?: boolean;
    /** A thin rule (the label is ignored). */
    separator?: boolean;
  }
</script>

<script lang="ts">
  // A tiny right-click menu at (x, y). Closes on Escape, a click elsewhere, scroll or window
  // blur. Arrow keys move between items; the first item has focus when it opens.
  import { tick } from "svelte";

  let {
    x,
    y,
    items,
    onclose,
  }: {
    x: number;
    y: number;
    items: MenuItem[];
    onclose: (restoreFocus: boolean) => void;
  } = $props();

  /** A menu with checkable items keeps a column for the mark on every item, so labels line up. */
  const checks = $derived(items.some((i) => i.checked !== undefined));
  let el = $state<HTMLDivElement | null>(null);
  let pos = $state({ left: 0, top: 0 });

  $effect(() => {
    const m = el;
    if (!m) return;
    // Keep the menu inside the window.
    const r = m.getBoundingClientRect();
    pos = {
      left: Math.max(4, Math.min(x, window.innerWidth - r.width - 4)),
      top: Math.max(4, Math.min(y, window.innerHeight - r.height - 4)),
    };
    void tick().then(() =>
      m
        .querySelector<HTMLButtonElement>("button")
        ?.focus({ preventScroll: true }),
    );
  });

  $effect(() => {
    const away = (e: Event) => {
      if (el && e.target instanceof Node && el.contains(e.target)) return;
      onclose(false);
    };
    const blur = () => onclose(false);
    window.addEventListener("pointerdown", away, true);
    window.addEventListener("scroll", away, true);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("pointerdown", away, true);
      window.removeEventListener("scroll", away, true);
      window.removeEventListener("blur", blur);
    };
  });

  function onkeydown(e: KeyboardEvent) {
    const buttons = Array.from(
      el?.querySelectorAll<HTMLButtonElement>("button") ?? [],
    );
    const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === "Escape" || e.key === "Tab") {
      e.preventDefault();
      e.stopPropagation();
      onclose(true);
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const n = buttons.length;
      buttons[(i + (e.key === "ArrowDown" ? 1 : n - 1) + n) % n]?.focus();
    }
  }

  function select(item: MenuItem) {
    onclose(true);
    item.onselect?.();
  }
</script>

<div
  class="menu"
  role="menu"
  tabindex="-1"
  bind:this={el}
  style:left="{pos.left}px"
  style:top="{pos.top}px"
  {onkeydown}
  oncontextmenu={(e) => e.preventDefault()}
>
  {#each items as item, i (i)}
    {#if item.separator}
      <div class="sep" role="separator"></div>
    {:else if item.heading}
      <div class="heading">{item.label}</div>
    {:else}
      <button
        type="button"
        role={item.checked === undefined ? "menuitem" : "menuitemcheckbox"}
        aria-checked={item.checked}
        class:destructive={item.destructive}
        onclick={() => select(item)}
      >
        {#if checks}
          <span class="check" aria-hidden="true">
            {item.checked ? "✓" : ""}
          </span>
        {/if}
        <span class="text">{item.label}</span>
      </button>
    {/if}
  {/each}
</div>

<style>
  .menu {
    position: fixed;
    z-index: 50;
    min-width: 160px;
    padding: 4px;
    border: 1px solid var(--border-strong);
    border-radius: 8px;
    background: var(--float-bg);
    box-shadow:
      0 8px 24px var(--shadow-color),
      0 1px 3px var(--shadow-color);
    display: flex;
    flex-direction: column;
    max-height: calc(100vh - 8px);
    overflow-y: auto;
    outline: none;
  }
  button {
    display: flex;
    align-items: center;
    gap: 6px;
    flex: none;
    height: 26px;
    padding: 0 10px;
    border: none;
    border-radius: 5px;
    background: transparent;
    color: var(--text-1);
    font-size: 13px;
    text-align: left;
    cursor: default;
  }
  .text {
    min-width: 0;
    max-width: 240px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .check {
    flex: none;
    width: 12px;
    font-size: 11px;
  }
  .sep {
    flex: none;
    height: 1px;
    margin: 4px 6px;
    background: var(--border);
  }
  .heading {
    flex: none;
    padding: 4px 10px 2px;
    color: var(--text-3);
    font-size: 11px;
  }
  button:hover,
  button:focus-visible {
    background: var(--accent);
    color: var(--on-accent);
    outline: none;
  }
  button.destructive {
    color: var(--red);
  }
  button.destructive:hover,
  button.destructive:focus-visible {
    background: var(--red);
    color: var(--on-red);
  }
</style>
