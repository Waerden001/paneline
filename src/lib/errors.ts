// Turns ssh / backend error text into a one-line, human summary plus cleaned-up details.
// No store or DOM access (used by ErrorView); the summaries follow the interface language.
import type { ConnTarget } from "./api";
import { t } from "./i18n.svelte";

export type ErrorKind =
  | "empty"
  | "paneline"
  | "noCommands"
  | "auth"
  | "dns"
  | "refused"
  | "timeout"
  | "unknown";

export interface ExplainedError {
  kind: ErrorKind;
  /** One line for people. May contain `code` spans in backticks. */
  summary: string;
  /** The original text with PaneLine's echoed remote scripts collapsed; "" when nothing is left to show. */
  details: string;
}

export interface ExplainOptions {
  /** Used in the "check that `ssh …` works" hint. */
  target?: ConnTarget | null;
  /** Whether the caller offers a "Hide host" action (changes the git-only summary). */
  canHide?: boolean;
}

const PANELINE_COMMAND = "<PaneLine command>";

/**
 * Collapse PaneLine's own remote scripts (`sh -c '…'`, single-line, never containing a single
 * quote) that servers echo back, e.g. git servers: "Invalid user (bob) attempting to run
 * 'sh -c 'PATH=…'' instead of a permitted command".
 */
export function stripScripts(text: string): string {
  return (
    text
      // Quoted by the server: 'sh -c '…'' (the closing '' is distinctive enough to span lines)
      .replace(/'sh -c '[^']*''/g, `'${PANELINE_COMMAND}'`)
      // Bare: sh -c '…'
      .replace(/sh -c '[^'\n]*'/g, PANELINE_COMMAND)
      // Truncated by the server (no closing quote before the end of the line).
      .replace(/'?sh -c '[^'\n]{24,}$/gm, `${PANELINE_COMMAND}…`)
  );
}

const NO_COMMANDS =
  /instead of a permitted command|PTY allocation request failed|shell request failed|This service allows|doesn'?t allow shell|does not (?:allow|provide) shell|Interactive logins are disabled|is not allowed to execute|unknown git\/gitolite command/i;

/** The command a user would type to reproduce the connection in a terminal. */
export function sshCommand(target: ConnTarget | null | undefined): string {
  if (!target) return "ssh <host>";
  if (target.kind === "alias") return `ssh ${target.alias}`;
  if (target.kind === "local") return "tmux";
  const parts = ["ssh"];
  if (target.port) parts.push("-p", String(target.port));
  if (target.identityFile) parts.push("-i", target.identityFile);
  if (target.proxyJump) parts.push("-J", target.proxyJump);
  parts.push(target.user ? `${target.user}@${target.host}` : target.host);
  return parts.join(" ");
}

export function explainError(
  text: string | null | undefined,
  opts: ExplainOptions = {},
): ExplainedError {
  const raw = (text ?? "").trim();
  if (!raw)
    return {
      kind: "empty",
      summary: t(
        "ssh 退出了，但没有给出错误信息。",
        "ssh exited without an error message.",
      ),
      details: "",
    };
  const details = stripScripts(raw);

  // PaneLine's own messages from the remote preamble ("PaneLine: tmux … too old").
  const lines = details.split("\n");
  const own = lines.findIndex((l) => /^PaneLine: /.test(l.trim()));
  if (own >= 0) {
    const rest = lines
      .filter((_, i) => i !== own)
      .join("\n")
      .trim();
    return { kind: "paneline", summary: lines[own].trim(), details: rest };
  }
  if (NO_COMMANDS.test(raw)) {
    const summary = t(
      "这台主机不执行命令，可能是只提供 git 的 SSH 服务器。",
      "This host doesn’t run commands; it may be a git-only SSH server.",
    );
    return {
      kind: "noCommands",
      summary: opts.canHide
        ? summary + t("要把它从列表里隐藏吗？", " Hide it from the list?")
        : summary,
      details,
    };
  }
  if (/Permission denied \(publickey/i.test(raw))
    return {
      kind: "auth",
      summary: t(
        `ssh 认证失败（没有被接受的密钥）。请先确认在终端里 \`${sshCommand(opts.target)}\` 能连上。`,
        `ssh couldn’t authenticate (no accepted key). Check that \`${sshCommand(opts.target)}\` works in your terminal.`,
      ),
      details,
    };
  if (/Could not resolve hostname/i.test(raw))
    return {
      kind: "dns",
      summary: t("找不到这个主机名。", "Host name not found."),
      details,
    };
  if (/Connection refused/i.test(raw))
    return {
      kind: "refused",
      summary: t(
        "主机拒绝了连接（sshd 在运行吗？）。",
        "The host refused the connection (is sshd running?).",
      ),
      details,
    };
  if (/timed out/i.test(raw))
    return {
      kind: "timeout",
      summary: t("主机没有响应。", "No response from the host."),
      details,
    };
  return { kind: "unknown", summary: t("ssh 失败", "ssh failed"), details };
}

/** Split a summary into text and `code` segments (odd indexes are code). */
export function codeSegments(summary: string): string[] {
  return summary.split("`");
}
