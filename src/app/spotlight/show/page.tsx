import { SpotlightCircle } from '@/components/agent/SpotlightCircle';

/**
 * The spotlight circle alone, full screen on black — what TouchDesigner shows (a Web Render TOP, as for
 * the AI character) in each area Scene 0's circle is placed on. Each area shows its own slice of it.
 */
export default function SpotlightShow() {
  return (
    <main className="h-screen w-screen overflow-hidden bg-black">
      {/* Next.js's "N" development badge would be projected onto the wall with the circle: not here. */}
      <style>{'nextjs-portal{display:none!important}'}</style>
      <SpotlightCircle />
    </main>
  );
}
