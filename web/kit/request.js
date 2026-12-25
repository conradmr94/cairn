// The kit's (web/kit/): the answer rules every theme keeps. A theme draws what these say and decides none of it.
// What the request panel may do, as plain functions: which keys apply to which request, when the panel may
// take focus, whether a question is complete, and the exact answer each control sends. No DOM, no network;
// the view draws what these say and nothing more, so it is all tested without a page (test/web-view.test.js).
//
// Every request type is answered by hand:
//   tool      Allow, Deny, and one control per suggestion. Keys: y (allow), n (deny). Never a suggestion.
//   question  one answer per question (an option, or your own words), then Submit; or Decline. No y or n.
//   plan      Approve, Approve and accept edits, or Reject / send changes back (with an optional message). No y or n.
//   other     a type this client does not know: Allow or Deny, by button only.
// Whatever the type, the view hands an answer on only through guard.js.
import { restOf, visible } from "./plain.js";

/** A key pressed in the message box keeps y and n from answering for this long. */
export const KEY_WINDOW_MS = 2000;

/**
 * One letter pressed alone is an answer; a letter in a word is typing. So y and n answer only when nothing was typed in the LETTER_BEFORE_MS before
 * them, and then only once they were let go and LETTER_AFTER_MS have passed with no other key (typing.js createAlone keeps the time). Before is the
 * same wait as after a key in the message box, so there is one rule to know. After is longer than the gap between two letters of someone who types
 * slowly (about 20 words a minute): the y of "yes" must not answer because the e took its time.
 */
export const LETTER_BEFORE_MS = KEY_WINDOW_MS;
export const LETTER_AFTER_MS = 700;

/** A button that answers is not pressed by Space or Enter this soon after something typed at the page: "I agree" has a space in it. */
export const PRESS_AFTER_TYPING_MS = 1000;

/** The one chord that goes to a waiting request from anywhere, the message box included. It answers nothing. */
export const TO_REQUEST_CHORD = "Ctrl+.";

/** "tool" | "question" | "plan" | "other" (a type this client does not know); null when there is no request. */
export function requestKind(request) {
  if (!request || typeof request !== "object") return null;
  return request.type === "tool" || request.type === "question" || request.type === "plan" ? request.type : "other";
}

// ---- keys ---------------------------------------------------------------------------------------------

/**
 * What a key does at the page level: "allow" | "deny" (y, n), "to-request" (r, or Ctrl+. from anywhere), "to-prompt" (/), or null.
 * Escape is not here; it stops the turn (or closes a picker) and is handled where it was.
 *
 * y and n answer only a plain tool request, only when the key is on its own (no modifier, not held down, not
 * part of a composition), not typed into a field, not on any control of the message form (the box, a chip's Remove,
 * Attach, Send, the picker: `inComposer`), and not within KEY_WINDOW_MS of a key or focus move in that form (so the
 * start of a message, typed as a request pops up, is never an answer). Nor within LETTER_BEFORE_MS of anything typed on the page: "hello y"
 * is a sentence, wherever the cursor is. What this allows is still held for LETTER_AFTER_MS before it is sent. Enter answers nothing.
 *
 * @param {{ key: string, ctrlKey?: boolean, metaKey?: boolean, altKey?: boolean, shiftKey?: boolean, repeat?: boolean, isComposing?: boolean, keyCode?: number }} e
 * @param {{ request: object | null, inField: boolean, inComposer?: boolean, sinceBoxKeyMs: number, sinceKeyMs?: number, inSession?: boolean }} ctx
 *        inComposer: the key is on a control of the message form. sinceBoxKeyMs: milliseconds since the last key or focus move in that form (Infinity: none).
 *        sinceKeyMs: milliseconds since something else was typed anywhere on the page (Infinity: nothing was).
 */
export function keyCommand(e, { request, inField, inComposer = false, sinceBoxKeyMs, sinceKeyMs = Infinity, inSession = Boolean(request) }) {
  // Ctrl+. is the way to a waiting request from inside the message box, where r is a letter. It only moves the focus.
  if (e.key === "." && e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && !e.repeat && !e.isComposing) return request && inSession ? "to-request" : null;
  if (inField || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || e.repeat || e.isComposing || e.keyCode === 229) return null; // 229: an input method has the key
  const k = typeof e.key === "string" ? e.key.toLowerCase() : "";
  if ((k === "y" || k === "n") && requestKind(request) === "tool" && inSession && !inComposer && sinceBoxKeyMs >= KEY_WINDOW_MS && sinceKeyMs >= LETTER_BEFORE_MS) return k === "y" ? "allow" : "deny";
  if (k === "r" && request) return "to-request";
  if (k === "/" && inSession) return "to-prompt";
  return null;
}

/** The line of help under a request: exactly the keys that work for it. */
export function keyHelp(request) {
  const common = `Tab moves between the controls; Enter or Space presses the one you are on; r (outside a box) or ${TO_REQUEST_CHORD} (from anywhere, the message box too) comes back to this request; Esc stops the whole turn.`;
  switch (requestKind(request)) {
    case "tool":
      return `Press y to allow or n to deny, once, and let go, when the cursor is not in the message form or another box. Each answers only when it is pressed alone: within about 2 seconds of anything typed, or with another letter just after it, it is part of a word, and answers nothing. y never picks one of the "always" choices: use Tab to reach one. ${common}`;
    case "question":
      return `Tab to each question, use the arrow keys to choose an option (Space ticks a box) or type your own words in its box, then Tab to Submit. Enter in a box moves on; it does not send. ${common}`;
    case "plan":
      return `Tab to the plan to scroll it with the arrow keys, then to Approve, Reject, Approve and accept edits, or the line to say what should change; Reject then sends those words. ${common}`;
    default:
      return `This client can only allow or deny this kind of request, with the buttons. ${common}`;
  }
}

// ---- focus --------------------------------------------------------------------------------------------

/**
 * Whether a request that has just appeared may take the keyboard focus. Never from the message box, however long
 * ago the last key was: the next key is the start of a message, and a request that took the focus could turn its
 * first letter into an answer. The panel says how to reach it instead (TO_REQUEST_CHORD).
 */
export function mayTakeFocus({ boxFocused }) {
  return !boxFocused;
}

// ---- a tool request and its suggestions ---------------------------------------------------------------

export const allowAnswer = () => ({ allow: true });
export const denyAnswer = () => ({ allow: false });

/**
 * One control per suggestion the request offers, in words. `index` is what an answer sends as `choice`;
 * `broad` marks one that would be saved for all the user's projects, which must look different and say so.
 * `text` is all of it, for the control's name; `place` is where it is kept, as a line over the control, and `rule` what is kept.
 * @returns {Array<{ index: number, text: string, place: string, rule: string, broad: boolean, warning: string | null }>}
 */
export function suggestionChoices(request) {
  if (requestKind(request) !== "tool" || !Array.isArray(request.suggestions)) return [];
  const out = [];
  request.suggestions.forEach((s, index) => {
    if (!s || typeof s.label !== "string" || !s.label) return;
    const broad = s.destination === "userSettings";
    const where = visible(typeof s.where === "string" && s.where ? s.where : `saved in ${s.destination}`);
    const rule = visible(s.label); // the rule is the agent's own words in part: what would not be seen in it is made to be
    const warning = broad ? "This would be saved for all your projects, not just this one." : null;
    out.push({
      index,
      place: warning ?? (s.where ? `For ${where}` : `${where[0].toUpperCase()}${where.slice(1)}`),
      rule,
      text: `${broad ? "ALL YOUR PROJECTS: " : ""}${where}: ${rule}`, // where it is saved first, so a long label cannot push it out of view; the label is never cut: it is the rule
      broad,
      warning,
    });
  });
  return out;
}

/** Allow this request and echo the suggestion at `index`; null if the request did not offer that one. */
export function suggestionAnswer(request, index) {
  if (!suggestionChoices(request).some((c) => c.index === index)) return null;
  return { allow: true, choice: index };
}

// ---- a question ---------------------------------------------------------------------------------------

/** What the user has chosen for one question: options by label, and their own words. */
export const emptyPick = () => ({ selected: [], other: "" });

/**
 * The pick after one change: `{ option, on }` ticks or unticks an option; `{ other }` sets the user's own words.
 * A single-choice question has one answer: choosing an option clears the words, typing clears the option.
 * A multi-select keeps both, its options in the order they were offered. An option not offered changes nothing.
 */
export function applyPick(question, pick, change) {
  const offered = (question.options ?? []).map((o) => o.label);
  if ("option" in change) {
    if (!offered.includes(change.option)) return pick;
    if (!question.multiSelect) return change.on ? { selected: [change.option], other: "" } : { ...pick, selected: pick.selected.filter((l) => l !== change.option) };
    const set = new Set(pick.selected);
    if (change.on) set.add(change.option);
    else set.delete(change.option);
    return { ...pick, selected: offered.filter((l) => set.has(l)) };
  }
  if ("other" in change) {
    const other = typeof change.other === "string" ? change.other : "";
    if (!question.multiSelect && other.trim()) return { selected: [], other };
    return { ...pick, other };
  }
  return pick;
}

/** The answer to one question: text, a list of text for a multi-select, or null while there is none. */
export function pickAnswer(question, pick) {
  const other = (pick.other ?? "").trim();
  if (question.multiSelect) {
    const all = [...pick.selected, ...(other ? [other] : [])];
    return all.length ? all : null;
  }
  if (pick.selected.length === 1 && !other) return pick.selected[0];
  if (!pick.selected.length && other) return other;
  return null;
}

/** The positions of the questions with no answer yet. */
export function unanswered(questions, picks) {
  const out = [];
  questions.forEach((q, i) => {
    if (pickAnswer(q, picks[i] ?? emptyPick()) === null) out.push(i);
  });
  return out;
}

/** The answer to send: every question answered, or null (nothing can be sent). */
export function questionAnswer(request, picks) {
  if (requestKind(request) !== "question") return null;
  const questions = Array.isArray(request.questions) ? request.questions : [];
  if (!questions.length || unanswered(questions, picks).length) return null;
  const answers = {};
  questions.forEach((q, i) => {
    answers[q.question] = pickAnswer(q, picks[i]);
  });
  return { allow: true, answers };
}

// ---- a plan -------------------------------------------------------------------------------------------

/** The plan's text, all of it, or null if the request carries none. */
export function planText(request) {
  if (requestKind(request) !== "plan") return null;
  for (const text of [request.plan, request.input?.plan]) if (typeof text === "string" && text.trim()) return text;
  return null;
}

/** What else came with the plan, by name: nothing the approval covers is left out. */
export const planRest = (request) => (requestKind(request) === "plan" ? restOf(request.input, "plan") : []);

/**
 * The answer for one of the plan's controls: "approve", "acceptEdits" (approve, and accept edits from now on)
 * or "changes" (send it back, with the user's words if there are any). Approving needs a plan to have been
 * shown; no other mode can be asked for. Null when there is nothing to send.
 */
export function planAnswer(request, action, message = "") {
  if (requestKind(request) !== "plan") return null;
  if (action === "changes") {
    const m = typeof message === "string" ? message.trim() : "";
    return m ? { allow: false, message: m } : { allow: false };
  }
  if (planText(request) === null) return null;
  if (action === "approve") return { allow: true };
  if (action === "acceptEdits") return { allow: true, mode: "acceptEdits" };
  return null;
}
