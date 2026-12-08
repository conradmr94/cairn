// The plain client's wiring: the store on one side, the view on the other, and the keys.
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
//                    box, when held down, and with any modifier, so a stray key cannot answer. Enter never
//                    answers: it only presses a button you have moved to yourself.
//   r                go to the request waiting on you (in the message box, where r is a letter: Ctrl+.)
//   /                jump to the message box (when you are not in a box)
//   Tab, Shift+Tab   move between controls; Enter or Space opens a step or presses a button
//   a                (in a session with subagents) open the list of subagents
//   t                (in a session) open the status: task list, background tasks, context, cost and plan. It only moves the
//                    focus. Stopping a background task, /compact and /clear are buttons in it that ask a second time.
//   s                (in a session, live or past) to the list of sessions beside it, on the open session's row (it unfolds if folded)
//   Esc              in the list of sessions: closes a row's question, or in a narrow window folds the list and puts the cursor back
//                    where it was; it never stops the turn from there. y and n never answer a request from the list.
//   Ctrl+Shift+S     (anywhere, the message box too) fold the list of sessions away, or bring it back. It moves the cursor only
//                    when the cursor was in the list being folded: then to the session's message box. In a window narrower than
//                    1000px the list is folded while a session is open, and folds again when a session is chosen in it.
// On the list of sessions (beside a session: while the focus is in the list; with none open: anywhere):
//   /                the filter box (Ctrl+/ from anywhere, the message box too)   n   the box for a new session's folder
//   Down or j        into the list (from the filter, Down or Enter: the first row), and on to the next session   Up or k   back (from the first, to the filter)
//   Home, End        first, last          Enter   open the session (a past one is read; a live one is gone to). The session you
//                    leave is not stopped or closed: it keeps running, and its row says what it is doing.
//   Tab              from a session: its Resume and Close buttons; Shift+Tab: Continue the latest for its folder, then New
//                    session (a new session in that project's folder, with no path typed)
//   In the filter box: Down or Enter go to the list; Escape clears it, then goes to the list.
//   No key resumes or closes a session: those are buttons, and closing one that is busy asks a second time.
// A request that arrives while the cursor is in the message box never takes it; Ctrl+. is how you go to it.
// The keys are wired by the kit (kit.wire, web/kit/keys.js wireKeys), as in every theme. Which key does what is decided by keyCommand in
// web/kit/request.js, escapeAction in web/kit/keys.js, boxKeyAction in composer.js, and by listKey, screenKey and foldKey in
// sessions.js, and statusKey in status.js (tested in test/web-view.test.js and test/kit.test.js).
import { startKit } from "../kit/start.js";
import { createView } from "./view.js";
import { placeSession } from "./place.js";
import { closeCheck } from "../kit/portfolio.js";
import { inThisTheme, themeSwitch, THEMES } from "../kit/themes.js";

// The kit starts the session: the store (without the command that answers), the session's parts, and its own actions. Plain places
// the parts (place.js) and adds what is its own below; it never holds the means to answer a request.
const kit = startKit(document, { place: (parts) => placeSession(document, parts) });
const store = kit.store;
const stateNow = () => store.getState();
let starting = false;

const actions = {
  // Plain's own. The session's (send, stop, answer, the mode, model and effort selects) are the kit's, added by kit.sessionView.
  async start(cwd) {
    if (starting) return { ok: false, error: "A session is already being started." };
    starting = true;
    $("startbutton").disabled = true;
    const r = await store.commands.start({ cwd });
    starting = false;
    $("startbutton").disabled = false;
    if (r.ok) {
      // The box stays in the list beside the session: once its folder is started it is ready for the next one. A start from a
      // project's New session leaves whatever is being typed there alone.
      if ($("cwd").value.trim() === String(cwd).trim()) $("cwd").value = "";
      history.pushState(null, "", `?s=${encodeURIComponent(r.id)}`);
      route();
      store.meta.refreshSessions(); // its row in the list at once, not at the next refresh
    }
    return r;
  },

  /** Names of files in the session's folder, for the `@` picker. */
  files: (query) => store.commands.files(query),
  drop: (name, base64) => store.commands.drop(name, base64),
  /** The session's own slash commands, once, when the command picker first opens. */
  loadCommands: () => store.meta.loadCommands(),

  /** Stops a background task (a deliberate second press in the status list). If the server refuses, the banner says why. */
  async stopTask(taskId) {
    await store.commands.stopTask(taskId);
  },

  /** Sends one slash command from the status list (status.js names the two), as the ordinary prompt it is. */
  async sendCommand(text) {
    await store.commands.prompt(text);
  },

  // The session acts (acts.js words them, the store sends them): each answers { ok, ... } or { ok: false, error } and the view shows the words.
  rename: (title, opts) => store.commands.rename(title, opts),
  /** Forks a session; the store follows the new one, and the address follows the store. */
  async fork(opts) {
    const r = await store.commands.fork(opts);
    if (r.ok) {
      history.pushState(null, "", `?s=${encodeURIComponent(r.id)}`);
      route();
    }
    return r;
  },
  rewindPreview: (promptId) => store.commands.rewindPreview(promptId),
  /** Rewinds; with the conversation the session is a new one, and the address follows it. */
  async rewind({ to, files, conversation, expect, more }) {
    // `expect` is the list of files the question showed, `more` how many the server left out of it: the server checks both
    // against its own look before it restores anything.
    const r = await store.commands.rewind({ to, files, conversation, expect, more });
    if (r.ok && r.moved) {
      history.pushState(null, "", `?s=${encodeURIComponent(r.id)}`);
      route();
    }
    return r;
  },

  dismissError: () => store.meta.clearError(),
  dismissNotice: () => store.meta.clearNotice(),
  refreshSessions() {
    return Promise.all([store.meta.refreshSessions(), store.meta.refreshPast()]);
  },

  navigate(href) {
    history.pushState(null, "", here(href));
    route();
  },

  /**
   * Resume a past session (from a Resume or Continue button): it opens live, or, if already open, the open one is gone to. A session
   * another program seems to hold is not resumed: the answer says so (`needsConfirm`) and the view asks. Whether the person
   * confirmed is the view's to say (`opts.confirm`), and is passed on as it came; nothing here confirms by itself.
   * @returns {Promise<{ ok: boolean, id?: string, error?: string, needsConfirm?: boolean, heldStatus?: string }>}
   */
  async resume(sessionId, opts) {
    const r = await store.commands.resume(sessionId, { confirm: opts?.confirm });
    if (r.ok) {
      history.pushState(null, "", `?s=${encodeURIComponent(r.id)}`);
      route();
    }
    return r;
  },

  /** What changed in the folder of the session on screen (F28): the server's list, and one file's diff when asked for. Read only. */
  changes: () => store.commands.changes(),
  changeFile: (path) => store.commands.changeFile(path),

  /**
   * Close a session (from a Close button). A turn running or a request waiting needs a second, deliberate call
   * (`confirmed`); the check is made on fresh facts: the open session's own state, or a list read just now.
   * @returns {Promise<{ done?: true, confirm?: string, failed?: true }>}
   */
  async close(id, confirmed) {
    const meta = store.meta.get();
    let summary;
    if (id === meta.handle) {
      summary = { ...stateNow(), ended: meta.connection === "ended" || meta.connection === "gone" };
      if (meta.connection === "gone") return leave(id);
    } else {
      await store.meta.refreshSessions();
      summary = store.meta.get().sessions?.find((s) => s.id === id);
      if (!summary) return { done: true }; // already gone; the list was just refreshed
    }
    const check = closeCheck(summary);
    if (check.confirm && !confirmed) return { confirm: check.why };
    const r = await store.commands.close(id);
    if (!r.ok) return { failed: true };
    return leave(id);
  },
};

/** After a session was closed: from its own page, back to the list. */
function leave(id) {
  if (id === store.meta.get().handle) {
    history.pushState(null, "", here("/"));
    route();
  }
  return { done: true };
}

const $ = (id) => document.getElementById(id);
// The page is at / or at /t/<name>/; "the list" and a session's address (`/?s=`) stay in the theme the page is (themes.js).
const here = (href) => inThisTheme(location.pathname, href);
const view = createView(actions, kit);
// The control to go to another theme, at the foot of the list of sessions: quiet, and out of the way of the work.
document.getElementById("sidebar").querySelector(".sidescroll").append(themeSwitch(document, THEMES, "plain"));

store.subscribe((state) => view.update(state, store.meta.get()));
store.meta.subscribe((meta) => view.update(stateNow(), meta));

// ---- which session: the handle lives in the address (`?s=`), so a reload finds it again (N11) -------------

//   ?s=<id>   a live session   ?p=<id>   a past session, read only   ?w=<id>   a past session another program runs, watched
//   (nothing)   no session: the page that says so, beside the list of sessions
// The list of sessions is beside every one of them, so it is read whichever the address is.
function route() {
  const m0 = store.meta.get();
  if (m0.sessions === null || (m0.past === null && !m0.pastLoading)) actions.refreshSessions();
  const params = new URLSearchParams(location.search);
  const handle = params.get("s");
  const pastId = params.get("p");
  const watchId = params.get("w");
  if (handle) {
    if (store.meta.get().handle !== handle) store.meta.attach(handle);
    if (!store.meta.get().capabilities) store.meta.loadCapabilities();
  } else if (watchId) {
    const m = store.meta.get();
    if (!(m.reading === watchId && m.watching)) {
      store.meta.watch(watchId).then((r) => {
        if (new URLSearchParams(location.search).get("w") !== watchId) return;
        if (r.ok && r.existing) {
          // cairn has that session open itself: the open one is the one to go to.
          history.replaceState(null, "", `?s=${encodeURIComponent(r.id)}`);
          route();
        } else if (!r.ok) {
          // Not watched (the server's words are in the banner): back to the list.
          history.replaceState(null, "", here("/"));
          route();
        }
      });
    }
    if (!store.meta.get().capabilities) store.meta.loadCapabilities();
  } else if (pastId) {
    const m = store.meta.get();
    if (m.reading !== pastId || m.watching || m.watchOver) {
      store.meta.readPast(pastId).then((r) => {
        // Not readable: back to the list, with the reason in the banner.
        if (!r.ok && new URLSearchParams(location.search).get("p") === pastId && store.meta.get().reading !== pastId) {
          history.replaceState(null, "", here("/"));
          route();
        }
      });
    }
    if (!store.meta.get().capabilities) store.meta.loadCapabilities();
  } else {
    store.meta.detach();
    actions.refreshSessions();
  }
}
window.addEventListener("popstate", route);
// Coming back to the window reads both lists again: a session started or ended elsewhere meanwhile is in the list.
window.addEventListener("focus", () => actions.refreshSessions());
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) store.meta.refreshSessions();
});
route();
// What each live session is doing, kept current while another one is open (the list says "Waiting on you" from anywhere).
store.meta.keepSessionsCurrent(2000);

// ---- keys: the kit's, in every theme ------------------------------------------------------------------------

kit.wire(view);
