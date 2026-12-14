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
