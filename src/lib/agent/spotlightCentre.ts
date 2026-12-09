'use client';

/**
 * How bright the spotlight's white centre is (its bar's "Centre white" slider, MediaTimeline.tsx): 0 to
 * 100, or null for the style's own (the circle 100, the ring 0). Kept here by the spotlight's item id, so
 * the room drawing's circle follows it live; and sent to the app's server (/api/spotlight-centre), where
 * TouchDesigner's spotlight page (/spotlight/show) reads it — so the wall follows the slider as it moves,
 * without the page starting over.
 */

const values = new Map<string, number | null>();
const listeners = new Set<() => void>();
const pending = new Map<string, number | null>();
let timer: ReturnType<typeof setTimeout> | null = null;

/**
 * Whose centre: the spotlight item in one area ("M-002@12"). Each ring has its own (2026-12-03): the same
 * ring item on three areas is three rings, each with its own slider. A ring placed across several areas is
 * one ring: its bars are saved together (MediaTimeline's BarCentre), so its areas agree. No area (the
 * library's picture): the item alone, which shows the style's own.
 */
export const centreKey = (assetId: string, area?: number | null) => (area == null ? assetId : `${assetId}@${area}`);

/** 0 to 100, or null: the style's own. */
export const clampCentre = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(100, Math.round(v))) : null;

/** A spotlight's centre as last set here (null: the style's own) — `id` is its centreKey. */
export const spotlightCentre = (id: string): number | null => values.get(id) ?? null;

export function onSpotlightCentre(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Sets a spotlight's centre (0 to 100, or null), here and for TouchDesigner. Sent at most every 60 ms. */
export function publishSpotlightCentre(id: string, centre: number | null | undefined) {
  const v = clampCentre(centre);
  if (values.get(id) !== v || !values.has(id)) {
    values.set(id, v);
    listeners.forEach((l) => l());
  }
  pending.set(id, v);
  if (!timer) timer = setTimeout(flush, 60);
}

function flush() {
  timer = null;
  if (pending.size === 0) return;
  const batch = Object.fromEntries(pending);
  pending.clear();
  void fetch('/api/spotlight-centre', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(batch),
  }).catch(() => undefined);
}
