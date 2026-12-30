<script lang="ts">
  // A friend's avatar: a rounded square with an emoji, or initials on a colour derived from the
  // name. A corner badge tells Claude Code from Codex.
  import { agentKind, avatarColor, initials } from "$lib/friends";

  let {
    name,
    emoji = null,
    command = "",
    size = 40,
    dim = false,
  }: {
    name: string;
    emoji?: string | null;
    /** What runs in the agent's pane ("claude", "codex", …); "" = no badge. */
    command?: string;
    size?: number;
    /** Offline: greyed out. */
    dim?: boolean;
  } = $props();

  const kind = $derived(agentKind(command));
  const text = $derived(initials(name));
</script>

<span
  class="avatar"
  class:dim
  class:emoji={!!emoji}
  style:--size="{size}px"
  style:--bg={emoji ? "var(--grey-150)" : avatarColor(name)}
  aria-hidden="true"
>
  <span class="face" class:one={Array.from(text).length === 1}>
    {emoji || text}
  </span>
  {#if kind}
    <span
      class="kind {kind}"
      title={kind === "claude" ? "Claude Code" : "Codex"}
    >
      {#if kind === "claude"}
        <svg viewBox="0 0 12 12" width="100%" height="100%">
          <g stroke="#fff" stroke-width="1.5" stroke-linecap="round">
            <path d="M6 2.4v7.2M2.9 4.2l6.2 3.6M9.1 4.2L2.9 7.8" />
          </g>
        </svg>
      {:else}
        <svg viewBox="0 0 12 12" width="100%" height="100%">
          <path
            d="M3.4 4.1L5.6 6 3.4 7.9M6.6 8h2.2"
            fill="none"
            stroke="#fff"
            stroke-width="1.4"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
        </svg>
      {/if}
    </span>
  {/if}
</span>

<style>
  .avatar {
    position: relative;
    flex: none;
    width: var(--size);
    height: var(--size);
    border-radius: calc(var(--size) * 0.22);
    background: var(--bg);
    display: grid;
    place-items: center;
    color: #fff;
    user-select: none;
  }
  .face {
    font-size: calc(var(--size) * 0.36);
    font-weight: 600;
    line-height: 1;
    letter-spacing: -0.01em;
  }
  .face.one {
    font-size: calc(var(--size) * 0.46);
  }
  .avatar.emoji .face {
    font-size: calc(var(--size) * 0.56);
    font-weight: 400;
  }
  .avatar.dim {
    filter: grayscale(1);
    opacity: 0.55;
  }
  .kind {
    position: absolute;
    right: calc(var(--size) * -0.1);
    bottom: calc(var(--size) * -0.1);
    width: calc(var(--size) * 0.38);
    height: calc(var(--size) * 0.38);
    min-width: 12px;
    min-height: 12px;
    border-radius: 50%;
    box-shadow: 0 0 0 1.5px var(--avatar-ring, var(--sidebar-bg));
    display: grid;
    place-items: center;
    overflow: hidden;
  }
  .kind.claude {
    background: #d97757;
  }
  .kind.codex {
    background: #1f2328;
  }
</style>
