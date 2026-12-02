/**
 * Team ED's intro becomes Scene 1 (2026-12-01): the plan, worked out from what's stored — no storage here,
 * so it can be checked against a copy of ED's backup (edIntroMove.ts carries it out in the browser).
 *
 * Before: ED's sheet had an "INTRO" column (C) with no number, so it took its place among the scene columns,
 * 1 — the same as "SCENE 1" (D). The two fought over one scene. In the studio:
 *   Scene 0  "Spotlight bridge" (made by the app, not a sheet column) — holding the intro's media
 *   Scene 1  column C's intro text and stages — holding Meeting Emma's media (her stages overwritten)
 *   Scenes 2–8, and 99 (the spotlight), as they should be; media left over from old scenes 9 and 10
 *
 * After (the sheet's headers C "SCENE 1", D "SCENE 2" … K "SCENE 9"):
 *   Scene 1  Intro: Scene 0's media, timeline and voice, with the intro text and stages from old Scene 1.
 *            Its bars (all on Scene 0's one stage) run through every intro stage, so it plays as before.
 *   Scene 2  Meeting Emma: old Scene 1's media and timeline, column D's text, and her stages from her
 *            last export (2026-11-18, edIntroMoveEmma.json — the same scene, by id).
 *   Scenes 3–9  old 2–8, everything with them. Scene 99 untouched.
 *   The leftovers of old 9 and 10 are put aside under "parked-9" / "parked-10" (kept, not deleted).
 *
 * Every store keyed by scene number follows: the media store's keys ("library:", "folder:", "buttonSounds:"
 * … ending "<sheet>#<number>"), the timeline connections, each scene's saved timeline, sound positions and
 * paths, and what patients' conversations saved. Scene ids don't change, so per-scene volume and
 * conversations stay with their scenes.
 */
import type { AgentFlow } from './types';
import type { AgentProject } from './projectStore';
import type { MediaLink } from './mediaFolder';
import type { Patient } from './memory';
import type { SheetScene } from './sheetScenes';

/** Team ED's sheet. */
export const ED_SHEET_ID = '1F4eqH2yYcb3YFKsQmsSCl1gApuAKQSNwZ3M3UPFQO30';

/** Old number → new: 0–8 up one; the leftovers of 9 and 10 parked. Scene 99 stays. */
export const NUMBER_MAP: Readonly<Record<string, string>> = {
  '10': 'parked-10',
  '9': 'parked-9',
  '8': '9',
  '7': '8',
  '6': '7',
  '5': '6',
  '4': '5',
  '3': '4',
  '2': '3',
  '1': '2',
  '0': '1',
};

/** The studio's scene numbers for ED's sheet before the move (archived ones included). */
const BEFORE = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '99'];

export type EmmaDesign = { id: string; generatedBrief: string | null; flow: AgentFlow };

export type PlanInput = {
  projects: AgentProject[];
  mediaKeys: string[];
  links: MediaLink[];
  pans: Record<string, unknown>;
  panPaths: Record<string, unknown>;
  patients: Patient[];
  /** ED's sheet as it reads now. */
  sheet: SheetScene[];
  emma: EmmaDesign;
  now: number;
};

export type Plan = {
  /** Every scene of ED's sheet that changes, as it is to be saved. */
  projects: AgentProject[];
  /** Media-store keys to move (the value goes to `to`, then `from` is deleted). */
  mediaMoves: { from: string; to: string }[];
  links: MediaLink[];
  pans: Record<string, unknown>;
  panPaths: Record<string, unknown>;
  /** Patients whose saved items change. */
  patients: Patient[];
};

const ofSheet = (p: AgentProject) => p.sheet?.sheetId === ED_SHEET_ID;

/**
 * Whether the studio's scenes are still as they were before the move (the move is due) — or, if not,
 * why not. Doesn't look at the sheet.
 */
export function beforeMove(projects: AgentProject[], emmaId: string): { due: true; p0: AgentProject; p1: AgentProject } | { due: false; why: string } {
  const mine = projects.filter(ofSheet);
  const numbers = mine.map((p) => p.sheet!.number).sort();
  if (numbers.join(',') !== [...BEFORE].sort().join(','))
    return { due: false, why: `ED's scene numbers are ${numbers.join(', ') || 'none'}, not 0–8 and 99` };
  const p0 = mine.find((p) => p.sheet!.number === '0')!;
  const p1 = mine.find((p) => p.sheet!.number === '1')!;
  if (p0.sheet!.column !== 'scene-0') return { due: false, why: 'Scene 0 is not the app-made scene' };
  if (p1.sheet!.column !== 'C' || p1.id !== emmaId) return { due: false, why: 'Scene 1 is not the one from column C' };
  if (!/^#Context\s+This is the 30-second intro/.test(p1.brief)) return { due: false, why: 'Scene 1 does not hold the intro text' };
  return { due: true, p0, p1 };
}

const renumberLink = (l: MediaLink): MediaLink =>
  l.sheetId === ED_SHEET_ID && NUMBER_MAP[l.sceneNumber] !== undefined ? { ...l, sceneNumber: NUMBER_MAP[l.sceneNumber] } : l;

/** The plan, or why the move can't happen yet (most often: the sheet's headers haven't been changed). */
export function planEdIntroMove(input: PlanInput): { ok: true; plan: Plan } | { ok: false; why: string } {
  const before = beforeMove(input.projects, input.emma.id);
  if (!before.due) return { ok: false, why: before.why };
  const { p0, p1 } = before;
  const mine = input.projects.filter(ofSheet);

  // The sheet must already say C "SCENE 1", D "SCENE 2" … — each scene's column with its new number.
  const byColumn = new Map(input.sheet.map((s) => [s.column, s]));
  const sheetNumbers = input.sheet.map((s) => s.number);
  if (new Set(sheetNumbers).size !== sheetNumbers.length) return { ok: false, why: `the sheet has a scene number twice (${sheetNumbers.join(', ')})` };
  const intro = byColumn.get('C');
  const emmaColumn = byColumn.get('D');
  if (intro?.number !== '1') return { ok: false, why: `column C is scene ${intro?.number ?? '(none)'} in the sheet, not 1` };
  if (emmaColumn?.number !== '2') return { ok: false, why: `column D is scene ${emmaColumn?.number ?? '(none)'} in the sheet, not 2` };
  for (const p of mine) {
    const n = p.sheet!.number;
    if (n === '0' || n === '1' || n === '99') continue;
    const there = byColumn.get(p.sheet!.column);
    if (there?.number !== NUMBER_MAP[n])
      return { ok: false, why: `column ${p.sheet!.column} is scene ${there?.number ?? '(none)'} in the sheet, not ${NUMBER_MAP[n]}` };
  }

  // The intro's bars sit on Scene 0's one stage ("1"): they run on to the intro's last stage.
  const introStages = p1.flow.stages;
  const firstCode = introStages[0]?.code;
  const lastCode = introStages[introStages.length - 1]?.code;
  const fromIntro = (l: MediaLink) => l.sheetId === ED_SHEET_ID && l.sceneNumber === '0';
  const introLink = (l: MediaLink): MediaLink => ({
    ...l,
    sceneNumber: '1',
    sceneName: p1.name,
    ...(l.bar && firstCode && lastCode && l.bar.from === firstCode && l.bar.to === firstCode && { bar: { ...l.bar, to: lastCode } }),
  });
  const moveLink = (l: MediaLink) => (fromIntro(l) ? introLink(l) : renumberLink(l));

  // The scenes.
  const projects: AgentProject[] = [];
  for (const p of mine) {
    const n = p.sheet!.number;
    if (n === '99') continue;
    const timeline = p.timeline?.map(moveLink);
    if (p.id === p0.id) {
      projects.push({
        ...p0,
        name: p1.name,
        flow: p1.flow,
        brief: p1.brief,
        generatedBrief: p1.generatedBrief,
        figjamFlow: p1.figjamFlow ?? null,
        sheet: { ...p1.sheet!, column: 'C', number: '1' },
        timeline,
        updatedAt: input.now,
      });
    } else if (p.id === p1.id) {
      const d = emmaColumn;
      projects.push({
        ...p1,
        name: d.name,
        brief: d.description,
        generatedBrief: input.emma.generatedBrief,
        figjamFlow: null,
        flow: {
          ...input.emma.flow,
          knowledge: d.knowledge,
          saveInfo: d.saveInfo,
          canUse: '',
          cannotUse: d.cannotUse,
          scenePersona: d.persona,
        },
        // As a fresh import of column D would record it (localProjects.ts, baselineOf).
        sheet: {
          ...p1.sheet!,
          column: 'D',
          number: '2',
          importedName: d.name,
          importedBrief: d.description,
          importedKnowledge: d.knowledge,
          importedSaveInfo: d.saveInfo,
          importedSceneUse: '',
          importedCannotUse: d.cannotUse,
          importedCanUse: undefined,
          importedPersona: d.persona,
        },
        timeline,
        updatedAt: input.now,
      });
    } else {
      projects.push({ ...p, sheet: { ...p.sheet!, number: NUMBER_MAP[n] }, timeline, updatedAt: input.now });
    }
  }

  // The media store: "<anything>:<sheet>#<old>" → "…#<new>". No key may land on one that stays.
  const suffix = `:${ED_SHEET_ID}#`;
  const mediaMoves: { from: string; to: string }[] = [];
  for (const key of input.mediaKeys) {
    const at = key.lastIndexOf(suffix);
    if (at < 0) continue;
    const to = NUMBER_MAP[key.slice(at + suffix.length)];
    if (to !== undefined) mediaMoves.push({ from: key, to: `${key.slice(0, at)}${suffix}${to}` });
  }
  const leaving = new Set(mediaMoves.map((m) => m.from));
  const staying = new Set(input.mediaKeys.filter((k) => !leaving.has(k)));
  const clash = mediaMoves.find((m) => staying.has(m.to));
  if (clash) return { ok: false, why: `media key ${clash.to} is taken` };

  // Sound positions and paths: "<sheet>#<number>|<asset>".
  const movePans = (all: Record<string, unknown>) => {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(all)) {
      const m = /^([^#|]+)#([^|]+)\|(.*)$/.exec(k);
      const to = m && m[1] === ED_SHEET_ID ? NUMBER_MAP[m[2]] : undefined;
      out[to !== undefined ? `${m![1]}#${to}|${m![3]}` : k] = v;
    }
    return out;
  };

  // What patients' conversations saved: tagged with their scene's new number.
  const newNumber = new Map(projects.map((p) => [p.id, p.sheet!.number]));
  const oldNumber = new Map(mine.map((p) => [p.id, p.sheet!.number]));
  const patients = input.patients.flatMap((pt) => {
    let changed = false;
    const items = pt.items.map((it) => {
      const to = newNumber.get(it.sceneId);
      if (to === undefined || it.sceneNumber !== oldNumber.get(it.sceneId)) return it;
      changed = true;
      return { ...it, sceneNumber: to };
    });
    return changed ? [{ ...pt, items }] : [];
  });

  return {
    ok: true,
    plan: {
      projects,
      mediaMoves,
      links: input.links.map(moveLink),
      pans: movePans(input.pans),
      panPaths: movePans(input.panPaths),
      patients,
    },
  };
}
