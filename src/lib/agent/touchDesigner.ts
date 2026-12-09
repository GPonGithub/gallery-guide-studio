'use client';

import { centreKey } from './spotlightCentre';
import { characterColor, characterLook } from './characterLook';
import { useSyncExternalStore } from 'react';
import { isMade, type MediaAsset } from './media';
import {
  currentMediaScene,
  loadLibrary,
  onLibrarySaved,
  onMediaSceneChange,
  savedMediaFolder,
  type StoredLibrary,
} from './mediaFolder';
import { areaUvMatrix } from './roomPlacement';
import type { Shown } from './mediaShow';
import { onVoiceReading } from './voiceLevel';
import { masterLevel, onMasterChange } from './masterVolume';
import { currentTeam, teamLabel } from '@/lib/team';

/**
 * The live link to TouchDesigner for the room's media. The browser connects
 * straight to the Immersive Lab receiver (a Web Server DAT made by
 * public/touchdesigner/build_immersive_lab.py) with a WebSocket and sends small
 * JSON messages — its message_guide table lists them:
 *
 *   media show / play / hide   a picture or video in projection area 1–11
 *   sound play / stop          a sound, on TouchDesigner's own audio slots
 *   levels                     the sounds' volume (Music / Sounds volume and dip)
 *   clear                      everything off (sent on connecting)
 *   medialist                  the media list, so TouchDesigner can check its files
 *   hello                      answered with "ready" and its media folder
 *   projectors …               the projector windows (Set up the projectors): their
 *                              numbers on or off, and which projector shows which part
 *   numbers …                  the area numbers on the shapes (area_labels) on or off
 *   label show / hide          the scene label on zone 1 · area 2 (sceneLabel.ts)
 *
 * The room diagram is mirrored: whatever mediaShow shows in an area is sent
 * there (syncVisuals). Sounds go too when "Sounds play on" says TouchDesigner.
 * Settings are kept in this browser (per team).
 */

export type SoundsOn = 'computer' | 'touchdesigner' | 'both';
export type TDSettings = { on: boolean; address: string; sounds: SoundsOn };
/** TouchDesigner's projector windows (made by projector_output.py): how many, open, and their numbers showing. */
export type TDProjectors = { count: number; open: number; identify: boolean };
export type TDStatus = {
  state: 'off' | 'connecting' | 'connected' | 'closed';
  /** From TouchDesigner's "ready": its media folder, and whether it exists there. */
  mediaFolder?: string;
  folderFound?: boolean;
  /** The size of an area's picture there (from "ready"; 1920 x 1080 until it says). */
  size?: { width: number; height: number };
  /** Its projector windows; null when it has none, undefined until it says. */
  projectors?: TDProjectors | null;
  /** Whether the area numbers show on the shapes (area_labels); null when it has none. */
  areaNumbers?: boolean | null;
  /** TouchDesigner's latest answer, e.g. "area 3: shown" or "M-007: file missing". */
  last?: { ok: boolean; text: string };
};

const SETTINGS_KEY = 'touchdesigner-media';
const DEFAULTS: TDSettings = { on: false, address: 'ws://localhost:9980', sounds: 'computer' };
const RETRY_MS = 3000;

function readSettings(): TDSettings {
  try {
    return { ...DEFAULTS, ...(JSON.parse(window.localStorage.getItem(SETTINGS_KEY) ?? '{}') as Partial<TDSettings>) };
  } catch {
    return DEFAULTS;
  }
}

let settings: TDSettings | null = null;
let status: TDStatus = { state: 'off' };
let socket: WebSocket | null = null;
let retry: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};

export function tdSettings(): TDSettings {
  if (typeof window === 'undefined') return DEFAULTS;
  if (!settings) {
    settings = readSettings();
    if (settings.on) connect();
  }
  return settings;
}

export const useTDSettings = () => useSyncExternalStore(subscribe, tdSettings, () => DEFAULTS);
export const useTDStatus = () =>
  useSyncExternalStore(
    subscribe,
    () => status,
    () => status,
  );

/** Changes the settings (and connects or disconnects to match). */
export function setTDSettings(change: Partial<TDSettings>) {
  const before = tdSettings();
  settings = { ...before, ...change };
  try {
    window.localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // kept for this page only
  }
  if (!settings.on) disconnect();
  else if (!before.on || settings.address !== before.address) connect();
  changed();
}

const setStatus = (next: Partial<TDStatus>) => {
  status = { ...status, ...next };
  changed();
};

/*
 * The page's one live connection, kept on the window: when this file is reloaded while the page stays open
 * (the dev server's hot reload), the old copy of it stays connected, with its own idea of what the room
 * shows — on 2026-11-30 an old copy hid the spotlight when a scene opened. Only the newest copy may send.
 */
const LIVE = '__galleryGuideTDSocket';
const live = () => (typeof window === 'undefined' ? null : ((window as unknown as Record<string, WebSocket | undefined>)[LIVE] ?? null));
const setLive = (s: WebSocket) => {
  if (typeof window !== 'undefined') (window as unknown as Record<string, WebSocket | undefined>)[LIVE] = s;
};
const isOpen = () => socket?.readyState === WebSocket.OPEN && (live() === null || live() === socket);

function disconnect() {
  if (retry) clearTimeout(retry);
  retry = null;
  const s = socket;
  socket = null;
  s?.close();
  status = { state: 'off' };
}

function connect() {
  if (retry) clearTimeout(retry);
  retry = null;
  socket?.close();
  const address = tdSettings().address.trim();
  let s: WebSocket;
  try {
    s = new WebSocket(address);
  } catch {
    setStatus({ state: 'closed', last: { ok: false, text: `“${address}” isn’t a WebSocket address (ws://…)` } });
    return;
  }
  socket = s;
  setLive(s);
  setStatus({ state: 'connecting' });
  s.onopen = () => {
    if (socket !== s) return;
    void greet();
  };
  s.onmessage = (e) => {
    if (socket !== s) return;
    let reply: {
      type?: string;
      ok?: boolean;
      result?: string;
      where?: string;
      id?: string;
      mediaFolder?: string;
      folderFound?: boolean;
      width?: number;
      height?: number;
      projectors?: TDProjectors | null;
      areaNumbers?: boolean | null;
    };
    try {
      reply = JSON.parse(String(e.data));
    } catch {
      return;
    }
    if (reply.type === 'ready') {
      setStatus({
        state: 'connected',
        mediaFolder: reply.mediaFolder,
        folderFound: reply.folderFound,
        ...(reply.width && reply.height && { size: { width: reply.width, height: reply.height } }),
      });
      readyListeners.forEach((listener) => listener());
    } else if (reply.type === 'result' && reply.result) {
      const who = [reply.where, reply.id].filter(Boolean).join(' · ');
      setStatus({
        last: { ok: reply.ok !== false, text: who ? `${who}: ${reply.result}` : reply.result },
        ...('projectors' in reply ? { projectors: reply.projectors } : {}),
        ...('areaNumbers' in reply ? { areaNumbers: reply.areaNumbers } : {}),
      });
    }
  };
  s.onclose = () => {
    if (socket !== s) return;
    socket = null;
    setStatus({ state: 'closed' });
    if (tdSettings().on) retry = setTimeout(connect, RETRY_MS);
  };
}

/** Called each time TouchDesigner answers "ready" (after connecting): sceneLabel sends the label then. */
const readyListeners = new Set<() => void>();
export function onTDReady(listener: () => void) {
  readyListeners.add(listener);
}

/** The size of an area's picture in TouchDesigner. */
export const tdOutputSize = () => status.size ?? { width: 1920, height: 1080 };

/** Called each time TouchDesigner has been greeted (and its room cleared and re-sent) — markerPlay puts the marker's stage back up. */
const connectedListeners = new Set<() => void>();
export function onTDConnected(listener: () => void) {
  connectedListeners.add(listener);
}

/**
 * The open scene's media folder's name: TouchDesigner finds a file in that folder inside its own Media
 * Folder (the browser can't tell it where the folder is on disk — keep each scene's folder in one place).
 */
let folderName = '';
// With it goes the team ("Team AE"): a student team's scene folders live in its own folder
// (Documents/2026 Fall Student Work/Team AE/…), where TouchDesigner looks when its Media Folder hasn't the folder.
const withFolder = <T extends Record<string, unknown>>(message: T) =>
  folderName ? { ...message, folder: folderName, team: teamLabel(currentTeam()) } : message;

/**
 * The name of the folder the open scene reads: the folder itself, when it's kept, else the name its library
 * was listed with (2026-11-18: a library could carry another folder's name — Copy media from… — and
 * TouchDesigner then reported every file missing while the drawing, reading the folder itself, showed them).
 */
async function folderNameOf(library: StoredLibrary | null): Promise<string> {
  const folder = await savedMediaFolder().catch(() => null);
  return folder?.name || library?.folderName || '';
}

/** The open scene's media list (each scene has its own folder): sent on connecting, and when another scene opens. */
async function sendMediaList() {
  // No scene open yet (just after a reload): nothing to send — and the folder's name, if a scene opening
  // already set it, is kept. It's sent when the scene opens (onMediaSceneChange, below).
  if (!currentMediaScene()) return;
  const library = await loadLibrary();
  folderName = await folderNameOf(library);
  send({
    type: 'medialist',
    ...(folderName && { folder: folderName, team: teamLabel(currentTeam()) }),
    items: (library?.assets ?? []).map((a) => ({
      id: a.id,
      name: a.name,
      path: a.path,
      kind: a.kind,
      status: a.status,
    })),
  });
}
/** The open scene's folder name kept current, and TouchDesigner told its media list when connected. */
const refreshFolder = () => {
  if (isOpen()) void sendMediaList();
  else void loadLibrary().then(async (library) => (folderName = await folderNameOf(library)));
};
if (typeof window !== 'undefined') {
  onMediaSceneChange(refreshFolder);
  // A folder chosen (or refreshed) for the open scene: until 2026-11-16 the old name - empty for a new
  // scene - went on being sent until the scene was reopened, so TouchDesigner reported "file missing".
  onLibrarySaved((scene) => {
    if (scene === currentMediaScene()) refreshFolder();
  });
}

/** On connecting: hello, the projectors, the media list, a clean room, then what's on now (pictures, video, levels). */
async function greet() {
  send({ type: 'hello' });
  send({ type: 'projectors', action: 'status' });
  send({ type: 'numbers', action: 'status' });
  await sendMediaList();
  greeting = true;
  send({ type: 'clear' });
  greeting = false;
  sent.clear();
  syncVisuals(current);
  if (lastLevels) send({ type: 'levels', gain: lastLevels.gain * masterLevel(), ms: 0 });
  connectedListeners.forEach((listener) => listener());
  if (projectionsWanted.length > 0) {
    openProjections();
    projectionsWanted.splice(0).forEach((done) => done());
  }
}

// --- the projectors --------------------------------------------------------

/** Show projections clicks waiting for the connection (resolved once it's greeted). */
const projectionsWanted: (() => void)[] = [];
const openProjections = () => {
  send({ type: 'projectors', action: 'identify', on: false });
  send({ type: 'projectors', action: 'open' });
};

/** Connects (if need be) and opens TouchDesigner's projector windows, without their numbers; resolves once they're open. */
export function showProjections(address?: string): Promise<void> {
  if (isOpen() && (!address || address === tdSettings().address)) {
    openProjections();
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    projectionsWanted.push(resolve);
    setTDSettings({ on: true, ...(address ? { address } : {}) });
  });
}

/** Sends one message, if connected; returns whether it went. */
export function send(message: Record<string, unknown>): boolean {
  if (!isOpen()) return false;
  // A scene opening while Scene 0 is up (the bridge): Scene 0 is all the room shows (the open scene is held
  // back), so there's nothing to clear — clearing would start the spotlight's page over (a jump) and stop
  // Scene 0's sounds. It plays on, seamlessly (2026-11-30).
  if (message.type === 'clear' && bridgeShown && !greeting) return true;
  socket!.send(JSON.stringify(message));
  // The room cleared on connecting while Scene 0 is up: it goes straight back.
  if (message.type === 'clear' && bridgeShown) showBridge();
  return true;
}
/** True while greet clears a newly connected TouchDesigner (that clear always goes). */
let greeting = false;

// --- the room's pictures and video ------------------------------------------

/** What was last sent to each area (the very object mediaShow made — a new one means show it again). */
const sent = new Map<number, Shown>();
let current: Shown[] = [];

export const visualMessage = (
  area: number,
  asset: Pick<MediaAsset, 'id' | 'path' | 'kind' | 'value'>,
  loop: boolean,
) => ({
  type: 'media',
  action: asset.kind === 'video' ? 'play' : 'show',
  area,
  id: asset.id,
  // A text or colour has no file: its words or hex colour travel instead.
  ...(isMade(asset.kind) ? { value: asset.value ?? '' } : { path: asset.path }),
  // An AI character: TouchDesigner shows this app's character page (a Web Render TOP). The spotlight
  // (Scene 0's circle) is a page of this app too, shown the same way.
  ...(asset.kind === 'character' && { url: characterUrl(asset.value ?? '') }),
  // Its centre's brightness is this area's own (centreKey): each ring follows its own bar's slider.
  ...(asset.kind === 'spotlight' && { url: spotlightUrl(asset.value, centreKey(asset.id, area)) }),
  // Disco: its page, told which area it is (each beat's pulses name their areas) and its settings.
  ...(asset.kind === 'disco' && { url: discoUrl(asset.value ?? '', area) }),
  kind: asset.kind === 'spotlight' || asset.kind === 'disco' ? 'character' : asset.kind,
  loop,
});

/** The page TouchDesigner shows for Disco in one area: it hears the pulses through the receiver (disco.ts). */
export function discoUrl(value: string, area: number): string {
  if (typeof window === 'undefined') return '';
  const q = new URLSearchParams({ td: tdSettings().address.trim(), area: String(area), s: value });
  return `${window.location.origin}/disco/show?${q}`;
}

/** The page TouchDesigner shows for the spotlight circle (SpotlightCircle). */
export function spotlightUrl(value?: string, id?: string): string {
  if (typeof window === 'undefined') return '';
  const query = new URLSearchParams({ ...(id && { id }), ...(value === 'ring' && { style: 'ring' }) }).toString();
  return `${window.location.origin}/spotlight/show${query ? `?${query}` : ''}`;
}

/**
 * The page TouchDesigner shows for an AI character: the orb in its colour, which connects back to
 * TouchDesigner's receiver to hear the voice (the voice plays here, in the Designer).
 */
function characterUrl(value: string): string {
  if (typeof window === 'undefined') return '';
  const q = new URLSearchParams({ td: tdSettings().address.trim() });
  const color = characterColor(value);
  if (color) q.set('color', color.slice(1));
  // The phone look: the orb on a phone's screen (black around it in the area).
  if (characterLook(value) === 'phone') q.set('look', 'phone');
  return `${window.location.origin}/ai-character/show?${q}`;
}

/*
 * The voice, for the characters in TouchDesigner's areas: while one is showing there, each reading of
 * the chatbot's voice goes to TouchDesigner (~30 a second), which hands it to the character pages.
 * Not logged or answered there — it's a stream, not a command.
 */
onVoiceReading((r) => {
  if (!current.some((s) => s.kind === 'character')) return;
  send({
    type: 'voice',
    action: 'level',
    level: +r.level.toFixed(3),
    low: +r.low.toFixed(3),
    mid: +r.mid.toFixed(3),
    high: +r.high.toFixed(3),
  });
});

/** An area's entry remade only for a new brightness (mediaShow's setShownBrightness): the one it replaced. */
const brightnessOnly = new WeakMap<Shown, Shown>();
export const markBrightnessOnly = (next: Shown, previous: Shown) => brightnessOnly.set(next, previous);

/** Mirrors the room diagram into TouchDesigner (called by mediaShow on every change). */
export function syncVisuals(scene: Shown[], quick = false) {
  current = scene;
  if (!isOpen()) return;
  // The spotlight bridge has the room (spotlight.ts): what the open scene shows waits until it's over.
  if (bridge || bridgeTimer || revealing) return;
  // Scene 0 open (to edit the spotlight): it reaches the room only through W4-02 button 1, so the room
  // stays as the button left it — dark — however it's edited.
  const showing = sceneZeroOpen ? [] : scene;
  const now = new Map(showing.map((s) => [s.area, s]));
  for (const [area, s] of now) {
    const before = sent.get(area);
    if (before === s) continue;
    const brightness = +(s.brightness ?? 1).toFixed(3);
    // Only its brightness changed (its bar's ☀ slider): dimmed or brightened where it is, not started again.
    if (before && brightnessOnly.get(s) === before) {
      if ((before.brightness ?? 1) !== (s.brightness ?? 1)) send({ type: 'media', action: 'brightness', area, brightness });
      sent.set(area, s);
      continue;
    }
    // Its bar fades in: eased up from black (to its brightness) — coming back from the spotlight, at least that long.
    const fade = quick ? 0 : Math.max(s.fadeIn ?? 0, revealFade);
    const message = {
      ...visualMessage(area, { id: s.assetId, path: s.path, kind: s.kind, value: s.value }, s.loop),
      ...(fade > 0 && { fade }),
      brightness,
    };
    // Placed on the room drawing: the area shows its slice of the whole picture (see roomPlacement.ts).
    send(withFolder(s.place ? { ...message, uv: areaUvMatrix(area, s.place) } : message));
    sent.set(area, s);
  }
  for (const area of [...sent.keys()]) {
    if (now.has(area)) continue;
    // Its bar fades out: eased down to black, then hidden.
    const fade = !quick && sent.get(area)?.fadeOut;
    send({ type: 'media', action: 'hide', area, ...(fade && { fade }) });
    sent.delete(area);
  }
}

// --- the spotlight bridge (spotlight.ts) -------------------------------------------

/** One area of Scene 0 while the bridge is on: the message that puts its item up. */
type BridgeArea = { area: number; message: Record<string, unknown> };
/** Scene 0 while the bridge is on (null: off). */
let bridge: { areas: BridgeArea[] } | null = null;
/** Whether Scene 0 is up in TouchDesigner yet (it waits for the room to fade to black first). */
let bridgeShown = false;
/** Coming back from it: Scene 0 fading out, the open scene not up yet. */
let revealing = false;
/** While the scene comes back: how long each area takes to fade up. */
let revealFade = 0;
let bridgeTimer: ReturnType<typeof setTimeout> | null = null;

function showBridge(fade = 0) {
  if (!bridge) return;
  bridgeShown = true;
  for (const a of bridge.areas) send(fade > 0 ? { ...a.message, fade } : a.message);
}

/**
 * The room fades to black (everything showing, over `fadeOut` s); then `onDark` runs and Scene 0 comes
 * up on its areas (over `fadeIn` s). Until it's off, the open scene's pictures and video wait (syncVisuals
 * keeps the latest), and a room cleared meanwhile (a scene opening) gets Scene 0 back straight away.
 */
export function tdBridgeOn(areas: BridgeArea[], fadeOut: number, fadeIn: number, onDark?: () => void) {
  if (bridgeTimer) clearTimeout(bridgeTimer);
  revealing = false;
  revealFade = 0;
  bridge = { areas };
  bridgeShown = false;
  for (const area of sent.keys()) send({ type: 'media', action: 'hide', area, ...(fadeOut > 0 && { fade: fadeOut }) });
  sent.clear();
  bridgeTimer = setTimeout(() => {
    bridgeTimer = null;
    onDark?.();
    showBridge(fadeIn);
  }, fadeOut * 1000);
}

/**
 * Scene 0 edited while the bridge is on (the circle moved, resized, put on other areas): the room follows
 * straight away — areas it left go dark, changed ones show their new item or slice, the rest stay as
 * they are (no fade, no video starting over).
 */
export function tdBridgeUpdate(areas: BridgeArea[]) {
  if (!bridge) return;
  const was = new Map(bridge.areas.map((a) => [a.area, JSON.stringify(a.message)]));
  bridge = { areas };
  if (!bridgeShown) return;
  for (const area of was.keys()) if (!areas.some((a) => a.area === area)) send({ type: 'media', action: 'hide', area });
  for (const a of areas) if (was.get(a.area) !== JSON.stringify(a.message)) send(a.message);
}

/** Whether the open scene is Scene 0 (sceneZero.ts): what it shows stays out of the room. */
let sceneZeroOpen = false;
export function setSceneZeroOpen(open: boolean) {
  if (open === sceneZeroOpen) return;
  sceneZeroOpen = open;
  syncVisuals(current);
}

/**
 * Scene 0 fades out (over `fadeOut` s), then the room comes up on what the scene open now shows (each
 * area over `fadeIn` s, or its bar's own fade in if longer). `onBack` runs just before; if it returns a
 * promise (the marker's stage being put back up), the room waits for it.
 */
export function tdBridgeOff(fadeOut: number, fadeIn: number, onBack?: () => void | Promise<void>) {
  if (!bridge && !bridgeTimer) return;
  if (bridgeTimer) clearTimeout(bridgeTimer);
  const areas = bridgeShown && bridge ? bridge.areas : [];
  bridge = null;
  bridgeShown = false;
  revealing = true;
  for (const a of areas) send({ type: 'media', action: 'hide', area: a.area, ...(fadeOut > 0 && { fade: fadeOut }) });
  bridgeTimer = setTimeout(async () => {
    bridgeTimer = null;
    // Still held back (revealing) while onBack works out what the open scene shows: a scene opened while
    // Scene 0 was up may not have put its stage up yet (2026-11-30: the room stayed black).
    await Promise.resolve(onBack?.()).catch(() => {});
    // Pressed on again meanwhile: that press has the room.
    if (bridge || bridgeTimer) return;
    revealing = false;
    revealFade = fadeIn;
    syncVisuals(current);
    revealFade = 0;
  }, fadeOut * 1000);
}

// --- sounds -----------------------------------------------------------------

/** Whether sounds also play through this computer's speakers (always, while TouchDesigner isn't connected). */
export const soundsHere = () => tdSettings().sounds !== 'touchdesigner' || !isOpen();

/** A sound starting or stopping — sent to TouchDesigner when it plays sounds. */
export function tdSound(
  action: 'play' | 'stop',
  asset: MediaAsset,
  loop = false,
  volume = 1,
  /** How loud each of the room's speakers 1–4 plays it (Spatialized Audio). */
  pan: number[] = [0.5, 0.5, 0.5, 0.5],
  /** Eased in from silence (play) or out to it, then stopped (stop), over this many seconds. */
  fade = 0,
  /** Another scene's media folder (Scene 0's, for the spotlight bridge); none: the open scene's. */
  folder?: string,
) {
  if (tdSettings().sounds === 'computer') return;
  const fading = fade > 0 ? { fade } : {};
  const message = { type: 'sound', action, id: asset.id, path: asset.path, loop, volume, pan, ...fading };
  send(
    action === 'play'
      ? folder !== undefined
        ? { ...message, ...(folder && { folder, team: teamLabel(currentTeam()) }) }
        : withFolder(message)
      : { type: 'sound', action, id: asset.id, ...fading },
  );
}

/** A video in the media folder was replaced (converted to H.264): TouchDesigner opens it again wherever it's up. */
export function tdReloadFile(path: string) {
  send(withFolder({ type: 'media', action: 'reload', path }));
}

/** A playing sound moved in the room (Spatialized Audio): how loud each speaker 1–4 plays it now. */
export function tdSoundPan(id: string, pan: number[]) {
  if (tdSettings().sounds !== 'computer') send({ type: 'sound', action: 'pan', id, pan });
}

/** A playing sound's looping (its bar's loop button) changed. */
export function tdSoundLoop(id: string, loop: boolean) {
  if (tdSettings().sounds !== 'computer') send({ type: 'sound', action: 'loop', id, loop });
}

/** A playing sound's own volume (0–4, its bar's slider) changed. */
export function tdSoundVolume(id: string, volume: number) {
  if (tdSettings().sounds !== 'computer') send({ type: 'sound', action: 'volume', id, volume });
}

let lastLevels: { gain: number } | null = null;

/**
 * The sounds' volume now (0–1), easing over `ms` — the Music / Sounds volume, dipped while the agent talks,
 * times the top bar's master volume (0 while Sound is off).
 */
export function tdLevels(gain: number, ms: number) {
  lastLevels = { gain };
  if (tdSettings().sounds !== 'computer') send({ type: 'levels', gain: gain * masterLevel(), ms });
}
// The master volume moved (or Sound went off or on): TouchDesigner's sounds follow at once.
if (typeof window !== 'undefined') {
  onMasterChange(() => {
    if (lastLevels) tdLevels(lastLevels.gain, 60);
  });
}
