'use client';

import { currentTeam } from '@/lib/team';
import { listProjects, putProject } from './localProjects';
import { addBlank, ED_SHEET_ID, emmaNeedsFix, fixEmma, introNeedsBlank, type EmmaDesign } from './edSceneFixPlan';
import emma1125 from './edEmma1125.json';
import type { AgentProject } from './projectStore';
import type { SheetScene } from './sheetScenes';
import type { AgentFlow } from './types';

/**
 * Team ED's Scene 1 (Meeting Emma) put back and Scene 0 (the intro) given its BLANK stage — see
 * edSceneFixPlan.ts. Runs when the page opens, before the open scene is read, and does nothing once done.
 */

/** The studio's open-scene state (page.tsx). */
const OPEN_KEY = 'gallery-guide-agent:v1';
const emma = emma1125 as unknown as EmmaDesign;

/** Column D of ED's sheet as it reads now (null if it can't be read: Meeting Emma waits for next time). */
async function columnD(gid: string): Promise<SheetScene | null> {
  try {
    const res = await fetch('/api/sheets/scenes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: `https://docs.google.com/spreadsheets/d/${ED_SHEET_ID}/edit#gid=${gid}` }),
    });
    const data = (await res.json()) as { scenes?: SheetScene[] };
    const d = data.scenes?.find((s) => s.column === 'D');
    return d && d.name.startsWith('Meeting Emma') ? d : null;
  } catch {
    return null;
  }
}

/** The open scene, if it's one of these, takes the same content (or its autosave would put the old back). */
function updateOpenScene(fixed: AgentProject[]) {
  try {
    const raw = window.localStorage.getItem(OPEN_KEY);
    const open = raw ? (JSON.parse(raw) as { projectId?: string; flow?: AgentFlow }) : null;
    const p = fixed.find((f) => f.id === open?.projectId);
    if (!open || !p) return;
    window.localStorage.setItem(
      OPEN_KEY,
      JSON.stringify({
        ...open,
        flow: p.flow,
        brief: p.brief,
        generatedBrief: p.generatedBrief,
        figjamFlow: p.figjamFlow ?? null,
        projectName: p.name,
        sceneSheet: p.sheet ?? null,
      }),
    );
  } catch {
    // Storage blocked: the scenes are saved; reopen the scene to see it.
  }
}

let running: Promise<boolean> | null = null;

/** Team ED only. Says whether it changed anything. */
export function fixEdScenes(): Promise<boolean> {
  running ??= (async () => {
    if (currentTeam() !== 'ED') return false;
    const all = await listProjects();
    const fixed: AgentProject[] = [];
    const now = Date.now();

    const intro = all.find(introNeedsBlank);
    if (intro) fixed.push(addBlank(intro, now));

    const meeting = all.find((p) => emmaNeedsFix(p, emma));
    if (meeting) {
      const d = await columnD(meeting.sheet!.gid);
      if (d) fixed.push(fixEmma(meeting, emma, d, now));
    }

    for (const p of fixed) await putProject(p);
    if (fixed.length) updateOpenScene(fixed);
    return fixed.length > 0;
  })();
  return running;
}
