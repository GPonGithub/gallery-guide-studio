import { spawn } from 'node:child_process';
import { isHosted } from '@/lib/serverKeys';

// Restart studio server (the Media folder step's button): on the lab Mac the app runs as a macOS login
// item (~/Library/LaunchAgents/com.galleryguide.studio.plist, 2026-11-30), which starts it at login and
// brings it back if it stops. This asks macOS to restart it: every process of it stops and a new server
// starts in about 10 seconds. Only on this computer, only from the app's own page, and only when the app
// runs as that login item (otherwise nothing would start it again).
//   GET  → { available }      POST → { ok } (then the server goes away for a moment)

const LABEL = 'com.galleryguide.studio';
const asLoginItem = () => process.env.XPC_SERVICE_NAME === LABEL;

const ownPage = (req: Request) => {
  const site = req.headers.get('sec-fetch-site');
  if (site && site !== 'same-origin' && site !== 'none') return false;
  const origin = req.headers.get('origin');
  return !origin || new URL(origin).host === req.headers.get('host');
};

export function GET() {
  return Response.json({ available: !isHosted && asLoginItem() });
}

export function POST(req: Request) {
  if (isHosted) return Response.json({ ok: false, error: 'Only when the app runs on this computer.' }, { status: 501 });
  if (!ownPage(req)) return Response.json({ ok: false, error: 'Not allowed.' }, { status: 403 });
  if (!asLoginItem())
    return Response.json(
      { ok: false, error: 'The server wasn’t started as the Mac’s login item, so nothing would start it again.' },
      { status: 409 },
    );
  const uid = process.getuid?.() ?? 0;
  // A moment later, so this answer reaches the page first. Detached: launchctl outlives the server it stops.
  setTimeout(() => {
    const child = spawn('/bin/launchctl', ['kickstart', '-k', `gui/${uid}/${LABEL}`], { detached: true, stdio: 'ignore' });
    child.unref();
  }, 300);
  return Response.json({ ok: true });
}
