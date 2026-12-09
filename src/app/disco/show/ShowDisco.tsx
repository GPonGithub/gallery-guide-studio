'use client';

/**
 * The Disco page's area. It connects to TouchDesigner's receiver, says "listen" (as the AI character's
 * page does), and follows the pulses the studio sends — {"type":"voice","action":"disco",…}. No word
 * from the studio for two seconds: the music is taken as stopped, and the area fades to black.
 */

import { useMemo } from 'react';
import { DiscoCell, type DiscoFeed } from '@/components/agent/DiscoPulse';
import type { DiscoHit } from '@/lib/agent/discoLook';

function socketFeed(td: string): DiscoFeed {
  return (l) => {
    let socket: WebSocket | null = null;
    let retry: ReturnType<typeof setTimeout> | null = null;
    let ping: ReturnType<typeof setInterval> | null = null;
    let quiet: ReturnType<typeof setTimeout> | null = null;
    let stopped = false;
    const listen = () => socket?.readyState === WebSocket.OPEN && socket.send('{"type":"voice","action":"listen"}');
    const silence = () => {
      if (quiet) clearTimeout(quiet);
      quiet = setTimeout(() => l.room({ playing: false, duck: 1 }), 2000);
    };
    const open = () => {
      if (stopped) return;
      try {
        socket = new WebSocket(td);
      } catch {
        return;
      }
      socket.onopen = () => {
        listen();
        // Again every few seconds: a reloaded receiver forgets who was listening.
        ping = setInterval(listen, 3000);
      };
      socket.onmessage = (e) => {
        try {
          const m = JSON.parse(String(e.data)) as {
            type?: string;
            action?: string;
            play?: boolean;
            duck?: number;
            test?: boolean;
            hits?: DiscoHit[];
            looks?: { s: string; areas: number[] }[];
          };
          if (m.type !== 'voice' || m.action !== 'disco') return;
          l.room({ playing: !!m.play, duck: typeof m.duck === 'number' ? m.duck : 1, test: !!m.test });
          if (Array.isArray(m.looks)) l.looks?.(m.looks);
          if (m.hits?.length) l.hits(m.hits);
          silence();
        } catch {
          // Not Disco's (the voice for the AI characters, or the receiver's replies).
        }
      };
      socket.onclose = () => {
        if (ping) clearInterval(ping);
        ping = null;
        if (!stopped) retry = setTimeout(open, 2000);
      };
    };
    open();
    return () => {
      stopped = true;
      if (retry) clearTimeout(retry);
      if (ping) clearInterval(ping);
      if (quiet) clearTimeout(quiet);
      socket?.close();
    };
  };
}

export default function ShowDisco({ td, area, settings }: { td: string | null; area: number; settings: string }) {
  const feed = useMemo<DiscoFeed>(() => (td ? socketFeed(td) : () => () => {}), [td]);
  return <DiscoCell area={area} value={settings} feed={feed} />;
}
