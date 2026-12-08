// The kit's (web/kit/): the typing guard every theme keeps. A theme hands in its own typing places.
// Where the typing is: the message form (the box, its picker, the chips with their Remove buttons, Attach and Send).
// A key pressed or a focus move anywhere in it counts as typing for the 2 second window in request.js, and y and n
// never answer a request while the focus is anywhere in it. The page's key handler asks `pageKey`, which adds that to
// keyCommand's decision; a request that arrives asks `hasFocus` before it takes the focus.
//
// No network and nothing global: the form, the document and the clock are handed in, so a test can supply its own.
import { keyCommand } from "./request.js";

/**
 * @param {{ form: { contains(n: unknown): boolean, addEventListener(type: string, fn: (e: unknown) => void): void },
 *           doc?: { activeElement: unknown }, now?: () => number }} deps
 */
export function createTyping({ form, doc = document, now = () => performance.now() }) {
  let lastKeyAt = -Infinity;
  const note = () => void (lastKeyAt = now());
  // focusin bubbles from every control in the form, so a focus move between them counts as well as a key.
  for (const type of ["keydown", "input", "focusin"]) form.addEventListener(type, note);
  const inside = (node) => Boolean(node) && form.contains(node);
  return {
    /** Whether `node` is in the message form. */
    inside,
    /** Whether the focus is anywhere in the message form. */
    hasFocus: () => inside(doc.activeElement),
    /** Milliseconds since the last key or focus move in the form (Infinity: none). */
    sinceKey: () => now() - lastKeyAt,
    /** Forget the last key: the person moved on deliberately, so the wait is over (the next key or focus move starts it again). */
    reset: () => void (lastKeyAt = -Infinity),
  };
}

// Input types that are pressed, not typed into: they are not typing places.
const PRESSED = new Set(["button", "submit", "reset", "image", "checkbox", "radio", "file"]);

/** Whether `node` is a place where text is entered: a textarea, a select, editable text, or an input that is typed into. */
export function isTextEntry(node) {
  if (!node || node.nodeType !== 1) return false;
  if (node.isContentEditable) return true;
  const tag = String(node.tagName).toUpperCase();
  if (tag === "TEXTAREA" || tag === "SELECT") return true;
  return tag === "INPUT" && !PRESSED.has(String(node.type || "text").toLowerCase());
}

/**
 * Every box on the page, wherever it is and whoever made it, as one typing place (same shape as createTyping's answer): the focus is
 * in it when a box has the focus, and a key pressed in any box counts, so a theme that forgets to name its own boxes is still safe.
 * @param {{ doc?: { activeElement: unknown, addEventListener(type: string, fn: (e: unknown) => void): void }, now?: () => number }} deps
 */
export function createFieldTyping({ doc = document, now = () => performance.now() } = {}) {
  let lastKeyAt = -Infinity;
  for (const type of ["keydown", "input"]) {
    doc.addEventListener(type, (e) => {
      if (isTextEntry(e.target)) lastKeyAt = now();
    }, true);
  }
  return {
    inside: (node) => isTextEntry(node),
    hasFocus: () => isTextEntry(doc.activeElement),
    sinceKey: () => now() - lastKeyAt,
    reset: () => void (lastKeyAt = -Infinity),
  };
}

/**
 * What a key pressed on the page does (request.js keyCommand), with the message form counted as typing.
 * @param {object} e the key event, with its `target`
 * @param {{ typing: ReturnType<typeof createTyping>, request: object | null, inSession: boolean, isField: (target: unknown) => boolean }} ctx
 */
export function pageKey(e, { typing, request, inSession, isField }) {
  return keyCommand(e, {
    request,
    inField: isField(e.target),
    inComposer: typing.inside(e.target) || typing.hasFocus(),
    sinceBoxKeyMs: typing.sinceKey(),
    inSession,
  });
}

/**
 * Two forms counted as one place for typing (the message form and the rename form): the focus is in either, and the last
 * key or focus move is the newer of the two. Same shape as createTyping's answer.
 */
export function combineTyping(a, b) {
  return {
    inside: (node) => a.inside(node) || b.inside(node),
    hasFocus: () => a.hasFocus() || b.hasFocus(),
    sinceKey: () => Math.min(a.sinceKey(), b.sinceKey()),
    reset: () => {
      a.reset();
      b.reset();
    },
  };
}
