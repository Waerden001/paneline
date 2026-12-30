<script lang="ts">
  // A friend's avatar: a rounded square with an emoji, or initials on a colour derived from the
  // name.
  import { avatarColor, initials } from "$lib/friends";

  let {
    name,
    emoji = null,
    size = 40,
    dim = false,
  }: {
    name: string;
    emoji?: string | null;
    size?: number;
    /** Offline: greyed out. */
    dim?: boolean;
  } = $props();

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
</style>
