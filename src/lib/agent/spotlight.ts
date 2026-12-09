'use client';

import { useSyncExternalStore } from 'react';
import { currentTeam, teamLabel } from '@/lib/team';
import type { MediaAsset } from './media';
import {
  allowed,
  areaOfTrack,
  barsOf,
  brightnessOf,
  fadeInSeconds,
  loadLibrary,
  loadMediaLinks,
  loopOf,
  mediaSceneKey,
  openMediaFile,
  savedMediaFolder,
  subscribeMediaLinks,
  type MediaFolder,
} from './mediaFolder';
import { clampSoundVolume, holdSceneSounds, playSound, startLoop, stopBridgeSounds, stopSounds, type BridgeSource } from './mediaPlayback';
import { setBridgeShowing, type Shown } from './mediaShow';
import { areaUvMatrix } from './roomPlacement';
import { replayMarker } from './markerPlay';
import { holdSceneLabel } from './sceneLabel';
import { setSpotlightLevels } from './masterVolume';
import { isSceneZero, spotlightNumber } from './sceneZero';
import { centreKey, publishSpotlightCentre } from './spotlightCentre';
import { tdBridgeOff, tdBridgeOn, tdBridgeUpdate, visualMessage } from './touchDesigner';

/**
 * The spotlight bridge, between scenes. One press of the room's W4-02 button 1 fades the whole room to
 * black, then brings up Scene 0 (sceneZero.ts) — the spotlight circle where someone is standing, and
 * anything else Scene 0 has, its sounds too. The app stays on the scene that was open, so the next one
 * can be opened in the dark (W4-01 button 2). The next press fades Scene 0 out, and the room comes up on
 * the scene open by then.
 *
 * Scene 0 is laid over the room, not opened: all its bars at once (whatever stage they're on). While the
 * bridge is on, nothing the open scene shows reaches TouchDesigner (touchDesigner.ts holds it back), and
 * the room drawing shows Scene 0.
 */

/** Seconds the room takes to fade to black, and Scene 0 to come up after it. */
export const BRIDGE_FADE_OUT = 2;
export const BRIDGE_FADE_IN = 1.5;
/** Seconds Scene 0 takes to fade out on the second press, and the next scene to come up after it. */
export const REVEAL_FADE_OUT = 2;
export const REVEAL_FADE_IN = 2;

let on = false;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((l) => l());

export const bridgeOn = () => on;
export const useBridgeOn = () =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => {
        listeners.delete(l);
      };
    },
    () => on,
    () => false,
  );

/** Object URLs made for the room drawing's copy of Scene 0's pictures (let go when they're done with). */
let pictureUrls: string[] = [];
const letGo = (list: string[]) => list.forEach((u) => URL.revokeObjectURL(u));
/** Stops following Scene 0's edits (while the bridge is on, see follow). */
let unfollow: (() => void) | null = null;
/** Scene 0's sounds started for this bridge (by file), so an edit starts only new ones. */
const started = new Set<string>();

/** What Scene 0 of this sheet puts up: each area's item (for TouchDesigner and the drawing), and its sounds. */
async function sceneZeroMedia(sheetId: string) {
  const key = mediaSceneKey({ sheetId, number: spotlightNumber() });
  const [links, library] = await Promise.all([loadMediaLinks(), loadLibrary(key)]);
  const assets = new Map((library?.assets ?? []).map((a) => [a.id, a]));
  const folder: MediaFolder | null = await savedMediaFolder(key).catch(() => null);
  const canRead = folder ? await allowed(folder, false).catch(() => false) : false;
  const folderName = folder?.name || library?.folderName || '';
  const where = folderName ? { folder: folderName, team: teamLabel(currentTeam()) } : {};
  const visuals = new Map<number, { shown: Shown; message: Record<string, unknown> }>();
  const made: string[] = [];
  const sound: { asset: MediaAsset; volume: number; loop: boolean; fade: number }[] = [];
  for (const link of links) {
    if (link.sheetId !== sheetId || !isSceneZero(link.sceneNumber)) continue;
    const asset = assets.get(link.assetId);
    if (!asset || asset.status !== 'present') continue;
    const bars = barsOf(link);
    if (asset.kind === 'sound') {
      if (bars.length > 0)
        sound.push({ asset, volume: clampSoundVolume(link.volume), loop: loopOf(link), fade: Math.max(0, ...bars.map(fadeInSeconds)) });
      continue;
    }
    let file: File | null = null;
    if (!['text', 'color', 'character', 'spotlight', 'disco'].includes(asset.kind) && folder && canRead)
      file = await openMediaFile(folder, asset.path).catch(() => null);
    for (const bar of bars) {
      const area = areaOfTrack(bar.track);
      if (area === null) continue;
      // The spotlight's white centre, for its page in TouchDesigner (and the drawing).
      if (asset.kind === 'spotlight') publishSpotlightCentre(centreKey(asset.id, area), bar.centre);
      const url = file ? URL.createObjectURL(file) : '';
      if (url) made.push(url);
      const brightness = brightnessOf(bar);
      const message = {
        ...visualMessage(area, asset, loopOf(link)),
        ...where,
        brightness,
        ...(bar.place && { uv: areaUvMatrix(area, bar.place) }),
      };
      visuals.set(area, {
        message,
        shown: {
          area,
          assetId: asset.id,
          name: asset.name,
          path: asset.path,
          kind: asset.kind as Shown['kind'],
          url,
          value: asset.value,
          loop: loopOf(link),
          action: link.action,
          place: bar.place,
          brightness,
        },
      });
    }
  }
  const source: BridgeSource = { scene: key, sheetId, number: spotlightNumber(), folder: folderName };
  return { visuals: [...visuals.values()], sound, source, made };
}

/**
 * Starts Scene 0's sounds not playing yet, eased up from silence — through the app's own sound system
 * (mediaPlayback.ts), so they follow everything the open scene's sounds do: their bars' volume sliders
 * and loop buttons, Spatialized Audio, the Sounds level and dip, Sound on/off, and TouchDesigner — but not
 * the master volume: Scene 99's own levels come first (setSpotlightLevels). Ones no longer on Scene 0's timeline are stopped.
 */
function startSounds(media: Awaited<ReturnType<typeof sceneZeroMedia>>) {
  for (const id of [...started])
    if (!media.sound.some((s) => s.asset.id === id)) {
      started.delete(id);
      stopSounds(id, BRIDGE_FADE_IN);
    }
  for (const s of media.sound) {
    if (started.has(s.asset.id)) continue;
    started.add(s.asset.id);
    const fade = Math.max(s.fade, BRIDGE_FADE_IN);
    const problem = (err: unknown) =>
      console.warn(`Scene 0's “${s.asset.name}” didn't play:`, err instanceof Error ? err.message : err);
    if (s.loop) void startLoop(s.asset, s.volume, false, fade, media.source).catch(problem);
    else void playSound(s.asset, false, s.volume, fade, false, media.source).catch(problem);
  }
}

/**
 * W4-02 button 1. Off → the room fades to black; once it's black, `onDark` runs (the page stops the
 * conversation and the open scene's sounds) and Scene 0 comes up. On → Scene 0 fades out, then the room
 * comes up on the scene open now. `sheetId`: the sheet whose Scene 0 to show.
 */
export async function toggleBridge(sheetId: string | null, onDark?: () => void) {
  if (on) {
    on = false;
    changed();
    stopBridgeSounds(REVEAL_FADE_OUT);
    started.clear();
    unfollow?.();
    unfollow = null;
    let back = false;
    // Never left held: if the room's step back never comes (the bridge hadn't reached TouchDesigner yet),
    // the scene's sounds are let go once it would have.
    setTimeout(() => {
      if (back || on) return;
      setSpotlightLevels(false);
      holdSceneSounds(false);
      void replayMarker({ sounds: true, fade: REVEAL_FADE_IN });
    }, (REVEAL_FADE_OUT + REVEAL_FADE_IN) * 1000 + 500);
    tdBridgeOff(REVEAL_FADE_OUT, REVEAL_FADE_IN, async () => {
      back = true;
      // Pressed on again meanwhile: that press has the room, and the scene's sounds stay held.
      if (on) return;
      // Scene 99's sounds have faded out: the open scene's master volume is back, and its sounds may play.
      setSpotlightLevels(false);
      holdSceneSounds(false);
      setBridgeShowing(null);
      holdSceneLabel(false);
      letGo(pictureUrls);
      pictureUrls = [];
      // The scene open now puts its marker's stage up again: one opened while Scene 0 was up had its
      // pictures cleared (scenes empty the room as they open) and may not have put them back. Its sounds
      // (held while the spotlight was on) fade in as its pictures do.
      await replayMarker({ sounds: true, fade: REVEAL_FADE_IN });
    });
    return;
  }
  if (!sheetId) return;
  on = true;
  changed();
  // From this press, none of the open scene's sounds may start (the ones playing stop once it's dark).
  holdSceneSounds(true);
  const media = await sceneZeroMedia(sheetId);
  // Pressed again while Scene 0 was being read: that press wins.
  if (!on) return letGo(media.made);
  pictureUrls = media.made;
  let dark = false;
  follow(sheetId, () => dark);
  tdBridgeOn(
    media.visuals.map((v) => ({ area: v.shown.area, message: v.message })),
    BRIDGE_FADE_OUT,
    BRIDGE_FADE_IN,
    () => {
      // The scene label (laid over its area, after the fade) comes off once the room is black.
      holdSceneLabel(true);
      onDark?.();
      if (!on) return;
      dark = true;
      setBridgeShowing(latest ?? media.visuals.map((v) => v.shown));
      // The open scene's sounds have stopped: Scene 99's play at their own levels, not the master volume's.
      setSpotlightLevels(true);
      startSounds(latestMedia ?? media);
    },
  );
}

/** Scene 0 as last read while the bridge is on (for the drawing and the sounds, once the room is black). */
let latest: Shown[] | null = null;
let latestMedia: Awaited<ReturnType<typeof sceneZeroMedia>> | null = null;

/**
 * While the bridge is on: Scene 0 edited (its circle moved, resized, put on other areas — open Scene 0
 * to do it) goes to the room straight away, so the circle can be aimed at whoever is standing there.
 * Its sounds carry on as they are.
 */
function follow(sheetId: string, isDark: () => boolean) {
  unfollow?.();
  latest = null;
  latestMedia = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let reading = 0;
  const stop = subscribeMediaLinks(() => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(async () => {
      const mine = ++reading;
      const media = await sceneZeroMedia(sheetId);
      if (!on || mine !== reading) return letGo(media.made);
      letGo(pictureUrls);
      pictureUrls = media.made;
      latest = media.visuals.map((v) => v.shown);
      latestMedia = media;
      tdBridgeUpdate(media.visuals.map((v) => ({ area: v.shown.area, message: v.message })));
      if (!isDark()) return;
      setBridgeShowing(latest);
      // A sound added to Scene 0 starts; one taken off stops (volume, loop and place follow by themselves).
      startSounds(media);
    }, 150);
  });
  unfollow = () => {
    if (timer) clearTimeout(timer);
    stop();
    latest = null;
    latestMedia = null;
  };
}
