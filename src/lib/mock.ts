// Browser demo only. All contacts and terminal events here are synthetic.
import type {
  ConnTarget,
  HostEntry,
  LayoutEvent,
  OutputEvent,
  RestoreEvent,
  Settings,
  StateEvent,
} from "./api";
import type { Api, Events } from "./backend";
import { emptyBook, type Peer } from "./contacts";

function stream<T>() {
  const listeners = new Set<(event: T) => void>();
  return {
    listen: async (callback: (event: T) => void) => {
      listeners.add(callback);
      return () => {
        listeners.delete(callback);
      };
    },
    emit: (e: T) => listeners.forEach((fn) => fn(e)),
  };
}
const encode = (s: string) => {
  const bytes = new TextEncoder().encode(s);
  let result = "";
  for (const b of bytes) result += String.fromCharCode(b);
  return btoa(result);
};
const key = (t: ConnTarget) =>
  t.kind === "local" ? "local" : t.kind === "alias" ? t.alias : t.host;
const pause = (time: number) => new Promise((r) => setTimeout(r, time));
const examples = [
  [
    "studio-lead",
    "compass",
    "local",
    "website",
    "先核对文档版本，再检查网站截图。两份文稿都准备好了。",
  ],
  [
    "release-notes",
    "chart",
    "orion",
    "website",
    "版本记录已就绪，正在等待权限确认。",
  ],
  ["web-tests", "leaf", "atlas", "website", "已整理页面截图，等你确认下一步。"],
  [
    "UX",
    "music",
    "local",
    "studio",
    "已调整 预览页 的排版，窄屏下的标题会自动换行。",
  ],
  ["Vega", "planet", "atlas", "lab", "已补充移动端的用例，正在检查剩余页面。"],
  [
    "Pixel",
    "lens",
    "orion",
    "lab",
    "文章、配图和说明已整理到 ~/papers/Pixel/。",
  ],
  ["design-kit", "peak", "atlas", "website", "昨天的记录已经归档。"],
  ["docs-team", "book", "orion", "website", "两处差异已列在报告里。"],
  ["Nova", "code", "local", "lab", "已有会话已打开。"],
];
export function createMockBackend(): { api: Api; events: Events } {
  const state = stream<StateEvent>(),
    layout = stream<LayoutEvent>(),
    output = stream<OutputEvent>(),
    restore = stream<RestoreEvent>();
  const hosts: HostEntry[] = [
    { id: "local", name: "本机", target: { kind: "local" }, source: "local" },
    ...["atlas", "orion"].map((alias): HostEntry => ({
      id: alias,
      name: alias,
      target: { kind: "alias", alias },
      source: "sshConfig",
    })),
  ];
  const peers = new Map<string, Peer[]>();
  const make = (
    host: string,
    session: string,
    command: string,
    directory: string,
  ) => {
    const all = peers.get(host) ?? [];
    if (all.some((p) => p.session === session)) throw Error("已存在同名会话");
    const idx = all.length;
    const peer = {
      identity: host + "-" + idx,
      session,
      sessionId: "$" + idx,
      paneId: "%" + idx,
      command,
      directory,
    };
    peers.set(host, [...all, peer]);
    return peer;
  };
  const book = emptyBook();
  book.groups = ["website", "studio", "lab", "misc"];
  const empty =
    new URLSearchParams(location.search).get("mockView") === "empty";
  examples.forEach(([name, avatar, hostId, group], i) => {
    const peer = make(
      hostId,
      name,
      i === 0 ? "claude" : "codex",
      "~/Projects/" + name,
    );
    if (!empty && i < 8)
      book.friends.push({
        name,
        avatar,
        hostId,
        id: peer.identity,
        peer,
        groups: [group],
        muted: false,
        pin: i === 0 ? 1 : 0,
        recent: Date.now() - i * 360000,
      });
  });
  const settings: Settings = {
    contacts: book,
    mutedHosts: [],
    hiddenHosts: [],
    workingHosts: [],
    terminalTheme: null,
    terminalFont: null,
    terminalFontSize: null,
  };
  const live = new Map<string, { peer: Peer; cols: number; rows: number }>();
  let permission = true;
  let seq = 0;
  const blocked = (peer: Peer) =>
    permission && peer.session === "release-notes";
  const room = (id: string) => {
    const conn = live.get(id);
    if (!conn) throw Error("会话已断开");
    return conn;
  };
  function emitLayout(id: string) {
    const { peer: p, cols, rows } = room(id);
    layout.emit({
      connId: id,
      sessionName: p.session,
      windows: [
        {
          id: "@0",
          index: 0,
          active: true,
          name: p.command,
          panes: [
            {
              id: p.paneId,
              index: 0,
              active: true,
              width: cols,
              height: rows,
              currentCommand: p.command,
              title: p.session,
            },
          ],
        },
      ],
    });
  }
  function initial(id: string) {
    const p = room(id).peer;
    const answer =
      examples.find((e) => e[0] === p.session)?.[4] ?? "新会话已就绪。";
    const lines = [
      "\x1b[1;32m● " +
        p.command +
        "\x1b[0m   \x1b[2m" +
        p.directory +
        "\x1b[0m",
      "",
    ];
    if (p.session === "studio-lead")
      lines.push(
        "❯ 今天先推进哪件事？请分别准备两份文稿。",
        "",
        "● " + answer,
        "",
        "  \x1b[1mweb-tests\x1b[0m",
        "  请对照昨天的页面截图，整理差异和对应时间点。",
        "",
        "  \x1b[1mrelease-notes\x1b[0m",
        "  请检查发布说明的版本号和下载链接。只读检查。",
        "",
      );
    else lines.push("● " + answer, "");
    lines.push(
      ...(blocked(p) ? ["Allow once?", "1. 允许一次    2. 拒绝"] : ["❯ "]),
    );
    restore.emit({
      connId: id,
      paneId: p.paneId,
      dataB64: encode(lines.join("\r\n")),
      alternate: false,
      cursorX: 2,
      cursorY: lines.length - 1,
    });
  }
  function write(id: string, text: string) {
    output.emit({
      connId: id,
      paneId: room(id).peer.paneId,
      dataB64: encode(text.replace(/\n/g, "\r\n")),
    });
  }
  let dictation: ((text: string) => void) | undefined;
  const api: Api = {
    dictate: async () =>
      new Promise<string>((resolve) => {
        dictation = resolve;
      }),
    stopDictation: async (cancel) => {
      dictation?.(cancel ? "" : "请把目前的进展整理成一份摘要。");
      dictation = undefined;
    },
    getSettings: async () => settings,
    saveContacts: async (book) => {
      settings.contacts = book;
    },
    listHosts: async () => [...hosts],
    discover: async (target) => [...(peers.get(key(target)) ?? [])],
    createFriend: async (t, n, d, p) => make(key(t), n, p, d),
    openFriend: async (t, p) => {
      if (!peers.get(key(t))?.some((x) => x.identity === p.identity))
        throw Error("需重新绑定");
      const id = "mock-" + ++seq;
      live.set(id, { peer: p, cols: 90, rows: 26 });
      setTimeout(() => {
        if (!live.has(id)) return;
        state.emit({ connId: id, status: "connected", message: null });
        emitLayout(id);
        initial(id);
        if (blocked(p)) write(id, "\x07");
      }, 80);
      return id;
    },
    disconnect: async (id) => {
      live.delete(id);
      state.emit({ connId: id, status: "disconnected", message: null });
    },
    resize: async (id, cols, rows) => {
      const c = room(id);
      c.cols = cols;
      c.rows = rows;
      emitLayout(id);
    },
    readDraft: async (_, path) =>
      "模拟文稿 · " + path + "\n请整理核查结果，回复摘要。",
    needsReview: async (id) => blocked(room(id).peer),
    previewForward: async (id) => {
      const p = room(id).peer;
      return {
        screen: blocked(p) ? "Allow once?  1. 允许一次  2. 拒绝" : "❯",
        token: id,
        problem: blocked(p) ? "正在等待权限确认，请前往该好友处理" : null,
      };
    },
    forward: async (id, text, token, screen) => {
      const p = await api.previewForward(id);
      if (p.problem || p.token !== token || p.screen !== screen)
        throw Error("目标状态已变化");
      await pause(150);
      write(id, text + "\n\n❯ ");
    },
    sendInput: async (id, _, text) => {
      if (blocked(room(id).peer)) throw Error("请先处理权限");
      write(id, text + "\n\n❯ ");
    },
    sendRaw: async (id, _, data) => {
      if (blocked(room(id).peer) && ["1", "2"].includes(data)) {
        permission = false;
        write(id, "\n已处理模拟请求。\n❯ ");
      } else write(id, data);
    },
    requestRestore: async (id) => initial(id),
    markHostWorking: async () => settings,
    setTerminalTheme: async (id) => {
      settings.terminalTheme = id;
      return { ...settings };
    },
    setTerminalFont: async (id, size) => {
      settings.terminalFont = id;
      settings.terminalFontSize = size;
      return { ...settings };
    },
    setHostHidden: async () => settings,
    setHostMuted: async () => settings,
    setAttentionCount: async () => {},
    setTrayStatus: async () => {},
    notify: async () => {},
    saveConnection: async (c) => {
      const saved = { ...c, id: "custom-" + ++seq };
      hosts.push({ ...saved, source: "saved" });
      return saved;
    },
    deleteConnection: async (id) => {
      const i = hosts.findIndex((h) => h.id === id);
      if (i >= 0) hosts.splice(i, 1);
    },
    testConnection: async () => ({
      ok: true,
      latencyMs: 20,
      os: "模拟机器",
      tmuxVersion: "3.6",
      claudeVersion: null,
      error: null,
    }),
    parseSshCommand: async (line) => ({
      kind: "alias",
      alias: line.split(" ").at(-1) ?? "",
    }),
    resolveHost: async (t) => ({
      hostname: key(t),
      user: "demo",
      port: 22,
      identityFiles: [],
      proxyJump: null,
    }),
  };
  return {
    api,
    events: {
      onOutput: output.listen,
      onLayout: layout.listen,
      onRestore: restore.listen,
      onState: state.listen,
    },
  };
}
