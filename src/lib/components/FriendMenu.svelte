<script lang="ts">
  // The actions on a friend, as one menu shared by the chat list (right-click, "⋯") and the
  // chat header. Opened by setting `app.friendMenu`.
  import { app } from "$lib/stores/app.svelte";
  import ContextMenu, { type MenuItem } from "./ContextMenu.svelte";

  const menu = $derived(app.friendMenu);
  const friend = $derived(app.friend(menu?.id));

  const items = $derived.by((): MenuItem[] => {
    const f = friend;
    if (!f) return [];
    const id = f.id;
    const out: MenuItem[] = [
      {
        label: f.pinned ? "取消置顶" : "置顶",
        onselect: () => void app.setFriend(id, { pinned: !f.pinned }),
      },
      {
        label: "修改备注名…",
        onselect: () => (app.dialog = { kind: "rename", friendId: id }),
      },
      {
        label: "设置头像…",
        onselect: () => (app.dialog = { kind: "avatar", friendId: id }),
      },
      {
        label: "消息免打扰",
        checked: f.muted,
        onselect: () => void app.setFriend(id, { muted: !f.muted }),
      },
      { label: "", separator: true },
      { label: "群组", heading: true },
      ...app.book.groups.map((g): MenuItem => ({
        label: g.name,
        checked: g.members.includes(id),
        onselect: () => void app.toggleMember(g.id, id),
      })),
      {
        label: "新建群组…",
        onselect: () => (app.dialog = { kind: "group", id: null }),
      },
      { label: "", separator: true },
      {
        label: "删除好友…",
        onselect: () => (app.dialog = { kind: "remove", friendId: id }),
      },
    ];
    if (app.agentOf(f))
      out.push({
        label: "结束会话…",
        destructive: true,
        onselect: () => (app.dialog = { kind: "kill", friendId: id }),
      });
    return out;
  });
</script>

{#if menu && friend}
  <ContextMenu
    x={menu.x}
    y={menu.y}
    {items}
    onclose={(restoreFocus) => {
      // Closed by a click elsewhere (possibly on the button that opened it), not by a choice.
      if (!restoreFocus)
        app.friendMenuClosed = { id: menu.id, at: performance.now() };
      app.friendMenu = null;
    }}
  />
{/if}
