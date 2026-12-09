'use client';

/**
 * One-time repair (2026-12-08): bars left on stage codes their scene no longer has.
 *
 * Refreshing or regenerating a scene used to rename its stages without moving its bars (followStages in
 * mediaFolder.ts does that now). A bar starting on a code that's gone was drawn and played from the scene's
 * first stage, and one ending on a code that's gone to its last — over the other bars on its track. This
 * writes that down as it shows: a missing start becomes the first stage, a missing end the last. In the
 * connections and in each scene's saved timeline (opening a scene puts that back, so both must agree).
 * Runs once per team in this browser.
 */
import { sortStages } from './flow';
import { listProjects, putProject } from './localProjects';
import { repairMediaLinks, type MediaLink, type TimelineBar } from './mediaFolder';
import { currentTeam } from '@/lib/team';

const DONE_KEY = 'gallery-guide-stale-bars-repaired-2026-12-08';

/** A scene's bars with every missing start and end set to its first and last stages; null if none was missing. */
export function fixStaleBars(links: MediaLink[], scene: { sheetId: string; number: string }, codes: string[]): MediaLink[] | null {
  if (codes.length === 0) return null;
  const first = codes[0];
  const last = codes[codes.length - 1];
  let changed = false;
  const fix = (b: TimelineBar): TimelineBar => {
    const from = codes.includes(b.from) ? b.from : first;
    let to = codes.includes(b.to) ? b.to : last;
    if (from === b.from && to === b.to) return b;
    if (codes.indexOf(to) < codes.indexOf(from)) to = from;
    changed = true;
    return { ...b, from, to };
  };
  const next = links.map((l) =>
    l.sheetId === scene.sheetId && l.sceneNumber === scene.number && l.bar
      ? { ...l, bar: fix(l.bar), ...(l.copies && { copies: l.copies.map(fix) }) }
      : l,
  );
  return changed ? next : null;
}

let running: Promise<number> | null = null;

/** Repairs this team's bars, once in this browser. Says how many scenes it changed. */
export function repairStaleBars(): Promise<number> {
  const key = `${DONE_KEY}:${currentTeam()}`;
  try {
    if (window.localStorage.getItem(key)) return Promise.resolve(0);
  } catch {
    return Promise.resolve(0);
  }
  running ??= (async () => {
    const scenes = (await listProjects()).filter((p) => p.sheet && !p.archived);
    let repaired = 0;
    await repairMediaLinks((links) => {
      let all = links;
      for (const p of scenes) {
        const scene = { sheetId: p.sheet!.sheetId, number: p.sheet!.number };
        const fixed = fixStaleBars(all, scene, sortStages(p.flow.stages).map((s) => s.code));
        if (fixed) all = fixed;
      }
      return all;
    });
    for (const p of scenes) {
      if (!p.timeline) continue;
      const scene = { sheetId: p.sheet!.sheetId, number: p.sheet!.number };
      const fixed = fixStaleBars(p.timeline, scene, sortStages(p.flow.stages).map((s) => s.code));
      if (!fixed) continue;
      // Its updatedAt stays: nothing the student did.
      await putProject({ ...p, timeline: fixed });
      repaired += 1;
    }
    window.localStorage.setItem(key, new Date().toISOString());
    return repaired;
  })().finally(() => (running = null));
  return running;
}
