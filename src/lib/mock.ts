// Browser-only mock backend for `npm run dev` outside Tauri. Never loaded inside the app
// (see backend.ts). It imitates the Rust side closely enough to exercise every UI path:
// hosts with a link each (one of them unreachable), a roster of agents per host (one working,
// one that goes quiet, one that rings the bell), an address book with friends and groups,
// chats that answer, a shell session with two windows (one split, one pane on the alternate
// screen), a failing Test, window actions and resizes, and a tmux session list per host.
//
// Forwarding: `deliver` answers like the backend (builder is at a permission prompt and
// refuses until a key is pressed in its chat; a shell refuses; the others take the message),
// two draft files can be read, and `window.__plMock.emitCard(e)` plays an agent's
// `paneline send` (`window.__plMock.restores()` counts the UI's restore requests). The saved outbox is cleared on every load unless the URL has `mockKeep`.
//
// Voice input: `small` is installed and `large-v3-turbo` downloads in about four seconds;
// `transcribe` checks that it got a WAV (16 kHz, 16 bit, mono) and answers a fixed sentence.
// `window.__plMock.lastWav()`, `.transcribes()` and `.inputs()` tell tests what it saw.
// `?mockNoLocalVoice` plays a build without the local engine.
//
// `?mockView=<name>` (see MOCK_VIEWS / runScenario below) puts the UI into one specific state so
// every screen can be screenshotted with headless Chrome, which can't click.
import type {
  AgentInfo,
  Book,
  CardEvent,
  ConnStatus,
  ConnTarget,
  Delivery,
  Friend,
  FriendPatch,
  HostDetails,
  HostEntry,
  HostRef,
  Language,
  LayoutEvent,
  NewFriend,
  OutputEvent,
  PaneInfo,
  RestoreEvent,
  RosterEvent,
  SavedConnection,
  SentNote,
  SessionInfo,
  Settings,
  StateEvent,
  TestResult,
  TmuxAction,
  VoiceDownloadEvent,
  VoiceSettings,
  VoiceStatus,
  WindowInfo,
} from "./api";
import { b64ToBytes } from "./api";
import type { Api, Events } from "./backend";

type Listener<T> = (e: T) => void;

interface MockPane {
  id: string;
  title: string;
  command: string;
  alternate: boolean;
  line: string;
  /** The pane runs an agent (Claude Code / Codex): input is a message, not a shell command. */
  agent?: MockAgent;
}
interface MockWindow {
  id: string;
  name: string;
  panes: MockPane[];
  activePane: number;
}
/** A roster entry plus what drives it over time. */
interface MockAgent extends AgentInfo {
  /** Busy until this time (ms); `Infinity` = always working. */
  workUntil: number;
  /** Rings the bell at this time (ms), once. */
  bellAt?: number;
  /** The prompt it is waiting at (a permission menu): messages are refused until it is answered. */
  asking?: string;
}
interface MockLink {
  hostId: string;
  /** Host name as the mock keys its data (`targetName`). */
  name: string;
  since: number;
  /** JSON of the last roster sent (a roster is only sent when it changes). */
  last: string;
}
interface MockConn {
  id: string;
  host: string;
  session: string;
  windows: MockWindow[];
  active: number;
  cols: number;
  rows: number;
}

const enc = new TextEncoder();
function b64(s: string): string {
  const bytes = enc.encode(s);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));
const PROMPT = "\x1b[1;34m~/src/paneline\x1b[0m \x1b[32m❯\x1b[0m ";
/** Visible width of PROMPT (cursor column after it). */
const PROMPT_W = 17;

export const MOCK_VIEWS = [
  "default",
  "chat",
  "empty",
  "noFriends",
  "noHosts",
  "search",
  "addFriends",
  "newAgent",
  "groupDialog",
  "groupFilter",
  "hostsPage",
  "friendMenu",
  "rename",
  "avatar",
  "killFriend",
  "offline",
  "unread",
  "approval",
  "outbox",
  "forward",
  "outboxBlocked",
  "hostDetails",
  "testOk",
  "testError",
  "resolveError",
  "newConnection",
  "newConnectionPaste",
  "newConnectionTest",
  "connecting",
  "reconnecting",
  "error",
  "vim",
  "split",
  "manyWindows",
  "longNames",
  "closeArmed",
  "notice",
  "multiConn",
  "sessions",
  "sessionsEmpty",
  "sessionsError",
  "sessionsKill",
  "raw",
  "rawOff",
  "hiddenGroup",
  "hostMenu",
  "gitHost",
  "gitHostDetails",
  "gitConnect",
  "notLoaded",
  "appearance",
  "themeDark",
  "voice",
  "voiceNoModel",
] as const;
export type MockView = (typeof MOCK_VIEWS)[number];

function currentView(): MockView {
  const v =
    typeof location === "undefined"
      ? null
      : new URLSearchParams(location.search).get("mockView");
  return (MOCK_VIEWS as readonly string[]).includes(v ?? "")
    ? (v as MockView)
    : "default";
}

const LONG_HOST =
  "build-runner-eu-west-1-c5-9xlarge-0042.ci.example-corporation.internal";
const LONG_SAVED =
  "Analytics warehouse — primary (eu-central-1, read-only replica)";
const LONG_SESSION = "release-2026.12-hotfix_branch";

const SSH_ERROR = [
  "Warning: Permanently added 'bastion.example.internal' (ED25519) to the list of known hosts.",
  "channel 0: open failed: connect failed: Name or service not known",
  "stdio forwarding failed",
  "kex_exchange_identification: Connection closed by remote host",
  "Connection closed by UNKNOWN port 65535",
].join("\n");
const RESOLVE_ERROR = [
  "/Users/bob/.ssh/config line 14: Bad configuration option: identityfle",
  "/Users/bob/.ssh/config: terminating, 1 bad configuration options",
].join("\n");
const SESSIONS_ERROR = [
  "Warning: Permanently added 'devbox.corp.example.com' (ED25519) to the list of known hosts.",
  "error connecting to /tmp/tmux-1000/default (Permission denied)",
].join("\n");
// A git-only server (gitolite / GitHub Enterprise style) that rejects every command and echoes
// PaneLine's remote script back. Built like the real scripts (protocol.rs, probe.rs).
const GIT_HOST = "git.example.com";
const GIT_HIDDEN = "github.example.com";
const PREAMBLE =
  'PATH="$HOME/.local/bin:$PATH"; v=$(tmux -V 2>/dev/null) || { echo "PaneLine: tmux is not installed on this host." >&2; exit 97; }; ' +
  'case "$v" in "tmux 0."*|"tmux 1."*|"tmux 2."*) echo "PaneLine: $v on this host is too old. PaneLine needs tmux 3.0 or newer (tested with 3.6a)." >&2; exit 98;; esac; ' +
  '[ -n "$LC_ALL$LC_CTYPE$LANG" ] || export LANG=C.UTF-8; ';
const LIST_SCRIPT =
  `sh -c '${PREAMBLE}out=$(tmux -u list-sessions -F "#{session_name}\x1f#{session_windows}\x1f#{session_attached}\x1f#{session_created}\x1f#{session_activity}" 2>&1) && printf "%s\\n" "$out" || ` +
  `case "$out" in *"no server running"*|*"error connecting"*) echo PL_NO_SERVER;; *) echo "$out" >&2; exit 1;; esac'`;
const ATTACH_SCRIPT = `sh -c '${PREAMBLE}exec tmux -u -C new-session -A -s paneline'`;
const TEST_SCRIPT =
  'sh -c \'echo PL_OK; echo "PL_OS=$(uname -sm 2>/dev/null)"; if [ -r /etc/os-release ]; then v=$(sed -n "s/^PRETTY_NAME=//p" /etc/os-release 2>/dev/null | head -n 1); ' +
  '[ -n "$v" ] && echo "PL_PRETTY=$v"; fi; v=$(tmux -V 2>/dev/null) && [ -n "$v" ] && echo "PL_TMUX=$v"; exit 0\'';
const gitRefusal = (script: string) =>
  `Invalid user (bob) attempting to run '${script}' instead of a permitted command`;
const RECONNECT_MESSAGE =
  "Connection to devbox.corp.example.com closed by remote host.\nclient_loop: send disconnect: Broken pipe";

export function createMockBackend(): { api: Api; events: Events } {
  const listeners = {
    output: new Set<Listener<OutputEvent>>(),
    state: new Set<Listener<StateEvent>>(),
    layout: new Set<Listener<LayoutEvent>>(),
    restore: new Set<Listener<RestoreEvent>>(),
    roster: new Set<Listener<RosterEvent>>(),
    card: new Set<Listener<CardEvent>>(),
    voiceDownload: new Set<Listener<VoiceDownloadEvent>>(),
  };
  /** Cards prepared before the UI subscribed. */
  const pendingCards: CardEvent[] = [];
  function emitCard(e: CardEvent) {
    if (listeners.card.size === 0) pendingCards.push(e);
    else listeners.card.forEach((cb) => cb(e));
  }
  const params =
    typeof location === "undefined"
      ? new URLSearchParams()
      : new URLSearchParams(location.search);
  if (typeof window !== "undefined") {
    // Every load starts with an empty outbox, unless the URL asks to keep it (reload tests).
    if (!params.has("mockKeep"))
      for (const k of ["paneline.outbox.v1", "paneline.outbox.origins.v1"])
        try {
          localStorage.removeItem(k);
        } catch {
          // storage unavailable: nothing to clear
        }
    (window as unknown as Record<string, unknown>).__plMock = {
      emitCard,
      restores: () => restoreRequests,
      // Voice input, for tests: the format of the last recording handed to `transcribe`,
      // how many were, and how many lines were sent to any terminal.
      lastWav: () => lastWav,
      settings: () => copySettings(),
      // The model files vanish behind the UI's back: the next `transcribe` refuses.
      dropModels: () => voiceInstalled.clear(),
      transcribes: () => transcribeCalls,
      inputs: () => inputCalls,
      // Everything sent as raw input (keys in raw mode, wheel reports), concatenated.
      raw: () => rawLog,
    };
  }
  function on<T>(set: Set<Listener<T>>, cb: Listener<T>) {
    set.add(cb);
    return Promise.resolve(() => {
      set.delete(cb);
    });
  }

  const view = currentView();
  const alias = (name: string): HostEntry => ({
    id: `ssh:${name}`,
    name,
    source: "sshConfig",
    target: { kind: "alias", alias: name },
  });
  const gitHosts = [alias(GIT_HOST), alias(GIT_HIDDEN)];
  const usual = [alias("devbox"), alias("gpu-box"), alias("archive")];
  const sshConfigHosts: HostEntry[] =
    view === "noHosts"
      ? []
      : view === "longNames"
        ? [...usual, alias(LONG_HOST), ...gitHosts]
        : view === "resolveError"
          ? [...usual, alias("broken"), ...gitHosts]
          : [...usual, ...gitHosts];
  // The built-in entry for this machine's own tmux (the backend always lists it).
  const localHost: HostEntry = {
    id: "local",
    name: "本机",
    source: "local",
    target: { kind: "local" },
  };
  // Per-Mac settings (settings.json): one git host hidden, only devbox known to work.
  // `?mockTheme=<id>` starts with a saved terminal theme (any string, to try unknown ids too).
  const savedTheme =
    typeof location === "undefined"
      ? null
      : new URLSearchParams(location.search).get("mockTheme");
  let settings: Settings = {
    hiddenHosts: [`ssh:${GIT_HIDDEN}`],
    mutedHosts: [],
    workingHosts: ["ssh:devbox", "ssh:gpu-box", "ssh:archive"],
    terminalTheme: savedTheme,
    terminalFont: null,
    terminalFontSize: null,
    // `?lang=en` starts in English (for screenshots).
    language:
      typeof location !== "undefined" &&
      new URLSearchParams(location.search).get("lang") === "en"
        ? "en"
        : null,
    voice: {
      engine: null,
      model: null,
      language: null,
      serverUrl: null,
      serverKey: null,
      serverModel: null,
      vocabulary: null,
    },
  };
  // ---- voice input: two models (one installed), a download that takes ~4 s, a fixed answer ----
  const VOICE_MODELS = [
    { id: "small", sizeMb: 190 },
    { id: "large-v3-turbo", sizeMb: 574 },
  ];
  /** `?mockNoLocalVoice`: a build without the local engine. */
  const voiceLocal = !params.has("mockNoLocalVoice");
  const voiceInstalled = new Set<string>(
    view === "voiceNoModel" ? [] : ["small"],
  );
  let voiceDl: {
    id: string;
    done: number;
    total: number;
    timer: ReturnType<typeof setInterval>;
  } | null = null;
  let lastWav: {
    channels: number;
    rate: number;
    bits: number;
    seconds: number;
  } | null = null;
  let transcribeCalls = 0;
  let inputCalls = 0;
  let rawLog = "";
  const emitVoice = (e: VoiceDownloadEvent) =>
    listeners.voiceDownload.forEach((cb) => cb(e));
  const voiceStatus = (): VoiceStatus => ({
    local: voiceLocal,
    models: VOICE_MODELS.map((m) => ({
      ...m,
      installed: voiceInstalled.has(m.id),
      recommended: m.id === "large-v3-turbo",
    })),
    downloading: voiceDl
      ? { id: voiceDl.id, done: voiceDl.done, total: voiceDl.total }
      : null,
  });
  const copySettings = (): Settings => ({
    ...settings,
    voice: { ...settings.voice },
    hiddenHosts: [...settings.hiddenHosts],
    mutedHosts: [...settings.mutedHosts],
    workingHosts: [...settings.workingHosts],
  });
  const isGit = (t: ConnTarget) =>
    t.kind === "alias" && (t.alias === GIT_HOST || t.alias === GIT_HIDDEN);
  let saved: SavedConnection[] =
    view === "noHosts"
      ? []
      : [
          {
            id: "saved-1",
            name: "staging",
            target: {
              kind: "manual",
              host: "staging.example.internal",
              user: "deploy",
              port: 2222,
              identityFile: "~/.ssh/id_ed25519",
              proxyJump: "bastion",
              options: [],
            },
          },
          ...(view === "longNames"
            ? [
                {
                  id: "saved-2",
                  name: LONG_SAVED,
                  target: {
                    kind: "manual",
                    host: "warehouse-primary.analytics.eu-central-1.example-corporation.internal",
                    user: "readonly_analytics_service",
                    port: 5022,
                    identityFile:
                      "~/.ssh/keys/analytics/warehouse-readonly-2026-rotation.ed25519",
                    proxyJump:
                      "jump-user@bastion-a.eu-central-1.example-corporation.internal:2222",
                    options: [],
                  },
                } satisfies SavedConnection,
              ]
            : []),
        ];
  const conns = new Map<string, MockConn>();
  const t0 = Math.floor(Date.now() / 1000);
  const tStart = Date.now();

  // ---- rosters: the agents on each host, as its link reports them ----
  let paneIds = 100;
  const agent = (
    key: string,
    command: string,
    cwd: string,
    title: string,
    ago: number,
    extra: Partial<MockAgent> = {},
  ): MockAgent => ({
    key,
    sessions: [`${key}-${paneIds - 58}`],
    aid: null,
    attached: 0,
    created: t0 - 9 * 86400 - ago,
    activity: t0 - ago,
    working: false,
    turnEnd: t0 - ago,
    bell: false,
    fullscreen: command === "codex",
    paneId: `%${paneIds++}`,
    command,
    cwd,
    title,
    windows: 1,
    workUntil: 0,
    ...extra,
  });
  const W = "/home/dev/work";
  const hostAgents = new Map<string, MockAgent[]>([
    [
      "devbox",
      [
        agent("planner", "claude", `${W}/planner`, "✳ weekly-planning", 150),
        agent("builder", "claude", "/srv/builds", "✳ release-build-0.9", 600, {
          bellAt: tStart + 7000,
          asking:
            "Do you want to proceed?\n❯ 1. Yes\n2. Yes, and don't ask again\n3. No",
        }),
        agent("reviewer", "claude", "/srv/reviews", "✳ review-api-changes", 0, {
          workUntil: tStart + 5000,
          working: true,
        }),
        agent("tester", "claude", "/srv/tests", "✳ flaky-test-triage", 1300),
        agent("etl", "claude", `${W}/etl`, "✳ nightly-import-backfill", 1200),
        agent(
          "songbook",
          "codex",
          `${W}/songbook`,
          "排查音频模型下载失败 | songbook",
          7200,
        ),
        agent(
          "lemma",
          "codex",
          `${W}/math/lemma`,
          "⠸ 整理第三章引理的证明 | lemma",
          0,
          { workUntil: Infinity, working: true },
        ),
        agent("prover", "claude", `${W}/math/prover`, "✳ Claude Code", 14700),
        agent(
          "topology",
          "codex",
          `${W}/math/topology`,
          "整理流形分类的笔记 | topology",
          35500,
          {
            sessions: ["topology-35", "topology-34", "topology-33"],
          },
        ),
        agent("scratch", "zsh", "/home/bob/src/paneline", "bob@devbox", 120, {
          sessions: ["scratch"],
          windows: 2,
        }),
        agent("contest", "claude", `${W}/contest`, "✳ round1-plan", 523000),
        agent(
          "exporter",
          "claude",
          `${W}/exporter`,
          "✳ 聊天记录导出工具",
          595000,
        ),
        agent(
          "spectral",
          "claude",
          `${W}/math/spectral-seq`,
          "✳ 谱序列计算",
          1340000,
        ),
        agent("factor", "bash", "/home/dev", "localhost.localdomain", 544000),
      ],
    ],
    [
      "gpu-box",
      [
        agent(
          "algebra",
          "codex",
          `${W}/math/algebra-fresh`,
          "证明或证伪原设问题 | algebra-fresh",
          35400,
        ),
        agent(
          "geometry",
          "codex",
          `${W}/math/geometry`,
          "阅读并执行极小性任务 | geometry",
          35400,
        ),
        agent("train-a", "claude", "/data/train/a", "✳ sweep-lr-warmup", 900),
      ],
    ],
  ]);
  if (view === "longNames")
    hostAgents
      .get("devbox")
      ?.push(
        agent(
          LONG_SESSION,
          "claude",
          `${W}/tests/ref/22-run-unified/very/deep/tree`,
          "✳ upstream-data-impact-assessment-for-the-whole-production-pipeline",
          60,
          { sessions: [LONG_SESSION] },
        ),
      );
  if (view === "sessionsEmpty") hostAgents.set("devbox", []);
  // ---- forwarding: draft files on the hosts, the `paneline` command, prepared cards ----
  const DRAFTS_DIR = `${W}/planner/drafts`;
  const DRAFT_FILES: Record<string, string> = {
    [`${DRAFTS_DIR}/builder-release-checklist.md`]: [
      "发布前检查（给 builder）",
      "",
      "全量预演已经通过，下面三点确认后请执行切换：",
      "",
      "1. 只切 api-v2 这一条线，其余线保持现状，等下周一再评估。",
      "2. 切换前先跑一次 dry-run，把输出贴在 STATUS.md 里；dry-run 与预演的结果逐位一致才继续。",
      "3. 切换后保留旧版本的产物至少三天，回滚步骤写进 DEPLOY.md。",
      "",
      "完成后在 STATUS.md 记一条检查点。",
    ].join("\n"),
    [`${DRAFTS_DIR}/reviewer-api-review.md`]: [
      "API 变更的评审（给 reviewer）",
      "",
      "builder 的切换确认后，请评审 api-v2 的改动：",
      "",
      "- 目录按 api_v2_YYYYMMDD 命名，manifest.yaml 自包含；",
      "- 对照接口文档逐项核对，结论写进 REVIEW.md；",
      "- 不要改动已发布的 v1 接口。",
      "",
      "有任何与文稿不一致的地方，先停下来告诉我。",
    ].join("\n"),
  };
  const cliHosts = new Set(["gpu-box"]);
  const preparedCards = (): CardEvent[] => [
    {
      hostId: "ssh:devbox",
      id: "20261229-231501-a1",
      from: "planner",
      to: "reviewer",
      source: `${DRAFTS_DIR}/reviewer-api-review.md`,
      body: DRAFT_FILES[`${DRAFTS_DIR}/reviewer-api-review.md`],
    },
    {
      hostId: "ssh:devbox",
      id: "20261229-231502-b7",
      from: "planner",
      to: "Builder",
      source: `${DRAFTS_DIR}/builder-release-checklist.md`,
      body: DRAFT_FILES[`${DRAFTS_DIR}/builder-release-checklist.md`],
    },
  ];
  let cardsPrepared = false;

  const LINK_ERRORS = new Map([
    [
      "archive",
      "ssh: connect to host archive.corp.example.com port 22: Operation timed out",
    ],
  ]);

  // ---- the address book (friends.json) and drafts ----
  let friendSeq = 1;
  const friend = (
    host: string,
    key: string,
    seenAgo: number,
    usedAgo: number,
    extra: Partial<Friend> = {},
  ): Friend => ({
    id: `f-${friendSeq++}`,
    hostId: `ssh:${host}`,
    key,
    name: key,
    avatar: null,
    pinned: false,
    muted: false,
    lastSeen: t0 - seenAgo,
    lastUsed: t0 - usedAgo,
    addedAt: t0 - 20 * 86400,
    ...extra,
  });
  let book: Book =
    view === "noHosts" || view === "noFriends"
      ? { friends: [], groups: [] }
      : {
          friends: [
            friend("devbox", "planner", 100, 200, { pinned: true }),
            friend("devbox", "builder", 500, 900),
            friend("devbox", "reviewer", 300, 1000),
            friend("devbox", "tester", 1000, 4000),
            friend("devbox", "etl", 1100, 3000),
            // Finished while you were away: unread from the start.
            friend("devbox", "songbook", 9000, 9500, { avatar: "🎹" }),
            friend("devbox", "lemma", 60, 5000),
            friend("devbox", "prover", 14000, 15000, { muted: true }),
            friend("devbox", "topology", 30000, 36000),
            friend("devbox", "scratch", 100, 86400),
            friend("gpu-box", "algebra", 30000, 40000),
            // Its host can't be reached.
            friend("archive", "old-notes", 90000, 200000, { name: "旧笔记" }),
            ...(view === "longNames"
              ? [friend("devbox", LONG_SESSION, 100, 10)]
              : []),
          ],
          groups: [],
        };
  const fid = (key: string) => book.friends.find((f) => f.key === key)?.id;
  if (book.friends.length > 0)
    book.groups = [
      {
        id: "g-1",
        name: "backend",
        members: ["planner", "builder", "reviewer", "tester", "etl"].flatMap(
          (k) => fid(k) ?? [],
        ),
      },
      {
        id: "g-2",
        name: "music",
        members: ["songbook"].flatMap((k) => fid(k) ?? []),
      },
      {
        id: "g-3",
        name: "math",
        members: ["lemma", "prover", "topology", "algebra"].flatMap(
          (k) => fid(k) ?? [],
        ),
      },
    ];
  const copyBook = (): Book => JSON.parse(JSON.stringify(book));
  const drafts: Record<string, string> = {};
  const draftFor = fid("etl");
  if (draftFor) drafts[draftFor] = "下一步先把 10 月的导入补齐，";
  let groupSeq = 10;

  const links = new Map<string, MockLink>();
  let ticker: ReturnType<typeof setInterval> | undefined;

  function rosterOf(l: MockLink): RosterEvent {
    if (Date.now() - l.since < 350)
      return {
        hostId: l.hostId,
        status: "connecting",
        message: null,
        agents: [],
      };
    const err = LINK_ERRORS.get(l.name);
    if (err)
      return { hostId: l.hostId, status: "error", message: err, agents: [] };
    const now = Date.now();
    const sec = Math.floor(now / 1000);
    const agents = (hostAgents.get(l.name) ?? []).map((a): AgentInfo => {
      const working = now < a.workUntil;
      if (working) a.activity = sec;
      else if (a.working) a.turnEnd = a.activity;
      a.working = working;
      if (a.bellAt && now >= a.bellAt) {
        a.bellAt = undefined;
        a.bell = true;
        a.activity = sec;
      }
      // PaneLine's own chat connections count as attached clients.
      const mine = [...conns.values()].filter(
        (c) => c.host === l.name && a.sessions.includes(c.session),
      ).length;
      const { workUntil: _w, bellAt: _b, ...info } = a;
      return { ...info, attached: mine };
    });
    return { hostId: l.hostId, status: "connected", message: null, agents };
  }

  function emitRoster(l: MockLink) {
    const e = rosterOf(l);
    const json = JSON.stringify(e);
    if (json === l.last) return;
    l.last = json;
    listeners.roster.forEach((cb) => cb(JSON.parse(json)));
  }

  function tick() {
    for (const l of links.values()) emitRoster(l);
  }

  /** The link of a host that is watched and reachable, or an error like the backend's. */
  function linked(hostId: string): MockLink {
    const l = links.get(hostId);
    if (!l) throw `not connected: ${hostId} (no link to this host)`;
    if (LINK_ERRORS.has(l.name))
      throw `not connected: ${hostId} (${LINK_ERRORS.get(l.name)})`;
    return l;
  }

  const agentBySession = (host: string, session: string) =>
    (hostAgents.get(host) ?? []).find((a) => a.sessions.includes(session));

  let seq = 1;
  let paneSeq = 1;
  let winSeq = 1;

  const newPane = (command = "zsh"): MockPane => ({
    id: `%${paneSeq++}`,
    title: "bob@devbox",
    command,
    alternate: false,
    line: "",
  });

  function paneSizes(
    c: MockConn,
    w: MockWindow,
  ): { width: number; height: number }[] {
    if (w.panes.length === 1) return [{ width: c.cols, height: c.rows }];
    const left = Math.floor((c.cols - 1) / 2);
    return w.panes.map((_, i) => ({
      width: i === 0 ? left : c.cols - left - 1,
      height: c.rows,
    }));
  }

  function emitLayout(c: MockConn) {
    const windows: WindowInfo[] = c.windows.map((w, wi) => {
      const sizes = paneSizes(c, w);
      const panes: PaneInfo[] = w.panes.map((p, pi) => ({
        id: p.id,
        index: pi,
        active: pi === w.activePane,
        width: sizes[pi].width,
        height: sizes[pi].height,
        title: p.title,
        currentCommand: p.command,
      }));
      return {
        id: w.id,
        index: wi,
        name: w.name,
        active: wi === c.active,
        panes,
      };
    });
    const e: LayoutEvent = { connId: c.id, sessionName: c.session, windows };
    listeners.layout.forEach((cb) => cb(e));
  }
  function emitState(
    connId: string,
    status: ConnStatus,
    message: string | null = null,
  ) {
    listeners.state.forEach((cb) => cb({ connId, status, message }));
  }
  function out(c: MockConn, p: MockPane, s: string) {
    const e: OutputEvent = { connId: c.id, paneId: p.id, dataB64: b64(s) };
    listeners.output.forEach((cb) => cb(e));
  }
  // What each pane was last drawn with: a real restore returns the pane's current screen, the
  // mock replays this (a pane is restored again whenever its size changes).
  const screens = new Map<string, { data: string; x: number; y: number }>();
  /** Restores asked for by the UI, for tests (`window.__plMock.restores()`). */
  let restoreRequests = 0;

  function restore(
    c: MockConn,
    p: MockPane,
    data: string,
    cursorX: number,
    cursorY: number,
  ) {
    screens.set(`${c.id}/${p.id}`, { data, x: cursorX, y: cursorY });
    const e: RestoreEvent = {
      connId: c.id,
      paneId: p.id,
      dataB64: b64(data),
      cursorX,
      cursorY,
      alternate: p.alternate,
    };
    listeners.restore.forEach((cb) => cb(e));
  }

  function vimScreen(c: MockConn): string {
    const lines = [
      "\x1b[1mfn\x1b[0m \x1b[34mmain\x1b[0m() {",
      '    \x1b[35mprintln!\x1b[0m(\x1b[32m"hello from paneline"\x1b[0m);',
      "}",
    ];
    const rows: string[] = [];
    for (let i = 0; i < c.rows - 1; i++)
      rows.push(lines[i] ?? "\x1b[34m~\x1b[0m");
    rows.push(
      `\x1b[7m src/main.rs                                   1,1  All \x1b[0m`,
    );
    return rows.join("\r\n");
  }

  function lsOutput(): string {
    return [
      "\x1b[1;34msrc\x1b[0m  \x1b[1;34msrc-tauri\x1b[0m  \x1b[1;34mstatic\x1b[0m  DESIGN.md  package.json  vite.config.js",
    ].join("\r\n");
  }

  const DIM = "\x1b[2m";
  const OFF = "\x1b[0m";
  /** What an agent's pane looks like when the chat opens: the tail of a conversation. */
  function agentScreen(a: MockAgent): string[] {
    const rule = DIM + "─".repeat(72) + OFF;
    if (a.command === "codex") {
      const body: Record<string, string[]> = {
        songbook: [
          "› 歌词页的和弦行在窄屏上和歌词错位了，修一下",
          "",
          "• 已定位：`ChordLine` 按固定字宽排版，中文歌词是全角。改为按音节测量后对齐。",
          "  \x1b[32m✓\x1b[0m 修改 src/songbook/ChordLine.tsx",
          "  \x1b[32m✓\x1b[0m 测试通过（42 passed）",
          "",
          "• 音频模型下载失败的原因是镜像源证书过期，已换源并重试成功。",
        ],
        lemma: [
          "› 第三章的引理 3.2 还缺哪一步？",
          "",
          "• 正在核对第二节的计算…",
          "  \x1b[2m⠸ Working (12m 41s · esc to interrupt)\x1b[0m",
        ],
      };
      const lines = body[a.key] ?? [
        `› 继续`,
        "",
        `• 上一步已完成，结果整理在 notes/${a.key}.md。`,
      ];
      return [...lines, "", "\x1b[1m▌\x1b[0m "];
    }
    const body: Record<string, string[]> = {
      planner: [
        `${DIM}>${OFF} 今天最该先处理哪件事？`,
        "",
        "\x1b[32m●\x1b[0m 下一件需要你处理的是 builder 的切换确认。",
        "",
        "  builder 12:40 说全量预演通过，在等你确认是否切换。",
        "  reviewer 的评审依赖这一步。",
        "",
        "  文稿已备好：drafts/builder-release-checklist.md",
        "  后面还有 2 件。",
      ],
      builder: [
        `${DIM}>${OFF} 按文稿执行切换的 dry-run`,
        "",
        "\x1b[32m●\x1b[0m 先做 dry-run，确认只影响 api-v2 这一条线。",
        "",
        "\x1b[32m●\x1b[0m \x1b[1mBash\x1b[0m(scripts/switch_incremental.sh --line api-v2 --dry-run)",
        "",
        "  Do you want to proceed?",
        "  \x1b[36m❯ 1. Yes\x1b[0m",
        "    2. Yes, and don’t ask again for this command",
        "    3. No, and tell Claude what to do differently (esc)",
      ],
      reviewer: [
        `${DIM}>${OFF} api-v2 的评审做完了吗？`,
        "",
        "\x1b[32m●\x1b[0m 评审意见写在 /srv/reviews/api_v2_20261229/REVIEW.md，",
        "  两处需要修改，其余可以合并。",
      ],
    };
    const lines = body[a.key] ?? [
      `${DIM}>${OFF} 进展如何？`,
      "",
      `\x1b[32m●\x1b[0m 上一步已完成，当前状态记录在 STATUS.md（${a.key}）。`,
    ];
    if (a.key === "builder") return lines;
    return [
      ...lines,
      "",
      rule,
      `${DIM}>${OFF} `,
      rule,
      `${DIM}  ⏵⏵ auto mode on${OFF}`,
    ];
  }
  /** Row and column of the input cursor in `agentScreen` output. */
  function agentCursor(a: MockAgent, lines: string[]): [number, number] {
    if (a.command === "codex") return [2, lines.length - 1];
    if (a.key === "builder") return [4, lines.length - 3];
    return [2, lines.length - 3];
  }

  function initialScreens(c: MockConn) {
    const a = c.windows[0]?.panes[0]?.agent;
    if (a) {
      const lines = agentScreen(a);
      const [x, y] = agentCursor(a, lines);
      // Like the real Codex, the mock one asks the terminal to report the mouse to it
      // (button-event tracking, SGR coordinates); a redraw carries the pane's modes.
      const modes = a.command === "codex" ? "\x1b[?1002h\x1b[?1006h" : "";
      restore(c, c.windows[0].panes[0], lines.join("\r\n") + modes, x, y);
      return;
    }
    const [w1, w2, ...rest] = c.windows;
    const shell = [
      "Last login: Fri Dec 18 09:12:44 2026 from 10.0.0.7",
      PROMPT + "ls",
      lsOutput(),
      PROMPT + "git log --oneline -3",
      "\x1b[33m4f2a9c1\x1b[0m (\x1b[1;36mHEAD -> \x1b[1;32mmain\x1b[0m) ui: composer and raw mode",
      "\x1b[33m91be03d\x1b[0m tmux: control-mode parser",
      "\x1b[33m0c7d5e2\x1b[0m ssh: resolve hosts via ssh -G",
      PROMPT,
    ];
    restore(c, w1.panes[0], shell.join("\r\n"), PROMPT_W, shell.length - 1);
    for (const w of rest) restore(c, w.panes[0], PROMPT, PROMPT_W, 0);
    if (!w2) return;
    const log = [
      PROMPT + "tail -f /var/log/app.log",
      "\x1b[2m09:14:02\x1b[0m \x1b[32mINFO\x1b[0m  server started on 127.0.0.1:8080",
      "\x1b[2m09:14:05\x1b[0m \x1b[32mINFO\x1b[0m  GET /health 200 0.4ms",
      "\x1b[2m09:14:11\x1b[0m \x1b[33mWARN\x1b[0m  slow query (212ms): SELECT * FROM jobs",
      "\x1b[2m09:14:19\x1b[0m \x1b[31mERROR\x1b[0m connection reset by peer",
      "",
    ];
    restore(c, w2.panes[0], log.join("\r\n"), 0, log.length - 1);
    restore(c, w2.panes[1], vimScreen(c), 0, 0);
  }

  function prompt(c: MockConn, p: MockPane, cmd: string) {
    const t = cmd.trim();
    if (t === "vim" || t === "htop" || t === "less") {
      p.alternate = true;
      p.command = t;
      out(c, p, "\x1b[?1049h\x1b[H\x1b[2J" + vimScreen(c) + "\x1b[H");
      emitLayout(c);
      return;
    }
    if (t === "clear") return out(c, p, "\x1b[H\x1b[2J" + PROMPT);
    if (t === "ls") return out(c, p, lsOutput() + "\r\n" + PROMPT);
    if (t === "") return out(c, p, PROMPT);
    out(
      c,
      p,
      `\x1b[2mmock: ran ${JSON.stringify(t.length > 60 ? t.slice(0, 60) + "…" : t)}\x1b[0m\r\n` +
        PROMPT,
    );
  }

  function find(connId: string, paneId: string) {
    const c = conns.get(connId);
    if (!c) throw new Error(`unknown connection ${connId}`);
    for (const w of c.windows) {
      const p = w.panes.find((x) => x.id === paneId);
      if (p) return { c, w, p };
    }
    throw new Error(`unknown pane ${paneId}`);
  }

  const targetName = (t: ConnTarget) =>
    t.kind === "alias" ? t.alias : t.kind === "local" ? "local" : t.host;
  const hostEntries = (): HostEntry[] => [
    // Like the backend, the local host's name follows the language.
    ...(view === "noHosts"
      ? []
      : [
          {
            ...localHost,
            name: settings.language === "en" ? "This computer" : "本机",
          },
        ]),
    ...sshConfigHosts,
    ...saved.map((s): HostEntry => ({
      id: s.id,
      name: s.name,
      source: "saved",
      target: s.target,
    })),
  ];

  /** An agent received a message: it works for a few seconds, then its turn ends. */
  function agentReply(c: MockConn, p: MockPane, a: MockAgent, text: string) {
    const shown = text.replace(/\n/g, "\r\n  ");
    a.workUntil = Date.now() + 4000;
    a.bell = false;
    tick();
    out(
      c,
      p,
      `\r\x1b[K${DIM}>${OFF} ${shown}\r\n\r\n\x1b[2m✻ Thinking…\x1b[0m`,
    );
    setTimeout(() => {
      if (!conns.has(c.id)) return;
      out(
        c,
        p,
        `\r\x1b[K\x1b[32m●\x1b[0m mock：收到（${Array.from(text).length} 个字），已处理。\r\n\r\n${a.command === "codex" ? "\x1b[1m▌\x1b[0m " : `${DIM}>${OFF} `}`,
      );
    }, 4000);
  }
  const connsOf = (host: string, session: string) =>
    [...conns.values()].filter((c) => c.host === host && c.session === session);

  const api: Api = {
    listHosts: async () => hostEntries(),

    // ---- roster ----
    watchHosts: async (hosts: HostRef[]) => {
      const want = new Set(hosts.map((h) => h.id));
      for (const id of [...links.keys()]) if (!want.has(id)) links.delete(id);
      for (const h of hosts)
        if (!links.has(h.id))
          links.set(h.id, {
            hostId: h.id,
            name: targetName(h.target),
            since: Date.now(),
            last: "",
          });
      tick();
      setTimeout(tick, 400);
      ticker ??= setInterval(tick, 1000);
      // An agent ran `paneline send` twice, shortly after the links came up.
      if ((view === "outbox" || view === "outboxBlocked") && !cardsPrepared) {
        cardsPrepared = true;
        setTimeout(() => preparedCards().forEach(emitCard), 900);
      }
    },
    refreshRoster: async (hostId: string) => {
      const l = links.get(hostId);
      if (l) emitRoster(l);
    },
    createAgent: async (
      hostId: string,
      name: string,
      cwd: string | null,
      command: string | null,
    ) => {
      await delay(300);
      const l = linked(hostId);
      const list = hostAgents.get(l.name) ?? [];
      if (list.some((a) => a.key === name || a.sessions.includes(name)))
        throw `duplicate session: ${name}`;
      const cmd = command?.split(/\s+/)[0] || "zsh";
      list.push(
        agent(
          name,
          cmd,
          cwd?.replace(/^~/, "/home/bob") || "/home/bob",
          "",
          0,
          {
            sessions: [name],
            title: cmd === "claude" ? "✳ Claude Code" : "",
            workUntil: Date.now() + 2500,
            working: true,
          },
        ),
      );
      hostAgents.set(l.name, list);
    },
    killAgent: async (hostId: string, sessions: string[]) => {
      await delay(250);
      const l = linked(hostId);
      const list = hostAgents.get(l.name) ?? [];
      hostAgents.set(
        l.name,
        list.filter((a) => !a.sessions.some((x) => sessions.includes(x))),
      );
      // Like the backend: tmux sends a bare %exit to attached clients, which ends in "disconnected".
      for (const c of [...conns.values()])
        if (c.host === l.name && sessions.includes(c.session)) {
          conns.delete(c.id);
          emitState(c.id, "disconnected", "tmux exited: session killed");
        }
      emitRoster(l);
    },
    tagAgent: async (hostId: string, sessions: string[], aid: string) => {
      const l = linked(hostId);
      for (const a of hostAgents.get(l.name) ?? [])
        if (a.sessions.some((x) => sessions.includes(x))) a.aid = aid;
    },

    // ---- address book ----
    getBook: async () => copyBook(),
    addFriends: async (items: NewFriend[]) => {
      await delay(60);
      const taken = (n: string) =>
        book.friends.some((f) => f.name.toLowerCase() === n.toLowerCase());
      for (const it of items) {
        if (
          book.friends.some((f) => f.hostId === it.hostId && f.key === it.key)
        )
          continue;
        let name = it.name.trim() || it.key;
        if (taken(name)) name = `${name}@${it.hostName}`;
        for (let i = 2; taken(name); i++)
          name = `${it.name}@${it.hostName} ${i}`;
        const now = Math.floor(Date.now() / 1000);
        book.friends.push({
          id: `f-${friendSeq++}`,
          hostId: it.hostId,
          key: it.key,
          name,
          avatar: null,
          pinned: false,
          muted: false,
          lastSeen: 0,
          lastUsed: 0,
          addedAt: now,
        });
      }
      return copyBook();
    },
    updateFriend: async (id: string, patch: FriendPatch) => {
      await delay(40);
      const f = book.friends.find((x) => x.id === id);
      if (!f) throw `no such friend: ${id}`;
      if (patch.name !== undefined) {
        const n = patch.name.trim();
        if (!n) throw "a friend needs a name";
        if (
          book.friends.some(
            (x) => x.id !== id && x.name.toLowerCase() === n.toLowerCase(),
          )
        )
          throw `another friend is already named “${n}”`;
        f.name = n;
      }
      if (patch.avatar !== undefined) f.avatar = patch.avatar || null;
      if (patch.pinned !== undefined) f.pinned = patch.pinned;
      if (patch.muted !== undefined) f.muted = patch.muted;
      if (patch.key !== undefined) f.key = patch.key;
      if (patch.lastUsed !== undefined) f.lastUsed = patch.lastUsed;
      return copyBook();
    },
    removeFriend: async (id: string) => {
      await delay(40);
      book.friends = book.friends.filter((f) => f.id !== id);
      for (const g of book.groups)
        g.members = g.members.filter((m) => m !== id);
      delete drafts[id];
      return copyBook();
    },
    saveGroup: async (id: string | null, name: string, members: string[]) => {
      await delay(40);
      const n = name.trim();
      if (!n) throw "a group needs a name";
      if (
        book.groups.some(
          (g) => g.id !== id && g.name.toLowerCase() === n.toLowerCase(),
        )
      )
        throw `another group is already named “${n}”`;
      const known = new Set(book.friends.map((f) => f.id));
      const list = [...new Set(members)].filter((m) => known.has(m));
      const g = book.groups.find((x) => x.id === id);
      if (g) {
        g.name = n;
        g.members = list;
      } else
        book.groups.push({ id: `g-${groupSeq++}`, name: n, members: list });
      return copyBook();
    },
    deleteGroup: async (id: string) => {
      await delay(40);
      book.groups = book.groups.filter((g) => g.id !== id);
      return copyBook();
    },
    markSeen: async (seen: Record<string, number>) => {
      for (const f of book.friends)
        if (seen[f.id] !== undefined)
          f.lastSeen = Math.max(f.lastSeen, seen[f.id]);
    },
    // ---- forwarding ----
    deliver: async (
      hostId: string,
      session: string,
      text: string,
      note: SentNote,
    ): Promise<Delivery> => {
      const l = linked(hostId);
      const a = agentBySession(l.name, session);
      if (!a) throw `can't find session: ${session}`;
      await delay(300);
      if (a.asking) return { status: "waitingApproval", excerpt: a.asking };
      if (["bash", "zsh", "sh", "fish"].includes(a.command))
        return { status: "shell", command: a.command };
      console.info(
        `[deliver] ${note.from ?? "you"} → ${note.to}${note.source ? ` (${note.source})` : ""}: ${text.length} chars`,
      );
      const c = [...conns.values()].find(
        (x) => x.host === l.name && a.sessions.includes(x.session),
      );
      const p = c?.windows[0]?.panes[0];
      if (c && p?.agent) agentReply(c, p, a, text);
      else {
        a.workUntil = Date.now() + 4000;
        a.bell = false;
        tick();
      }
      return { status: "delivered" };
    },
    publishFriends: async (hostId: string, names: string[]) => {
      linked(hostId);
      console.info(`[publishFriends] ${hostId}: ${names.length} names`);
    },
    readRemoteText: async (target: ConnTarget, cwd: string, path: string) => {
      await delay(300);
      const name = targetName(target);
      if (LINK_ERRORS.has(name)) throw LINK_ERRORS.get(name);
      const abs = path.startsWith("/")
        ? path
        : path.startsWith("~/")
          ? `/home/bob/${path.slice(2)}`
          : `${cwd.replace(/\/+$/, "")}/${path.replace(/^\.\//, "")}`;
      const text = DRAFT_FILES[abs];
      if (text === undefined) throw `文件不存在：${abs}`;
      return text;
    },
    installCli: async (target: ConnTarget) => {
      await delay(700);
      const name = targetName(target);
      if (isGit(target)) throw gitRefusal(TEST_SCRIPT);
      if (LINK_ERRORS.has(name)) throw LINK_ERRORS.get(name);
      cliHosts.add(name);
    },
    cliInstalled: async (target: ConnTarget) => {
      await delay(250);
      const name = targetName(target);
      if (isGit(target)) throw gitRefusal(TEST_SCRIPT);
      if (LINK_ERRORS.has(name)) throw LINK_ERRORS.get(name);
      return cliHosts.has(name);
    },

    getDrafts: async () => ({ ...drafts }),
    setDraft: async (friendId: string, text: string) => {
      if (text) drafts[friendId] = text;
      else delete drafts[friendId];
    },

    resolveHost: async (target: ConnTarget): Promise<HostDetails> => {
      await delay(120);
      if (target.kind === "alias" && target.alias === "broken")
        throw RESOLVE_ERROR;
      if (isGit(target) && target.kind === "alias")
        return {
          hostname: target.alias,
          user: "git",
          port: 22,
          identityFiles: ["~/.ssh/id_ed25519"],
          proxyJump: null,
        };
      if (target.kind === "alias")
        // No IdentityFile in the config and no default key file on disk: ssh-agent only.
        return {
          hostname: "devbox.corp.example.com",
          user: "bob",
          port: 22,
          identityFiles: [],
          proxyJump: null,
        };
      if (target.kind === "local") throw "the local host has no ssh settings";
      return {
        hostname: target.host,
        user: target.user ?? "bob",
        port: target.port ?? 22,
        identityFiles: target.identityFile
          ? target.port === 5022
            ? [
                target.identityFile,
                "~/.ssh/id_ed25519",
                "~/.ssh/id_rsa",
                "~/.ssh/id_ecdsa",
              ]
            : [target.identityFile, "~/.ssh/id_rsa"]
          : ["~/.ssh/id_ed25519"],
        proxyJump: target.proxyJump,
      };
    },
    parseSshCommand: async (cmdline: string): Promise<ConnTarget> => {
      const words = cmdline.trim().split(/\s+/).filter(Boolean);
      if (words[0] === "ssh") words.shift();
      let host: string | null = null;
      let user: string | null = null;
      let port: number | null = null;
      let identityFile: string | null = null;
      let proxyJump: string | null = null;
      for (let i = 0; i < words.length; i++) {
        const w = words[i];
        if (w === "-p") port = Number(words[++i]);
        else if (w === "-i") identityFile = words[++i];
        else if (w === "-l") user = words[++i];
        else if (w === "-J") proxyJump = words[++i];
        else if (w.startsWith("-")) throw `unsupported ssh option: ${w}`;
        else if (host) throw "a remote command is not allowed";
        else if (w.includes("@")) [user, host] = w.split("@", 2);
        else host = w;
      }
      if (!host) throw "no host in command";
      if (!user && !port && !identityFile && !proxyJump && host === "devbox")
        return { kind: "alias", alias: host };
      return {
        kind: "manual",
        host,
        user,
        port,
        identityFile,
        proxyJump,
        options: [],
      };
    },
    saveConnection: async (conn: SavedConnection) => {
      const s = { ...conn, id: conn.id || `saved-${Date.now()}` };
      saved = [...saved.filter((x) => x.id !== s.id), s];
      return s;
    },
    deleteConnection: async (id: string) => {
      saved = saved.filter((x) => x.id !== id);
    },
    testConnection: async (target: ConnTarget): Promise<TestResult> => {
      await delay(700);
      if (isGit(target))
        return {
          ok: false,
          latencyMs: null,
          os: null,
          tmuxVersion: null,
          claudeVersion: null,
          error: gitRefusal(TEST_SCRIPT),
        };
      if (target.kind === "alias" && target.alias === "devbox")
        return {
          ok: true,
          latencyMs: 38,
          os: "Linux x86_64 · Ubuntu 24.04.1 LTS",
          tmuxVersion: "tmux 3.4",
          claudeVersion: "2.1.3 (Claude Code)",
          error: null,
        };
      return {
        ok: false,
        latencyMs: null,
        os: null,
        tmuxVersion: null,
        claudeVersion: null,
        error:
          target.kind === "manual" && target.proxyJump
            ? SSH_ERROR
            : `ssh: Could not resolve hostname ${targetName(target)}: nodename nor servname provided, or not known`,
      };
    },
    listSessions: async (target: ConnTarget): Promise<SessionInfo[]> => {
      await delay(350);
      const name = targetName(target);
      if (view === "sessionsError" && name === "devbox") throw SESSIONS_ERROR;
      if (target.kind === "manual" && target.proxyJump) throw SSH_ERROR;
      if (name === "broken") throw RESOLVE_ERROR;
      if (isGit(target)) throw gitRefusal(LIST_SCRIPT);
      if (LINK_ERRORS.has(name)) throw LINK_ERRORS.get(name);
      const list = (hostAgents.get(name) ?? []).flatMap((a) =>
        a.sessions.map((s): SessionInfo => {
          const live = connsOf(name, s);
          return {
            name: s,
            windows: live[0]?.windows.length ?? a.windows,
            attached: live.length + (a.key === "topology" ? 1 : 0),
            created: a.created,
            activity: a.activity,
          };
        }),
      );
      // The host link's own idle session (the UI leaves it out).
      if (list.length > 0)
        list.push({
          name: "_paneline",
          windows: 1,
          attached: 1,
          created: t0 - 3600,
          activity: t0 - 3600,
        });
      return list.sort((a, b) => b.activity - a.activity);
    },
    getSettings: async () => copySettings(),
    setHostMuted: async (id: string, muted: boolean) => {
      await delay(40);
      const rest = settings.mutedHosts.filter((x) => x !== id);
      settings = { ...settings, mutedHosts: muted ? [...rest, id] : rest };
      return copySettings();
    },
    setHostHidden: async (id: string, hidden: boolean) => {
      await delay(40);
      const rest = settings.hiddenHosts.filter((x) => x !== id);
      settings = { ...settings, hiddenHosts: hidden ? [...rest, id] : rest };
      return copySettings();
    },
    markHostWorking: async (id: string) => {
      await delay(40);
      if (!settings.workingHosts.includes(id))
        settings = {
          ...settings,
          workingHosts: [...settings.workingHosts, id],
        };
      return copySettings();
    },
    setTerminalTheme: async (id: string | null) => {
      await delay(40);
      // Same rule as the backend: a lowercase slug or null.
      if (id !== null && !/^[a-z0-9-]{1,40}$/.test(id))
        throw `invalid terminal theme id: ${JSON.stringify(id)}`;
      settings = { ...settings, terminalTheme: id };
      return copySettings();
    },
    setLanguage: async (language: Language | null) => {
      await delay(40);
      if (language !== null && language !== "zh" && language !== "en")
        throw `invalid language: ${JSON.stringify(language)}`;
      settings = { ...settings, language };
      return copySettings();
    },
    voiceStatus: async () => {
      await delay(30);
      return voiceStatus();
    },
    voiceDownload: async (id: string) => {
      await delay(30);
      const m = VOICE_MODELS.find((x) => x.id === id);
      if (!m) throw `unknown speech model: ${JSON.stringify(id)}`;
      if (voiceDl) throw "已有模型正在下载";
      const total = m.sizeMb * 1_000_000;
      const dl = {
        id,
        done: 0,
        total,
        // 16 steps of 250 ms: about four seconds.
        timer: setInterval(() => {
          dl.done = Math.min(total, dl.done + Math.ceil(total / 16));
          if (dl.done < total) {
            emitVoice({
              id,
              done: dl.done,
              total,
              state: "progress",
              message: null,
            });
            return;
          }
          clearInterval(dl.timer);
          voiceDl = null;
          voiceInstalled.add(id);
          emitVoice({ id, done: total, total, state: "done", message: null });
        }, 250),
      };
      voiceDl = dl;
      emitVoice({ id, done: 0, total, state: "progress", message: null });
    },
    voiceCancelDownload: async () => {
      await delay(20);
      const dl = voiceDl;
      if (!dl) return;
      clearInterval(dl.timer);
      voiceDl = null;
      emitVoice({
        id: dl.id,
        done: dl.done,
        total: dl.total,
        state: "cancelled",
        message: null,
      });
    },
    voiceDeleteModel: async (id: string) => {
      await delay(30);
      if (!VOICE_MODELS.some((m) => m.id === id))
        throw `unknown speech model: ${JSON.stringify(id)}`;
      voiceInstalled.delete(id);
    },
    setVoiceSettings: async (voice: VoiceSettings) => {
      await delay(40);
      // Same rules as the backend.
      if (voice.engine !== null && !["local", "server"].includes(voice.engine))
        throw `bad voice engine: ${JSON.stringify(voice.engine)}`;
      if (
        voice.language !== null &&
        !["zh", "en", "auto"].includes(voice.language)
      )
        throw `bad voice language: ${JSON.stringify(voice.language)}`;
      if (
        voice.model !== null &&
        !VOICE_MODELS.some((m) => m.id === voice.model)
      )
        throw `unknown speech model: ${JSON.stringify(voice.model)}`;
      settings = { ...settings, voice: { ...voice } };
      return copySettings();
    },
    transcribe: async (audioB64: string) => {
      transcribeCalls++;
      await delay(700);
      let bytes: Uint8Array;
      try {
        bytes = b64ToBytes(audioB64);
      } catch {
        throw "the recording is not valid base64";
      }
      const tag = (at: number) =>
        String.fromCharCode(...bytes.subarray(at, at + 4));
      if (bytes.length < 44 || tag(0) !== "RIFF" || tag(8) !== "WAVE")
        throw "bad recording: not a WAV file";
      const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const channels = v.getUint16(22, true);
      const rate = v.getUint32(24, true);
      const bits = v.getUint16(34, true);
      const data = v.getUint32(40, true);
      lastWav = {
        channels,
        rate,
        bits,
        seconds: data / (rate * channels * (bits / 8)),
      };
      if (rate !== 16000 || bits !== 16 || channels !== 1)
        throw "bad recording: expected 16 kHz";
      if (settings.voice.engine !== "server" && voiceInstalled.size === 0)
        throw "还没有下载语音模型：请先在语音设置里下载一个";
      return "先看一下 release 的构建日志，确认通过之后再继续。";
    },
    setTrayStatus: async () => {},
    notify: async (title: string, body: string) => {
      console.info(`[notify] ${title}: ${body}`);
    },
    setAttentionCount: async () => {},
    setTerminalFont: async (font: string | null, size: number | null) => {
      await delay(40);
      if (font !== null && !/^[a-z0-9-]{1,40}$/.test(font))
        throw `invalid terminal font id: ${JSON.stringify(font)}`;
      if (
        size !== null &&
        !(Number.isInteger(size) && size >= 10 && size <= 20)
      )
        throw `font size ${size} out of range`;
      settings = { ...settings, terminalFont: font, terminalFontSize: size };
      return copySettings();
    },
    killSession: async (target: ConnTarget, session: string) => {
      await delay(250);
      const name = targetName(target);
      const a = agentBySession(name, session);
      if (!a) throw `can't find session: ${session}`;
      a.sessions = a.sessions.filter((x) => x !== session);
      if (a.sessions.length === 0)
        hostAgents.set(
          name,
          (hostAgents.get(name) ?? []).filter((x) => x !== a),
        );
      // Like the backend: tmux sends a bare %exit to attached clients, which ends in "disconnected".
      for (const c of connsOf(name, session)) {
        conns.delete(c.id);
        emitState(c.id, "disconnected", "tmux exited: session killed");
      }
    },
    connect: async (
      target: ConnTarget,
      session?: string,
      attachOnly?: boolean,
    ) => {
      const id = `mock-${seq++}`;
      const name = targetName(target);
      const owner = agentBySession(name, session ?? "paneline");
      if (attachOnly && !owner) {
        setTimeout(() => emitState(id, "connecting"), 0);
        setTimeout(
          () => emitState(id, "error", `can't find session: ${session}`),
          300,
        );
        return id;
      }
      // An agent's session: one window, the agent's pane.
      const agentPane = (a: MockAgent): MockPane => ({
        ...newPane(a.command),
        title: a.title,
        agent: a,
      });
      const windows: MockWindow[] =
        owner && owner.windows === 1
          ? [
              {
                id: `@${winSeq++}`,
                name: owner.command,
                panes: [agentPane(owner)],
                activePane: 0,
              },
            ]
          : [
              {
                id: `@${winSeq++}`,
                name: "zsh",
                panes: [newPane()],
                activePane: 0,
              },
              {
                id: `@${winSeq++}`,
                name: "server",
                panes: [newPane("tail"), newPane("vim")],
                activePane: 0,
              },
            ];
      if (view === "manyWindows" || view === "longNames") {
        const names = [
          "build",
          "logs",
          "claude",
          "htop",
          "deploy-staging-eu-west-1-canary",
          "psql",
          "notes",
          "k9s",
          "tests",
          "docs",
          "scratch",
          "ssh-tunnel",
          "release-notes-2026.12",
          "cargo watch",
        ];
        for (const n of names)
          windows.push({
            id: `@${winSeq++}`,
            name: n,
            panes: [newPane(n.split(" ")[0])],
            activePane: 0,
          });
      }
      const c: MockConn = {
        id,
        host: name,
        session: session ?? "paneline",
        windows,
        active: 0,
        cols: 120,
        rows: 36,
      };
      if (c.windows[1]?.panes[1]) c.windows[1].panes[1].alternate = true;
      // Looking at an agent's window clears its bell flag (as tmux does).
      if (owner) owner.bell = false;
      conns.set(id, c);
      setTimeout(() => emitState(id, "connecting"), 0);
      if (
        view === "connecting" ||
        (view === "multiConn" && owner?.key === "etl")
      )
        return id;
      if (isGit(target)) {
        setTimeout(() => {
          conns.delete(id);
          emitState(id, "error", gitRefusal(ATTACH_SCRIPT));
        }, 400);
        return id;
      }
      if (
        view === "error" ||
        (view === "multiConn" && owner?.key === "songbook")
      ) {
        setTimeout(() => {
          conns.delete(id);
          emitState(
            id,
            "error",
            view === "error"
              ? `ssh: connect to host ${name} port 22: Operation timed out`
              : SSH_ERROR,
          );
        }, 400);
        return id;
      }
      setTimeout(() => {
        if (!conns.has(id)) return;
        emitState(id, "connected");
        emitLayout(c);
        initialScreens(c);
        if (view === "reconnecting")
          setTimeout(
            () => emitState(id, "reconnecting", RECONNECT_MESSAGE),
            300,
          );
      }, 500);
      return id;
    },
    disconnect: async (connId: string) => {
      conns.delete(connId);
      emitState(connId, "disconnected");
    },
    sendInput: async (connId, paneId, text, bracketed, submit) => {
      inputCalls++;
      const { c, p } = find(connId, paneId);
      if (p.agent && submit) return agentReply(c, p, p.agent, text);
      const shown = text.replace(/\n/g, "\r\n");
      if (!submit) {
        p.line += text;
        return out(c, p, shown);
      }
      const cmd = p.line + text;
      p.line = "";
      out(c, p, (bracketed ? "\x1b[2m" + shown + "\x1b[0m" : shown) + "\r\n");
      await delay(30);
      prompt(c, p, cmd);
    },
    sendRaw: async (connId, paneId, data) => {
      rawLog += data;
      const { c, p } = find(connId, paneId);
      if (p.agent) {
        // A key press answers whatever the agent was asking.
        if (data.includes("\r") || /[123]/.test(data)) {
          p.agent.bell = false;
          p.agent.asking = undefined;
          p.agent.workUntil = Date.now() + 3000;
          tick();
          out(c, p, "\r\n\x1b[32m●\x1b[0m mock：继续执行…\r\n");
        }
        return;
      }
      if (p.alternate) {
        if (data.includes("q") || data === "\x1b") {
          p.alternate = false;
          p.command = "zsh";
          out(c, p, "\x1b[?1049l" + PROMPT);
          emitLayout(c);
        }
        return;
      }
      for (const ch of data) {
        if (ch === "\r") {
          const cmd = p.line;
          p.line = "";
          out(c, p, "\r\n");
          prompt(c, p, cmd);
        } else if (ch === "\x03") {
          p.line = "";
          out(c, p, "^C\r\n" + PROMPT);
        } else if (ch === "\x7f") {
          if (p.line) {
            p.line = p.line.slice(0, -1);
            out(c, p, "\b \b");
          }
        } else if (ch >= " ") {
          p.line += ch;
          out(c, p, ch);
        }
      }
    },
    resize: async (connId, cols, rows) => {
      const c = conns.get(connId);
      if (!c || (c.cols === cols && c.rows === rows)) return;
      c.cols = cols;
      c.rows = rows;
      emitLayout(c);
    },
    tmuxAction: async (connId, action: TmuxAction) => {
      const c = conns.get(connId);
      if (!c) throw new Error(`unknown connection ${connId}`);
      switch (action.type) {
        case "newWindow": {
          const p = newPane();
          c.windows.push({
            id: `@${winSeq++}`,
            name: "zsh",
            panes: [p],
            activePane: 0,
          });
          c.active = c.windows.length - 1;
          emitLayout(c);
          setTimeout(() => restore(c, p, PROMPT, PROMPT_W, 0), 20);
          break;
        }
        case "selectWindow":
          c.active = Math.max(
            0,
            c.windows.findIndex((w) => w.id === action.windowId),
          );
          emitLayout(c);
          break;
        case "selectPane":
          for (const [wi, w] of c.windows.entries()) {
            const pi = w.panes.findIndex((p) => p.id === action.paneId);
            if (pi >= 0) {
              w.activePane = pi;
              c.active = wi;
            }
          }
          emitLayout(c);
          break;
        case "killWindow":
          c.windows = c.windows.filter((w) => w.id !== action.windowId);
          c.active = Math.min(c.active, c.windows.length - 1);
          if (c.windows.length === 0) {
            // Like the backend: the session ends, tmux exits and the connection re-attaches
            // into a fresh session.
            emitState(connId, "reconnecting", "tmux exited: server exited");
            setTimeout(() => {
              if (!conns.has(connId)) return;
              const p = newPane();
              c.windows = [
                { id: `@${winSeq++}`, name: "zsh", panes: [p], activePane: 0 },
              ];
              c.active = 0;
              emitState(connId, "connected");
              emitLayout(c);
              restore(c, p, PROMPT, PROMPT_W, 0);
            }, 1000);
          } else emitLayout(c);
          break;
        case "renameWindow": {
          const w = c.windows.find((x) => x.id === action.windowId);
          if (w) w.name = action.name;
          emitLayout(c);
          break;
        }
      }
    },
    requestRestore: async (connId, paneId) => {
      const { c, p } = find(connId, paneId);
      restoreRequests++;
      const last = screens.get(`${c.id}/${p.id}`);
      if (p.alternate) restore(c, p, vimScreen(c), 0, 0);
      else if (last) restore(c, p, last.data, last.x, last.y);
      else restore(c, p, PROMPT, PROMPT_W, 0);
    },
  };

  const events: Events = {
    onOutput: (cb) => on(listeners.output, cb),
    onState: (cb) => on(listeners.state, cb),
    onLayout: (cb) => on(listeners.layout, cb),
    onRestore: (cb) => on(listeners.restore, cb),
    onRoster: (cb) => on(listeners.roster, cb),
    onCard: (cb) => {
      const off = on(listeners.card, cb);
      for (const e of pendingCards.splice(0)) cb(e);
      return off;
    },
    onVoiceDownload: (cb) => on(listeners.voiceDownload, cb),
  };

  return { api, events };
}

// ---------- ?mockView= scenarios (driven like a user would, through the store and the DOM) ----------

async function waitFor<T>(
  get: () => T | null | undefined,
  timeoutMs = 3000,
): Promise<T> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const v = get();
    if (v) return v;
    if (Date.now() > until) throw new Error("mock scenario: timed out");
    await delay(25);
  }
}

/** The enabled button labelled `text`: "中文|English", whichever the UI shows. */
const buttonByText = (text: string, root: ParentNode = document) =>
  Array.from(root.querySelectorAll("button")).find(
    (b) => text.split("|").includes(b.textContent?.trim() ?? "") && !b.disabled,
  );

async function click(text: string, root?: ParentNode) {
  (await waitFor(() => buttonByText(text, root))).click();
}

function fill(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  el.value = value;
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

/** Put the UI into the state named by `?mockView=`. Called once by the store after init. */
export async function runScenario(): Promise<void> {
  const { app } = await import("./stores/app.svelte");
  const view = currentView();
  const friendByKey = (key: string) =>
    waitFor(() => app.book.friends.find((f) => f.key === key));
  /** Open a friend's chat once its host's roster has it. */
  const openChat = async (key: string) => {
    const f = await friendByKey(key);
    await waitFor(() => app.agentOf(f), 4000);
    app.openFriend(f.id);
    return f;
  };
  const connected = () =>
    waitFor(
      () => app.shown?.status === "connected" && app.shown.windows.length > 0,
      4000,
    );
  const dialog = () =>
    waitFor(() => document.querySelector<HTMLDialogElement>("dialog[open]"));
  const hostsPage = (hostId: string | null) =>
    (app.view = { kind: "hosts", hostId });
  const rosterOf = (hostId: string) =>
    waitFor(() => app.rosters[hostId]?.status === "connected", 4000);

  switch (view) {
    case "empty":
    case "noFriends":
    case "noHosts":
      return;
    case "hostsPage":
      hostsPage(null);
      return;
    case "hostDetails":
    case "testOk":
      hostsPage("ssh:devbox");
      if (view === "testOk") await click("测试|Test");
      return;
    case "sessions":
    case "sessionsKill":
      await openChat("scratch");
      await connected();
      hostsPage("ssh:devbox");
      if (view === "sessionsKill") {
        const row = await waitFor(() =>
          Array.from(document.querySelectorAll(".sess")).find(
            (r) => r.querySelector(".sess-name")?.textContent === "scratch",
          ),
        );
        await click("结束|End", row);
      }
      return;
    case "sessionsEmpty":
    case "sessionsError":
      hostsPage("ssh:devbox");
      return;
    case "hiddenGroup":
      app.hiddenOpen = true;
      hostsPage(`ssh:${GIT_HIDDEN}`);
      return;
    case "hostMenu": {
      hostsPage("saved-1");
      const row = await waitFor(() =>
        Array.from(
          document.querySelectorAll<HTMLElement>(".hostlist .item"),
        ).find((r) => r.textContent?.includes("staging")),
      );
      await delay(400);
      const r = row.getBoundingClientRect();
      row.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          clientX: r.left + 60,
          clientY: r.top + r.height / 2,
        }),
      );
      return;
    }
    case "gitHost":
    case "gitConnect":
    case "gitHostDetails": {
      hostsPage(`ssh:${GIT_HOST}`);
      await click("加载会话|Load sessions");
      if (view === "gitHostDetails")
        (
          await waitFor(() =>
            document.querySelector<HTMLDetailsElement>(".sessions details"),
          )
        ).open = true;
      return;
    }
    case "notLoaded":
      hostsPage("saved-1");
      return;
    case "testError":
      hostsPage("saved-1");
      await click("测试|Test");
      return;
    case "resolveError":
      hostsPage("ssh:broken");
      return;
    case "newConnection":
    case "newConnectionPaste":
    case "newConnectionTest": {
      hostsPage(null);
      app.dialog = { kind: "newConnection" };
      const d = await dialog();
      if (view === "newConnectionPaste") {
        await click("粘贴命令|Paste command", d);
        fill(
          await waitFor(() => d.querySelector("textarea")),
          "ssh -X -p 2222 deploy@staging.example.internal uptime",
        );
        await click("填入表单|Fill form", d);
      } else if (view === "newConnectionTest") {
        const inputs = d.querySelectorAll<HTMLInputElement>("input");
        fill(inputs[1], "staging.example.internal");
        fill(inputs[2], "deploy");
        fill(inputs[4], "bastion");
        await click("测试|Test", d);
      }
      return;
    }
    case "addFriends":
      await rosterOf("ssh:devbox");
      app.dialog = { kind: "addFriends" };
      return;
    case "newAgent": {
      await openChat("planner");
      app.dialog = { kind: "newAgent" };
      const d = await dialog();
      const inputs = d.querySelectorAll<HTMLInputElement>("input");
      fill(inputs[0], "homepage");
      fill(inputs[1], "~/projects/homepage");
      return;
    }
    case "voice":
    case "voiceNoModel": {
      await openChat("planner");
      await connected();
      // `voice`: the settings dialog. `voiceNoModel`: nothing installed; a click on the
      // microphone then opens the settings instead of recording.
      if (view === "voice") {
        const { voice } = await import("./stores/voice.svelte");
        await voice.init();
        voice.openSettings();
      }
      return;
    }
    case "groupDialog":
      await openChat("planner");
      app.dialog = { kind: "group", id: "g-1" };
      return;
    case "groupFilter":
      await openChat("builder");
      app.filter = { kind: "group", id: "g-1" };
      return;
    case "search": {
      await openChat("planner");
      await rosterOf("ssh:gpu-box");
      const input = await waitFor(() =>
        document.querySelector<HTMLInputElement>(".chatlist .search input"),
      );
      input.focus();
      fill(input, "er");
      return;
    }
    case "friendMenu":
    case "rename":
    case "avatar":
    case "killFriend": {
      await openChat("planner");
      await connected();
      const f = await friendByKey("builder");
      if (view === "rename") app.dialog = { kind: "rename", friendId: f.id };
      else if (view === "avatar")
        app.dialog = { kind: "avatar", friendId: f.id };
      else if (view === "killFriend")
        app.dialog = { kind: "kill", friendId: f.id };
      else {
        const row = await waitFor(() =>
          Array.from(
            document.querySelectorAll<HTMLElement>(".chatlist .row"),
          ).find((r) => r.textContent?.includes("builder")),
        );
        const r = row.getBoundingClientRect();
        row.dispatchEvent(
          new MouseEvent("contextmenu", {
            bubbles: true,
            cancelable: true,
            clientX: r.left + 80,
            clientY: r.top + r.height / 2,
          }),
        );
      }
      return;
    }
    case "offline": {
      const f = await friendByKey("old-notes");
      app.openFriend(f.id);
      return;
    }
    case "unread":
      // Leave the list alone long enough for reviewer to finish and builder to ring.
      await openChat("planner");
      return;
    case "approval":
      await openChat("builder");
      return;
    case "outbox":
    case "outboxBlocked": {
      // The mock plays an agent preparing two cards; the outbox opens by itself.
      await openChat("planner");
      await waitFor(
        () => document.querySelectorAll(".outbox .card").length === 2,
        5000,
      );
      if (view === "outboxBlocked") {
        const all = await waitFor(() =>
          Array.from(
            document.querySelectorAll<HTMLButtonElement>(
              ".outbox header button",
            ),
          ).find(
            (b) => /全部发送|Send all/.test(b.textContent ?? "") && !b.disabled,
          ),
        );
        all.click();
      }
      return;
    }
    case "forward": {
      const f = await openChat("planner");
      await connected();
      const { outbox } = await import("./stores/outbox.svelte");
      await outbox.init();
      outbox.openForward(
        f.id,
        [
          "发布前检查：全量预演已经通过。",
          "只切 api-v2 这一条线；切换前先跑一次 dry-run，结果与预演逐位一致才继续。",
          "切换后保留旧版本的产物至少三天。",
        ].join("\n"),
      );
      const d = await dialog();
      for (const name of ["reviewer", "builder"]) {
        const row = await waitFor(() =>
          Array.from(d.querySelectorAll<HTMLLabelElement>("label.who")).find(
            (l) => l.querySelector(".name")?.textContent === name,
          ),
        );
        row.querySelector<HTMLInputElement>("input")?.click();
      }
      return;
    }
    case "longNames":
      await openChat(LONG_SESSION);
      await connected();
      return;
    case "multiConn":
      await openChat("etl");
      await openChat("songbook");
      await openChat("scratch");
      await connected();
      await openChat("planner");
      return;
  }

  if (view === "default" || view === "chat") {
    await openChat("planner");
    return;
  }
  // The remaining views need a shell session with several windows.
  await openChat("scratch");
  if (view === "connecting" || view === "error") return;
  await connected();
  switch (view) {
    case "vim":
      await app.send("vim");
      return;
    case "split":
      app.selectWindowAt(1);
      return;
    case "manyWindows":
      app.selectWindowAt(9);
      return;
    case "closeArmed": {
      // The inline confirm disarms after 3 s; arm it late so a screenshot still catches it.
      await delay(2500);
      const tab = await waitFor(() => document.querySelector(".tab.active"));
      (
        await waitFor(() => tab.querySelector<HTMLButtonElement>("button"))
      ).click();
      return;
    }
    case "raw":
    case "rawOff":
      app.toggleRaw();
      if (view === "rawOff") {
        // Back to the input line: it reappears and takes focus.
        await delay(300);
        app.toggleRaw();
      }
      return;
    case "appearance":
      (
        await waitFor(() =>
          document.querySelector<HTMLButtonElement>(
            ".chatlist footer .trigger",
          ),
        )
      ).click();
      return;
    case "themeDark":
      // Live switch of an already rendered session (as from the picker).
      await delay(200);
      await app.setTerminalTheme("one-dark");
      return;
    case "notice":
      app.flash(
        "tmux: can't find window: @42 (it may have been closed from another client)",
      );
      return;
    case "reconnecting":
      return;
  }
}
