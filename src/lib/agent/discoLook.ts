/**
 * Disco (Make → + Disco): solid bright colours pulsing in the room's areas with the music. This file is the
 * look — the settings, the palettes and the shape of each pulse — shared by the studio (its room drawing
 * and library) and the page TouchDesigner shows in each area (/disco/show). Which area pulses when, and
 * in what colour, is disco.ts's job (the studio decides; every area just draws what it's told).
 *
 * A Disco item's settings are its library value, as JSON (see parseDisco).
 */

export type PaletteId = 'rainbow' | 'neon' | 'sunset' | 'ocean' | 'candy' | 'custom';
export type SpreadId = 'scatter' | 'chase' | 'bounce' | 'zones';

export type DiscoSettings = {
  /** Which colours: any bright colour (rainbow), one of the themes, or your own three in order (custom). */
  palette: PaletteId;
  /** Your own three colours (#rrggbb), for the custom palette: each pulse takes the next, 1 → 2 → 3 → 1… */
  custom: string[];
  /** How the pulses move around the room. */
  spread: SpreadId;
  /** 0–10: how small a beat still sets off a pulse (10: the faintest; 0: only big hits). */
  sensitivity: number;
  /** How quickly a pulse comes up (ms) and how long it takes to die away (ms). */
  attack: number;
  /** How long a pulse stays at its brightest (ms) before it starts to fade. */
  hold: number;
  fade: number;
  /** 0.3–1: how bright every pulse gets at its height (1: full brightness), whatever the beat. */
  peak: number;
  /** 0–0.5: how bright an area rests between pulses, in its last colour (0: black). */
  floor: number;
  /** 0–10: how busy — calm (only the stronger beats, one area at a time) to wild (more areas at once). */
  intensity: number;
  /** Dim while the chatbot speaks or someone talks into the dual mics. */
  duck: boolean;
  /** Build-up: how many areas join in when the music starts (1–12)… */
  buildFrom: number;
  /** …and another every this many seconds while it plays (0: every area from the start). */
  buildEvery: number;
};

export const DISCO_DEFAULTS: DiscoSettings = {
  palette: 'rainbow',
  custom: ['#ff00e6', '#00f0ff', '#fff200'],
  spread: 'scatter',
  sensitivity: 6,
  attack: 30,
  hold: 150,
  fade: 600,
  peak: 1,
  floor: 0.12,
  intensity: 6,
  duck: true,
  buildFrom: 2,
  buildEvery: 3,
};

export const PALETTES: Record<PaletteId, { label: string; colors: string[] }> = {
  rainbow: { label: 'Rainbow (any bright colour)', colors: [] },
  neon: { label: 'Neon', colors: ['#ff00e6', '#00f0ff', '#39ff14', '#fff200', '#ff3131', '#8a2bff'] },
  sunset: { label: 'Sunset', colors: ['#ff4e00', '#ff9a00', '#ff2a6d', '#ffd319', '#ff006e', '#c71fff'] },
  ocean: { label: 'Ocean', colors: ['#00e5ff', '#0077ff', '#00ffa3', '#2b59ff', '#7df9ff', '#00c2a8'] },
  candy: { label: 'Candy', colors: ['#ff71ce', '#01cdfe', '#05ffa1', '#b967ff', '#fffb96', '#ff9ff3'] },
  custom: { label: 'My three colours (in order)', colors: [] },
};

const HEX = /^#[0-9a-f]{6}$/i;
/** The custom palette's colour for the `i`th pulse: 1 → 2 → 3 → 1… */
export const sequenceColor = (s: DiscoSettings, i: number) => s.custom[((i % s.custom.length) + s.custom.length) % s.custom.length];

export const SPREADS: Record<SpreadId, { label: string; hint: string }> = {
  scatter: { label: 'Scatter', hint: 'A different area each beat, anywhere in the room' },
  chase: { label: 'Chase', hint: 'Round the room in order, zone 1 → 2 → 3' },
  bounce: { label: 'Bounce', hint: 'Round the room and back again' },
  zones: { label: 'Zone to zone', hint: 'Each beat answers in another zone' },
};

const clamp = (v: unknown, lo: number, hi: number, fallback: number) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : fallback;
};

/** A Disco item's settings from its library value (anything missing or unreadable: the defaults). */
export function parseDisco(value: string | undefined | null): DiscoSettings {
  let raw: Partial<DiscoSettings> = {};
  try {
    raw = value ? (JSON.parse(value) as Partial<DiscoSettings>) : {};
  } catch {
    // Not JSON: the defaults.
  }
  const d = DISCO_DEFAULTS;
  return {
    palette: raw.palette && raw.palette in PALETTES ? raw.palette : d.palette,
    custom: d.custom.map((c, i) => {
      const v = Array.isArray(raw.custom) ? raw.custom[i] : undefined;
      return typeof v === 'string' && HEX.test(v) ? v.toLowerCase() : c;
    }),
    spread: raw.spread && raw.spread in SPREADS ? raw.spread : d.spread,
    sensitivity: clamp(raw.sensitivity, 0, 10, d.sensitivity),
    attack: clamp(raw.attack, 0, 500, d.attack),
    hold: clamp(raw.hold, 0, 2000, d.hold),
    fade: clamp(raw.fade, 100, 3000, d.fade),
    peak: clamp(raw.peak, 0.3, 1, d.peak),
    floor: clamp(raw.floor, 0, 0.5, d.floor),
    intensity: clamp(raw.intensity, 0, 10, d.intensity),
    duck: typeof raw.duck === 'boolean' ? raw.duck : d.duck,
    buildFrom: Math.round(clamp(raw.buildFrom, 1, 12, d.buildFrom)),
    buildEvery: clamp(raw.buildEvery, 0, 20, d.buildEvery),
  };
}
export const discoValue = (s: DiscoSettings) => JSON.stringify(s);

// --- colours -------------------------------------------------------------------------------------------

const hue = (hex: string) => {
  const n = parseInt(hex.slice(1), 16);
  const r = (n >> 16) / 255;
  const g = ((n >> 8) & 255) / 255;
  const b = (n & 255) / 255;
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  if (d === 0) return 0;
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return (h * 60 + 360) % 360;
};
const hueGap = (a: number, b: number) => Math.min(Math.abs(a - b), 360 - Math.abs(a - b));
const hslHex = (h: number) => {
  // Full saturation, lightness 0.55: bright, never pastel or muddy.
  const s = 1;
  const l = 0.55;
  const k = (n: number) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1));
  return `#${[f(0), f(8), f(4)].map((x) => Math.round(x * 255).toString(16).padStart(2, '0')).join('')}`;
};

/**
 * A bright colour from the palette that stands apart from `avoid` (the area's last colour and the ones lit
 * nearby): never the same twice running, and never a near-match next door.
 */
export function pickColor(palette: PaletteId, avoid: string[], random = Math.random): string {
  const avoidHues = avoid.filter(Boolean).map(hue);
  const ok = (h: number, gap: number) => avoidHues.every((a) => hueGap(a, h) >= gap);
  // The custom palette goes in order (sequenceColor); asked here anyway, any bright colour.
  if (palette === 'rainbow' || palette === 'custom') {
    for (let i = 0; i < 12; i++) {
      const h = random() * 360;
      if (ok(h, 60)) return hslHex(h);
    }
    return hslHex(random() * 360);
  }
  const colors = PALETTES[palette].colors;
  const fresh = colors.filter((c) => !avoid.includes(c));
  const apart = fresh.filter((c) => ok(hue(c), 35));
  const from = apart.length ? apart : fresh.length ? fresh : colors;
  return from[Math.floor(random() * from.length)];
}

// --- one area's pulse ----------------------------------------------------------------------------------

/** A pulse told to one area: its colour and strength (0–1), starting `delay` ms after it arrives. */
export type DiscoHit = { area: number; color: string; strength: number; delay: number };

/** What an area is showing: its last pulse (when it started, where it started from) and its colour. */
export type AreaPulse = { color: string; strength: number; at: number; from: number };

/**
 * How the room is now, as the studio tells every area: the music on or not, the dip under talking (0–1,
 * 1: none), and the full-brightness test (every area solid white at 100%, whatever else is going on).
 */
export type DiscoRoom = { playing: boolean; duck: number; test?: boolean };

/**
 * The brightest an area gets (0–1): the item's Peak, the same for every pulse — how hard the beat was
 * changes how many areas pulse and how often, not how bright.
 */
export const peakOf = (s: DiscoSettings) => s.peak;

/**
 * How bright an area is at `now` (ms, performance.now()): its pulse rising over `attack` from wherever it
 * was, staying at its brightest for `hold`, then easing down over `fade` to the resting floor. `playing` (0–1, eased): how much the music is on —
 * with no music the floor goes too, so the area fades to black.
 */
export function brightnessAt(p: AreaPulse | null, s: DiscoSettings, now: number, playing: number): number {
  const floor = s.floor * playing;
  if (!p) return floor;
  const t = now - p.at;
  if (t < 0) return Math.max(floor, p.from);
  const peak = peakOf(s);
  if (t < s.attack) return p.from + (peak - p.from) * (t / Math.max(1, s.attack));
  if (t < s.attack + s.hold) return peak;
  const left = Math.max(0, 1 - (t - s.attack - s.hold) / s.fade);
  return floor + (peak - floor) * left * left;
}

/** An area taking a new pulse (once its delay is up): it rises from how bright it is now (no jump down first). */
export function startPulse(was: AreaPulse | null, hit: DiscoHit, s: DiscoSettings, now: number, playing: number): AreaPulse {
  return { color: hit.color, strength: hit.strength, at: now, from: brightnessAt(was, s, now, playing) };
}

/**
 * The build-up: how many of an item's `n` areas take part `elapsed` ms after the music started —
 * `buildFrom` at first, one more every `buildEvery` seconds, up to all of them.
 */
export function activeCount(s: DiscoSettings, n: number, elapsed: number): number {
  if (s.buildEvery <= 0) return n;
  return Math.min(n, s.buildFrom + Math.floor(Math.max(0, elapsed) / (s.buildEvery * 1000)));
}

/** The build-up in words, for the settings: "2 at the start, 3 by 5 s, 5 by 10 s, 7 by 15 s". */
export function buildSummary(s: DiscoSettings): string {
  if (s.buildEvery <= 0) return 'Every area from the start';
  const at = (sec: number) => s.buildFrom + Math.floor(sec / s.buildEvery);
  return `${s.buildFrom} at the start, ${[5, 10, 15, 30].map((t) => `${at(t)} by ${t} s`).join(', ')}`;
}

/**
 * Pretend music for the studio's previews (the Make panel, the library): beats at 120 a minute, every
 * fourth a big one, with a few areas taking turns — so the settings can be judged before any music plays.
 */
export function demoHits(s: DiscoSettings, allAreas: number[], beat: number, last: Map<number, string>, seq = { n: 0 }): DiscoHit[] {
  const strength = beat % 4 === 0 ? 1 : beat % 2 === 0 ? 0.6 : 0.35;
  // The build-up too: the pretend song starts again once every area has been going for 4 s.
  const all = allAreas.length;
  const cycle = s.buildEvery > 0 ? Math.max(0, all - s.buildFrom) * s.buildEvery * 1000 + 4000 : Infinity;
  const areas = allAreas.slice(0, activeCount(s, all, (beat * 500) % cycle));
  const n = areas.length;
  const i = s.spread === 'bounce' ? pingPong(beat, n) : s.spread === 'scatter' ? Math.floor(Math.random() * n) : beat % n;
  const count = strength > 0.8 && s.intensity >= 5 && n > 2 ? 2 : 1;
  return Array.from({ length: count }, (_, k) => {
    const area = areas[(i + k * Math.ceil(n / 2)) % n];
    const color = s.palette === 'custom' ? sequenceColor(s, seq.n++) : pickColor(s.palette, [last.get(area) ?? '', ...last.values()].slice(0, 3));
    last.set(area, color);
    return { area, color, strength, delay: k * 45 };
  });
}

/** 0, 1, … n-1, n-2, … 1, 0, 1 … */
export const pingPong = (i: number, n: number) => {
  if (n < 2) return 0;
  const p = i % (2 * n - 2);
  return p < n ? p : 2 * n - 2 - p;
};
