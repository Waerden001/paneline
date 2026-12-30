// Voice input for the input box: click the microphone, speak, click again; the words land in
// the input, where they can be edited before Shift+Enter sends them. Voice never sends by itself.
//
// The webview records (getUserMedia + MediaRecorder); the recording is decoded and resampled to
// a 16 kHz mono WAV here (see audio.ts) and the backend turns it into text, with whisper.cpp
// inside the app or with a server the user named (see `VoiceSettings` in api.ts).
import type { VoiceDownloadEvent, VoiceModel, VoiceStatus } from "$lib/api";
import { api, events, initBackend } from "$lib/backend";
import {
  SAMPLE_RATE,
  audioContextCtor,
  toBase64,
  toMono16k,
  wavFile,
} from "$lib/audio";
import { isMac } from "$lib/platform";
import { app, errText } from "./app.svelte";

export type VoicePhase = "idle" | "recording" | "transcribing";

/** A message in both languages (shown with `t`), so it follows a language switch. */
export interface Msg {
  zh: string;
  en: string;
}

/** A recording stops by itself after this long. */
const MAX_MS = 5 * 60 * 1000;
/** Anything shorter is a slip of the finger: dropped without a word. */
const MIN_SECONDS = 0.3;
const ERROR_SHOWN_MS = 12_000;

/** What is live while recording; everything in it must be released afterwards. */
interface Session {
  stream: MediaStream;
  ctx: AudioContext;
  analyser: AnalyserNode;
  recorder: MediaRecorder;
  chunks: Blob[];
  startedAt: number;
  raf: number;
  clock: ReturnType<typeof setInterval>;
  limit: ReturnType<typeof setTimeout>;
}

const same = (m: string): Msg => ({ zh: m, en: m });

/** Why the microphone couldn't be used, in words the user can act on. */
function micProblem(e: unknown): Msg {
  const name = e instanceof DOMException || e instanceof Error ? e.name : "";
  if (name === "NotAllowedError" || name === "SecurityError")
    return isMac
      ? {
          zh: "没有麦克风权限：请在“系统设置 › 隐私与安全性 › 麦克风”里允许 PaneLine，然后再试。",
          en: "No microphone permission: allow PaneLine under System Settings › Privacy & Security › Microphone, then try again.",
        }
      : {
          zh: "没有麦克风权限：请在 Windows 的“设置 › 隐私和安全性 › 麦克风”里允许桌面应用使用麦克风，然后再试。",
          en: "No microphone permission: allow desktop apps to use the microphone under Settings › Privacy & security › Microphone, then try again.",
        };
  if (
    name === "NotFoundError" ||
    name === "DevicesNotFoundError" ||
    name === "OverconstrainedError"
  )
    return {
      zh: "没有找到麦克风。",
      en: "No microphone was found.",
    };
  if (
    name === "NotReadableError" ||
    name === "TrackStartError" ||
    name === "AbortError"
  )
    return {
      zh: "麦克风无法启动：可能正被其他程序占用。",
      en: "The microphone couldn’t be started: another program may be using it.",
    };
  if (name === "NotSupportedError" || name === "TypeError") return NO_RECORDER;
  return same(errText(e));
}

const NO_RECORDER: Msg = {
  zh: "这台电脑的系统组件不支持在应用内录音。",
  en: "This system’s web view can’t record audio.",
};

/** The container to record in: the first this webview can write (it can always read it back). */
function recorderMime(): string | undefined {
  const can = (m: string) => {
    try {
      return MediaRecorder.isTypeSupported(m);
    } catch {
      return false;
    }
  };
  return [
    "audio/webm;codecs=opus",
    "audio/webm",
    "audio/mp4",
    "audio/ogg;codecs=opus",
  ].find(can);
}

class VoiceStore {
  phase = $state<VoicePhase>("idle");
  /** Loudness of what the microphone hears right now, 0..1 (for the meter). */
  level = $state(0);
  /** Seconds recorded so far. */
  elapsed = $state(0);
  /** Why the last attempt gave no text; cleared by the next one. */
  error = $state<Msg | null>(null);

  /** What can recognise speech here; null until asked. */
  status = $state<VoiceStatus | null>(null);
  /** The model download in progress (bytes). */
  download = $state<{ id: string; done: number; total: number } | null>(null);
  /** Why the last download (or delete) failed, as the backend put it. */
  downloadError = $state<string | null>(null);
  settingsOpen = $state(false);

  /** Where recognised text goes: the input box on screen puts it at its caret. */
  target: ((text: string) => void) | null = null;

  private started: Promise<void> | undefined;
  private session: Session | null = null;
  /** Waiting for the microphone (a permission prompt may be up). */
  private starting = false;
  /** Bumped by every cancel: an attempt that finds another number is abandoned. */
  private generation = 0;
  private errorTimer: ReturnType<typeof setTimeout> | undefined;

  init(): Promise<void> {
    this.started ??= (async () => {
      await initBackend();
      await events.onVoiceDownload((e) => this.onDownload(e));
      await this.refreshStatus();
    })();
    return this.started;
  }

  // ---------- models ----------

  async refreshStatus(): Promise<VoiceStatus | null> {
    try {
      const st = await api.voiceStatus();
      this.status = st;
      this.download = st.downloading;
      return st;
    } catch (e) {
      this.downloadError = errText(e);
      return null;
    }
  }

  private onDownload(e: VoiceDownloadEvent): void {
    if (e.state === "progress") {
      this.download = { id: e.id, done: e.done, total: e.total };
      return;
    }
    this.download = null;
    if (e.state === "error")
      this.downloadError = e.message ?? "download failed";
    void this.refreshStatus();
  }

  async startDownload(id: string): Promise<void> {
    this.downloadError = null;
    this.download = { id, done: 0, total: 0 };
    try {
      await api.voiceDownload(id);
    } catch (e) {
      this.download = null;
      this.downloadError = errText(e);
    }
  }

  async cancelDownload(): Promise<void> {
    try {
      await api.voiceCancelDownload();
    } catch (e) {
      this.downloadError = errText(e);
    }
  }

  async deleteModel(id: string): Promise<void> {
    this.downloadError = null;
    try {
      await api.voiceDeleteModel(id);
    } catch (e) {
      this.downloadError = errText(e);
    }
    await this.refreshStatus();
    // The deleted model can no longer be the chosen one.
    if (app.settings.voice.model === id)
      void app.setVoice({ ...app.settings.voice, model: null });
  }

  /** The installed model that recognises: the chosen one, else the recommended, else any. */
  get activeModel(): VoiceModel | undefined {
    const installed = (this.status?.models ?? []).filter((m) => m.installed);
    return (
      installed.find((m) => m.id === app.settings.voice.model) ??
      installed.find((m) => m.recommended) ??
      installed[installed.length - 1]
    );
  }

  /** Whether a recording could be turned into text with the current settings. */
  private async ready(): Promise<boolean> {
    const v = app.settings.voice;
    if (v.engine === "server") return !!v.serverUrl?.trim();
    const st = this.status ?? (await this.refreshStatus());
    return !!st && st.local && st.models.some((m) => m.installed);
  }

  openSettings(): void {
    this.cancel();
    this.settingsOpen = true;
  }

  // ---------- recording ----------

  /** The microphone button and its shortcut: start, or finish and transcribe. */
  async toggle(): Promise<void> {
    if (this.phase === "recording") this.stop();
    else if (this.phase === "idle") await this.start();
  }

  private fail(m: Msg): void {
    this.error = m;
    clearTimeout(this.errorTimer);
    this.errorTimer = setTimeout(() => (this.error = null), ERROR_SHOWN_MS);
  }

  dismissError(): void {
    clearTimeout(this.errorTimer);
    this.error = null;
  }

  async start(): Promise<void> {
    if (this.phase !== "idle" || this.starting || !this.target) return;
    this.dismissError();
    this.starting = true;
    const gen = ++this.generation;
    try {
      if (!(await this.ready())) {
        if (gen === this.generation) this.settingsOpen = true;
        return;
      }
      const Ctx = audioContextCtor();
      if (
        !navigator.mediaDevices?.getUserMedia ||
        typeof MediaRecorder === "undefined" ||
        !Ctx
      ) {
        this.fail(NO_RECORDER);
        return;
      }
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            channelCount: 1,
            echoCancellation: true,
            noiseSuppression: true,
          },
        });
      } catch (e) {
        if (gen === this.generation) this.fail(micProblem(e));
        return;
      }
      if (gen !== this.generation) {
        // Cancelled while the permission prompt was up.
        stream.getTracks().forEach((tr) => tr.stop());
        return;
      }
      let ctx: AudioContext | undefined;
      try {
        ctx = new Ctx();
        // WebKit may start a context suspended; the meter needs it running.
        void ctx.resume?.().catch(() => {});
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 1024;
        ctx.createMediaStreamSource(stream).connect(analyser);
        const mime = recorderMime();
        const recorder = new MediaRecorder(
          stream,
          mime ? { mimeType: mime } : undefined,
        );
        const chunks: Blob[] = [];
        recorder.ondataavailable = (e) => {
          if (e.data.size > 0) chunks.push(e.data);
        };
        const s: Session = {
          stream,
          ctx,
          analyser,
          recorder,
          chunks,
          startedAt: performance.now(),
          raf: 0,
          clock: setInterval(() => {
            this.elapsed = (performance.now() - s.startedAt) / 1000;
          }, 200),
          limit: setTimeout(() => this.stop(), MAX_MS),
        };
        recorder.onstop = () => void this.finish(s, gen);
        recorder.onerror = () => {
          if (this.session !== s) return;
          this.release(s, true);
          this.session = null;
          this.phase = "idle";
          this.fail({
            zh: "录音中断了，请再试一次。",
            en: "The recording was interrupted; please try again.",
          });
        };
        this.session = s;
        this.elapsed = 0;
        this.level = 0;
        this.meter(s);
        recorder.start();
        this.phase = "recording";
      } catch (e) {
        // Whatever was set up so far is let go of: the microphone, the timers, the context.
        const s = this.session;
        this.session = null;
        if (s) this.release(s, true);
        else {
          stream.getTracks().forEach((tr) => tr.stop());
          void ctx?.close().catch(() => {});
        }
        this.phase = "idle";
        this.fail(micProblem(e));
      }
    } finally {
      this.starting = false;
    }
  }

  /** Follow the microphone's loudness for the meter while this session records. */
  private meter(s: Session): void {
    const buf = new Float32Array(s.analyser.fftSize);
    const step = () => {
      if (this.session !== s) return;
      s.analyser.getFloatTimeDomainData(buf);
      let sum = 0;
      for (const x of buf) sum += x * x;
      const now = Math.min(1, Math.sqrt(sum / buf.length) * 5);
      // Rise at once, fall slowly: the meter reads as speech, not as flicker.
      this.level = Math.max(now, this.level * 0.88);
      s.raf = requestAnimationFrame(step);
    };
    s.raf = requestAnimationFrame(step);
  }

  /** Let go of the microphone and the timers; the audio context too unless it is still needed. */
  private release(s: Session, closeContext: boolean): void {
    cancelAnimationFrame(s.raf);
    clearInterval(s.clock);
    clearTimeout(s.limit);
    s.stream.getTracks().forEach((tr) => tr.stop());
    if (closeContext) void s.ctx.close().catch(() => {});
    this.level = 0;
  }

  /** Finish the recording and turn it into text. */
  stop(): void {
    const s = this.session;
    if (this.phase !== "recording" || !s) return;
    // A slip of the finger (a double click): nothing was said, nothing is reported.
    if (performance.now() - s.startedAt < MIN_SECONDS * 1000) {
      this.cancel();
      return;
    }
    this.phase = "transcribing";
    try {
      s.recorder.stop(); // -> onstop -> finish
    } catch {
      void this.finish(s, this.generation);
    }
  }

  /** Throw the recording (or the transcription under way) away. */
  cancel(): void {
    this.generation++;
    const s = this.session;
    this.session = null;
    if (s) {
      this.release(s, true);
      try {
        if (s.recorder.state !== "inactive") s.recorder.stop();
      } catch {
        // already stopped
      }
    }
    this.phase = "idle";
    this.elapsed = 0;
  }

  private async finish(s: Session, gen: number): Promise<void> {
    if (this.session === s) this.session = null;
    this.release(s, false);
    try {
      if (gen !== this.generation) return; // cancelled
      const blob = new Blob(s.chunks, {
        type: s.recorder.mimeType || s.chunks[0]?.type || "",
      });
      let samples: Float32Array;
      try {
        samples = await toMono16k(blob, s.ctx);
      } catch {
        if (gen === this.generation)
          this.fail({
            zh: "没能读出这段录音，请再试一次。",
            en: "The recording couldn’t be read; please try again.",
          });
        return;
      }
      if (gen !== this.generation) return;
      if (samples.length < MIN_SECONDS * SAMPLE_RATE) return; // a slip: dropped silently
      let text: string;
      try {
        text = await api.transcribe(toBase64(wavFile(samples)));
      } catch (e) {
        // The backend words these for the user (too quiet, no model, the server refused).
        if (gen === this.generation) this.fail(same(errText(e)));
        return;
      }
      if (gen !== this.generation) return;
      const said = text.trim();
      if (said) this.target?.(said);
      else
        this.fail({
          zh: "没有识别出文字。",
          en: "No words were recognised.",
        });
    } finally {
      void s.ctx.close().catch(() => {});
      if (gen === this.generation) {
        this.phase = "idle";
        this.elapsed = 0;
      }
    }
  }
}

export const voice = new VoiceStore();
