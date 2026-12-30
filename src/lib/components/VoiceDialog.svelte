<script lang="ts">
  // Voice input settings: what turns a recording into text (the app itself with a downloaded
  // model, or a server the user names), the language spoken, and words to spell right.
  // Choices are saved as they are made; text fields when they lose the focus or the dialog closes.
  import type { VoiceModel, VoiceSettings } from "$lib/api";
  import { app } from "$lib/stores/app.svelte";
  import { voice } from "$lib/stores/voice.svelte";
  import { t } from "$lib/i18n.svelte";
  import { shortcut } from "$lib/platform";
  import Modal from "./Modal.svelte";
  import ConfirmButton from "./ConfirmButton.svelte";

  /** The built-in list the recogniser gets when the field is empty (see api.ts). */
  const BUILT_IN_WORDS =
    "tmux, session, agent, Claude Code, Codex, GitHub, release";

  let engine = $state<"local" | "server">("local");
  let language = $state<"" | "zh" | "en" | "auto">("");
  let serverUrl = $state("");
  let serverKey = $state("");
  let serverModel = $state("");
  let vocabulary = $state("");

  const status = $derived(voice.status);
  const models = $derived(status?.models ?? []);
  const active = $derived(voice.activeModel);
  const downloading = $derived(voice.download);

  function reset() {
    const v = app.settings.voice;
    engine = v.engine === "server" ? "server" : "local";
    language = v.language ?? "";
    serverUrl = v.serverUrl ?? "";
    serverKey = v.serverKey ?? "";
    serverModel = v.serverModel ?? "";
    vocabulary = v.vocabulary ?? "";
    void voice.refreshStatus();
  }

  /** Save the form if it differs from what is stored; empty fields are stored as null. */
  function commit() {
    const cur = app.settings.voice;
    const clean = (s: string) => s.trim() || null;
    const next: VoiceSettings = {
      engine: engine === "server" ? "server" : null,
      model: cur.model,
      language: language || null,
      serverUrl: clean(serverUrl),
      serverKey: clean(serverKey),
      serverModel: clean(serverModel),
      vocabulary: clean(vocabulary),
    };
    const changed = (Object.keys(next) as (keyof VoiceSettings)[]).some(
      // "local" and null are the same engine.
      (k) =>
        (next[k] ?? null) !==
        (k === "engine" && cur.engine === "local" ? null : (cur[k] ?? null)),
    );
    if (changed) void app.setVoice(next);
  }

  function useModel(m: VoiceModel) {
    commit();
    void app.setVoice({ ...app.settings.voice, model: m.id });
  }

  const mb = (bytes: number) => Math.round(bytes / 1_000_000);

  function modelName(id: string): string {
    if (id === "small") return t("小模型（small）", "Small");
    if (id === "large-v3-turbo")
      return t("大模型（large-v3-turbo）", "Large (v3 turbo)");
    return id;
  }
  function modelNote(id: string): string {
    if (id === "small")
      return t(
        "快：笔记本 CPU 上约 2 秒；错字较多。",
        "Fast: about 2 s on a laptop CPU; more typos.",
      );
    if (id === "large-v3-turbo")
      return t(
        "准：Apple 芯片上约 1 秒，纯 CPU 上 6–8 秒。",
        "Accurate: about 1 s on Apple silicon, 6–8 s on a CPU.",
      );
    return "";
  }
</script>

<Modal
  bind:open={
    () => voice.settingsOpen,
    (v) => {
      if (!v) commit();
      voice.settingsOpen = v;
    }
  }
  title={t("语音输入", "Voice input")}
  width={560}
  onopen={reset}
>
  <p class="hint">
    {t(
      `点输入框旁的麦克风（或按 ${shortcut("D")}）开始说，再点一次结束；识别出的文字进入输入框，改好再按 Shift+Enter 发送。`,
      `Click the microphone by the input (or press ${shortcut("D")}), speak, and click again; the words go into the input, to be edited and sent with Shift+Enter.`,
    )}
  </p>

  <fieldset class="engines">
    <legend>{t("识别方式", "Recognition")}</legend>
    <label class="choice" class:on={engine === "local"}>
      <input
        type="radio"
        name="voice-engine"
        value="local"
        bind:group={engine}
        disabled={status !== null && !status.local}
        onchange={commit}
      />
      <span class="choice-body">
        <span class="choice-title">{t("本地识别", "On this computer")}</span>
        <span class="choice-note">
          {t(
            "在本机识别，录音不离开这台电脑。",
            "Recognised here; the audio stays on this computer.",
          )}
        </span>
      </span>
    </label>
    <label class="choice" class:on={engine === "server"}>
      <input
        type="radio"
        name="voice-engine"
        value="server"
        bind:group={engine}
        onchange={commit}
      />
      <span class="choice-body">
        <span class="choice-title">{t("识别服务", "A server")}</span>
        <span class="choice-note">
          {t(
            "OpenAI 兼容的转写接口；录音会发送到下面填写的地址。",
            "An OpenAI-compatible transcription endpoint; the audio is sent to the address below.",
          )}
        </span>
      </span>
    </label>
  </fieldset>
  {#if status !== null && !status.local}
    <p class="hint">
      {t(
        "这个版本没有内置本地识别，只能使用识别服务。",
        "This build has no built-in recognition: only a server can be used.",
      )}
    </p>
  {/if}

  {#if engine === "local"}
    <section class="models" aria-label={t("语音模型", "Speech models")}>
      {#each models as m (m.id)}
        {@const dl = downloading?.id === m.id ? downloading : null}
        <div class="model" class:current={active?.id === m.id}>
          <div class="model-main">
            <div class="model-head">
              <span class="model-name">{modelName(m.id)}</span>
              <span class="size">{m.sizeMb} MB</span>
              {#if m.recommended}
                <span class="tag rec">{t("推荐", "Recommended")}</span>
              {/if}
              {#if m.installed}
                <span class="tag ok">{t("已安装", "Installed")}</span>
              {/if}
            </div>
            <div class="model-note">{modelNote(m.id)}</div>
            {#if dl}
              <div class="progress" role="status">
                <div
                  class="bar"
                  role="progressbar"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={dl.total > 0
                    ? Math.round((dl.done * 100) / dl.total)
                    : 0}
                >
                  <div
                    class="fill"
                    style:width="{dl.total > 0
                      ? Math.min(100, (dl.done * 100) / dl.total)
                      : 0}%"
                  ></div>
                </div>
                <span class="progress-text">
                  {#if dl.total > 0}
                    {mb(dl.done)} / {mb(dl.total)} MB · {Math.floor(
                      (dl.done * 100) / dl.total,
                    )}%
                  {:else}
                    {t("正在连接下载站…", "Connecting…")}
                  {/if}
                </span>
              </div>
            {/if}
          </div>
          <div class="model-actions">
            {#if dl}
              <button
                type="button"
                class="btn small"
                onclick={() => void voice.cancelDownload()}
              >
                {t("取消", "Cancel")}
              </button>
            {:else if m.installed}
              <label class="use">
                <input
                  type="radio"
                  name="voice-model"
                  checked={active?.id === m.id}
                  onchange={() => useModel(m)}
                />
                {t("使用", "Use")}
              </label>
              <ConfirmButton
                title={t("删除这个模型文件", "Delete this model file")}
                confirmLabel={t("确认删除？", "Delete?")}
                onconfirm={() => void voice.deleteModel(m.id)}
              >
                {t("删除", "Delete")}
              </ConfirmButton>
            {:else}
              <button
                type="button"
                class="btn small"
                disabled={!!downloading}
                onclick={() => void voice.startDownload(m.id)}
              >
                {t("下载", "Download")}
              </button>
            {/if}
          </div>
        </div>
      {:else}
        <p class="hint">{t("正在读取模型列表…", "Reading the models…")}</p>
      {/each}
      {#if voice.downloadError}
        <p class="field-error" role="alert">{voice.downloadError}</p>
      {/if}
      <p class="hint">
        {t(
          "模型从 Hugging Face 下载，连不上时自动改用镜像站。",
          "Models are downloaded from Hugging Face; a mirror is used automatically when it can’t be reached.",
        )}
      </p>
    </section>
  {:else}
    <section class="server">
      <label class="field">
        <span>{t("服务地址", "Server address")}</span>
        <input
          class="input mono"
          bind:value={serverUrl}
          placeholder="http://gpu-host:8000/v1"
          spellcheck="false"
          autocomplete="off"
          onchange={commit}
        />
      </label>
      <div class="pair">
        <label class="field">
          <span>{t("密钥（可选）", "Key (optional)")}</span>
          <input
            class="input mono"
            type="password"
            bind:value={serverKey}
            autocomplete="off"
            onchange={commit}
          />
        </label>
        <label class="field">
          <span>{t("模型名", "Model")}</span>
          <input
            class="input mono"
            bind:value={serverModel}
            placeholder="whisper-1"
            spellcheck="false"
            autocomplete="off"
            onchange={commit}
          />
        </label>
      </div>
    </section>
  {/if}

  <label class="field">
    <span>{t("说的语言", "Spoken language")}</span>
    <select class="input" bind:value={language} onchange={commit}>
      <option value="">{t("跟随界面", "Same as the interface")}</option>
      <option value="zh">中文</option>
      <option value="en">English</option>
      <option value="auto">{t("自动（较慢）", "Detect (slower)")}</option>
    </select>
  </label>

  <label class="field">
    <span>{t("常用词", "Vocabulary")}</span>
    <textarea
      class="input words"
      rows="2"
      bind:value={vocabulary}
      placeholder={BUILT_IN_WORDS}
      spellcheck="false"
      onchange={commit}></textarea>
  </label>
  <p class="hint">
    {t(
      "这里列出的名字和术语（用逗号分隔）会按这里的写法识别；留空则使用内置的词表。",
      "Names and terms listed here (comma-separated) are spelled this way; leave it empty for the built-in list.",
    )}
  </p>

  {#snippet footer()}
    <button
      type="button"
      class="btn primary"
      onclick={() => {
        commit();
        voice.settingsOpen = false;
      }}
    >
      {t("完成", "Done")}
    </button>
  {/snippet}
</Modal>

<style>
  fieldset {
    margin: 0;
    padding: 0;
    border: none;
    min-width: 0;
  }
  legend {
    padding: 0;
    margin-bottom: 6px;
    font-size: 12px;
    color: var(--text-2);
  }
  .engines {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px;
  }
  .engines legend {
    grid-column: 1 / -1;
  }
  .choice {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    padding: 9px 10px;
    border: 1px solid var(--border-strong);
    border-radius: 8px;
    background: var(--surface);
  }
  .choice.on {
    border-color: var(--accent);
    box-shadow: 0 0 0 3px var(--accent-soft);
  }
  .choice input {
    margin: 2px 0 0;
  }
  .choice:has(input:disabled) {
    opacity: 0.55;
  }
  .choice-body {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }
  .choice-title {
    font-size: 13px;
    font-weight: 600;
    color: var(--text-1);
  }
  .choice-note {
    font-size: 12px;
    line-height: 1.45;
    color: var(--text-3);
  }
  .models,
  .server {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .model {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 9px 10px;
    border: 1px solid var(--border);
    border-radius: 8px;
    background: var(--surface);
  }
  .model.current {
    border-color: var(--border-strong);
    background: var(--surface-2);
  }
  .model-main {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 3px;
  }
  .model-head {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 6px;
  }
  .model-name {
    font-size: 13px;
    font-weight: 600;
  }
  .size {
    font-size: 12px;
    color: var(--text-3);
    font-variant-numeric: tabular-nums;
  }
  .tag {
    padding: 0 6px;
    border-radius: 9px;
    font-size: 11px;
    line-height: 17px;
  }
  .tag.rec {
    background: var(--accent-soft);
    color: var(--accent-strong);
  }
  .tag.ok {
    border: 1px solid var(--ok-border);
    background: var(--ok-bg);
    color: var(--ok-text);
    line-height: 15px;
  }
  .model-note {
    font-size: 12px;
    line-height: 1.45;
    color: var(--text-3);
  }
  .model-actions {
    flex: none;
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .use {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: 12px;
    color: var(--text-2);
  }
  .use input {
    margin: 0;
  }
  .btn.small {
    height: 26px;
    padding: 0 10px;
    font-size: 12px;
  }
  .progress {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-top: 3px;
  }
  .bar {
    flex: 1;
    height: 5px;
    border-radius: 3px;
    background: var(--grey-200);
    overflow: hidden;
  }
  .fill {
    height: 100%;
    border-radius: 3px;
    background: var(--accent);
    transition: width 200ms linear;
  }
  .progress-text {
    flex: none;
    font-size: 11.5px;
    color: var(--text-2);
    font-variant-numeric: tabular-nums;
  }
  .pair {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 10px;
  }
  .words {
    resize: vertical;
    min-height: 48px;
    font-size: 12.5px;
  }
  @media (max-width: 560px) {
    .engines,
    .pair {
      grid-template-columns: 1fr;
    }
  }
</style>
