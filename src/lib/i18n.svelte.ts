// Interface language: Chinese (the default) or English. Every user-visible string is written
// at its place of use as `t("中文", "English")`; there are no keys to keep in sync.
//
// `t` reads reactive state, so a template, a `$derived` or an `$effect` that calls it updates
// when the language changes. Text that comes from ssh, tmux or the backend is shown as it
// arrives (the backend follows the same setting for its own messages).
import type { Language } from "./api";

/** The language is also kept here, so the window starts in it before the settings have loaded. */
const KEY = "paneline.lang";

function remembered(): Language {
  try {
    return localStorage.getItem(KEY) === "en" ? "en" : "zh";
  } catch {
    return "zh";
  }
}

const state = $state<{ lang: Language }>({ lang: remembered() });

export const i18n = {
  get lang(): Language {
    return state.lang;
  },
  /** `null` = the default (Chinese). */
  set(lang: Language | null | undefined): void {
    state.lang = lang === "en" ? "en" : "zh";
    if (typeof document !== "undefined")
      document.documentElement.lang = state.lang === "en" ? "en" : "zh-CN";
    try {
      localStorage.setItem(KEY, state.lang);
    } catch {
      // Only costs a moment in the default language at the next start.
    }
  },
};

/** The text in the current language. */
export function t(zh: string, en: string): string {
  return state.lang === "en" ? en : zh;
}
