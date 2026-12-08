// The kit's (web/kit/): the page's keys, the same in every theme. Which key does what is listed at the top of
// web/plain/main.js; this is the wiring, in the order the page has always asked:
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

/** What Esc does anywhere on the page: close a picker that is showing, else stop the turn that is running. */
export function escapeAction({ pickerVisible, turnActive, inSelect, repeat }) {
  if (pickerVisible) return "close-picker";
  if (inSelect || repeat) return null;
  return turnActive ? "stop" : null;
}

/** Whether a key's target is a place where letters are typed (a box, a select, editable text). */
export const isField = (t) => t instanceof HTMLElement && (t.isContentEditable || t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT");

/**
 * Puts the page's keys on `document` and on the view's message box.
 * @param {Document} document
 * @param {{ view: { prompt: HTMLElement, boxKey(e): unknown, sidebarKey(e): boolean, listKey(e, inField: boolean): boolean,
 *           sidebarEscape(e): boolean, pickerVisible(): boolean, closePicker(): void, turnActive(): boolean,
 *           key(e, inField: boolean): boolean, screenKey(e, inField: boolean): boolean },
 *           actions: { send(): unknown, stop(): unknown } }} deps
 */
export function wireKeys(document, { view, actions }) {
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
      // A picker that is showing takes the Esc, and the turn is left running (escapeAction).
      const act = escapeAction({ pickerVisible: view.pickerVisible(), turnActive: view.turnActive(), inSelect: e.target instanceof HTMLSelectElement, repeat: e.repeat });
      if (act === "close-picker") {
        e.preventDefault();
        view.closePicker();
      } else if (act === "stop") {
        e.preventDefault();
        actions.stop();
      }
      return;
    }

    // y, n, r and / (request.js decides which apply, and when), then a and s (sessions.js).
    const inField = isField(e.target);
    if (view.key(e, inField) || view.screenKey(e, inField)) e.preventDefault();
  });
}
