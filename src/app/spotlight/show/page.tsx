import { SpotlightCircle } from '@/components/agent/SpotlightCircle';

/**
 * The spotlight alone, full screen on black — what TouchDesigner shows (a Web Render TOP, as for the AI
 * character) in each area Scene 0's spotlight is placed on. Each area shows its own slice of it.
 * ?style=ring: the ring (dark in the centre) instead of the circle. ?id=: the spotlight item, whose white
 * centre's brightness (its bar's "Centre white" slider) it follows live from the app's server.
 */
export default async function SpotlightShow({ searchParams }: { searchParams: Promise<{ style?: string; id?: string }> }) {
  const { style, id } = await searchParams;
  return (
    <main className="h-screen w-screen overflow-hidden bg-black">
      {/* Next.js's "N" development badge would be projected onto the wall with the circle: not here. */}
      <style>{'nextjs-portal{display:none!important}'}</style>
      <SpotlightCircle ring={style === 'ring'} id={id} fromServer />
    </main>
  );
}
