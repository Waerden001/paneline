// Keyboard shortcuts differ by platform: ⌘ on a Mac; Ctrl+Shift elsewhere, because plain Ctrl
// combinations (Ctrl+K, Ctrl+N, Ctrl+T…) belong to the program in the terminal.

export const isMac: boolean =
  typeof navigator !== "undefined" &&
  /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent);

/** The event carries the app's shortcut modifier and nothing else. */
export function isMod(e: KeyboardEvent): boolean {
  return isMac
    ? e.metaKey && !e.ctrlKey && !e.altKey
    : e.ctrlKey && e.shiftKey && !e.metaKey && !e.altKey;
}

/** How a shortcut is written for the user: `⌘K` on a Mac, `Ctrl+Shift+K` elsewhere. */
export function shortcut(key: string): string {
  return isMac ? `⌘${key}` : `Ctrl+Shift+${key}`;
}

/**
 * The letter or digit of a shortcut, from the physical key: with Shift held (the non-Mac
 * modifier) `e.key` is "!" for 1 and "K" for k.
 */
export function shortcutKey(e: KeyboardEvent): string {
  const m = /^(?:Key|Digit)(.)$/.exec(e.code);
  if (m) return m[1].toLowerCase();
  if (e.code === "Equal" || e.code === "NumpadAdd") return "+";
  if (e.code === "Minus" || e.code === "NumpadSubtract") return "-";
  return e.key.toLowerCase();
}
