<script lang="ts">
  // The frame every form dialog shares: a native <dialog> (Escape and a click on the backdrop
  // close it), a title, a body and a row of buttons.
  import type { Snippet } from "svelte";

  let {
    open = $bindable(false),
    title,
    width = 440,
    onopen,
    children,
    footer,
  }: {
    open?: boolean;
    title: string;
    width?: number;
    /** Called each time the dialog opens, before it is shown (reset the form here). */
    onopen?: () => void;
    children: Snippet;
    footer?: Snippet;
  } = $props();

  let dialog = $state<HTMLDialogElement | null>(null);

  $effect(() => {
    if (!dialog) return;
    if (open && !dialog.open) {
      onopen?.();
      dialog.showModal();
    } else if (!open && dialog.open) dialog.close();
  });
</script>

<dialog
  bind:this={dialog}
  style:--width="{width}px"
  onclose={() => (open = false)}
  onclick={(e) => {
    if (e.target === dialog) open = false;
  }}
>
  <div class="panel">
    <header><h2>{title}</h2></header>
    <div class="body">{@render children()}</div>
    {#if footer}<footer>{@render footer()}</footer>{/if}
  </div>
</dialog>

<style>
  dialog {
    padding: 0;
    border: 1px solid var(--border-strong);
    border-radius: 12px;
    width: min(var(--width), calc(100vw - 48px));
    max-height: calc(100vh - 64px);
    background: var(--surface);
    color: var(--text-1);
    box-shadow: 0 12px 32px rgba(15, 23, 42, 0.12);
  }
  dialog::backdrop {
    background: rgba(15, 23, 42, 0.18);
  }
  dialog[open] {
    display: flex;
  }
  .panel {
    flex: 1;
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }
  header {
    flex: none;
    padding: 16px 20px 0;
  }
  h2 {
    margin: 0;
    font-size: 15px;
    font-weight: 600;
  }
  .body {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 14px;
    padding: 14px 20px 4px;
  }
  footer {
    flex: none;
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 8px;
    padding: 14px 20px 16px;
  }
  /* Shared form pieces for the dialogs' bodies. */
  .body :global(.field) {
    display: flex;
    flex-direction: column;
    gap: 5px;
    font-size: 12px;
    color: var(--text-2);
  }
  .body :global(.field-error) {
    margin: 0;
    color: var(--red);
    font-size: 12px;
    line-height: 1.45;
    overflow-wrap: anywhere;
  }
  .body :global(.hint) {
    margin: 0;
    color: var(--text-3);
    font-size: 12px;
    line-height: 1.5;
  }
  footer :global(.spacer) {
    flex: 1;
  }
  footer :global(.btn.danger) {
    color: var(--red);
  }
</style>
