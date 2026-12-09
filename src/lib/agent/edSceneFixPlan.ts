/**
 * Team ED, 2026-12-01: two scenes put right (edSceneFix.ts carries this out in the browser; no storage here,
 * so it can be checked against a copy of ED's backup).
 *
 * Scene 1, Meeting Emma — back as she was. ED's sheet had an "INTRO" column with no number, so it shared
 * Scene 1 with her: the intro's text and then its stages were put into her scene. Her text is back from
 * column D, but her stages, persona, rules and rows 4–6 and 10 were still the intro's. She gets her own design
 * from her last export before that (2026-11-25 18:55, edEmma1125.json — the same scene, by id), with rows 4–6
 * and 10 as column D gives them now. Her media and timeline stay (stage 1 to SAFETY, both hers).
 *
 * Scene 0, the intro — the BLANK stage the sheet now starts with ("Stage 1: BLANK … wait for the cue word
 * start"). It's added as code "0", so it comes first and the intro starts there, while PARENTS ARGUING, START
 * RUNNING and GETTING DIZZY keep their codes (1, 2A, 3A) — every timeline bar stays where it was, so nothing
 * plays during BLANK. Cue words "start" (to PARENTS ARGUING) and "blank" (back to BLANK) are added.
 *
 * Each applies only to the scene exactly as it was found on 2026-12-01, so neither can apply twice.
 */
import type { AgentFlow, Stage } from './types';
import type { AgentProject } from './projectStore';
import type { SheetScene } from './sheetScenes';

export const ED_SHEET_ID = '1F4eqH2yYcb3YFKsQmsSCl1gApuAKQSNwZ3M3UPFQO30';
export const INTRO_ID = '4465ed7f-';
/** The intro's stage names (with spaces or underscores), which have ended up in Meeting Emma's scene. */
const INTRO_STAGE_NAMES = new Set(['BLANK', 'PARENTS_ARGUING', 'START_RUNNING', 'GETTING_DIZZY', 'SCENE_END']);
const isIntroStage = (name: string) => INTRO_STAGE_NAMES.has(name.trim().toUpperCase().replace(/\s+/g, '_'));

export type EmmaDesign = { id: string; generatedBrief: string | null; flow: AgentFlow };

const codes = (flow: AgentFlow) => JSON.stringify(flow.stages.map((s) => s.code));

/** Meeting Emma's scene holding the intro's stages (every one of its stages is one of the intro's). */
export const emmaNeedsFix = (p: AgentProject, emma: EmmaDesign) =>
  p.id === emma.id &&
  p.sheet?.sheetId === ED_SHEET_ID &&
  p.sheet.column === 'D' &&
  p.flow.stages.length > 0 &&
  p.flow.stages.every((s) => isIntroStage(s.name));

/** Meeting Emma as she was, with column D's rows 4–6 and 10 as they are now. */
export function fixEmma(p: AgentProject, emma: EmmaDesign, columnD: SheetScene, now: number): AgentProject {
  return {
    ...p,
    name: columnD.name,
    brief: columnD.description,
    generatedBrief: emma.generatedBrief,
    flow: {
      ...emma.flow,
      knowledge: columnD.knowledge,
      saveInfo: columnD.saveInfo,
      canUse: '',
      cannotUse: columnD.cannotUse,
      scenePersona: columnD.persona,
    },
    // As an import of column D records it (localProjects.ts, baselineOf), so it counts as unedited.
    sheet: {
      ...p.sheet!,
      column: columnD.column,
      number: columnD.number,
      importedName: columnD.name,
      importedBrief: columnD.description,
      importedKnowledge: columnD.knowledge,
      importedSaveInfo: columnD.saveInfo,
      importedSceneUse: '',
      importedCannotUse: columnD.cannotUse,
      importedCanUse: undefined,
      importedPersona: columnD.persona,
    },
    updatedAt: now,
  };
}

/** The intro (Scene 0, column C) with its three stages and a description that now starts with BLANK. */
export const introNeedsBlank = (p: AgentProject) =>
  p.id.startsWith(INTRO_ID) &&
  p.sheet?.sheetId === ED_SHEET_ID &&
  p.sheet.column === 'C' &&
  p.sheet.number === '0' &&
  codes(p.flow) === JSON.stringify(['1', '2A', '3A']) &&
  /Stage 1:\s*BLANK/.test(p.brief);

const CUE_LIST = /\(run, dizzy, home, end\)/g;
const NEW_CUE_LIST = '(start, run, dizzy, home, blank, end)';
const toBlank = { to: '0', when: "cue word 'blank' is given", onComplete: false };
const toStart = { to: '1', when: "cue word 'start' is given", onComplete: false };

/** The intro with BLANK first (code 0); the other stages, their codes and the timeline as they were. */
export function addBlank(p: AgentProject, now: number): AgentProject {
  const silent = p.flow.stages[0];
  const blank: Stage = {
    id: 'blank-0',
    code: '0',
    name: 'BLANK',
    goal: 'Stay silent while the room is empty and nothing plays yet, so the audience can settle in. Wait for the cue word "start".',
    collect: [],
    instructions: silent.instructions.replace(CUE_LIST, NEW_CUE_LIST),
    steering: silent.steering,
    exits: [
      toStart,
      { to: '2A', when: "cue word 'run' is given", onComplete: false },
      { to: '3A', when: "cue word 'dizzy' is given", onComplete: false },
      { to: 'END', when: "cue word 'end' is given, ending the scene", onComplete: false },
    ],
    cues: [{ name: 'BLANK_ENTER', on: 'enter' }],
  };
  const others = p.flow.stages.map((s) => ({
    ...s,
    instructions: s.instructions.replace(CUE_LIST, NEW_CUE_LIST),
    exits: [...(s.code === '1' || s.exits.some((e) => e.to === '1') ? [] : [toStart]), toBlank, ...s.exits],
  }));
  return {
    ...p,
    flow: {
      ...p.flow,
      stages: [blank, ...others],
      globalExits: [toBlank, toStart, ...p.flow.globalExits],
      // The stages now follow the description as it stands.
      designedFrom: p.brief,
    },
    generatedBrief: p.brief,
    figjamFlow: null,
    updatedAt: now,
  };
}
