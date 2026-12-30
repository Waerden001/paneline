// Forwarding. The one concept is a card: a sender (a friend, or an agent that isn't one) → a
// recipient friend + an editable text (+ the file it came from). Cards come from the forward
// dialog (selected text, a draft file) and from agents that ran `paneline send`; they all wait
// in one outbox ("待发送") and nothing reaches a recipient until you press send on its card.
import type { CardEvent, Friend } from "$lib/api";
import { api, events, initBackend } from "$lib/backend";
import { app, errText } from "./app.svelte";
import { t } from "$lib/i18n.svelte";

export type ProblemKind =
  | "noRecipient"
  | "empty"
  | "offline"
  | "waitingApproval"
  | "shell"
  | "copyMode"
  | "error";

/** Why a card wasn't sent (it stays in the outbox and can be sent again). */
export interface Problem {
  kind: ProblemKind;
  /** The reason in both languages (shown with `t`), so it follows a language switch. */
  zh: string;
  en: string;
  /** The prompt the recipient is waiting at (`waitingApproval`). */
  excerpt?: string;
}

export interface Card {
  /** Local id. */
  id: string;
  /** The friend the text comes from; null with `fromLabel` when its agent isn't a friend. */
  fromId: string | null;
  /** Shown as the sender when `fromId` is null ("key @ host"). */
  fromLabel: string | null;
  /** The friend to send it to; null = not chosen yet. */
  toId: string | null;
  /** The recipient as an agent typed it, when no friend has that name. */
  toTyped: string | null;
  /** The file the text came from, if any. */
  source: string | null;
  text: string;
  sending: boolean;
  problem: Problem | null;
  /** `${hostId}\0${id}` of the `CardEvent` it came from (each is taken once). */
  origin: string | null;
}

/** What the forward dialog starts with. */
export interface ForwardDraft {
  /** The friend whose chat it was opened from (the sender). */
  fromId: string;
  text: string;
}

const STORE_KEY = "paneline.outbox.v1";
const ORIGINS_KEY = "paneline.outbox.origins.v1";
const ORIGINS_MAX = 300;
const SAVE_DEBOUNCE_MS = 300;
const SENT_SHOWN_MS = 8000;

type StoredCard = Pick<
  Card,
  | "id"
  | "fromId"
  | "fromLabel"
  | "toId"
  | "toTyped"
  | "source"
  | "text"
  | "origin"
>;

class Outbox {
  cards = $state<Card[]>([]);
  /** The outbox panel is showing. */
  open = $state(false);
  /** The forward dialog is open with this content. */
  forward = $state<ForwardDraft | null>(null);
  /** Confirmations of cards just sent ("已发送给 X"), shown for a few seconds. */
  sent = $state<{ id: number; zh: string; en: string }[]>([]);
  /** A 全部发送 run is in progress. */
  sendingAll = $state(false);

  private started: Promise<void> | null = null;
  private seq = 1;
  private sentSeq = 1;
  /** Origins of agent-prepared cards already taken (also after they were sent or discarded). */
  private origins: string[] = [];
  /** localStorage refused (quota, disabled): cards live in memory only. */
  private memoryOnly = false;
  private saveTimer: ReturnType<typeof setTimeout> | undefined;
  private arriving: Promise<void> = Promise.resolve();

  /** Resolves once the address book is there (or after 10 s, to not hold a card forever). */
  private async bookLoaded(): Promise<void> {
    const until = Date.now() + 10_000;
    while (!app.bookLoaded && Date.now() < until)
      await new Promise((r) => setTimeout(r, 50));
  }

  /** Cards that have a recipient: what 全部发送 sends. */
  get ready(): Card[] {
    return this.cards.filter((c) => c.toId && app.friend(c.toId));
  }

  /** Subscribe to agent-prepared cards and restore the saved ones. Idempotent. */
  init(): Promise<void> {
    this.started ??= (async () => {
      await initBackend();
      this.restore();
      // Cards the backend had waiting arrive at once, possibly before the friends are loaded;
      // they are taken in order once the names can be matched.
      await events.onCard((e) => {
        this.arriving = this.arriving
          .then(() => this.bookLoaded())
          .then(() => this.onCard(e));
      });
      $effect.root(() => {
        $effect(() => {
          // Everything that is saved, so the effect follows edits to any card.
          const data: StoredCard[] = this.cards.map((c) => ({
            id: c.id,
            fromId: c.fromId,
            fromLabel: c.fromLabel,
            toId: c.toId,
            toTyped: c.toTyped,
            source: c.source,
            text: c.text,
            origin: c.origin,
          }));
          clearTimeout(this.saveTimer);
          this.saveTimer = setTimeout(() => this.save(data), SAVE_DEBOUNCE_MS);
        });
      });
      // A reload within the debounce must not lose the last edit.
      window.addEventListener("pagehide", () => this.saveNow());
    })();
    return this.started;
  }

  private restore(): void {
    try {
      const raw = localStorage.getItem(STORE_KEY);
      const list: StoredCard[] = raw ? JSON.parse(raw) : [];
      if (Array.isArray(list))
        this.cards = list
          .filter((c) => c && typeof c.text === "string")
          .map((c) => ({
            id: String(c.id ?? `c${this.seq++}`),
            fromId: c.fromId ?? null,
            fromLabel: c.fromLabel ?? null,
            toId: c.toId ?? null,
            toTyped: c.toTyped ?? null,
            source: c.source ?? null,
            text: c.text,
            sending: false,
            problem: null,
            origin: c.origin ?? null,
          }));
      const o = JSON.parse(localStorage.getItem(ORIGINS_KEY) ?? "[]");
      if (Array.isArray(o))
        this.origins = o.filter((x) => typeof x === "string");
    } catch {
      // Unreadable or unavailable storage: start empty.
    }
    for (const c of this.cards) {
      const n = Number(c.id.replace(/^c/, ""));
      if (Number.isFinite(n) && n >= this.seq) this.seq = n + 1;
    }
  }

  private save(data: StoredCard[]): void {
    if (this.memoryOnly) return;
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(data));
      localStorage.setItem(ORIGINS_KEY, JSON.stringify(this.origins));
    } catch {
      // Too big for the quota (or storage is off): keep the cards in memory for this run.
      this.memoryOnly = true;
    }
  }

  private saveNow(): void {
    clearTimeout(this.saveTimer);
    this.save(
      this.cards.map((c) => ({
        id: c.id,
        fromId: c.fromId,
        fromLabel: c.fromLabel,
        toId: c.toId,
        toTyped: c.toTyped,
        source: c.source,
        text: c.text,
        origin: c.origin,
      })),
    );
  }

  private newCard(p: {
    fromId: string | null;
    fromLabel?: string | null;
    toId: string | null;
    toTyped?: string | null;
    source: string | null;
    text: string;
    origin?: string | null;
  }): void {
    this.cards.push({
      id: `c${this.seq++}`,
      fromId: p.fromId,
      fromLabel: p.fromLabel ?? null,
      toId: p.toId,
      toTyped: p.toTyped ?? null,
      source: p.source,
      text: p.text,
      sending: false,
      problem: null,
      origin: p.origin ?? null,
    });
  }

  /** An agent prepared a message with `paneline send`: it becomes a card and the outbox opens. */
  private onCard(e: CardEvent): void {
    const origin = `${e.hostId}\u0000${e.id}`;
    if (this.origins.includes(origin)) return;
    this.origins.push(origin);
    if (this.origins.length > ORIGINS_MAX)
      this.origins.splice(0, this.origins.length - ORIGINS_MAX);
    const from = app.friendOfAgent(e.hostId, e.from);
    const wanted = e.to.trim().toLowerCase();
    const to = app.book.friends.find((f) => f.name.toLowerCase() === wanted);
    this.newCard({
      fromId: from?.id ?? null,
      fromLabel: from ? null : `${e.from} @ ${app.hostName(e.hostId)}`,
      toId: to?.id ?? null,
      toTyped: to ? null : e.to.trim(),
      source: e.source,
      text: e.body,
      origin,
    });
    this.open = true;
    if (!app.appActive)
      api
        .notify(
          t("新的待发送文稿", "A new draft to send"),
          `${from?.name ?? e.from} → ${to?.name ?? e.to}`,
        )
        .catch(() => {});
  }

  /** Open the forward dialog from a friend's chat, with `text` (a terminal selection, or ""). */
  openForward(fromId: string, text = ""): void {
    this.forward = { fromId, text };
  }

  /** The forward dialog's result: one card per recipient. The outbox opens; nothing is sent. */
  addCards(p: {
    fromId: string;
    text: string;
    source: string | null;
    to: string[];
  }): void {
    for (const toId of p.to)
      this.newCard({ fromId: p.fromId, toId, source: p.source, text: p.text });
    this.forward = null;
    this.open = true;
  }

  card(id: string): Card | undefined {
    return this.cards.find((c) => c.id === id);
  }

  /** The name shown as a card's sender. */
  senderName(c: Card): string {
    return app.friend(c.fromId)?.name ?? c.fromLabel ?? t("你", "You");
  }

  setText(id: string, text: string): void {
    const c = this.card(id);
    if (c) c.text = text;
  }

  setRecipient(id: string, toId: string | null): void {
    const c = this.card(id);
    if (!c) return;
    c.toId = toId;
    if (toId) c.toTyped = null;
    c.problem = null;
  }

  discard(id: string): void {
    const i = this.cards.findIndex((c) => c.id === id);
    if (i >= 0 && !this.cards[i].sending) this.cards.splice(i, 1);
  }

  private fail(
    c: Card,
    kind: ProblemKind,
    zh: string,
    en: string,
    excerpt?: string,
  ) {
    c.problem = { kind, zh, en, excerpt };
    return false;
  }

  private confirm(zh: string, en: string): void {
    const id = this.sentSeq++;
    this.sent.push({ id, zh, en });
    setTimeout(() => {
      this.sent = this.sent.filter((x) => x.id !== id);
    }, SENT_SHOWN_MS);
  }

  /**
   * Send one card: its text is pasted into the recipient's input and Enter pressed, unless the
   * recipient can't take a message right now. True = delivered (the card is gone); otherwise
   * the card stays, with the reason on it.
   */
  async send(id: string): Promise<boolean> {
    const c = this.card(id);
    if (!c || c.sending) return false;
    const to: Friend | undefined = app.friend(c.toId);
    if (!to)
      return this.fail(c, "noRecipient", "请选择收件人", "Choose a recipient");
    // Like the composer: trailing blank lines would land in the recipient's input before Enter.
    const text = c.text.replace(/\s+$/, "");
    if (!text) return this.fail(c, "empty", "正文是空的", "The text is empty");
    const agent = app.agentOf(to);
    if (!agent)
      return this.fail(
        c,
        "offline",
        `${to.name} 离线`,
        `${to.name} is offline`,
      );
    c.sending = true;
    c.problem = null;
    try {
      const r = await api.deliver(to.hostId, agent.sessions[0], text, {
        from: app.friend(c.fromId)?.name ?? c.fromLabel,
        to: to.name,
        source: c.source,
      });
      // The card may have been replaced by a reload of the list; look it up again.
      const now = this.card(id) ?? c;
      switch (r.status) {
        case "delivered": {
          const i = this.cards.findIndex((x) => x.id === id);
          if (i >= 0) this.cards.splice(i, 1);
          app.touchUsed(to.id, true);
          this.confirm(`已发送给 ${to.name}`, `Sent to ${to.name}`);
          return true;
        }
        case "waitingApproval":
          app.flagNeedsYou(to.id);
          return this.fail(
            now,
            "waitingApproval",
            `${to.name} 正在等待你的审批，未发送`,
            `${to.name} is waiting for your approval; not sent`,
            r.excerpt,
          );
        case "shell":
          return this.fail(
            now,
            "shell",
            `${to.name} 的窗口里是 shell（${r.command}），不是 agent，未发送`,
            `${to.name} is at a shell (${r.command}), not an agent; not sent`,
          );
        case "copyMode":
          return this.fail(
            now,
            "copyMode",
            `${to.name} 处于 tmux 复制模式，未发送`,
            `${to.name} is in tmux copy mode; not sent`,
          );
      }
      return false;
    } catch (e) {
      return this.fail(this.card(id) ?? c, "error", errText(e), errText(e));
    } finally {
      const now = this.card(id);
      if (now) now.sending = false;
    }
  }

  /** Send every card that has a recipient, one after another; each reports on itself. */
  async sendAll(): Promise<void> {
    if (this.sendingAll) return;
    this.sendingAll = true;
    try {
      for (const id of this.ready.map((c) => c.id)) await this.send(id);
    } finally {
      this.sendingAll = false;
    }
  }
}

export const outbox = new Outbox();
