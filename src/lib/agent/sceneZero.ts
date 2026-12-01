'use client';

import { blankStage, emptyFlow } from './flow';
import { listProjects, putProject } from './localProjects';
import { formatId, type MediaAsset } from './media';
import { currentTeam } from '@/lib/team';
import { renumberScenePans } from './spatialAudio';
import {
  addMediaLinks,
  loadLibrary,
  loadMediaLinks,
  mediaSceneKey,
  MARKER_ACTION,
  renumberSceneMedia,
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

/**
 * Its number: 99, for every team (2026-11-30; it was 0), so a team can have a Scene 0 of its own (an intro)
 * and the spotlight is listed after every scene. The spotlight scenes made as 0:
 *  - Team AE and Graham: moved to 99, with everything they hold (moveSpotlightScene).
 *  - Team ED: left exactly as they are. ED had made its Scene 0 its intro (17 intro videos, no spotlight),
 *    so it stays Scene 0 as an ordinary scene, and ED is given a new 99 with the circle.
 */
const OLD_NUMBER = '0';
export const spotlightNumber = () => '99';
/** The teams whose spotlight scene moves from 0 to 99 (Team ED keeps its 0 as an ordinary scene). */
const movesOldSpotlight = () => currentTeam() !== 'ED';
export const SCENE_ZERO_NAME = 'Spotlight bridge';
/** Its column marker: not a sheet column, so a sheet import never matches it to one (localProjects.ts). */
const SCENE_ZERO_COLUMN = 'scene-0';

/** Whether a scene number is the spotlight scene's (the team's: see spotlightNumber). */
export const isSceneZero = (number: string | null | undefined) => number === spotlightNumber();
/** Whether a scene's sheet record is a spotlight scene still waiting to move from 0 to 99 (see spotlightNumber). */
export const isOldSpotlight = (sheet: { column: string; number: string } | null | undefined) =>
  sheet?.column === SCENE_ZERO_COLUMN && sheet.number === OLD_NUMBER && movesOldSpotlight();

/** Where the circle starts: square on the drawing (so it lands round), in the middle of zone 2's area 3. */
const START_PLACE = { cx: 243, cy: 192, w: 120, h: 120, rot: 0 };

/** Whether a sheet has its Scene 0 yet (archived or not: one archived on purpose isn't made again). */
const hasSceneZero = (all: AgentProject[], sheetId: string) =>
  all.some((p) => p.sheet?.sheetId === sheetId && (isSceneZero(p.sheet.number) || isOldSpotlight(p.sheet)));

let making: Promise<boolean> | null = null;

/**
 * Makes the sheet's spotlight scene if it hasn't one: the scene, its library (the circle) and its timeline —
 * after moving the team's old ones to its number. Says whether it made or moved anything.
 */
export function ensureSceneZero(sheetId: string, gid: string): Promise<boolean> {
  // One at a time: the move first, then the check for a missing one.
  making ??= (async () => {
    const moved = await moveSpotlightScene().catch(() => false);
    const made = await make(sheetId, gid);
    return moved || made;
  })().finally(() => (making = null));
  return making;
}

/**
 * This team's spotlight scenes still numbered 0 move to 99 (see spotlightNumber) — the scene, its media
 * folder, library and button sounds, its timeline, and its sounds' positions. Team ED's stay. Checked
 * every time (not once per page): the open copy of the scene, saved before it heard of the move, can put a 0
 * back — and a spotlight scene missing its number would otherwise be made again (2026-11-30, Graham had two).
 * Says whether it moved any.
 */
export async function moveSpotlightScene(): Promise<boolean> {
  const to = spotlightNumber();
  if (!movesOldSpotlight()) return false;
  let moved = false;
  for (const p of await listProjects()) {
    if (!isOldSpotlight(p.sheet)) continue;
    const sheet = p.sheet!;
    await renumberSceneMedia(sheet.sheetId, OLD_NUMBER, to);
    renumberScenePans(sheet.sheetId, OLD_NUMBER, to);
    const renumber = (l: MediaLink) => (l.sheetId === sheet.sheetId && l.sceneNumber === OLD_NUMBER ? { ...l, sceneNumber: to } : l);
    await putProject({
      ...p,
      brief: p.brief.replace(/^Scene 0 is/, `Scene ${to} is`),
      timeline: p.timeline?.map(renumber),
      sheet: { ...sheet, number: to },
      updatedAt: Date.now(),
    });
    moved = true;
  }
  return moved;
}

async function make(sheetId: string, gid: string): Promise<boolean> {
  const all = await listProjects();
  if (hasSceneZero(all, sheetId)) return false;
  const number = spotlightNumber();
  const scene = { sheetId, number };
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
    sceneNumber: number,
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
      `Scene ${number} is the spotlight bridge between scenes. It is not a conversation: W4-02 button 1 fades the room to black and shows what this scene shows (the spotlight circle); the next press reveals the scene open then.`,
    generatedBrief: null,
    boardUrl: '',
    music: null,
    order,
    timeline,
    sheet: {
      sheetId,
      gid,
      column: SCENE_ZERO_COLUMN,
      number,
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
