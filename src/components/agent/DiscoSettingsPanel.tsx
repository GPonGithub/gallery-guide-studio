'use client';

/** Disco's settings, for Make → + Disco and for a Disco item in the library (discoLook.ts has what each does). */

import { useEffect, useState, useSyncExternalStore } from 'react';
import { discoRoom, discoTesting, onDiscoTest, setDiscoTest } from '@/lib/agent/disco';
import { measureQuiet, setDiscoMic, useDiscoMic, useDiscoMicLive } from '@/lib/agent/discoMic';
import { listInputs, type Input } from '@/lib/agent/dualMic';
import { readMusic } from '@/lib/agent/musicLevel';
import { buildSummary, DISCO_DEFAULTS, PALETTES, SPREADS, discoValue, parseDisco, type DiscoSettings, type PaletteId, type SpreadId } from '@/lib/agent/discoLook';

const label = 'font-label text-[10px] uppercase tracking-wide text-muted-ink';
const select = 'border border-ink bg-paper px-1.5 py-0.5 font-body text-xs text-ink';

function Slider({
  name,
  hint,
  value,
  min,
  max,
  step,
  shown,
  onChange,
}: {
  name: string;
  hint: string;
  value: number;
  min: number;
  max: number;
  step: number;
  shown: string;
  onChange: (v: number) => void;
}) {
  return (
    <label className="flex items-center gap-2 font-body text-xs text-ink" title={hint}>
      <span className="w-[78px] shrink-0">{name}</span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        aria-label={name}
        className="h-1 min-w-0 flex-1 cursor-pointer accent-ink"
      />
      <span className="w-14 shrink-0 text-right tabular-nums text-muted-ink">{shown}</span>
    </label>
  );
}

/**
 * How loud the music is, as Disco hears it (after the boost and the gate): the dashed line is where it
 * counts as music. Rises at once, falls slowly, so it's readable rather than a flicker.
 */
function MicMeter() {
  const [level, setLevel] = useState(0);
  const [dimmed, setDimmed] = useState(false);
  useEffect(() => {
    let raf = 0;
    let shown = 0;
    const loop = () => {
      const now = readMusic().level;
      shown = now > shown ? now : shown * 0.93;
      setLevel(shown);
      setDimmed(discoRoom().duck < 0.9);
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, []);
  const pct = Math.min(100, Math.round(level * 250));
  return (
    <>
      <div className="relative h-2 min-w-0 flex-1 border border-ink bg-paper" title="Disco hears music when the bar passes the line">
        <div className="h-full bg-ink" style={{ width: `${pct}%` }} />
        {/* disco.ts counts anything above 0.06 as music */}
        <div className="absolute inset-y-0 border-l border-dashed border-muted-ink" style={{ left: '15%' }} />
      </div>
      <span className="w-14 shrink-0 text-right text-[11px] text-muted-ink" title="The lights dip while the chatbot speaks (the “Dim while…” box)">
        {dimmed ? 'dimmed' : ''}
      </span>
    </>
  );
}

/** Disco from the microphone: for the whole studio, not one item. */
function MicSource() {
  const mic = useDiscoMic();
  const live = useDiscoMicLive();
  const [inputs, setInputs] = useState<Input[]>([]);
  useEffect(() => {
    if (mic.on) void listInputs().then(setInputs);
  }, [mic.on]);
  return (
    <div className="flex flex-col gap-1.5 border-t border-ink/30 pt-1.5">
      <label
        className="flex items-center gap-1.5 font-body text-xs text-ink"
        title="Disco follows music heard through a mic in the room, instead of the timeline's sounds. For every Disco item, in this browser."
      >
        <input type="checkbox" checked={mic.on} onChange={(e) => setDiscoMic({ on: e.target.checked })} />
        Follow the microphone (instead of the timeline&rsquo;s music)
      </label>
      {mic.on && (
        <>
          <label className="flex items-center gap-1.5">
            <span className={label}>Mic</span>
            <select className={`${select} min-w-0 flex-1`} value={mic.deviceId} onChange={(e) => setDiscoMic({ deviceId: e.target.value })}>
              <option value="">The computer&rsquo;s default</option>
              {inputs.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.label}
                </option>
              ))}
            </select>
          </label>
          <Slider
            name="Mic boost"
            hint="Turns a quiet room mic up before Disco listens: only if the meter barely moves when the music plays (measure the quiet again after)"
            value={mic.boostDb}
            min={0}
            max={30}
            step={1}
            shown={`+${mic.boostDb} dB`}
            onChange={(boostDb) => setDiscoMic({ boostDb })}
          />
          <Slider
            name="Noise gate"
            hint="Only sound louder than this counts as music — raise it until the meter stays empty when the room is quiet. Measure the quiet sets it for you."
            value={Math.round(mic.gate * 100)}
            min={0}
            max={90}
            step={1}
            shown={`${Math.round(mic.gate * 100)}%`}
            onChange={(v) => setDiscoMic({ gate: v / 100 })}
          />
          <div className="flex items-center gap-2 font-body text-[11px] text-muted-ink">
            <button
              className="shrink-0 border border-ink bg-paper px-1.5 py-0.5 text-xs text-ink disabled:opacity-50"
              disabled={live.state !== 'on' || live.measuring}
              onClick={() => void measureQuiet()}
              title="With no music playing: listens for 3 seconds and sets the noise gate just above the room's noise"
            >
              {live.measuring ? 'Listening… keep quiet' : 'Measure the quiet'}
            </button>
            <span className="italic">No music on: sets the gate just above the room&rsquo;s noise. Again after changing the boost.</span>
          </div>
          <div className="flex items-center gap-2 font-body text-xs text-ink">
            <span className="w-[78px] shrink-0">Hearing</span>
            {live.state === 'on' ? <MicMeter /> : <span className="flex-1 text-muted-ink">{live.state === 'starting' ? 'starting…' : live.problem ?? 'off'}</span>}
          </div>
          {live.state === 'on' && (
            <p className="font-body text-[11px] italic text-muted-ink">
              Listening to {live.device}. The timeline&rsquo;s sounds are ignored while this is on.
            </p>
          )}
        </>
      )}
    </div>
  );
}

export default function DiscoSettingsPanel({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const s = parseDisco(value);
  const set = (change: Partial<DiscoSettings>) => onChange(discoValue({ ...s, ...change }));
  const testing = useSyncExternalStore(onDiscoTest, discoTesting, () => false);
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <label className="flex items-center gap-1.5">
          <span className={label}>Colours</span>
          <select className={select} value={s.palette} onChange={(e) => set({ palette: e.target.value as PaletteId })}>
            {(Object.keys(PALETTES) as PaletteId[]).map((p) => (
              <option key={p} value={p}>
                {PALETTES[p].label}
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-1.5" title={SPREADS[s.spread].hint}>
          <span className={label}>Spread</span>
          <select className={select} value={s.spread} onChange={(e) => set({ spread: e.target.value as SpreadId })}>
            {(Object.keys(SPREADS) as SpreadId[]).map((p) => (
              <option key={p} value={p} title={SPREADS[p].hint}>
                {SPREADS[p].label}
              </option>
            ))}
          </select>
        </label>
      </div>
      {s.palette === 'custom' && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          {s.custom.map((c, i) => (
            <label key={i} className="flex items-center gap-1.5" title={`Colour ${i + 1}: each pulse takes the next colour, 1 → 2 → 3 → 1…`}>
              <span className={label}>{i + 1}</span>
              <input
                type="color"
                value={c}
                onChange={(e) => set({ custom: s.custom.map((x, j) => (j === i ? e.target.value : x)) })}
                aria-label={`Colour ${i + 1}`}
                className="h-6 w-9 cursor-pointer border border-ink bg-paper p-0"
              />
            </label>
          ))}
          <span className="font-body text-[11px] italic text-muted-ink">In order, 1 → 2 → 3 → 1…</span>
        </div>
      )}
      <p className="font-body text-[11px] italic text-muted-ink">{SPREADS[s.spread].hint}.</p>
      <Slider
        name="Intensity"
        hint="How busy: calm (only the stronger beats, one area at a time) to wild (more areas at once)"
        value={s.intensity}
        min={0}
        max={10}
        step={1}
        shown={s.intensity <= 3 ? `calm ${s.intensity}` : s.intensity >= 8 ? `wild ${s.intensity}` : String(s.intensity)}
        onChange={(intensity) => set({ intensity })}
      />
      <Slider
        name="Peak"
        hint="How bright every pulse gets at its height, whatever the beat: 100% is full brightness"
        value={Math.round(s.peak * 100)}
        min={30}
        max={100}
        step={5}
        shown={`${Math.round(s.peak * 100)}%`}
        onChange={(v) => set({ peak: v / 100 })}
      />
      <Slider
        name="Sensitivity"
        hint="How small a beat still sets off a pulse: higher for quiet or soft music, lower for loud music"
        value={s.sensitivity}
        min={0}
        max={10}
        step={1}
        shown={String(s.sensitivity)}
        onChange={(sensitivity) => set({ sensitivity })}
      />
      <Slider
        name="Attack"
        hint="How quickly a pulse comes up: 0 snaps on, higher swells"
        value={s.attack}
        min={0}
        max={400}
        step={10}
        shown={`${s.attack} ms`}
        onChange={(attack) => set({ attack })}
      />
      <Slider
        name="Hold"
        hint="How long a pulse stays at its brightest before it starts to fade: 0 fades straight away"
        value={s.hold}
        min={0}
        max={2000}
        step={50}
        shown={`${(s.hold / 1000).toFixed(2)} s`}
        onChange={(hold) => set({ hold })}
      />
      <Slider
        name="Fade"
        hint="How long a pulse takes to die away: short is punchy, long lingers"
        value={s.fade}
        min={100}
        max={2500}
        step={50}
        shown={`${(s.fade / 1000).toFixed(2)} s`}
        onChange={(fade) => set({ fade })}
      />
      <Slider
        name="Resting glow"
        hint="How bright an area stays between pulses, in its last colour: 0 fades to black"
        value={Math.round(s.floor * 100)}
        min={0}
        max={50}
        step={1}
        shown={`${Math.round(s.floor * 100)}%`}
        onChange={(v) => set({ floor: v / 100 })}
      />
      <Slider
        name="Start with"
        hint="Build-up: how many areas join in when the music starts"
        value={s.buildFrom}
        min={1}
        max={12}
        step={1}
        shown={`${s.buildFrom} area${s.buildFrom === 1 ? '' : 's'}`}
        onChange={(buildFrom) => set({ buildFrom })}
      />
      <Slider
        name="Add one every"
        hint="Build-up: another area joins in every this many seconds while the music plays (off: every area from the start)"
        value={s.buildEvery}
        min={0}
        max={20}
        step={0.5}
        shown={s.buildEvery <= 0 ? 'off' : `${s.buildEvery} s`}
        onChange={(buildEvery) => set({ buildEvery })}
      />
      <p className="font-body text-[11px] italic text-muted-ink">
        {buildSummary(s)}. A new song (after 3 s of quiet) builds up from the start again.
      </p>
      <label className="flex items-center gap-1.5 font-body text-xs text-ink">
        <input type="checkbox" checked={s.duck} onChange={(e) => set({ duck: e.target.checked })} />
        Dim while the chatbot or someone at a mic is talking
      </label>
      <label
        className="flex items-center gap-1.5 font-body text-xs text-ink"
        title="Holds every area showing a Disco item at solid white, 100% — in the studio and in TouchDesigner — to check the projectors' full brightness"
      >
        <input type="checkbox" checked={testing} onChange={(e) => setDiscoTest(e.target.checked)} />
        Full-brightness test (every Disco area solid white, 100%)
      </label>
      <MicSource />
      {value !== discoValue(DISCO_DEFAULTS) && (
        <button className="self-start font-body text-[11px] text-muted-ink underline" onClick={() => onChange(discoValue(DISCO_DEFAULTS))}>
          Back to the defaults
        </button>
      )}
    </div>
  );
}
