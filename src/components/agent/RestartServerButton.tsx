'use client';

import { useEffect, useState } from 'react';
import { buttonBusy, buttonOutline } from '@/lib/styles';
import { Spinner } from './Spinner';

/**
 * Restart Studio (top right, after Import / Export Project): the app's server on this Mac restarted. It
 * runs as a macOS login item (see api/restart-server), so it comes back by itself in about 10 seconds;
 * the page stays open and carries on. Shown only when the server runs that way (never on a hosted copy).
 */
export function RestartServerButton() {
  const [available, setAvailable] = useState(false);
  const [state, setState] = useState<'idle' | 'going' | 'done'>('idle');
  useEffect(() => {
    fetch('/api/restart-server')
      .then((res) => res.json() as Promise<{ available: boolean }>)
      .then((data) => setAvailable(data.available))
      .catch(() => {});
  }, []);
  if (!available) return null;

  const restart = async () => {
    setState('going');
    try {
      const res = await fetch('/api/restart-server', { method: 'POST' });
      const data = (await res.json()) as { ok: boolean; error?: string };
      if (!data.ok) throw new Error(data.error ?? 'The server couldn’t be restarted.');
    } catch (err) {
      setState('idle');
      window.alert(err instanceof Error ? err.message : 'Couldn’t reach the app’s server.');
      return;
    }
    // It goes away for a moment, then answers again.
    await new Promise((r) => setTimeout(r, 3000));
    for (let i = 0; i < 60; i++) {
      const up = await fetch('/api/hosting', { cache: 'no-store' })
        .then((r) => r.ok)
        .catch(() => false);
      if (up) {
        setState('done');
        setTimeout(() => setState('idle'), 4000);
        return;
      }
      await new Promise((r) => setTimeout(r, 2000));
    }
    setState('idle');
    window.alert('The studio server hasn’t come back after two minutes. Try reloading the page.');
  };

  return (
    <button
      onClick={() => void restart()}
      disabled={state === 'going'}
      className={`inline-flex items-center justify-center gap-1.5 whitespace-nowrap ${state === 'going' ? buttonBusy : buttonOutline}`}
      title="Restarts the app's server on this Mac — back in about 10 seconds. The page stays open."
    >
      {state === 'going' && <Spinner />}
      {state === 'going' ? 'Restarting…' : state === 'done' ? '✓ Restarted' : 'Restart Studio'}
    </button>
  );
}
