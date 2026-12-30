<script lang="ts" module>
  // Local vector avatars, including machines without an emoji font.
  export const icons = [
    {
      id: "compass",
      name: "指南针",
      color: "#546ab2",
      path: "M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20ZM17 7l-3.2 6.8L7 17l3.2-6.8L17 7Zm-7 3 4 4",
    },
    {
      id: "leaf",
      name: "叶子",
      color: "#308865",
      path: "M4 17C0 6 15 7 20 3c2 12-3 19-13 16M3 22 15 10m-5 5v-4m2 2h4",
    },
    {
      id: "chart",
      name: "图表",
      color: "#3171a2",
      path: "M3 18V6m0 14h18M6 14l4-5 4 3 6-8m-5 0h5v5",
    },
    {
      id: "music",
      name: "音乐",
      color: "#b35644",
      path: "M9 17V5l11-2v12M9 9l11-2M9 17a3.5 3 0 1 1-7 0 3.5 3 0 1 1 7 0Zm11-2a3.5 3 0 1 1-7 0 3.5 3 0 1 1 7 0Z",
    },
    {
      id: "planet",
      name: "行星",
      color: "#8056a8",
      path: "M5 11a7 7 0 1 1 8 8m-5-1a7 7 0 0 1-3-6M5 12C-7 25 30 7 20 6l-2 .3",
    },
    {
      id: "lens",
      name: "相机",
      color: "#986381",
      path: "M2 8h5l2-3h6l2 3h5v12H2ZM16 14a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z",
    },
    {
      id: "peak",
      name: "山峰",
      color: "#3a7b80",
      path: "M2 19 10 5l5 9 3-5 5 10H2Zm5-9 3 2 2-3",
    },
    {
      id: "book",
      name: "书本",
      color: "#a77434",
      path: "M12 7Q7 4 2 5v14q5-1 10 2 5-3 10-2V5q-5-1-10 2v14",
    },
    {
      id: "moon",
      name: "月亮",
      color: "#465584",
      path: "M20 15A9 9 0 0 1 9 3a9 9 0 1 0 11 12Zm-2-12v6m-3-3h6",
    },
    {
      id: "code",
      name: "代码",
      color: "#526b7d",
      path: "M7 6 1 12l6 6m10-12 6 6-6 6M14 3l-4 18",
    },
  ];
</script>

<script lang="ts">
  import { initials } from "$lib/contacts";
  let {
    name,
    avatar = "",
    size = 39,
  }: { name: string; avatar?: string; size?: number } = $props();
  const hue = $derived(
    Array.from(name).reduce((n, c) => (n * 37 + c.codePointAt(0)!) % 360, 11),
  );
  const icon = $derived(icons.find((item) => item.id === avatar));
</script>

<span
  class="avatar"
  style:--color={icon?.color ?? "hsl(" + hue + " 40% 44%)"}
  style:--size={size + "px"}
  aria-hidden="true"
>
  {#if icon}
    <svg
      width="65%"
      height="65%"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-linecap="round"
      stroke-linejoin="round"
      stroke-width="1.65"
    >
      <path d={icon.path} />
    </svg>
  {:else}{initials(name)}{/if}
</span>

<style>
  .avatar {
    height: var(--size);
    width: var(--size);
    display: inline-grid;
    place-items: center;
    flex: none;
    background:
      linear-gradient(145deg, #ffffff25, transparent 60%, #0001), var(--color);
    color: #fff;
    border-radius: 24%;
    font-weight: 600;
    font-size: calc(var(--size) * 0.36);
    letter-spacing: -0.03em;
  }
</style>
