// Mindfulness's view: the overview of every project as covers, the passage into one and out again, the one project that fills the
// window, its controls in a sheet one step away, and the glow at the edge for a request waiting elsewhere. The session itself (its
// bar, the conversation, a request and the rules for answering it, the message box, status, acts, changes, banners) is the kit's
// (web/kit/session.js); this draws the page around it.
//
// Principles: M1 deep focus without worry; M2 a passage the user starts, one project fills the
// window; M3 a quiet mark at the edge; M4 the work shown calmly. R1 the agent's step in words at all times; R2 only a blocking stop
// may interrupt; R3 a request is the kit's complete card; R5 leaving a project says where it stands; R6 quiet must be trustworthy;
// R7 nothing moves unprompted but the glow and new text; R8 few colours (only the art has any), one column; R9 nothing forced.
//
// Everything shown is built with createElement, createElementNS (the art) and textContent.
import { projects, waitingElsewhere, standing, folderName, agoWords } from "../kit/portfolio.js";
import { createTyping } from "../kit/typing.js";
import { setTextIfChanged, displayName } from "../kit/composer.js";
import { shownTitle } from "../kit/acts.js";
import { phaseWords } from "../kit/phase.js";
import { watchView } from "../kit/watch.js";
import { createFilesPart } from "../kit/files.js";
import { createTerminalPart } from "../kit/terminal.js";
import { el, put } from "../kit/dom.js";
import { targetOf, hrefOf, projectWords, shortWords, matches, orbWords, waitingEntry, isAside, gather, rootOf, leftOff, leftWords, NEAR, SHOWN } from "./words.js";
import { drawArt, grainLayer, hueOf, askedInkOf } from "./art.js";
import { faceControl } from "./typeface.js";
import { SETTINGS, settingControl } from "./size.js";
import { runsOn } from "../kit/status.js";
import { createConnectionsPane } from "./connections.js";
import { createFresh } from "./fresh.js";
import { createProjectPane } from "./project.js";
import { createLeftNote } from "./left.js";
import { createWelcome } from "./welcome.js";
import { wireGrip } from "./grip.js";

const PICK_MS = 10_000; // a session chosen here takes the cursor to its message box when it arrives within this long
const HERE_SHOWN = 8; // sessions of this project listed among the controls before "Show all"
const BOX_MAX_REM = 11; // the message box grows with what is typed, to this height, then scrolls

const plainKey = (e) => !(e.ctrlKey || e.metaKey || e.altKey || e.isComposing);
const chord = (e, letter) => e.ctrlKey && e.shiftKey && !e.metaKey && !e.altKey && !e.repeat && !e.isComposing && (e.code === `Key${letter}` || e.key === letter || e.key === letter.toLowerCase());
const stillAsked = () => Boolean(globalThis.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches);
const setProp = (node, name, value) => node?.style?.setProperty?.(name, value);
const dropProp = (node, name) => node?.style?.removeProperty?.(name);
/** The page's localStorage, or null where there is none (or it is refused). Asked for when needed. */
function pageStorage() {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/**
 * @param {object} actions the theme's own (main.js); the session's are the kit's, added by `kit.sessionView`
 * @param {{ sessionView: Function }} kit the kit's entry (start.js)
 * @param {{ nowline: HTMLElement, nowPhase: HTMLElement, nowWords: HTMLElement, nowHint: HTMLElement, runsWarn: HTMLElement,
 *   runsWarnWords: HTMLElement, runsWarnHide: HTMLElement }} own what place.js made
 */
export function createView(actions, kit, own) {
  const $ = (id) => document.getElementById(id);
  const body = document.body;
  const nodes = {
    overview: $("overview"), sessionScreen: $("session-screen"), filter: $("filter"), projects: $("projects"), more: $("more-projects"), asideToggle: $("aside-projects"), ovCol: $("ov-col"), panes: $("panes"), newSession: $("new-session"),
    ovStatus: $("ov-status"), cwd: $("cwd"), startForm: $("startform"), startButton: $("startbutton"), ovFoot: $("ov-foot"),
    toOverview: $("to-overview"), hereName: $("here-name"), hereTitle: $("here-title"), hereState: $("here-state"), hereWord: $("here-word"),
    side: $("side"), sideTitle: $("side-title"), sideClose: $("side-close"), sideTasksNone: $("side-tasks-none"), tasksCount: $("panel-tasks-count"),
    tray: $("tray"), trayToggle: $("tray-toggle"), trayClose: $("tray-close"), trayHead: $("tray-head"), trayNote: $("tray-note"),
    hereSessions: $("here-sessions"), hereAll: $("here-all"), newHere: $("new-here"), trayFace: $("tray-face"),
    orbZone: $("orb-zone"), orb: $("orb"), orbLabel: $("orb-label"), orbSay: $("orb-say"), orbPanel: $("orb-panel"), orbList: $("orb-list"), orbLater: $("orb-later"),
    column: $("column"), foot: $("foot"), grain: $("grain"),
    ...own,
  };

  let state = null;
  let meta = null;
  let frame = null;

  // The theme's own places count as typing places (the kit's answer rules): a request never takes the cursor from them, and y and n
  // never answer from them or within 2 seconds of a key in them. The glow and its note are among them: from there you are thinking
  // about another session, and a y must not answer this one.
  const session = kit.sessionView(actions, {
    typing: [
      { typing: createTyping({ form: nodes.overview }), node: nodes.overview, words: "the list of projects" },
      { typing: createTyping({ form: nodes.tray }), node: nodes.tray, words: "the session's controls" },
      { typing: createTyping({ form: nodes.side }), node: nodes.side, words: "the panel beside the conversation" },
      { typing: createTyping({ form: nodes.orbZone }), node: nodes.orbZone, words: "the glow for a session waiting elsewhere" },
      { typing: createTyping({ form: nodes.orbPanel }), node: nodes.orbPanel, words: "the note about a session waiting elsewhere" },
    ],
    picking: () => picking(),
    pickDone: (r) => pickDone(r),
    toList: () => comeOut(true),
    heldBack: () => null,
    render: () => render(),
  });
  const sn = session.nodes;

  // The look: the typeface, text size, width and density, in the sheet and at the foot of the overview.
  const storage = pageStorage();
  // Changing one changes how tall a line is, so the message box is measured again.
  const sized = () => requestAnimationFrame(() => sizeBox());
  const connsButton = el("button", { id: "open-connections", type: "button", class: "pill", text: "Connections", title: "What sessions run on: your Claude login, an API key, or a gateway" });
  connsButton.addEventListener("click", () => openConnections());
  nodes.ovFoot.append(el("p", { class: "ov-conns" }, connsButton));
  nodes.ovFoot.append(put(el("div", { class: "settings" }), faceControl(document, storage), ...SETTINGS.map((s) => settingControl(document, storage, s, sized))));
  nodes.ovFoot.append(nodes.ovFoot.querySelector(".ov-keys")); // the keys last, to the eye and to Tab
  // Started with --fake: said on both screens, so nobody takes what the fake agent says for Claude's.
  if (document.querySelector('meta[name="undivided-fake"]')) {
    const mark = () => el("p", { class: "fake-mark", text: "A fake agent answers here. Nothing is sent to Claude." });
    nodes.ovStatus.parentNode.insertBefore(mark(), nodes.ovStatus);
    nodes.foot.prepend(mark());
  }
  nodes.trayFace.append(faceControl(document, storage));
  for (const s of SETTINGS) $(`tray-${s.name}`)?.append(settingControl(document, storage, s, sized));

  // The page's grain: still, fine, over everything (its own file builds it; nothing is loaded).
  const grain = grainLayer(document);
  if (grain) nodes.grain.append(grain);

  // ---- the two pages over the overview: a project's sessions, and the new-session window ------------------------------------------

  let paneFrom = null; // the project (its key) a page was opened from, so closing goes back to it
  let freshFrom = null; // the project whose page New session was opened from: Back returns to that page, not to all projects
  const fresh = createFresh(document, {
    dirs: (p, o) => actions.dirs(p, o),
    scratch: () => actions.scratch(),
    drop: (cwd, name, base64) => actions.dropIn(cwd, name, base64),
    files: (cwd, query) => actions.filesIn(cwd, query),
    commandsIn: (cwd) => actions.commandsIn(cwd),
    capabilities: () => meta?.capabilities ?? null,
    connections: () => actions.connections(),
    capabilitiesOf: (name) => actions.capabilitiesOf(name),
    ready: (name) => actions.ready(name),
    openConnections: () => openConnections(true),
    projects: () => allProjects.filter((p) => p.cwd && !isAside(p.cwd)).map((p) => ({ name: p.name, cwd: p.cwd })),
    close: () => {
      const p = freshFrom !== null ? allProjects.find((x) => keyOf(x) === freshFrom) : null;
      freshFrom = null;
      if (p) openProject(p);
      else closePane(true);
    },
    start: async (cwd, opts) => {
      picking();
      goingTo = rootOf(cwd);
      const r = await actions.start(cwd, opts);
      pickDone(r);
      return r;
    },
  });
  const projPane = createProjectPane(document, {
    go: (href, r) => goIn(href, projPane.key || null, Boolean(r.live && !r.ended && r.phaseKind === "waiting")),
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
  nodes.panes.append(fresh.node, projPane.node, conns.node);
  const paneOpen = () => fresh.isOpen || projPane.isOpen || conns.isOpen;

  function openConnections(fromFresh = false, from = menu) {
    connsFrom = from;
    closeMenu(false);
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
    closeMenu(false);
    if (!projPane.isOpen && cwd !== null) paneFrom = rootOf(cwd);
    freshFrom = projPane.isOpen ? projPane.key : null;
    projPane.close();
    if (body.dataset.pane) {
      delete body.dataset.pane;
      room(null);
    }
    nodes.ovCol.hidden = true;
    actions.loadCapabilities?.();
    fresh.open(cwd, as);
  }
  function openProject(p) {
    paneFrom = keyOf(p);
    fresh.close();
    nodes.ovCol.hidden = true;
    projPane.open(p);
    // the project's page is already in its room: its colour rises behind its sessions
    body.dataset.pane = "project";
    room(p.cwd);
    renderLeft();
  }
  /** Back to the page of projects. `back`: the cursor goes to the project the page was opened from, else to New session. */
  function closePane(back) {
    if (!paneOpen()) return;
    fresh.close();
    projPane.close();
    conns.close();
    if (body.dataset.pane) {
      delete body.dataset.pane;
      if (body.dataset.screen !== "session") room(null);
    }
    nodes.ovCol.hidden = false;
    renderLeft();
    if (welcome.isShown) askReady(); // a connection may have been added, or chosen
    if (!back) return;
    if (welcome.isShown) return void welcome.focus();
    const li = paneFrom !== null ? [...nodes.projects.querySelectorAll("li.project")].find((x) => x.dataset.key === paneFrom) : null;
    const link = li?.querySelector("a.go");
    if (link) {
      setActive(paneFrom);
      link.focus();
    } else nodes.newSession.focus();
  }
  nodes.newSession.addEventListener("click", () => {
    paneFrom = null;
    openFresh(null);
  });
  $("new-project").addEventListener("click", () => {
    paneFrom = null;
    openFresh(null, "project");
  });

  // ---- the welcome, while there is no project ------------------------------------------------------------------------------------

  const welcome = createWelcome(document, {
    begin: () => {
      paneFrom = null;
      openFresh(null, "project");
    },
    connect: (button) => openConnections(false, button),
  });
  nodes.projects.parentNode.insertBefore(welcome.node, nodes.projects);
  let readySeq = 0;
  let readyState = null;
  /** Whether a session could start at all: asked while the welcome shows, so what has to be done first is said before anything is tried. */
  async function askReady() {
    const mine = ++readySeq;
    const r = await actions.ready();
    if (mine !== readySeq) return;
    readyState = r.ok ? r.state : null;
    // Nobody is signed in, but a connection that would do is saved and only not chosen: that is said too.
    const saved = readyState === "signed_out" || readyState === "refused" ? await actions.connections() : null;
    if (mine !== readySeq) return;
    welcome.ready(r, saved?.ok ? (saved.connections.find((c) => !c.inUse && !c.builtIn && !c.problem)?.name ?? null) : null);
  }
  function showWelcome(on) {
    if (on === welcome.isShown) return;
    const held = document.activeElement;
    welcome.node.hidden = !on;
    // With no project there is nothing to find, and one way to begin: the welcome's own.
    for (const n of [nodes.filter.closest(".find"), nodes.newSession.closest(".ov-new")]) if (n) n.hidden = on;
    if (!on) {
      if (welcome.node.contains(held)) nodes.newSession.focus();
      return;
    }
    if (held === nodes.filter || held === nodes.newSession) welcome.focus();
    askReady();
  }

  // ---- the settings, behind the button by the search ------------------------------------------------------------------------
  const menu = $("ov-menu");
  function closeMenu(back) {
    if (nodes.ovFoot.hidden) return;
    nodes.ovFoot.hidden = true;
    menu.setAttribute("aria-expanded", "false");
    if (back) menu.focus();
  }
  menu.addEventListener("click", () => {
    if (!nodes.ovFoot.hidden) return closeMenu(false);
    nodes.ovFoot.hidden = false;
    menu.setAttribute("aria-expanded", "true");
  });
  document.addEventListener("pointerdown", (e) => {
    if (nodes.ovFoot.hidden || nodes.ovFoot.contains(e.target) || menu.contains(e.target)) return;
    closeMenu(false);
  });
  for (const n of [nodes.ovFoot, menu]) n.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || nodes.ovFoot.hidden) return;
    e.stopPropagation();
    closeMenu(true);
  });

  // ---- wiring -------------------------------------------------------------------------------------------------------

  nodes.startForm.addEventListener("submit", (e) => {
    e.preventDefault();
    picking();
    Promise.resolve(actions.start(nodes.cwd.value)).then(pickDone);
  });
  nodes.filter.addEventListener("input", () => {
    showAll = false;
    renderOverview(true);
  });
  nodes.more.addEventListener("click", () => {
    showAll = true;
    renderOverview(true);
    // The first project that was behind "Show all" has the cursor, so the list goes on from where it was.
    nodes.projects.querySelectorAll("li.project")[SHOWN]?.querySelector("a.go")?.focus();
  });
  nodes.asideToggle.addEventListener("click", () => {
    showAside = !showAside;
    renderOverview(true);
  });
  nodes.toOverview.addEventListener("click", () => comeOut(true));
  nodes.trayToggle.addEventListener("click", () => (nodes.tray.hidden ? openTray(true) : closeTray(true)));
  nodes.trayClose.addEventListener("click", () => closeTray(true));
  nodes.newHere.addEventListener("click", () => {
    if (!state?.cwd) return;
    picking();
    closeTray(false);
    Promise.resolve(actions.start(state.cwd)).then(pickDone);
  });
  nodes.hereAll.addEventListener("click", () => {
    hereAll = true;
    hereSig = null;
    renderHere();
    nodes.hereSessions.querySelectorAll("a")[HERE_SHOWN]?.focus();
  });
  nodes.orb.addEventListener("click", () => (nodes.orbPanel.hidden ? openPanel() : closePanel(false)));
  nodes.orbLater.addEventListener("click", () => closePanel(true));
  // The sheet of controls closes when the cursor goes elsewhere (Rename, a session chosen, Ctrl+. to a request): it is a step
  // aside, not a place that stays over the work.
  document.addEventListener("focusin", (e) => {
    const t = e.target;
    if (!nodes.tray.hidden && t instanceof HTMLElement && !nodes.tray.contains(t) && t !== nodes.trayToggle && t !== body) closeTray(false);
  });
  // The message box grows with what is typed (a pill of one line, up to a few), then scrolls.
  sn.prompt.addEventListener("input", () => sizeBox());

  // ---- each session keeps its own draft ---------------------------------------------------------------------------------
  //
  // The message box is one element for every session. What is typed in it belongs to the session it was typed in: going to
  // another session puts this draft aside and brings back that one's, in the same moment the store changes session, so Enter can
  // never send one session's words to another. A past or watched session has no box (null): nothing is put there.

  const drafts = new Map();
  let draftFor = null;
  function keepDrafts(nextMeta) {
    const which = nextMeta?.reading ? null : (nextMeta?.handle ?? null);
    if (which === draftFor) return;
    const box = sn.prompt;
    if (draftFor !== null) {
      if (box.value) drafts.set(draftFor, box.value);
      else drafts.delete(draftFor);
    }
    box.value = which === null ? "" : drafts.get(which) ?? "";
    draftFor = which;
    sizeBox();
  }

  function sizeBox() {
    const box = sn.prompt;
    if (typeof box.scrollHeight !== "number" || !box.style?.setProperty) return;
    setProp(box, "--box-h", "0px");
    const rem = parseFloat(globalThis.getComputedStyle?.(document.documentElement)?.fontSize ?? "16") || 16;
    const want = Math.min(box.scrollHeight, BOX_MAX_REM * rem);
    if (want > 0) setProp(box, "--box-h", `${want}px`);
    else dropProp(box, "--box-h");
    boxFilled = Boolean(box.value);
  }
  let boxFilled = false;

  // ---- drawing, at most once per frame ----------------------------------------------------------------------------------

  function update(nextState, nextMeta) {
    keepDrafts(nextMeta);
    state = nextState;
    meta = nextMeta;
    session.set(state, meta);
    title();
    if (frame) return;
    let timer = null;
    const run = () => {
      if (!frame) return;
      frame = null;
      clearTimeout(timer);
      render();
      if (boxFilled && !sn.prompt.value) sizeBox(); // sent: the box goes back to one line
    };
    frame = run;
    timer = setTimeout(run, 120); // a page in the background gets no animation frames
    requestAnimationFrame(run);
  }

  function title() {
    if (!meta?.handle && !meta?.reading) return void (document.title = "Undivided");
    const word = meta.reading ? (watchView(state, meta) ? "Watching" : "Past session") : meta.connection === "gone" ? "Not running" : phaseWords(state).word;
    document.title = `${word} - ${shownTitle(folderName(state.cwd ?? lastSeen?.cwd ?? goingTo), 40)} - Undivided`;
  }

  let shownWhich = null; // the live handle or past id last shown
  let pickedAt = null; // when a session was chosen here (performance.now()), until it arrives
  // Gone to because a request waits there (the glow's Go to it, a project that says it waits on you): the cursor lands in the
  // conversation, not the message box, so the kit's request takes it when it is drawn. Nothing is answered by arriving.
  let toRequest = false;
  let goingTo = null; // the folder of the project chosen, until its session's own state says where it is
  const picking = (forRequest = false) => {
    pickedAt = performance.now();
    toRequest = forRequest;
  };
  const pickDone = (r) => {
    if (!r?.ok) pickedAt = null;
  };
  // { which, past, cwd, standing, href } of the session shown, as last drawn: which session it is, always, even before its first state
  // has come (then it says only where it is, if the lists know). The project just left is this, as it was when you left.
  let lastSeen = null;
  let left = null; // the session just left, for the way back in, for as long as the page is open; `read`: the list has been read again since
  let note = null; // the note about it (R5), until you go in somewhere or put it away: { off, cwd, href, then, fresh, went, tell }
  let backTo = null; // the project (its key) whose page coming out of a session opens, once the overview is drawn
  let firstDraw = true;

  function render() {
    if (!state || !meta) return;
    const reading = Boolean(meta.reading);
    const inSession = Boolean(meta.handle) || reading;
    const which = meta.reading ?? meta.handle ?? null;
    const arrived = which !== null && which !== shownWhich;
    const changed = session.screen(inSession, reading);
    if ((arrived || !inSession) && sideOpen) closeSide(false);
    if (changed && !inSession && lastSeen) leave(lastSeen);
    if (inSession) note = null;
    shownWhich = which;
    const picked = arrived && pickedAt !== null && performance.now() - pickedAt < PICK_MS;
    if (arrived) pickedAt = null;
    if (arrived) {
      lastSeen = { which, past: reading, cwd: knownCwd(which), standing: null, href: hereHref(), sessionId: null };
      goingTo = null; // said once, for the arrival; from here the session and the lists say where it is
    }

    setScreen(inSession ? "session" : "overview", arrived && !changed);
    nodes.sessionScreen.classList.toggle("past", reading); // a past or watched session: nothing that sends is shown
    if (inSession) {
      const typingHere = document.activeElement === sn.prompt;
      session.applyPromptState(); // a box that is still shut cannot take the focus
      if (typingHere && sn.prompt.disabled) sn.log.focus(); // and one that shuts gives it to the conversation, not to nothing
      if (!sn.prompt.disabled && !sn.prompt.placeholder) sn.prompt.placeholder = "Say something";
    }
    if (changed && inSession) closePane(false); // a page over the overview does not wait there for the way back
    fresh.refresh();
    if (changed || picked) {
      // Going in: the message box (a past one is read: the conversation). Coming out: the project just left, so Enter goes back.
      if (inSession) (reading || sn.prompt.disabled || (picked && toRequest) ? sn.log : sn.prompt).focus();
      else overviewFocus();
    }
    if (arrived) toRequest = false;
    session.renderBanners();
    if (inSession) {
      session.renderSession();
      tidyRequest();
      renderNow();
      renderStrip();
      renderTray();
      syncSide();
      // Only the session's own state says where it stands; until it has come (cwd still null), what the lists know stands.
      if (state.cwd) lastSeen = { which, past: reading, cwd: state.cwd, standing: standing(state), href: hereHref(), sessionId: state.id };
      room(state.cwd ?? lastSeen?.cwd ?? goingTo);
    } else if (changed) {
      closeTray(false);
      room(null);
    }
    renderOrb(inSession);
    renderOverview(false);
    if (changed && !inSession && backTo !== null) {
      // Out by Back or s: the session's own project page, the screen before it; that page's Back goes on to all projects.
      const p = allProjects.find((x) => keyOf(x) === backTo);
      backTo = null;
      if (p) openProject(p);
    }
    renderLeft();
    if (firstDraw) {
      firstDraw = false;
      // Transitions only once the first screen is drawn: a page opened on a session does not fade into it.
      requestAnimationFrame(() => setTimeout(() => (body.dataset.ready = ""), 0));
    }
  }

  // ---- the project just left (R5; left.js) -------------------------------------------------------------------------------------------

  const leftNote = createLeftNote(document, {
    back: () => note && wayBack() && goIn(wayBack(), note.cwd, note.kind === "waiting"),
    dismiss: () => putAway(),
  });
  nodes.projects.parentNode.insertBefore(leftNote.node, nodes.projects);
  nodes.overview.append(leftNote.say);

  function leave(seen) {
    const out = (left = { ...seen, then: meta.sessions, read: false });
    const mine = (note = { off: leftOff(seen), cwd: seen.cwd, then: meta.sessions, fresh: false, went: false, tell: true });
    // The list on the page may be older than what you saw as you left: until it has been read again, the note says what you saw.
    (async () => {
      // A read that another one overtakes is dropped by the store, and one can fail: a few tries, then what you saw stands.
      for (let i = 0; i < 3 && !mine.fresh && mine === note; i++) mine.fresh = (await actions.readSessions?.()) === true;
    })().then(() => {
      if (mine.fresh) out.read = true;
      if (mine !== note) return;
      renderLeft();
      // Said once, when it is known what it waits for: from here on, a change is only shown.
      if (mine.tell) leftNote.tell(mine.off.name, leftNow());
      mine.tell = false;
    });
  }

  /** The address of the session just left. One closed since is its past session, to read or resume; null when nothing of it was kept. */
  function wayBack() {
    if (!left) return null;
    if (left.past || meta.sessions === null || (!left.read && meta.sessions === left.then) || meta.sessions.some((s) => s.id === left.which)) return left.href;
    const kept = (meta.past ?? []).find((p) => p.sessionId === left.sessionId);
    return kept ? `/?p=${encodeURIComponent(kept.sessionId)}` : null;
  }

  const leftNow = () => leftWords(note.off, { live: note.fresh ? meta.sessions : null, past: meta.past, went: note.went });

  /** The note, on whichever of its two pages is shown: its own project's, or all projects. */
  function renderLeft() {
    if (!note) return leftNote.hide();
    const there = projPane.isOpen ? projPane.key === (rootOf(note.cwd ?? null) ?? "") : true;
    if (!there) return void (leftNote.node.hidden = true);
    if (meta.sessions !== note.then) note.fresh = true;
    const words = leftNow();
    note.went = words.went;
    note.kind = words.kind;
    if (projPane.isOpen) projPane.top(leftNote.node);
    else if (leftNote.node.parentNode !== nodes.ovCol) nodes.ovCol.insertBefore(leftNote.node, nodes.projects);
    leftNote.show(note.off.name, words, wayBack() !== null);
  }

  /** The note goes. The cursor stays where it is, unless it was in the note. */
  function putAway() {
    const had = leftNote.node.contains(document.activeElement);
    note = null;
    leftNote.hide();
    if (!had) return;
    if (projPane.isOpen) projPane.focus();
    else overviewFocus();
  }

  /** Where a session is, as the lists say, before its own state has come. */
  function knownCwd(which) {
    const liveRow = (meta.sessions ?? []).find((s) => s.id === which);
    if (liveRow?.cwd) return liveRow.cwd;
    const pastRow = (meta.past ?? []).find((p) => p.sessionId === which || p.liveId === which);
    return pastRow?.cwd ?? goingTo ?? null;
  }

  /** The room behind the session: the project's colour, the same as its cover's, and the tint of your own words. None on the overview. */
  let roomFor;
  function room(cwd) {
    const key = cwd ?? null;
    if (key === roomFor) return;
    roomFor = key;
    if (key === null) {
      dropProp(body, "--room");
      dropProp(body, "--page-ink-asked");
    } else {
      setProp(body, "--room", hueOf(rootOf(key)));
      setProp(body, "--page-ink-asked", askedInkOf(rootOf(key))); // your own words, in a pale tint of the project's colour
    }
  }

  /** The address of the session shown, as a page at `/` writes it. */
  function hereHref() {
    const enc = encodeURIComponent;
    if (meta.handle) return `/?s=${enc(meta.handle)}`;
    return meta.watching ? `/?w=${enc(meta.reading)}` : `/?p=${enc(meta.reading)}`;
  }

  /** Which screen is current: the overview or the project. The passage is the stylesheet's (a blurred crossfade); nothing here waits on it. */
  let arriveFlip = false;
  function setScreen(name, sameScreenArrival) {
    if (body.dataset.screen !== name) {
      body.dataset.passage = name === "session" ? "in" : "out";
      body.dataset.screen = name;
    } else if (sameScreenArrival && name === "session") {
      // From one session to another (the glow's Go to it, another session of this project): the column arrives again, gently.
      arriveFlip = !arriveFlip;
      nodes.sessionScreen.dataset.arrive = arriveFlip ? "a" : "b";
    }
    nodes.overview.classList.toggle("is-current", name === "overview");
    nodes.sessionScreen.classList.toggle("is-current", name === "session");
    // The screen not shown is out of reach: no Tab, no screen reader, no click, while it fades.
    nodes.overview.inert = name !== "overview";
    nodes.sessionScreen.inert = name !== "session";
  }

  // ---- inside: what the agent is doing now, and where you are -------------------------------------------------------------

  /** R1: the kit's phase and its detail, said above the message box (the kit's own words, from its bar in the sheet), in full. */
  let warnHidden = null; // the warning put away, with the session it was about
  own.runsWarnHide.addEventListener("click", () => {
    warnHidden = `${shownWhich} ${runsOn(state)?.differs}`;
    renderNow();
    (sn.prompt.disabled ? sn.log : sn.prompt).focus();
  });

  function renderNow() {
    setTextIfChanged(nodes.nowPhase, sn.phase.textContent);
    const detail = sn.now.textContent;
    const conn = sn.conn.hidden || meta.reading ? "" : sn.conn.textContent; // a past session says so once, in its own bar
    const runs = runsOn(state);
    const differs = runs?.differs ?? null;
    const key = differs && `${shownWhich} ${differs}`;
    own.runsWarn.hidden = !differs || key === warnHidden; // what a session runs on, when it is not what was chosen
    setTextIfChanged(own.runsWarnWords, own.runsWarn.hidden ? "" : `${runs.words} ${differs}`);
    setTextIfChanged(nodes.nowWords, [detail, conn].filter(Boolean).join(" "));
    setTextIfChanged(nodes.nowHint, session.turnActive() ? "Esc stops the turn" : "");
    const phase = sn.phase.dataset.phase ?? "";
    nodes.nowline.dataset.phase = phase;
    nodes.hereState.dataset.phase = phase;
    setTextIfChanged(nodes.hereWord, sn.phase.textContent);
  }

  /**
   * A calmer card: the kit's long paragraph of key help is put behind a small "Keys" disclosure in the same card (closed, reached by
   * Tab, read by a screen reader once opened). The kit's element is moved, not changed or removed; the same keys work either way.
   */
  function tidyRequest() {
    const help = sn.request.querySelector("p.hint.keys");
    if (!help || help.parentNode?.localName === "details") return;
    const box = el("details", { class: "req-keys" }, el("summary", { text: "Keys" }));
    help.parentNode.insertBefore(box, help);
    help.remove();
    box.append(help);
  }

  function renderStrip() {
    const name = displayName(folderName(state.cwd ?? lastSeen?.cwd ?? null));
    setTextIfChanged(nodes.hereName, name);
    setTextIfChanged(nodes.hereTitle, state.title ? shownTitle(state.title, 80) : meta.reading ? "A past session" : "A new session");
    nodes.hereName.title = state.cwd ?? "";
    nodes.hereTitle.title = state.title ?? "";
  }

  // ---- the sheet of controls ---------------------------------------------------------------------------------------------

  function openTray(focusIn) {
    closeSide(false);
    nodes.tray.hidden = false;
    nodes.trayToggle.setAttribute("aria-expanded", "true");
    renderTray();
    if (focusIn) nodes.trayHead.focus();
  }
  function closeTray(back) {
    if (nodes.tray.hidden) return;
    const had = nodes.tray.contains(document.activeElement);
    nodes.tray.hidden = true;
    nodes.trayToggle.setAttribute("aria-expanded", "false");
    if (back && had) nodes.trayToggle.focus();
  }

  function renderTray() {
    if (nodes.tray.hidden || !state || !meta) return;
    const waits = Boolean(meta.handle) && (state.requests?.length ?? 0) > 0;
    nodes.trayNote.hidden = !waits;
    setTextIfChanged(nodes.trayNote, waits ? "A request in this session is waiting on you, below. Esc closes these controls; Ctrl+. goes to it." : "");
    renderHere();
  }

  let hereSig = null;
  let hereAll = false;
  /** This project's sessions, among the controls: each one gone to (live) or read (past); the one shown is marked. */
  function renderHere() {
    const cwd = state?.cwd ?? null;
    const sig = [meta.sessions, meta.past, cwd, meta.handle, meta.reading, hereAll];
    if (hereSig && sig.every((v, i) => v === hereSig[i])) return;
    hereSig = sig;
    const mine = cwd ? projects({ live: meta.sessions ?? [], past: meta.past ?? [] }).find((p) => p.cwd === cwd) : null;
    const rows = mine?.sessions ?? [];
    const shown = hereAll ? rows : rows.slice(0, HERE_SHOWN);
    const at = document.activeElement;
    const heldHref = nodes.hereSessions.contains(at) ? at.getAttribute("href") : null;
    nodes.hereSessions.textContent = "";
    const now = Date.now();
    for (const r of shown) {
      const href = hrefOf(r);
      const current = (r.live && r.liveId === meta.handle) || (!r.live && r.sessionId === meta.reading);
      const a = el("a", { href, dir: "auto", text: shownTitle(r.title, 80) });
      if (current) a.setAttribute("aria-current", "page");
      a.addEventListener("click", (e) => {
        if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        closeTray(false);
        if (current) return void focusWork();
        picking(r.live && r.phaseKind === "waiting");
        actions.navigate(href);
      });
      const when = r.live && !r.ended ? (r.phase ?? "open") : r.updatedAt !== null ? `last active ${agoWords(r.updatedAt, now)}` : "";
      nodes.hereSessions.append(put(el("li", { class: current ? "current" : "" }), a, when ? el("span", { class: "when", text: when }) : null));
    }
    if (!rows.length) nodes.hereSessions.append(el("li", { class: "when", text: "No other session is recorded for this folder yet." }));
    nodes.hereAll.hidden = hereAll || rows.length <= HERE_SHOWN;
    nodes.hereAll.textContent = `Show all ${rows.length} sessions`;
    nodes.newHere.disabled = !cwd;
    if (heldHref) [...nodes.hereSessions.querySelectorAll("a")].find((a) => a.getAttribute("href") === heldHref)?.focus();
  }

  /** The cursor back to the work: the message box when it takes text, else the conversation. */
  function focusWork() {
    (sn.prompt.disabled || meta?.reading ? sn.log : sn.prompt).focus();
  }

  // ---- the glow: a request waiting in another session (M3, R2, R6) ------------------------------------------------------------

  let orbSig = "";
  /**
   * Only a blocking stop elsewhere (a request or a question) lights it; never a session finishing or making progress (R2). It never
   * takes the cursor: appearing and opening move no focus. The stylesheet fades it in over two seconds and lets it breathe slowly,
   * in the colour of the project that waits.
   */
  function renderOrb(inSession) {
    const waiting = inSession ? waitingElsewhere(meta, meta.handle ?? null) : [];
    const on = waiting.length > 0;
    const { say, label } = orbWords(waiting);
    if (on) nodes.orb.setAttribute("data-on", "");
    else nodes.orb.removeAttribute("data-on");
    if (on) setProp(nodes.orbZone, "--glow", hueOf(rootOf(waiting[0].cwd)));
    nodes.orb.tabIndex = on ? 0 : -1;
    nodes.orb.setAttribute("aria-hidden", on ? "false" : "true");
    setTextIfChanged(nodes.orbLabel, label);
    if (label) nodes.orb.setAttribute("aria-label", label);
    else nodes.orb.removeAttribute("aria-label");
    setTextIfChanged(nodes.orbSay, say);
    const sig = JSON.stringify(waiting.map((x) => [x.id, x.cwd, x.title, x.waitingFor ?? x.words]));
    if (sig !== orbSig) {
      orbSig = sig;
      const at = document.activeElement;
      const heldId = nodes.orbList.contains(at) ? at.dataset.id : null;
      nodes.orbList.textContent = "";
      for (const x of waiting) {
        const words = waitingEntry(x);
        const go = el("button", { type: "button", class: "orb-go pill go", text: "Go to it" });
        go.dataset.id = x.id;
        go.setAttribute("aria-label", `Go to it: ${words.project}, ${words.session}`);
        go.addEventListener("click", () => {
          closePanel(false);
          picking(true);
          goingTo = x.cwd ?? null;
          room(goingTo);
          actions.navigate(`/?s=${encodeURIComponent(x.id)}`);
        });
        nodes.orbList.append(el("li", {},
          el("p", { class: "orb-where" }, el("strong", { text: words.project }), " ", el("span", { text: words.session })),
          el("p", { class: "orb-what", text: words.what }),
          go));
      }
      if (heldId) [...nodes.orbList.querySelectorAll("button.orb-go")].find((b) => b.dataset.id === heldId)?.focus();
    }
    if (!on && !nodes.orbPanel.hidden) closePanel(false);
    // The glow was the focus and it has gone dark: the cursor goes back to the work, not to nothing.
    if (!on && (document.activeElement === nodes.orb || nodes.orbPanel.contains(document.activeElement))) focusWork();
  }

  function openPanel() {
    if (!nodes.orb.hasAttribute("data-on")) return;
    nodes.orbPanel.hidden = false;
    nodes.orb.setAttribute("aria-expanded", "true");
  }
  function closePanel(back) {
    const had = nodes.orbPanel.contains(document.activeElement);
    nodes.orbPanel.hidden = true;
    nodes.orb.setAttribute("aria-expanded", "false");
    if (back && (had || document.activeElement === nodes.orbLater)) nodes.orb.focus();
  }

  // ---- the overview: recent projects as covers, the rest as cards under "Earlier" ----------------------------------------------

  let allProjects = [];
  let dataFrom = [null, null];
  let ovSig = null;
  let showAll = false;
  let showAside = false; // scratch and temporary folders are set aside until asked for
  let activeKey = null; // the project the arrow keys are on (the only one in the Tab order)
  const keyOf = (p) => p.cwd ?? "";
  const narrow = globalThis.matchMedia?.("(max-width: 40rem)");
  narrow?.addEventListener?.("change", () => renderOverview(true));

  function renderOverview(force) {
    const q = nodes.filter.value;
    const minute = Math.floor(Date.now() / 60_000);
    const sig = [meta.sessions, meta.past, meta.pastLoading && meta.past === null, meta.pastError, q, showAll, showAside, left, minute];
    if (!force && ovSig && sig.every((v, i) => v === ovSig[i])) return;
    ovSig = sig;
    if (dataFrom[0] !== meta.sessions || dataFrom[1] !== meta.past) {
      dataFrom = [meta.sessions, meta.past];
      allProjects = gather(projects({ live: meta.sessions ?? [], past: meta.past ?? [] }));
    }
    if (projPane.isOpen) projPane.update(allProjects.find((p) => keyOf(p) === projPane.key) ?? null, Date.now());
    const liveById = new Map((meta.sessions ?? []).map((s) => [s.id, s]));
    // Most recently active first, as the kit orders them; a project waiting on you comes before the rest (it is the one that needs
    // you). A project whose sessions say no folder is listed too, last, as the kit orders it.
    const waits = (p) => p.sessions.some((r) => r.live && !r.ended && r.phaseKind === "waiting");
    const ordered = [...allProjects.filter(waits), ...allProjects.filter((p) => !waits(p))];
    // Scratch and temporary folders are set aside, unless a session is open in one (it may need you), one is being looked for by
    // typing, or they were asked for.
    const open = (p) => p.sessions.some((r) => r.live && !r.ended);
    const aside = ordered.filter((p) => isAside(p.cwd) && !open(p));
    const hide = !q.trim() && !showAside ? new Set(aside) : null;
    const found = ordered.filter((p) => !hide?.has(p) && matches(p, q));
    nodes.asideToggle.hidden = Boolean(q.trim()) || !aside.length;
    nodes.asideToggle.textContent = showAside ? "Hide scratch and temporary folders" : `Show ${aside.length} scratch and temporary ${aside.length === 1 ? "folder" : "folders"}`;
    nodes.asideToggle.setAttribute("aria-pressed", showAside ? "true" : "false");
    const shown = q.trim() || showAll ? found : found.slice(0, SHOWN);
    const near = narrow?.matches ? Math.min(NEAR, 2) : NEAR;

    const at = document.activeElement;
    const held = nodes.projects.contains(at) ? [at.closest("li.project")?.dataset.key, at.classList.contains("newhere") ? "newhere" : "go"] : null;
    nodes.projects.textContent = "";
    const now = Date.now();
    // A folder's path is said only where two projects share a name.
    const names = new Map();
    for (const p of allProjects) names.set(p.name, (names.get(p.name) ?? 0) + 1);
    const covers = shown.slice(0, near);
    const rest = shown.slice(near);
    if (covers.length) nodes.projects.append(put(el("ol", { class: "covers", "aria-label": "Recent projects" }), ...covers.map((p) => projectItem(p, "cover", liveById, now, names.get(p.name) > 1))));
    if (rest.length) {
      nodes.projects.append(el("h2", { class: "earlier-head", id: "earlier-head", text: "Earlier" }));
      nodes.projects.append(put(el("ol", { class: "cards", "aria-labelledby": "earlier-head" }), ...rest.map((p) => projectItem(p, "card", liveById, now, names.get(p.name) > 1))));
    }
    if (!shown.some((p) => keyOf(p) === activeKey)) activeKey = shown[0] ? keyOf(shown[0]) : null;
    setActive(activeKey);
    if (held) {
      const li = [...nodes.projects.querySelectorAll("li.project")].find((x) => x.dataset.key === held[0]);
      (li?.querySelector(held[1] === "newhere" ? "button.newhere" : "a.go") ?? li?.querySelector("a.go"))?.focus();
    }

    const hidden = found.length - shown.length;
    nodes.more.hidden = hidden <= 0;
    nodes.more.textContent = hidden > 0 ? `Show all ${found.length} projects` : "";
    const words = [];
    if (meta.sessions === null && meta.past === null && !meta.pastError) words.push("Reading your sessions.");
    else if (meta.pastLoading && meta.past === null) words.push("Reading your past sessions.");
    if (meta.pastError) words.push(meta.pastError);
    if (q.trim() && !found.length) words.push("No project matches. Clear the box to see them all.");
    // Both lists have been read and there is nothing to show: a newcomer, or someone whose only sessions are in scratch folders.
    showWelcome(!q.trim() && !found.length && meta.sessions !== null && meta.past !== null && !meta.pastError);
    setTextIfChanged(nodes.ovStatus, words.join(" "));
  }

  function projectItem(p, kind, liveById, now, twin) {
    const li = el("li", { class: `project ${kind}` });
    if (p.cwd !== null) li.dataset.cwd = p.cwd;
    li.dataset.key = keyOf(p);
    const w = projectWords(p, liveById, now);
    li.dataset.kind = w.kind;
    const target = targetOf(p);
    const href = target ? hrefOf(target) : null;
    const name = displayName(p.name);
    const frame = el("span", { class: "art", "aria-hidden": "true" });
    const art = drawArt(document, p.cwd);
    if (art) frame.append(art);
    // One short line to see ("4 minutes ago", "Waiting on you"); the whole sentence to hear, and in the tooltip.
    const sw = shortWords(p, liveById, now, { cover: kind === "cover" });
    const seen = el("span", { class: "state", "aria-hidden": "true", text: sw.short });
    seen.dataset.kind = sw.kind;
    const about = el("span", { class: "about", title: sw.full }, seen, el("span", { class: "sr", text: sw.full }));
    const go = el("a", { class: "go", href: href ?? "#", tabIndex: -1 }, frame, put(el("span", { class: "words" }), el("span", { class: "name", text: name, title: name }), about));
    go.addEventListener("click", (e) => {
      if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      if (!href) return;
      // A project with several sessions opens on the list of them; with one, or when a session there waits on you, straight in.
      if (p.sessions.length > 1 && w.kind !== "waiting") return openProject(p);
      swell(frame, p.cwd);
      goIn(href, p.cwd, w.kind === "waiting");
    });
    go.addEventListener("focus", () => setActive(keyOf(p)));
    const path = twin ? el("p", { class: "path", text: displayName(p.cwd ?? "") }) : null;
    let newBtn = null;
    if (p.cwd !== null) {
      // A folder that is recorded can take a new session; one that is not cannot (there is nowhere to start it).
      newBtn = el("button", { type: "button", class: "newhere pill quiet", tabIndex: -1, text: "New session" });
      newBtn.setAttribute("aria-label", `New session in ${name}`);
      newBtn.title = `Start a new session in ${displayName(p.cwd)}`;
      newBtn.addEventListener("click", () => openFresh(p.cwd));
    }
    return put(li, go, newBtn, path);
  }

  /** Only the active project is in the Tab order: Tab goes from it to its New session, and past the rest. */
  function setActive(key) {
    for (const li of nodes.projects.querySelectorAll("li.project")) {
      const on = li.dataset.key === key;
      li.classList.toggle("active", on);
      for (const n of li.querySelectorAll("a.go, button")) n.tabIndex = on ? 0 : -1;
    }
    activeKey = key;
  }

  /** Coming out: the project just left has the cursor, so Enter goes back; else the box that finds a project. */
  function overviewFocus() {
    renderOverview(true);
    const key = left ? (rootOf(left.cwd ?? null) ?? "") : null;
    const li = key !== null ? [...nodes.projects.querySelectorAll("li.project")].find((x) => x.dataset.key === key) : null;
    const link = li?.querySelector("a.go");
    if (link) {
      setActive(key);
      link.focus();
    } else if (welcome.isShown) welcome.focus();
    else nodes.filter.focus();
  }

  // ---- passages: in and out are the user's own moves, and change nothing (T12) -------------------------------------------------

  /** The colour of the chosen cover swells from it to fill the window as the passage begins. Not under reduce-motion. */
  function swell(from, cwd) {
    if (stillAsked() || typeof from?.getBoundingClientRect !== "function") return;
    const r = from.getBoundingClientRect();
    if (!r.width) return;
    const s = el("div", { class: "swell", "aria-hidden": "true" });
    if (typeof s.animate !== "function") return;
    setProp(s, "--x", `${r.left}px`);
    setProp(s, "--y", `${r.top}px`);
    setProp(s, "--w", `${r.width}px`);
    setProp(s, "--h", `${r.height}px`);
    setProp(s, "--room", hueOf(cwd));
    body.append(s);
    const k = (Math.hypot(globalThis.innerWidth ?? 1280, globalThis.innerHeight ?? 800) / r.width) * 2.2;
    const run = s.animate([{ transform: "scale(1)", opacity: 0.85 }, { transform: `scale(${k})`, opacity: 0 }], { duration: 1500, easing: "cubic-bezier(.22,.61,.24,1)" });
    run.onfinish = () => s.remove();
    run.oncancel = () => s.remove();
  }

  function goIn(href, cwd, forRequest = false) {
    picking(forRequest);
    goingTo = cwd ?? null;
    room(goingTo);
    actions.navigate(href);
  }

  /**
   * Out to the overview: the session is let go, not stopped or closed; it keeps running and its project says where it stands.
   * `toProject`: out to the session's project page rather than to all projects.
   */
  function comeOut(toProject = false) {
    if (body.dataset.screen !== "session") return;
    goingTo = null;
    const cwd = state?.cwd ?? lastSeen?.cwd ?? null;
    backTo = toProject && cwd ? rootOf(cwd) : null;
    actions.navigate("/");
  }

  /** Ctrl+Shift+S: out, or from the overview back in to the session just left (none left: nothing). */
  function toggleOut() {
    if (body.dataset.screen === "session") return comeOut();
    const to = wayBack();
    if (to) goIn(to, left.cwd);
  }

  // ---- keys: the theme's own, before the kit's (web/kit/keys.js asks these first) -------------------------------------------

  // ---- the panels beside the conversation: changes and background tasks, one click or one key away ---------
  //      A panel is a place for one of the kit's parts; what the part does is the kit's. One is open at a time. Opening one sends
  //      nothing to the session; the changes are read from git when asked for, as before.

  const PANELS = {
    changes: { title: "Changes", key: "d", past: true },
    files: { title: "Files", key: "f", past: true },
    terminal: { title: "Terminal", key: "x", past: false },
    tasks: { title: "Background tasks", key: "a", past: false },
  };
  const terminalPart = createTerminalPart(document, { run: (c) => actions.shellRun(c), stop: () => actions.shellStop(), load: () => actions.shellLoad() });
  document.getElementById("side-terminal").append(terminalPart.node);
  const filesPart = createFilesPart(document, { tree: (p) => actions.tree(p), file: (p) => actions.file(p) });
  document.getElementById("side-files").append(filesPart.node);
  const panelBtn = (name) => document.getElementById(`panel-${name}`);
  const panelBody = (name) => document.getElementById(`side-${name}`);
  let sideOpen = null;
  let sideFrom = null; // where the cursor was, so closing puts it back
  const panelOffered = (name) => Boolean(PANELS[name] && panelBtn(name) && !panelBtn(name).hidden);

  function openSide(name, focusIn = true) {
    if (!panelOffered(name)) return false;
    if (sideOpen === name) return true;
    if (sideOpen) shutPanel(sideOpen);
    else {
      // Where the cursor was, unless that is in the sheet of controls, which closes now: then the panel's own button.
      const at = document.activeElement;
      sideFrom = at instanceof HTMLElement && at !== body && !nodes.side.contains(at) && !nodes.tray.contains(at) ? at : null;
    }
    closeTray(false);
    sideOpen = name;
    nodes.side.hidden = false;
    nodes.side.dataset.panel = name;
    for (const n of Object.keys(PANELS)) {
      if (panelBody(n)) panelBody(n).hidden = n !== name;
      panelBtn(n)?.setAttribute("aria-expanded", String(n === name));
    }
    setTextIfChanged(nodes.sideTitle, PANELS[name].title);
    if (name === "changes" && sn.changes.hidden) sn.changesOpen.click();
    if (name === "tasks") {
      sn.agents.open = true;
      sn.status.open = true;
    }
    syncSide();
    if (focusIn) nodes.sideTitle.focus();
    // The terminal takes the cursor to its own line: that is where you type.
    if (name === "terminal") terminalPart.open();
    // The files are read when the panel opens; the part would take the cursor to its own title, which is not shown here.
    if (name === "files") filesPart.open().then(() => sideOpen === "files" && focusIn && nodes.side.contains(document.activeElement) && document.activeElement?.id === "files-title" && nodes.sideTitle.focus());
    return true;
  }
  /** What a panel's part needs when its panel goes away. */
  function shutPanel(name) {
    if (name === "changes" && !sn.changes.hidden) sn.changesClose.click();
    if (name === "files") filesPart.close();
    if (name === "terminal") terminalPart.close();
  }
  function closeSide(back) {
    if (!sideOpen) return;
    const had = nodes.side.contains(document.activeElement);
    const name = sideOpen;
    sideOpen = null;
    shutPanel(name);
    nodes.side.hidden = true;
    delete nodes.side.dataset.panel;
    for (const n of Object.keys(PANELS)) panelBtn(n)?.setAttribute("aria-expanded", "false");
    const to = sideFrom && sideFrom.isConnected && !sideFrom.hidden ? sideFrom : panelBtn(name);
    sideFrom = null;
    // The cursor never falls to the page: from there Esc would be the kit's, and could stop a turn.
    if (!had) return;
    if (back || body.dataset.screen === "session") (to && !to.hidden ? to : sn.log).focus();
  }
  /** With every render: which panels this session offers, the count of tasks out, and the line a panel says when it is empty. */
  function syncSide() {
    const reading = Boolean(meta?.reading);
    for (const [name, p] of Object.entries(PANELS)) {
      const b = panelBtn(name);
      if (b) b.hidden = reading && !p.past;
    }
    const live = Boolean(meta?.handle);
    const out = live ? (state?.agents ?? []).filter((a) => a.status === "running").length + (state?.background ?? []).filter((b) => b.running === true).length : 0;
    setTextIfChanged(nodes.tasksCount, out ? String(out) : "");
    nodes.sideTasksNone.hidden = out > 0 || (state?.agents ?? []).length > 0 || (state?.background ?? []).length > 0;
    // A run that is going shows on the terminal's icon, whichever panel is open; the part draws what the store holds.
    terminalPart.session(meta?.handle ?? ""); // its own history of commands per session, and a run the session kept
    terminalPart.update(meta?.shell ?? null);
    setTextIfChanged(document.getElementById("panel-terminal-on"), meta?.shell?.running ? "•" : "");
    if (sideOpen && !panelOffered(sideOpen)) return closeSide(false);
    // The kit closed the changes itself (another session came): its panel goes with it.
    if (sideOpen === "changes" && sn.changes.hidden) closeSide(false);
    if (sideOpen === "tasks" && !sn.agents.open) sn.agents.open = true;
    if (sideOpen === "tasks" && !sn.status.open) sn.status.open = true;
  }
  for (const name of Object.keys(PANELS)) panelBtn(name)?.addEventListener("click", () => (sideOpen === name ? closeSide(true) : openSide(name)));
  nodes.sideClose.addEventListener("click", () => closeSide(true));
  if ($("side-grip")) wireGrip(pageStorage(), { session: nodes.sessionScreen, side: nodes.side, grip: $("side-grip") });

  /** Keys on the overview (while it is shown), and o and c inside a project. True when the key was the theme's. */
  function listKey(e, inField) {
    const t = e.target;
    if (body.dataset.screen === "session") {
      if (inField || !plainKey(e) || e.shiftKey || e.repeat) return false;
      if (e.key === "o" && nodes.orb.hasAttribute("data-on")) {
        // The glow's key: to the glow, its note open. The user asked; nothing else moves.
        openPanel();
        nodes.orb.focus();
        return true;
      }
      const panel = Object.keys(PANELS).find((n) => PANELS[n].key === e.key);
      if (panel && panelOffered(panel)) {
        if (sideOpen === panel) closeSide(true);
        else openSide(panel);
        return true;
      }
      if (e.key === "c") {
        closeSide(false);
        if (nodes.tray.hidden) openTray(true);
        else closeTray(true);
        return true;
      }
      return false;
    }
    // A page over the overview (a project's sessions, the new-session window) has its own controls: the list's keys rest.
    if (paneOpen()) return false;
    if (!plainKey(e)) return false;
    const links = () => [...nodes.projects.querySelectorAll("a.go")];
    const onLink = t instanceof HTMLElement && t.classList.contains("go") && nodes.projects.contains(t);
    const at = links().indexOf(t);
    const go = (node) => {
      node?.focus();
      return true;
    };
    if (t === nodes.filter) {
      if ((e.key === "ArrowDown" || e.key === "Enter") && !e.repeat && links().length) return go(links()[0]);
      if (e.key === "Escape" && nodes.filter.value) {
        nodes.filter.value = "";
        showAll = false;
        renderOverview(true);
        return true;
      }
      return false;
    }
    if (inField) return false;
    if (e.key === "/") return go(nodes.filter);
    if (e.key === "ArrowDown" || (e.key === "ArrowRight" && onLink)) return go(onLink ? links()[Math.min(at + 1, links().length - 1)] : links()[0]);
    if (!onLink) return false;
    if (e.key === "ArrowUp" || e.key === "ArrowLeft") return go(at <= 0 ? nodes.filter : links()[at - 1]);
    if (e.key === "Home") return go(links()[0]);
    if (e.key === "End") return go(links().at(-1));
    if (e.key === "Enter") {
      if (!e.repeat) t.click();
      return true;
    }
    // Any other character typed on the list finds a project: it goes into the box.
    if (e.key.length === 1 && e.key !== " ") {
      nodes.filter.focus();
      nodes.filter.value += e.key;
      showAll = false;
      renderOverview(true);
      return true;
    }
    return false;
  }

  /** Esc in the theme's own places: closes what is open there, and never stops the turn from there. */
  function sidebarEscape(e) {
    const t = e.target;
    if (!(t instanceof HTMLElement)) return false;
    if (nodes.tray.contains(t)) {
      closeTray(true);
      return true;
    }
    if (nodes.side.contains(t)) {
      closeSide(true);
      return true;
    }
    if (nodes.orbZone.contains(t) || nodes.orbPanel.contains(t)) {
      closePanel(true);
      if (t === nodes.orb) nodes.orb.focus();
      return true;
    }
    // The note about the project just left goes first, wherever the cursor is on its page; the next Esc is the page's.
    if (nodes.overview.contains(t) && !leftNote.node.hidden && !fresh.isOpen && !conns.isOpen) {
      putAway();
      return true;
    }
    if (nodes.overview.contains(t) && paneOpen()) {
      if (conns.isOpen && conns.keep()) return true; // a question about removing one: Esc keeps it
      if (conns.isOpen) closeConnections();
      else closePane(true);
      return true;
    }
    return nodes.overview.contains(t);
  }

  /** Ctrl+Shift+S, from anywhere, the message box too: out to the overview, or back in. */
  function sidebarKey(e) {
    if (!chord(e, "S")) return false;
    toggleOut();
    return true;
  }

  /** t reaches the status, which is in the tasks panel. (a is that panel's own key.) */
  function screenKey(e, inField) {
    const wants = !inField && plainKey(e) && !e.shiftKey && !e.repeat && e.key === "t" && !sn.status.hidden;
    // The status is in the tasks panel: it opens first, so the kit's key finds its part shown.
    const opened = wants && sideOpen !== "tasks" && openSide("tasks", false);
    const taken = session.screenKey(e, inField);
    if (opened && !taken) closeSide(false);
    return taken;
  }

  /** The person is back in this window, perhaps from signing in in a terminal: what was missing is asked for again. */
  function returned() {
    if (welcome.isShown && !nodes.ovCol.hidden && readyState !== "ready") askReady();
    fresh.returned();
  }

  const view = {
    ...session,
    update,
    returned,
    listKey,
    sidebarEscape,
    sidebarKey,
    screenKey,
  };
  return view;
}
