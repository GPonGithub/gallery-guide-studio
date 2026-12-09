/**
 * The media library: every image, video and sound file in the media folder,
 * each with an ID that never changes (M-001, M-002…). The files stay in the
 * folder; the list lives in the Google Sheet's "Media" tab (and a copy in
 * this browser). TouchDesigner runs on the same computer and is told the
 * folder once, so a file is named by its path inside the folder
 * ("nurse/susie.jpg").
 */

/**
 * What a library item is: a file in the media folder (image, video, sound),
 * or a text, a colour or an AI character made in the app (no file — see isMade).
 * An AI character is the animated orb that moves with the chatbot's voice (AiCharacterOrb).
 */
export type MediaKind = 'image' | 'video' | 'sound' | 'text' | 'color' | 'character' | 'spotlight' | 'disco';
/**
 * Text, colour, AI character and spotlight items are made in the app: no file, never found or lost by a
 * folder refresh. The spotlight is Scene 0's soft white circle (spotlight.ts), there from the start.
 */
export const isMade = (kind: MediaKind) =>
  kind === 'text' || kind === 'color' || kind === 'character' || kind === 'spotlight' || kind === 'disco';
/** Shows and stays as it is (a picture, a text, a colour, an AI character) — no playing, so no looping. */
export const isStill = (kind: MediaKind | undefined) =>
  kind === 'image' || kind === 'text' || kind === 'color' || kind === 'character' || kind === 'spotlight' || kind === 'disco';
export type MediaStatus = 'present' | 'missing';

export type MediaAsset = {
  /** "M-001" — kept for as long as the file is in the folder, and never given to another file. */
  id: string;
  /** Its path inside the media folder, e.g. "nurse/susie.jpg" — what matches it on each refresh. */
  path: string;
  /** The file name alone, e.g. "susie.jpg". */
  name: string;
  kind: MediaKind;
  /** 'missing' = it was in the folder before but isn't now (kept, so its ID isn't reused). */
  status: MediaStatus;
  /** When it first appeared (YYYY-MM-DD). */
  added: string;
  /** A text item's words, a colour item's hex colour (e.g. "#0b1d36"), or an AI character's colour (empty = spectrum). */
  value?: string;
};

/** A media file found in the folder. */
export type FoundFile = { path: string; name: string; kind: MediaKind };

const EXTENSIONS: Record<MediaKind, string[]> = {
  image: ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'tif', 'tiff', 'exr', 'heic'],
  video: ['mp4', 'mov', 'm4v', 'webm', 'avi', 'mkv', 'mpg', 'mpeg', 'mxf'],
  sound: ['mp3', 'wav', 'aif', 'aiff', 'm4a', 'aac', 'ogg', 'flac'],
  text: [],
  color: [],
  character: [],
  spotlight: [],
  disco: [],
};

/** What kind of media a file is, from its extension — null for anything else (documents, project files…). */
export function kindOf(fileName: string): MediaKind | null {
  const ext = /\.([a-z0-9]+)$/i.exec(fileName)?.[1]?.toLowerCase();
  if (!ext) return null;
  for (const kind of Object.keys(EXTENSIONS) as MediaKind[]) if (EXTENSIONS[kind].includes(ext)) return kind;
  return null;
}

/** How the sheet shows each kind. */
export const KIND_LABEL: Record<MediaKind, string> = { image: 'Image', video: 'Video', sound: 'Sound', text: 'Text', color: 'Colour', character: 'AI Character', spotlight: 'Spotlight', disco: 'Disco' };
export const KIND_TAG: Record<MediaKind, string> = { image: 'IMG', video: 'VID', sound: 'SND', text: 'TXT', color: 'CLR', character: 'AIC', spotlight: 'SPT', disco: 'DSC' };

const idNumber = (id: string) => Number(/^M-(\d+)$/i.exec(id.trim())?.[1] ?? NaN);
export const formatId = (n: number) => `M-${String(n).padStart(3, '0')}`;
const key = (path: string) => path.trim().toLowerCase();

/**
 * The library after a refresh. A file already listed keeps its ID; a new one
 * gets the next number (above every number listed before). A listed file no
 * longer in the folder is dropped (2026-11-16: the library shows only what's in
 * the folder attached now — before, old folders' files lingered as "missing").
 * A renamed or moved file counts as a new one. `missing`: how many were dropped.
 */
export function mergeMedia(
  existing: MediaAsset[],
  found: FoundFile[],
  today: string,
): { assets: MediaAsset[]; added: number; missing: number; returned: number } {
  // Text and colour items aren't files: they pass through untouched (and keep their IDs out of reuse).
  const made = existing.filter((a) => isMade(a.kind));
  existing = existing.filter((a) => !isMade(a.kind));
  const byPath = new Map(existing.map((a) => [key(a.path), a]));
  const seen = new Set<string>();
  let next = Math.max(0, ...[...existing, ...made].map((a) => idNumber(a.id)).filter(Number.isFinite)) + 1;
  let added = 0;
  let returned = 0;
  const assets: MediaAsset[] = [];
  for (const file of [...found].sort((a, b) => a.path.localeCompare(b.path))) {
    const k = key(file.path);
    if (seen.has(k)) continue;
    seen.add(k);
    const known = byPath.get(k);
    if (known) {
      if (known.status === 'missing') returned++;
      assets.push({ ...known, path: file.path, name: file.name, kind: file.kind, status: 'present' });
    } else {
      added++;
      assets.push({ id: formatId(next++), path: file.path, name: file.name, kind: file.kind, status: 'present', added: today });
    }
  }
  let missing = 0;
  for (const a of existing) {
    if (seen.has(key(a.path))) continue;
    seen.add(key(a.path));
    missing++;
  }
  assets.push(...made);
  assets.sort((a, b) => idNumber(a.id) - idNumber(b.id) || a.path.localeCompare(b.path));
  return { assets, added, missing, returned };
}

/** A row of the sheet's Media tab, as the Apps Script reads and writes it — `scene`: the scene number it belongs to. */
export type MediaRow = { id: string; name: string; kind: string; path: string; status: string; added: string; scene?: string };

export const toRow = (a: MediaAsset): MediaRow => ({
  id: a.id,
  name: a.name,
  kind: KIND_LABEL[a.kind],
  path: a.path,
  status: a.status,
  added: a.added,
});

/** Rows read back from the sheet (skipping any that aren't a media ID and a path). */
export function fromRows(rows: MediaRow[]): MediaAsset[] {
  return rows.flatMap((r) => {
    const id = String(r.id ?? '').trim();
    const path = String(r.path ?? '').trim();
    if (!Number.isFinite(idNumber(id)) || !path) return [];
    const kind = (Object.keys(KIND_LABEL) as MediaKind[]).find((k) => KIND_LABEL[k].toLowerCase() === String(r.kind).trim().toLowerCase()) ?? kindOf(path);
    if (!kind) return [];
    return [{
      id: formatId(idNumber(id)),
      path,
      name: String(r.name ?? '').trim() || path.split('/').pop() || path,
      kind,
      status: /missing/i.test(String(r.status)) ? 'missing' : 'present',
      added: String(r.added ?? '').trim(),
    }];
  });
}

/** The 11 projection areas. */
export const PROJECTION_AREAS = Array.from({ length: 17 }, (_, i) => i + 1);

/** What TouchDesigner is sent to show, play or stop media. */
export type MediaMessage =
  | { media: 'show'; area: number; id: string; file: string; kind: 'image' }
  | { media: 'play'; area: number; id: string; file: string; kind: 'video' }
  | { media: 'play'; channel: 'sound'; id: string; file: string; kind: 'sound' }
  | { media: 'stop'; area: number }
  | { media: 'stop'; channel: 'sound' };

/**
 * When a media action (row 8 of the sheet) fires. "Once, when…" actions fire
 * at a moment in the conversation ("Show picture of Maya when the nurse asks
 * to see it"); "every time" actions on a repeating event ("Play the ding every
 * time before you speak"); "throughout" ones for the whole scene.
 */
export type ActionKind = 'once' | 'every' | 'throughout' | 'start' | 'end';
/** The repeating events an "every time" action can follow. */
export type EveryWhen = 'before-reply' | 'reply-start' | 'after-reply' | 'caller-speaks';
/** What the chatbot's voice does about the sound: wait for it to finish, play over it, or wait a set time. */
export type VoiceWait = 'wait' | 'over' | 'delay';
export type ActionTiming = { kind: ActionKind; when: EveryWhen; voice: VoiceWait; /** Seconds, for 'delay'. */ delay: number };

export const KIND_BADGE: Record<ActionKind, string> = {
  once: 'Once, when user instructs',
  every: '↻ Every time',
  throughout: 'Throughout the scene',
  start: 'At the start',
  end: 'At the end',
};
/** Each kind, in a few words — for picking one when an action isn't clear. */
export const KIND_HELP: Record<ActionKind, string> = {
  once: 'once, when the user asks for it (or its moment comes) — a video then holds its last frame',
  every: 'each time something happens (e.g. before every reply)',
  throughout: 'for the whole scene, from the start of the call to the end',
  start: 'once, when the call begins',
  end: 'once, when the call ends',
};
export const ACTION_KINDS: ActionKind[] = ['once', 'every', 'throughout', 'start', 'end'];
/** A "once, when…" action that loops (video, sound) until it's removed. */
export const LOOP_WHEN_BADGE = 'Loop, when user instructs';
export const LOOP_WHEN_HELP = 'when the user asks for it (or its moment comes), looping until it is removed';

/** The words ask for it to loop ("loop", "on repeat", "keep playing"…) — the starting point, before Claude's reading. */
export const wordsSayLoop = (text: string) =>
  /\b(?:loop(?:s|ing|ed)?|repeat(?:s|ing|edly)?|over\s+and\s+over|continuous(?:ly)?|keep\s+(?:playing|looping|going))\b/i.test(text);

/**
 * What an action does to media that is already on when it happens, before its own media starts — e.g.
 * "play dance music, but after fading out all soundtracks". The chatbot's voice is never touched.
 *  - stop:   the other sounds fade out and stop (`sounds`), the other pictures and video come down
 *            (`visuals`), or both (`all`). `seconds`: how long the sounds take to fade (0 = at once).
 *  - volume: the other sounds are turned to `level` percent of their own volume (100 = back to normal).
 */
export type ActionControl =
  | { do: 'stop'; target: 'sounds' | 'visuals' | 'all'; seconds?: number }
  | { do: 'volume'; level: number };
/** How long "fade out" takes when the action doesn't say. */
export const CONTROL_FADE_SECONDS = 2;
/** The longest fade an action can ask for. */
export const MAX_CONTROL_FADE_SECONDS = 30;

const OTHER_SOUNDS =
  '(?:all|any|every|other|existing|current|the)\\s+(?:the\\s+)?(?:other\\s+|existing\\s+|current\\s+)?(?:sound\\s*tracks?|sounds?|music|tracks?|audio|songs?)';
const FADES = new RegExp(`\\bfad(?:e|es|ing)\\s+(?:out\\s+)?${OTHER_SOUNDS}|\\bfad(?:e|es|ing)\\s+${OTHER_SOUNDS}\\s+out`, 'i');
const STOPS = new RegExp(`\\b(?:stop(?:s|ping)?|cut(?:s|ting)?|silenc(?:e|es|ing))\\s+${OTHER_SOUNDS}`, 'i');
const OVER_SECONDS = /\b(?:over|for|in|of)\s+(\d+(?:\.\d+)?)\s*(?:s|sec|secs|seconds?)\b/i;

/** An action's controls, read from its words — the fallback until Claude has read it (English phrases only). */
export function wordsControls(text: string): ActionControl[] {
  if (FADES.test(text)) {
    const said = Number(OVER_SECONDS.exec(text)?.[1]);
    return [{ do: 'stop', target: 'sounds', seconds: Number.isFinite(said) ? Math.min(MAX_CONTROL_FADE_SECONDS, said) : CONTROL_FADE_SECONDS }];
  }
  if (STOPS.test(text)) return [{ do: 'stop', target: 'sounds', seconds: 0 }];
  return [];
}

/**
 * What an action (a row 8 line) means, as Claude read it — in any wording or
 * language. `clear` is false when it could mean more than one thing; then
 * `options` are the likely kinds for the student to pick from.
 */
export type ActionReading = Partial<Pick<ActionTiming, 'when' | 'voice'>> & {
  kind: ActionKind;
  /** For "once": it should loop until removed. */
  loop?: boolean;
  /** What it does to media already on, before its own starts (none: []). Missing on readings made before controls existed. */
  controls?: ActionControl[];
  clear: boolean;
  options?: ActionKind[];
};
export const WHEN_LABEL: Record<EveryWhen, string> = {
  'before-reply': 'Before each reply',
  'reply-start': 'As each reply starts',
  'after-reply': 'After each reply',
  'caller-speaks': 'When the caller speaks',
};
export const VOICE_LABEL: Record<VoiceWait, string> = {
  wait: 'Voice waits for the sound',
  over: 'Voice plays over it',
  delay: 'Voice waits…',
};

const CALLER_SPEAKS = /\b(caller|patient|nurse|user|person|visitor|they)\s+(?:speaks?|talks?|says?|answers?|replies|responds?|finish(?:es)?)\b/;

/** An action's timing, read from its words — the starting point, which the student can change. */
export function readActionTiming(text: string): ActionTiming {
  const t = text.toLowerCase();
  const every = /\b(?:every\s*time|each\s+time|whenever|always|every\s+(?:reply|response|line|answer|turn)|each\s+(?:reply|response|line|answer|turn))\b/.test(t);
  // The fallback when Claude can't read it (no key, no connection) — English phrases only.
  const throughout =
    /\b(?:throughout|during\s+the\s+(?:whole\s+|entire\s+)?(?:scene|call|conversation)|(?:the\s+)?(?:whole|entire)\s+(?:scene|call|conversation|time)|all\s+through|in\s+the\s+background|background\s+(?:music|sound|soundscape|ambience|ambiance|noise)|loop(?:s|ing|ed)?\b|continuous(?:ly)?)\b/.test(t);
  const start = /\b(?:at\s+the\s+(?:start|beginning)|when\s+the\s+(?:call|scene|conversation)\s+(?:starts|begins|opens)|to\s+(?:start|begin|open)\s+the\s+(?:call|scene))\b/.test(t);
  const end = /\b(?:at\s+the\s+end|when\s+the\s+(?:call|scene|conversation)\s+(?:ends|finishes|is\s+over)|to\s+(?:end|close|finish)\s+the\s+(?:call|scene))\b/.test(t);
  let when: EveryWhen = 'before-reply';
  if (CALLER_SPEAKS.test(t)) when = 'caller-speaks';
  else if (/\bafter\b/.test(t)) when = 'after-reply';
  else if (/\b(?:while|as)\s+(?:you|it|the\s+\w+)\s+(?:speaks?|talks?|says?|replies|responds?)/.test(t)) when = 'reply-start';
  return {
    kind: every ? 'every' : throughout ? 'throughout' : start ? 'start' : end ? 'end' : 'once',
    when,
    voice: when === 'before-reply' ? 'wait' : 'over',
    delay: 1,
  };
}
