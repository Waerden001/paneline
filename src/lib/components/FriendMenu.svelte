<script lang="ts">
  // The actions on a friend, as one menu shared by the chat list (right-click, "⋯") and the
  // chat header. Opened by setting `app.friendMenu`.
  import { t } from "$lib/i18n.svelte";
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
        label: f.pinned ? t("取消置顶", "Unpin") : t("置顶", "Pin to top"),
        onselect: () => void app.setFriend(id, { pinned: !f.pinned }),
      },
      {
        label: t("修改备注名…", "Rename…"),
        onselect: () => (app.dialog = { kind: "rename", friendId: id }),
      },
      {
        label: t("设置头像…", "Set avatar…"),
        onselect: () => (app.dialog = { kind: "avatar", friendId: id }),
      },
      {
        label: t("消息免打扰", "Mute notifications"),
        checked: f.muted,
        onselect: () => void app.setFriend(id, { muted: !f.muted }),
      },
      { label: "", separator: true },
      { label: t("群组", "Groups"), heading: true },
      ...app.book.groups.map((g): MenuItem => ({
        label: g.name,
        checked: g.members.includes(id),
        onselect: () => void app.toggleMember(g.id, id),
      })),
      {
        label: t("新建群组…", "New group…"),
        onselect: () => (app.dialog = { kind: "group", id: null }),
      },
      { label: "", separator: true },
      {
        label: t("删除好友…", "Remove friend…"),
        onselect: () => (app.dialog = { kind: "remove", friendId: id }),
      },
    ];
    if (app.agentOf(f))
      out.push({
        label: t("结束会话…", "End session…"),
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
