<script lang="ts">
  // Chat-list-footer button + popover: language, colour preset (the terminals and the whole
  // window follow it) and terminal font. A choice applies at once and is saved; Escape or a
  // click elsewhere closes the popover.
  import { tick } from "svelte";
  import { shortcut } from "$lib/platform";
  import { i18n, t } from "$lib/i18n.svelte";
  import { app } from "$lib/stores/app.svelte";
  import { voice } from "$lib/stores/voice.svelte";
  import { PRESETS, type TerminalPreset } from "$lib/themes";
  import {
    FONTS,
    FONT_SIZE_MAX,
    FONT_SIZE_MIN,
    installedFonts,
  } from "$lib/fonts";

  let open = $state(false);
  let trigger = $state<HTMLButtonElement | null>(null);
  let pop = $state<HTMLDivElement | null>(null);

  const current = $derived(app.termPreset.id);
  const font = $derived(app.termFont.id);
  const size = $derived(app.termFontSize);
  // Fonts installed on this Mac, plus the saved one even if it has since been removed.
  let available = $state<Set<string>>(new Set());
  const fontChoices = $derived(
    FONTS.filter((f) => available.has(f.id) || f.id === font),
  );
  const groups = $derived([
    {
      id: "light",
      label: t("浅色", "Light"),
      presets: PRESETS.filter((p) => !p.isDark),
    },
    {
      id: "dark",
      label: t("深色", "Dark"),
      presets: PRESETS.filter((p) => p.isDark),
    },
  ]);

  async function toggle() {
    open = !open;
    if (!open) return;
    available = installedFonts();
    await tick();
    pop
      ?.querySelector<HTMLButtonElement>(".card[aria-checked='true']")
      ?.focus();
  }

  function close(restoreFocus: boolean) {
    open = false;
    if (restoreFocus) trigger?.focus();
  }

  function pick(p: TerminalPreset) {
    void app.setTerminalTheme(p.id);
  }

  $effect(() => {
    if (!open) return;
    const onpointerdown = (e: PointerEvent) => {
      const el = e.target as Node | null;
      if (el && (pop?.contains(el) || trigger?.contains(el))) return;
      close(false);
    };
    const onkeydown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      close(!!pop?.contains(document.activeElement));
    };
    // Focus moving elsewhere (Tab, a dialog opening) also closes it.
    const onfocusin = (e: FocusEvent) => {
      const el = e.target as Node | null;
      if (el && (pop?.contains(el) || trigger?.contains(el))) return;
      close(false);
    };
    const onblur = () => close(false);
    document.addEventListener("pointerdown", onpointerdown, true);
    document.addEventListener("focusin", onfocusin);
    window.addEventListener("keydown", onkeydown, true);
    window.addEventListener("blur", onblur);
    return () => {
      document.removeEventListener("pointerdown", onpointerdown, true);
      document.removeEventListener("focusin", onfocusin);
      window.removeEventListener("keydown", onkeydown, true);
      window.removeEventListener("blur", onblur);
    };
  });
</script>

<div class="anchor">
  <button
    bind:this={trigger}
    type="button"
    class="btn trigger"
    class:active={open}
    title={t(
      "外观：语言、配色与字体",
      "Appearance: language, colours and font",
    )}
    aria-label={t("外观", "Appearance")}
    aria-haspopup="dialog"
    aria-expanded={open}
    onclick={toggle}
  >
    <svg
      width="15"
      height="15"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      stroke-width="1.25"
      aria-hidden="true"
    >
      <path
        d="M8 1.75a6.25 6.25 0 1 0 0 12.5c.9 0 1.35-.55 1.35-1.2 0-.35-.15-.65-.35-.9-.2-.25-.35-.55-.35-.9 0-.7.55-1.25 1.25-1.25h1.5a2.85 2.85 0 0 0 2.85-2.85C14.25 4.2 11.45 1.75 8 1.75z"
        stroke-linejoin="round"
      />
      <circle cx="4.6" cy="7.4" r="0.95" fill="currentColor" stroke="none" />
      <circle cx="6.6" cy="4.6" r="0.95" fill="currentColor" stroke="none" />
      <circle cx="9.9" cy="4.6" r="0.95" fill="currentColor" stroke="none" />
    </svg>
  </button>

  {#if open}
    <div
      class="pop"
      bind:this={pop}
      role="dialog"
      aria-label={t("外观", "Appearance")}
    >
      <header>
        <span class="title">{t("外观", "Appearance")}</span>
        <div
          class="seg"
          role="radiogroup"
          aria-label={t("界面语言", "Interface language")}
        >
          {#each [["zh", "中文"], ["en", "English"]] as const as [id, name] (id)}
            <button
              type="button"
              role="radio"
              aria-checked={i18n.lang === id}
              class:on={i18n.lang === id}
              onclick={() => void app.setLanguage(id)}
            >
              {name}
            </button>
          {/each}
        </div>
      </header>
      <p class="sub">
        {t(
          "整个窗口跟随所选配色：终端用它的调色板，其余部分由它的背景和文字颜色调出。",
          "The whole window follows the preset: terminals use its palette, the rest is mixed from its background and text colours.",
        )}
      </p>
      {#each groups as g (g.id)}
        <div class="group" role="radiogroup" aria-label={g.label}>
          <h3>{g.label}</h3>
          <div class="grid">
            {#each g.presets as p (p.id)}
              {@const th = p.theme}
              <button
                type="button"
                class="card"
                class:current={p.id === current}
                role="radio"
                aria-checked={p.id === current}
                title={p.name}
                onclick={() => pick(p)}
              >
                <span
                  class="preview mono"
                  style:background={th.background}
                  style:color={th.foreground}
                >
                  <span class="line">
                    <span style:color={th.blue}>~/src</span>
                    <span style:color={th.green}>❯</span>
                    ls<span class="cursor" style:background={th.cursor}></span>
                  </span>
                  <span class="line">
                    <span style:color={th.yellow}>4f2a9c1</span>
                    <span style:color={th.red}>fix</span> ui
                  </span>
                  <span class="chips" aria-hidden="true">
                    {#each [th.red, th.green, th.yellow, th.blue, th.magenta, th.cyan] as c, i (i)}
                      <span class="chip" style:background={c}></span>
                    {/each}
                  </span>
                </span>
                <span class="label">
                  <span class="name">{p.name}</span>
                  {#if p.id === current}
                    <svg
                      class="check"
                      width="12"
                      height="12"
                      viewBox="0 0 12 12"
                      aria-hidden="true"
                    >
                      <path
                        d="M2.5 6.2l2.4 2.3 4.6-5"
                        fill="none"
                        stroke="currentColor"
                        stroke-width="1.6"
                        stroke-linecap="round"
                        stroke-linejoin="round"
                      />
                    </svg>
                  {/if}
                </span>
              </button>
            {/each}
          </div>
        </div>
      {/each}
      <div class="fontrow">
        <label class="field">
          <span class="flabel">{t("终端字体", "Terminal font")}</span>
          <select
            value={font}
            onchange={(e) =>
              void app.setTerminalFont({ font: e.currentTarget.value })}
          >
            {#each fontChoices as f (f.id)}
              <option value={f.id} style:font-family={f.css}>
                {f.name}{available.has(f.id)
                  ? ""
                  : t("（未安装）", " (not installed)")}
              </option>
            {/each}
          </select>
        </label>
        <div class="field">
          <span class="flabel" id="fsize-label">{t("字号", "Size")}</span>
          <div class="stepper" role="group" aria-labelledby="fsize-label">
            <button
              type="button"
              class="btn step"
              aria-label={t("减小字号", "Smaller")}
              title={`${t("减小字号", "Smaller")} (${shortcut("−")})`}
              disabled={size <= FONT_SIZE_MIN}
              onclick={() => app.bumpFontSize(-1)}
            >
              −
            </button>
            <span class="num" aria-live="polite">{size}</span>
            <button
              type="button"
              class="btn step"
              aria-label={t("增大字号", "Larger")}
              title={`${t("增大字号", "Larger")} (${shortcut("+")})`}
              disabled={size >= FONT_SIZE_MAX}
              onclick={() => app.bumpFontSize(1)}
            >
              +
            </button>
          </div>
        </div>
      </div>
      <p class="hint">
        {t(
          `只列出这台电脑上已安装的字体。${shortcut("0")} 恢复默认字号。`,
          `Only fonts installed on this computer are listed. ${shortcut("0")} resets the size.`,
        )}
      </p>
      <div class="more">
        <button
          type="button"
          class="btn voice-link"
          onclick={() => {
            close(false);
            voice.openSettings();
          }}
        >
          {t("语音输入设置…", "Voice input settings…")}
        </button>
      </div>
    </div>
  {/if}
</div>

<style>
  .anchor {
    flex: none;
  }
  .trigger {
    width: 28px;
    padding: 0;
    color: var(--text-2);
  }
  .trigger svg {
    display: block;
  }
  .trigger.active {
    background: var(--grey-150);
    color: var(--text-1);
  }
  .pop {
    position: absolute;
    left: 8px;
    bottom: calc(100% + 6px);
    z-index: 50;
    width: 540px;
    padding: 12px 12px 14px;
    border: 1px solid var(--border-strong);
    border-radius: 10px;
    background: var(--float-bg);
    box-shadow:
      0 12px 32px var(--shadow-color),
      0 2px 6px var(--shadow-color);
  }
  header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 0 2px 6px;
  }
  .title {
    font-weight: 600;
    font-size: 13px;
  }
  .sub {
    margin: 0 2px 2px;
    color: var(--text-3);
    font-size: 11.5px;
    line-height: 1.45;
  }
  /* Language: a two-way switch. */
  .seg {
    display: inline-flex;
    padding: 2px;
    border-radius: 7px;
    background: var(--grey-150);
  }
  .seg button {
    height: 22px;
    padding: 0 10px;
    border: none;
    border-radius: 5px;
    background: transparent;
    color: var(--text-2);
    font-size: 12px;
    cursor: default;
  }
  .seg button.on {
    background: var(--float-bg);
    color: var(--text-1);
    font-weight: 500;
    box-shadow: 0 1px 2px var(--shadow-color);
  }
  .seg button:focus-visible {
    outline: 2px solid var(--focus-ring);
    outline-offset: 1px;
  }
  h3 {
    margin: 8px 2px 6px;
    font-size: 11px;
    font-weight: 500;
    color: var(--text-3);
  }
  .grid {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: 8px;
  }
  .card {
    display: flex;
    flex-direction: column;
    gap: 5px;
    min-width: 0;
    padding: 4px 4px 5px;
    border: 1px solid var(--border);
    border-radius: 8px;
    background: transparent;
    color: var(--text-1);
    text-align: left;
    cursor: default;
  }
  .card:hover {
    border-color: var(--border-strong);
    background: var(--hover-veil);
  }
  .card.current {
    border-color: var(--accent);
    box-shadow: 0 0 0 1px var(--accent);
  }
  .card:focus-visible {
    outline: 2px solid var(--focus-ring);
    outline-offset: 1px;
  }
  .preview {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 6px 7px 7px;
    border-radius: 5px;
    /* Keeps a preview distinguishable from a card of the same colour. */
    box-shadow: inset 0 0 0 1px var(--hover-veil);
    font-size: 10px;
    line-height: 13px;
    white-space: nowrap;
    overflow: hidden;
  }
  .line {
    overflow: hidden;
    text-overflow: clip;
  }
  .cursor {
    display: inline-block;
    width: 6px;
    height: 11px;
    margin-left: 2px;
    vertical-align: -2px;
  }
  .chips {
    display: flex;
    gap: 3px;
    margin-top: 3px;
  }
  .chip {
    width: 10px;
    height: 6px;
    border-radius: 2px;
  }
  .label {
    display: flex;
    align-items: center;
    gap: 4px;
    padding: 0 3px;
    font-size: 11.5px;
    font-weight: 500;
  }
  .name {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .check {
    flex: none;
    color: var(--accent);
  }
  .fontrow {
    display: flex;
    align-items: flex-end;
    gap: 12px;
    margin-top: 12px;
    padding-top: 12px;
    border-top: 1px solid var(--border);
  }
  .field {
    display: flex;
    flex-direction: column;
    gap: 5px;
  }
  .fontrow label.field {
    flex: 1;
    min-width: 0;
  }
  .flabel {
    font-size: 11px;
    font-weight: 500;
    color: var(--text-3);
  }
  select {
    height: 28px;
    padding: 0 8px;
    border: 1px solid var(--border-strong);
    border-radius: 6px;
    background: var(--surface);
    color: var(--text-1);
    font: inherit;
  }
  select:focus-visible {
    outline: 2px solid var(--focus-ring);
    outline-offset: 1px;
  }
  .stepper {
    display: flex;
    align-items: center;
    gap: 4px;
  }
  .step {
    width: 28px;
    height: 28px;
    padding: 0;
    font-size: 15px;
    line-height: 1;
  }
  .num {
    min-width: 26px;
    text-align: center;
    font-variant-numeric: tabular-nums;
    font-weight: 500;
  }
  .hint {
    margin: 8px 2px 0;
    font-size: 11px;
    color: var(--text-3);
  }
  .more {
    display: flex;
    margin-top: 12px;
    padding-top: 12px;
    border-top: 1px solid var(--border);
  }
  .voice-link {
    height: 28px;
    font-size: 12px;
  }
</style>
