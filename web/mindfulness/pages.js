// Mindfulness: the pages over the overview: a project's sessions (project.js), the new-session window (fresh.js) and the connections
// (connections.js). Each file draws its own page; this opens and closes them, one at a time, and keeps where each was opened from, so
// that Back and Esc go one step back and the cursor lands where it was. Their look is pages.css.
import { createConnectionsPane } from "./connections.js";
import { createFresh } from "./fresh.js";
import { createProjectPane } from "./project.js";
import { isAside, rootOf } from "./words.js";
import { keyOf } from "./overview.js";

/** @param {import("./view.js").Page} page */
export function createPages(page) {
  const body = document.body;
  const { actions, nodes } = page;

  let paneFrom = null; // the project (its key) a page was opened from, so closing goes back to it
  let freshFrom = null; // the project whose page New session was opened from: Back returns to that page, not to all projects
  const fresh = createFresh(document, {
    dirs: (p, o) => actions.dirs(p, o),
    scratch: () => actions.scratch(),
    drop: (cwd, name, base64) => actions.dropIn(cwd, name, base64),
    files: (cwd, query) => actions.filesIn(cwd, query),
    commandsIn: (cwd) => actions.commandsIn(cwd),
    capabilities: () => page.meta?.capabilities ?? null,
    connections: () => actions.connections(),
    capabilitiesOf: (name) => actions.capabilitiesOf(name),
    ready: (name) => actions.ready(name),
    openConnections: () => openConnections(true),
    projects: () => page.overview.all.filter((p) => p.cwd && !isAside(p.cwd)).map((p) => ({ name: p.name, cwd: p.cwd })),
    close: () => {
      const p = freshFrom !== null ? page.overview.find(freshFrom) : null;
      freshFrom = null;
      if (p) openProject(p);
      else closePane(true);
    },
    start: async (cwd, opts) => {
      page.arrive.picking();
      page.arrive.headFor(rootOf(cwd));
      const r = await actions.start(cwd, opts);
      page.arrive.pickDone(r);
      return r;
    },
  });
  const projPane = createProjectPane(document, {
    go: (href, r) => page.arrive.goIn(href, projPane.key || null, Boolean(r.live && !r.ended && r.phaseKind === "waiting")),
    fresh: (cwd) => openFresh(cwd),
    close: () => closePane(true),
  });
  let connsFrom = null; // where the cursor goes back to from the connections: the welcome's button, or that of the settings (which have closed)
  let connsFromFresh = false; // the connections were opened from the new-session window: Back returns to it, with what was written there
  const conns = createConnectionsPane(document, {
    list: () => actions.connections(),
    add: (entry) => actions.addConnection(entry),
    use: (name) => actions.useConnection(name),
    remove: (name) => actions.removeConnection(name),
    close: () => closeConnections(),
  });
  document.getElementById("panes").append(fresh.node, projPane.node, conns.node);
  const paneOpen = () => fresh.isOpen || projPane.isOpen || conns.isOpen;

  function openConnections(fromFresh = false, from = page.settings.button) {
    connsFrom = from;
    page.settings.close(false);
    connsFromFresh = fromFresh;
    if (fromFresh) fresh.pause();
    nodes.ovCol.hidden = true;
    conns.open(fromFresh ? "Back to the new session (Esc)" : "Back to projects (Esc)");
  }
  function closeConnections() {
    if (!connsFromFresh) {
      closePane(false);
      return void connsFrom.focus();
    }
    connsFromFresh = false;
    conns.close();
    fresh.resume();
  }

  function openFresh(cwd = null, as = "session") {
    page.settings.close(false);
    if (!projPane.isOpen && cwd !== null) paneFrom = rootOf(cwd);
    freshFrom = projPane.isOpen ? projPane.key : null;
    projPane.close();
    if (body.dataset.pane) {
      delete body.dataset.pane;
      page.arrive.room(null);
    }
    nodes.ovCol.hidden = true;
    actions.loadCapabilities?.();
    fresh.open(cwd, as);
  }
  /** Something new, begun from the overview itself and from no project on it. */
  function beginNew(as) {
    paneFrom = null;
    openFresh(null, as);
  }
  function openProject(p) {
    paneFrom = keyOf(p);
    fresh.close();
    nodes.ovCol.hidden = true;
    projPane.open(p);
    // the project's page is already in its room: its colour rises behind its sessions
    body.dataset.pane = "project";
    page.arrive.room(p.cwd);
    page.leave.render();
  }
  function closePane(back) {
    if (!paneOpen()) return;
    fresh.close();
    projPane.close();
    conns.close();
    if (body.dataset.pane) {
      delete body.dataset.pane;
      if (body.dataset.screen !== "session") page.arrive.room(null);
    }
    nodes.ovCol.hidden = false;
    page.leave.render();
    if (page.overview.welcome.isShown) page.overview.askReady(); // a connection may have been added, or chosen
    if (!back) return;
    if (page.overview.welcome.isShown) return void page.overview.welcome.focus();
    if (!page.overview.focusOn(paneFrom)) nodes.newSession.focus();
  }
  nodes.newSession.addEventListener("click", () => beginNew());
  document.getElementById("new-project").addEventListener("click", () => beginNew("project"));

  return {
    /** The project's page and the new-session window themselves: isOpen, and what each file says of its own. */
    project: projPane,
    fresh,
    /** Whether any of them is open, in place of the overview. */
    get isOpen() {
      return paneOpen();
    },
    openProject,
    /** The new-session window, in the folder `cwd`. */
    openFresh,
    beginNew,
    /** The connections. `from`: what the cursor goes back to. */
    openConnections,
    /** Back to the page of projects. `back`: the cursor goes to the project the page was opened from, else to New session. */
    close: closePane,
    /** Esc, in whichever is open: one step back. */
    escape() {
      if (conns.isOpen && conns.keep()) return; // a question about removing one: Esc keeps it
      if (conns.isOpen) closeConnections();
      else closePane(true);
    },
    /** Whether the page that is open is one that takes Esc before the note about the project just left does. */
    get escapeFirst() {
      return fresh.isOpen || conns.isOpen;
    },
  };
}
