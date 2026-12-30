// Pure helpers for showing friends (agents): avatar initials and colour, the subtitle taken
// from the pane title, short paths and times. No state, no I/O.

/** Which agent program runs in the pane, for the avatar's corner badge. */
export type AgentKind = "claude" | "codex" | null;

export function agentKind(command: string): AgentKind {
  const c = command.toLowerCase();
  if (c.includes("claude")) return "claude";
  if (c.includes("codex")) return "codex";
  return null;
}

const SHELLS = new Set(["bash", "zsh", "sh", "fish", "dash", "ksh", "tcsh"]);
export const isShell = (command: string) => SHELLS.has(command.toLowerCase());

/**
 * One or two characters for the avatar: the first letters of the first two words of a name
 * split at `-`, `_`, `.` or spaces ("planner" -> "SC"), the first two letters of a single
 * word ("lemma" -> "Im"), or the first character of a CJK name.
 */
export function initials(name: string): string {
  const s = name.trim();
  if (!s) return "?";
  const first = Array.from(s)[0];
  if (/[^\u0000-\u024f]/.test(first)) return first;
  const words = s.split(/[-_.\s]+/).filter(Boolean);
  if (words.length >= 2)
    return (Array.from(words[0])[0] + Array.from(words[1])[0]).toUpperCase();
  const chars = Array.from(words[0] ?? s);
  return chars[0].toUpperCase() + (chars[1] ?? "");
}

/** Background colours for initials avatars (white text on each passes contrast). */
const AVATAR_COLORS = [
  "#3b6fe0",
  "#0e8f6e",
  "#c2551d",
  "#8a4fd3",
  "#c13b6b",
  "#0f7fa8",
  "#6b7a14",
  "#a8562f",
  "#4a59c9",
  "#1f8a4c",
  "#b0483f",
  "#7a5ea8",
];

/** A stable colour for a name. */
export function avatarColor(name: string): string {
  let h = 2166136261;
  for (const ch of name) {
    h ^= ch.codePointAt(0) ?? 0;
    h = Math.imul(h, 16777619);
  }
  return AVATAR_COLORS[(h >>> 0) % AVATAR_COLORS.length];
}

/** `/home/bob/a/b/c` -> `~/a/b/c`; long paths keep their last two segments. */
export function shortPath(cwd: string): string {
  if (!cwd) return "";
  let p = cwd.replace(/^\/(?:home|Users)\/[^/]+(?=\/|$)/, "~");
  const parts = p.split("/").filter(Boolean);
  if (parts.length > 3) {
    const tail = parts.slice(-2).join("/");
    p = (p.startsWith("~") ? "~/…/" : "/…/") + tail;
  }
  return p || "/";
}

/** The end of a long path (`…/drafts/file.md`): the part that tells files apart. */
export function tailPath(path: string, keep = 3): string {
  const parts = path.split("/").filter(Boolean);
  if (parts.length <= keep + 1) return path;
  return "…/" + parts.slice(-keep).join("/");
}

const baseName = (p: string) => p.split("/").filter(Boolean).pop() ?? "";

/**
 * The topic an agent put in its pane title, without the decoration around it: a leading status
 * glyph (Claude Code's ✳, a braille spinner frame, …) and Codex's trailing ` | <directory>`.
 * Empty when the title says nothing ("Claude Code", a bare host name from a shell).
 */
export function cleanTitle(title: string, key: string, cwd: string): string {
  let t = title
    .replace(/^[\s\u2800-\u28ff\u2720-\u273f\u25cb-\u25d3\u00b7*●○◌]+/u, "")
    .trim();
  const bar = t.lastIndexOf(" | ");
  if (bar >= 0) {
    const tail = t.slice(bar + 3).replace(/[.…]+$/, "");
    const names = [key, baseName(cwd)].filter(Boolean);
    if (names.some((n) => n === tail || n.startsWith(tail)))
      t = t.slice(0, bar).trim();
  }
  if (!t || t === "Claude Code" || t === key) return "";
  // A shell's default title is the host name (or user@host: path).
  if (/^[\w.-]+@[\w.-]+/.test(t) || /^[\w-]+(\.[\w-]+)+$/.test(t)) return "";
  return t;
}

/** What to show under a friend's name: its topic, else where it works. */
export function agentSubtitle(a: {
  title: string;
  key: string;
  cwd: string;
  command: string;
}): string {
  const t = isShell(a.command) ? "" : cleanTitle(a.title, a.key, a.cwd);
  return t || shortPath(a.cwd) || a.command;
}

/** `HH:mm` today, `昨天`, else `M/D` (and the year when it isn't this one). */
export function fmtWhen(unix: number, nowMs: number = Date.now()): string {
  if (!unix) return "";
  const d = new Date(unix * 1000);
  const now = new Date(nowMs);
  const day = (x: Date) =>
    new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(now) - day(d)) / 86400000);
  if (diff <= 0)
    return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  if (diff === 1) return "昨天";
  const md = `${d.getMonth() + 1}/${d.getDate()}`;
  return d.getFullYear() === now.getFullYear()
    ? md
    : `${d.getFullYear()}/${md}`;
}
