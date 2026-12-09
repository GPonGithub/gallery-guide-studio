'use client';

import { useEffect, useRef } from 'react';
import { onSpotlightCentre, spotlightCentre } from '@/lib/agent/spotlightCentre';

/**
 * The spotlight: Scene 0's circle, in the chatbot orb's style (AiCharacterOrb) — a solid white centre
 * that lights whoever stands in it, with ribbons of coloured energy (the orb's pink, cyan, blue and
 * violet) rippling round its edge, rings of light pulsing out from it, and a soft halo.
 *
 * Two styles (the item's value): the circle (''), and the ring ('ring', 2026-11-29) — dark in the centre,
 * only the ring of coloured energy round its edge, with the rings of light pulsing out from it.
 *
 * The white centre's brightness (its bar's "Centre white" slider, 0–100%) is the item's own: the circle's
 * is 100% and the ring's 0% unless set. `id` follows it live — in the studio from spotlightCentre.ts, and on
 * TouchDesigner's page (`fromServer`) from the app's server, asked a few times a second.
 *
 * It fills the box it's given: drawn in a -1…1 square stretched to the box, so in a box that isn't square
 * it's an ellipse. TouchDesigner shows it from /spotlight/show (a 16:9 page) stretched onto the circle's
 * square on the room drawing, so it lands round on the walls; the drawing draws the same thing.
 */

const COLORS = ['#ff3fa4', '#36d6ff', '#5a5cff', '#b44dff'];
/** The white centre's radius, in the box's half-size (the rest is for the energy round it). */
const CORE = 0.6;
/** Seconds between the rings pulsing out. */
const PULSE = 2.4;

function rgba(hex: string, a: number) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${Math.max(0, Math.min(1, a))})`;
}

/** The spotlight's style, from its item's value: 'ring' is the ring; anything else the circle. */
export const isRingSpotlight = (value?: string) => value === 'ring';

export function SpotlightCircle({ ring = false, id, fromServer = false }: { ring?: boolean; id?: string; fromServer?: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  // The centre's brightness, 0 to 1, or null for the style's own (read by every frame).
  const centre = useRef<number | null>(null);

  useEffect(() => {
    if (!id) return;
    if (!fromServer) {
      const read = () => {
        const v = spotlightCentre(id);
        centre.current = v == null ? null : v / 100;
      };
      read();
      return onSpotlightCentre(read);
    }
    let gone = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ask = async () => {
      try {
        const res = await fetch(`/api/spotlight-centre?id=${encodeURIComponent(id)}`, { cache: 'no-store' });
        const { centre: v } = (await res.json()) as { centre: number | null };
        centre.current = typeof v === 'number' ? v / 100 : null;
      } catch {
        // The app's server is away: it keeps what it had.
      }
      if (!gone) timer = setTimeout(ask, 250);
    };
    void ask();
    return () => {
      gone = true;
      clearTimeout(timer);
    };
  }, [id, fromServer]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    // The energy is drawn here first, at half size, then laid on blurred (a glow) and soft.
    const off = document.createElement('canvas');
    const octx = off.getContext('2d');
    // The blurs are made small (an eighth and a quarter of the size) and stretched back up: a blur over
    // the whole picture every frame was too slow for TouchDesigner's page, so frames were dropped and the
    // spotlight jittered as it faded in (2026-12-08). Blurred first, it stretches up just as smooth.
    const glow = document.createElement('canvas');
    const gctx = glow.getContext('2d');
    const soft = document.createElement('canvas');
    const sctx = soft.getContext('2d');
    if (!ctx || !octx || !gctx || !sctx) return;
    const GLOW_SCALE = 1 / 8;
    const SOFT_SCALE = 1 / 4;

    const fit = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      const r = canvas.getBoundingClientRect();
      const w = Math.max(1, Math.round(r.width * dpr));
      const h = Math.max(1, Math.round(r.height * dpr));
      // Only when the size really changed: setting it clears the picture (a black frame).
      if (canvas.width === w && canvas.height === h) return;
      canvas.width = w;
      canvas.height = h;
      off.width = Math.max(1, Math.round(w / 2));
      off.height = Math.max(1, Math.round(h / 2));
      glow.width = Math.max(1, Math.round(w * GLOW_SCALE));
      glow.height = Math.max(1, Math.round(h * GLOW_SCALE));
      soft.width = Math.max(1, Math.round(w * SOFT_SCALE));
      soft.height = Math.max(1, Math.round(h * SOFT_SCALE));
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(canvas);

    const start = performance.now();
    let raf = 0;
    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      const W = canvas.width;
      const H = canvas.height;
      if (W < 8 || H < 8) return;
      // (The first frame's time can be a moment before `start`: never below 0.)
      const t = Math.max(0, now - start) / 1000;
      // Breathes slowly, as the orb does when it's quiet.
      const R = CORE * (1 + 0.018 * Math.sin(t * 1.3));
      // How strong the energy is now: a swell as each ring leaves the edge — a smooth wave (no step when
      // a ring starts), so the loop has no seam.
      const beat = Math.pow(0.5 + 0.5 * Math.cos(2 * Math.PI * (t / PULSE)), 3);

      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalCompositeOperation = 'source-over';
      ctx.filter = 'none';
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, W, H);

      // --- the energy, in the -1…1 square ---
      const ow = off.width;
      const oh = off.height;
      octx.setTransform(1, 0, 0, 1, 0, 0);
      octx.globalCompositeOperation = 'source-over';
      octx.clearRect(0, 0, ow, oh);
      octx.setTransform(ow / 2, 0, 0, oh / 2, ow / 2, oh / 2);
      octx.globalCompositeOperation = 'lighter';

      // The halo round the circle. (The ring keeps its centre dark: its halo starts at the edge, and a
      // faint glow just inside it, so the ring reads as light on both sides.)
      const halo = ring ? octx.createRadialGradient(0, 0, 0, 0, 0, 1) : octx.createRadialGradient(0, 0, R * 0.9, 0, 0, 1);
      if (ring) {
        halo.addColorStop(0, rgba(COLORS[2], 0));
        halo.addColorStop(R * 0.78, rgba(COLORS[2], 0));
        halo.addColorStop(R * 0.98, rgba(COLORS[1], 0.3 + 0.15 * beat));
        halo.addColorStop(Math.min(0.99, R * 1.25), rgba(COLORS[3], 0.12 + 0.08 * beat));
        halo.addColorStop(1, rgba(COLORS[2], 0));
      } else {
        halo.addColorStop(0, rgba(COLORS[1], 0.28 + 0.15 * beat));
        halo.addColorStop(0.4, rgba(COLORS[3], 0.12 + 0.08 * beat));
        halo.addColorStop(1, rgba(COLORS[2], 0));
      }
      octx.fillStyle = halo;
      octx.fillRect(-1, -1, 2, 2);

      // Ribbons of energy rippling round the edge, each its own colour, speed and ripple.
      for (let i = 0; i < COLORS.length; i++) {
        const amp = 0.028 + 0.02 * i * 0.5 + 0.03 * beat;
        const reach = R * (1.02 + 0.045 * i);
        octx.beginPath();
        const steps = 160;
        for (let k = 0; k <= steps; k++) {
          const th = (k / steps) * Math.PI * 2;
          const r =
            reach +
            amp * Math.sin((3 + i) * th + t * (1.1 + 0.35 * i) * (i % 2 ? -1 : 1) + i * 1.7) +
            amp * 0.6 * Math.sin((7 + 2 * i) * th - t * (1.8 + 0.4 * i) + i * 2.3);
          const x = Math.cos(th) * r;
          const y = Math.sin(th) * r;
          if (k === 0) octx.moveTo(x, y);
          else octx.lineTo(x, y);
        }
        octx.closePath();
        octx.strokeStyle = rgba(COLORS[i], 0.6 + 0.3 * beat);
        octx.lineWidth = 0.03 + 0.014 * beat;
        octx.stroke();
      }

      // Rings pulsing out from the edge, fading as they go.
      for (let k = 0; k < 3; k++) {
        const age = t / PULSE + k / 3;
        const p = age % 1;
        const r = R * 1.04 + p * (0.98 - R * 1.04);
        // Eased in as it leaves the edge and out as it goes, so it's invisible when it starts over.
        const fade = Math.pow(1 - p, 2) * Math.min(1, p * 6);
        octx.beginPath();
        const steps = 120;
        for (let s = 0; s <= steps; s++) {
          const th = (s / steps) * Math.PI * 2;
          const rr = r + 0.012 * Math.sin(6 * th + t * 2 + k * 2.1);
          const x = Math.cos(th) * rr;
          const y = Math.sin(th) * rr;
          if (s === 0) octx.moveTo(x, y);
          else octx.lineTo(x, y);
        }
        octx.closePath();
        // Each ring keeps its colour for its whole journey (it changes only while the ring is invisible).
        octx.strokeStyle = rgba(COLORS[(((k + Math.floor(age)) % COLORS.length) + COLORS.length) % COLORS.length], 0.7 * fade);
        octx.lineWidth = 0.008 + 0.03 * fade;
        octx.stroke();
      }

      // Laid on soft: a wide blur for the glow, then a lighter one so the waves still read as lines of light.
      // Each blur is made on its small canvas (the same blur, in its smaller pixels) and stretched up.
      const size = Math.min(W, H);
      const blurred = (c: CanvasRenderingContext2D, scale: number, px: number) => {
        c.setTransform(1, 0, 0, 1, 0, 0);
        c.globalCompositeOperation = 'source-over';
        c.filter = 'none';
        c.clearRect(0, 0, c.canvas.width, c.canvas.height);
        c.filter = `blur(${Math.max(0.5, px * scale)}px)`;
        c.drawImage(off, 0, 0, c.canvas.width, c.canvas.height);
        c.filter = 'none';
      };
      blurred(gctx, GLOW_SCALE, Math.max(3, size * 0.045));
      blurred(sctx, SOFT_SCALE, Math.max(2, size * 0.014));
      ctx.globalCompositeOperation = 'lighter';
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(glow, 0, 0, W, H);
      ctx.globalAlpha = 0.85;
      ctx.drawImage(soft, 0, 0, W, H);
      ctx.globalAlpha = 1;

      // --- the white centre, over the energy's inner edge, as bright as its slider says (unset: the circle
      // is solid white, the ring dark) ---
      const white = centre.current ?? (ring ? 0 : 1);
      if (white <= 0) return;
      ctx.globalCompositeOperation = 'source-over';
      ctx.setTransform(W / 2, 0, 0, H / 2, W / 2, H / 2);
      const core = ctx.createRadialGradient(0, 0, 0, 0, 0, R * 1.06);
      core.addColorStop(0, `rgba(255, 255, 255, ${white})`);
      core.addColorStop(0.86, `rgba(255, 255, 255, ${white})`);
      // Just inside the edge, a breath of the orb's cyan before it gives way to the energy.
      core.addColorStop(0.93, `rgba(225, 248, 255, ${0.95 * white})`);
      core.addColorStop(1, 'rgba(255, 255, 255, 0)');
      ctx.fillStyle = core;
      ctx.beginPath();
      ctx.arc(0, 0, R * 1.06, 0, Math.PI * 2);
      ctx.fill();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
    };
    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, [ring]);

  return <canvas ref={canvasRef} style={{ display: 'block', width: '100%', height: '100%', background: '#000' }} />;
}
