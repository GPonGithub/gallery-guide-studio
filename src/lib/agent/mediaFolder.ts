'use client';

import { useSyncExternalStore } from 'react';
import { run } from '@/lib/browserDb';
import { currentTeam, teamLabel } from '@/lib/team';
import { findLocalFolder, isLocalRecord, LocalDir, localDir } from './localFolder';
import {
  CONTROL_FADE_SECONDS,
  formatId,
  isMade,
  kindOf,
  readActionTiming,
  wordsControls,
  wordsSayLoop,
  type ActionControl,
  type ActionKind,
  type ActionReading,
  type ActionTiming,
  type FoundFile,
  type MediaAsset,
  type MediaKind,
} from './media';

/**
 * Reading the media folder on this computer. The browser asks once which
 * folder (Chrome or Edge — Safari and Firefox can't open folders), and
 * remembers it; on a later visit it asks permission again before reading.
 * Nothing is uploaded: the app only lists the files, and opens one when the
 * test window shows it.
 *
 * Every scene has its own folder and its own library (kept under
 * `folder:<scene>` and `library:<scene>`) — even two scenes that chose the
 * same folder keep separate lists. A scene starts with none until one is chosen.
 */

/** A scene's key for its media: its sheet and number, as in "1Lfn…#4". */
export const mediaSceneKey = (scene: { sheetId: string; number: string }) => `${scene.sheetId}#${scene.number}`;

// The scene whose media is in use: the open one — or, while the media tour runs, its demo scene.
let openScene: string | null = null;
let demoScene: string | null = null;
const sceneListeners = new Set<() => void>();
/** The media scene in use now (null: the open scene isn't from a sheet, so has no media). */
export const currentMediaScene = () => demoScene ?? openScene;
/** Set by the page whenever another scene is opened. */
export function setOpenMediaScene(key: string | null) {
  if (key === openScene) return;
  openScene = key;
  sceneListeners.forEach((l) => l());
  // Once a page load: every scene's folder linked by its place on this computer (after a restart, a restore
  // or an import), without the Media Library having to be opened.
  if (key && !linkedThisLoad) {
    linkedThisLoad = true;
    void linkFoldersLocally().catch(() => 0);
  }
}
let linkedThisLoad = false;
/** Set by the media tour (mediaDemo.ts) while its demo scene is in use. */
export function setDemoMediaScene(key: string | null) {
  if (key === demoScene) return;
  demoScene = key;
  sceneListeners.forEach((l) => l());
}
/** Calls `listener` whenever the media scene in use changes (another scene opened, the tour's demo). */
export function onMediaSceneChange(listener: () => void) {
  sceneListeners.add(listener);
}
export const useMediaScene = () =>
  useSyncExternalStore(
    (l) => {
      sceneListeners.add(l);
      return () => {
        sceneListeners.delete(l);
      };
    },
    currentMediaScene,
    () => null,
  );

const folderKey = (scene: string) => `folder:${scene}`;
const libraryKey = (scene: string) => `library:${scene}`;

// The parts of the File System Access API this uses (not all in TypeScript's own types yet).
type Permission = 'granted' | 'denied' | 'prompt';
type DirectoryHandle = FileSystemDirectoryHandle & {
  values(): AsyncIterable<FileSystemHandle>;
  queryPermission(options: { mode: 'read' | 'readwrite' }): Promise<Permission>;
  requestPermission(options: { mode: 'read' | 'readwrite' }): Promise<Permission>;
};
type PickerWindow = Window & {
  showDirectoryPicker?: (options?: { id?: string; mode?: 'read' }) => Promise<DirectoryHandle>;
};

export type MediaFolder = DirectoryHandle;

/** What's stored for a folder: a folder linked by its place on this computer is kept as its path (localFolder.ts). */
const storable = (folder: MediaFolder): unknown => (folder instanceof LocalDir ? folder.record() : folder);
const asFolder = (stored: unknown): MediaFolder | null =>
  isLocalRecord(stored) ? (localDir(stored) as unknown as MediaFolder) : ((stored as MediaFolder | undefined) ?? null);

/**
 * The same folder, linked by its place on this computer when it can be (the app runs here and the folder is
 * in the work folders): found by its name — the team's own first — and checked to hold the same files.
 */
async function linkedLocally(folder: MediaFolder): Promise<MediaFolder> {
  if (folder instanceof LocalDir) return folder;
  const local = await findLocalFolder(folder.name, teamLabel(currentTeam())).catch(() => null);
  if (!local) return folder;
  try {
    const names = async (dir: { values(): AsyncIterable<{ name: string }> }) => {
      const list: string[] = [];
      for await (const e of dir.values()) if (!e.name.startsWith('.')) list.push(e.name);
      return list.sort().join('|');
    };
    if ((await names(folder)) !== (await names(local))) return folder;
  } catch {
    return folder;
  }
  return local as unknown as MediaFolder;
}

/** This browser can open a folder (Chrome, Edge). */
export const canPickFolder = () =>
  typeof window !== 'undefined' && typeof (window as PickerWindow).showDirectoryPicker === 'function';

/** Asks which folder holds a scene's media, and remembers it for that scene. Null if the person cancels. */
export async function pickMediaFolder(scene = currentMediaScene()): Promise<MediaFolder | null> {
  if (!scene) throw new Error('Open a scene from your Google Sheet first — each scene has its own media folder.');
  const picker = (window as PickerWindow).showDirectoryPicker;
  if (!picker) throw new Error('This browser can’t open a folder — use Chrome or Edge.');
  try {
    const picked = await picker.call(window, { id: 'chatbot-designer-media', mode: 'read' });
    // Kept as its place on this computer when it can be, so it stays linked (restarts, export / import).
    const folder = await linkedLocally(picked);
    await run('media', 'readwrite', (s) => s.put(storable(folder), folderKey(scene)));
    return folder;
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') return null;
    throw err;
  }
}

/** A scene's folder, if one was chosen (its permission may need asking for again — see `allowed`). */
export async function savedMediaFolder(scene = currentMediaScene()): Promise<MediaFolder | null> {
  if (!scene) return null;
  try {
    return asFolder(await run<unknown>('media', 'readonly', (s) => s.get(folderKey(scene))));
  } catch {
    return null;
  }
}

/**
 * Links every scene of this team whose folder isn't linked by its place on this computer — none chosen (a
 * restore from the backup, an imported project), or the browser's own link — to the folder with its media
 * list's name, when there's exactly one (the team's own first). Returns how many it linked. Run when the
 * Media Library opens, so after a restart or an import the folders are just there.
 */
export async function linkFoldersLocally(): Promise<number> {
  const keys = await run<IDBValidKey[]>('media', 'readonly', (s) => s.getAllKeys()).catch(() => []);
  const team = teamLabel(currentTeam());
  let linked = 0;
  for (const key of keys) {
    if (typeof key !== 'string' || !key.startsWith('library:')) continue;
    const scene = key.slice('library:'.length);
    const stored = await run<unknown>('media', 'readonly', (s) => s.get(folderKey(scene))).catch(() => undefined);
    if (isLocalRecord(stored)) continue;
    // The browser's link names the folder best; else the name the media list was made with.
    const name = (stored as MediaFolder | undefined)?.name || (await loadLibrary(scene))?.folderName;
    if (!name) continue;
    const local = await findLocalFolder(name, team).catch(() => null);
    if (!local) continue;
    await run('media', 'readwrite', (s) => s.put(local.record(), folderKey(scene)));
    linked++;
  }
  if (linked) folderAllowed();
  return linked;
}

/** Whether the app may read the folder now — asking if `ask` (only from a click: the browser needs one). */
export async function allowed(folder: MediaFolder, ask: boolean): Promise<boolean> {
  if ((await folder.queryPermission({ mode: 'read' })) === 'granted') return true;
  const granted = ask && (await folder.requestPermission({ mode: 'read' })) === 'granted';
  if (granted) folderAllowed();
  return granted;
}

// Counts the times Chrome has just allowed a folder again (after a restart it asks on the first click), so what
// read the folder too early — the timeline's thumbnails — reads it again.
let allowedCount = 0;
const allowedListeners = new Set<() => void>();
function folderAllowed() {
  allowedCount++;
  allowedListeners.forEach((l) => l());
}
export const useFolderAllowed = () =>
  useSyncExternalStore(
    (l) => {
      allowedListeners.add(l);
      return () => allowedListeners.delete(l);
    },
    () => allowedCount,
    () => 0,
  );

/** Where a converted video's original is kept (see videoConvert.ts) — not part of the library. */
export const ORIGINALS_FOLDER = 'Originals before H.264';

/**
 * Folders of originals kept beside converted files — "Originals before H.264" (videos) and e.g. "Originals before
 * PNG" (pictures saved as .png that weren't, converted so TouchDesigner can read them) — not part of the library.
 */
const isOriginalsFolder = (name: string) => name === ORIGINALS_FOLDER || name.startsWith('Originals before ');

/** Every image, video and sound file in the folder and its subfolders (hidden files, and kept originals, skipped). */
export async function scanMediaFolder(folder: MediaFolder): Promise<FoundFile[]> {
  const found: FoundFile[] = [];
  const walk = async (dir: DirectoryHandle, prefix: string, depth: number) => {
    for await (const entry of dir.values()) {
      if (entry.name.startsWith('.')) continue;
      if (entry.kind === 'directory' && depth === 0 && isOriginalsFolder(entry.name)) continue;
      if (entry.kind === 'directory') {
        if (depth < 8) await walk(entry as DirectoryHandle, `${prefix}${entry.name}/`, depth + 1);
      } else {
        const kind = kindOf(entry.name);
        if (kind) found.push({ path: prefix + entry.name, name: entry.name, kind });
      }
    }
  };
  await walk(folder, '', 0);
  return found;
}

/** Opens one file from the folder, by its path inside it. */
export async function openMediaFile(folder: MediaFolder, path: string): Promise<File> {
  const parts = path.split('/');
  let dir: FileSystemDirectoryHandle = folder;
  for (const part of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(part);
  return (await dir.getFileHandle(parts.at(-1)!)).getFile();
}

/** The media list as last refreshed, kept in this browser (for when the sheet can't be reached). */
export type StoredLibrary = { folderName: string; assets: MediaAsset[]; refreshedAt: number };

/** A scene's media list. */
export async function loadLibrary(scene = currentMediaScene()): Promise<StoredLibrary | null> {
  if (!scene) return null;
  try {
    const library = (await run<StoredLibrary | undefined>('media', 'readonly', (s) => s.get(libraryKey(scene)))) ?? null;
    const fixed = library && fixDuplicateIds(library);
    if (fixed) await run('media', 'readwrite', (s) => s.put(fixed, libraryKey(scene)));
    return fixed ?? library;
  } catch {
    return null;
  }
}

/**
 * Two items sharing an ID (2026-12-02: Team ED's Scene 0 had an AI Character and cafeteria.wav both M-034,
 * after scenes were moved around) — React warns and the list can show or hide the wrong one. Every item after
 * the first with that ID gets the next free number; a made item (no file) gives way before a file, since a
 * file's ID is the one TouchDesigner and the sheet know. Null when nothing needed fixing.
 */
function fixDuplicateIds(library: StoredLibrary): StoredLibrary | null {
  const num = (id: string) => Number(/^M-(\d+)$/i.exec(id.trim())?.[1] ?? 0);
  const taken = new Set<string>();
  let next = Math.max(0, ...library.assets.map((a) => num(a.id))) + 1;
  const renamed = new Map<MediaAsset, string>();
  // Files first, so they keep their IDs.
  for (const a of [...library.assets.filter((x) => !isMade(x.kind)), ...library.assets.filter((x) => isMade(x.kind))]) {
    if (!taken.has(a.id)) {
      taken.add(a.id);
      continue;
    }
    const id = formatId(next++);
    taken.add(id);
    renamed.set(a, id);
    console.warn(`Media library: “${a.name}” shared ${a.id} with another item — it's now ${id}.`);
  }
  if (renamed.size === 0) return null;
  return { ...library, assets: library.assets.map((a) => (renamed.has(a) ? { ...a, id: renamed.get(a)! } : a)) };
}

const libraryListeners = new Set<(scene: string) => void>();
/**
 * Calls `listener` with the scene's key whenever a scene's library is saved — a folder chosen or refreshed,
 * an item made — so TouchDesigner hears the new folder's name and list without the scene being reopened.
 */
export function onLibrarySaved(listener: (scene: string) => void) {
  libraryListeners.add(listener);
}

export async function saveLibrary(library: StoredLibrary, scene = currentMediaScene()): Promise<void> {
  if (!scene) return;
  await run('media', 'readwrite', (s) => s.put(library, libraryKey(scene)));
  libraryListeners.forEach((l) => l(scene));
}

/**
 * The single library from before each scene had its own (kept, never changed): a scene choosing the
 * same folder starts from it, so the IDs — and the connections made with them — stay the same.
 */
export async function legacyLibrary(): Promise<StoredLibrary | null> {
  try {
    return (await run<StoredLibrary | undefined>('media', 'readonly', (s) => s.get('library'))) ?? null;
  } catch {
    return null;
  }
}

/** Forgets a scene's folder and library (the tour's demo scene, when it ends). */
export async function forgetSceneMedia(scene: string): Promise<void> {
  await run('media', 'readwrite', (s) => s.delete(folderKey(scene)));
  await run('media', 'readwrite', (s) => s.delete(libraryKey(scene)));
}

/** Puts a folder and library in place for a scene (the tour's demo scene). */
export async function setSceneMedia(scene: string, folder: MediaFolder, library: StoredLibrary): Promise<void> {
  await run('media', 'readwrite', (s) => s.put(storable(folder), folderKey(scene)));
  await saveLibrary(library, scene);
}

/** A scene whose list names a folder the browser can't read now: forgotten, or not allowed since Chrome restarted. */
export type LostFolder = { scene: string; folderName: string; forgotten: boolean };

/** Every scene of this team (this browser's database) with a media list but no folder it may read now. */
export async function lostFolders(): Promise<LostFolder[]> {
  // First, whatever can be linked by its place on this computer is (then it isn't lost).
  await linkFoldersLocally().catch(() => 0);
  const keys = await run<IDBValidKey[]>('media', 'readonly', (s) => s.getAllKeys()).catch(() => []);
  const lost: LostFolder[] = [];
  for (const key of keys) {
    if (typeof key !== 'string' || !key.startsWith('library:')) continue;
    const scene = key.slice('library:'.length);
    const library = await loadLibrary(scene);
    if (!library?.folderName) continue;
    const folder = await savedMediaFolder(scene);
    if (!folder) lost.push({ scene, folderName: library.folderName, forgotten: true });
    else if ((await folder.queryPermission({ mode: 'read' }).catch(() => 'prompt')) !== 'granted')
      lost.push({ scene, folderName: library.folderName, forgotten: false });
  }
  return lost;
}

/**
 * Connects every scene in `lostFolders` again from one folder the person picks — the team's folder (e.g.
 * "Team AE"), whose subfolders are the scenes' folders, or one scene's folder itself. Each scene gets the
 * folder with its list's name: the picked one, or one inside it (two levels down at most). One pick and one
 * Allow cover them all, since every folder is inside the one allowed. Returns what was connected and what wasn't.
 */
export async function reconnectFolders(): Promise<{ picked: string; connected: LostFolder[]; notFound: LostFolder[] } | null> {
  const picker = (window as PickerWindow).showDirectoryPicker;
  if (!picker) throw new Error('This browser can’t open a folder — use Chrome or Edge.');
  // Asked first: the picker has to open straight from the click (the browser allows it only then).
  let root: DirectoryHandle;
  try {
    root = await picker.call(window, { id: 'chatbot-designer-media', mode: 'read' });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') return null;
    throw err;
  }
  if (!(await allowed(root, true))) throw new Error(`The browser wasn’t allowed to read “${root.name}”.`);
  const lost = await lostFolders();
  // The folders by name: the picked one, its subfolders, theirs (the nearest wins on a clash).
  const byName = new Map<string, DirectoryHandle>([[root.name, root]]);
  let level: DirectoryHandle[] = [root];
  for (let depth = 0; depth < 2; depth++) {
    const next: DirectoryHandle[] = [];
    for (const dir of level)
      for await (const entry of dir.values())
        if (entry.kind === 'directory' && !entry.name.startsWith('.') && !isOriginalsFolder(entry.name)) {
          if (!byName.has(entry.name)) byName.set(entry.name, entry as DirectoryHandle);
          next.push(entry as DirectoryHandle);
        }
    level = next;
  }
  const connected: LostFolder[] = [];
  const notFound: LostFolder[] = [];
  for (const item of lost) {
    const folder = byName.get(item.folderName);
    if (!folder) {
      notFound.push(item);
      continue;
    }
    const kept = await linkedLocally(folder);
    await run('media', 'readwrite', (s) => s.put(storable(kept), folderKey(item.scene)));
    connected.push(item);
  }
  if (connected.length) folderAllowed();
  return { picked: root.name, connected, notFound };
}

/**
 * A media file connected to one of a scene's media actions (row 8 of the
 * sheet) — e.g. a photograph of Maya to "Show picture of Maya when the nurse
 * asks to see it". The action is kept by its words, so if they're changed in
 * the sheet the connection shows as no longer found there.
 */
export type MediaLink = {
  assetId: string;
  /** The scene: its sheet and number (as in the sheet), and its name to show. */
  sheetId: string;
  sceneNumber: string;
  sceneName: string;
  action: string;
  /** The student's own choices of when it fires and what the voice does (over what the words suggest). */
  timing?: Partial<Pick<ActionTiming, 'kind' | 'when' | 'voice' | 'delay'>>;
  /** A video loops for as long as it's on screen (the default), or plays once and holds its last frame (false). */
  loop?: boolean;
  /** A sound's own volume, from its bar's slider: 0 (silent) to 4 (four times the file's level, held below distortion by the limiter). Default 1. */
  volume?: number;
  /** A sound's place in the room (Spatialized Audio): x left -1 … right 1, y back -1 … front 1. Default the middle. */
  pan?: { x: number; y: number };
  /**
   * A recorded movement round the room (Spatialized Audio's Record Movement): where the sound is at each
   * moment, `t` in seconds into the file. While it has one, the sound follows it instead of `pan`.
   */
  panPath?: { t: number; x: number; y: number }[];
  /** The file's name and kind when it was connected (for its bar on the timeline). */
  assetName?: string;
  assetKind?: MediaKind;
  /**
   * Its bar on the scene's timeline: which track (a projection area, or the
   * sound track) and which stages it spans, by stage code. Placed when it first
   * appears there; the student drags it from then on.
   */
  bar?: TimelineBar;
  /**
   * When it plays (its kind) as its bars were last laid out for. When the kind
   * changes — the student's choice, or a new reading of the words — the bars
   * are laid out again for it (see MediaTimeline).
   */
  barsKind?: ActionKind;
  /**
   * More bars for the same connection (Option-drag a bar to duplicate it) —
   * e.g. the same picture on several screens. Each is placed like `bar`.
   */
  copies?: TimelineBar[];
};

/**
 * A bar on the timeline: its track — a projection area (1–11), one of an area's
 * extra tracks ('5-2' … '5-5': still area 5), or a sound track ('sound' is the
 * first, then 'sound-2'…) — and the stages it spans, by code.
 */
export type TimelineBar = {
  track: number | `${number}-${number}` | 'sound' | `sound-${number}` | 'voice';
  from: string;
  to: string;
  /**
   * Where the picture sits over the room drawing (see roomPlacement.ts): its area shows the part of it
   * inside the area's outline. None: it fills the area, as before.
   */
  place?: Placement;
  /**
   * Fades in (from black, or silence) as the bar starts: seconds, 0 to MAX_FADE_SECONDS. Unset or true:
   * FADE_SECONDS (on by default); false: no fade. Clicking the bar's left end on the timeline turns it off
   * (and on again); dragging the grip just inside that end sets how long. Read it with fadeInSeconds().
   */
  fadeIn?: boolean | number;
  /** Fades out (to black, or silence) as the bar ends — the same, for its right end. Read with fadeOutSeconds(). */
  fadeOut?: boolean | number;
  /**
   * How bright its picture or video shows on its area: 0 (black) to 100 (as it is). Unset: 100. Set with
   * the ☀ button on the bar. Read it with brightnessOf().
   */
  brightness?: number;
  /**
   * Its brightness on particular stages, by stage code (0 to 100), for a bar across several stages: set with
   * the ☀ slider while the marker is on that stage (2026-12-08). A stage not listed takes `brightness`.
   */
  brightnessAt?: Record<string, number>;
  /**
   * A spotlight bar only: how bright the spotlight's white centre is, 0 to 100. Unset: the style's own
   * (the circle 100, the ring 0). Set with the ◐ slider on the bar (Centre white); see spotlightCentre.ts.
   */
  centre?: number;
};

/** A bar's brightness, 0 (black) to 1 (as it is): on `stage` if it has its own there, else the bar's. */
export const brightnessOf = (bar: TimelineBar | undefined, stage?: string | null): number => {
  const v = (stage != null ? bar?.brightnessAt?.[stage] : undefined) ?? bar?.brightness;
  return v == null ? 1 : Math.max(0, Math.min(100, v)) / 100;
};

/** A bar's fade in or fade out, unless set otherwise. */
export const FADE_SECONDS = 1;
/** The longest a fade can be (each notch on the timeline is a second). */
export const MAX_FADE_SECONDS = 3;

const fadeLength = (f: boolean | number | undefined) =>
  f === false ? 0 : typeof f === 'number' ? Math.max(0, Math.min(MAX_FADE_SECONDS, Math.round(f))) : FADE_SECONDS;
/** How long a bar fades in / out, in seconds (0 = no fade; a connection with no bar yet fades the usual second). */
export const fadeInSeconds = (bar: TimelineBar | undefined) => fadeLength(bar?.fadeIn);
export const fadeOutSeconds = (bar: TimelineBar | undefined) => fadeLength(bar?.fadeOut);
/** Whether a bar fades in / out at all. */
export const fadesIn = (bar: TimelineBar | undefined) => fadeInSeconds(bar) > 0;
export const fadesOut = (bar: TimelineBar | undefined) => fadeOutSeconds(bar) > 0;
/** How a fade length is stored on a bar: the usual second as nothing, none as false, others as seconds. */
export const fadeValue = (seconds: number): boolean | number | undefined =>
  seconds <= 0 ? false : seconds === FADE_SECONDS ? undefined : Math.min(MAX_FADE_SECONDS, Math.round(seconds));

/** The bar of a connection on an area (a picture or video), or its first bar (a sound). */
export const barOn = (link: MediaLink, area?: number) =>
  barsOf(link).find((b) => area === undefined || areaOfTrack(b.track) === area);

/** A picture or video placed over the room drawing, in the drawing's units: its centre, size and turn. */
export type Placement = {
  cx: number;
  cy: number;
  w: number;
  h: number;
  rot: number;
  /**
   * Corner pin: where its four corners are in its own frame (0-1 across and down; top-left, top-right,
   * bottom-right, bottom-left) once moved on their own — the picture is drawn in perspective between them.
   * None: a plain rectangle.
   */
  pin?: [number, number][];
};

/** The projection area a track shows on (5 for 5 and '5-3'), or null for a sound track. */
export function areaOfTrack(track: TimelineBar['track']): number | null {
  if (typeof track === 'number') return track;
  const m = /^(\d+)-\d+$/.exec(track);
  return m ? Number(m[1]) : null;
}

/**
 * Whether a connection has an action. A file dragged straight onto the timeline has a bar but no action
 * (action ''): it never plays until one is picked with the ▼ on its bar.
 */
export const isConnected = (link: MediaLink) => link.action.trim() !== '';

/**
 * "Play on marker arrival": not one of the sheet's actions but a reserved one. The file plays (or
 * shows) whenever the timeline's marker — the playhead — is on a stage its bar covers: from stage 1
 * as the call starts, as the conversation moves on, or when the marker is stepped by hand. It comes
 * down (or stops) when the marker leaves. See markerPlay.ts.
 */
export const MARKER_ACTION = '@marker-arrival';

/**
 * The chatbot's voice on the timeline's Voice row: each voice bar is its own connection (`VOICE-1`,
 * `VOICE-2`…, no file) with its own place in the room (Spatialized Audio) and volume. While the marker is
 * on one of its stages the voice comes from there (chatbotVoice.ts) — whether or not a chatbot shows.
 */
export const VOICE_ACTION = '@voice';
export const VOICE_TRACK = 'voice' as const;
export const isVoice = (link: Pick<MediaLink, 'action'>) => link.action === VOICE_ACTION;
/** The next free voice bar ID in a scene's connections. */
export function nextVoiceId(links: MediaLink[]): string {
  const used = new Set(links.filter(isVoice).map((l) => l.assetId));
  let n = 1;
  while (used.has(`VOICE-${n}`)) n++;
  return `VOICE-${n}`;
}
export const MARKER_LABEL = 'On marker arrival';
export const isMarker = (link: MediaLink) => link.action === MARKER_ACTION;
/** An action as people read it (the reserved marker one by its label). */
export const actionText = (action: string) => (action === MARKER_ACTION ? MARKER_LABEL : action);

// The open scene's media actions (row 8 of the sheet), as the Media Library last read them — for the
// ▼ on a timeline bar, which picks one. Keyed by "sheetId:number".
let sceneActions: { key: string; list: string[] } | null = null;
const actionListeners = new Set<() => void>();
export function setSceneActions(key: string, list: string[]) {
  if (sceneActions?.key === key && sceneActions.list.join('\n') === list.join('\n')) return;
  sceneActions = { key, list };
  actionListeners.forEach((l) => l());
}
export const useSceneActions = () =>
  useSyncExternalStore(
    (l) => {
      actionListeners.add(l);
      return () => {
        actionListeners.delete(l);
      };
    },
    () => sceneActions,
    () => null,
  );

/**
 * Dragging a Media Library item onto the timeline. The kind is in the type itself (a drop target can
 * see the types while dragging over, but not the data until the drop), so sounds only land on sound
 * tracks and pictures, video, text and colour on the projection tracks.
 */
export const DRAG_SOUND = 'application/x-immersive-sound';
export const DRAG_VISUAL = 'application/x-immersive-visual';
export type DraggedAsset = { id: string; name: string; kind: MediaKind };

/** A connection's bars: the first, then any duplicates. */
export const barsOf = (link: MediaLink): TimelineBar[] => (link.bar ? [link.bar, ...(link.copies ?? [])] : []);

// The connections, shared by the Media Library and the timeline — both see every change at once.
const NO_LINKS: MediaLink[] = [];
let shared: MediaLink[] | null = null;
let loading = false;
const sharedListeners = new Set<() => void>();
const tellAll = () => sharedListeners.forEach((listener) => listener());

/** Hears every change to the connections (the timeline's bars included); returns how to stop. */
export function subscribeMediaLinks(listener: () => void) {
  sharedListeners.add(listener);
  if (!shared && !loading) {
    loading = true;
    void loadMediaLinks().then((links) => {
      shared ??= links;
      tellAll();
    });
  }
  return () => {
    sharedListeners.delete(listener);
  };
}

/** The connections (kept in this browser), kept up to date as they change. */
export const useMediaLinks = () =>
  useSyncExternalStore(
    subscribeMediaLinks,
    () => shared ?? NO_LINKS,
    () => NO_LINKS,
  );

/** Whether the connections have been read from this browser yet (until then there are none to show). */
export const mediaLinksLoaded = () => shared !== null;

/** The connections as they are now (none until they've been read). */
export const currentMediaLinks = () => shared ?? NO_LINKS;

/**
 * A scene's timeline: its connections, bars and all, in order. A scene not
 * from a sheet has none (media connects to a sheet scene's actions).
 */
export const timelineOf = (links: MediaLink[], scene: { sheetId: string; number: string } | null): MediaLink[] =>
  scene ? links.filter((l) => l.sheetId === scene.sheetId && l.sceneNumber === scene.number) : NO_LINKS;

/**
 * A scene's bars after its stages were replaced (Refresh this scene, Generate): a bar on a stage that's gone
 * moves to the new stage of the same name, or else to the one at the same place in the scene (2026-12-08:
 * left on codes the scene no longer had, bars were drawn and played from its first stage to its last, over
 * the others). `before` and `after` are in timeline order (sortStages). Returns null if nothing moved.
 */
export function followStages(
  links: MediaLink[],
  scene: { sheetId: string; number: string },
  before: { code: string; name?: string }[],
  after: { code: string; name?: string }[],
): MediaLink[] | null {
  if (after.length === 0 || before.length === 0) return null;
  const newCodes = after.map((s) => s.code);
  const gone = before.filter((s) => !newCodes.includes(s.code));
  if (gone.length === 0) return null;
  const nameOf = (n?: string) => (n ?? '').trim().toLowerCase();
  const moveTo = new Map<string, string>();
  for (const s of gone) {
    const i = before.findIndex((b) => b.code === s.code);
    const sameName = nameOf(s.name) && after.find((a) => nameOf(a.name) === nameOf(s.name) && !before.some((b) => b.code === a.code));
    const at = before.length > 1 ? Math.round((i / (before.length - 1)) * (after.length - 1)) : 0;
    moveTo.set(s.code, sameName ? sameName.code : after[Math.max(0, Math.min(after.length - 1, at))].code);
  }
  const here = (l: MediaLink) => l.sheetId === scene.sheetId && l.sceneNumber === scene.number;
  let changed = false;
  const follow = (b: TimelineBar): TimelineBar => {
    const from = moveTo.get(b.from) ?? b.from;
    let to = moveTo.get(b.to) ?? b.to;
    if (from === b.from && to === b.to) return b;
    // Still in order: never ending before it starts.
    const fi = newCodes.indexOf(from);
    const ti = newCodes.indexOf(to);
    if (fi >= 0 && ti >= 0 && ti < fi) to = from;
    changed = true;
    return { ...b, from, to };
  };
  const next = links.map((l) => {
    if (!here(l) || !l.bar) return l;
    return { ...l, bar: follow(l.bar), ...(l.copies && { copies: l.copies.map(follow) }) };
  });
  return changed ? next : null;
}

/** Puts a scene's timeline back as it was saved (leaving every other scene's alone). */
export function restoreTimeline(scene: { sheetId: string; number: string }, timeline: MediaLink[]) {
  if (!mediaLinksLoaded()) return;
  updateMediaLinks((links) =>
    JSON.stringify(timelineOf(links, scene)) === JSON.stringify(timeline)
      ? links
      : [...links.filter((l) => !(l.sheetId === scene.sheetId && l.sceneNumber === scene.number)), ...timeline],
  );
}

/**
 * Changes the connections — saved, and shown everywhere at once. With a
 * `label` it's something the student did ("Move bar"), and can be undone;
 * without one it's the app following along (placing a new bar, following a
 * reworded action), which is folded into whatever the student did last.
 */
export function updateMediaLinks(update: (links: MediaLink[]) => MediaLink[], label?: string) {
  const before = shared ?? [];
  const next = update(before);
  if (next === before) return;
  if (label) {
    undoSteps.push({ links: before, label });
    if (undoSteps.length > MAX_UNDO) undoSteps.shift();
    redoSteps.length = 0;
  }
  setLinks(next);
}

/**
 * Adds connections the app makes itself (Scene 0's spotlight circle, see sceneZero.ts) — once the saved
 * ones have been read, so they're added to them, never put in their place. Not an undo step.
 */
export async function addMediaLinks(more: MediaLink[]) {
  if (more.length === 0) return;
  const saved = await loadMediaLinks();
  shared ??= saved;
  setLinks([...shared, ...more]);
}

/**
 * Moves everything a scene keeps under its number to a new one: its media-store entries (folder, library,
 * button sounds — every "<kind>:<sheet>#<number>") and its connections. An entry the new number already has
 * is kept, and the old one left where it was. For the spotlight scene's move from 0 to 99 (sceneZero.ts).
 * Not an undo step.
 */
export async function renumberSceneMedia(sheetId: string, from: string, to: string): Promise<void> {
  const oldKey = mediaSceneKey({ sheetId, number: from });
  const newKey = mediaSceneKey({ sheetId, number: to });
  const keys = await run<IDBValidKey[]>('media', 'readonly', (s) => s.getAllKeys());
  const have = new Set(keys.filter((k): k is string => typeof k === 'string'));
  for (const k of have) {
    if (!k.endsWith(`:${oldKey}`)) continue;
    const target = `${k.slice(0, k.length - oldKey.length)}${newKey}`;
    if (have.has(target)) continue;
    const value = await run<unknown>('media', 'readonly', (s) => s.get(k));
    await run('media', 'readwrite', (s) => s.put(value, target));
    await run('media', 'readwrite', (s) => s.delete(k));
  }
  const saved = await loadMediaLinks();
  shared ??= saved;
  const before = shared;
  const moved = before.map((l) => (l.sheetId === sheetId && l.sceneNumber === from ? { ...l, sceneNumber: to } : l));
  if (moved.some((l, i) => l !== before[i])) setLinks(moved);
}

/**
 * A change the app makes to the saved connections by itself (a one-time repair, see staleBarRepair.ts):
 * once they've been read, saved and shown everywhere. Not an undo step.
 */
export async function repairMediaLinks(fix: (links: MediaLink[]) => MediaLink[]): Promise<void> {
  const saved = await loadMediaLinks();
  shared ??= saved;
  const next = fix(shared);
  if (next !== shared) setLinks(next);
}

function setLinks(next: MediaLink[]) {
  shared = next;
  void saveMediaLinks(next);
  tellAll();
}

// Undo and redo (⌘Z, ⌘⇧Z / ⌘X): each step keeps the connections as they were on its other side.
const MAX_UNDO = 100;
type Step = { links: MediaLink[]; label: string };
const undoSteps: Step[] = [];
const redoSteps: Step[] = [];
/** The last undo or redo, for a moment's notice of what it did. */
export type HistoryNote = { did: 'Undo' | 'Redo'; label: string; at: number };
let lastNote: HistoryNote | null = null;
const noteListeners = new Set<() => void>();

function travel(from: Step[], to: Step[], did: HistoryNote['did']): boolean {
  const step = from.pop();
  if (!step) return false;
  to.push({ links: shared ?? [], label: step.label });
  setLinks(step.links);
  lastNote = { did, label: step.label, at: Date.now() };
  noteListeners.forEach((listener) => listener());
  return true;
}

/** Undoes the last change to the media connections and bars; false if there's nothing to undo. */
/** Forgets every undo and redo step (the onboarding demo's, once it's over). */
export function forgetMediaHistory() {
  undoSteps.length = 0;
  redoSteps.length = 0;
}
export const undoMediaLinks = () => travel(undoSteps, redoSteps, 'Undo');
/** Redoes the last change undone; false if there's nothing to redo. */
export const redoMediaLinks = () => travel(redoSteps, undoSteps, 'Redo');

/** The last undo or redo (null until one happens), kept up to date. */
export const useHistoryNote = () =>
  useSyncExternalStore(
    (listener) => {
      noteListeners.add(listener);
      return () => {
        noteListeners.delete(listener);
      };
    },
    () => lastNote,
    () => null,
  );

/** A connection's timing: what its action's words suggest, with the student's own choices on top. */
export const timingOf = (link: MediaLink): ActionTiming => {
  const words = readActionTiming(link.action);
  const read = readingNow(link.action);
  const when = read?.when ?? words.when;
  return {
    ...words,
    ...(read && {
      kind: read.kind,
      when,
      voice: read.voice ?? (read.when ? (when === 'before-reply' ? 'wait' : 'over') : words.voice),
    }),
    ...link.timing,
  };
};

/**
 * Whether a connection's video or sound loops while it's on: the student's choice
 * ("Loop, when user instructs"); otherwise, for a "once" action, what its words
 * say (Claude's reading, then the words alone) — once unless they ask to loop;
 * every other kind loops while it's on.
 */
export function loopOf(link: MediaLink): boolean {
  if (link.loop !== undefined) return link.loop;
  // On marker arrival: video loops while its bar is under the marker; a sound plays once.
  if (isMarker(link)) return link.assetKind === 'video';
  if (timingOf(link).kind !== 'once') return true;
  return readingNow(link.action)?.loop ?? wordsSayLoop(link.action);
}

// Claude's readings of the actions (see /api/media/intent), by their exact
// words — kept in this browser, so each wording is only read once.
let readings: Record<string, ActionReading> | null = null;
let readingsLoading: Promise<void> | null = null;
const readingListeners = new Set<() => void>();
const NO_READINGS: Record<string, ActionReading> = {};
const tellReaders = () => readingListeners.forEach((listener) => listener());

function loadReadings(): Promise<void> {
  readingsLoading ??= run<Record<string, ActionReading> | undefined>('media', 'readonly', (s) => s.get('readings'))
    .then((kept) => {
      readings = { ...kept, ...readings };
      tellReaders();
    })
    .catch(() => {
      readings ??= {};
    });
  return readingsLoading;
}

/** An action's reading by Claude, if it has been read (and the readings are loaded). */
export const readingNow = (action: string): ActionReading | undefined => readings?.[action.trim()];

/** What an action does to media already on (see ActionControl): Claude's reading, else its words alone. */
export const controlsOf = (action: string): ActionControl[] => readingNow(action)?.controls ?? wordsControls(action);

/** An action's controls in a few words ("fades out other sounds"), or '' if it has none. */
export function controlsText(action: string): string {
  return controlsOf(action)
    .map((c) => {
      if (c.do === 'volume') return `turns other sounds to ${Math.round(c.level)}%`;
      const sounds = (c.seconds ?? CONTROL_FADE_SECONDS) > 0 ? 'fades out other sounds' : 'stops other sounds';
      return c.target === 'sounds' ? sounds : c.target === 'visuals' ? 'removes other pictures and video' : `${sounds}, removes other pictures and video`;
    })
    .join(' · ');
}

/** The readings, kept up to date (re-renders as actions are read). */
export const useActionReadings = () =>
  useSyncExternalStore(
    (listener) => {
      readingListeners.add(listener);
      void loadReadings();
      return () => {
        readingListeners.delete(listener);
      };
    },
    () => readings ?? NO_READINGS,
    () => NO_READINGS,
  );

/** Makes sure the readings are loaded (before playing anything that depends on them). */
export const readingsReady = () => loadReadings();

const beingRead = new Set<string>();

/**
 * Has Claude read any of these actions not read before (in any wording or
 * language). Without a key, or if it can't be reached, they stay unread and
 * the words alone are used (readActionTiming).
 */
export async function readActions(actions: string[], anthropicApiKey: string): Promise<void> {
  await loadReadings();
  // Read before actions could control other media (no `controls`): read again.
  const unread = [...new Set(actions.map((a) => a.trim()))].filter(
    (a) => a && (!readings?.[a] || readings[a].controls === undefined) && !beingRead.has(a),
  );
  if (unread.length === 0) return;
  unread.forEach((a) => beingRead.add(a));
  try {
    const res = await fetch('/api/media/intent', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ actions: unread, anthropicApiKey }),
    });
    const data = (await res.json()) as { readings?: Record<string, ActionReading> };
    if (!data.readings || Object.keys(data.readings).length === 0) return;
    readings = { ...readings, ...data.readings };
    tellReaders();
    await run('media', 'readwrite', (s) => s.put(readings, 'readings')).catch(() => {});
  } catch {
    // Not read: the words alone are used until next time.
  } finally {
    unread.forEach((a) => beingRead.delete(a));
  }
}

export async function loadMediaLinks(): Promise<MediaLink[]> {
  // Once read, the copy in memory is the latest (saving it to the database follows a moment later).
  if (shared) return shared;
  try {
    return (await run<MediaLink[] | undefined>('media', 'readonly', (s) => s.get('links'))) ?? [];
  } catch {
    return [];
  }
}

export async function saveMediaLinks(links: MediaLink[]): Promise<void> {
  await run('media', 'readwrite', (s) => s.put(links, 'links'));
}

const words = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);

/** How alike two wordings are, 0–1: one containing the other counts as the same action. */
function likeness(was: string, now: string): number {
  const a = words(was).join(' ');
  const b = words(now).join(' ');
  if (!a || !b) return 0;
  if (a === b || b.includes(a) || a.includes(b)) return 1;
  const setA = new Set(words(was));
  const setB = new Set(words(now));
  const shared = [...setA].filter((w) => setB.has(w)).length;
  return shared / Math.max(setA.size, setB.size);
}

/**
 * A scene's connections after its actions (row 8) have been read again: one
 * whose action is no longer there follows the line that's plainly the same
 * action reworded (containing the old words, or sharing most of them), so
 * editing the sheet doesn't break it. Each new line is taken by at most one
 * old wording. Its bars stay where they are; but the student's choice of
 * *when* it plays is dropped, so the new wording decides that again (a reworded
 * action usually means a changed intent — "every time" → "when the user asks").
 * Returns null if nothing changed.
 */
export function followRewording(
  links: MediaLink[],
  scene: { sheetId: string; number: string },
  actions: string[],
): MediaLink[] | null {
  const here = (l: MediaLink) => l.sheetId === scene.sheetId && l.sceneNumber === scene.number;
  // Voice bars have no sheet action: "@voice" must never follow a sheet line (one mentioning "voice"
  // used to take them over, turning them into ordinary bars with no place in the room, 2026-12-08).
  // Any taken over that way are put back.
  const taken = (l: MediaLink) =>
    here(l) &&
    !isVoice(l) &&
    /^VOICE-\d+$/.test(l.assetId) &&
    barsOf(l).length > 0 &&
    barsOf(l).every((b) => b.track === VOICE_TRACK);
  const healed = links.some(taken)
    ? links.map((l): MediaLink => {
        if (!taken(l)) return l;
        const { timing: _t, barsKind: _k, loop: _l, ...rest } = l;
        void _t;
        void _k;
        void _l;
        return { ...rest, action: VOICE_ACTION };
      })
    : null;
  if (healed) links = healed;
  const lost = [
    ...new Set(
      links
        .filter((l) => here(l) && isConnected(l) && !isMarker(l) && !isVoice(l) && !actions.includes(l.action))
        .map((l) => l.action),
    ),
  ];
  if (lost.length === 0) return healed;
  const free = actions.filter((a) => !links.some((l) => here(l) && l.action === a));
  const renamed = new Map<string, string>();
  for (const was of lost) {
    let best: { action: string; score: number } | null = null;
    for (const now of free) {
      if ([...renamed.values()].includes(now)) continue;
      const score = likeness(was, now);
      if (score >= 0.6 && (!best || score > best.score)) best = { action: now, score };
    }
    if (best) renamed.set(was, best.action);
  }
  if (renamed.size === 0) return healed;
  return links.map((l) => {
    if (!here(l) || !renamed.has(l.action)) return l;
    const { kind: _wasKind, ...keep } = l.timing ?? {};
    void _wasKind;
    // Whether it loops is part of when it plays: the new wording decides that too.
    return { ...l, action: renamed.get(l.action)!, timing: keep, loop: undefined };
  });
}

/**
 * Thumbnails made by ffmpeg (for video the browser can't show itself — see
 * /api/media/thumbnail), kept in this browser so each file is only sent once:
 * until it changes (size or date), or another file takes its ID.
 */
type StoredThumb = { size: number; modified: number; path: string; image: Blob };

export async function loadThumbnail(assetId: string, file: File, path: string): Promise<Blob | null> {
  try {
    const kept = await run<StoredThumb | undefined>('media', 'readonly', (s) => s.get(`thumb:${assetId}`));
    return kept && kept.size === file.size && kept.modified === file.lastModified && kept.path === path
      ? kept.image
      : null;
  } catch {
    return null;
  }
}

/** Has ffmpeg (on this computer) make a thumbnail from a video's first frame, and keeps it. */
export async function makeThumbnail(assetId: string, file: File, path: string): Promise<Blob> {
  const res = await fetch('/api/media/thumbnail', {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream', 'x-file-name': encodeURIComponent(file.name) },
    body: file,
  });
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(data.error ?? 'The thumbnail couldn’t be made.');
  }
  const image = await res.blob();
  try {
    const kept: StoredThumb = { size: file.size, modified: file.lastModified, path, image };
    await run('media', 'readwrite', (s) => s.put(kept, `thumb:${assetId}`));
  } catch {
    // Not kept: it's simply made again next time.
  }
  return image;
}
