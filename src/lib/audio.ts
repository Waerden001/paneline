// Turning a recording into what the speech recogniser takes: a WAV file with 16 kHz, 16-bit,
// mono PCM, as base64. The webview records in whatever container it has (webm/opus on
// WebView2, mp4/aac on WKWebView); it is decoded and resampled here, so the backend never needs
// a codec.

export const SAMPLE_RATE = 16_000;

type AudioCtor = typeof AudioContext;
type OfflineCtor = typeof OfflineAudioContext;

/** `AudioContext`, under the name this webview knows it by; undefined when it has none. */
export function audioContextCtor(): AudioCtor | undefined {
  const w = window as unknown as {
    AudioContext?: AudioCtor;
    webkitAudioContext?: AudioCtor;
  };
  return w.AudioContext ?? w.webkitAudioContext;
}

/** Mono samples at `SAMPLE_RATE`, by averaging channels and source samples (no context needed). */
export function resamplePlain(audio: AudioBuffer): Float32Array {
  const channels = Array.from({ length: audio.numberOfChannels }, (_, c) =>
    audio.getChannelData(c),
  );
  const ratio = audio.sampleRate / SAMPLE_RATE;
  const out = new Float32Array(Math.max(0, Math.floor(audio.length / ratio)));
  for (let i = 0; i < out.length; i++) {
    // Each output sample is the mean of the source samples it covers: a plain low-pass.
    const from = Math.floor(i * ratio);
    const to = Math.max(
      from + 1,
      Math.min(audio.length, Math.floor((i + 1) * ratio)),
    );
    let sum = 0;
    for (const ch of channels) for (let j = from; j < to; j++) sum += ch[j];
    out[i] = sum / ((to - from) * channels.length);
  }
  return out;
}

/** Mono samples at `SAMPLE_RATE`: the webview's own resampler, or the plain one if it refuses. */
async function resample(audio: AudioBuffer): Promise<Float32Array> {
  const w = window as unknown as {
    OfflineAudioContext?: OfflineCtor;
    webkitOfflineAudioContext?: OfflineCtor;
  };
  const Offline = w.OfflineAudioContext ?? w.webkitOfflineAudioContext;
  const frames = Math.ceil(audio.duration * SAMPLE_RATE);
  if (!Offline || frames < 1) return resamplePlain(audio);
  try {
    // One output channel: the context mixes the source's channels down.
    const off = new Offline(1, frames, SAMPLE_RATE);
    const src = off.createBufferSource();
    src.buffer = audio;
    src.connect(off.destination);
    src.start();
    return (await off.startRendering()).getChannelData(0);
  } catch {
    // e.g. an old WebKit that only renders at the hardware rate
    return resamplePlain(audio);
  }
}

/** Decode a recording (any container the webview can play) to mono samples at `SAMPLE_RATE`. */
export async function toMono16k(
  blob: Blob,
  ctx: AudioContext,
): Promise<Float32Array> {
  const bytes = await blob.arrayBuffer();
  const audio = await new Promise<AudioBuffer>((resolve, reject) => {
    // The callback form also works in older WebKit; the promise (if any) is the same result.
    const p = ctx.decodeAudioData(bytes, resolve, reject);
    if (p && typeof p.then === "function") p.then(resolve, reject);
  });
  return resample(audio);
}

/** A WAV file: PCM, 16 bit, mono, `SAMPLE_RATE`. */
export function wavFile(samples: Float32Array): Uint8Array {
  const data = samples.length * 2;
  const buf = new ArrayBuffer(44 + data);
  const v = new DataView(buf);
  const text = (at: number, s: string) => {
    for (let i = 0; i < s.length; i++) v.setUint8(at + i, s.charCodeAt(i));
  };
  text(0, "RIFF");
  v.setUint32(4, 36 + data, true);
  text(8, "WAVE");
  text(12, "fmt ");
  v.setUint32(16, 16, true); // format chunk length
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, 1, true); // mono
  v.setUint32(24, SAMPLE_RATE, true);
  v.setUint32(28, SAMPLE_RATE * 2, true); // bytes per second
  v.setUint16(32, 2, true); // bytes per frame
  v.setUint16(34, 16, true); // bits per sample
  text(36, "data");
  v.setUint32(40, data, true);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    v.setInt16(44 + i * 2, Math.round(s < 0 ? s * 0x8000 : s * 0x7fff), true);
  }
  return new Uint8Array(buf);
}

export function toBase64(bytes: Uint8Array): string {
  let bin = "";
  const step = 0x8000; // String.fromCharCode takes a limited number of arguments
  for (let i = 0; i < bytes.length; i += step)
    bin += String.fromCharCode(...bytes.subarray(i, i + step));
  return btoa(bin);
}
