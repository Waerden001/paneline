<script lang="ts">
  import { onMount } from "svelte";
  import { app } from "$lib/stores/app.svelte";
  import { validName, canonical } from "$lib/contacts";
  import Avatar from "./Avatar.svelte";
  let { close }: { close: () => void } = $props();
  let modal: HTMLDialogElement;
  let current = $state("");
  let name = $state("");
  let members = $state<string[]>([]);
  let confirm = $state(false);
  const valid = $derived(
    validName(name) &&
      !app.book.groups.some(
        (g) => g !== current && canonical(g) === canonical(name),
      ),
  );
  onMount(() => modal.showModal());
  function pick(value: string) {
    current = name = value;
    confirm = false;
    members = app.book.friends
      .filter((f) => f.groups.includes(value))
      .map((f) => f.id);
  }
  function save(remove = false) {
    const next = name.trim();
    app.book.groups = app.book.groups.filter((g) => g !== current);
    if (!remove) app.book.groups.push(next);
    for (const f of app.book.friends) {
      f.groups = f.groups.filter((g) => g !== current);
      if (!remove && members.includes(f.id)) f.groups.push(next);
    }
    app.saveBook();
    close();
  }
</script>

<dialog class="sheet" bind:this={modal} oncancel={close}>
  <header class="edge">
    <h2>管理分组</h2>
    <button class="quiet" aria-label="关闭" onclick={close}>✕</button>
  </header>
  <div class="stack">
    <div class="line">
      <button class="btn" class:primary={!current} onclick={() => pick("")}>
        ＋ 新建
      </button>
      {#each app.book.groups as g}<button
          class="btn"
          class:primary={current === g}
          onclick={() => pick(g)}
        >
          {g}
        </button>{/each}
    </div>
    <label class="field">
      分组名称<input
        class="input"
        placeholder="例如 website"
        bind:value={name}
        maxlength="24"
      />
    </label>
    {#if name && !valid}<span class="danger">请使用唯一的组名</span>{/if}
    <h3>成员 · {members.length}</h3>
    <div class="members">
      {#each app.book.friends as f}
        <label class="check">
          <input type="checkbox" value={f.id} bind:group={members} /><Avatar
            name={f.name}
            avatar={f.avatar}
            size={26}
          />{f.name}
        </label>
      {:else}<p class="hint">可先建组，再加入好友。</p>{/each}
    </div>
    {#if current}
      <div>
        <button
          class="quiet danger"
          onclick={() => {
            if (confirm) save(true);
            else confirm = true;
          }}
        >
          {confirm ? "确认解散，保留所有好友" : "解散分组"}
        </button>
      </div>
    {/if}
  </div>
  <footer class="edge">
    <button class="btn" onclick={close}>取消</button><button
      class="btn primary"
      disabled={!valid}
      onclick={() => save()}
    >
      保存
    </button>
  </footer>
</dialog>

<style>
  .members {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 12px;
    max-height: 38vh;
    overflow: auto;
  }
  .check {
    overflow-wrap: anywhere;
  }
</style>
