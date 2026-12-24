// The kit's (web/kit/): how a theme starts a session. One call makes the real store, the session's parts, and the guarded actions;
// the theme is handed the store without the command that answers a request, the parts to place, and (once it asks) the session view.
// Undivided has one theme, web/mindfulness/: "a theme", in the kit's files, is the page that gives the kit's parts their place and look.
//
//   import { startKit } from "../kit/start.js";
//
//   const kit = startKit(document, { place: (parts) => { /* put each part where the theme wants it */ } });
//   const store = kit.store;                          // subscribe, getState, meta, commands (no `answer`), close
//   const view = kit.sessionView(themeActions, { typing, picking, pickDone, toList, heldBack, render });
//   store.subscribe((state) => view.update(state, store.meta.get()));
//   kit.wire(view);                                   // the page's keys (keys.js)
//
// startKit(document, { place?, deps? }) -> { store, parts, sessionView(actions, options?), wire(view) }
//   place(parts)            called once, with every part buildSession made (parts.js), before anything is returned. The theme puts
//                           each where it likes; a part it does not show may stay unplaced or hidden. Without it nothing is placed.
//   deps                    the store's own (fetch, EventSource, token, timers). For tests only; the page's own are used without it.
//   store                   forTheme(the real store) (store.js): the same state, meta and commands as web/store.js, less `answer`.
//   parts                   the parts, as place() was given them.
//   sessionView(actions, options)   the session's behaviour on those parts (session.js createSessionView), once. `actions` are the
//                           theme's own (start, navigate, resume, close, rename, fork, rewindPreview, rewind, changes, changeFile,
//                           files, loadCommands, stopTask, sendCommand, refreshSessions, dismissError, dismissNotice). The session's own
//                           (send, stop, answer, setMode, setModel, setEffort) are the kit's (actions.js) and win over anything the
//                           theme passes under those names. Answering stays the request part's, behind its guard (session.js).
//   wire(view)              puts the page's keys on the document and the view's message box (keys.js wireKeys). The keys' send and
//                           stop are the kit's.
//
// A guard against mistakes, not a security boundary. The theme is Undivided's own code in the same page: it could read the page's launch
// token and call the server itself, or reach the real store some other way. What keeps a theme from answering a request by accident is
// that it is never handed `answer`; what shows it is kept so is test/themes.test.js: T7 is a text scan of the theme's files (no import of
// the store, no network call, no `commands.answer`), and T8 is the behavioural guard, the whole set of answer-safety cases run against
// the theme's page. `deps` is for tests: a page passes none, and uses its own fetch, EventSource and token.
//
// The kit holds the capability to answer and the theme never does: `answer` is in the real store only, and reaches it only through
// sessionActions (actions.js), which only the kit's request part calls. Nothing here is kept at module level: each call to startKit
// makes its own store and parts.
import { createStore } from "../store.js";
import { forTheme } from "./store.js";
import { buildSession, createSessionView, sessionActions } from "./session.js";
import { wireKeys } from "./keys.js";

/**
 * @param {Document} document
 * @param {{ place?: (parts: ReturnType<typeof buildSession>) => void, deps?: Parameters<typeof createStore>[0] }} [options]
 */
export function startKit(document, { place, deps } = {}) {
  const real = createStore(deps);
  const parts = buildSession(document);
  if (place) place(parts);

  let view = null;
  const own = sessionActions(real, () => view);
  const kitKeys = { send: () => own.send(), stop: () => own.stop() };

  return Object.freeze({
    store: forTheme(real),
    parts,
    /** The session view; once. The kit's session actions come last, so a theme cannot stand in for them. */
    sessionView(actions, options = {}) {
      if (view) throw new Error("startKit: the session view is made once");
      view = createSessionView(parts, { ...actions, ...own }, options);
      return view;
    },
    /** The page's keys, for the view this kit made (or any view with the same keys' methods). */
    wire(themeView) {
      if (!themeView) throw new TypeError("startKit: wire needs the view");
      wireKeys(document, { view: themeView, actions: kitKeys });
    },
  });
}
