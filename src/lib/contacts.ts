/** Persist identities and membership, never transcripts, file bodies, or forwarding queues. */
export interface Peer {
  identity: string;
  sessionId: string;
  session: string;
  paneId: string;
  command: string;
  directory: string;
}
export interface Contact {
  id: string;
  hostId: string;
  peer: Peer;
  name: string;
  avatar: string;
  groups: string[];
  pin: number;
  muted: boolean;
  recent: number;
}
export interface Book {
  friends: Contact[];
  groups: string[];
  selected: string | null;
}
export interface Preview {
  token: string;
  screen: string;
  problem: string | null;
}
export interface Letter {
  id: string;
  from: string;
  origin: string;
  text: string;
  to: string;
  status:
    "draft" | "checking" | "blocked" | "ready" | "sending" | "sent" | "unknown";
  reason: string;
  preview?: Preview;
  connection?: string;
  identity?: string;
  revision: number;
}
export const emptyBook = (): Book => ({
  friends: [],
  groups: [],
  selected: null,
});
export const canonical = (v: string) =>
  v.trim().normalize("NFKC").toLowerCase();
export const matches = (f: Contact, host: string, query: string) =>
  canonical(
    [f.name, f.peer.session, host, f.peer.directory, ...f.groups].join(" "),
  ).includes(canonical(query));
export function order(a: Contact, b: Contact) {
  return (
    b.pin - a.pin ||
    b.recent - a.recent ||
    a.name.localeCompare(b.name, "zh-CN")
  );
}
export function initials(name: string) {
  const words = name
    .trim()
    .split(/[\s._-]+/)
    .filter(Boolean);
  return (
    words.length > 1
      ? words
          .slice(0, 2)
          .map((w) => Array.from(w)[0])
          .join("")
      : Array.from(name).slice(0, 2).join("")
  ).toUpperCase();
}
export function uniqueName(raw: string, names: string[]) {
  const base = Array.from(raw.trim() || "好友")
    .slice(0, 18)
    .join("");
  let next = base;
  for (let i = 2; names.some((n) => canonical(n) === canonical(next)); i++)
    next = base + " " + i;
  return next;
}
export function validName(name: string) {
  return (
    !!name.trim() &&
    Array.from(name.trim()).length <= 24 &&
    !/[\p{Cc}]/u.test(name)
  );
}
export function checkBook(book: Book) {
  if (!Array.isArray(book.groups) || !Array.isArray(book.friends))
    throw new Error("通讯录格式错误");
  const names = new Set<string>(),
    ids = new Set<string>(),
    peers = new Set<string>();
  for (const f of book.friends) {
    if (!validName(f.name) || names.has(canonical(f.name)))
      throw new Error("好友名需唯一且在 1 至 24 个字符之间");
    if (
      !f.id ||
      ids.has(f.id) ||
      !f.peer.identity ||
      peers.has(f.peer.identity)
    )
      throw new Error("这个会话窗格已经加入通讯录");
    if (
      !Array.isArray(f.groups) ||
      f.groups.some((g) => !book.groups.includes(g))
    )
      throw new Error("找不到分组");
    names.add(canonical(f.name));
    ids.add(f.id);
    peers.add(f.peer.identity);
  }
}
export const normalizeText = (text: string) =>
  text.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
export function textProblem(text: string) {
  if (!text.trim()) return "文稿为空";
  if (/[\x00-\x08\x0b-\x1f\x7f-\x9f]/.test(text)) return "文稿含有控制字符";
  if (new TextEncoder().encode(text).byteLength > 256 * 1024)
    return "文稿超过 256 KiB";
  return "";
}
export function newId() {
  // WKWebView may expose getRandomValues without randomUUID on a custom scheme.
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}
export function newLetter(from: string, text: string, origin: string): Letter {
  return {
    id: newId(),
    from,
    text: normalizeText(text),
    origin,
    to: "",
    status: "draft",
    reason: "",
    revision: 0,
  };
}
export const fixed = (l: Letter) =>
  ["sending", "sent", "unknown"].includes(l.status);
export function ready(l: Letter) {
  return (
    l.status === "ready" &&
    !!l.to &&
    l.to !== l.from &&
    !!l.preview &&
    !l.preview.problem &&
    !!l.connection &&
    !!l.identity &&
    !textProblem(l.text)
  );
}
export function resetRecipient(l: Letter, to: string) {
  if (fixed(l)) return;
  l.revision++;
  l.to = to;
  l.status = "draft";
  l.reason = "";
  l.preview = undefined;
  l.connection = undefined;
  l.identity = undefined;
}
/** Mark the entire batch synchronously. A second click cannot re-submit an in-flight item. */
export async function dispatch(
  letters: Letter[],
  deliver: (letter: Readonly<Letter>) => Promise<void>,
) {
  const selected = letters.filter(ready);
  const targets = new Set<string>();
  const jobs: Letter[] = [];
  for (const l of selected) {
    if (targets.has(l.identity!)) {
      l.status = "blocked";
      l.reason = "同一好友有多份文稿，请等上一份完成后重新检查";
      continue;
    }
    targets.add(l.identity!);
    l.status = "sending";
    jobs.push(l);
  }
  await Promise.all(
    jobs.map(async (l) => {
      try {
        await deliver({ ...l, preview: { ...l.preview! } });
        l.status = "sent";
        l.reason = "已写入终端";
        l.preview = undefined;
        l.text = "";
      } catch (e) {
        l.reason = e instanceof Error ? e.message : String(e);
        l.status = l.reason.includes("结果未知") ? "unknown" : "blocked";
      }
    }),
  );
}
