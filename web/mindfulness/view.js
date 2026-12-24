// Mindfulness's view: the page's core. It holds what the page knows, draws it at most once per frame, and says which of the two screens is
// shown: the overview of every project, or the one project that fills the window. The session itself (its bar, the conversation, a request
// and the rules for answering it, the message box, status, acts, changes, banners) is the kit's (web/kit/session.js); the page around
// it is drawn by one file for each concern, with a stylesheet of the same name beside most of them:
//
//   arrive.js    the passage in, and the room: the project's colour behind the work     (arrive.css)
//   now.js       what the agent is doing now, and where you are                         (now.css)
//   answer.js    the card of a request, made calmer                                     (answer.css)
//   leave.js     the way out and back in, and the note about the project just left      (leave.css)
//   overview.js  all projects, the box that finds one, the welcome                      (overview.css)
//   pages.js     over the overview: a project's sessions, a new session, connections    (pages.css)
//   settings.js  the connections' button and the look                                   (settings.css)
//   glow.js      a request waiting in another session                                   (glow.css)
//   panels.js    beside the conversation: changes, files, terminal, background tasks    (panels.css)
//   controls.js  the session's controls, in a sheet                                     (controls.css)
//   box.js       the message box: its height, a draft for each session                  (box.css)
//   keys.js      the theme's own keys: which of the above is asked
//
// Each is made once, by createX(page), and gives back a few functions; the others reach it as page.x (page.leave, page.panels), when
// they need it and not while they are made. What only one of them uses on the page it looks up itself. style.css has the tokens and
// what everything shares; session.css the frame of a project's screen, conversation.css what is in the conversation (the kit draws both).
// common.js has the small helpers.
//
// Principles: M1 deep focus without worry; M2 a passage the user starts, one project fills the window; M3 a quiet mark at the edge; M4
// the work shown calmly. R1 the agent's step in words at all times; R2 only a blocking stop may interrupt; R3 a request is the kit's
// complete card; R5 leaving a project says where it stands; R6 quiet must be trustworthy; R7 nothing moves unprompted but the glow and
// new text; R8 few colours (only the art has any), one column; R9 nothing forced.
//
// Everything shown is built with createElement, createElementNS (the art) and textContent.
import { standing } from "../kit/portfolio.js";
import { createTyping } from "../kit/typing.js";
import { el } from "../kit/dom.js";
import { createArrive } from "./arrive.js";
import { createNow } from "./now.js";
import { createAnswer } from "./answer.js";
import { createLeave } from "./leave.js";
import { createOverview } from "./overview.js";
import { createPages } from "./pages.js";
import { createSettings } from "./settings.js";
import { createGlow } from "./glow.js";
import { createPanels } from "./panels.js";
import { createControls } from "./controls.js";
import { createBox } from "./box.js";
import { createKeys } from "./keys.js";

/**
 * What the files of the page share. Only view.js writes `state`, `meta`, `which` and `seen`.
 * @typedef {object} Page
 * @property {object} actions what the page can ask for (main.js)
 * @property {Record<string, HTMLElement>} nodes the places on the page that more than one file needs
 * @property {object} session the kit's session view, and `sn` its nodes
 * @property {object | null} state the session shown, as the store has it
 * @property {object | null} meta what the store knows besides: the lists, the connection, which session is shown
 * @property {string | null} which the live handle or past id last drawn
 * @property {{ which: string, past: boolean, cwd: string | null, standing: object | null, href: string, sessionId: string | null } | null} seen
 *   the session shown, as last drawn: which it is, always, even before its first state has come (then it says only where it is, if
 *   the lists know). The project just left is this, as it was when you left.
 * And each concern under its own name: arrive, now, answer, leave, overview, pages, settings, glow, panels, controls, box.
 */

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
    overview: $("overview"), ovCol: $("ov-col"), projects: $("projects"), filter: $("filter"), newSession: $("new-session"),
    sessionScreen: $("session-screen"), side: $("side"), tray: $("tray"), orbZone: $("orb-zone"), orbPanel: $("orb-panel"),
  };
  /** @type {Page} */
  const page = { actions, nodes, session: null, sn: null, state: null, meta: null, which: null, seen: null };

  // The theme's own places count as typing places (the kit's answer rules): a request never takes the cursor from them, and y and n
  // never answer from them or within 2 seconds of a key in them. The glow and its note are among them: from there you are thinking
  // about another session, and a y must not answer this one. A new place that can hold the cursor is added here.
  const session = kit.sessionView(actions, {
    typing: [
      { typing: createTyping({ form: nodes.overview }), node: nodes.overview, words: "the list of projects" },
      { typing: createTyping({ form: nodes.tray }), node: nodes.tray, words: "the session's controls" },
      { typing: createTyping({ form: nodes.side }), node: nodes.side, words: "the panel beside the conversation" },
      { typing: createTyping({ form: nodes.orbZone }), node: nodes.orbZone, words: "the glow for a session waiting elsewhere" },
      { typing: createTyping({ form: nodes.orbPanel }), node: nodes.orbPanel, words: "the note about a session waiting elsewhere" },
    ],
    picking: () => page.arrive.picking(),
    pickDone: (r) => page.arrive.pickDone(r),
    toList: () => page.leave.comeOut(true),
    heldBack: () => null,
    render: () => render(),
  });
  const sn = session.nodes;
  page.session = session;
  page.sn = sn;

  page.settings = createSettings(page);
  // Started with --fake: said on both screens, so nobody takes what the fake agent says for Claude's.
  if (document.querySelector('meta[name="undivided-fake"]')) {
    const mark = () => el("p", { class: "fake-mark", text: "A fake agent answers here. Nothing is sent to Claude." });
    $("ov-status").parentNode.insertBefore(mark(), $("ov-status"));
    $("foot").prepend(mark());
  }
  const arrive = (page.arrive = createArrive(page));
  const box = (page.box = createBox(page));
  const pages = (page.pages = createPages(page));
  const overview = (page.overview = createOverview(page));
  const leave = (page.leave = createLeave(page)); // its note goes in after the welcome
  const now = (page.now = createNow(page, own));
  const answer = (page.answer = createAnswer(page));
  const controls = (page.controls = createControls(page));
  const glow = (page.glow = createGlow(page));
  const panels = (page.panels = createPanels(page));

  // ---- drawing, at most once per frame ----------------------------------------------------------------------------------

  let frame = null;
  function update(nextState, nextMeta) {
    box.keepDrafts(nextMeta);
    page.state = nextState;
    page.meta = nextMeta;
    session.set(nextState, nextMeta);
    now.title();
    if (frame) return;
    let timer = null;
    const run = () => {
      if (!frame) return;
      frame = null;
      clearTimeout(timer);
      render();
      box.drawn();
    };
    frame = run;
    timer = setTimeout(run, 120); // a page in the background gets no animation frames
    requestAnimationFrame(run);
  }

  let firstDraw = true;

  function render() {
    if (!page.state || !page.meta) return;
    const reading = Boolean(page.meta.reading);
    const inSession = Boolean(page.meta.handle) || reading;
    const which = page.meta.reading ?? page.meta.handle ?? null;
    const arrived = which !== null && which !== page.which;
    const changed = session.screen(inSession, reading);
    if (arrived || !inSession) panels.close(false);
    if (changed && !inSession && page.seen) leave.hasLeft(page.seen);
    if (inSession) leave.forget();
    page.which = which;
    const { picked, forRequest } = arrived ? arrive.landed() : { picked: false, forRequest: false };
    if (arrived) {
      page.seen = { which, past: reading, cwd: knownCwd(which), standing: null, href: hereHref(), sessionId: null };
      arrive.headFor(null); // said once, for the arrival; from here the session and the lists say where it is
    }

    setScreen(inSession ? "session" : "overview", arrived && !changed);
    nodes.sessionScreen.classList.toggle("past", reading); // a past or watched session: nothing that sends is shown
    if (inSession) {
      const typingHere = document.activeElement === sn.prompt;
      session.applyPromptState(); // a box that is still shut cannot take the focus
      if (typingHere && sn.prompt.disabled) sn.log.focus(); // and one that shuts gives it to the conversation, not to nothing
      if (!sn.prompt.disabled && !sn.prompt.placeholder) sn.prompt.placeholder = "Say something";
    }
    if (changed && inSession) pages.close(false); // a page over the overview does not wait there for the way back
    pages.fresh.refresh();
    if (changed || picked) {
      // Going in: the message box (a past one is read: the conversation). Coming out: the project just left, so Enter goes back.
      if (inSession) (reading || sn.prompt.disabled || (picked && forRequest) ? sn.log : sn.prompt).focus();
      else overview.focus();
    }
    session.renderBanners();
    if (inSession) {
      session.renderSession();
      answer.render();
      now.render();
      controls.render();
      panels.sync();
      // Only the session's own state says where it stands; until it has come (cwd still null), what the lists know stands.
      const { state } = page;
      if (state.cwd) page.seen = { which, past: reading, cwd: state.cwd, standing: standing(state), href: hereHref(), sessionId: state.id };
      arrive.room(state.cwd ?? page.seen?.cwd ?? arrive.goingTo);
    } else if (changed) {
      controls.close(false);
      arrive.room(null);
    }
    glow.render(inSession);
    overview.render(false);
    if (changed && !inSession) leave.openProject();
    leave.render();
    if (firstDraw) {
      firstDraw = false;
      // Transitions only once the first screen is drawn: a page opened on a session does not fade into it.
      requestAnimationFrame(() => setTimeout(() => (body.dataset.ready = ""), 0));
    }
  }

  /** Where a session is, as the lists say, before its own state has come. */
  function knownCwd(which) {
    const { meta } = page;
    const liveRow = (meta.sessions ?? []).find((s) => s.id === which);
    if (liveRow?.cwd) return liveRow.cwd;
    const pastRow = (meta.past ?? []).find((p) => p.sessionId === which || p.liveId === which);
    return pastRow?.cwd ?? arrive.goingTo ?? null;
  }

  /** The address of the session shown, as a page at `/` writes it. */
  function hereHref() {
    const { meta } = page;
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

  /** The person is back in this window, perhaps from signing in in a terminal: what was missing is asked for again. */
  function returned() {
    overview.returned();
    pages.fresh.returned();
  }

  return { ...session, update, returned, ...createKeys(page) };
}
