// The kit's (web/kit/): the typing guard every theme keeps. A theme hands in its own typing places.
// Where the typing is: the message form (the box, its picker, the chips with their Remove buttons, Attach and Send).
// A key pressed or a focus move anywhere in it counts as typing for the 2 second window in request.js, and y and n
// never answer a request while the focus is anywhere in it. The page's key handler asks `pageKey`, which adds that to
// keyCommand's decision; a request that arrives asks `hasFocus` before it takes the focus.
//
// No network and nothing global: the form, the document and the clock are handed in, so a test can supply its own.
import { keyCommand, LETTER_AFTER_MS, PRESS_AFTER_TYPING_MS } from "./request.js";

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

// Keys that do nothing by themselves: they are not typing, and they leave a letter alone.
const MODIFIERS = new Set(["Shift", "Control", "Alt", "Meta", "AltGraph", "CapsLock", "Fn", "OS"]);
// Keys that write or take away, though their name is longer than what they write: an accent waiting for its letter, an input method, a phone's keyboard.
const WRITES = new Set(["Dead", "Process", "Unidentified", "Compose", "Backspace", "Delete"]);
// What Space presses instead of writing a space.
const PRESSABLE = new Set(["BUTTON", "SUMMARY", "A", "INPUT"]);

/** Whether Space presses `node` instead of writing a space. */
export const isPressable = (node) => PRESSABLE.has(node?.tagName);

/** Whether a key is typing: it would write something, or take it away. A shortcut (Ctrl or Cmd with a letter), Tab, the arrows and Esc are not. */
export function isTypingKey(e) {
  if (e.isComposing || e.keyCode === 229) return true;
  if ((e.ctrlKey || e.metaKey) && !e.altKey) return false; // AltGr says Ctrl and Alt together, and writes
  const key = typeof e.key === "string" ? e.key : "";
  return [...key].length === 1 || WRITES.has(key);
}

/**
 * Whether a letter was pressed alone. It hears everything typed on the page, wherever it goes.
 *
 *   sinceOther()      how long before the key now being handled something else was typed. The same letter again does not count, once the last is over:
 *                     whoever is refused and presses it again a moment later must not be kept waiting by their own first try.
 *   sinceTyped()      how long before it something was typed at the page itself, outside any box
 *   hold(key, fn, { sure })   does `fn` once the key was let go and LETTER_AFTER_MS have passed with nothing else pressed; never if a letter comes
 *                     between. `sure`: it is an answer, and what is no letter does not take it back but ends the wait: a shortcut, Tab, a press
 *                     elsewhere, or the window left (you answered, and went on). Esc takes it back, and so does what `takesBack` says
 *   drop()            forgets what is held, and says nothing
 *   reset()           forgets what was typed too: the person has just gone to the request by its own chord, which is no letter
 *
 * A key held down is not an answer: the first repeat drops it, and one that never repeats waits until it is let go. `dropped(why)` is told when what was
 * held turned out to be no answer: "typed" (another letter, a paste, an input method), "held" (it was held down), "other" (Esc; and for what is not
 * `sure` any other key, a press elsewhere, the window left).
 * @param {{ doc?: { addEventListener(type: string, fn: (e: unknown) => void, capture?: boolean): void }, now?: () => number,
 *           win?: { addEventListener?(type: string, fn: () => void): void }, dropped?: (why: "typed" | "held" | "other", e: object | null) => void,
 *           takesBack?: (e: { target: unknown }) => boolean }} deps  takesBack: whether a press of the pointer is about what is held (another answer)
 */
export function createAlone({ doc = document, now = () => performance.now(), win = globalThis, dropped = () => {}, takesBack = () => false } = {}) {
  const never = { key: null, at: -Infinity };
  let typed = never; // the last thing typed
  let other = never; // the last thing typed that was not the same key as `typed`
  let loose = -Infinity; // when something was last typed at the page itself
  let before = { typed: never, other: never, loose: -Infinity }; // the same three, as they were before the key now being handled
  let held = null; // { key, fn, sure, timer, up, due }

  const drop = () => {
    if (!held) return false;
    clearTimeout(held.timer);
    held = null;
    return true;
  };
  const lose = (why, e = null) => drop() && dropped(why, e);
  const send = () => {
    const { fn } = held;
    drop();
    fn();
  };
  /** Something that is no letter came: what is sure is done now, or as soon as its key is let go; what is not is dropped. */
  function settle() {
    if (!held?.sure) return void lose("other");
    if (held.up) return send();
    clearTimeout(held.timer);
    held.due = true;
  }
  function wrote(key, target) {
    if (key === null || key !== typed.key || now() - typed.at < LETTER_AFTER_MS) other = typed; // the same letter twice at once is typing too
    typed = { key, at: now() };
    if (!isTextEntry(target) && !(key === " " && PRESSABLE.has(target?.tagName))) loose = now();
  }

  doc.addEventListener("keydown", (e) => {
    if (MODIFIERS.has(e.key)) return;
    if (e.repeat) return void (held?.key === e.key && lose("held"));
    before = { typed, other, loose };
    const types = isTypingKey(e);
    if (types) wrote(e.key, e.target);
    if (types) lose("typed");
    else if (e.key === "Escape") lose("other", e);
    else settle();
  }, true);
  doc.addEventListener("keyup", (e) => {
    if (held?.key !== e.key) return;
    held.up = true;
    if (held.due) send();
  }, true);
  // Words that come with no key of their own: a paste, and what an input method makes.
  for (const type of ["paste", "drop", "compositionstart", "compositionend"]) {
    doc.addEventListener(type, (e) => {
      wrote(null, e.target);
      lose("typed");
    }, true);
  }
  doc.addEventListener("pointerdown", (e) => (takesBack(e) ? lose("other") : settle()), true);
  win.addEventListener?.("blur", () => (held?.up ? settle() : lose("other"))); // a key let go in another window is never heard of here

  return {
    sinceOther() {
      const last = before.typed.key !== null && before.typed.key === typed.key && now() - before.typed.at >= LETTER_AFTER_MS ? before.other : before.typed;
      return now() - last.at;
    },
    sinceTyped: () => now() - before.loose,
    hold(key, fn, { sure = false } = {}) {
      drop();
      held = { key, fn, sure, up: false, due: false, timer: setTimeout(() => {
        held.due = true;
        if (held.up) send();
      }, LETTER_AFTER_MS) };
    },
    drop,
    reset() {
      drop();
      typed = other = never;
      loose = -Infinity;
    },
  };
}

/**
 * Space and Enter press the button that has the cursor, and both are typing too: "I agree" typed with the cursor on Allow has a space in it, and "ok" is
 * followed by Enter. So a button that answers takes neither while typing goes on at the page, nor one that is held down (the Enter that brought the
 * cursor here). A press of the pointer, and a screen reader's, are what they were. `refused` is told when a press was typing.
 * @param {HTMLElement} button
 * @param {{ alone: ReturnType<typeof createAlone>, refused?: () => void }} deps
 * @returns {() => boolean} whether the click now being handled is a refused key's
 */
export function guardPress(button, { alone, refused = () => {} }) {
  let no = false;
  const presses = (e) => e.key === " " || e.key === "Enter";
  button.addEventListener("keydown", (e) => {
    if (!presses(e)) return;
    if (e.repeat) return void e.preventDefault();
    no = alone.sinceTyped() < PRESS_AFTER_TYPING_MS;
    if (!no) return;
    e.preventDefault();
    refused();
  });
  button.addEventListener("keyup", (e) => {
    if (!presses(e) || !no) return;
    e.preventDefault(); // a button is pressed as Space is let go: some browsers ask here
    setTimeout(() => (no = false), 0);
  });
  button.addEventListener("blur", () => (no = false));
  return () => no;
}

/**
 * What a key pressed on the page does (request.js keyCommand), with the message form counted as typing.
 * @param {object} e the key event, with its `target`
 * @param {{ typing: ReturnType<typeof createTyping>, request: object | null, inSession: boolean, isField: (target: unknown) => boolean, sinceKeyMs?: number }} ctx
 */
export function pageKey(e, { typing, request, inSession, isField, sinceKeyMs }) {
  return keyCommand(e, {
    request,
    inField: isField(e.target),
    inComposer: typing.inside(e.target) || typing.hasFocus(),
    sinceBoxKeyMs: typing.sinceKey(),
    sinceKeyMs,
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
