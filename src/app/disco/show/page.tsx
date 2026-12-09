import ShowDisco from './ShowDisco';

/**
 * Disco in one of TouchDesigner's areas: a solid colour, black between pulses (or resting dim), pulsing
 * with the music. TouchDesigner shows it as ?td=ws://localhost:9980&area=3&s={settings}: the page connects
 * back to the receiver and hears the studio's pulses (disco.ts); each names its area.
 */
export default async function DiscoShow({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const params = await searchParams;
  const td = typeof params.td === 'string' && /^wss?:\/\//.test(params.td) ? params.td : null;
  const area = Number(params.area);
  const settings = typeof params.s === 'string' ? params.s : '';
  return (
    <main className="h-screen w-screen overflow-hidden bg-black">
      {/* No Next.js development badge (the small dot in the corner) over the projection. */}
      <style>{'nextjs-portal{display:none!important}'}</style>
      <ShowDisco td={td} area={Number.isFinite(area) ? area : 0} settings={settings} />
    </main>
  );
}
