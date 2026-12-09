import { sortStages } from './flow';
import type { AgentFlow, Stage } from './types';

/**
 * Narrator stages (2026-12-08, Team AE): a "#Narrator" heading in the sheet's conversation adds a stage to
 * the scene's timeline where it stands, so media can be placed on the narration. The AI designer leaves such
 * headings out (nothing for the chatbot to do there), so they're added here, by code, after every design or
 * refresh — always with the same code for the same place, so bars on them stay put.
 *
 * The conversation never goes into a narrator stage (no exits lead there, and it is never the start): the
 * team moves the timeline's marker onto it by hand while the narrator speaks, with the chatbot muted.
 *
 * A "#Pre …" heading ("#Pre-Notification", "#Pre Check-In") makes a timeline-only stage the same way, named
 * after its heading: a moment before the chatbot's part, for media only. The AI designer is never shown
 * these headings (briefForDesigner), so it can't make conversation stages of them as well.
 */

const NARRATOR = /^#\s*(narrator\b|pre\b|pre[-\s]?\w)/i;
const isNarration = (h: string) => /^#\s*narrator\b/i.test(h);
/** The stage's name for a timeline-only heading: "#Pre-Notification" → "PRE-NOTIFICATION". */
const nameOf = (h: string) => h.replace(/^#\s*/, '').trim().toUpperCase();

/** The brief without its timeline-only sections (heading and text up to the next heading): for the AI designer. */
export function briefForDesigner(brief: string): string {
  const out: string[] = [];
  let skipping = false;
  for (const line of brief.split('\n')) {
    if (line.trim().startsWith('#')) skipping = NARRATOR.test(line.trim());
    if (!skipping) out.push(line);
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n');
}
const STAGE = /^#\s*stage\b/i;

const parse = (code: string): [number, string] | null => {
  const m = /^(\d+)([A-Za-z]*)$/.exec(code.trim());
  return m ? [Number(m[1]), m[2].toUpperCase()] : null;
};
/** a sorts before b, by the stage ordering rule (sortStages). */
const before = (a: string, b: string) => {
  const pa = parse(a);
  const pb = parse(b);
  if (!pa || !pb) return !!pa && !pb;
  return pa[0] - pb[0] < 0 || (pa[0] === pb[0] && pa[1].localeCompare(pb[1]) < 0);
};

/** The scene's flow without its narrator stages (what the AI designer is shown and revises). */
export const withoutNarratorStages = (flow: AgentFlow): AgentFlow =>
  flow.stages.some((s) => s.narrator) ? { ...flow, stages: flow.stages.filter((s) => !s.narrator) } : flow;

const words = (t: string) =>
  t
    .toLowerCase()
    .replace(/\(.*?\)/g, ' ')
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 2 && !['stage', 'the', 'and', 'final', 'your'].includes(w))
    .map((w) => w.slice(0, 5));

/** The stage a sheet heading ("#Stage 2: He Has Gotten Worse") stands for: by its words, else by its place. */
function stageFor(heading: string, place: number, stages: Stage[]): number {
  const want = new Set(words(heading.replace(STAGE, '').replace(/^\s*\w*\d\w*\s*:?/, '')));
  let best = -1;
  let score = 0;
  stages.forEach((s, i) => {
    const name = words(s.name).filter((w) => want.has(w)).length * 2;
    const goal = new Set(words(s.goal).filter((w) => want.has(w))).size;
    if (name + goal > score) [best, score] = [i, name + goal];
  });
  if (best >= 0) return best;
  const n = /^#\s*stage\s+(\w+)/i.exec(heading)?.[1];
  const byCode = stages.findIndex((s) => s.code.toUpperCase() === n?.toUpperCase());
  return byCode >= 0 ? byCode : Math.min(place, stages.length - 1);
}

/** A code that sorts between `prev` and `next` (either may be missing) and isn't taken. */
function codeBetween(prev: string | undefined, next: string | undefined, taken: Set<string>): string {
  const fits = (c: string) => !taken.has(c) && (!prev || before(prev, c)) && (!next || before(c, next));
  const tries: string[] = [];
  const pn = next ? parse(next) : null;
  // First: one less than the next stage's number ("0" before "1", and before codes the ordering can't place).
  if (!prev) tries.push(String(pn ? Math.max(0, pn[0] - 1) : 0));
  if (prev) tries.push(`${prev}N`, `${prev}NN`, `${prev}Z`);
  const found = tries.find(fits);
  if (found) return found;
  // Codes the ordering can't place (e.g. "1_OBSERVE"): one of the same kind, kept beside its neighbour.
  let c = `${prev ?? next ?? ''}_NARRATOR`;
  while (taken.has(c)) c += '2';
  return c;
}

/**
 * Adds a narrator stage for each "#Narrator" heading in `brief`, where it stands among the "#Stage" headings:
 * before the stage whose heading follows it, or after the last stage when none follows. Any narrator stages
 * `flow` already has are replaced (so the result depends only on the brief and the other stages).
 */
export function withNarratorStages(brief: string, flow: AgentFlow): AgentFlow {
  const base = withoutNarratorStages(flow);
  const headings = brief
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.startsWith('#'));
  if (!headings.some((h) => NARRATOR.test(h)) || base.stages.length === 0) return base;

  const real = sortStages(base.stages);
  // Each narrator heading: the index in `real` of the stage it goes before (real.length: after the last).
  const stageHeadings = headings.filter((h) => STAGE.test(h));
  const places: number[] = [];
  const names: string[] = [];
  const narrations = headings.filter(isNarration).length;
  headings.forEach((h, i) => {
    if (!NARRATOR.test(h)) return;
    names.push(isNarration(h) ? (narrations > 1 ? `NARRATOR ${names.filter((n) => n.startsWith('NARRATOR')).length + 1}` : 'NARRATOR') : nameOf(h));
    const next = headings.slice(i + 1).find((x) => STAGE.test(x));
    const anyBefore = headings.slice(0, i).some((x) => STAGE.test(x));
    if (!next) places.push(anyBefore ? real.length : 0);
    else if (next === stageHeadings[0] && !anyBefore) places.push(0);
    else places.push(stageFor(next, stageHeadings.indexOf(next), real));
  });

  const taken = new Set(real.map((s) => s.code));
  const added: { at: number; stage: Stage }[] = [];
  places.forEach((at, k) => {
    const narration = names[k].startsWith('NARRATOR');
    // Several narrations at the same place follow one another.
    const prevAdded = added.filter((a) => a.at === at).at(-1)?.stage.code;
    const prev = prevAdded ?? real[at - 1]?.code;
    const code = codeBetween(prev, real[at]?.code, taken);
    taken.add(code);
    added.push({
      at,
      stage: {
        id: `narrator-${code}`,
        code,
        name: names[k],
        goal: narration
          ? 'The narrator speaks. The chatbot takes no part (move the marker here by hand; mute the chatbot).'
          : 'Before the chatbot’s part: media only (move the marker here by hand; mute the chatbot).',
        collect: [],
        instructions: 'Stay completely silent: every reply is empty.',
        steering: 'strict',
        exits: [],
        cues: [],
        narrator: true,
      },
    });
  });

  // In the stage list too, each sits just before the stage it goes before (for codes the ordering can't place).
  const stages: Stage[] = [];
  real.forEach((s, i) => {
    added.filter((a) => a.at === i).forEach((a) => stages.push(a.stage));
    stages.push(s);
  });
  added.filter((a) => a.at >= real.length).forEach((a) => stages.push(a.stage));
  return { ...base, stages };
}
