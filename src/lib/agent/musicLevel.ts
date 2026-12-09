/**
 * What the music sounds like right now, for Disco (disco.ts): its bass, mids and highs.
 *
 * One AnalyserNode per AudioContext listens to the timeline's sounds and the background music — a side
 * branch, like the AI character's (voiceLevel.ts): nothing it hears is changed or played twice. Each sound
 * connects into it before its speaker levels, so it still hears the music when TouchDesigner plays the
 * sounds (and this browser's copy is silent at the speakers). The chatbot's voice doesn't come here, so
 * Disco follows the music, not the talking.
 */

const analysers = new Map<BaseAudioContext, AnalyserNode>();

/** The music's listener in this context (made the first time). Connect each sound into it. */
export function musicAnalyser(ctx: AudioContext): AnalyserNode {
  let a = analysers.get(ctx);
  if (!a) {
    a = ctx.createAnalyser();
    a.fftSize = 2048;
    a.smoothingTimeConstant = 0.1; // quick: a beat is a jump from one reading to the next
    // Kept running by a silent path to the output (a branch that leads nowhere can be skipped).
    const mute = ctx.createGain();
    mute.gain.value = 0;
    a.connect(mute);
    mute.connect(ctx.destination);
    analysers.set(ctx, a);
  }
  return a;
}

/** One reading: each band's loudness, 0–1. */
export type MusicReading = { level: number; low: number; mid: number; high: number };

const SILENT: MusicReading = { level: 0, low: 0, mid: 0, high: 0 };
let bins: Float32Array<ArrayBuffer> | null = null;

/** The band's average loudness (0–1) from `from` Hz to `to` Hz, from dB readings (−100 dB → 0, −20 dB → 1). */
function band(data: Float32Array, hzPerBin: number, from: number, to: number): number {
  const a = Math.max(1, Math.floor(from / hzPerBin));
  const b = Math.min(data.length - 1, Math.ceil(to / hzPerBin));
  let sum = 0;
  for (let i = a; i <= b; i++) sum += Math.max(0, Math.min(1, (data[i] + 100) / 80));
  return b >= a ? sum / (b - a + 1) : 0;
}

/**
 * The room microphone's listener (discoMic.ts), when Disco is set to follow the mic: then it's the only one
 * heard, and the timeline's sounds are left out. `gate` (0–1): the room's own noise — each band counts only
 * what's above it, so hiss and hum read as silence, not as music.
 */
let mic: { ctx: AudioContext; analyser: AnalyserNode; gate: number } | null = null;
export function setMicAnalyser(m: { ctx: AudioContext; analyser: AnalyserNode; gate: number } | null) {
  mic = m;
}
export function setMicGate(gate: number) {
  if (mic) mic.gate = Math.max(0, Math.min(0.95, gate));
}

function bands(ctx: BaseAudioContext, a: AnalyserNode): MusicReading {
  if (!bins || bins.length !== a.frequencyBinCount) bins = new Float32Array(a.frequencyBinCount);
  a.getFloatFrequencyData(bins);
  const hz = ctx.sampleRate / a.fftSize;
  const low = band(bins, hz, 30, 150);
  const mid = band(bins, hz, 150, 2000);
  const high = band(bins, hz, 2000, 10000);
  return { level: low * 0.45 + mid * 0.4 + high * 0.15, low, mid, high };
}

/** The mic as it is, before the gate (null: not listening) — what "measure the quiet" reads. */
export function readMicRaw(): MusicReading | null {
  if (!mic || mic.ctx.state !== 'running') return null;
  return bands(mic.ctx, mic.analyser);
}

/** The music now: the loudest of every context's listener (the sounds and the background music may be in different ones) — or the mic's alone, gated. */
export function readMusic(): MusicReading {
  if (mic) {
    const raw = readMicRaw();
    if (!raw) return SILENT;
    const g = mic.gate;
    const over = (v: number) => Math.max(0, (v - g) / (1 - g));
    const low = over(raw.low);
    const mid = over(raw.mid);
    const high = over(raw.high);
    return { level: low * 0.45 + mid * 0.4 + high * 0.15, low, mid, high };
  }
  let best = SILENT;
  for (const [ctx, a] of analysers) {
    if (ctx.state !== 'running') continue;
    const m = bands(ctx, a);
    if (m.level > best.level) best = m;
  }
  return best;
}
