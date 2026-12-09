'use client';

/**
 * Disco, drawn: one area as a solid colour pulsing with the music (discoLook.ts has the look). Where the
 * pulses come from is the `feed`: the studio's engine (disco.ts) for its room drawing, TouchDesigner's
 * receiver for the page in each area (/disco/show), or pretend beats for the previews (demoFeed).
 * Each frame is drawn straight onto the element — no React render per frame.
 */

import { useEffect, useMemo, useRef } from 'react';
import {
  brightnessAt,
  demoHits,
  parseDisco,
  startPulse,
  type AreaPulse,
  type DiscoHit,
  type DiscoRoom,
  type DiscoSettings,
} from '@/lib/agent/discoLook';

/**
 * Something that tells an area about the room and each beat's pulses — and, from TouchDesigner, each
 * item's settings as the studio has them now (`looks`); returns how to stop listening.
 */
export type DiscoFeed = (l: {
  room: (r: DiscoRoom) => void;
  hits: (h: DiscoHit[]) => void;
  looks?: (looks: { s: string; areas: number[] }[]) => void;
}) => () => void;

/** Pretend music for a preview: a beat every half second for `areas`, the music always on. */
export function demoFeed(settings: DiscoSettings, areas: number[]): DiscoFeed {
  return (l) => {
    l.room({ playing: true, duck: 1 });
    const last = new Map<number, string>();
    const seq = { n: 0 };
    let beat = 0;
    const t = setInterval(() => l.hits(demoHits(settings, areas, beat++, last, seq)), 500);
    return () => clearInterval(t);
  };
}

/** One area of Disco: `area` is which pulses are its own; `value` is the item's settings. */
export function DiscoCell({ area, value, feed, className }: { area: number; value: string | undefined; feed: DiscoFeed; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    // From `value`, until the studio says otherwise (its library changed while this area was showing).
    let settings: DiscoSettings = parseDisco(value);
    let settingsFrom = value ?? '';
    let pulse: AreaPulse | null = null;
    let room: DiscoRoom = { playing: false, duck: 1 };
    let playing = 0; // eased: the floor fades in as the music starts and out as it stops
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const stop = feed({
      room: (r) => (room = r),
      looks: (ls) => {
        const mine = ls.find((x) => x.areas.includes(area));
        if (mine && mine.s !== settingsFrom) {
          settingsFrom = mine.s;
          settings = parseDisco(mine.s);
        }
      },
      hits: (hits) => {
        for (const h of hits) {
          if (h.area !== area) continue;
          const t = setTimeout(() => {
            timers.delete(t);
            pulse = startPulse(pulse, h, settings, performance.now(), playing);
          }, h.delay);
          timers.add(t);
        }
      },
    });
    let last = performance.now();
    let raf = 0;
    const frame = (now: number) => {
      const dt = Math.max(0, now - last);
      last = now;
      playing += ((room.playing ? 1 : 0) - playing) * Math.min(1, dt / 600);
      if (room.test) {
        // The full-brightness test: solid white at 100%, nothing dimming it.
        el.style.backgroundColor = '#fff';
        el.style.opacity = '1';
      } else {
        const b = brightnessAt(pulse, settings, now, playing) * (settings.duck ? room.duck : 1);
        el.style.backgroundColor = pulse?.color ?? '#000';
        el.style.opacity = b.toFixed(3);
      }
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      timers.forEach(clearTimeout);
      stop();
    };
  }, [area, feed, value]);
  return (
    <div className={className} style={{ width: '100%', height: '100%', background: '#000' }}>
      <div ref={ref} style={{ width: '100%', height: '100%', opacity: 0 }} />
    </div>
  );
}

/**
 * A preview of a Disco item's settings: three areas side by side (zones 1, 2 and 3) pulsing to pretend
 * beats — for the Make panel and the library, before any music plays.
 */
export function DiscoPreview({ value, cells = 3 }: { value: string | undefined; cells?: number }) {
  const areas = useMemo(() => Array.from({ length: cells }, (_, i) => i + 1), [cells]);
  // The cells share one feed, so each beat is made once and every cell hears it.
  const feed = useMemo(() => multicast(demoFeed(parseDisco(value), areas)), [value, areas]);
  return (
    <span className="flex h-full w-full gap-[3px] bg-black p-[3px]">
      {areas.map((a) => (
        <span key={a} className="block h-full flex-1">
          <DiscoCell area={a} value={value} feed={feed} />
        </span>
      ))}
    </span>
  );
}

/** One feed shared by several cells: started when the first listens, stopped when the last leaves. */
export function multicast(feed: DiscoFeed): DiscoFeed {
  const ls = new Set<Parameters<DiscoFeed>[0]>();
  let stop: (() => void) | null = null;
  let room: DiscoRoom = { playing: false, duck: 1 };
  return (l) => {
    ls.add(l);
    l.room(room);
    stop ??= feed({
      room: (r) => {
        room = r;
        ls.forEach((x) => x.room(r));
      },
      looks: (k) => ls.forEach((x) => x.looks?.(k)),
      hits: (h) => ls.forEach((x) => x.hits(h)),
    });
    return () => {
      ls.delete(l);
      if (!ls.size && stop) {
        stop();
        stop = null;
      }
    };
  };
}
