// The spotlight's white centre (lib/agent/spotlightCentre.ts): the studio sends each spotlight's value
// here as its bar's "Centre white" slider moves; TouchDesigner's spotlight page (/spotlight/show?id=…)
// asks for it a few times a second. Kept in memory only: the studio sends it again whenever the
// spotlight's scene is open or shown.

type Store = Map<string, number | null>;
const holder = globalThis as typeof globalThis & { __spotlightCentre?: Store };
const store: Store = (holder.__spotlightCentre ??= new Map());

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const id = new URL(req.url).searchParams.get('id') ?? '';
  return Response.json({ centre: store.get(id) ?? null }, { headers: { 'Cache-Control': 'no-store' } });
}

export async function POST(req: Request) {
  // Only from the app's own page.
  const origin = req.headers.get('origin');
  if (!origin || new URL(origin).host !== req.headers.get('host')) return Response.json({ ok: false }, { status: 403 });
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return Response.json({ ok: false }, { status: 400 });
  }
  if (!body || typeof body !== 'object') return Response.json({ ok: false }, { status: 400 });
  for (const [id, v] of Object.entries(body as Record<string, unknown>).slice(0, 50)) {
    if (!id || id.length > 64) continue;
    store.set(id, typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(100, Math.round(v))) : null);
  }
  return Response.json({ ok: true });
}
