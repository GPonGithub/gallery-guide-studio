'use client';

/**
 * Disco's engine (the look is discoLook.ts). While a Disco item shows in some areas and music plays, it
 * listens for beats (musicLevel.ts) and, on each, picks which of those areas pulse and in what colour —
 * by the item's Spread, never the same colour twice running or next door, a little apart in time so they
 * don't all flash at once. The pulses go to the studio's own room drawing (onDiscoHits) and, through
 * TouchDesigner's receiver, to the Disco page in each area (it passes on anything starting
 * {"type":"voice"} to the pages that asked — as it does for the AI character).
 */

import { currentShowing, onShowingChange, type Shown } from './mediaShow';
import { readMusic } from './musicLevel';
import { discoMicSettings, resumeDiscoMic } from './discoMic';
import { currentVoiceReading } from './voiceLevel';
import { onPersonTalking } from './dualMic';
import { send } from './touchDesigner';
import { zoneOfArea } from './projectionLayout';
import { activeCount, parseDisco, pickColor, pingPong, sequenceColor, type DiscoHit, type DiscoRoom, type DiscoSettings } from './discoLook';

/** The room's state and each beat's pulses, as the studio's own drawing hears them. */
type Listener = { room: (r: DiscoRoom) => void; hits: (h: DiscoHit[]) => void };
const listeners = new Set<Listener>();
let room: DiscoRoom = { playing: false, duck: 1 };
export const discoRoom = () => room;

// --- the full-brightness test ------------------------------------------------------------------------

/** Every area showing Disco held at solid white, 100%: to check what TouchDesigner puts out. */
let testing = false;
const testListeners = new Set<() => void>();
export const discoTesting = () => testing;
export function onDiscoTest(l: () => void): () => void {
  testListeners.add(l);
  return () => {
    testListeners.delete(l);
  };
}
export function setDiscoTest(on: boolean) {
  if (on === testing) return;
  testing = on;
  room = { ...room, test: on };
  listeners.forEach((l) => l.room(room));
  testListeners.forEach((l) => l());
  tell([]);
}
export function onDisco(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
/** The studio's own feed for its drawing of the room (DiscoCell): the room as it is now, then each change and beat. */
export const studioDiscoFeed = (listener: Listener) => {
  listener.room(room);
  return onDisco(listener);
};

// --- hearing the beat ----------------------------------------------------------------------------------

const TICK_MS = 16;
/** How long a stretch of readings the beat is judged against (~1 s). */
const HISTORY = 64;
/** No two beats closer than this (~200 beats a minute at most). */
const MIN_GAP_MS = 220;
/** Music still going after this long with no beat (a pad, a slow song): a soft pulse anyway. */
const FILLER_MS = 1600;
/** Quieter than this is no music. */
const MUSIC_LEVEL = 0.06;

const flux: number[] = [];
let prevLow = 0;
let prevLevel = 0;
let lastBeat = 0;
let lastMusic = -Infinity;

/** A beat now? Its strength (0–1), or 0. A sudden rise in the bass (and the whole sound) above the recent run. */
function hearBeat(now: number, sensitivity: number): number {
  const m = readMusic();
  if (m.level > MUSIC_LEVEL) lastMusic = now;
  const rise = Math.max(0, m.low - prevLow) + 0.5 * Math.max(0, m.level - prevLevel);
  prevLow = m.low;
  prevLevel = m.level;
  flux.push(rise);
  if (flux.length > HISTORY) flux.shift();
  if (m.level <= MUSIC_LEVEL || now - lastBeat < MIN_GAP_MS || flux.length < 8) return 0;
  const mean = flux.reduce((a, b) => a + b, 0) / flux.length;
  const sd = Math.sqrt(flux.reduce((a, b) => a + (b - mean) ** 2, 0) / flux.length);
  // Sensitivity 10: a rise just over the usual counts; 0: only one far above it.
  const k = 2.6 - 0.2 * sensitivity;
  if (rise <= mean + k * sd + 0.004) return 0;
  lastBeat = now;
  return Math.max(0.3, Math.min(1, (rise - mean) / (3 * sd + 1e-3) * 0.7 + m.level * 0.5));
}

// --- talking: the dip ------------------------------------------------------------------------------------

let personTalking = false;
let voiceAt = -Infinity;
let duck = 1;
function updateDuck(now: number) {
  if (currentVoiceReading().level > 0.03) voiceAt = now;
  // Following the room mic: the clip-on mics hear the same music, and it can pass for someone talking —
  // so only the chatbot's own voice dims the lights then.
  const talking = (personTalking && !discoMicSettings().on) || now - voiceAt < 500;
  const target = talking ? 0.25 : 1;
  duck += (target - duck) * (target < duck ? 0.12 : 0.04); // down quickly, back up gently
}

// --- choosing the areas ---------------------------------------------------------------------------------

/**
 * One Disco item showing: its settings and its areas, zone 1 → 2 → 3 (the order Chase goes round);
 * `joining`: the order areas join in during the build-up; `since`: when its music started.
 */
type Group = {
  assetId: string;
  settings: DiscoSettings;
  areas: number[];
  joining: number[];
  since: number;
  step: number;
  colorStep: number;
};
let groups: Group[] = [];
/** Each area's colour now, so the next one stands apart. */
const colors = new Map<number, string>();
const ZONE_ORDER = [1, 2, 3];
/** The areas that pulsed last beat (Scatter moves on from them). */
let recent: number[] = [];
/** Each item's settings and its areas, for the pages in TouchDesigner (their own settings may be out of date). */
let looks: { s: string; areas: number[] }[] = [];

function regroup(showing: Shown[]) {
  const by = new Map<string, Shown[]>();
  for (const s of showing) if (s.kind === 'disco') by.set(s.assetId, [...(by.get(s.assetId) ?? []), s]);
  looks = [...by.values()].map((shows) => ({ s: shows[0].value ?? '', areas: shows.map((x) => x.area) }));
  const before = new Map(groups.map((g) => [g.assetId, g]));
  groups = [...by.entries()].map(([assetId, shows]) => {
    const was = before.get(assetId);
    const areas = shows
      .map((s) => s.area)
      .sort((a, b) => ZONE_ORDER.indexOf(zoneOfArea(a).id) - ZONE_ORDER.indexOf(zoneOfArea(b).id) || a - b);
    const same = was && was.areas.join() === areas.join();
    return {
      assetId,
      settings: parseDisco(shows[0].value),
      areas,
      joining: same ? was.joining : joiningOrder(areas),
      since: was?.since ?? performance.now(),
      step: was?.step ?? 0,
      colorStep: was?.colorStep ?? 0,
    };
  });
}

/**
 * The order areas join in during the build-up: taking turns between the zones (so it grows all round
 * the room, not one zone filling first), in a random order within each zone.
 */
function joiningOrder(areas: number[]): number[] {
  const shuffled = (xs: number[]) => {
    const a = [...xs];
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  };
  const zones = ZONE_ORDER.map((z) => shuffled(areas.filter((a) => zoneOfArea(a).id === z)));
  const others = shuffled(areas.filter((a) => !ZONE_ORDER.includes(zoneOfArea(a).id)));
  zones.push(others);
  const order: number[] = [];
  for (let i = 0; order.length < areas.length; i++) for (const z of zones) if (z[i] !== undefined) order.push(z[i]);
  return order;
}

/** The areas taking part now, in the item's own order (zone 1 → 2 → 3). */
function activeAreas(g: Group, now: number): number[] {
  const joined = new Set(g.joining.slice(0, activeCount(g.settings, g.areas.length, now - g.since)));
  return g.areas.filter((a) => joined.has(a));
}

/** This beat's pulses for one Disco item. */
function hitsFor(g: Group, strength: number, now: number): DiscoHit[] {
  const s = g.settings;
  // The build-up: only the areas that have joined in so far.
  const areas = activeAreas(g, now);
  const n = areas.length;
  if (!n) return [];
  // Calm: the weak beats are let go by.
  if (s.intensity <= 3 && strength < 0.45) return [];
  // How many at once: one, two on a big beat (or always, turned up high), never more than a third.
  const extra = (strength > 0.8 && s.intensity >= 5 ? 1 : 0) + (s.intensity >= 8 ? 1 : 0);
  const count = Math.min(1 + extra, Math.max(1, Math.ceil(n / 3)));
  const step = g.step++;
  let chosen: number[];
  if (s.spread === 'chase' || s.spread === 'bounce') {
    const i = s.spread === 'chase' ? step % n : pingPong(step, n);
    // Extra pulses across the room from the first, so the chase stays readable.
    chosen = Array.from({ length: count }, (_, k) => areas[(i + Math.round((k * n) / count)) % n]);
  } else {
    let pool = areas;
    if (s.spread === 'zones') {
      const zones = ZONE_ORDER.filter((z) => areas.some((a) => zoneOfArea(a).id === z));
      // Zone 1, then 3, then 2: each beat answers from another part of the room.
      const turn = [...zones.filter((z) => z !== 2), ...zones.filter((z) => z === 2)];
      const z = turn[step % turn.length];
      pool = areas.filter((a) => zoneOfArea(a).id === z);
    }
    // Scatter: anywhere, but not the areas that just pulsed.
    const lastLit = new Set(recent);
    const fresh = pool.filter((a) => !lastLit.has(a));
    const from = [...(fresh.length >= count ? fresh : pool)];
    chosen = [];
    while (chosen.length < Math.min(count, from.length)) chosen.push(from.splice(Math.floor(Math.random() * from.length), 1)[0]);
  }
  return chosen.map((area, k) => {
    // Apart from its own last colour and the ones lit around it now.
    const near = areas.filter((a) => a !== area && zoneOfArea(a).id === zoneOfArea(area).id).map((a) => colors.get(a) ?? '');
    // Your own three: each pulse the next in order, 1 → 2 → 3 → 1…, round the whole room.
    const color =
      s.palette === 'custom'
        ? sequenceColor(s, g.colorStep++)
        : pickColor(s.palette, [colors.get(area) ?? '', ...near.slice(0, 3), ...chosen.slice(0, k).map((a) => colors.get(a) ?? '')]);
    colors.set(area, color);
    // A little apart in time — the first on the beat, the rest just after — so they don't all flash at once.
    return { area, color, strength, delay: k === 0 ? 0 : k * 40 + Math.round(Math.random() * 30) };
  });
}

// --- running ---------------------------------------------------------------------------------------------

let timer: ReturnType<typeof setInterval> | null = null;
let lastHello = 0;
/** The last moment music was heard: after a few seconds without, the next song builds up from the start again. */
let lastPlaying = -Infinity;
const BUILD_RESTART_MS = 3000;

/** When the settings last went to the pages (with no beat, or every 2 s however busy the music). */
let looksAt = 0;

function tell(hits: DiscoHit[]) {
  const now = performance.now();
  const withLooks = !hits.length || now - looksAt > 2000;
  if (withLooks) looksAt = now;
  listeners.forEach((l) => l.hits(hits));
  // To the pages in TouchDesigner's areas (kept short: the type first, so the receiver passes it on).
  // Each item's settings too, now and then — so a change in the library reaches a page already showing.
  send({
    type: 'voice',
    action: 'disco',
    play: room.playing,
    duck: +room.duck.toFixed(2),
    test: testing,
    hits,
    ...(withLooks && { looks }),
  });
}

function tick() {
  const now = performance.now();
  if (!groups.length) return;
  const sensitivity = Math.max(...groups.map((g) => g.settings.sensitivity));
  let strength = hearBeat(now, sensitivity);
  const playing = now - lastMusic < 700;
  if (playing) {
    if (now - lastPlaying > BUILD_RESTART_MS) groups.forEach((g) => (g.since = now));
    lastPlaying = now;
  }
  updateDuck(now);
  // Long with no beat (a pad, a slow song): a soft pulse, so there's always a colour moving.
  if (!strength && playing && now - lastBeat > FILLER_MS) {
    lastBeat = now;
    strength = 0.35;
  }
  const changed = playing !== room.playing || Math.abs(duck - room.duck) > 0.03;
  if (changed) {
    room = { playing, duck, test: testing };
    listeners.forEach((l) => l.room(room));
  }
  if (strength && playing) {
    const hits = groups.flatMap((g) => hitsFor(g, strength, now));
    recent = hits.map((h) => h.area);
    tell(hits);
    lastHello = now;
  } else if (changed || now - lastHello > 400) {
    // Every so often even with no beat, so a page that has just opened knows whether the music is on.
    tell([]);
    lastHello = now;
  }
}

function update() {
  const before = JSON.stringify(looks);
  regroup(currentShowing());
  // New settings: told to the pages now, not at the next hello.
  if (timer && JSON.stringify(looks) !== before) tell([]);
  if (groups.length && !timer) {
    // A timer, not animation frames: the studio's tab may be behind another window, and a tab playing
    // sound keeps its timers running.
    timer = setInterval(tick, TICK_MS);
  } else if (!groups.length && timer) {
    clearInterval(timer);
    timer = null;
    room = { playing: false, duck: 1, test: testing };
    listeners.forEach((l) => l.room(room));
  }
}

let started = false;
/** Starts following what's showing (once; the page calls it). */
export function startDisco() {
  if (started || typeof window === 'undefined') return;
  started = true;
  onShowingChange(update);
  onPersonTalking((on) => (personTalking = on));
  resumeDiscoMic();
  update();
}
