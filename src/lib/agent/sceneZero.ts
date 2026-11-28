'use client';

import { blankStage, emptyFlow } from './flow';
import { listProjects, putProject } from './localProjects';
import { formatId, type MediaAsset } from './media';
import {
  addMediaLinks,
  loadLibrary,
  loadMediaLinks,
  mediaSceneKey,
  MARKER_ACTION,
  saveLibrary,
  type MediaLink,
} from './mediaFolder';
import type { AgentProject } from './projectStore';

/**
 * Scene 0: the spotlight bridge's own scene, made by the app for every sheet (it has no column there).
 * It holds what the room shows between scenes — to begin with the spotlight circle, placed on zone 2's
 * area 3 — and is edited like any scene: drag the circle about the room drawing, resize it, put it on
 * other areas, add sounds. It doesn't take part in the conversation: W4-02 button 1 lays it over the room
 * (spotlight.ts) whatever scene is open, and W4-01's previous and next buttons step past it.
 */

export const SCENE_ZERO = '0';
export const SCENE_ZERO_NAME = 'Spotlight bridge';
/** Its column marker: not a sheet column, so a sheet import never matches it to one (localProjects.ts). */
const SCENE_ZERO_COLUMN = 'scene-0';

export const isSceneZero = (number: string | null | undefined) => number === SCENE_ZERO;

/** Where the circle starts: square on the drawing (so it lands round), in the middle of zone 2's area 3. */
const START_PLACE = { cx: 243, cy: 192, w: 120, h: 120, rot: 0 };

/** Whether a sheet has its Scene 0 yet (archived or not: one archived on purpose isn't made again). */
const hasSceneZero = (all: AgentProject[], sheetId: string) =>
  all.some((p) => p.sheet?.sheetId === sheetId && isSceneZero(p.sheet.number));

let making: Promise<boolean> | null = null;

/** Makes the sheet's Scene 0 if it hasn't one: the scene, its library (the circle) and its timeline. Says whether it made it. */
export function ensureSceneZero(sheetId: string, gid: string): Promise<boolean> {
  making ??= make(sheetId, gid).finally(() => (making = null));
  return making;
}

async function make(sheetId: string, gid: string): Promise<boolean> {
  const all = await listProjects();
  if (hasSceneZero(all, sheetId)) return false;
  const scene = { sheetId, number: SCENE_ZERO };
  const key = mediaSceneKey(scene);

  // The library: the circle, made by the app (no folder needed; one can be added for sounds and pictures).
  const library = await loadLibrary(key);
  const assets = library?.assets ?? [];
  let circle = assets.find((a) => a.kind === 'spotlight');
  if (!circle) {
    const n = Math.max(0, ...assets.map((a) => Number(/^M-(\d+)$/i.exec(a.id)?.[1] ?? 0))) + 1;
    circle = {
      id: formatId(n),
      path: '',
      name: 'Spotlight circle',
      kind: 'spotlight',
      status: 'present',
      added: new Date().toLocaleDateString('en-CA'),
      value: '',
    } satisfies MediaAsset;
    await saveLibrary(
      { folderName: library?.folderName ?? '', refreshedAt: library?.refreshedAt ?? Date.now(), assets: [...assets, circle] },
      key,
    );
  }

  // The timeline: the circle on area 3 at its one stage, placed on the room drawing (unless it's there already).
  const stage = { ...blankStage('1'), name: 'SPOTLIGHT', goal: 'The room between scenes: the spotlight on someone standing in it.' };
  const link: MediaLink = {
    assetId: circle.id,
    sheetId,
    sceneNumber: SCENE_ZERO,
    sceneName: SCENE_ZERO_NAME,
    action: MARKER_ACTION,
    assetName: circle.name,
    assetKind: 'spotlight',
    bar: { track: 3, from: stage.code, to: stage.code, place: START_PLACE },
  };
  const links = await loadMediaLinks();
  const timeline = links.some((l) => l.sheetId === sheetId && isSceneZero(l.sceneNumber)) ? [] : [link];
  await addMediaLinks(timeline);

  const order = all.length === 0 ? 0 : Math.min(...all.map((p, i) => p.order ?? i)) - 1;
  const project: AgentProject = {
    id: crypto.randomUUID(),
    name: SCENE_ZERO_NAME,
    flow: { ...emptyFlow, name: SCENE_ZERO_NAME, stages: [stage] },
    brief:
      'Scene 0 is the spotlight bridge between scenes. It is not a conversation: W4-02 button 1 fades the room to black and shows what this scene shows (the spotlight circle); the next press reveals the scene open then.',
    generatedBrief: null,
    boardUrl: '',
    music: null,
    order,
    timeline,
    sheet: {
      sheetId,
      gid,
      column: SCENE_ZERO_COLUMN,
      number: SCENE_ZERO,
      importedName: SCENE_ZERO_NAME,
      importedBrief: '',
    },
    figjamFlow: null,
    updatedAt: Date.now(),
  };
  // Made again by another tab meanwhile? Then leave it.
  if (hasSceneZero(await listProjects(), sheetId)) return false;
  await putProject(project);
  return true;
}
