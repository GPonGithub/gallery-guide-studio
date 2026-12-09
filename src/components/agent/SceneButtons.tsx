'use client';

import { currentTeam, type Team } from '@/lib/team';

/**
 * Scenes drawn crossed out on the buttons, per team (by the sheet's scene number). Only a picture: the
 * button still opens the scene, and the scene still runs as before.
 */
const CROSSED_OUT: Partial<Record<Team, string[]>> = { ED: ['4', '7'] };

/**
 * A row of numbered buttons, one per scene from the sheet — in sections 3–6
 * of the Design Process and above the room in the media panel. Every row shows the open scene highlighted and switches scenes
 * the same way, so they always agree.
 */
export function SceneButtons({
  scenes,
  currentId,
  onSwitch,
  disabled = false,
  label = 'Scenes from the sheet',
  tourId,
}: {
  scenes: { id: string; number: string; name: string }[];
  currentId: string | null;
  onSwitch: (id: string) => void;
  disabled?: boolean;
  label?: string;
  /** Marks it for the onboarding tour. */
  tourId?: string;
}) {
  if (scenes.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={label} data-tour={tourId}>
      {scenes.map((s) => {
        const selected = s.id === currentId;
        const crossed = CROSSED_OUT[currentTeam()]?.includes(s.number) ?? false;
        return (
          <button
            key={s.id}
            onClick={() => !selected && onSwitch(s.id)}
            disabled={disabled}
            aria-pressed={selected}
            title={`Scene ${s.number} · ${s.name}${crossed ? ' (crossed out)' : ''}`}
            className={`relative h-9 min-w-9 border-2 px-2 font-label text-[12px] tabular-nums transition-colors ${
              selected ? 'border-ink bg-ink text-paper' : 'border-ink bg-paper text-ink hover:bg-muted'
            } disabled:opacity-50`}
          >
            {s.number}
            {crossed && (
              <svg
                aria-hidden
                className="pointer-events-none absolute inset-0 h-full w-full text-[#c62828]"
                viewBox="0 0 10 10"
                preserveAspectRatio="none"
              >
                <path d="M1 1 L9 9 M9 1 L1 9" stroke="currentColor" strokeWidth="1.2" vectorEffect="non-scaling-stroke" style={{ strokeWidth: 2.5 }} />
              </svg>
            )}
          </button>
        );
      })}
    </div>
  );
}
