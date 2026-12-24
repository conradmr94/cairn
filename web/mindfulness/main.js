// Mindfulness: the store on one side, the view on the other, and the keys.
//
// Keys. The kit's keys work here (listed in web/kit/keys.js); a few are the theme's own:
//   Enter, Shift+Enter, Esc, / and @ in the message box, Ctrl+., y and n, r, /, Tab, a and t   the kit's (see web/kit/keys.js)
//   s                (in a project, outside a box) back to the project's page (its sessions), the screen before. The session is
//                    let go, not stopped: it keeps running.
//   Ctrl+Shift+S     (anywhere, the message box too) back to all projects; from there, back into the session just left
//   c                (in a project, outside a box) the session's controls: mode, model, effort, rename, fork, changes, stop, close,
//                    the status, the subagents, this project's other sessions, the look. Esc in them closes them.
//   o                (in a project, outside a box, while another session waits on you) the mark at the right edge, its note open
//   On all projects: type to find one; Up and Down move between them; Enter goes in (the latest session: a live one is shown,
//   a past one is read, with Resume); Tab from a project reaches its New session; / goes to the box that finds.
// y and n never answer from the theme's own places (all projects, the controls, the mark and its note): from there you may be
// thinking of another session. Going in or out starts, stops, answers, resumes and closes nothing.
import { startKit } from "../kit/start.js";
import { fullScreen } from "./full.js";
import { closeCheck } from "../kit/portfolio.js";
import { createView } from "./view.js";
import { placeSession } from "./place.js";

let own = null;
const kit = startKit(document, { place: (parts) => void (own = placeSession(document, parts)) });
const store = kit.store;
const stateNow = () => store.getState();
const $ = (id) => document.getElementById(id);
let starting = false;

/** After a session was moved to (started, forked, resumed, rewound): its address, and the page follows it. */
function follow(id) {
  history.pushState(null, "", `/?s=${encodeURIComponent(id)}`);
  route();
}

const actions = {
  // The theme's own. The session's (send, stop, answer, mode, model, effort) are the kit's, added by kit.sessionView.
  async start(cwd, opts = {}) {
    if (starting) return { ok: false, error: "A session is already being started." };
    starting = true;
    $("startbutton").disabled = true;
    const r = await store.commands.start({ cwd, mode: opts.mode, model: opts.model, effort: opts.effort, connection: opts.connection });
    starting = false;
    $("startbutton").disabled = false;
    if (r.ok) {
      if ($("cwd").value.trim() === String(cwd).trim()) $("cwd").value = "";
      follow(r.id);
      store.meta.refreshSessions();
      // The first message, written before the session existed (the new-session window): sent now that it does.
      const images = Array.isArray(opts.images) ? opts.images : [];
      if ((typeof opts.text === "string" && opts.text.trim()) || images.length) store.commands.prompt(opts.text ?? "", { images });
    }
    return r;
  },
  dirs: (path, o) => store.commands.dirs(path, o),
  scratch: () => store.commands.scratch(),
  connections: () => store.commands.connections(),
  addConnection: (entry) => store.commands.addConnection(entry),
  useConnection: (name) => store.commands.useConnection(name),
  removeConnection: (name) => store.commands.removeConnection(name),
  ready: (name) => store.commands.ready(name),
  capabilitiesOf: (name) => store.commands.capabilitiesOf(name),
  loadCapabilities: () => (store.meta.get().capabilities ? null : store.meta.loadCapabilities()),
  files: (query) => store.commands.files(query),
  drop: (name, base64) => store.commands.drop(name, base64),
  dropIn: (cwd, name, base64) => store.commands.dropIn(cwd, name, base64),
  filesIn: (cwd, query) => store.commands.filesIn(cwd, query),
  commandsIn: (cwd) => store.commands.commandsIn(cwd),
  loadCommands: () => store.meta.loadCommands(),
  async stopTask(taskId) {
    await store.commands.stopTask(taskId);
  },
  async sendCommand(text) {
    await store.commands.prompt(text);
  },
  rename: (title, opts) => store.commands.rename(title, opts),
  async fork(opts) {
    const r = await store.commands.fork(opts);
    if (r.ok) follow(r.id);
    return r;
  },
  rewindPreview: (promptId) => store.commands.rewindPreview(promptId),
  async rewind({ to, files, conversation, expect, more }) {
    const r = await store.commands.rewind({ to, files, conversation, expect, more });
    if (r.ok && r.moved) follow(r.id);
    return r;
  },
  dismissError: () => store.meta.clearError(),
  dismissNotice: () => store.meta.clearNotice(),
  readSessions: () => store.meta.refreshSessions({ quiet: true }),
  refreshSessions() {
    return Promise.all([store.meta.refreshSessions(), store.meta.refreshPast()]);
  },
  navigate(href) {
    history.pushState(null, "", href);
    route();
  },
  /** Resume a past session (the kit's Resume): one another program seems to hold is asked about first, by the kit. */
  async resume(sessionId, opts) {
    const r = await store.commands.resume(sessionId, { confirm: opts?.confirm });
    if (r.ok) follow(r.id);
    return r;
  },
  changes: () => store.commands.changes(),
  changeFile: (path) => store.commands.changeFile(path),
  tree: (path) => store.commands.tree(path),
  file: (path) => store.commands.file(path),
  shellRun: (command) => store.commands.shellRun(command),
  shellStop: () => store.commands.shellStop(),
  shellLoad: () => store.commands.shellLoad(),
  /** Close a session (the kit's Close). A turn running or a request waiting needs a second, deliberate call, on fresh facts. */
  async close(id, confirmed) {
    const meta = store.meta.get();
    let summary;
    if (id === meta.handle) {
      summary = { ...stateNow(), ended: meta.connection === "ended" || meta.connection === "gone" };
      if (meta.connection === "gone") return leave(id);
    } else {
      await store.meta.refreshSessions();
      summary = store.meta.get().sessions?.find((s) => s.id === id);
      if (!summary) return { done: true };
    }
    const check = closeCheck(summary);
    if (check.confirm && !confirmed) return { confirm: check.why };
    const r = await store.commands.close(id);
    if (!r.ok) return { failed: true };
    return leave(id);
  },
};

/** After a session was closed: from its own screen, back to all projects. */
function leave(id) {
  if (id === store.meta.get().handle) actions.navigate("/");
  return { done: true };
}

const view = createView(actions, kit, own);
store.subscribe((state) => view.update(state, store.meta.get()));
store.meta.subscribe((meta) => view.update(stateNow(), meta));

// ---- which session: the address says (`?s=` live, `?p=` past and read, `?w=` held by another program and watched; nothing: all
//      projects), so a reload finds it again (N11). Leaving a session lets its stream go; the session keeps running.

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
          history.replaceState(null, "", `/?s=${encodeURIComponent(r.id)}`);
          route();
        } else if (!r.ok) {
          history.replaceState(null, "", "/");
          route();
        }
      });
    }
    if (!store.meta.get().capabilities) store.meta.loadCapabilities();
  } else if (pastId) {
    const m = store.meta.get();
    if (m.reading !== pastId || m.watching || m.watchOver) {
      store.meta.readPast(pastId).then((r) => {
        if (!r.ok && new URLSearchParams(location.search).get("p") === pastId && store.meta.get().reading !== pastId) {
          history.replaceState(null, "", "/");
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
window.addEventListener("focus", () => {
  actions.refreshSessions();
  view.returned();
});
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) store.meta.refreshSessions();
});
route();
// What every live session is doing, kept current while one is open: the orb and the overview read it (R6).
store.meta.keepSessionsCurrent(2000);

// ---- keys: the kit's, with the theme's own asked first (keys.js) ------------------------------------------------------------

kit.wire(view);

fullScreen(document);
