// WebView2 reports Win32 on x64 as well. Browser-only fixtures may also exercise this path.
export const windows =
  typeof navigator !== "undefined" && /^Win/.test(navigator.platform);
export const primaryKey = windows ? "Ctrl+" : "⌘";
export function primaryModifier(event: KeyboardEvent) {
  return (
    !event.altKey &&
    (windows
      ? event.ctrlKey && !event.metaKey
      : event.metaKey && !event.ctrlKey)
  );
}
