// The kit's (web/kit/): the page's keys, the same in every theme. A theme lists its own beside these at the top of its main.js.
//
// Keys (the terminal's, U1):
//   Enter            send the message (in the message box), unless a picker is open: then it picks
//   Shift+Enter      a new line in the message box
//   Esc              close the picker if one is open (and nothing else); otherwise stop the turn
//   /                (first character of a message) the list of commands; Up and Down move, Enter or Tab put the name in the box
//   @                (at the start of a word) the list of files in the project; the same keys put @path in the box
//   Ctrl+.           (anywhere, the message box too) go to the request that is waiting on you
//   y / n            allow / deny a plain tool request, when you are not typing in a field. Never for a
//                    question or a plan, and never one of the "always allow" choices. They are ignored for
//                    half a second after a request appears, within two seconds of a key pressed in the message
//                    box, when held down, and with any modifier, so a stray key cannot answer. And each answers only
//                    when it is pressed alone: with anything typed in the two seconds before it, or any other key in the 0.7 seconds after it,
//                    it is part of a word. Enter never answers: it only presses a button you have moved to yourself, and neither it nor Space
//                    does that in the middle of typing.
//   r                go to the request waiting on you (in the message box, where r is a letter: Ctrl+.)
//   /                jump to the message box (when you are not in a box)
//   Tab, Shift+Tab   move between controls; Enter or Space opens a step or presses a button
//   Any of these letters acts only when it is pressed alone, as y and n do. Letters that follow one another are writing: they go into the message box.
//   a                (in a session with subagents) open the list of subagents
//   t                (in a session) open the status: task list, background tasks, context, cost and plan. It only moves the
//                    focus. Stopping a background task, /compact and /clear are buttons in it that ask a second time.
// A request that arrives while the cursor is in the message box never takes it; Ctrl+. is how you go to it.
// Which key does what is decided by keyCommand in request.js, escapeAction below, boxKeyAction in composer.js, screenKey in
// screen.js and statusKey in status.js (tested in test/web-view.test.js, test/kit.test.js and test/themes.test.js).
//
// This is the wiring, in the order the page has always asked:
//
//   in the message box     the box's own keys first (view.boxKey: Enter sends, or picks while a picker is open; Esc closes a picker)
//   anywhere on the page   Ctrl+Shift+S (view.sidebarKey), then the list of sessions' own keys (view.listKey), then Esc (the list's
//                          own Esc, view.sidebarEscape, before escapeAction: close a picker, else stop the turn), then y, n, r, / and
//                          Ctrl+. (view.key, which asks request.js keyCommand through typing.js pageKey), then a, s and t
//                          (view.screenKey)
//
// Nothing here answers a request, resumes or closes anything: y and n reach the view's key, which hands an answer on only through
// guard.js. Enter never answers. The theme's view supplies the decisions' facts (what is focused, whether a picker shows); the
// theme's actions are the same `send` and `stop` its buttons use.

/**
 * What Esc does anywhere on the page: close a picker that is showing, else stop the turn that is running. In full screen (or
 * just after leaving it) Esc is the browser's way out of full screen, so it stops nothing.
 */
export function escapeAction({ pickerVisible, turnActive, inSelect, repeat, fullScreen = false }) {
  if (pickerVisible) return "close-picker";
  if (inSelect || repeat || fullScreen) return null;
  return turnActive ? "stop" : null;
}

/** Whether a key's target is a place where letters are typed (a box, a select, editable text). */
export const isField = (t) => t instanceof HTMLElement && (t.isContentEditable || t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT");

const ESCAPE_AGAIN_MS = 1500;
const ESCAPE_READ_MS = 400; // after the words that another Esc stops it, the next one does; one pressed before they could be read does not

/**
 * Puts the page's keys on `document` and on the view's message box.
 * @param {Document} document
 * @param {{ view: { prompt: HTMLElement, boxKey(e): unknown, sidebarKey(e): boolean, listKey(e, inField: boolean): boolean,
 *           sidebarEscape(e): boolean, pickerVisible(): boolean, closePicker(): void, turnActive(): boolean,
 *           key(e, inField: boolean): boolean, screenKey(e, inField: boolean): boolean,
 *           letter?(e, inField: boolean, act: () => void): boolean, tookBack?(e): boolean, escapeAgain?(): void },
 *           actions: { send(): unknown, stop(): unknown } }} deps
 */
export function wireKeys(document, { view, actions }) {
  // When full screen ended, so an Esc the browser used to leave full screen, if the page sees it at all, stops nothing.
  let leftFullAt = -Infinity;
  const now = () => globalThis.performance?.now?.() ?? Date.now();
  document.addEventListener("fullscreenchange", () => {
    if (!document.fullscreenElement) leftFullAt = now();
  });
  const fullScreen = () => Boolean(document.fullscreenElement) || now() - leftFullAt < 500;
  // An Esc soon after one that closed something was meant for that too: it stops nothing, and it is said that another one does. Every Esc is heard here
  // first, whichever part of the page then takes it.
  let escape = { at: -Infinity, before: -Infinity };
  let toldAt = -Infinity;
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !e.repeat) escape = { at: now(), before: escape.at };
  }, true);
  /** Whether this Esc comes too soon after another to mean the turn. */
  function tooSoon() {
    const since = escape.at - escape.before;
    if (since >= ESCAPE_AGAIN_MS || (toldAt === escape.before && since >= ESCAPE_READ_MS)) return false;
    toldAt = escape.at;
    return true;
  }

  view.prompt.addEventListener("keydown", (e) => {
    // The message box's own keys (composer.js boxKeyAction): Enter sends, or picks while a picker is open; Esc closes a picker.
    const taken = view.boxKey(e);
    if (taken) e.preventDefault();
    if (taken === "send") actions.send();
  });

  document.addEventListener("keydown", (e) => {
    if (e.defaultPrevented || e.isComposing) return;
    // Ctrl+Shift+S folds the list of sessions away or brings it back, from anywhere (sessions.js foldKey).
    if (view.sidebarKey(e)) {
      e.preventDefault();
      return;
    }
    // A letter pressed at the page waits until it is clear that it is alone, and not the start of a word (session.js letter); then it goes on below.
    if (view.letter?.(e, isField(e.target), () => press(e))) return void e.preventDefault();
    press(e);
  });

  function press(e) {
    // The list of sessions has its own keys (sessions.js decides which); Escape in its filter box is one.
    if (view.listKey(e, isField(e.target))) {
      e.preventDefault();
      return;
    }
    if (e.key === "Escape") {
      // With the focus in the list of sessions, Esc is the list's (a row's question, or folding a narrow list), never a stop.
      if (view.sidebarEscape(e)) {
        e.preventDefault();
        return;
      }
      if (view.tookBack?.(e)) return void e.preventDefault(); // it took back an answer that was about to be sent, and that is all it did
      // A picker that is showing takes the Esc, and the turn is left running (escapeAction).
      const act = escapeAction({ pickerVisible: view.pickerVisible(), turnActive: view.turnActive(), inSelect: e.target instanceof HTMLSelectElement, repeat: e.repeat, fullScreen: fullScreen() });
      if (act === "close-picker") {
        e.preventDefault();
        view.closePicker();
      } else if (act === "stop") {
        e.preventDefault();
        if (tooSoon()) view.escapeAgain?.();
        else actions.stop();
      }
      return;
    }

    // y, n, r and / (request.js decides which apply, and when), then a and s (sessions.js).
    const inField = isField(e.target);
    if (view.key(e, inField) || view.screenKey(e, inField)) e.preventDefault();
  }
}
