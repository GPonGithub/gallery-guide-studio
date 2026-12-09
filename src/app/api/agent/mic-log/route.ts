// Prints the open mic's decisions to the app server's log (where `npm run dev` is running) — why it
// switched off, or what it did with words it had heard but not yet sent — so a sentence that never
// went can be traced afterwards (2026-12-03). Development aid only: nothing is stored.
export async function POST(req: Request) {
  const { line } = (await req.json()) as { line?: string };
  const time = new Date().toLocaleTimeString('en-US', { hour12: false });
  if (line) console.log(`[mic ${time}] ${String(line).slice(0, 500)}`);
  return new Response(null, { status: 204 });
}
