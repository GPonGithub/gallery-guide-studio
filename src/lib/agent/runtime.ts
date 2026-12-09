import { isHosted } from '@/lib/serverKeys';
import { randomUUID } from 'node:crypto';
import { generateText, Output, streamText, type ModelMessage, type SystemModelMessage } from 'ai';
import { z } from 'zod';
import { anthropicModel } from '@/lib/anthropicModel';
import { findStage } from './flow';
import { SentenceSplitter } from './sentences';
import { replaceWrittenLaughter, SpokenTextFilter } from './spokenText';
import {
  END,
  type AgentEvent,
  type AgentFlow,
  type ChatTurn,
  type Cue,
  type CueEvent,
  type CuePayload,
  type CueStatus,
  type RememberedItem,
  type RoomMedia,
  type Exit,
  type SceneJump,
  type SessionState,
  type Stage,
  type TurnRequest,
  type TurnResponse,
} from './types';

/**
 * One conversational turn:
 *   1. ANALYSE (fast model) — proposes collected values, an exit, whether
 *      the goal is met, whether the caller is off topic.
 *   2. APPLY (plain code) — keeps only what the flow defines, moves stage,
 *      fires TouchDesigner cues.
 *   3. RESPOND (main model) — talks freely, inside the current stage's goal.
 *   4. MOMENTS (fast model, only if any are defined) — judges plain-English
 *      cue moments against what was actually just said.
 */

const FAST_MODEL = 'claude-haiku-4-5-20251001';
/** Writes the replies when Fast replies is on (TurnRequest.fastReplies). */
const FAST_REPLY_MODEL = 'claude-haiku-5-5';
// Enough context to read the latest reply; more just slows the analysis down.
const HISTORY_FOR_ANALYSIS = 8;
const CUE_TIMEOUT_MS = 800;
const OFF_TOPIC_ESCALATE = 3;
// Newer Claude models may think silently before writing — a pause the caller
// hears as dead air. A voice turn needs the first words fast, so it's off.
const NO_THINKING = { anthropic: { thinking: { type: 'disabled' as const } } };

type Model = ReturnType<typeof anthropicModel>;

async function timed<T>(timings: string[], label: string, work: Promise<T>): Promise<T> {
  const start = Date.now();
  try {
    return await work;
  } finally {
    timings.push(`${label} ${((Date.now() - start) / 1000).toFixed(1)}s`);
  }
}

/** The patient's remembered information, one line each, with the scene it came from. */
const MEDIA_NOUN: Record<RoomMedia['kind'], string> = {
  image: 'picture',
  video: 'video',
  sound: 'sound',
  text: 'words on a screen',
  color: 'coloured light',
  character: 'animated character that moves with your voice',
  spotlight: 'white spotlight circle',
  disco: 'bright colours pulsing with the music',
};

/** The room's media, for the prompts: what each action is, and whether it's showing now. */
function mediaLines(media: RoomMedia[]): string {
  return media
    .map((m) => {
      const state =
        m.change === 'appearing'
          ? m.kind === 'sound'
            ? ', STARTING NOW as you reply'
            : ', APPEARING NOW as you reply'
          : m.change === 'removing'
            ? m.kind === 'sound'
              ? ', STOPPING NOW as you reply'
              : ', COMING DOWN NOW as you reply'
            : m.showing
              ? m.kind === 'sound'
                ? ', playing now'
                : ', showing now'
              : '';
      return `- [${MEDIA_NOUN[m.kind]}${state}] ${m.action}`;
    })
    .join('\n');
}

function memoryLines(memory: RememberedItem[]): string {
  return memory.map((m) => `- ${m.label}: ${m.value} (${m.scene})`).join('\n');
}

function transcript(history: ChatTurn[]): string {
  return history.map((t) => `${t.role === 'user' ? 'CALLER' : 'AGENT'}: ${t.text}`).join('\n');
}

/**
 * Exits the caller can already take from here although they belong to a later stage: the stages this one
 * leads to on its own once each goal is met (1 → 2 → 3 …), and their exits taken by the caller's words.
 * Asking straight away for what a later stage offers ("let's look at an example", while still being
 * greeted) goes there, instead of waiting until every stage before it has been finished. Numbered L1, L2…
 */
export function lookAheadExits(flow: AgentFlow, stage: Stage): Exit[] {
  const own = new Set([...stage.exits, ...flow.globalExits].map((e) => `${e.to}|${e.when}`));
  const seen = new Set([stage.code]);
  const found: Exit[] = [];
  let at: Stage | undefined = stage;
  for (let hops = 0; at && hops < 6; hops++) {
    const next: Exit | undefined = at.exits.find((e) => e.onComplete) ?? (at.exits.length === 1 ? at.exits[0] : undefined);
    if (!next || next.to === END || seen.has(next.to)) break;
    at = findStage(flow, next.to);
    if (!at) break;
    seen.add(at.code);
    for (const e of at.exits) {
      if (e.onComplete || !e.when.trim() || e.to === stage.code || own.has(`${e.to}|${e.when}`)) continue;
      own.add(`${e.to}|${e.when}`);
      found.push(e);
    }
  }
  return found;
}

function exitLabel(flow: AgentFlow, exit: Exit): string {
  return exit.to === END ? 'END the conversation' : `stage ${exit.to} (${findStage(flow, exit.to)?.name ?? '?'})`;
}

// --- 1. ANALYSE ------------------------------------------------------------

// What the analysis proposes. `exit.id` is S1, S2… (this stage's exits), G1, G2… (global ones), L1, L2…
// (a later stage's) or J1, J2… (another scene, row 12 of the sheet), as numbered in the prompt.
export type Analysis = {
  slots: { name: string; value: string }[];
  /** For the patient's later scenes ("Information saved from the scene"). */
  saves: { label: string; value: string }[];
  exit: { id: string } | null;
  goalMet: boolean;
  offTopic: boolean;
};

/**
 * The analysis answers in a few short plain lines rather than JSON — e.g.
 * "SET patient_name = Graham" / "EXIT S2" / "GOAL MET" — because every word
 * it writes is time the caller spends waiting. Unknown lines are ignored. It
 * sometimes copies an exit from its list instead ("S1: → stage 2A"): one such
 * line counts as that exit; several are just the list, and don't.
 */
export function parseAnalysis(text: string): Analysis {
  const analysis: Analysis = { slots: [], saves: [], exit: null, goalMet: false, offTopic: false };
  const unquote = (v: string) => v.trim().replace(/^["']|["']$/g, '');
  const copied = new Set<string>();
  for (const raw of text.split('\n')) {
    const line = raw.trim().replace(/^[-*•`\s]+/, '').replace(/[*`\s]+$/, '');
    const set = /^SET\s+([\w.-]+)\s*[=:]\s*(.+)$/i.exec(line);
    const save = /^SAVE\s+(.+?)\s*[=:]\s*(.+)$/i.exec(line);
    const exit = /^EXIT\b[\s:=→-]*([SGLJ]\d+)\b/i.exec(line);
    const copiedExit = /^([SGLJ]\d+)\b/i.exec(line);
    if (set) analysis.slots.push({ name: set[1], value: unquote(set[2]) });
    else if (save) analysis.saves.push({ label: unquote(save[1]).toLowerCase(), value: unquote(save[2]) });
    else if (exit) analysis.exit ??= { id: exit[1].toUpperCase() };
    else if (copiedExit) copied.add(copiedExit[1].toUpperCase());
    else if (/^GOAL\s+MET\b/i.test(line)) analysis.goalMet = true;
    else if (/^OFF[\s-]?TOPIC\b/i.test(line)) analysis.offTopic = true;
  }
  if (!analysis.exit && copied.size === 1) analysis.exit = { id: [...copied][0] };
  return analysis;
}

async function analyse(
  model: Model,
  flow: AgentFlow,
  stage: Stage,
  state: SessionState,
  history: ChatTurn[],
  userText: string,
  memory: RememberedItem[],
  savedHere: { label: string; value: string }[],
  media: RoomMedia[],
  jumps: SceneJump[],
  abortSignal?: AbortSignal,
): Promise<Analysis> {
  const value = (name: string) => state.slots[name] ?? '(not yet)';
  const stageSlots = stage.collect
    .map((s) => `- ${s.name}${s.required ? ' [required]' : ''}: ${s.description} — current: ${value(s.name)}`)
    .join('\n');
  const otherStages = flow.stages.filter((st) => st.code !== stage.code).flatMap((st) => st.collect);
  const otherSlots = otherStages
    .filter((s) => !state.slots[s.name])
    .map((s) => `- ${s.name}: ${s.description}`)
    .join('\n');
  // Shown with their values so a correction ("actually it's…") can replace them.
  const recordedSlots = otherStages
    .filter((s) => state.slots[s.name])
    .map((s) => `- ${s.name}: ${state.slots[s.name]}`)
    .join('\n');
  const exits = [
    ...stage.exits.map(
      (e, i) =>
        `S${i + 1}: → ${exitLabel(flow, e)} — ${
          e.onComplete ? 'once the goal is met, or as soon as the caller asks to move on to what that stage covers' : `when ${e.when}`
        }`,
    ),
    ...flow.globalExits.map((e, i) => `G${i + 1}: → ${exitLabel(flow, e)} — when ${e.when}`),
    // A later stage's own exits: the caller can ask for them now, skipping the stages in between.
    ...lookAheadExits(flow, stage).map((e, i) => `L${i + 1}: → ${exitLabel(flow, e)} — when ${e.when}`),
    // Another scene altogether (row 12): whatever its condition describes, said in any words, by anyone speaking.
    ...jumps.map(
      (j, i) =>
        `J${i + 1}: → leave this scene for scene ${j.scene} (${j.name}) — when ${j.when} (any quoted words are only an ` +
          'example: take it whenever the caller says anything that means the same, in any words, whoever is speaking)',
    ),
  ].join('\n');

  const { text } = await generateText({
    model,
    abortSignal,
    providerOptions: NO_THINKING,
    temperature: 0,
    system:
      "You track the state of a voice conversation for a goal-driven agent. You do NOT reply to the caller. " +
      "From the caller's latest message, in context, write only the lines below that apply — nothing else:\n" +
      'SET <name> = <value>   for each listed piece of information the caller has now given (exact name; short plain ' +
      'value, e.g. Tuesday, Dr Smith, no). Include information for later stages if they volunteer it. Only what they ' +
      'actually said or clearly confirmed, never guesses; a vague answer ("whenever", "not sure") is not a value. If ' +
      'they correct or change something already recorded ("sorry, it\'s actually…"), SET it again with the new value.\n' +
      "EXIT <id>              if their message clearly matches an exit's condition. An exit marked \"once the goal is " +
      'met" happens by itself when the goal is met; choose it only when the caller asks to move on to what that next ' +
      'stage covers (e.g. asks about its topic) before this goal is met. Write the word EXIT and just the id, e.g. ' +
      'EXIT S1; never copy the line from the list of exits.\n' +
      "GOAL MET               only if this stage's goal is now fully achieved (including anything the agent must " +
      'confirm). A goal that waits for the caller to say or do something (greet, answer, arrive) is achieved as ' +
      'soon as their message does it.\n' +
      "OFF TOPIC              if the message has nothing to do with this stage's goal and matches no exit (asking " +
      'to see or hear something the room can show — listed under IN THE ROOM — is never off topic).\n' +
      (flow.saveInfo?.trim()
        ? 'SAVE <Label> = <value> for anything the caller has now said or confirmed that "INFORMATION TO SAVE" asks ' +
          'for — a short label in Title Case (e.g. Preferred Doctor, Appointment Date, Appointment Time, Insurance ' +
          'Provider, Appointment Confirmed, Text Reminder Requested; reuse a label already used for the same thing, so a ' +
          'changed answer replaces the old one) and the value in a few plain words: dates in full (October 22, 2026), ' +
          'times like 10:30 a.m., Yes or No for a confirmation or a request. Only what they actually said or ' +
          'confirmed — never a guess, never a detail they haven\'t given. If they correct something already saved, ' +
          'SAVE it again under the same label with the corrected value.\n'
        : '') +
      'If none apply, write NONE.',
    prompt: [
      `CURRENT STAGE ${stage.code}: ${stage.name}`,
      `GOAL: ${stage.goal}`,
      stage.instructions ? `INSTRUCTIONS TO THE AGENT: ${stage.instructions}` : '',
      `INFORMATION THIS STAGE NEEDS:\n${stageSlots || '(none)'}`,
      otherSlots ? `INFORMATION LATER STAGES NEED (record if volunteered):\n${otherSlots}` : '',
      recordedSlots ? `ALREADY RECORDED IN OTHER STAGES (SET again if the caller corrects one):\n${recordedSlots}` : '',
      `EXITS:\n${exits || '(none)'}`,
      flow.knowledge?.trim()
        ? `REFERENCE INFORMATION (use it to judge whether an answer is real — e.g. a doctor who isn't listed is not a valid answer):\n${flow.knowledge.trim()}`
        : '',
      flow.canUse?.trim() ? `ALSO AVAILABLE IN THIS SCENE:\n${flow.canUse.trim()}` : '',
      media.length > 0 ? `IN THE ROOM (media the scene can show or play):\n${mediaLines(media)}` : '',
      memory.length > 0
        ? `ALREADY KNOWN FROM THE PATIENT'S EARLIER SCENES (counts as given — use it for SET lines where it fits; where it differs from the reference information, it is the newer and correct one):\n${memoryLines(memory)}`
        : '',
      flow.saveInfo?.trim()
        ? `INFORMATION TO SAVE (for the patient's later scenes):\n${flow.saveInfo.trim()}` +
          (savedHere.length > 0
            ? `\nALREADY SAVED IN THIS SCENE (reuse the label; SAVE again if the caller corrects one):\n${savedHere.map((it) => `- ${it.label} = ${it.value}`).join('\n')}`
            : '')
        : '',
      `CONVERSATION SO FAR:\n${transcript(history.slice(-HISTORY_FOR_ANALYSIS)) || '(nothing yet)'}`,
      `CALLER'S LATEST MESSAGE: ${userText}`,
    ]
      .filter(Boolean)
      .join('\n\n'),
    maxOutputTokens: 150,
  });
  return parseAnalysis(text);
}

// --- 2. APPLY ---------------------------------------------------------------

/**
 * Where cues go — never anywhere from a hosted copy: its server can't reach
 * TouchDesigner on a student's computer anyway, and on a public site it
 * mustn't send requests to whatever address someone types in. Cues are
 * still shown in the app, as with no address set.
 */
function tdAddress(flow: AgentFlow): string {
  return isHosted ? '' : flow.tdUrl.trim();
}

/** POSTs one cue's message to TouchDesigner; never throws. */
async function postCue(url: string, payload: CuePayload): Promise<CueStatus> {
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(CUE_TIMEOUT_MS),
    });
    return res.ok ? 'sent' : 'failed';
  } catch {
    return 'failed';
  }
}

class Turn {
  events: AgentEvent[] = [];
  private cueSends: Promise<void>[] = [];
  /** Told about each cue the moment it fires, and again when TouchDesigner has answered. */
  onCue: ((cue: CueEvent) => void) | null = null;
  /** Set when this turn moved stage — tells the responder to bridge naturally. */
  arrivedFrom: { stage: Stage; reason: string } | null = null;

  constructor(
    private flow: AgentFlow,
    public state: SessionState,
    private holdCues = false,
    private jumps: SceneJump[] = [],
  ) {}

  stage(): Stage | undefined {
    return findStage(this.flow, this.state.stageCode);
  }

  fireCue(cue: Cue, trigger: string) {
    const url = tdAddress(this.flow);
    // The message as things stand at this moment (stage and information so far).
    const payload: CuePayload = {
      cue: cue.name,
      trigger,
      stage: this.state.stageCode,
      sessionId: this.state.sessionId,
      slots: { ...this.state.slots },
    };
    const event: CueEvent = {
      type: 'cue',
      id: randomUUID(),
      name: cue.name,
      trigger,
      status: !url ? 'logged' : this.holdCues ? 'pending' : 'sending',
      payload,
    };
    this.events.push(event);
    this.onCue?.({ ...event });
    if (event.status !== 'sending') return;
    // Sent from the server (works for every client, no mixed-content
    // blocking); never allowed to hold up or break the conversation.
    this.cueSends.push(
      postCue(url, payload).then((status) => {
        event.status = status;
        this.onCue?.({ ...event });
      }),
    );
  }

  fireStageCues(stage: Stage, on: 'enter' | 'complete' | 'exit') {
    for (const cue of stage.cues) if (cue.on === on) this.fireCue(cue, `${on} ${stage.code}`);
  }

  setSlot(name: string, value: string) {
    const isNew = !this.state.slots[name];
    this.state.slots[name] = value;
    this.events.push({ type: 'slot', name, value });
    if (!isNew) return;
    const allCues = [...this.flow.globalCues, ...this.flow.stages.flatMap((s) => s.cues)];
    for (const cue of allCues) if (cue.on === 'slot' && cue.slot === name) this.fireCue(cue, `slot ${name}`);
  }

  /** Leaves this scene for another one (row 12): this conversation ends here, and the app opens that scene. */
  jumpTo(jump: SceneJump) {
    const from = this.stage();
    if (from) this.fireStageCues(from, 'exit');
    this.state.ended = true;
    this.state.jumpTo = jump;
    this.events.push({ type: 'end', reason: `going to scene ${jump.scene} (${jump.name}) — ${jump.when}` });
  }

  moveTo(exit: Exit, reason: string) {
    const from = this.stage();
    if (from) this.fireStageCues(from, 'exit');
    if (exit.to === END) {
      this.state.ended = true;
      this.events.push({ type: 'end', reason });
      return;
    }
    const to = findStage(this.flow, exit.to);
    if (!to) {
      this.events.push({ type: 'rejected', text: `Exit points to stage "${exit.to}", which doesn't exist.` });
      return;
    }
    this.events.push({ type: 'stage', from: from?.code ?? '?', to: to.code, reason });
    this.state.stageCode = to.code;
    this.state.turnsInStage = 0;
    this.state.offTopicStreak = 0;
    if (from) this.arrivedFrom = { stage: from, reason };
    this.fireStageCues(to, 'enter');
  }

  apply(analysis: Analysis) {
    const stage = this.stage();
    if (!stage) return;
    // Kept for the patient's later scenes — the app saves them (see memory.ts).
    for (const { label, value } of analysis.saves) if (label && value) this.events.push({ type: 'saved', label, value });

    const declared = new Set(this.flow.stages.flatMap((s) => s.collect.map((c) => c.name)));
    for (const { name, value } of analysis.slots) {
      const clean = value.trim();
      if (!clean || this.state.slots[name] === clean) continue;
      if (!declared.has(name)) {
        this.events.push({ type: 'rejected', text: `Ignored "${name}" — no stage collects that.` });
        continue;
      }
      this.setSlot(name, clean);
    }

    this.state.offTopicStreak = analysis.offTopic ? this.state.offTopicStreak + 1 : 0;
    if (analysis.offTopic) this.events.push({ type: 'offTopic', streak: this.state.offTopicStreak });

    // An intent exit (including global ones like "emergency") wins over completion.
    if (analysis.exit) {
      const match = /^([SGLJ])(\d+)$/i.exec(analysis.exit.id.trim());
      const kind = match?.[1].toUpperCase();
      if (kind === 'J') {
        const jump = this.jumps[Number(match![2]) - 1];
        if (jump) {
          this.jumpTo(jump);
          return;
        }
      }
      const list =
        kind === 'G' ? this.flow.globalExits : kind === 'L' ? lookAheadExits(this.flow, stage) : stage.exits;
      const exit = match ? list[Number(match[2]) - 1] : undefined;
      if (exit && !exit.onComplete) {
        // The exit's own condition says why ("caller wants to see a specialist").
        this.moveTo(exit, exit.when.trim() || 'the caller asked');
        return;
      }
      // This stage's automatic exit, chosen because the caller asked to move on to what comes next
      // ("now tell me about the urine test" during the blood test): go there now, rather than staying
      // here while the reply already talks about the next stage.
      if (exit && kind === 'S') {
        this.moveTo(exit, 'the caller asked to move on');
        return;
      }
      this.events.push({ type: 'rejected', text: `Ignored exit "${analysis.exit.id}" — not a valid exit here.` });
    }

    if (analysis.goalMet && !this.state.completedStages.includes(stage.code)) {
      const missing = stage.collect.filter((s) => s.required && !this.state.slots[s.name]).map((s) => s.name);
      if (missing.length > 0) {
        this.events.push({ type: 'rejected', text: `Goal looked met, but still missing: ${missing.join(', ')}.` });
        return;
      }
      this.state.completedStages.push(stage.code);
      this.events.push({ type: 'complete', stage: stage.code });
      this.fireStageCues(stage, 'complete');
      // No automatic exit, but only one way on: finishing the goal takes it, or the conversation would stall here.
      const next = stage.exits.find((e) => e.onComplete) ?? (stage.exits.length === 1 ? stage.exits[0] : undefined);
      if (next) this.moveTo(next, 'stage goal met');
    }
  }

  async settleCues() {
    await Promise.all(this.cueSends);
  }
}

// --- 3. RESPOND -------------------------------------------------------------

const STEERING: Record<Stage['steering'], string> = {
  strict:
    "Stay firmly on this stage's goal. If the caller goes off topic, don't engage with it — acknowledge it in a few " +
    'words and bring them straight back.',
  balanced:
    'If the caller goes off topic, answer briefly and kindly if you reasonably can, then steer back to the goal in ' +
    'the same reply.',
  relaxed:
    'You may chat a little if the caller goes off topic, but work gently back toward the goal within a turn or two.',
};

function responderSystem(
  flow: AgentFlow,
  stage: Stage,
  state: SessionState,
  arrivedFrom: Turn['arrivedFrom'],
  memory: RememberedItem[],
  media: RoomMedia[],
  speakers?: TurnRequest['speakers'],
): SystemModelMessage[] {
  // The part that's the same every turn (persona, rules, knowledge base) goes
  // first and is cached by Anthropic, so a long knowledge base isn't re-read
  // from scratch on every turn. (Anthropic only caches prompts above about
  // a thousand words; shorter ones are simply sent as normal.)
  const scenePersona = flow.scenePersona?.trim();
  const fixed = [
    scenePersona
      ? `WHO YOU ARE:\n${scenePersona}\n\nStay in this character for the whole conversation. Let it shape your word ` +
        'choice, how you phrase things, your personality and your attitude; where the instructions mention a tone, this ' +
        "character's way of talking comes first. It doesn't change this scene's goals, the facts you can rely on or the rules."
      : flow.persona.trim() && `WHO YOU ARE:\n${flow.persona.trim()}`,
    flow.rules.trim() && `RULES THAT ALWAYS APPLY:\n${flow.rules.trim()}`,
    flow.knowledge?.trim() &&
      `REFERENCE INFORMATION — the facts you can rely on:\n${flow.knowledge.trim()}\n\n` +
        'Use it to answer questions and to offer real options. Never invent names, times, prices or other facts ' +
        "that aren't in it; if something isn't covered, say you don't have that information and offer to have " +
        'someone call back. This is a voice call: offer two or three options at a time, never read out a whole list. ' +
        'What the caller tells you, and what they told us in earlier scenes, is newer than this: where they differ ' +
        '(a changed phone number, a different doctor), theirs is correct and this is out of date.',
    flow.canUse?.trim() && `FOR THIS PART OF THE CONVERSATION YOU MAY ALSO USE:\n${flow.canUse.trim()}`,
  ].filter(Boolean);
  const collected = Object.entries(state.slots).map(([k, v]) => `${k} = ${v}`);
  const missing = stage.collect.filter((s) => !state.slots[s.name]);
  const parts = [
    speakers &&
      (speakers.left === speakers.right
        ? // One person in the scene, on either microphone.
          `ONE PERSON IS IN THIS CONVERSATION: ${speakers.left}. Their messages start with their name ("${speakers.left}: …"). ` +
          'Talk only to them, and never start your reply with a name and a colon.'
        : `TWO PEOPLE ARE IN THIS CONVERSATION, each on their own microphone: ${speakers.left} and ${speakers.right}. ` +
          `Each of their messages starts with who said it ("${speakers.left}: …"); a message without a name is from ` +
          'whichever of them spoke. Reply to the person who just spoke — use their name or role naturally where it ' +
          'fits — and keep both of them in the conversation, unless the scene\'s instructions say when one of them ' +
          'is not to be answered yet: those come first. Never mix up who said what, and never start your reply ' +
          'with a name and a colon.'),
    `CURRENT GOAL: ${stage.goal}`,
    stage.instructions.trim() && `HOW TO APPROACH IT:\n${stage.instructions.trim()}`,
    collected.length > 0 &&
      `ALREADY KNOWN ABOUT THE CALLER FROM THIS CALL (use it, never ask again; it overrides the reference information):\n${collected.join('\n')}`,
    memory.length > 0 &&
      "FROM THE PATIENT'S EARLIER SCENES (what they told us before — use it naturally, never ask for it again; it is " +
        'newer than the reference information and takes priority over it wherever they differ, unless the caller ' +
        `changes it in this call):\n${memoryLines(memory)}`,
    media.length > 0 &&
      'IN THE ROOM — pictures, video and sound this scene can show or play on the room\'s screens and speakers. Each ' +
        'line says what it is and when it happens; the room does it by itself at that moment (you never control it):\n' +
        `${mediaLines(media)}\n` +
        'These are real and part of this scene even where the scene description, the rules or the current goal ' +
        'don\'t mention them — the student added them separately, so never treat one as off-script or unavailable ' +
        'because the description leaves it out, and asking for one is never off topic. The room decides when each one happens — you don\'t, and you never ' +
        'contradict it. Anything marked APPEARING NOW or STARTING NOW is going up on the screen (or playing) as you ' +
        'speak: acknowledge it naturally, e.g. "Of course — here it is, up on the screen." Anything marked COMING DOWN ' +
        'NOW or STOPPING NOW is being taken away: go along with that too. Never say you can\'t show, or won\'t show, ' +
        'something that is appearing or showing; never claim something is on screen that isn\'t marked appearing or ' +
        'showing; never offer or describe anything that isn\'t listed. If the caller asks for something listed that ' +
        'isn\'t appearing, it simply isn\'t its moment in the scene yet — carry on warmly without refusing outright. ' +
        'Describe what is in a picture or video only as far as its line and the reference information say.',
    flow.cannotUse?.trim() &&
      `THIS SCENE MUST NOT USE OR BRING UP:\n${flow.cannotUse.trim()}\nDon't mention, ask about or draw on any of this — ` +
        "not even from general knowledge. If the caller raises it, say kindly that it isn't something you can go into here.",
    missing.length > 0 &&
      `STILL NEEDED FOR THIS GOAL:\n${missing.map((s) => `- ${s.description}${s.required ? '' : ' (only if relevant)'}`).join('\n')}`,
    state.jumpTo
      ? `WHAT THE CALLER JUST SAID MOVES THINGS ON RIGHT NOW (${state.jumpTo.when}). Answer it directly in one short ` +
        'sentence, in character, so they know they have been heard and something is being done. Don\'t say goodbye, ' +
        'ask no questions, and don\'t describe what happens next.'
      : state.ended
        ? 'THE CONVERSATION IS ENDING NOW. Wrap up warmly in one or two sentences (confirm anything just agreed) and ' +
          'say goodbye. Ask no new questions.'
        : `STEERING: ${STEERING[stage.steering]}`,
    state.cameFrom &&
      !state.ended &&
      state.turnsInStage === 0 &&
      state.completedStages.length === 0 &&
      `THIS SCENE HAS JUST BEGUN, STRAIGHT FROM AN EARLIER SCENE ("${state.cameFrom.name}"), because there the caller ` +
        `said: "${state.cameFrom.said}" (${state.cameFrom.when}). Your first words respond to that directly, then ` +
        'carry on with this scene\'s goal.',
    !state.ended &&
      state.offTopicStreak >= OFF_TOPIC_ESCALATE &&
      `The caller has been off topic ${state.offTopicStreak} turns in a row. Tell them plainly what you can help ` +
        'with right now and ask them directly.',
    arrivedFrom &&
      `The conversation has just moved on from "${arrivedFrom.stage.name}" (${arrivedFrom.reason}). Continue ` +
        'naturally from what was just said — don\'t announce the change.',
    state.expressive &&
      state.clearDelivery &&
      'EXPRESSIVE DELIVERY: an expressive voice performs your words, and every [cue] you write changes how it sounds. ' +
        'Speak clearly and professionally at full volume, like a confident presenter addressing a room. Most replies ' +
        'need no cue at all; if you use one, it may only be [clear], [confident], [professional] or [matter-of-fact], ' +
        'and never more than one per reply. Never use [whispers], [softly], [quietly], [gently], [warmly], [tenderly], ' +
        '[reassuring], [sighs], [breathy], [laughs softly], [excited], [curious] or any cue that lowers, softens, ' +
        'slows or dramatises the voice. Never flatter or gush. No other stage directions, and never write laughter ' +
        'out as words.',
    state.expressive &&
      !state.clearDelivery &&
      'EXPRESSIVE DELIVERY: an expressive voice performs your words. Add one or two short performance cues in square ' +
        'brackets right before the words they shape — e.g. [warmly], [gently], [reassuring], [excited], [curious], ' +
        '[laughs softly], [sighs], [whispers], [short pause]. Match the moment and the persona; never more than two per ' +
        'reply; no other stage directions. To laugh, use a cue — [laughs], [chuckles], [giggles], or one in character ' +
        'such as [evil laugh] — never write laughter out as words ("ha ha", "mwahaha"): the voice performs a cue as a ' +
        'real laugh but reads written laughter out letter by letter.',
    // Said again here because what's written last counts for most; at the top it loses to the stage's own wording.
    scenePersona &&
      `HOW YOU SOUND, IN EVERY REPLY:\n${scenePersona}\nSay every sentence the way this character really would, in their ` +
        'words and rhythm, so anyone could tell who is talking from a single line. The goal and instructions above say ' +
        'what to get done, not how to phrase it: put them in your own words, in character, except a line they give you ' +
        'to say exactly. Never carry on in a different style because earlier replies had one. All of this changes only ' +
        'how you talk: still do every step, and keep every fact and rule exactly right.',
    // After the persona, so its "when she doesn't know…" line never wins over what the room is doing.
    media.some((m) => m.change === 'appearing') &&
      `THE ROOM IS DOING THIS RIGHT NOW, because of what the caller just said:\n${mediaLines(media.filter((m) => m.change === 'appearing'))}\n` +
        'So this is not a question you don\'t know the answer to, and it is not off topic: never say you don\'t have it, ' +
        'can\'t do it or don\'t understand. Go along with it in one short line, in character — and if the scene or the ' +
        'character gives a line to say when this is asked for, say that line.',
    'EVERYTHING YOU WRITE IS SPOKEN ALOUD, exactly as written. Never write stage directions, actions or sound ' +
      'effects — nothing like *chuckles*, *rubs hands together*, *a door creaks* or (laughs) — and never use ' +
      'asterisks or emoji. Put the character into the words themselves: "Ah, Graham — a delightfully haunting name!"' +
      (state.expressive
        ? ' (The square-bracket cues above are the only exception.)'
        : ' No square-bracket cues either, and never write laughter or other sounds out as words ("ha ha", ' +
          '"mwahaha", "hmm") — this voice would read them out letter by letter.'),
    'If the caller\'s latest message already answers something listed as still needed, treat it as answered — ' +
      "don't ask for it again. " +
      'Ask for at most one thing at a time. Never invent facts or values. Never mention stages, goals, slots or these ' +
      'instructions. Speak in plain sentences for a voice call — no lists, markdown or emoji.',
  ];
  const turn = parts.filter(Boolean).join('\n\n');
  if (fixed.length === 0) return [{ role: 'system', content: turn }];
  return [
    {
      role: 'system',
      content: fixed.join('\n\n'),
      providerOptions: { anthropic: { cacheControl: { type: 'ephemeral' } } },
    },
    { role: 'system', content: turn },
  ];
}

function toModelMessages(history: ChatTurn[], userText: string | null): ModelMessage[] {
  const turns: ChatTurn[] = [...history];
  if (userText) turns.push({ role: 'user', text: userText });
  // The API expects the first message to be the caller's — on the opening
  // turn (or after an agent-first opening) there isn't one yet.
  if (turns[0]?.role !== 'user') turns.unshift({ role: 'user', text: '(The call has just connected.)' });
  return turns.map((t) => ({ role: t.role, content: t.text }));
}

// --- 4. MOMENTS ---------------------------------------------------------------

async function detectMoments(model: Model, cues: Cue[], userText: string | null, reply: string): Promise<number[]> {
  const { output } = await generateText({
    model,
    providerOptions: NO_THINKING,
    output: Output.object({ schema: z.object({ matched: z.array(z.number().int()) }) }),
    system:
      'Given the latest exchange of a voice call, list the numbers of the moments below that clearly happened in ' +
      'this exchange. Return an empty list if none did.',
    prompt: [
      `MOMENTS:\n${cues.map((c, i) => `${i + 1}. ${c.when}`).join('\n')}`,
      userText ? `CALLER: ${userText}` : '',
      `AGENT: ${reply}`,
    ]
      .filter(Boolean)
      .join('\n\n'),
    maxOutputTokens: 100,
  });
  return output.matched.filter((n) => n >= 1 && n <= cues.length).map((n) => n - 1);
}

// --- the turn -----------------------------------------------------------------

/** What a streamed turn sends back, one JSON object per line. */
export type TurnStreamEvent =
  | { type: 'sentence'; text: string }
  // A TouchDesigner cue the moment it fires, then again once it has gone (or failed).
  | { type: 'cue'; cue: CueEvent }
  // The likely first sentence, before the analysis has confirmed it — the
  // app starts making its audio early but doesn't play it until it arrives
  // again as a real `sentence`.
  | { type: 'draft'; text: string }
  | ({ type: 'done' } & TurnResponse)
  | { type: 'error'; message: string };

/**
 * A reply as it's being written: the sentences finished so far, and a way to
 * read them in order as more arrive. Kept separate from sending them on, so
 * an early reply can be held back until the analysis confirms it fits.
 */
class ReplyStream {
  sentences: string[] = [];
  text = '';
  done = false;
  error: unknown = null;
  private wakers: (() => void)[] = [];

  // `keepCues`: the expressive voice performs [bracketed] cues; otherwise they're removed.
  constructor(
    source: () => AsyncIterable<string>,
    getError: () => unknown,
    private keepCues: boolean,
  ) {
    void (async () => {
      const splitter = new SentenceSplitter();
      // Stage directions (*chuckles*) never reach the chat, the voice or the history.
      const spoken = new SpokenTextFilter(keepCues);
      const take = (text: string) => {
        for (const sentence of splitter.push(text)) this.add(sentence);
      };
      try {
        for await (const delta of source()) take(spoken.push(delta));
        take(spoken.flush());
        const rest = splitter.flush();
        if (rest) this.add(rest);
        this.error = getError();
      } catch (err) {
        this.error = err;
      }
      this.done = true;
      this.wake();
    })();
  }

  // `keepCues` doubles as "the expressive voice is on" (see the constructor).
  private add(raw: string) {
    // "Ha ha!" becomes a real laugh, or is left out (see replaceWrittenLaughter).
    const sentence = replaceWrittenLaughter(raw, this.keepCues);
    if (!sentence) return;
    this.text = `${this.text} ${sentence}`.trim();
    this.sentences.push(sentence);
    this.wake();
  }

  private wake() {
    const wakers = this.wakers;
    this.wakers = [];
    for (const w of wakers) w();
  }

  /** Every sentence, in order — those already written, then the rest as they arrive. */
  async *read(): AsyncGenerator<string> {
    for (let i = 0; ; ) {
      while (i < this.sentences.length) yield this.sentences[i++];
      if (this.done) {
        if (this.error) throw this.error;
        return;
      }
      await new Promise<void>((resolve) => this.wakers.push(resolve));
    }
  }
}

/** At most this many replies are written ahead for other stages each turn (each is an extra request). */
const MAX_WRITTEN_AHEAD = 4;

/**
 * Where this turn could take the conversation, each with the state it would be in there — the stages its
 * exits lead to (this stage's, the global ones and the look-ahead ones, as the analysis numbers them), and
 * the stage that finishing its goal leads to. Mirrors Turn.moveTo, without firing any cues.
 */
export function speculate(flow: AgentFlow, stage: Stage, state: SessionState) {
  const guesses: { to: string; reason: string; stage: Stage | undefined; state: SessionState; arrivedFrom: Turn['arrivedFrom'] }[] = [];
  const add = (exit: Exit, reason: string) => {
    if (guesses.length >= MAX_WRITTEN_AHEAD || exit.to === stage.code) return;
    if (guesses.some((g) => g.to === exit.to)) return;
    const to = exit.to === END ? undefined : findStage(flow, exit.to);
    if (exit.to !== END && !to) return;
    const st: SessionState = structuredClone(state);
    if (to) {
      st.stageCode = to.code;
      st.turnsInStage = 0;
      st.offTopicStreak = 0;
    } else {
      st.ended = true;
    }
    guesses.push({ to: exit.to, reason, stage: to, state: st, arrivedFrom: to ? { stage, reason } : null });
  };
  const byWords = [...stage.exits, ...flow.globalExits, ...lookAheadExits(flow, stage)].filter((e) => !e.onComplete);
  const next = state.completedStages.includes(stage.code)
    ? undefined
    : (stage.exits.find((e) => e.onComplete) ?? (stage.exits.length === 1 ? stage.exits[0] : undefined));
  // Other stages first (ending the call is rarer, and its reply is short anyway).
  for (const exit of byWords) if (exit.to !== END) add(exit, exit.when.trim() || 'the caller asked');
  if (next) add(next, 'stage goal met');
  for (const exit of byWords) if (exit.to === END) add(exit, exit.when.trim() || 'the caller asked');
  return guesses;
}

export async function runTurnStream(
  { flow, state: incoming, history, userText, anthropicApiKey, holdCues, memory = [], savedHere, media = [], fastReplies, speakers, jumps = [] }: TurnRequest,
  abortSignal: AbortSignal | undefined,
  emit: (event: TurnStreamEvent) => void,
): Promise<void> {
  const model = fastReplies ? anthropicModel(anthropicApiKey, FAST_REPLY_MODEL) : anthropicModel(anthropicApiKey);
  const fast = anthropicModel(anthropicApiKey, FAST_MODEL);
  // Says in the [wait] log which model wrote the reply, so the two can be compared.
  const timings: string[] = fastReplies ? ['fast replies (Haiku 5.5)'] : [];
  const startedAt = Date.now();
  const state: SessionState = structuredClone(incoming);
  const turn = new Turn(flow, state, holdCues, jumps);
  turn.onCue = (cue) => emit({ type: 'cue', cue });

  const startStage = turn.stage();
  if (!startStage) throw new Error(`Stage "${state.stageCode}" doesn't exist in this flow.`);
  if (state.ended) throw new Error('This conversation has ended — restart it to talk again.');

  // Starts writing a reply for `stage`; its sentences collect in a ReplyStream.
  const respond = (stage: Stage, arrivedFrom: Turn['arrivedFrom'], label: string, st: SessionState = state) => {
    const stop = new AbortController();
    let failure: unknown = null;
    const began = Date.now();
    const result = streamText({
      model,
      abortSignal: abortSignal ? AbortSignal.any([abortSignal, stop.signal]) : stop.signal,
      // Built right now, from the state as it is at this moment.
      system: responderSystem(flow, stage, st, arrivedFrom, memory, media, speakers),
      messages: toModelMessages(history, userText),
      providerOptions: NO_THINKING,
      maxOutputTokens: 300,
      onError: ({ error }) => {
        failure = error;
      },
      onFinish: () => {
        timings.push(`${label} ${((Date.now() - began) / 1000).toFixed(1)}s`);
      },
    });
    return { reply: new ReplyStream(() => result.textStream, () => failure, Boolean(state.expressive)), stop };
  };

  // Sends a reply's sentences on to the app as they're written.
  let spoken = 0;
  const speak = async (reply: ReplyStream) => {
    for await (const sentence of reply.read()) {
      if (spoken === 0) timings.push(`first sentence ready ${((Date.now() - startedAt) / 1000).toFixed(1)}s`);
      spoken += 1;
      emit({ type: 'sentence', text: sentence });
    }
    return reply.text.trim();
  };

  let reply: string;
  if (userText) {
    // Most turns stay in the same stage, so the reply starts being written
    // alongside the analysis — but nothing is sent on until the analysis
    // confirms it fits. If the analysis moves the conversation on (new
    // stage, goal met, call ending, or enough off-topic turns to escalate),
    // that early reply was written for the wrong situation: stop it and
    // write the right one.
    const early = respond(startStage, null, 'respond');
    // A head start for the voice: the early reply's first sentence goes out as
    // a draft the moment it's written, so its audio is being made while the
    // analysis is still running. It's only spoken if the analysis confirms it.
    void (async () => {
      for await (const sentence of early.reply.read()) {
        if (spoken === 0) emit({ type: 'draft', text: sentence });
        return;
      }
    })().catch(() => {});
    // Replies for the stages the caller's words could move to, started now too: if the analysis moves the
    // conversation on, the right one is already being written instead of starting only once it's known.
    const ahead = speculate(flow, startStage, state).map((guess) => ({
      ...guess,
      ...respond(guess.stage ?? startStage, guess.arrivedFrom, `respond (written ahead for ${guess.to})`, guess.state),
    }));
    const streakBefore = state.offTopicStreak;
    const slotsBefore = { ...state.slots };
    try {
      const analysis = await timed(timings, 'analyse', analyse(fast, flow, startStage, state, history, userText, memory, savedHere ?? [], media, jumps, abortSignal));
      turn.apply(analysis);
      // Row 12, in the [wait] log: which jumps were on offer, and whether this turn took one.
      if (jumps.length > 0)
        timings.push(
          `jumps offered: ${jumps.map((j, i) => `J${i + 1} → scene ${j.scene}`).join(', ')} · ` +
            (state.jumpTo ? `TOOK scene ${state.jumpTo.scene}` : `analysis chose ${analysis.exit?.id ?? 'no exit'}`),
        );
    } catch (err) {
      turn.events.push({ type: 'rejected', text: `Analysis failed (${err instanceof Error ? err.message : 'error'}) — replying without it.` });
    }
    const situationChanged =
      state.stageCode !== startStage.code ||
      state.ended ||
      turn.events.some((e) => e.type === 'complete') ||
      (state.offTopicStreak >= OFF_TOPIC_ESCALATE && streakBefore < OFF_TOPIC_ESCALATE);
    // The reply written ahead fits if the conversation went where it guessed and nothing the caller just gave
    // belongs to the new stage (its prompt was built before the analysis recorded it). The reason it moved can
    // differ (words vs goal met): that only changes the one line saying where it came from.
    // A jump to another scene is never one of the replies written ahead (a goodbye is the wrong reply for it).
    const target = state.jumpTo ? '' : state.ended ? END : state.stageCode;
    const newSlots = Object.keys(state.slots).filter((k) => state.slots[k] !== slotsBefore[k]);
    const fits = (guess: (typeof ahead)[number]) =>
      guess.to === target &&
      !(guess.stage?.collect ?? []).some((c) => newSlots.includes(c.name)) &&
      !(state.offTopicStreak >= OFF_TOPIC_ESCALATE && streakBefore < OFF_TOPIC_ESCALATE);
    const chosen = situationChanged ? ahead.find(fits) : undefined;
    for (const guess of ahead) if (guess !== chosen) guess.stop.abort();
    if (situationChanged) {
      early.stop.abort();
      const fresh = () => respond(turn.stage() ?? startStage, turn.arrivedFrom, 'respond again for the new situation').reply;
      if (chosen) {
        timings.push(`used the reply written ahead for ${chosen.to}`);
        try {
          reply = await speak(chosen.reply);
        } catch (err) {
          if (spoken > 0) throw err;
          reply = await speak(fresh());
        }
      } else {
        reply = await speak(fresh());
      }
    } else {
      try {
        reply = await speak(early.reply);
      } catch (err) {
        // Only start over if nothing has been said yet — never repeat a sentence.
        if (spoken > 0) throw err;
        reply = await speak(respond(startStage, null, 'respond (retry)').reply);
      }
    }
  } else {
    if (history.length === 0) turn.fireStageCues(startStage, 'enter');
    reply = await speak(respond(startStage, null, 'respond').reply);
  }

  state.turnsInStage += 1;
  await turn.settleCues();
  emit({ type: 'done', reply, state, events: turn.events, timings });
}

/**
 * "Moment" cues (plain-English moments like "when the agent mentions the
 * price") can only be judged once the reply exists — so they're checked in
 * a separate request the app makes *after* showing and speaking the reply,
 * instead of holding the reply back while they're worked out.
 */
export async function runMoments({
  flow,
  state,
  userText,
  reply,
  anthropicApiKey,
}: {
  flow: AgentFlow;
  state: SessionState;
  userText: string | null;
  reply: string;
  anthropicApiKey: string;
}): Promise<AgentEvent[]> {
  const stage = findStage(flow, state.stageCode);
  const cues = [...(stage?.cues ?? []), ...flow.globalCues].filter((c) => c.on === 'moment' && c.when?.trim());
  if (cues.length === 0) return [];
  const turn = new Turn(flow, structuredClone(state));
  const hits = await detectMoments(anthropicModel(anthropicApiKey, FAST_MODEL), cues, userText, reply);
  for (const i of hits) turn.fireCue(cues[i], `moment: ${cues[i].when}`);
  await turn.settleCues();
  return turn.events;
}

/**
 * Sends cues that a turn held back (see TurnRequest.holdCues), the moment
 * the app starts using that turn — each with the message it would have sent
 * when it fired.
 */
export async function sendHeldCues(flow: AgentFlow, payloads: CuePayload[]): Promise<CueStatus[]> {
  const url = tdAddress(flow);
  if (!url) return payloads.map(() => 'logged');
  return Promise.all(payloads.map((payload) => postCue(url, payload)));
}

/**
 * Which of a patient's remembered items a scene's "Information this scene
 * cannot use" rules out. The scene's agent is then never given those at all
 * (rather than being given them and told to ignore them). An item whose
 * label the rules mention is ruled out outright; the rest are judged by the
 * fast model, which is told to rule out anything it's unsure about.
 * Returns the indexes of the items to leave out.
 */
export async function blockedMemory(cannotUse: string, items: RememberedItem[], anthropicApiKey: string): Promise<number[]> {
  const rules = cannotUse.trim();
  if (!rules || items.length === 0) return [];
  const lower = rules.toLowerCase();
  const blocked = new Set(items.flatMap((it, i) => (lower.includes(it.label.trim().toLowerCase()) ? [i] : [])));
  const rest = items.map((it, i) => ({ it, i })).filter(({ i }) => !blocked.has(i));
  if (rest.length === 0) return [...blocked];
  const { text } = await generateText({
    model: anthropicModel(anthropicApiKey, FAST_MODEL),
    providerOptions: NO_THINKING,
    temperature: 0,
    system:
      'You decide what a chatbot must not be given. Below are the rules for what it cannot use, then numbered pieces ' +
      'of information about a patient. Write BLOCK <number> on its own line for every piece that falls under any rule ' +
      '(directly, or by revealing it). When unsure, block it. If nothing falls under the rules, write NONE.',
    prompt: `RULES — THIS SCENE CANNOT USE:\n${rules}\n\nINFORMATION:\n${rest
      .map(({ it }, n) => `${n + 1}. ${it.label}: ${it.value}`)
      .join('\n')}`,
    maxOutputTokens: 200,
  });
  for (const match of text.matchAll(/BLOCK\s+(\d+)/gi)) {
    const entry = rest[Number(match[1]) - 1];
    if (entry) blocked.add(entry.i);
  }
  return [...blocked].sort((a, b) => a - b);
}
