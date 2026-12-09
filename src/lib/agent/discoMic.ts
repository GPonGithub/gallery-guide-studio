'use client';

/**
 * Disco from the microphone: when it's on, Disco (disco.ts) hears the music through a mic in the room
 * instead of the timeline's sounds — for music that comes from somewhere the studio doesn't play itself
 * (a phone, a DJ, a band). Off: back to the timeline, as before.
 *
 * Its own stream, only listened to: nothing from it reaches the speakers, and it doesn't touch the
 * chatbot's mic (Chrome lets both use the same input at once). Echo cancelling, noise suppression and
 * automatic gain are turned off — they're for speech and would flatten the beat.
 * The switch, the mic and the boost are kept in this browser (localStorage), so they survive a reload.
 */

import { useSyncExternalStore } from 'react';
import { readMicRaw, setMicAnalyser, setMicGate } from './musicLevel';
import { DJI_INPUT } from './dualMic';

export type DiscoMicSettings = {
  on: boolean;
  /** The input to listen to ('' = the computer's default). */
  deviceId: string;
  /** Turns a quiet room mic up before Disco listens, in dB (0–30). */
  boostDb: number;
  /**
   * The noise gate (0–0.9): the room's own noise as the mic hears it (after the boost). Only what's louder
   * counts as music, so a quiet room's hiss and hum don't set off pulses. "Measure the quiet" sets it.
   */
  gate: number;
};
const DEFAULTS: DiscoMicSettings = { on: false, deviceId: '', boostDb: 0, gate: 0.35 };
const KEY = 'disco-mic';

export type DiscoMicLive = { state: 'off' | 'starting' | 'on' | 'problem'; device: string; problem?: string; measuring?: boolean };
const OFF: DiscoMicLive = { state: 'off', device: '' };

let settings: DiscoMicSettings = DEFAULTS;
let live: DiscoMicLive = OFF;
let loaded = false;
const subs = new Set<() => void>();
const changed = () => subs.forEach((l) => l());
const subscribe = (l: () => void) => {
  subs.add(l);
  return () => {
    subs.delete(l);
  };
};

function load() {
  if (loaded || typeof window === 'undefined') return;
  loaded = true;
  try {
    const raw = window.localStorage.getItem(KEY);
    if (raw) settings = { ...DEFAULTS, ...JSON.parse(raw) };
  } catch {
    // Unreadable: the defaults.
  }
}

export function discoMicSettings(): DiscoMicSettings {
  load();
  return settings;
}
export const discoMicLive = () => live;
export const useDiscoMic = () => useSyncExternalStore(subscribe, discoMicSettings, () => DEFAULTS);
export const useDiscoMicLive = () => useSyncExternalStore(subscribe, discoMicLive, () => OFF);

export function setDiscoMic(change: Partial<DiscoMicSettings>) {
  load();
  const was = settings;
  settings = { ...settings, ...change };
  try {
    window.localStorage.setItem(KEY, JSON.stringify(settings));
  } catch {
    // Not saved: still works until the page reloads.
  }
  changed();
  if (!settings.on) stop();
  else if (!was.on || settings.deviceId !== was.deviceId) void start();
  else if (boost) boost.gain.value = dbToGain(settings.boostDb);
  setMicGate(settings.gate);
}

/**
 * Sets the gate from the room as it is now: listens for three seconds (no music, please) and puts the gate
 * just above the loudest the noise got.
 */
export async function measureQuiet(): Promise<void> {
  if (live.state !== 'on' || live.measuring) return;
  setLive({ ...live, measuring: true });
  let loudest = 0;
  const until = performance.now() + 3000;
  while (performance.now() < until) {
    const r = readMicRaw();
    if (r) loudest = Math.max(loudest, r.low, r.mid, r.high);
    await new Promise((done) => setTimeout(done, 30));
  }
  setLive({ ...live, measuring: false });
  setDiscoMic({ gate: Math.min(0.9, Math.round((loudest + 0.05) * 100) / 100) });
}

// --- listening ---------------------------------------------------------------------------------------------

const dbToGain = (db: number) => Math.pow(10, db / 20);
let ctx: AudioContext | null = null;
let stream: MediaStream | null = null;
let boost: GainNode | null = null;
/** Each start gets a number, so a slow one finishing after a newer one (or after Off) is thrown away. */
let attempt = 0;

function setLive(l: DiscoMicLive) {
  live = l;
  changed();
}

function stop() {
  attempt++;
  setMicAnalyser(null);
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
  boost = null;
  void ctx?.close();
  ctx = null;
  setLive(OFF);
}

async function start() {
  stop();
  const mine = ++attempt;
  setLive({ state: 'starting', device: '' });
  try {
    let { deviceId } = settings;
    const inputs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput');
    // The chosen mic gone (unplugged, or ids changed): the wireless mic if it's there, else the default.
    if (deviceId && !inputs.some((d) => d.deviceId === deviceId)) deviceId = inputs.find((d) => DJI_INPUT.test(d.label))?.deviceId ?? '';
    const s = await navigator.mediaDevices.getUserMedia({
      audio: {
        ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      },
    });
    if (mine !== attempt) {
      s.getTracks().forEach((t) => t.stop());
      return;
    }
    stream = s;
    ctx = new AudioContext();
    if (ctx.state !== 'running') {
      // Opened without a click (the page has just loaded with it on): it starts at the first click anywhere.
      const resume = () => void ctx?.resume();
      window.addEventListener('pointerdown', resume, { once: true, capture: true });
      void ctx.resume();
    }
    const source = ctx.createMediaStreamSource(s);
    boost = ctx.createGain();
    boost.gain.value = dbToGain(settings.boostDb);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;
    analyser.smoothingTimeConstant = 0.1;
    // Kept running by a silent path to the output; nothing from the mic is heard.
    const mute = ctx.createGain();
    mute.gain.value = 0;
    source.connect(boost).connect(analyser).connect(mute).connect(ctx.destination);
    setMicAnalyser({ ctx, analyser, gate: settings.gate });
    const track = s.getAudioTracks()[0];
    track.addEventListener('ended', () => {
      if (mine === attempt) setLive({ state: 'problem', device: track.label, problem: 'The mic stopped (unplugged?). Switch it off and on again.' });
    });
    setLive({ state: 'on', device: track.label || 'Microphone' });
  } catch (e) {
    if (mine !== attempt) return;
    const name = (e as { name?: string })?.name;
    setLive({
      state: 'problem',
      device: '',
      problem:
        name === 'NotAllowedError'
          ? 'Chrome isn’t allowed to use the mic on this page (the camera/mic icon in the address bar).'
          : name === 'NotFoundError' || name === 'OverconstrainedError'
            ? 'That mic isn’t connected.'
            : `Couldn’t open the mic (${name ?? 'error'}).`,
    });
  }
}

/** Starts listening if it was left on (the page calls it once). */
export function resumeDiscoMic() {
  load();
  if (settings.on && live.state === 'off') void start();
}
