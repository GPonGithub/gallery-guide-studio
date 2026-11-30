'use client';

import { useEffect, useRef } from 'react';

/**
 * The spotlight: Scene 0's circle, in the chatbot orb's style (AiCharacterOrb) — a solid white centre
 * that lights whoever stands in it, with ribbons of coloured energy (the orb's pink, cyan, blue and
 * violet) rippling round its edge, rings of light pulsing out from it, and a soft halo.
 *
 * Two styles (the item's value): the circle (''), and the ring ('ring', 2026-11-29) — dark in the centre,
 * only the ring of coloured energy round its edge, with the rings of light pulsing out from it.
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

export function SpotlightCircle({ ring = false }: { ring?: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    // The energy is drawn here first, at half size, then laid on blurred (a glow) and sharp.
    const off = document.createElement('canvas');
    const octx = off.getContext('2d');
    if (!ctx || !octx) return;

    const fit = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      const r = canvas.getBoundingClientRect();
      canvas.width = Math.max(1, Math.round(r.width * dpr));
      canvas.height = Math.max(1, Math.round(r.height * dpr));
      off.width = Math.max(1, Math.round(canvas.width / 2));
      off.height = Math.max(1, Math.round(canvas.height / 2));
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
      ctx.globalCompositeOperation = 'lighter';
      const size = Math.min(W, H);
      ctx.filter = `blur(${Math.max(3, size * 0.045)}px)`;
      ctx.drawImage(off, 0, 0, W, H);
      ctx.filter = `blur(${Math.max(2, size * 0.014)}px)`;
      ctx.globalAlpha = 0.85;
      ctx.drawImage(off, 0, 0, W, H);
      ctx.globalAlpha = 1;
      ctx.filter = 'none';

      // --- the white centre, over the energy's inner edge (the ring has none: its centre stays dark) ---
      if (ring) return;
      ctx.globalCompositeOperation = 'source-over';
      ctx.setTransform(W / 2, 0, 0, H / 2, W / 2, H / 2);
      const core = ctx.createRadialGradient(0, 0, 0, 0, 0, R * 1.06);
      core.addColorStop(0, '#fff');
      core.addColorStop(0.86, '#fff');
      // Just inside the edge, a breath of the orb's cyan before it gives way to the energy.
      core.addColorStop(0.93, `rgba(225, 248, 255, ${0.95})`);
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
