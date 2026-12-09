/**
 * RULE (2026-12-08): two bars on the same track never overlap. Dragging can't put one on another (see
 * MediaTimeline), and whatever else changes the bars (a refresh moving them with their stages, undo, a
 * saved timeline put back, media copied from another scene, a new bar with nowhere free) is checked here:
 * a bar on top of another moves to a free track of its own kind (the same area's other tracks; the same
 * zone's other sound tracks), or else is shortened to the longest free run of its stages. A bar with no
 * free stage anywhere it could go is removed: it could only ever sit hidden under another.
 *
 * Bars keep their order: the first in the list stays where it is, the later one gives way.
 */
import { barsOf, type MediaLink, type TimelineBar } from './mediaFolder';

type Track = TimelineBar['track'];
type Taken = { track: Track; from: number; to: number }[];

const freeRuns = (taken: Taken, track: Track, from: number, to: number): [number, number][] => {
  const runs: [number, number][] = [];
  let start = -1;
  for (let i = from; i <= to; i++) {
    const busy = taken.some((t) => t.track === track && t.from <= i && i <= t.to);
    if (!busy && start < 0) start = i;
    if (busy && start >= 0) {
      runs.push([start, i - 1]);
      start = -1;
    }
  }
  if (start >= 0) runs.push([start, to]);
  return runs;
};

/**
 * A scene's bars with every overlap on a track taken apart; null if none overlapped. `codes`: the scene's
 * stages in timeline order — a bar on a code not among them can't be placed, so nothing is changed then.
 * `family(track)`: the tracks a bar on it may move to, its own first.
 */
export function separateBars(
  links: MediaLink[],
  scene: { sheetId: string; number: string },
  codes: string[],
  family: (track: Track) => Track[],
): MediaLink[] | null {
  if (codes.length === 0) return null;
  const here = (l: MediaLink) => l.sheetId === scene.sheetId && l.sceneNumber === scene.number;
  const ours = links.filter(here);
  if (ours.some((l) => barsOf(l).some((b) => !codes.includes(b.from) || !codes.includes(b.to)))) return null;
  const taken: Taken = [];
  let changed = false;
  const place = (b: TimelineBar): TimelineBar | null => {
    const from = codes.indexOf(b.from);
    const to = Math.max(from, codes.indexOf(b.to));
    const tracks = family(b.track);
    // Its own stages on its own track, then on another of its kind.
    for (const track of tracks)
      if (freeRuns(taken, track, from, to).some(([a, z]) => a === from && z === to)) {
        taken.push({ track, from, to });
        if (track === b.track) return b;
        changed = true;
        return { ...b, track };
      }
    // Shorter: the longest free run of its stages, its own track first.
    let best: { track: Track; a: number; z: number } | null = null;
    for (const track of tracks)
      for (const [a, z] of freeRuns(taken, track, from, to))
        if (!best || z - a > best.z - best.a) best = { track, a, z };
    changed = true;
    if (!best) return null;
    taken.push({ track: best.track, from: best.a, to: best.z });
    return { ...b, track: best.track, from: codes[best.a], to: codes[best.z] };
  };
  const next = links.flatMap((l): MediaLink[] => {
    if (!here(l) || !l.bar) return [l];
    const kept = barsOf(l)
      .map(place)
      .filter((b): b is TimelineBar => b !== null);
    if (kept.length === 0) return [];
    const [bar, ...copies] = kept;
    return [{ ...l, bar, ...((l.copies || copies.length > 0) && { copies }) }];
  });
  return changed ? next : null;
}

/** Whether a bar from `from` to `to` (stage positions) on `track` would sit on any of `others`. */
export const wouldOverlap = (others: Taken, track: Track, from: number, to: number) =>
  others.some((o) => o.track === track && o.from <= to && from <= o.to);
