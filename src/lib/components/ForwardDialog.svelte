<script lang="ts">
  import { onMount, tick } from "svelte";
  import { app, errText } from "$lib/stores/app.svelte";
  import { api } from "$lib/backend";
  import {
    ready,
    fixed,
    order,
    newLetter,
    resetRecipient,
    normalizeText,
    textProblem,
    type Contact,
    type Letter,
  } from "$lib/contacts";
  import Avatar from "./Avatar.svelte";
  let { source }: { source: Contact } = $props();
  let modal: HTMLDialogElement;
  let picker: HTMLInputElement;
  let path = $state("");
  let showPath = $state(false);
  let loading = $state(false);
  let error = $state("");
  const letters = $derived(app.letters.filter((l) => l.from === source.id));
  const destinations = $derived(
    app.book.friends.filter((f) => f.id !== source.id).sort(order),
  );
  const targets = $derived([
    ...new Set(letters.filter(ready).map((l) => l.to)),
  ]);
  const count = $derived(targets.length);
  const sending = $derived(letters.some((l) => l.status === "sending"));
  const host = $derived(app.host(source.hostId));
  const statuses = {
    draft: "待审阅",
    checking: "正在检查…",
    ready: "可发送",
    blocked: "已拦截",
    sending: "发送中…",
    sent: "已写入终端",
    unknown: "结果未知",
  };
  onMount(() => {
    modal.showModal();
    for (const l of letters)
      if (!fixed(l) && l.to) void app.inspectLetter(l, l.to);
  });
  function close() {
    if (sending || loading) return;
    // Keep only the draft and the chosen contact between reviews.
    for (const l of letters) if (!fixed(l)) resetRecipient(l, l.to);
    app.reviewOpen = false;
  }
  function remove(l: Letter) {
    l.revision++;
    app.letters = app.letters.filter((item) => item.id !== l.id);
  }
  async function add(text = "", origin = "新文稿") {
    const item = newLetter(source.id, text, origin);
    if (text && textProblem(item.text)) throw new Error(textProblem(item.text));
    const blank = letters.find((l) => !l.text && !l.to && !fixed(l));
    if (text && blank) {
      blank.text = item.text;
      blank.origin = origin;
    } else app.letters.push(item);
    await tick();
    modal
      .querySelectorAll("textarea")
      .item(letters.length - 1)
      ?.focus();
  }
  async function loadLocal() {
    loading = true;
    error = "";
    try {
      for (const file of Array.from(picker.files ?? [])) {
        if (file.size > 256 * 1024)
          throw new Error(file.name + " 超过 256 KiB");
        const text = new TextDecoder("utf-8", { fatal: true }).decode(
          await file.arrayBuffer(),
        );
        if (!text.trim()) throw new Error(file.name + " 为空");
        await add(text, "本机 · " + file.name);
      }
    } catch (e) {
      error = errText(e);
    } finally {
      loading = false;
      picker.value = "";
    }
  }
  async function loadPath() {
    if (!host || !path.trim() || loading) return;
    loading = true;
    error = "";
    try {
      const file = path.trim();
      const text = await api.readDraft(host.target, file);
      await add(text, host.name + " · " + file);
      path = "";
      showPath = false;
    } catch (e) {
      error = errText(e);
    } finally {
      loading = false;
    }
  }
  function visit(f: Contact) {
    close();
    void app.select(f);
  }
</script>

<dialog
  bind:this={modal}
  class="sheet"
  oncancel={(e) => {
    e.preventDefault();
    close();
  }}
  aria-label="转发文稿"
>
  <header class="edge">
    <div class="line">
      <Avatar name={source.name} avatar={source.avatar} size={30} />
      <h2>转发文稿 · {source.name}</h2>
    </div>
    <button
      class="quiet"
      disabled={sending || loading}
      aria-label="关闭"
      onclick={close}
    >
      ✕
    </button>
  </header>
  <div class="stack">
    <div class="line">
      <button class="btn" disabled={loading} onclick={() => add()}>
        ＋ 写一份
      </button>
      <button class="btn" disabled={loading} onclick={() => picker.click()}>
        打开本机文件
      </button>
      <input
        type="file"
        multiple
        hidden
        accept=".md,.txt,.rst,.markdown,text/plain,text/markdown"
        bind:this={picker}
        onchange={loadLocal}
      />
      <button
        class="btn"
        disabled={!host || loading}
        onclick={() => (showPath = !showPath)}
      >
        从对话机器读取
      </button>
      {#if app.shown?.draft}<button
          class="quiet"
          onclick={() =>
            add(app.shown?.draft, "输入框副本").catch(
              (e) => (error = errText(e)),
            )}
        >
          导入输入框
        </button>{/if}
    </div>
    {#if showPath}
      <div class="line">
        <span>{host?.name}</span>
        <input
          class="input grow"
          aria-label="文稿路径"
          placeholder="~/project/brief.md 或绝对路径"
          bind:value={path}
          disabled={loading}
        />
        <button
          class="btn"
          disabled={loading || !path.trim()}
          onclick={loadPath}
        >
          {loading ? "读取中…" : "读取"}
        </button>
      </div>
    {/if}
    <p class="hint">
      仅发送下方审定的正文。编辑副本不会改写原文件。文稿保留到本次应用退出。
    </p>
    {#if error}<div class="danger" role="alert">{error}</div>{/if}
    {#if !destinations.length}<p class="danger">
        请先在通讯录里添加收件好友。
      </p>{/if}
    {#each letters as l, i (l.id)}
      {@const target = app.friend(l.to)}
      <article>
        <div class="line">
          <span class="hint grow">{i + 1}　{l.origin}</span>
          <span
            class:danger={l.status === "blocked" || l.status === "unknown"}
            class:ok={ready(l) || l.status === "sent"}
            aria-live="polite"
          >
            {statuses[l.status]}
          </span>
          <button class="quiet" disabled={sending} onclick={() => remove(l)}>
            {l.status === "sent" ? "清除" : "移除"}
          </button>
        </div>
        {#if l.status !== "sent"}
          <textarea
            class="input"
            rows="3"
            aria-label={"文稿 " + (i + 1)}
            placeholder="写下文稿，或导入文件后在这里编辑…"
            value={l.text}
            oninput={(e) => (l.text = normalizeText(e.currentTarget.value))}
            readonly={fixed(l)}
            spellcheck="false"></textarea>
          {#if l.text && textProblem(l.text)}<p class="danger">
              {textProblem(l.text)}
            </p>{/if}
        {/if}
        <div class="line">
          {#if target}<Avatar
              name={target.name}
              avatar={target.avatar}
              size={28}
            />{/if}
          <select
            class="input grow"
            aria-label={"收件好友 " + (i + 1)}
            value={l.to}
            disabled={fixed(l)}
            onchange={(e) => app.inspectLetter(l, e.currentTarget.value)}
          >
            <option value="">选择收件好友</option>
            {#each destinations as f}<option value={f.id}>
                {f.name}
              </option>{/each}
          </select>
          {#if target}
            <button
              class="quiet"
              disabled={sending || loading}
              onclick={() => visit(target)}
            >
              查看对话 ↗
            </button>
            {#if !fixed(l)}
              <button
                class="quiet"
                disabled={l.status === "checking"}
                onclick={() => app.inspectLetter(l, l.to)}
              >
                重新检查
              </button>
            {/if}
          {/if}
          {#if !fixed(l)}
            <button
              class="btn"
              disabled={!ready(l) || sending || loading}
              onclick={() => app.sendLetters([l])}
            >
              确认发送
            </button>
          {/if}
        </div>
        {#if l.reason && l.status !== "sent"}<div class="danger" role="alert">
            {l.reason}
          </div>{/if}
        {#if l.preview && l.status !== "sent"}
          <details open>
            <summary class="hint">
              目标终端 · {app.host(target?.hostId ?? "")?.name} · {target?.peer
                .session}
              {target?.peer.paneId}
            </summary>
            <pre>{l.preview.screen}</pre>
          </details>
        {/if}
      </article>
    {/each}
  </div>
  <footer class="edge">
    <button class="btn" disabled={sending || loading} onclick={close}>
      返回对话
    </button>
    <span class="hint grow">
      {count
        ? "发给 " + targets.map((id) => app.friend(id)?.name).join("、")
        : "受阻的稿件不会自动补发"}
    </span>
    <button
      class="btn primary"
      disabled={!count || sending || loading}
      onclick={() => app.sendLetters(letters)}
    >
      确认发送全部就绪文稿 · {count}
    </button>
  </footer>
</dialog>

<style>
  dialog.sheet {
    width: min(740px, 94vw);
  }
  .sheet .stack {
    gap: 10px;
    padding-block: 12px;
  }
  article {
    display: flex;
    flex-direction: column;
    gap: 7px;
    padding: 8px 13px 11px;
    border: 1px solid var(--border);
    border-radius: 10px;
    background: var(--surface-2);
  }
  .sheet textarea {
    font-size: 14px;
    line-height: 1.6;
    resize: vertical;
    min-height: 66px;
    max-height: 38vh;
    field-sizing: content;
    user-select: text;
  }
  .ok {
    color: var(--green);
    font-weight: 550;
  }
  .sheet .line select {
    min-width: 125px;
  }
  pre {
    margin: 5px 0 0;
    white-space: pre-wrap;
    word-break: break-word;
    background: var(--grey-100);
    border-radius: 6px;
    padding: 8px;
    font: 12px/1.5 var(--mono);
    color: var(--text-2);
    max-height: 135px;
    overflow: auto;
  }
  .hint {
    word-break: break-word;
  }
</style>
