/**
 * services/intent.service.ts
 * --------------------------
 * Lightweight, zero-cost intent heuristics for the chat pipeline.
 *
 * `isConversationalFollowUp` detects questions that refer BACK to the
 * conversation ("which of those…", "tell me more about #3", "who
 * directed…?", "the first one") instead of asking for a new action.
 * Such turns must be answered from the loaded thread history — routing
 * them into task tools or a fresh web search makes small local models
 * (mistral:latest) misfire, invent tasks, or re-search redundantly.
 *
 * `hasExplicitActionCue` is the escape hatch: an explicit tasks/todos/
 * reminders/search mention always re-enables normal routing.
 *
 * Pure functions — no I/O, fully unit-testable.
 */

/** Phrases that reference prior turns / a prior list. */
const FOLLOW_UP_RE =
  /\b(which of those|which ones|which of them|out of these|tell me more about|more about (?:#?\d+|the (?:first|second|third|fourth|fifth|last))|who directed|number\s*\d+|#\d+|the (?:first|second|third|fourth|fifth|last) one)\b/i;

/** Explicit action/noun cues that re-enable normal tool routing. */
const EXPLICIT_CUE_RE = /\b(tasks?|todos?|reminders?|search)\b/i;

/** True when the message reads as a follow-up to prior conversation. */
export function isConversationalFollowUp(message: string): boolean {
  return FOLLOW_UP_RE.test(message);
}

/** True when the message explicitly mentions tasks/todos/reminders/search. */
export function hasExplicitActionCue(message: string): boolean {
  return EXPLICIT_CUE_RE.test(message);
}

/**
 * Gate decision for the chat controller: follow-up phrasing WITHOUT an
 * explicit action cue → answer from history with tools disabled.
 */
export function shouldGateToolsForFollowUp(message: string): boolean {
  return isConversationalFollowUp(message) && !hasExplicitActionCue(message);
}

// ---------------------------------------------------------------------------
// Factual follow-ups: grounded web search instead of guessing
// ---------------------------------------------------------------------------

/**
 * Factual-question signals: asks WHO/WHEN/WHERE or about directors,
 * casts, releases, awards, ratings — facts a 7B model hallucinates and
 * that the previous list may not state. Such follow-ups still gate task
 * tools OFF, but get a contextualized web search injected instead of a
 * bare memory-based answer.
 */
const FACTUAL_RE =
  /\b(who|directed|director|acted|cast|release|released|won|award|rating|box office|when|where|which of those|which ones)\b/i;

/** True when a follow-up asks an external factual question. */
export function isFactualFollowUp(message: string): boolean {
  return isConversationalFollowUp(message) && FACTUAL_RE.test(message);
}

/** Strip leading search-imperative verbs to expose the bare topic. */
function extractTopicFromUserTurn(priorUser: string | null): string {
  if (!priorUser) return '';
  const cleaned = priorUser
    .trim()
    .replace(/^\/(search|ask)\s+/i, '')
    .replace(/^(search|find|show|list|get|look up|tell me about)\s+/i, '')
    .trim();
  return cleaned;
}

/** Fallback topic: first meaningful words of the prior assistant reply. */
function extractTopicFromAssistant(priorAssistant: string | null): string {
  if (!priorAssistant) return '';
  const words = priorAssistant
    .replace(/[#>*`]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 2);
  return words.slice(0, 8).join(' ');
}

/**
 * Build a self-contained search query for a factual follow-up by
 * combining the topic of the prior turn with the follow-up's factual
 * core, e.g.:
 *   priorUser: "search top 10 films of allu arjun"
 *   followUp:  "which of those were directed by Sukumar?"
 *   → "top 10 films of allu arjun directed by Sukumar"
 */
export function buildContextualSearchQuery(
  followUp: string,
  priorUser: string | null,
  priorAssistant: string | null,
): string {
  const topic = extractTopicFromUserTurn(priorUser) || extractTopicFromAssistant(priorAssistant);

  const core = followUp
    .replace(/\b(which of those|which ones|which of them|out of these)\b/gi, ' ')
    .replace(/\b(was|were|is|are|did|does|do)\b/gi, ' ')
    .replace(/[?.,!]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  return [topic, core].filter(Boolean).join(' ').trim();
}

// ---------------------------------------------------------------------------
// Pure task/reminder ACTION intents: skip RAG, prefer deterministic tools
// ---------------------------------------------------------------------------

/**
 * Direct task/reminder/calendar action commands: "add a … task",
 * "create a task", "remind me …", "set a reminder", "schedule …".
 * These turns must create data — grounding them in retrieved document
 * chunks only distracts small models (it once printed raw [S#] chunks
 * into the reply and no tool ever fired).
 */
const TASK_ACTION_RE =
  /\b(?:add|create|make|new|set|schedule)\b[^.?!]{0,60}?\b(?:task|todo|reminder)\b/i;
const REMIND_ME_RE = /\bremind\s+me\b/i;
const SCHEDULE_RE = /\bschedule\b/i;

/** True when the message is a direct task/reminder/schedule action command. */
export function isTaskReminderActionIntent(message: string): boolean {
  return TASK_ACTION_RE.test(message) || REMIND_ME_RE.test(message) || SCHEDULE_RE.test(message);
}

/**
 * Explicit document/note/URL reference in the message itself ("from my
 * notes", "based on the PDF", "in the doc", a pasted URL, a filename).
 * Document *selection* state (document_ids) does NOT count — only words
 * in this message do.
 */
const DOC_REF_RE =
  /(https?:\/\/|\b[\w\-]+\.pdf\b|\b(?:from|in|based on|according to)\b[^.?!]{0,30}\b(?:notes?|docs?|documents?|pdf|file)\b|\b(?:notes?|docs?|documents?)\b[^.?!]{0,20}\b(?:say|said|write|written|says)\b|\buploaded\b|\battached\b)/i;

/** True when the message explicitly references a document/note/URL. */
export function hasDocumentReference(message: string): boolean {
  return DOC_REF_RE.test(message);
}

/**
 * A pure action intent: task/reminder command with NO document
 * reference. RAG injection (knowledge [N#] + document [S#]) is skipped
 * for these turns, and the deterministic action fallback may execute
 * without an LLM round-trip.
 */
export function isPureActionIntent(message: string): boolean {
  return isTaskReminderActionIntent(message) && !hasDocumentReference(message);
}

/** Strict relevance floor for RAG injection on action intents that DO reference documents. */
export const ACTION_RAG_SCORE_THRESHOLD = 0.62;
