'use client';

import { DiscoPreview } from './DiscoPulse';
import DiscoSettingsPanel from './DiscoSettingsPanel';
import { DISCO_DEFAULTS, discoValue } from '@/lib/agent/discoLook';
import { masterLevel, onMasterChange } from '@/lib/agent/masterVolume';
import { useCallback, useEffect, useRef, useState } from 'react';
import { CollapsiblePanel } from './CollapsiblePanel';
import { SpatialAudioPanel } from './SpatialAudioPanel';
import { useSpatialPick } from '@/lib/agent/spatialAudio';
import { DEMO_SCENE, DEMO_SHEET_ID, mediaFolderChanged, useMediaDemo, useMediaFolderRevision } from '@/lib/agent/mediaDemo';
import { MqttPanel } from './MqttPanel';
import { isRingSpotlight, SpotlightCircle } from './SpotlightCircle';
import { DualMicPanel } from './DualMicPanel';
import { ProjectorsPanel } from './ProjectorsPanel';
import { TouchDesignerPanel } from './TouchDesignerPanel';
import { ShowFilePanel } from './ShowFilePanel';
import AiCharacter from './AiCharacter';
import { characterColor, characterLook, characterValue } from '@/lib/agent/characterLook';
import { useShowAutosave } from '@/lib/agent/showSave';
import { buttonGhost, buttonOutline } from '@/lib/styles';
import { parseSheetUrl } from '@/lib/agent/sheetScenes';
import { isScriptUrl } from '@/lib/agent/sheetScript';
import {
  ACTION_KINDS,
  KIND_BADGE,
  KIND_HELP,
  LOOP_WHEN_BADGE,
  LOOP_WHEN_HELP,
  wordsSayLoop,
  KIND_LABEL,
  VOICE_LABEL,
  WHEN_LABEL,
  fromRows,
  formatId,
  mergeMedia,
  readActionTiming,
  toRow,
  type ActionKind,
  type EveryWhen,
  type MediaAsset,
  type MediaKind,
  type MediaRow,
  type VoiceWait,
  isMade,
  isStill,
} from '@/lib/agent/media';
import { isSoundPlaying, onSoundsChange, playSound, stopSounds } from '@/lib/agent/mediaPlayback';
import { areasOf, areasText, hideVisual, setShownDiscoValue, showVisual, useShowing } from '@/lib/agent/mediaShow';
import {
  allowed,
  canPickFolder,
  legacyLibrary,
  loadLibrary,
  mediaSceneKey,
  openMediaFile,
  lostFolders,
  pickMediaFolder,
  reconnectFolders,
  savedMediaFolder,
  useFolderAllowed,
  saveLibrary,
  scanMediaFolder,
  updateMediaLinks,
  useMediaLinks,
  loadThumbnail,
  makeThumbnail,
  followRewording,
  readActions,
  controlsText,
  loopOf,
  readingNow,
  timingOf,
  useActionReadings,
  isConnected,
  isMarker,
  isVoice,
  actionText,
  MARKER_ACTION,
  MARKER_LABEL,
  setSceneActions,
  DRAG_SOUND,
  DRAG_VISUAL,
  type DraggedAsset,
  type LostFolder,
  type MediaFolder,
  type MediaLink,
  type StoredLibrary,
} from '@/lib/agent/mediaFolder';
import type { SheetScene } from '@/lib/agent/sheetScenes';
import type { SheetSource } from '@/lib/agent/projectStore';
import { DropdownArrow } from './DropdownArrow';
import { ConfirmDialog } from '@/components/ConfirmDialog';

/**
 * Adding Immersive Media Process: the media folder (choose it, refresh the
 * list — each file with an ID, listed on the sheet's Media tab) and the
 * Media Library, every file with a thumbnail and its details.
 */

async function mediaRequest(body: Record<string, unknown>): Promise<{
  ok: boolean;
  error?: string;
  media?: MediaRow[];
  written?: number;
}> {
  try {
    const res = await fetch('/api/sheets/media', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return await res.json();
  } catch {
    return { ok: false, error: 'Couldn’t reach the app’s server.' };
  }
}

/** The open scene's media actions (row 8), as last read for `key` (its sheet and number). */
type SceneActions = { key: string; list: string[] } | { key: string; error: string };

/** An action reworded in the sheet: its connections follow it (see followRewording), and are saved. */
function followActions(scene: SheetSource, list: string[]) {
  updateMediaLinks(
    (current) => followRewording(current, { sheetId: scene.sheetId, number: scene.number }, list) ?? current,
  );
}

/** Reads a scene's media actions from row 8 of its sheet, as the sheet is now. */
async function readSceneActions(scene: SheetSource): Promise<{ list: string[] } | { error: string }> {
  try {
    const url = `https://docs.google.com/spreadsheets/d/${scene.sheetId}/edit#gid=${scene.gid}`;
    const res = await fetch('/api/sheets/scenes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url }),
    });
    const data = (await res.json()) as { scenes?: SheetScene[]; error?: string };
    if (!data.scenes) return { error: data.error ?? 'The sheet couldn’t be read.' };
    const match =
      data.scenes.find((s) => s.number === scene.number) ?? data.scenes.find((s) => s.column === scene.column);
    return match ? { list: match.mediaActions } : { error: 'This scene is no longer in the sheet.' };
  } catch {
    return { error: 'Couldn’t reach the sheet.' };
  }
}

/** The tour's demo scene, as if it came from a sheet. */
const DEMO_SOURCE = {
  sheetId: DEMO_SHEET_ID,
  gid: '',
  column: '',
  number: DEMO_SCENE.number,
  importedName: DEMO_SCENE.name,
  importedBrief: '',
} as SheetSource;

export function ImmersiveMedia({
  sheetUrl,
  sheetScriptUrl,
  sceneSheet: openSceneSheet,
  sceneName: openSceneName,
  onTryVoice,
  anthropicApiKey,
}: {
  sheetUrl: string;
  sheetScriptUrl: string;
  /** Where the open scene came from in the sheet (null: it isn't from one). */
  sceneSheet: SheetSource | null;
  sceneName: string;
  /** Says a line in the voice in use, resolving once it's finished (Try it). */
  onTryVoice?: (text: string, signal?: AbortSignal) => Promise<void>;
  /** For Claude to read what each action means (any wording or language). */
  anthropicApiKey: string;
}) {
  // The onboarding tour's demo (see mediaDemo.ts): its own scene, actions and media folder meanwhile.
  const demo = useMediaDemo();
  const folderRevision = useMediaFolderRevision();
  // A folder linked or allowed again (after a restart): read it again.
  const folderAllowedCount = useFolderAllowed();
  const sceneSheet = demo ? DEMO_SOURCE : openSceneSheet;
  const sceneName = demo ? DEMO_SCENE.name : openSceneName;
  const [folder, setFolder] = useState<MediaFolder | null>(null);
  const [library, setLibrary] = useState<StoredLibrary | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ text: string; problem?: boolean } | null>(null);
  const [pickable, setPickable] = useState(true);
  /** The Media Library is open, and may read the folder. */
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [readable, setReadable] = useState<boolean | null>(null);

  const sheet = parseSheetUrl(sheetUrl);
  const scriptUrl = sheetScriptUrl.trim();
  const sheetConnected = Boolean(sheet) && isScriptUrl(scriptUrl);

  const links = useMediaLinks();
  // show.json in the media folder follows every change (see showSave.ts).
  useShowAutosave(folder, library, links);
  // Claude's readings of the actions: re-renders as they arrive.
  useActionReadings();
  const keyRef = useRef(anthropicApiKey);
  useEffect(() => {
    keyRef.current = anthropicApiKey;
  });
  const [sheetActions, setActions] = useState<SceneActions | null>(null);
  const sceneKey = sceneSheet ? `${sceneSheet.sheetId}:${sceneSheet.number}` : null;
  const actions: SceneActions | null = demo && sceneKey ? { key: sceneKey, list: demo.actions } : sheetActions;
  // The timeline's bars pick from the same actions (their ▼).
  const actionsText = actions && actions.key === sceneKey && 'list' in actions ? actions.list.join('\n') : null;
  useEffect(() => {
    if (sceneKey && actionsText !== null) setSceneActions(sceneKey, actionsText ? actionsText.split('\n') : []);
  }, [sceneKey, actionsText]);

  // Each scene has its own media folder and library: read again whenever another scene opens (or the
  // tour's demo scene comes and goes). Until they arrive, nothing of the last scene's shows.
  const mediaKey = sceneSheet ? mediaSceneKey(sceneSheet) : null;
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- client-only: the browser's folder support isn't known during SSR
    setPickable(canPickFolder());
    setFolder(null);
    setLibrary(null);
    setNote(null);
    setReadable(null);
    if (!mediaKey) return;
    let gone = false;
    void savedMediaFolder(mediaKey).then((f) => !gone && setFolder(f));
    void loadLibrary(mediaKey).then((l) => !gone && setLibrary(l));
    return () => {
      gone = true;
    };
  }, [folderRevision, folderAllowedCount, mediaKey]);

  // Every scene (of this team) whose folder the browser forgot or may not read now — reconnected all at once.
  const [lost, setLost] = useState<LostFolder[]>([]);
  useEffect(() => {
    let gone = false;
    void lostFolders().then((l) => !gone && setLost(l));
    return () => {
      gone = true;
    };
  }, [folderRevision, mediaKey, folder, readable]);
  const reconnectAll = async () => {
    setNote(null);
    try {
      const done = await reconnectFolders();
      if (!done) return;
      const names = (list: LostFolder[]) => [...new Set(list.map((l) => l.folderName))].join(', ');
      const scenes = (n: number) => `${n} scene${n === 1 ? '' : 's'}`;
      setNote({
        text: done.connected.length
          ? `✓ ${scenes(done.connected.length)} connected again from “${done.picked}”: ${names(done.connected)}.${
              done.notFound.length ? ` Not inside it: ${names(done.notFound)} — click again and choose the folder that holds ${done.notFound.length === 1 ? 'it' : 'them'}.` : ''
            }`
          : `None of the missing folders (${names(done.notFound)}) is inside “${done.picked}”. Choose the folder that holds them, e.g. your team’s folder.`,
        problem: done.connected.length === 0 || done.notFound.length > 0,
      });
      setReadable(null);
      mediaFolderChanged();
    } catch (err) {
      setNote({ text: err instanceof Error ? err.message : 'The folder couldn’t be read.', problem: true });
    }
  };

  // The Media Library open (or opened before this scene's folder had loaded): if the browser already lets
  // the app read the folder, the thumbnails show — no asking (Allow asks, from a click).
  useEffect(() => {
    if (!libraryOpen || !folder || readable !== null) return;
    let gone = false;
    void allowed(folder, false)
      .catch(() => false)
      .then((ok) => !gone && setReadable(ok));
    return () => {
      gone = true;
    };
  }, [libraryOpen, folder, readable]);

  // The open scene's media actions, read from row 8 of the sheet each time the Media Library
  // opens, the scene changes, or Connect with Action is clicked — students change them often, so
  // the list is always the sheet's latest.
  useEffect(() => {
    if (!libraryOpen || !sceneSheet || !sceneKey || demo) return;
    let gone = false;
    void readSceneActions(sceneSheet).then((read) => {
      if (gone) return;
      setActions({ key: sceneKey, ...read });
      if ('list' in read) {
        followActions(sceneSheet, read.list);
        void readActions(read.list, keyRef.current);
      }
    });
    return () => {
      gone = true;
    };
  }, [libraryOpen, sceneKey, sceneSheet, demo]);

  // Coming back to the app (from editing the sheet, say): row 8 is read again, so a reworded action's
  // bars and connections follow it straight away (see followRewording).
  const lastFocusRead = useRef(0);
  useEffect(() => {
    if (!sceneSheet || !sceneKey || demo) return;
    const back = () => {
      if (document.visibilityState !== 'visible' || Date.now() - lastFocusRead.current < 2000) return;
      lastFocusRead.current = Date.now();
      void readSceneActions(sceneSheet).then((read) => {
        if (!('list' in read)) return;
        setActions({ key: sceneKey, ...read });
        followActions(sceneSheet, read.list);
        void readActions(read.list, keyRef.current);
      });
    };
    window.addEventListener('focus', back);
    document.addEventListener('visibilitychange', back);
    return () => {
      window.removeEventListener('focus', back);
      document.removeEventListener('visibilitychange', back);
    };
  }, [sceneKey, sceneSheet, demo]);

  /** Reading row 8 again (Connect with Action was clicked) — the list shown meanwhile is the last one read. */
  const [rereading, setRereading] = useState(false);
  const rereadActions = async () => {
    if (!sceneSheet || !sceneKey || demo) return;
    setRereading(true);
    const read = await readSceneActions(sceneSheet);
    setActions({ key: sceneKey, ...read });
    if ('list' in read) {
      followActions(sceneSheet, read.list);
      void readActions(read.list, anthropicApiKey);
    }
    setRereading(false);
  };

  /** Connects a file to one of the open scene's actions — or, if it's connected already, disconnects it. */
  const toggleLink = (assetId: string, action: string) => {
    if (!sceneSheet) return;
    const same = (l: MediaLink) =>
      l.assetId === assetId &&
      l.sheetId === sceneSheet.sheetId &&
      l.sceneNumber === sceneSheet.number &&
      l.action === action;
    const asset = library?.assets.find((a) => a.id === assetId);
    // A new connection also gets a bar on the scene's timeline (placed there when it first shows).
    const connected = (shared: MediaLink[]) => shared.some(same);
    updateMediaLinks((all) =>
      connected(all)
        ? all.filter((l) => !same(l))
        : [
            ...all,
            {
              assetId,
              sheetId: sceneSheet.sheetId,
              sceneNumber: sceneSheet.number,
              sceneName,
              action,
              assetName: asset?.name,
              assetKind: asset?.kind,
            },
          ],
      `${connected(links) ? 'Disconnect' : 'Connect'} ${assetId}`,
    );
  };
  /**
   * Adds a text, colour, AI character or AI phone to the library, with the next ID (made in the app: no
   * file). An AI phone is an AI character with the phone look (characterLook.ts).
   */
  const addMade = async (making: MadeKind, name: string, chosen: string) => {
    const kind = making === 'phone' ? 'character' : making === 'ring' ? 'spotlight' : making;
    const value = making === 'phone' ? characterValue('phone', chosen) : making === 'ring' ? 'ring' : chosen;
    const assets = library?.assets ?? [];
    const n = Math.max(0, ...assets.map((a) => Number(/^M-(\d+)$/i.exec(a.id)?.[1] ?? 0))) + 1;
    const item: MediaAsset = {
      id: formatId(n),
      path: '',
      name:
        name.trim() ||
        (kind === 'text'
          ? value.trim().split('\n')[0].slice(0, 40)
          : making === 'phone'
            ? 'AI Phone'
            : making === 'ring'
              ? 'Spotlight ring'
              : making === 'disco'
              ? 'Disco'
              : kind === 'character'
              ? 'AI Character'
              : value),
      kind,
      status: 'present',
      added: new Date().toLocaleDateString('en-CA'),
      value,
    };
    const next: StoredLibrary = {
      folderName: library?.folderName ?? folder?.name ?? '',
      refreshedAt: library?.refreshedAt ?? Date.now(),
      assets: [...assets, item],
    };
    await saveLibrary(next, mediaKey);
    setLibrary(next);
  };
  /** Changes a made item's value — an AI character's colour, from its colour picker in the list. */
  const setMadeValue = async (asset: MediaAsset, value: string) => {
    if (!library) return;
    const next: StoredLibrary = {
      ...library,
      assets: library.assets.map((a) => (a.id === asset.id ? { ...a, value } : a)),
    };
    setLibrary(next);
    await saveLibrary(next, mediaKey);
    // A Disco already up in the room takes its new settings now.
    if (asset.kind === 'disco') setShownDiscoValue(asset.id, value);
  };
  /** Deletes a text or colour item, and its connections (with their bars) — the room takes it down. */
  const removeMade = async (asset: MediaAsset) => {
    if (!window.confirm(`Delete “${asset.name}”? Its connections to actions go too.`)) return;
    hideVisual(asset.id);
    updateMediaLinks((all) => all.filter((l) => l.assetId !== asset.id), `Delete ${asset.id}`);
    const next: StoredLibrary = { ...library!, assets: (library?.assets ?? []).filter((a) => a.id !== asset.id) };
    await saveLibrary(next, mediaKey);
    setLibrary(next);
  };
  const removeLink = (link: MediaLink) =>
    updateMediaLinks((all) => all.filter((l) => l !== link), `Disconnect ${link.assetId}`);
  /** "When it plays": its kind, and for "once, when user instructs" whether it loops — one change, one undo. */
  const setPlays = (link: MediaLink, kind: ActionKind, loop: boolean | undefined) =>
    updateMediaLinks(
      (all) => all.map((l) => (l === link ? { ...l, timing: { ...l.timing, kind }, loop } : l)),
      `Change when ${link.assetId} plays`,
    );
  /** The student's choice of when a connection fires, or what the voice does. */
  const setTiming = (link: MediaLink, change: NonNullable<MediaLink['timing']>) =>
    updateMediaLinks(
      (all) => all.map((l) => (l === link ? { ...l, timing: { ...l.timing, ...change } } : l)),
      `Change when ${link.assetId} plays`,
    );

  const refresh = async (chooseAgain: boolean) => {
    setNote(null);
    if (!mediaKey || !sceneSheet) {
      setNote({ text: 'Open a scene from your Google Sheet first — each scene has its own media folder.', problem: true });
      return;
    }
    let f = chooseAgain ? null : folder;
    try {
      if (!f) {
        f = await pickMediaFolder(mediaKey);
        if (!f) return;
        setFolder(f);
      }
      if (!(await allowed(f, true))) {
        setReadable(false);
        setNote({
          text: `The browser wasn’t allowed to read “${f.name}”. Click Refresh Media and choose Allow.`,
          problem: true,
        });
        return;
      }
      setReadable(true);
      setBusy(true);
      const found = await scanMediaFolder(f);
      // The sheet's list is the one everyone shares, so its IDs come first.
      // Text and colour items aren't in any folder: they stay through a refresh or a new folder.
      const made = (library?.assets ?? []).filter((a) => isMade(a.kind));
      let existing = chooseAgain && library?.folderName !== f.name ? made : (library?.assets ?? []);
      // A scene's first list, from the folder the app used before each scene had its own: its IDs carry
      // over, so connections made with them still work.
      if (!library?.assets.length) {
        const old = await legacyLibrary();
        if (old?.folderName === f.name) existing = old.assets;
      }
      let sheetNote = '';
      if (sheetConnected) {
        const read = await mediaRequest({
          scriptUrl,
          spreadsheetId: sheet!.sheetId,
          action: 'read',
        });
        // The Media tab lists every scene's files; this scene's rows are the ones with its number.
        const mine = (read.media ?? []).filter((r) => String(r.scene ?? '').trim() === sceneSheet.number);
        if (read.ok && mine.length > 0) existing = [...fromRows(mine).filter((a) => !isMade(a.kind)), ...made];
        else if (!read.ok) sheetNote = read.error ?? 'The sheet couldn’t be read.';
      }
      const merged = mergeMedia(existing, found, new Date().toLocaleDateString('en-CA'));
      const next: StoredLibrary = {
        folderName: f.name,
        assets: merged.assets,
        refreshedAt: Date.now(),
      };
      await saveLibrary(next, mediaKey);
      setLibrary(next);
      // This scene's connections to files no longer in the folder go too (with their timeline bars):
      // the library and timeline hold only what's in the folder attached now (2026-11-16).
      const kept = new Set(next.assets.map((a) => a.id));
      const stale = (l: MediaLink) =>
        l.sheetId === sceneSheet.sheetId && l.sceneNumber === sceneSheet.number && !kept.has(l.assetId) && !isVoice(l);
      const dropped = links.filter(stale).length;
      if (dropped > 0) updateMediaLinks((all) => all.filter((l) => !stale(l)), `Refresh media: remove ${dropped} old connection${dropped === 1 ? '' : 's'}`);
      if (sheetConnected && !sheetNote) {
        const write = await mediaRequest({
          scriptUrl,
          spreadsheetId: sheet!.sheetId,
          action: 'write',
          // Only this scene's rows are replaced. The Media tab lists files only.
          scene: sceneSheet.number,
          rows: merged.assets.filter((a) => !isMade(a.kind)).map((a) => ({ ...toRow(a), scene: sceneSheet.number })),
        });
        if (!write.ok) sheetNote = write.error ?? 'The sheet couldn’t be written.';
      }
      const present = merged.assets.filter((a) => a.status === 'present' && !isMade(a.kind)).length;
      const changes = [
        merged.added && `${merged.added} new`,
        merged.returned && `${merged.returned} back`,
        merged.missing && `${merged.missing} no longer in the folder, removed from the list`,
      ].filter(Boolean);
      const summary = `✓ ${present} file${present === 1 ? '' : 's'} in “${f.name}”${changes.length ? ` (${changes.join(', ')})` : ''}.`;
      if (sheetNote)
        setNote({
          text: `${summary} Not written to the sheet: ${sheetNote}`,
          problem: true,
        });
      else if (sheetConnected) setNote({ text: `${summary} Listed on the sheet’s Media tab.` });
      else
        setNote({
          text: `${summary} Kept in this browser — connect the sheet’s Apps Script (section 1) to list them on the sheet.`,
        });
    } catch (err) {
      setNote({
        text: err instanceof Error ? err.message : 'The folder couldn’t be read.',
        problem: true,
      });
    } finally {
      setBusy(false);
    }
  };

  // Opening the Media Library loads it: the list as last refreshed (or a first refresh if there's
  // none yet), and permission to read the folder for the thumbnails. The click that opened it lets
  // the browser ask, if it needs to.
  const openLibrary = async () => {
    if (!folder) return;
    const ok = await allowed(folder, true).catch(() => false);
    setReadable(ok);
    // Only a scene never listed yet: an emptied library stays empty until Refresh Media.
    if (ok && !library) await refresh(false);
  };

  // Empty Media Library (after the are-you-sure): this scene's list, its connections and their timeline
  // bars, and its rows on the sheet's Media tab go. The folder stays attached and its files are untouched.
  const [confirmEmpty, setConfirmEmpty] = useState(false);
  const emptyLibrary = async () => {
    setConfirmEmpty(false);
    if (!mediaKey || !sceneSheet) return;
    const count = library?.assets.length ?? 0;
    (library?.assets ?? []).forEach((a) => hideVisual(a.id));
    // The Voice row's bars stay: they aren't media from the library.
    const mine = (l: MediaLink) => l.sheetId === sceneSheet.sheetId && l.sceneNumber === sceneSheet.number && !isVoice(l);
    if (links.some(mine)) updateMediaLinks((all) => all.filter((l) => !mine(l)), `Empty scene ${sceneSheet.number}’s media library`);
    const next: StoredLibrary = { folderName: library?.folderName ?? folder?.name ?? '', assets: [], refreshedAt: Date.now() };
    await saveLibrary(next, mediaKey);
    setLibrary(next);
    let sheetNote = '';
    if (sheetConnected) {
      const write = await mediaRequest({
        scriptUrl,
        spreadsheetId: sheet!.sheetId,
        action: 'write',
        scene: sceneSheet.number,
        rows: [],
      }).catch(() => ({ ok: false, error: 'The sheet couldn’t be reached.' }));
      if (!write.ok) sheetNote = ` Not cleared on the sheet: ${write.error ?? 'the sheet couldn’t be written.'}`;
    }
    setNote({
      text: `Scene ${sceneSheet.number}’s media library emptied (${count} item${count === 1 ? '' : 's'}). The files on this computer weren’t touched — click Refresh Media to list the folder again.${sheetNote}`,
      problem: !!sheetNote,
    });
  };

  const assets = library?.assets ?? [];
  const connectProps: Connect = {
    scene: sceneSheet ? { sheetId: sceneSheet.sheetId, number: sceneSheet.number, name: sceneName } : null,
    actions: actions && actions.key === sceneKey ? actions : null,
    rereading,
    onReread: () => void rereadActions(),
    links,
    onToggle: toggleLink,
    onRemove: removeLink,
    onTiming: setTiming,
    onPlays: setPlays,
    onTryVoice,
  };
  // A sound's bar clicked on the timeline: step 6 opens on it.
  const spatialAsked = useSpatialPick().asked;

  return (
    <>
      <CollapsiblePanel title="1 · Media folder" tourId="media-1">
        <p className="font-body text-xs italic text-muted-ink">
          Each scene has its own media folder: keep the scene&rsquo;s images, videos and sounds in one folder on this
          computer (subfolders are fine). The app lists them — each with an ID that stays the same — on the
          sheet&rsquo;s <b>Media</b> tab, marked with the scene&rsquo;s number. The files stay in the folder.
        </p>
        {!pickable ? (
          <p className="border-l-4 border-[#b91c1c] pl-2 font-body text-xs text-ink">
            This browser can&rsquo;t open a folder. Use <b>Chrome</b> or <b>Edge</b> for the media library.
          </p>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={() => void refresh(false)}
              disabled={busy}
              className={stepButton(busy)}
              data-tour="media-folder-button"
            >
              {busy ? 'Reading the folder…' : folder ? 'Refresh Media' : 'Choose Media Folder'}
            </button>
            {folder && (
              <button onClick={() => void refresh(true)} disabled={busy} className={buttonGhost}>
                Choose a different folder
              </button>
            )}
          </div>
        )}
        {/* The app's packages on this computer (ffmpeg among them, for video thumbnails). */}
        <ThumbnailTools />
        {!sceneSheet && (
          <p className="font-body text-xs italic text-muted-ink">
            Open a scene from your Google Sheet to choose its media folder.
          </p>
        )}
        {/* The list is here but the browser has forgotten the folder itself (put back from a backup or an
            imported project, or the browser's storage was wiped): name it, so the right one is chosen again. */}
        {!folder && library?.folderName && sceneSheet && pickable && (
          <p className="border-l-4 border-[#b91c1c] pl-2 font-body text-xs text-ink">
            This browser has forgotten scene {sceneSheet.number}&rsquo;s media folder. Click <b>Choose Media Folder</b>{' '}
            and choose <b>{library.folderName}</b> again — its media, IDs and timeline connections carry on.
          </p>
        )}
        {/* One pick connects every scene again: the team's folder holds each scene's folder (found by name). */}
        {lost.length > 0 && pickable && (
          <div className="flex flex-wrap items-center gap-2 border-l-4 border-[#b91c1c] pl-2">
            <p className="font-body text-xs text-ink">
              {lost.length} scene{lost.length === 1 ? '' : 's'}&rsquo; media folder{lost.length === 1 ? ' isn’t' : 's aren’t'}{' '}
              connected: <b>{[...new Set(lost.map((l) => l.folderName))].join(', ')}</b>. Click and choose the folder
              that holds them (e.g. your team&rsquo;s folder), then <b>Allow on every visit</b>.
            </p>
            <button onClick={() => void reconnectAll()} disabled={busy} className={buttonOutline}>
              Reconnect all scenes&rsquo; folders
            </button>
          </div>
        )}
        {folder && (
          <p className="font-label text-[10px] uppercase tracking-wide text-muted-ink">
            Scene {sceneSheet?.number}&rsquo;s media folder: {folder.name}
            {library?.refreshedAt ? ` · refreshed ${new Date(library.refreshedAt).toLocaleString()}` : ''}
          </p>
        )}
        {note && (
          <p className={`font-body text-xs text-ink ${note.problem ? 'border-l-4 border-[#b91c1c] pl-2' : ''}`}>
            {note.text}
          </p>
        )}
      </CollapsiblePanel>

      <CollapsiblePanel
        title="2 · Media Library"
        tourId="media-2"
        onOpenChange={(open) => {
          setLibraryOpen(open);
          if (open) void openLibrary();
        }}
      >
        {!folder ? (
          // No folder: the items made in the app (Scene 0's spotlight circle and ring, texts, colours, AI
          // characters) need none, so they're listed and can be made and placed all the same (2026-11-30).
          <>
            <p className="font-body text-xs italic text-muted-ink">
              {sceneSheet
                ? 'Pictures, videos and sounds need the media folder (1 · Media folder). Items made in the app are here without one.'
                : 'Open a scene from your Google Sheet to see its media library.'}
            </p>
            {sceneSheet && (
              <>
                <MakeItem onAdd={addMade} />
                {assets.some((a) => isMade(a.kind)) && (
                  <MediaList
                    folder={null}
                    assets={assets.filter((a) => isMade(a.kind))}
                    onRemoveMade={(a) => void removeMade(a)}
                    onMadeValue={(a, v) => void setMadeValue(a, v)}
                    show={false}
                    connect={connectProps}
                  />
                )}
              </>
            )}
          </>
        ) : assets.length === 0 ? (
          <p className="font-body text-xs italic text-muted-ink">
            {busy ? 'Loading the media…' : 'No media files in the folder yet.'}
          </p>
        ) : (
          <>
            {readable === false && (
              <div className="flex flex-wrap items-center gap-2">
                <p className="font-body text-xs text-ink">The browser needs permission to show the files.</p>
                <button onClick={() => void openLibrary()} className={buttonOutline}>
                  Allow
                </button>
              </div>
            )}
            <div className="flex justify-end">
              <button onClick={() => setConfirmEmpty(true)} disabled={busy} className={buttonGhost}>
                Empty Media Library
              </button>
            </div>
            {confirmEmpty && (
              <ConfirmDialog
                title="Delete the media library?"
                message={`Are you sure you want to delete scene ${sceneSheet?.number ?? ''}’s media library? All ${assets.length} item${assets.length === 1 ? '' : 's'}, their connections to actions and their timeline bars will be removed from this scene${sheetConnected ? ', and its rows from the sheet’s Media tab' : ''}. The files in “${folder.name}” on this computer stay. Refresh Media lists them again, with new connections to make.`}
                confirmLabel="Delete Media Library"
                onConfirm={() => void emptyLibrary()}
                onCancel={() => setConfirmEmpty(false)}
              />
            )}
            <MakeItem onAdd={addMade} />
            <MediaList
              folder={folder}
              assets={assets}
              onRemoveMade={(a) => void removeMade(a)}
              onMadeValue={(a, v) => void setMadeValue(a, v)}
              show={libraryOpen && readable === true}
              connect={connectProps}
            />
          </>
        )}
      </CollapsiblePanel>

      <CollapsiblePanel title="3 · Show file" tourId="media-3">
        <ShowFilePanel folder={folder} library={library} />
      </CollapsiblePanel>

      <CollapsiblePanel title="4 · TouchDesigner" tourId="media-4">
        <TouchDesignerPanel assets={assets} />
      </CollapsiblePanel>

      <CollapsiblePanel title="5 · Set up the projectors" tourId="media-5">
        <ProjectorsPanel />
      </CollapsiblePanel>

      <CollapsiblePanel title="6 · Spatialized audio" tourId="media-6" openRequest={spatialAsked}>
        <SpatialAudioPanel
          scene={sceneSheet ? { sheetId: sceneSheet.sheetId, number: sceneSheet.number } : null}
          assets={assets}
        />
      </CollapsiblePanel>

      <CollapsiblePanel title="7 · Room buttons & sensors (MQTT)" tourId="media-7">
        <MqttPanel scene={mediaKey} assets={assets} />
      </CollapsiblePanel>

      <CollapsiblePanel title="8 · Dual microphones" tourId="media-8">
        <DualMicPanel anthropicApiKey={anthropicApiKey} sceneSheet={sceneSheet} />
      </CollapsiblePanel>
    </>
  );
}

/** The Media folder's two buttons, Run npm install and Refresh Media: alike, and the same size. */
const stepButton = (busy: boolean) =>
  `h-9 w-[190px] border border-ink px-2 font-label text-[10px] uppercase leading-none tracking-wide transition-colors ${
    busy ? 'cursor-wait bg-paper text-muted-ink' : 'bg-paper text-ink hover:bg-ink hover:text-paper'
  }`;

/**
 * Whether video the browser can't show gets a thumbnail (ffmpeg, on this
 * computer), and Run npm install — fetches the app's packages, ffmpeg among
 * them, for a copy that was updated without it. Not shown on a hosted copy.
 */
function ThumbnailTools() {
  const [ffmpeg, setFfmpeg] = useState<'app' | 'computer' | null | 'unknown'>('unknown');
  const [hosted, setHosted] = useState(true);
  const [installing, setInstalling] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; output: string } | null>(null);
  useEffect(() => {
    fetch('/api/media/ffmpeg')
      .then((res) => res.json() as Promise<{ hosted: boolean; ffmpeg: 'app' | 'computer' | null }>)
      .then((data) => {
        setHosted(data.hosted);
        setFfmpeg(data.ffmpeg);
      })
      .catch(() => {});
  }, []);
  if (hosted) return null;
  const install = async () => {
    setInstalling(true);
    setResult(null);
    try {
      const res = await fetch('/api/media/ffmpeg', { method: 'POST' });
      const data = (await res.json()) as {
        ok: boolean;
        output?: string;
        error?: string;
        ffmpeg?: 'app' | 'computer' | null;
      };
      setResult({
        ok: data.ok,
        output: data.ok ? (data.output ?? '') : (data.error ?? data.output ?? 'npm install failed.'),
      });
      if (data.ffmpeg !== undefined) setFfmpeg(data.ffmpeg);
    } catch {
      setResult({ ok: false, output: 'Couldn’t reach the app’s server.' });
    } finally {
      setInstalling(false);
    }
  };
  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap items-center gap-2">
        <button
          data-tour="media-npm"
          onClick={() => void install()}
          disabled={installing}
          className={stepButton(installing)}
          title="Fetches the app's packages on this computer — ffmpeg among them, for video thumbnails"
        >
          {installing ? 'Running npm install…' : 'Run npm install'}
        </button>
        <span className="font-body text-xs text-ink">
          {ffmpeg === 'unknown'
            ? ''
            : ffmpeg
              ? '✓ Video thumbnails ready'
              : 'Video thumbnails need ffmpeg — run npm install'}
        </span>
      </div>
      {installing && (
        <p className="font-body text-[11px] italic text-muted-ink">This can take a minute or two. Keep the app open.</p>
      )}
      {result && (
        <div
          className={`relative pr-8 font-body text-[11px] text-ink ${result.ok ? '' : 'border-l-4 border-[#b91c1c] pl-2'}`}
        >
          <button
            onClick={() => setResult(null)}
            aria-label="Close this message"
            title="Close"
            className="absolute right-0 top-0 flex h-6 w-6 items-center justify-center text-xl leading-none text-ink hover:bg-ink/10"
          >
            ×
          </button>
          <p>{result.ok ? '✓ npm install finished.' : 'npm install didn’t finish:'}</p>
          {result.output && (
            <pre className="mt-1 max-h-24 overflow-auto whitespace-pre-wrap bg-muted p-1 text-[10px] text-muted-ink">
              {result.output}
            </pre>
          )}
        </div>
      )}
    </div>
  );
}

/** How the Media Library is arranged: as first listed (by ID), newest first, by name, or one kind first. */
type ListOrder = 'listed' | 'recent' | 'actions' | 'name' | MediaKind;
const ORDERS: { value: ListOrder; label: string; hint: string }[] = [
  { value: 'listed', label: 'Listed', hint: 'In the order the files first appeared (by ID)' },
  { value: 'recent', label: 'Most recent', hint: 'The newest files first' },
  { value: 'actions', label: 'With actions', hint: 'Files connected to an action in this scene first' },
  { value: 'name', label: 'Name', hint: 'A–Z by file name' },
  { value: 'video', label: 'Video', hint: 'Videos first' },
  { value: 'sound', label: 'Sound', hint: 'Sounds first' },
  { value: 'image', label: 'Image', hint: 'Images first' },
  { value: 'color', label: 'Color', hint: 'Colors first' },
  { value: 'character', label: 'AI Character', hint: 'Only the AI characters — each with its colour' },
];

/**
 * The list in `order` — a kind's files first, the rest after them as listed;
 * "With actions": the files connected to an action (`connected`) first.
 * "AI Character" lists the AI characters alone.
 */
function arrange(assets: MediaAsset[], order: ListOrder, connected: Set<string>): MediaAsset[] {
  if (order === 'listed') return assets;
  if (order === 'character') return assets.filter((a) => a.kind === 'character');
  if (order === 'actions') return [...assets.filter((a) => connected.has(a.id)), ...assets.filter((a) => !connected.has(a.id))];
  // Newest first: by the day it was added, then by ID (IDs are given out in order).
  if (order === 'recent') return [...assets].reverse().sort((a, b) => (b.added || '').localeCompare(a.added || ''));
  if (order === 'name')
    return [...assets].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
  return [...assets.filter((a) => a.kind === order), ...assets.filter((a) => a.kind !== order)];
}

/**
 * How closely a file matches what's typed in the search box (lower is closer;
 * null = not at all): the whole name, the start of the name, the start of a
 * word in it, anywhere in it (or its ID), then its letters in order.
 */
function closeness(asset: MediaAsset, typed: string): number | null {
  const q = typed.trim().toLowerCase();
  if (!q) return null;
  const name = asset.name.toLowerCase();
  const stem = name.replace(/\.[a-z0-9]+$/, '');
  if (stem === q || name === q) return 0;
  if (name.startsWith(q)) return 1;
  if (stem.split(/[^a-z0-9]+/).some((word) => word.startsWith(q))) return 2;
  if (name.includes(q) || asset.id.toLowerCase().includes(q)) return 3;
  let at = 0;
  for (const ch of name) if (ch === q[at]) at++;
  return at === q.length ? 4 : null;
}

/** The closest matches first (keeping the list's order among equals), then everything else. */
function bySearch(assets: MediaAsset[], typed: string): MediaAsset[] {
  if (!typed.trim()) return assets;
  const scored = assets.map((asset, i) => ({ asset, i, score: closeness(asset, typed) }));
  return scored.sort((a, b) => (a.score ?? 99) - (b.score ?? 99) || a.i - b.i).map((s) => s.asset);
}

const LIST_HEIGHT_KEY = 'media-library-height';
const LIST_HEIGHT = { min: 160, standard: 420 } as const;
/** The tallest the list can be: down to the bottom of the window. */
const tallest = (list: HTMLElement | null) =>
  list ? Math.max(LIST_HEIGHT.min, window.innerHeight - list.getBoundingClientRect().top - 16) : 2000;

/**
 * Every file: a thumbnail, and its ID, name, type and date added beside it.
 * Only one plays at a time. The list's bottom edge drags down — as far as the
 * bottom of the window — to see more at once (double-click: all the way).
 */
type Connect = {
  /** The open scene, if it's from the sheet (only those have media actions). */
  scene: { sheetId: string; number: string; name: string } | null;
  /** Its actions from row 8 (null while they're being read). */
  actions: SceneActions | null;
  /** Row 8 is being read again (the list shown is the last one read). */
  rereading: boolean;
  /** Reads row 8 again — each time Connect with Action opens its list. */
  onReread: () => void;
  links: MediaLink[];
  onToggle: (assetId: string, action: string) => void;
  onRemove: (link: MediaLink) => void;
  onTiming: (link: MediaLink, change: NonNullable<MediaLink['timing']>) => void;
  /** "When it plays" picked: its kind, and (for "once") whether it loops until removed. */
  onPlays: (link: MediaLink, kind: ActionKind, loop: boolean | undefined) => void;
  onTryVoice?: (text: string, signal?: AbortSignal) => Promise<void>;
};

function MediaList({
  folder,
  assets,
  show,
  connect,
  onRemoveMade,
  onMadeValue,
}: {
  /** Null when no folder is chosen: then only made items are listed. */
  folder: MediaFolder | null;
  assets: MediaAsset[];
  show: boolean;
  connect: Connect;
  /** Deletes a text or colour item (files are only ever removed from the folder). */
  onRemoveMade: (asset: MediaAsset) => void;
  /** Changes a made item's value (an AI character's colour). */
  onMadeValue: (asset: MediaAsset, value: string) => void;
}) {
  /** The file whose Connect with Action list is open. */
  const [connecting, setConnecting] = useState<string | null>(null);
  const list = useRef<HTMLUListElement>(null);
  const playing = useRef<HTMLMediaElement | null>(null);
  const onPlay = useCallback((el: HTMLMediaElement) => {
    if (playing.current && playing.current !== el) playing.current.pause();
    playing.current = el;
    el.volume = masterLevel(); // the top bar's master volume (silent while Sound is off)
  }, []);
  // The master volume moved while a preview plays: it follows.
  useEffect(
    () =>
      onMasterChange(() => {
        if (playing.current) playing.current.volume = masterLevel();
      }),
    [],
  );
  const [height, setHeight] = useState<number>(LIST_HEIGHT.standard);
  const drag = useRef<{ startY: number; startHeight: number } | null>(null);
  const [grabbed, setGrabbed] = useState(false);
  useEffect(() => {
    try {
      const stored = Number(window.localStorage.getItem(LIST_HEIGHT_KEY));
      // eslint-disable-next-line react-hooks/set-state-in-effect -- client-only: localStorage doesn't exist during SSR
      if (stored) setHeight(stored);
    } catch {
      // Storage blocked: the standard height.
    }
  }, []);
  const resize = (h: number) => {
    const next = Math.round(Math.max(LIST_HEIGHT.min, Math.min(h, tallest(list.current))));
    setHeight(next);
    try {
      window.localStorage.setItem(LIST_HEIGHT_KEY, String(next));
    } catch {
      // As above.
    }
  };
  const stop = () => {
    drag.current = null;
    setGrabbed(false);
    document.body.style.removeProperty('user-select');
    document.body.style.removeProperty('cursor');
  };
  const [order, setOrder] = useState<ListOrder>('listed');
  const [search, setSearch] = useState('');
  // The files connected to an action in the open scene (any scene, if it isn't from the sheet).
  const connected = new Set(
    connect.links
      .filter((l) => !connect.scene || (l.sheetId === connect.scene.sheetId && l.sceneNumber === connect.scene.number))
      .map((l) => l.assetId),
  );
  const shown = bySearch(arrange(assets, order, connected), search);
  return (
    <div>
      <div className="mb-1 flex flex-wrap gap-0.5" role="group" aria-label="Arrange the Media Library" data-tour="media-arrange">
        {ORDERS.map((o) => (
          <button
            key={o.value}
            onClick={() => setOrder(o.value)}
            aria-pressed={order === o.value}
            title={o.hint}
            className={`border border-ink px-1.5 py-0.5 font-label text-[10px] uppercase transition-colors ${
              order === o.value ? 'bg-ink text-paper' : 'bg-paper text-ink hover:bg-ink/10'
            }`}
          >
            {o.label}
          </button>
        ))}
      </div>
      {/* The search box: its own line, under the arrange buttons. */}
      <div className="mb-1.5 flex">
        <input
          type="search"
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            // The closest matches are at the top: show them.
            list.current?.scrollTo({ top: 0 });
          }}
          placeholder="Search…"
          aria-label="Search the Media Library"
          data-tour="media-search"
          className="min-w-[60px] flex-1 border border-ink bg-paper px-2 py-0.5 font-body text-xs text-ink placeholder:text-muted-ink focus:outline focus:outline-2 focus:outline-ink"
        />
      </div>
      <ul
        ref={list}
        className="overflow-y-auto border border-hair"
        style={{ height }}
        aria-label="Media Library"
        data-tour="media-list"
      >
        {order === 'character' && shown.length === 0 && (
          <li className="p-3 font-body text-xs italic text-muted-ink">
            No AI characters yet — Make → + AI Character, above, to add one.
          </li>
        )}
        {shown.map((a) => (
          <li
            key={a.id}
            data-asset={a.id}
            // Drag it onto a timeline row to place it there (connect it to an action from its bar's ▼).
            draggable={a.status === 'present'}
            onDragStart={(e) => {
              const dragged: DraggedAsset = { id: a.id, name: a.name, kind: a.kind };
              e.dataTransfer.setData(a.kind === 'sound' ? DRAG_SOUND : DRAG_VISUAL, JSON.stringify(dragged));
              e.dataTransfer.effectAllowed = 'copy';
            }}
            title={a.status === 'present' ? 'Drag onto the timeline to place it' : undefined}
            className={`border-b border-hair p-1.5 last:border-b-0 ${a.status === 'missing' ? 'opacity-50' : 'cursor-grab'}`}
          >
            {/* The details sit level with the thumbnail's top edge, Connect with Action with its bottom edge. */}
            <div className="flex items-stretch gap-3">
              {isMade(a.kind) || !folder ? (
                <MadeThumbnail asset={a} />
              ) : (
                // Keyed by its file and folder: a new folder or path starts it afresh (a failed preview didn't clear).
                <Thumbnail
                  key={`${folder.name}/${a.path}`}
                  asset={a}
                  folder={folder}
                  show={show && a.status === 'present'}
                  root={list}
                  onPlay={onPlay}
                />
              )}
              {/* On its right: a green tick if it's used in the open scene (on its timeline or connected to an
                  action), a red cross if not (2026-11-18). */}
              {connect.scene && <InScene used={connected.has(a.id)} />}
              <div className="flex min-w-0 flex-1 flex-col font-body text-xs leading-snug text-ink">
                <p className="font-label text-[10px] leading-none tracking-wide">
                  {a.id} · {KIND_LABEL[a.kind]}
                  {a.status === 'missing' && ' · missing from the folder'}
                </p>
                <p className="mt-1 truncate" title={isMade(a.kind) ? a.value : a.path}>
                  {a.name}
                </p>
                <p className="text-[11px] text-muted-ink">
                  {isMade(a.kind) ? 'Made' : 'Added'} {a.added || '—'}
                  {isMade(a.kind) && (
                    <>
                      {' · '}
                      <button
                        onClick={() => onRemoveMade(a)}
                        className="underline underline-offset-2 hover:text-[#b91c1c]"
                        title={`Delete ${a.name} (and its connections)`}
                      >
                        Delete
                      </button>
                    </>
                  )}
                </p>
                {a.kind === 'disco' && (
                  <details className="font-body text-xs">
                    <summary className="cursor-pointer font-label text-[10px] uppercase tracking-wide text-muted-ink">
                      Settings
                    </summary>
                    <div className="mt-1.5">
                      <DiscoSettingsPanel value={a.value ?? ''} onChange={(v) => onMadeValue(a, v)} />
                    </div>
                    <p className="mt-1 text-[11px] italic text-muted-ink">
                      Changes reach the room straight away, in the studio and in TouchDesigner.
                    </p>
                  </details>
                )}
                {a.kind === 'character' && (
                  <CharacterColour
                    value={characterColor(a.value) ?? ''}
                    onChange={(v) => onMadeValue(a, characterValue(characterLook(a.value), v))}
                  />
                )}
                <button
                  onClick={() => {
                    const opening = connecting !== a.id;
                    setConnecting(opening ? a.id : null);
                    // The actions change often: read row 8 afresh each time the list opens.
                    if (opening) connect.onReread();
                  }}
                  aria-expanded={connecting === a.id}
                  data-connect-toggle={a.id}
                  className={`mt-auto inline-flex h-10 items-center gap-1.5 self-start border border-ink px-3 font-label text-[10px] uppercase transition-colors ${
                    connecting === a.id ? 'bg-ink text-paper' : 'bg-paper text-ink hover:bg-ink/10'
                  }`}
                >
                  <span className="text-left leading-tight">Connect with Action</span>
                  <DropdownArrow open={connecting === a.id} />
                </button>
              </div>
            </div>
            <Connections asset={a} connect={connect} />
            {connecting === a.id && <ActionPicker asset={a} connect={connect} onDone={() => setConnecting(null)} />}
          </li>
        ))}
      </ul>
      <div
        role="separator"
        aria-orientation="horizontal"
        aria-label="Resize the Media Library list"
        aria-valuemin={LIST_HEIGHT.min}
        aria-valuenow={height}
        tabIndex={0}
        title="Drag to show more · double-click to reach the bottom of the window"
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.preventDefault();
          try {
            e.currentTarget.setPointerCapture(e.pointerId);
          } catch {
            // Not a real pointer — following still works on the handle.
          }
          drag.current = { startY: e.clientY, startHeight: height };
          setGrabbed(true);
          document.body.style.userSelect = 'none';
          document.body.style.cursor = 'row-resize';
        }}
        onPointerMove={(e) => {
          if (drag.current) resize(drag.current.startHeight + e.clientY - drag.current.startY);
        }}
        onPointerUp={stop}
        onPointerCancel={stop}
        onLostPointerCapture={stop}
        onDoubleClick={() => resize(tallest(list.current))}
        onKeyDown={(e) => {
          if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault();
            resize(height + (e.key === 'ArrowDown' ? 40 : -40));
          }
        }}
        className="flex h-[10px] cursor-row-resize items-center outline-none"
      >
        <span className={`h-[4px] w-full transition-colors ${grabbed ? 'bg-[#15803d]' : 'bg-ink'}`} />
      </div>
    </div>
  );
}

// Which connection boxes are open (folded to one line otherwise) — remembered in this browser.
const OPEN_KEY = 'media-open-connections';
const connectionKey = (l: MediaLink) => `${l.sheetId}|${l.sceneNumber}|${l.assetId}|${l.action}`;
function loadOpen(): Set<string> {
  try {
    return new Set(JSON.parse(window.localStorage.getItem(OPEN_KEY) ?? '[]') as string[]);
  } catch {
    return new Set();
  }
}

/** When a connection plays, in a few words (for its folded line). */
function playsText(l: MediaLink, asset: MediaAsset): string {
  if (isMarker(l)) return !isStill(asset.kind) && loopOf(l) ? `${MARKER_LABEL} · loops` : MARKER_LABEL;
  const t = timingOf(l);
  // What it does to the media already on, first ("fades out other sounds").
  const controls = t.kind === 'once' ? controlsText(l.action) : '';
  const also = controls ? ` · ${controls}` : '';
  if (t.kind === 'once' && !isStill(asset.kind) && loopOf(l)) return LOOP_WHEN_BADGE + also;
  return t.kind === 'every' ? `${KIND_BADGE.every} · ${WHEN_LABEL[t.when]}` : KIND_BADGE[t.kind] + also;
}

/**
 * The actions a file is connected to, each with × to disconnect it. Each is
 * folded to one line (the action and when it plays) until clicked open — so a
 * long library stays compact but still shows what's connected.
 */
function Connections({ asset, connect }: { asset: MediaAsset; connect: Connect }) {
  const [open, setOpen] = useState<Set<string>>(() => (typeof window === 'undefined' ? new Set() : loadOpen()));
  // Only this scene's: each scene has its own library, so another scene's M-005 is another file.
  const mine = connect.links.filter(
    (l) =>
      l.assetId === asset.id &&
      !!connect.scene &&
      l.sheetId === connect.scene.sheetId &&
      l.sceneNumber === connect.scene.number,
  );
  if (mine.length === 0) return null;
  const current = connect.actions && 'list' in connect.actions ? connect.actions.list : null;
  const toggle = (l: MediaLink) => {
    const next = loadOpen();
    if (next.has(connectionKey(l))) next.delete(connectionKey(l));
    else next.add(connectionKey(l));
    try {
      window.localStorage.setItem(OPEN_KEY, JSON.stringify([...next]));
    } catch {
      // Not remembered.
    }
    setOpen(next);
  };
  return (
    <ul className="mt-1.5 flex flex-col gap-1" aria-label={`Actions ${asset.id} is connected to`}>
      {mine.map((l, i) => {
        const here = connect.scene && l.sheetId === connect.scene.sheetId && l.sceneNumber === connect.scene.number;
        const gone = here && current !== null && !isMarker(l) && !current.includes(l.action);
        const isOpen = open.has(connectionKey(l));
        const reading = readingNow(l.action);
        const unsure = reading && !reading.clear && !l.timing?.kind;
        return (
          <li
            key={i}
            data-connection={l.action}
            className="flex items-start gap-1.5 border-l-4 border-[#3c5eac] bg-[#3c5eac]/10 py-0.5 pl-1.5 font-body text-[11px] text-ink"
          >
            {!isConnected(l) ? (
              // Dragged onto the timeline but not yet given an action: it doesn't play until it has one.
              <span className="min-w-0 flex-1 self-center py-1 italic text-muted-ink">
                On the timeline, not connected yet — pick an action with the ▼ on its bar
              </span>
            ) : isOpen ? (
              <span className="min-w-0 flex-1">
                <button
                  onClick={() => toggle(l)}
                  aria-expanded
                  title="Fold this away to one line"
                  className="flex w-full items-center gap-1 text-left font-label text-[9px] uppercase tracking-wide text-muted-ink hover:text-ink"
                >
                  <span className="text-[8px]">▼</span>
                  Scene {l.sceneNumber}
                  {l.sceneName ? ` · ${l.sceneName}` : ''}
                </button>
                {actionText(l.action)}
                {gone && <span className="text-[#b91c1c]"> — no longer in row 8 of the sheet</span>}
                {isMarker(l) ? (
                  <MarkerControls link={l} asset={asset} connect={connect} />
                ) : (
                  <ActionTimingControls link={l} asset={asset} connect={connect} />
                )}
              </span>
            ) : (
              // Folded: one line — the action, and when it plays.
              <button
                onClick={() => toggle(l)}
                aria-expanded={false}
                title={`${l.action}\nScene ${l.sceneNumber} · ${playsText(l, asset)} — click to open its settings`}
                className="flex min-w-0 flex-1 items-center gap-1 self-center py-1 text-left hover:text-[#3c5eac]"
              >
                <span className="shrink-0 text-[8px]">▶</span>
                <span className="min-w-0 flex-1 truncate">{actionText(l.action)}</span>
                <span
                  className={`shrink-0 font-label text-[9px] uppercase tracking-wide ${
                    gone || unsure ? 'text-[#b91c1c]' : 'text-muted-ink'
                  }`}
                >
                  {gone ? 'Not in sheet' : unsure ? '? Pick when' : playsText(l, asset)}
                </span>
              </button>
            )}
            <button
              onClick={() => connect.onRemove(l)}
              aria-label={`Disconnect ${asset.id} from “${l.action}”`}
              title="Disconnect this file from this action"
              className={`flex shrink-0 items-center justify-center leading-none text-ink hover:bg-[#3c5eac]/20 hover:text-[#b91c1c] ${
                isOpen ? 'h-8 w-8 text-2xl' : 'h-6 w-6 self-center text-lg'
              }`}
            >
              ×
            </button>
          </li>
        );
      })}
    </ul>
  );
}

const SAMPLE_LINE = 'Hello — this is how my replies will sound.';
const selectClass = 'border border-ink bg-paper px-1 py-0.5 font-body text-[11px] text-ink';

/**
 * A connection's kind (read from its action's words), and for an "every time"
 * one: when it fires, what the voice does, and Try it — the sound and a
 * sample line in the scene's voice, with that timing.
 */
function ActionTimingControls({ link, asset, connect }: { link: MediaLink; asset: MediaAsset; connect: Connect }) {
  const timing = timingOf(link);
  const [trying, setTrying] = useState(false);
  const [problem, setProblem] = useState('');
  /** Stops a Try it under way (the button turns into Stop while it plays). */
  const stopper = useRef<AbortController | null>(null);
  // Claude's reading of the action; if it could mean more than one thing, the student picks.
  const reading = readingNow(link.action);
  const unsure = reading && !reading.clear && !link.timing?.kind;
  // "Loop, when user instructs" (video and sound).
  const loopsWhen = timing.kind === 'once' && !isStill(asset.kind) && loopOf(link);
  // An image or video showing in the room now (from Try it or the conversation).
  const shownNow = useShowing().some((m) => m.assetId === asset.id);

  const tryIt = async () => {
    const stop = new AbortController();
    stopper.current = stop;
    const stopped = () => stop.signal.aborted;
    // Stopped from anywhere (its thumbnail's ■ too): the rest of the test doesn't happen.
    const sound = () =>
      stopped()
        ? Promise.resolve()
        : playSound(asset, true).then((how) => {
            if (how === 'stopped') stop.abort();
          });
    const voice = () =>
      stopped() ? Promise.resolve() : (connect.onTryVoice?.(SAMPLE_LINE, stop.signal) ?? Promise.resolve());
    setTrying(true);
    setProblem('');
    try {
      if (timing.kind !== 'every') {
        await sound();
      } else if (timing.when === 'before-reply') {
        // The voice waits for the sound, waits a set time, or starts with it.
        const playing = sound();
        if (timing.voice === 'wait') await playing;
        else if (timing.voice === 'delay')
          await new Promise((r) => {
            const timer = setTimeout(r, Math.max(0, timing.delay) * 1000);
            stop.signal.addEventListener('abort', () => (clearTimeout(timer), r(undefined)), { once: true });
          });
        await Promise.all([voice(), playing]);
      } else if (timing.when === 'reply-start') {
        await Promise.all([sound(), voice()]);
      } else if (timing.when === 'after-reply') {
        await voice();
        await sound();
      } else {
        await sound();
      }
    } catch (err) {
      setProblem(err instanceof Error ? err.message : 'It couldn’t be played.');
    } finally {
      stopper.current = null;
      setTrying(false);
    }
  };
  // Stop: the sound (wherever it's playing) and the sample line, and nothing more of the test.
  const stopTry = () => {
    stopper.current?.abort();
    stopSounds(asset.id);
  };

  return (
    <span className="mt-1 flex flex-col gap-1">
      {unsure && (
        <span className="flex flex-col gap-1 border border-[#3c5eac] bg-paper p-1.5">
          <span>Not sure when this should play — pick one:</span>
          <span className="flex flex-wrap gap-1">
            {(reading.options?.length ? reading.options : ACTION_KINDS).map((k) => (
              <button
                key={k}
                onClick={() => connect.onTiming(link, { kind: k })}
                title={`Plays ${KIND_HELP[k]}`}
                className="border border-[#3c5eac] bg-[#3c5eac]/10 px-1.5 py-0.5 font-label text-[10px] uppercase text-ink hover:bg-[#3c5eac] hover:text-paper"
              >
                {KIND_BADGE[k]}
              </button>
            ))}
          </span>
        </span>
      )}
      <span className="flex flex-wrap items-center gap-1">
        <select
          value={loopsWhen ? 'once-loop' : timing.kind}
          onChange={(e) => {
            const v = e.target.value;
            if (v === 'once-loop') connect.onPlays(link, 'once', true);
            else connect.onPlays(link, v as ActionKind, v === 'once' ? false : undefined);
          }}
          className={`${selectClass} font-label uppercase`}
          title={`Plays ${loopsWhen ? LOOP_WHEN_HELP : KIND_HELP[timing.kind]}`}
          aria-label="When it plays"
          data-when-plays
        >
          {ACTION_KINDS.flatMap((k) => [
            <option key={k} value={k}>
              {KIND_BADGE[k]}
            </option>,
            // A picture just stays up: only video and sound can loop.
            k === 'once' && !isStill(asset.kind) && (
              <option key="once-loop" value="once-loop">
                {LOOP_WHEN_BADGE}
              </option>
            ),
          ])}
        </select>
        {timing.kind === 'every' && (
          <>
            <select
              value={timing.when}
              onChange={(e) => connect.onTiming(link, { when: e.target.value as EveryWhen })}
              className={selectClass}
              title="Each time what happens"
              aria-label="Each time what happens"
            >
              {(Object.keys(WHEN_LABEL) as EveryWhen[]).map((w) => (
                <option key={w} value={w}>
                  {WHEN_LABEL[w]}
                </option>
              ))}
            </select>
            {timing.when === 'before-reply' && (
              <select
                value={timing.voice}
                onChange={(e) => connect.onTiming(link, { voice: e.target.value as VoiceWait })}
                className={selectClass}
                title="What the chatbot's voice does"
                aria-label="What the voice does"
              >
                {(Object.keys(VOICE_LABEL) as VoiceWait[]).map((v) => (
                  <option key={v} value={v}>
                    {VOICE_LABEL[v]}
                  </option>
                ))}
              </select>
            )}
            {timing.when === 'before-reply' && timing.voice === 'delay' && (
              <span className="flex items-center gap-1">
                <input
                  type="number"
                  min={0}
                  max={10}
                  step={0.5}
                  value={timing.delay}
                  onChange={(e) =>
                    connect.onTiming(link, { delay: Math.min(10, Math.max(0, Number(e.target.value) || 0)) })
                  }
                  aria-label="Seconds the voice waits"
                  className={`w-14 ${selectClass}`}
                />
                s
              </span>
            )}
          </>
        )}
        {asset.kind === 'sound' && (
          <button
            onClick={() => (trying ? stopTry() : void tryIt())}
            className={`border border-ink px-1.5 py-0.5 font-label text-[10px] uppercase ${
              trying ? 'bg-ink text-paper hover:bg-ink/80' : 'bg-paper text-ink hover:bg-ink/10'
            }`}
            title={
              trying
                ? 'Stop the sound and the sample line'
                : "Play the sound and a sample line in the scene's voice, with this timing"
            }
          >
            {trying ? '■ Stop' : '▶ Try it'}
          </button>
        )}
        {asset.kind !== 'sound' && (
          <button
            onClick={() => {
              setProblem('');
              if (shownNow) hideVisual(asset.id);
              else
                showVisual({ link, asset, timing, areas: areasOf(link) }, true).catch((err: unknown) =>
                  setProblem(err instanceof Error ? err.message : 'It couldn’t be shown.'),
                );
            }}
            className={`border border-ink px-1.5 py-0.5 font-label text-[10px] uppercase ${
              shownNow ? 'bg-ink text-paper hover:bg-ink/80' : 'bg-paper text-ink hover:bg-ink/10'
            }`}
            title={
              shownNow
                ? 'Hide it — take it out of the room'
                : `Show it in ${areasText(areasOf(link))} of the room (its bars' tracks on the timeline)`
            }
          >
            {/* Both labels share one cell, so the button keeps its "Try it" width while it says Hide. */}
            <span className="grid">
              <span className={`col-start-1 row-start-1 ${shownNow ? 'invisible' : ''}`}>
                ▶ Try it in {areasText(areasOf(link))}
              </span>
              <span className={`col-start-1 row-start-1 text-center ${shownNow ? '' : 'invisible'}`}>■ Hide</span>
            </span>
          </button>
        )}
      </span>
      {problem && <span className="text-[#b91c1c]">{problem}</span>}
    </span>
  );
}

/** The open scene's media actions (row 8): pick one to connect this file to it (or, if it's connected, to disconnect). */
function ActionPicker({ asset, connect, onDone }: { asset: MediaAsset; connect: Connect; onDone: () => void }) {
  const { scene, actions } = connect;
  // A click anywhere else (or Escape) closes it — except on its own Connect with Action button, which toggles it.
  const box = useRef<HTMLDivElement>(null);
  const done = useRef(onDone);
  useEffect(() => {
    done.current = onDone;
  });
  useEffect(() => {
    const away = (e: PointerEvent) => {
      const target = e.target as Element | null;
      if (!target || box.current?.contains(target)) return;
      if (target.closest(`[data-connect-toggle="${CSS.escape(asset.id)}"]`)) return;
      done.current();
    };
    const escape = (e: KeyboardEvent) => e.key === 'Escape' && done.current();
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', away);
      document.removeEventListener('keydown', escape);
    };
  }, [asset.id]);
  const linked = (action: string) =>
    connect.links.some(
      (l) =>
        l.assetId === asset.id &&
        scene &&
        l.sheetId === scene.sheetId &&
        l.sceneNumber === scene.number &&
        l.action === action,
    );
  let body;
  if (!scene) {
    body = (
      <p className="p-1.5 italic text-muted-ink">
        This scene isn&rsquo;t from the Google Sheet, so it has no media actions.
      </p>
    );
  } else if (!actions) {
    body = <p className="p-1.5 italic text-muted-ink">Reading row 8 of the sheet…</p>;
  } else if ('error' in actions) {
    body = <p className="border-l-4 border-[#b91c1c] p-1.5">{actions.error}</p>;
  } else if (actions.list.length === 0) {
    body = (
      <p className="p-1.5 italic text-muted-ink">
        Row 8 (Media Actions in this Scene) is empty for this scene. Write one action per line there.
      </p>
    );
  } else {
    body = (
      <ul role="listbox" aria-label={`Media actions in Scene ${scene.number}`}>
        {actions.list.map((action) => (
          <li key={action}>
            <button
              role="option"
              data-action-option={action}
              aria-selected={linked(action)}
              onClick={() => {
                connect.onToggle(asset.id, action);
                onDone();
              }}
              className="flex w-full items-start gap-1.5 px-1.5 py-1 text-left hover:bg-ink/10"
            >
              <span className="w-3 shrink-0 font-label text-[11px]">{linked(action) ? '✓' : ''}</span>
              <span className="min-w-0 flex-1">{action}</span>
              <span className="shrink-0 font-label text-[9px] uppercase tracking-wide text-muted-ink">
                {readingNow(action)
                  ? readingNow(action)!.clear
                    ? readingNow(action)!.kind === 'once' && readingNow(action)!.loop
                      ? LOOP_WHEN_BADGE
                      : KIND_BADGE[readingNow(action)!.kind]
                    : '? Not sure'
                  : readActionTiming(action).kind === 'once' && wordsSayLoop(action)
                    ? LOOP_WHEN_BADGE
                    : KIND_BADGE[readActionTiming(action).kind]}
              </span>
            </button>
          </li>
        ))}
      </ul>
    );
  }
  return (
    <div ref={box} className="mt-1.5 border-2 border-ink bg-paper font-body text-xs text-ink">
      {/* "Checking the sheet…" shares the title's line, so the list doesn't jump as it comes and goes. */}
      <div className="flex h-6 items-center gap-2 border-b border-hair px-1.5">
        <p className="min-w-0 flex-1 truncate font-label text-[10px] uppercase tracking-wide text-muted-ink">
          {scene ? `Media actions · Scene ${scene.number}${scene.name ? ` · ${scene.name}` : ''}` : 'Media actions'}
        </p>
        <span className="shrink-0 font-body text-[11px] italic leading-none text-muted-ink" aria-live="polite">
          {scene && connect.rereading && actions ? 'Checking the sheet…' : ''}
        </span>
      </div>
      {scene && (
        // Not one of the sheet's actions: plays whenever the timeline's marker is on its bar's stages.
        <button
          role="option"
          data-action-option={MARKER_ACTION}
          aria-selected={linked(MARKER_ACTION)}
          onClick={() => {
            connect.onToggle(asset.id, MARKER_ACTION);
            onDone();
          }}
          className="flex w-full items-start gap-1.5 border-b border-hair px-1.5 py-1.5 text-left hover:bg-ink/10"
          title="Plays (or shows) whenever the timeline's marker is on a stage its bar covers — from stage 1 as the call starts, or wherever the marker moves"
        >
          <span className="w-3 shrink-0 font-label text-[11px]">{linked(MARKER_ACTION) ? '✓' : ''}</span>
          <span className="min-w-0 flex-1 font-medium">▶ Play on marker arrival</span>
          <span className="shrink-0 font-label text-[9px] uppercase tracking-wide text-muted-ink">No action needed</span>
        </button>
      )}
      <div className={scene && connect.rereading && actions ? 'opacity-50' : ''}>{body}</div>
    </div>
  );
}

/**
 * One file's thumbnail (176px wide). An image shows
 * itself; a video its first frame, and plays (or pauses) when clicked; a
 * sound shows the sound icon, and plays when clicked. The file is only
 * opened once the row scrolls near view.
 */
function Thumbnail({
  asset,
  folder,
  show,
  root,
  onPlay,
}: {
  asset: MediaAsset;
  folder: MediaFolder;
  show: boolean;
  root: React.RefObject<HTMLUListElement | null>;
  onPlay: (el: HTMLMediaElement) => void;
}) {
  const box = useRef<HTMLButtonElement>(null);
  const media = useRef<HTMLVideoElement & HTMLAudioElement>(null);
  const [near, setNear] = useState(false);
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [paused, setPaused] = useState(true);

  useEffect(() => {
    if (!show || near || !box.current) return;
    const seen = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && setNear(true), {
      root: root.current,
      rootMargin: '200px 0px',
    });
    seen.observe(box.current);
    return () => seen.disconnect();
  }, [show, near, root]);

  const fileRef = useRef<File | null>(null);
  // A video the browser can't play: a still of its first frame, made by ffmpeg on this computer.
  const [still, setStill] = useState<string | null>(null);
  const [stillProblem, setStillProblem] = useState('');
  const stillAsked = useRef(false);
  const makeStill = async () => {
    const file = fileRef.current;
    if (!file || stillAsked.current) return;
    stillAsked.current = true;
    try {
      const image =
        (await loadThumbnail(asset.id, file, asset.path)) ?? (await makeThumbnail(asset.id, file, asset.path));
      setStill(URL.createObjectURL(image));
    } catch (err) {
      setStillProblem(err instanceof Error ? err.message : 'No thumbnail could be made.');
    }
  };
  useEffect(
    () => () => {
      if (still) URL.revokeObjectURL(still);
    },
    [still],
  );

  useEffect(() => {
    if (!show || !near) return;
    let made: string | null = null;
    let gone = false;
    openMediaFile(folder, asset.path)
      .then((file) => {
        if (gone) return;
        fileRef.current = file;
        made = URL.createObjectURL(file);
        setUrl(made);
      })
      .catch(() => !gone && setFailed(true));
    return () => {
      gone = true;
      if (made) URL.revokeObjectURL(made);
      setUrl(null);
    };
  }, [show, near, folder, asset.path]);

  // A video's first frame, kept as a picture: the player itself is only made while it plays. Each live
  // video holds one of the few video decoders Chrome has — a library full of them (and the room's) runs
  // out, and players then show black or white.
  const [frame, setFrame] = useState<string | null>(null);
  const [live, setLive] = useState(false);
  const playWhenReady = useRef(false);
  const capture = (v: HTMLVideoElement) => {
    if (frame || !v.videoWidth) return;
    const k = Math.min(1, 352 / v.videoWidth);
    const c = document.createElement('canvas');
    c.width = Math.round(v.videoWidth * k);
    c.height = Math.round(v.videoHeight * k);
    c.getContext('2d')?.drawImage(v, 0, 0, c.width, c.height);
    c.toBlob((b) => b && setFrame(URL.createObjectURL(b)), 'image/jpeg', 0.8);
  };
  useEffect(
    () => () => {
      if (frame) URL.revokeObjectURL(frame);
    },
    [frame],
  );

  // Its sound playing elsewhere — a Try it, or the conversation: Stop here stops that too.
  const [playingElsewhere, setPlayingElsewhere] = useState(false);
  useEffect(() => onSoundsChange(() => setPlayingElsewhere(isSoundPlaying(asset.id))), [asset.id]);

  // A sound stops (back to its start); a video pauses where it is.
  const stops = asset.kind === 'sound';
  const toggle = () => {
    if (playingElsewhere) {
      stopSounds(asset.id);
      return;
    }
    // Only its first frame showing: make the player, and play once it's ready.
    if (asset.kind === 'video' && frame && !live) {
      playWhenReady.current = true;
      setLive(true);
      return;
    }
    const el = media.current;
    if (!el) return;
    if (el.paused) {
      onPlay(el);
      void el.play();
    } else {
      el.pause();
      if (stops) el.currentTime = 0;
    }
  };

  const playable = (asset.kind !== 'image' && Boolean(url) && !failed) || playingElsewhere;
  // Shown as playing: its own player, or its sound playing elsewhere.
  const quiet = paused && !playingElsewhere;
  const label = `${asset.id} ${asset.name}`;
  return (
    <button
      ref={box}
      type="button"
      onClick={playable ? toggle : undefined}
      disabled={!playable && asset.kind !== 'image'}
      aria-label={playable ? `${quiet ? 'Play' : stops ? 'Stop' : 'Pause'} ${label}` : label}
      className={`relative aspect-video w-[176px] shrink-0 overflow-hidden border border-ink ${asset.kind === 'sound' ? 'bg-paper' : 'bg-ink/90'} ${playable ? 'cursor-pointer' : 'cursor-default'}`}
    >
      {asset.kind === 'image' && url && (
        // A local file (object URL), so next/image's optimising doesn't apply.
        // eslint-disable-next-line @next/next/no-img-element
        <img src={url} alt="" className="h-full w-full object-contain" />
      )}
      {asset.kind === 'video' && frame && !live && (
        // Its first frame, as a picture (a local object URL, so next/image's optimising doesn't apply).
        // eslint-disable-next-line @next/next/no-img-element
        <img src={frame} alt="" className="h-full w-full object-contain" />
      )}
      {asset.kind === 'video' && url && (!frame || live) && (
        <video
          ref={media}
          src={url}
          preload="metadata"
          playsInline
          // Show the first frame (some browsers stay blank until asked for a moment of it).
          onLoadedMetadata={(e) => {
            if (e.currentTarget.currentTime === 0) e.currentTarget.currentTime = 0.001;
          }}
          // The first frame is up: keep it as a picture (the player then goes, until it's played).
          onSeeked={(e) => !live && capture(e.currentTarget)}
          onCanPlay={(e) => {
            if (!playWhenReady.current) return;
            playWhenReady.current = false;
            onPlay(e.currentTarget);
            void e.currentTarget.play();
          }}
          onPlay={() => setPaused(false)}
          onPause={() => setPaused(true)}
          onEnded={() => setPaused(true)}
          onError={() => {
            setFailed(true);
            if (asset.kind === 'video') void makeStill();
          }}
          className="h-full w-full object-contain"
        />
      )}
      {still && (
        <>
          {/* A local image (object URL), so next/image's optimising doesn't apply. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={still} alt="" className="absolute inset-0 h-full w-full object-contain" />
          <span className="absolute bottom-0 left-0 whitespace-nowrap bg-paper/90 px-1 font-label text-[8px] uppercase tracking-wide text-ink">
            Still · plays in TouchDesigner
          </span>
        </>
      )}
      {asset.kind === 'sound' && (
        <span className="flex h-full flex-col items-center justify-center">
          <span className="font-label text-[11px] uppercase text-ink">♪ Sound</span>
          {url && (
            <audio
              ref={media}
              src={url}
              preload="none"
              onPlay={() => setPaused(false)}
              onPause={() => setPaused(true)}
              onEnded={() => setPaused(true)}
              onError={() => setFailed(true)}
            />
          )}
        </span>
      )}
      {playable && (
        <span
          className="absolute bottom-1 right-1 flex h-6 w-6 items-center justify-center border border-ink bg-paper text-[12px] leading-none text-ink"
          aria-hidden="true"
        >
          {quiet ? '▶' : stops ? '■' : '❚❚'}
        </span>
      )}
      {failed && !still && (
        <span
          className="absolute inset-0 flex flex-col items-center justify-center bg-paper/90 px-1 text-center font-body text-[9px] text-ink"
          title={stillProblem || undefined}
        >
          Can&rsquo;t preview here
          {stillProblem && <span className="mt-0.5 text-[8px] text-muted-ink">{stillProblem}</span>}
        </span>
      )}
      {asset.status === 'missing' && (
        <span className="absolute inset-0 flex items-center justify-center bg-paper font-label text-[9px] uppercase text-muted-ink">
          Missing
        </span>
      )}
    </button>
  );
}

/** A small green tick (used in the open scene) or red cross (not used), beside a thumbnail. */
function InScene({ used }: { used: boolean }) {
  return (
    <span
      className={`-ml-2 self-center font-label text-sm font-bold leading-none ${used ? 'text-[#15803d]' : 'text-[#dc2626]'}`}
      role="img"
      aria-label={used ? 'Used in this scene' : 'Not used in this scene'}
      title={used ? 'Used in this scene' : 'Not used in this scene'}
    >
      {used ? '\u2713' : '\u2715'}
    </span>
  );
}

/** A text or colour item's thumbnail: the words, white on black, or the colour itself — as the room shows it. */
function MadeThumbnail({ asset }: { asset: MediaAsset }) {
  if (asset.kind === 'disco') {
    // Its settings, pulsing to pretend beats (the room's own pulse with the music).
    return (
      <span className="block aspect-video w-[176px] shrink-0 overflow-hidden border border-ink bg-black">
        <DiscoPreview value={asset.value} />
      </span>
    );
  }
  if (asset.kind === 'spotlight') {
    // Scene 0's spotlight (circle or ring), live (slowly breathing), as the room shows it.
    return (
      <span className="block aspect-video w-[176px] shrink-0 overflow-hidden border border-ink bg-black">
        <SpotlightCircle ring={isRingSpotlight(asset.value)} id={asset.id} />
      </span>
    );
  }
  if (asset.kind === 'character') {
    // The character itself, live: it moves whenever the chatbot speaks. A phone sits on a checkerboard,
    // which shows where it's see-through.
    return (
      <span
        className={`block aspect-video w-[176px] shrink-0 overflow-hidden border border-ink ${characterLook(asset.value) === 'phone' ? CHECKERBOARD : 'bg-black'}`}
      >
        <AiCharacter value={asset.value} />
      </span>
    );
  }
  if (asset.kind === 'color') {
    return (
      <span
        className="flex aspect-video w-[176px] shrink-0 items-end border border-ink p-1"
        style={{ background: asset.value || '#000' }}
        title={asset.value}
      >
        <span className="bg-paper/90 px-1 font-label text-[9px] uppercase tracking-wide text-ink">{asset.value}</span>
      </span>
    );
  }
  return (
    <span
      className="flex aspect-video w-[176px] shrink-0 items-center justify-center overflow-hidden whitespace-pre-wrap border border-ink bg-ink p-2 text-center font-body text-[11px] leading-snug text-paper"
      title={asset.value}
    >
      {asset.value || '(no text)'}
    </span>
  );
}

/**
 * An AI character's colour: Spectrum (its multi-colour look, value '') or one colour from the picker.
 * A setting of the character — every scene it's placed in shows it in this colour.
 */
function CharacterColour({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const one = /^#[0-9a-f]{6}$/i.test(value);
  const pill = 'border border-ink px-2 py-0.5 font-label text-[10px] uppercase tracking-wide';
  return (
    <span className="mt-1 flex flex-wrap items-center gap-1.5" onPointerDown={(e) => e.stopPropagation()}>
      <span className="font-label text-[10px] uppercase tracking-wide text-muted-ink">Colour</span>
      <button
        onClick={() => onChange('')}
        aria-pressed={!one}
        title="Its multi-colour look"
        className={`${pill} ${one ? 'bg-paper text-ink hover:bg-ink/10' : 'bg-ink text-paper'}`}
      >
        Spectrum
      </button>
      <input
        type="color"
        value={one ? value : '#36d6ff'}
        onChange={(e) => onChange(e.target.value)}
        aria-label="AI character colour"
        title="Pick one colour"
        className={`h-6 w-9 cursor-pointer border bg-paper ${one ? 'border-ink outline outline-2 outline-ink' : 'border-ink'}`}
      />
      {one && <span className="font-label text-[10px] uppercase text-muted-ink">{value}</span>}
    </span>
  );
}

/**
 * What + Make offers: an AI phone is an AI character on a phone's screen (kind 'character'); a spotlight
 * ring is the spotlight with a dark centre (kind 'spotlight', value 'ring').
 */
type MadeKind = 'text' | 'color' | 'character' | 'phone' | 'ring' | 'disco';
const MAKE_LABEL: Record<MadeKind, string> = {
  text: 'Text',
  color: 'Colour',
  character: 'AI Character',
  phone: 'AI Phone',
  ring: 'Spotlight ring',
  disco: 'Disco',
};
/** Grey and white squares behind a see-through item: where it's transparent. */
const CHECKERBOARD = 'bg-[conic-gradient(#d4d4d4_25%,#fff_0_50%,#d4d4d4_0_75%,#fff_0)] bg-[length:16px_16px]';

/** + Text / + Colour / + AI Character: a title, caption, colour wash or voice character for the room — no file needed. */
function MakeItem({ onAdd }: { onAdd: (kind: MadeKind, name: string, value: string) => Promise<void> }) {
  const [making, setMaking] = useState<MadeKind | null>(null);
  const [name, setName] = useState('');
  const [value, setValue] = useState('');
  const open = (kind: MadeKind) => {
    setMaking(making === kind ? null : kind);
    setName('');
    setValue(kind === 'color' ? '#0b1d36' : kind === 'disco' ? discoValue(DISCO_DEFAULTS) : '');
  };
  const small = 'border border-ink px-2.5 py-1 font-label text-[10px] uppercase tracking-wide';
  const ready =
    making === 'character' || making === 'phone' || making === 'ring' || making === 'disco' ? true : making === 'color' ? /^#[0-9a-f]{6}$/i.test(value) : value.trim() !== '';
  return (
    <div className="flex flex-col gap-1.5" data-tour="media-make">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="font-label text-[10px] uppercase tracking-wide text-muted-ink">Make</span>
        {(['text', 'color', 'character', 'phone', 'ring', 'disco'] as const).map((k) => (
          <button
            key={k}
            onClick={() => open(k)}
            aria-expanded={making === k}
            className={`${small} ${making === k ? 'bg-ink text-paper' : 'bg-paper text-ink hover:bg-ink/10'}`}
          >
            + {MAKE_LABEL[k]}
          </button>
        ))}
      </div>
      {making && (
        <div className="flex flex-col gap-1.5 border border-ink p-2">
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={
              making === 'text'
                ? 'Name, e.g. Welcome title'
                : making === 'character'
                  ? 'Name, e.g. Maya (blue)'
                  : making === 'phone'
                    ? 'Name, e.g. Maya on the phone'
                  : making === 'ring'
                    ? 'Name, e.g. Spotlight ring'
                  : making === 'disco'
                    ? 'Name, e.g. Party lights'
                  : 'Name, e.g. Night blue'
            }
            aria-label="Name"
            className="border border-ink bg-paper px-2 py-1 font-body text-xs text-ink"
          />
          {making === 'disco' ? (
            <span className="flex flex-col gap-2">
              <span className="flex items-stretch gap-2">
                <span className="block aspect-video w-[140px] shrink-0 overflow-hidden border border-ink bg-black">
                  <DiscoPreview value={value} />
                </span>
                <span className="flex flex-col justify-center gap-1 font-body text-[11px] text-muted-ink">
                  Solid bright colours pulsing with the music, a different area each beat. Put it on every area that
                  should join in (any zone); it stays dark until music plays. The preview pretends the music.
                </span>
              </span>
              <DiscoSettingsPanel value={value} onChange={setValue} />
            </span>
          ) : making === 'ring' ? (
            <span className="flex items-stretch gap-2">
              <span className="block aspect-video w-[140px] shrink-0 overflow-hidden border border-ink bg-black">
                <SpotlightCircle ring />
              </span>
              <span className="flex flex-col justify-center gap-1 font-body text-[11px] text-muted-ink">
                The spotlight with a dark centre: only its ring of coloured light, with waves pulsing out. Put it on the
                room drawing like the spotlight circle.
              </span>
            </span>
          ) : making === 'character' || making === 'phone' ? (
            <span className="flex items-stretch gap-2">
              <span
                className={`block aspect-video w-[140px] shrink-0 overflow-hidden border border-ink ${making === 'phone' ? CHECKERBOARD : 'bg-black'}`}
              >
                <AiCharacter value={characterValue(making === 'phone' ? 'phone' : 'orb', value)} />
              </span>
              <span className="flex flex-col justify-center gap-1 font-body text-[11px] text-muted-ink">
                {making === 'phone'
                  ? 'On a phone’s screen, moving with the chatbot’s voice. See-through around the phone (black in the room).'
                  : 'Moves with the chatbot’s voice.'}
                <CharacterColour value={value} onChange={setValue} />
              </span>
            </span>
          ) : making === 'text' ? (
            <textarea
              value={value}
              onChange={(e) => setValue(e.target.value)}
              placeholder="The words to show, e.g. Welcome to the clinic"
              aria-label="Text to show"
              rows={3}
              className="border border-ink bg-paper px-2 py-1 font-body text-xs text-ink"
            />
          ) : (
            <span className="flex items-center gap-2">
              <input
                type="color"
                value={/^#[0-9a-f]{6}$/i.test(value) ? value : '#000000'}
                onChange={(e) => setValue(e.target.value)}
                aria-label="Colour"
                className="h-8 w-12 cursor-pointer border border-ink bg-paper"
              />
              <input
                value={value}
                onChange={(e) => setValue(e.target.value)}
                aria-label="Colour as hex"
                className="w-24 border border-ink bg-paper px-2 py-1 font-label text-xs uppercase text-ink"
              />
            </span>
          )}
          <span className="flex gap-1.5">
            <button
              onClick={() => void onAdd(making, name, value).then(() => setMaking(null))}
              disabled={!ready}
              className={`${small} bg-ink text-paper disabled:border-hair disabled:bg-hair disabled:text-muted-ink`}
            >
              Add to Library
            </button>
            <button onClick={() => setMaking(null)} className={`${small} bg-paper text-ink hover:bg-ink/10`}>
              Cancel
            </button>
          </span>
        </div>
      )}
    </div>
  );
}

/**
 * Settings for "on marker arrival": when it plays is the bar's place on the timeline, so only
 * whether a video or sound loops while the marker is on its bar (a picture, text or colour just stays).
 */
function MarkerControls({ link, asset, connect }: { link: MediaLink; asset: MediaAsset; connect: Connect }) {
  return (
    <span className="mt-1 flex flex-col gap-1 not-italic">
      <span className="text-muted-ink">
        Plays whenever the timeline&rsquo;s marker is on a stage its bar covers — from the call&rsquo;s first stage,
        or wherever the marker moves — and comes down when the marker leaves.
      </span>
      {!isStill(asset.kind) && (
        <label className="flex items-center gap-1.5">
          <input
            type="checkbox"
            checked={loopOf(link)}
            onChange={(e) => connect.onPlays(link, timingOf(link).kind, e.target.checked)}
          />
          Loop while the marker is on its bar
        </label>
      )}
    </span>
  );
}
