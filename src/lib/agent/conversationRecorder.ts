'use client';

import { useSyncExternalStore } from 'react';
import { run } from '@/lib/browserDb';
import { onRecordTap, recordTapStreams } from './recordTap';

/**
 * Record conversation: two sound files, the left side and the right side (Separate left and right is
 * always on) — the chatbot's voice, every sound the studio
 * plays (the timeline's sounds, video sound, the Music panel's music: see recordTap.ts) and a
 * microphone, mixed together. It starts when Turn recording on is clicked (in the Record conversation
 * dialog) and stops, and is saved, when Turn recording off is clicked or the page is left.
 * The file is an MP3 (made by ffmpeg on this computer — /api/recording), saved in a folder on this
 * computer: one whose path was pasted in (the app's own server writes there), or one chosen with the
 * browser's folder picker (the browser writes there).
 *
 * Sounds that TouchDesigner plays itself (Sounds: TouchDesigner) aren't in it: the browser is silent then.
 */

// --- settings (this browser) --------------------------------------------------------------------------

export type RecordSettings = {
  /** Recording now (from Turn recording on to Turn recording off; never kept over a reload). */
  on: boolean;
  /** A folder on this computer, as a path (pasted in). Wins over a picked folder. */
  folder: string;
  /** The name of a folder chosen with the folder picker (its handle is kept in the browser's database). */
  pickedName: string;
  /** The microphone ('' = this computer's default input; 'none' = no microphone). */
  micId: string;
  /** The microphone's gain, in dB (0 = as it comes in). Changes a running recording at once. */
  micGainDb: number;
};

/** The microphone gain slider's range, in dB. */
export const MIC_GAIN_MIN_DB = -12;
export const MIC_GAIN_MAX_DB = 30;
const dbToGain = (db: number) => 10 ** (db / 20);
const KEY = 'record-conversation';
const DEFAULTS: RecordSettings = { on: false, folder: '', pickedName: '', micId: '', micGainDb: 0 };
let settings: RecordSettings | null = null;
const settingListeners = new Set<() => void>();

function readSettings(): RecordSettings {
  if (settings) return settings;
  try {
    // Never on after a reload: a recording only starts from a click.
    settings = { ...DEFAULTS, ...(JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<RecordSettings>), on: false };
  } catch {
    settings = DEFAULTS;
  }
  return settings;
}
export function setRecordSettings(change: Partial<RecordSettings>) {
  settings = { ...readSettings(), ...change };
  try {
    localStorage.setItem(KEY, JSON.stringify(settings));
  } catch {
    // Storage blocked: the settings last until the page closes.
  }
  // The running recording's microphone follows the gain slider, live.
  if (take?.micGain) take.micGain.gain.setTargetAtTime(dbToGain(settings.micGainDb), take.ctx.currentTime, 0.02);
  settingListeners.forEach((l) => l());
}
const subscribeSettings = (l: () => void) => {
  settingListeners.add(l);
  return () => {
    settingListeners.delete(l);
  };
};
export const useRecordSettings = () => useSyncExternalStore(subscribeSettings, readSettings, () => DEFAULTS);
/** Whether there's somewhere to save to. */
export const hasRecordFolder = (s: RecordSettings) => Boolean(s.folder.trim() || s.pickedName);

// --- a folder chosen with the browser's folder picker ------------------------------------------------

type Permission = 'granted' | 'denied' | 'prompt';
type WritableFolder = FileSystemDirectoryHandle & {
  queryPermission(options: { mode: 'readwrite' }): Promise<Permission>;
  requestPermission(options: { mode: 'readwrite' }): Promise<Permission>;
};
type PickerWindow = Window & {
  showDirectoryPicker?: (options?: { id?: string; mode?: 'readwrite' }) => Promise<WritableFolder>;
};
const FOLDER_KEY = 'recording-folder';

export const canPickRecordFolder = () =>
  typeof window !== 'undefined' && typeof (window as PickerWindow).showDirectoryPicker === 'function';

/** Asks for a folder to save recordings in (from a click). Its name, or null if the person cancels. */
export async function pickRecordFolder(): Promise<string | null> {
  const picker = (window as PickerWindow).showDirectoryPicker;
  if (!picker) throw new Error('This browser can’t open a folder — use Chrome or Edge, or paste the folder’s path.');
  try {
    const folder = await picker.call(window, { id: 'chatbot-designer-recordings', mode: 'readwrite' });
    await run('media', 'readwrite', (s) => s.put(folder, FOLDER_KEY));
    setRecordSettings({ pickedName: folder.name, folder: '' });
    return folder.name;
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') return null;
    throw err;
  }
}
async function pickedFolder(): Promise<WritableFolder | null> {
  try {
    return (await run<WritableFolder | undefined>('media', 'readonly', (s) => s.get(FOLDER_KEY))) ?? null;
  } catch {
    return null;
  }
}

// --- a folder given as a path: the app's own server checks it, and writes there ------------------------

export type FolderCheck = { ok: boolean; folder?: string; error?: string };
export async function checkRecordFolder(folder: string): Promise<FolderCheck> {
  try {
    const res = await fetch('/api/recording', {
      method: 'POST',
      headers: { 'x-action': 'check', 'x-folder': encodeURIComponent(folder) },
    });
    return (await res.json()) as FolderCheck;
  } catch {
    return { ok: false, error: 'Couldn’t reach the app on this computer.' };
  }
}

// --- microphones --------------------------------------------------------------------------------------

export type Microphone = { id: string; label: string };
/** This computer's inputs, by name (asks for the microphone first: without that the browser hides the names). */
export async function listMicrophones(): Promise<Microphone[]> {
  try {
    const once = await navigator.mediaDevices.getUserMedia({ audio: true });
    once.getTracks().forEach((t) => t.stop());
  } catch {
    // Refused: the list comes back unnamed, or empty.
  }
  const devices = await navigator.mediaDevices.enumerateDevices();
  return devices
    .filter((d) => d.kind === 'audioinput' && d.deviceId && d.deviceId !== 'default' && d.deviceId !== 'communications')
    .map((d, i) => ({ id: d.deviceId, label: d.label || `Microphone ${i + 1}` }));
}
/**
 * A microphone as it is: no echo cancelling, noise removal or automatic level (they'd thin out the room).
 * `bothSides`: both its channels, kept apart (otherwise the browser may fold them into one).
 */
export const microphoneStream = (micId: string, bothSides = false) =>
  navigator.mediaDevices.getUserMedia({
    audio: {
      ...(micId ? { deviceId: { exact: micId } } : {}),
      ...(bothSides ? { channelCount: { ideal: 2 } } : {}),
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
    },
  });

/**
 * The microphone with its gain, then a limiter, so a raised gain gets louder without clipping. Both
 * sides stay apart (the limiter reacts to them together, so the balance between them holds).
 */
export function boostedMicrophone(ctx: AudioContext, mic: MediaStream, gainDb: number): { out: AudioNode; gain: GainNode } {
  const gain = ctx.createGain();
  gain.gain.value = dbToGain(gainDb);
  const limiter = ctx.createDynamicsCompressor();
  limiter.threshold.value = -2;
  limiter.knee.value = 0;
  limiter.ratio.value = 20;
  limiter.attack.value = 0.002;
  limiter.release.value = 0.1;
  ctx.createMediaStreamSource(mic).connect(gain);
  gain.connect(limiter);
  return { out: limiter, gain };
}

// --- what the recorder is doing -----------------------------------------------------------------------

export type RecordStatus =
  | { state: 'idle' }
  | { state: 'recording'; since: number; mic: 'on' | 'off' | 'missing' }
  | { state: 'saving' }
  | { state: 'saved'; where: string; note?: string }
  | { state: 'error'; message: string };
let status: RecordStatus = { state: 'idle' };
const IDLE: RecordStatus = { state: 'idle' };
const statusListeners = new Set<() => void>();
function setStatus(next: RecordStatus) {
  status = next;
  statusListeners.forEach((l) => l());
}
export const useRecordStatus = () =>
  useSyncExternalStore(
    (l) => {
      statusListeners.add(l);
      return () => {
        statusListeners.delete(l);
      };
    },
    () => status,
    () => IDLE,
  );

// --- recording ----------------------------------------------------------------------------------------

/** How long the recording runs on after the conversation ends. */
export const RECORD_TAIL_MS = 5000;

type Take = {
  ctx: AudioContext;
  recorder: MediaRecorder;
  chunks: Blob[];
  mic: MediaStream | null;
  stopHearing: () => void;
  name: string;
  /** The microphone's gain (once it has joined). */
  micGain: GainNode | null;
  /** Set once the conversation has ended: the recording stops when it runs out. */
  tail: ReturnType<typeof setTimeout> | null;
  ending: boolean;
  done: boolean;
};
let take: Take | null = null;

const two = (n: number) => String(n).padStart(2, '0');
function fileName(label: string) {
  const d = new Date();
  const stamp = `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}-${two(d.getMinutes())}-${two(d.getSeconds())}`;
  const clean = label.replace(/[^\w .()-]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
  return `Conversation ${stamp}${clean ? ` - ${clean}` : ''}`;
}

/** The open scene, for the next recording's file name (the page keeps it up to date). */
let recordingLabel = '';
export function setRecordingLabel(label: string) {
  recordingLabel = label;
}

/** Turn recording on (from the click): it starts now, and runs until it's turned off. */
export function startRecordingNow() {
  setRecordSettings({ on: true });
  beginRecording(recordingLabel);
  if (!take) setRecordSettings({ on: false }); // it couldn't start: the status says why
}

/** Turn recording off: it stops now and is saved. */
export function stopRecordingNow() {
  setRecordSettings({ on: false });
  endRecording(0);
}

/**
 * The recording starts, unless it's already running.
 * `label` goes in the file's name (the scene). One that is running out its last seconds — the
 * conversation before — is finished at once, and a new one starts.
 */
export function beginRecording(label: string) {
  const s = readSettings();
  if (!s.on) return;
  if (take && !take.ending) return;
  if (take) finish(take);
  if (!hasRecordFolder(s)) {
    setStatus({ state: 'error', message: 'Not recorded: choose a folder first (Record conversation).' });
    return;
  }
  try {
    const ctx = new AudioContext();
    const mix = ctx.createGain();
    const out = ctx.createMediaStreamDestination();
    mix.connect(out);
    const hear = (stream: MediaStream) => {
      try {
        ctx.createMediaStreamSource(stream).connect(mix);
      } catch {
        // A stream with no sound in it yet: nothing to hear.
      }
    };
    recordTapStreams().forEach(hear);
    const stopHearing = onRecordTap(hear);
    const type = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'].find((t) => MediaRecorder.isTypeSupported(t));
    const recorder = new MediaRecorder(out.stream, { ...(type ? { mimeType: type } : {}), audioBitsPerSecond: 192_000 });
    const mine: Take = { ctx, recorder, chunks: [], mic: null, stopHearing, name: fileName(label), micGain: null, tail: null, ending: false, done: false };
    recorder.ondataavailable = (e) => {
      if (e.data.size > 0) mine.chunks.push(e.data);
    };
    recorder.onstop = () => void save(mine);
    recorder.start(1000);
    if (ctx.state === 'suspended') void ctx.resume();
    take = mine;
    const since = Date.now();
    setStatus({ state: 'recording', since, mic: s.micId === 'none' ? 'off' : 'missing' });
    // The microphone joins as soon as it answers (it mustn't hold up the start).
    if (s.micId !== 'none') {
      microphoneStream(s.micId, true)
        .then((mic) => {
          if (mine.done || mine.recorder.state === 'inactive') {
            mic.getTracks().forEach((t) => t.stop());
            return;
          }
          mine.mic = mic;
          try {
            const { out, gain } = boostedMicrophone(ctx, mic, readSettings().micGainDb);
            out.connect(mix);
            mine.micGain = gain;
          } catch {
            hear(mic); // as it comes in
          }
          if (take === mine) setStatus({ state: 'recording', since, mic: 'on' });
        })
        .catch(() => {
          // No microphone (unplugged, or not allowed): the recording goes on without it.
        });
    }
  } catch (err) {
    take = null;
    setStatus({ state: 'error', message: `Couldn’t start recording: ${err instanceof Error ? err.message : 'no audio'}` });
  }
}

/** The conversation has ended: the recording runs on for `tailMs`, then stops and is saved. */
export function endRecording(tailMs = RECORD_TAIL_MS) {
  const mine = take;
  if (!mine || mine.ending) return;
  mine.ending = true;
  if (tailMs <= 0) finish(mine);
  else mine.tail = setTimeout(() => finish(mine), tailMs);
}

function finish(mine: Take) {
  if (mine.done) return;
  mine.done = true;
  if (mine.tail) clearTimeout(mine.tail);
  if (take === mine) take = null;
  mine.stopHearing();
  try {
    mine.recorder.stop(); // → onstop → save
  } catch {
    void save(mine);
  }
}

function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

async function save(mine: Take) {
  mine.mic?.getTracks().forEach((t) => t.stop());
  void mine.ctx.close().catch(() => undefined);
  const raw = new Blob(mine.chunks, { type: mine.recorder.mimeType || 'audio/webm' });
  const rawName = `${mine.name}.${raw.type.includes('mp4') ? 'm4a' : 'webm'}`;
  if (raw.size === 0) {
    if (!take) setStatus({ state: 'error', message: 'Nothing was recorded.' });
    return;
  }
  // A new recording may have started meanwhile: its own status stays up.
  const say = (next: RecordStatus) => {
    if (!take) setStatus(next);
  };
  say({ state: 'saving' });
  const s = readSettings();
  const folder = s.folder.trim();
  const sides: (Side | null)[] = ['left', 'right'];
  const saved: string[] = [];
  let note: string | undefined;
  try {
    for (const side of sides) {
      const name = side ? `${mine.name} - ${side === 'left' ? 'Left' : 'Right'}` : mine.name;
      const res = await fetch('/api/recording', {
        method: 'POST',
        headers: {
          'Content-Type': raw.type || 'audio/webm',
          'x-file-name': encodeURIComponent(name),
          'x-folder': encodeURIComponent(folder),
          ...(side ? { 'x-channel': side } : {}),
        },
        body: raw,
      });
      let unconverted: boolean;
      if (folder) {
        // The app's server wrote it into the folder.
        const data = (await res.json()) as { ok: boolean; path?: string; converted?: boolean; error?: string };
        if (!data.ok || !data.path) throw new Error(data.error ?? 'It wasn’t saved.');
        saved.push(data.path);
        unconverted = data.converted === false;
      } else {
        // The MP3 comes back, and the browser writes it into the folder that was picked.
        if (!res.ok) throw new Error(((await res.json().catch(() => null)) as { error?: string } | null)?.error ?? 'It couldn’t be made into an MP3.');
        const made = await res.blob();
        unconverted = res.headers.get('x-converted') === '0';
        const put = await writeToPicked(made, unconverted ? rawName : `${name}.mp3`);
        saved.push(put.where);
        note ??= put.note;
      }
      if (unconverted) {
        // No ffmpeg: saved once, whole, as it was recorded — it can't be split either.
        note = `Saved as it was recorded (not MP3${side ? ', and not split into left and right' : ''}): ffmpeg isn’t installed — Media Library, Run npm install.`;
        break;
      }
    }
    say({ state: 'saved', where: saved.join('  and  '), note });
  } catch (err) {
    // Not lost: it comes down as a download, as it was recorded.
    download(raw, rawName);
    say({
      state: 'error',
      message: `${err instanceof Error ? err.message : 'It wasn’t saved in the folder.'}${saved.length ? ` (${saved.join(' and ')} was saved.)` : ''} The recording was downloaded instead (${rawName}).`,
    });
  }
}

type Side = 'left' | 'right';

/** Writes into the folder that was picked — or, without its permission, to Downloads. Where it went. */
async function writeToPicked(blob: Blob, name: string): Promise<{ where: string; note?: string }> {
  const folder = await pickedFolder();
  // Writing needs the folder's permission, which the browser only renews from a click (in the dialog).
  if (!folder || (await folder.queryPermission({ mode: 'readwrite' })) !== 'granted') {
    download(blob, name);
    return {
      where: `Downloads/${name}`,
      note: 'The browser needs the folder chosen again (Record conversation, Choose folder) before it can save there — this one went to Downloads.',
    };
  }
  const file = await folder.getFileHandle(name, { create: true });
  const writer = await file.createWritable();
  await writer.write(blob);
  await writer.close();
  return { where: `${folder.name}/${name}` };
}

/** Renews the picked folder's permission (from a click). True once the browser may write there. */
export async function allowPickedFolder(): Promise<boolean> {
  const folder = await pickedFolder();
  if (!folder) return false;
  if ((await folder.queryPermission({ mode: 'readwrite' })) === 'granted') return true;
  return (await folder.requestPermission({ mode: 'readwrite' })) === 'granted';
}
