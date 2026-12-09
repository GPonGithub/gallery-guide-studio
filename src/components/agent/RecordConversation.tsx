'use client';

import { useEffect, useRef, useState } from 'react';
import { buttonOutline, buttonOutlineCompact, fieldInput, fieldLabel, labelText, toolbarButtonWidth } from '@/lib/styles';
import {
  allowPickedFolder,
  canPickRecordFolder,
  checkRecordFolder,
  hasRecordFolder,
  listMicrophones,
  microphoneStream,
  pickRecordFolder,
  boostedMicrophone,
  MIC_GAIN_MAX_DB,
  MIC_GAIN_MIN_DB,
  setRecordSettings,
  startRecordingNow,
  stopRecordingNow,
  useRecordSettings,
  useRecordStatus,
  type FolderCheck,
  type Microphone,
} from '@/lib/agent/conversationRecorder';

/**
 * The chat toolbar's Record conversation button, and its dialog: where the recordings go (a folder's
 * path pasted in, or a folder chosen), which microphone joins in, and recording on or off. It records
 * from Turn recording on to Turn recording off (conversationRecorder.ts).
 */
export function RecordConversation() {
  const settings = useRecordSettings();
  const status = useRecordStatus();
  const [open, setOpen] = useState(false);
  const recording = status.state === 'recording';
  return (
    <>
      <button
        // While recording, a click stops it and saves it (no dialog); otherwise it opens the dialog.
        onClick={() => (recording ? stopRecordingNow() : setOpen(true))}
        aria-pressed={settings.on}
        aria-haspopup={recording ? undefined : 'dialog'}
        data-record-conversation={recording ? 'recording' : settings.on ? 'on' : 'off'}
        className={`inline-flex h-10 items-center gap-1.5 ${toolbarButtonWidth} ${buttonOutlineCompact} ${recording ? 'record-flash' : settings.on ? 'bg-ink text-paper hover:bg-paper hover:text-ink' : ''}`}
        title={
          recording
            ? 'Recording now — click to stop and save it'
            : 'Record the chatbot’s voice, the studio’s sounds and a microphone as a sound file — click to set up and start'
        }
      >
        <span
          className={`h-2.5 w-2.5 shrink-0 rounded-full ${recording ? 'bg-current' : settings.on ? 'bg-[#dc2626]' : 'border border-current'}`}
          aria-hidden="true"
        />
        {recording ? 'Recording' : 'Record conversation'}
      </button>
      {open && <RecordDialog onClose={() => setOpen(false)} />}
    </>
  );
}

function RecordDialog({ onClose }: { onClose: () => void }) {
  const settings = useRecordSettings();
  const status = useRecordStatus();
  const [path, setPath] = useState(settings.folder);
  const [check, setCheck] = useState<FolderCheck | null>(null);
  const [checking, setChecking] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [mics, setMics] = useState<Microphone[] | null>(null);
  const meter = useRef<HTMLSpanElement>(null);
  const meterRight = useRef<HTMLSpanElement>(null);
  const meterGain = useRef<GainNode | null>(null);
  const gainDb = settings.micGainDb;

  // This computer's microphones, by name.
  useEffect(() => {
    let gone = false;
    void listMicrophones()
      .then((list) => {
        if (!gone) setMics(list);
      })
      .catch(() => {
        if (!gone) setMics([]);
      });
    return () => {
      gone = true;
    };
  }, []);

  // The chosen microphone's level, live, while the dialog is open: proof it's the right one, and working.
  useEffect(() => {
    if (settings.micId === 'none') return;
    let gone = false;
    let stream: MediaStream | null = null;
    let ctx: AudioContext | null = null;
    let frame = 0;
    void microphoneStream(settings.micId, true)
      .then((mic) => {
        if (gone) {
          mic.getTracks().forEach((t) => t.stop());
          return;
        }
        stream = mic;
        ctx = new AudioContext();
        // As it will be recorded (after the gain), a bar for each side (a one-channel microphone moves both the same).
        const { out, gain } = boostedMicrophone(ctx, mic, gainDb);
        meterGain.current = gain;
        const sides = ctx.createChannelSplitter(2);
        out.connect(sides);
        const bars = [meter, meterRight].map((bar, ch) => {
          const analyser = ctx!.createAnalyser();
          analyser.fftSize = 1024;
          sides.connect(analyser, ch);
          return { bar, analyser, data: new Float32Array(analyser.fftSize) };
        });
        const tick = () => {
          for (const { bar, analyser, data } of bars) {
            analyser.getFloatTimeDomainData(data);
            let peak = 0;
            for (const v of data) peak = Math.max(peak, Math.abs(v));
            if (bar.current) bar.current.style.width = `${Math.min(100, Math.round(Math.sqrt(peak) * 100))}%`;
          }
          frame = requestAnimationFrame(tick);
        };
        tick();
      })
      .catch(() => {
        if (!gone) setNote('That microphone didn’t answer — check it’s plugged in and allowed for this page.');
      });
    return () => {
      gone = true;
      meterGain.current = null;
      cancelAnimationFrame(frame);
      stream?.getTracks().forEach((t) => t.stop());
      void ctx?.close().catch(() => undefined);
    };
    // The gain is set when the microphone opens; the effect below moves it after that.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings.micId]);
  // The gain slider moves the meters at once.
  useEffect(() => {
    const g = meterGain.current;
    if (g) g.gain.setTargetAtTime(10 ** (gainDb / 20), g.context.currentTime, 0.02);
  }, [gainDb]);

  // The pasted path: checked on this computer, and kept if the folder is there.
  const applyPath = async () => {
    const wanted = path.trim();
    if (!wanted) {
      setRecordSettings({ folder: '' });
      setCheck(null);
      return;
    }
    setChecking(true);
    const result = await checkRecordFolder(wanted);
    setChecking(false);
    setCheck(result);
    if (result.ok && result.folder) {
      setPath(result.folder);
      setRecordSettings({ folder: result.folder, pickedName: '' });
    }
  };
  const choose = async () => {
    setNote(null);
    try {
      const name = await pickRecordFolder();
      if (name) {
        setPath('');
        setCheck(null);
      }
    } catch (err) {
      setNote(err instanceof Error ? err.message : 'The folder couldn’t be opened.');
    }
  };
  const turnOn = async () => {
    // A picked folder's permission is renewed here, from this click, so the recording can be saved later.
    if (!settings.folder && settings.pickedName && !(await allowPickedFolder())) {
      setNote('The browser wasn’t allowed to save in that folder — choose it again.');
      return;
    }
    startRecordingNow();
  };

  const ready = hasRecordFolder(settings);
  const where = settings.folder || (settings.pickedName ? `${settings.pickedName} (chosen folder)` : '');
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink/60 p-4" role="dialog" aria-modal="true" aria-label="Record conversation">
      <div className="flex max-h-full w-full max-w-lg flex-col gap-4 overflow-y-auto border-2 border-ink bg-paper p-6">
        <div className="flex items-center justify-between border-b-2 border-ink pb-3">
          <h2 className="font-display text-xl tracking-tight text-ink">Record conversation</h2>
          <button onClick={onClose} className="text-xl leading-none text-ink transition-colors duration-100 hover:text-muted-ink" aria-label="Close">
            ×
          </button>
        </div>
        <p className="font-body text-sm italic text-muted-ink">
          Each recording is saved as two MP3s, &ldquo;&hellip; - Left&rdquo; and &ldquo;&hellip; - Right&rdquo;: the chatbot&rsquo;s voice, every
          sound the studio plays (timeline sounds, video sound, music) and the microphone, mixed together. It starts when you click Turn recording on and stops, and is saved, when
          you click Turn recording off.
        </p>

        <div className="flex flex-col gap-1.5">
          <label className={`flex flex-col gap-1.5 ${fieldLabel}`}>
            Folder for the recordings (paste its path)
            <input
              type="text"
              value={path}
              onChange={(e) => {
                setPath(e.target.value);
                setCheck(null);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void applyPath();
              }}
              placeholder="/Users/you/Documents/Conversation recordings"
              spellCheck={false}
              autoComplete="off"
              className={fieldInput}
            />
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <button onClick={() => void applyPath()} disabled={checking || path.trim() === settings.folder} className={buttonOutline}>
              {checking ? 'Checking…' : 'Use this folder'}
            </button>
            {canPickRecordFolder() && (
              <button onClick={() => void choose()} className={buttonOutline} title="Pick the folder in a Finder window instead of pasting its path">
                Choose folder…
              </button>
            )}
          </div>
          {check && !check.ok && <p className="border-l-4 border-[#b91c1c] pl-2 font-body text-sm text-ink">{check.error}</p>}
          <p className="font-body text-sm text-ink" data-record-folder>
            {where ? (
              <>
                Saving in: <b className="break-all">{where}</b>
              </>
            ) : (
              <span className="italic text-muted-ink">
                No folder yet. In Finder, right-click the folder, hold Option and choose Copy as Pathname, then paste it here.
              </span>
            )}
          </p>
        </div>

        <div className="flex flex-col gap-1.5">
          <label className={`flex flex-col gap-1.5 ${fieldLabel}`}>
            Microphone
            <select value={settings.micId} onChange={(e) => setRecordSettings({ micId: e.target.value })} className={fieldInput}>
              <option value="">This computer&rsquo;s default input</option>
              {(mics ?? []).map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
              {/* One chosen before that isn't plugged in now stays listed, so it isn't lost. */}
              {settings.micId && settings.micId !== 'none' && mics && !mics.some((m) => m.id === settings.micId) && (
                <option value={settings.micId}>The microphone chosen before (not found now)</option>
              )}
              <option value="none">No microphone</option>
            </select>
          </label>
          {settings.micId !== 'none' && (
            <div className="flex flex-col gap-1">
              {(
                [
                  ['L', 'Left', meter],
                  ['R', 'Right', meterRight],
                ] as const
              ).map(([letter, side, ref]) => (
                <div key={letter} className="flex items-center gap-2">
                  <span className="w-3 font-body text-xs font-bold text-ink" aria-hidden="true">
                    {letter}
                  </span>
                  <span className="h-2 flex-1 border border-ink bg-paper" role="img" aria-label={`Microphone level, ${side.toLowerCase()} side`}>
                    <span ref={ref} className="block h-full w-0 bg-[#15803d]" />
                  </span>
                </div>
              ))}
              <span className="font-body text-xs text-muted-ink">
                Speak into each microphone: only its own bar should move. Loud speech should reach about three quarters.
              </span>
            </div>
          )}
          {settings.micId !== 'none' && (
            <label className={`flex flex-col gap-1.5 ${fieldLabel}`}>
              <span className="flex items-center justify-between">
                Microphone gain
                <span className="font-body text-sm normal-case tracking-normal text-ink" data-record-mic-gain>
                  {gainDb > 0 ? '+' : ''}
                  {gainDb} dB
                </span>
              </span>
              <span className="flex items-center gap-2">
                <input
                  type="range"
                  min={MIC_GAIN_MIN_DB}
                  max={MIC_GAIN_MAX_DB}
                  step={1}
                  value={gainDb}
                  onChange={(e) => setRecordSettings({ micGainDb: Number(e.target.value) })}
                  className="flex-1 accent-[#15803d]"
                  aria-label="Microphone gain in decibels"
                />
                <button
                  type="button"
                  onClick={() => setRecordSettings({ micGainDb: 0 })}
                  disabled={gainDb === 0}
                  className={buttonOutlineCompact}
                  title="Back to the microphone as it comes in (0 dB)"
                >
                  Reset
                </button>
              </span>
              <span className="font-body text-xs normal-case italic tracking-normal text-muted-ink">
                Raises (or lowers) only the microphone, in both files, and works while recording. A limiter stops the loudest
                moments from distorting.
              </span>
            </label>
          )}
          <p className="font-body text-xs italic text-muted-ink">
            A microphone in the room also hears the room&rsquo;s speakers, so the voice and sounds are in the recording
            twice, slightly apart. Keep it close to the people talking.
          </p>
        </div>

        {note && <p className="border-l-4 border-[#b91c1c] pl-2 font-body text-sm text-ink">{note}</p>}
        {status.state === 'recording' && (
          <p className="font-body text-sm text-ink">
            <span className="mr-1.5 inline-block h-2.5 w-2.5 animate-pulse rounded-full bg-[#dc2626]" aria-hidden="true" />
            Recording now{status.mic === 'on' ? ', with the microphone' : status.mic === 'off' ? ', without a microphone' : ' (the microphone hasn’t joined)'}.
          </p>
        )}
        {status.state === 'saving' && <p className="font-body text-sm text-ink">Saving the last recording…</p>}
        {status.state === 'saved' && (
          <p className="font-body text-sm text-ink">
            Last recording saved: <b className="break-all">{status.where}</b>
            {status.note ? ` — ${status.note}` : ''}
          </p>
        )}
        {status.state === 'error' && <p className="border-l-4 border-[#b91c1c] pl-2 font-body text-sm text-ink">{status.message}</p>}

        <div className="flex flex-wrap items-center justify-between gap-2 border-t-2 border-ink pt-3">
          {settings.on ? (
            <button onClick={stopRecordingNow} className={buttonOutline}>
              Turn recording off
            </button>
          ) : (
            <button
              onClick={() => void turnOn()}
              disabled={!ready}
              className={`border-2 border-[#15803d] bg-[#15803d] px-4 py-2 ${labelText} text-white transition-colors duration-100 hover:border-[#166534] hover:bg-[#166534] disabled:cursor-not-allowed disabled:border-hair disabled:bg-hair disabled:text-muted-ink`}
              title={ready ? 'Start recording now' : 'Give it a folder first'}
            >
              Turn recording on
            </button>
          )}
          <span className="font-body text-sm text-ink">
            {settings.on ? 'Recording now. Turn it off to stop and save.' : 'Recording is off.'}
          </span>
          <button onClick={onClose} className={buttonOutline}>
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
