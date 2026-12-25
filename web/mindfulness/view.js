// Mindfulness's view: the page's core. It holds what the page knows, draws it at most once per frame, and says which of the two screens is
// shown: the overview of every project, or the one project that fills the window; and it tells the light how things stand. The session itself (its bar,
// the conversation, a request and the rules for answering it, the message box, status, acts, changes, banners) is the kit's (web/kit/session.js); the page
// around it is drawn by one file for each concern, with a stylesheet of the same name beside most of them:
//
//   scene.js         the horizon, the one light on it, and a project's skyline           (the canvas; its place is in style.css)
//   moments.js       the frame of a moment: arriving, waiting, reading, beginning again, leaving, closing the day    (moments.css)
//   overview.js      every project, the box that finds one                               (overview.css), and welcome.js (welcome.css)
//   pages.js         a project's sessions, a new session, the connections                (pages.css, fresh.css), each its own file
//   settings.js      the settings and the look                                           (settings.css)
//   arrive.js        going in; the page after four hours away
//   now.js           what the agent is doing now; the project and your one line          (session.css, now.css)
//   conversation.js  the finished steps, folded                                          (conversation.css)
//   answer.js        a request has the page                                              (answer.css)
//   box.js           the message box: its height, a draft for each session               (box.css)
//   panels.js        beside the conversation: changes, files, terminal, background tasks (panels.css)
//   controls.js      More: the session's controls                                        (controls.css)
//   elsewhere.js     another session needs an answer                                     (elsewhere.css)
//   wait.js, read.js the quiet view, and something to read in it                         (read.css)
//   bell.js          a sound when a session needs you and you are not looking
//   programs.js      whether a project's own programs may start: the question before a session, and the answer in More
//   connect.js       going on with this session on claude.ai: the word for it, and the page before it
//   again.js         after ten minutes away
//   leave.js         the way out and back in
//   day.js           the end of the day                                                  (day.css)
//   lines.js         the lines you write for yourself, kept by the server
//   keys.js          the theme's own keys: which of the above is asked
//
// Each is made once, by createX(page), and gives back a few functions; the others reach it as page.x (page.leave, page.panels), when they need it and
// not while they are made. What only one of them uses on the page it looks up itself. words.js has the sentences with names in them, common.js the small
// helpers. style.css has the tokens and the three places every screen is made of; session.css the frame of a project's screen.
//
// Principles: one thing to read, one line to write or press on, small words under it. The agent's step is said in words at all times. Only what needs an
// answer may interrupt, and only it is warm. Leaving says where things stand. Nothing moves unprompted but the light, new text, and what needs you.
//
// Everything shown is built with createElement and textContent.
import { createTyping } from "../kit/typing.js";
import { beganAt, sinceAt, standsOf } from "../kit/stands.js";
import { el } from "../kit/dom.js";
import { createScene } from "./scene.js";
import { createLines } from "./lines.js";
import { createMoments } from "./moments.js";
import { createArrive } from "./arrive.js";
import { createNow } from "./now.js";
import { createConversation } from "./conversation.js";
import { createAnswer } from "./answer.js";
import { createLeave } from "./leave.js";
import { createOverview } from "./overview.js";
import { createPages } from "./pages.js";
import { createSettings } from "./settings.js";
import { createElsewhere } from "./elsewhere.js";
import { createPanels } from "./panels.js";
import { createControls } from "./controls.js";
import { createBox } from "./box.js";
import { createConnect } from "./connect.js";
import { createPrograms } from "./programs.js";
import { createWait, isUnheard } from "./wait.js";
import { createRead } from "./read.js";
import { createBell } from "./bell.js";
import { createAgain } from "./again.js";
import { createDay } from "./day.js";
import { createKeys } from "./keys.js";
import { rootOf } from "./words.js";
import { keepWritten, takeWritten } from "./common.js";

/**
 * What the files of the page share. Only view.js writes `state`, `meta`, `which` and `seen`.
 * @typedef {object} Page
 * @property {object} actions what the page can ask for (main.js)
 * @property {Record<string, HTMLElement>} nodes the places on the page that more than one file needs
 * @property {object} session the kit's session view, and `sn` its nodes
 * @property {object | null} state the session shown, as the store has it
 * @property {object | null} meta what the store knows besides: the lists, the connection, which session is shown, your lines
 * @property {string | null} which the live handle or past id last drawn
 * @property {{ which: string, past: boolean, cwd: string | null, stands: string, href: string, sessionId: string | null } | null} seen
 *   the session shown, as last drawn: which it is, always, even before its first state has come (then it says only where it is, if
 *   the lists know). The project just left is this, as it was when you left.
 * @property {() => { which: string, sessionId: string | null } | null} here the session shown, as lines.js knows one
 * @property {() => void} reach puts out of reach what is out of sight: the screen not shown, or both under a moment
 * @property {() => void} lit a moment opened or closed: the light and the skyline are told at once
 * @property {() => void} lightChanged the look changed, or the column is narrower or wider: the light is drawn again where it now stands
 * And each concern under its own name: lines, moments, settings, arrive, now, conversation, answer, leave, overview, pages, elsewhere, panels, controls,
 * box, connect, wait, read, bell, again, day.
 */

/**
 * @param {object} actions the theme's own (main.js); the session's are the kit's, added by `kit.sessionView`
 * @param {{ sessionView: Function }} kit the kit's entry (start.js)
 * @param {ReturnType<import("./place.js").placeSession>} own what place.js made
 */
export function createView(actions, kit, own) {
  const $ = (id) => document.getElementById(id);
  const body = document.body;
  const nodes = {
    overview: $("overview"), ovCol: $("ov-col"), projects: $("projects"), filter: $("filter"), newSession: $("new-session"),
    sessionScreen: $("session-screen"), side: $("side"), tray: $("tray"), elsewhereZone: $("elsewhere-zone"), elsewhereNote: $("elsewhere-note"),
  };
  /** @type {Page} */
  const page = { actions, nodes, session: null, sn: null, state: null, meta: null, which: null, seen: null };

  // The theme's own places count as typing places (the kit's answer rules): a request never takes the cursor from them, and y and n never answer from
  // them or within 2 seconds of a key in them. The words about another session are among them: from there you are thinking of that one, and a y must not
  // answer this one. So is your own line in the head, and every moment. A new place that can hold the cursor is added here.
  const place = (node, words) => ({ typing: createTyping({ form: node }), node, words });
  const session = kit.sessionView(actions, {
    typing: [
      place(nodes.overview, "the list of projects"),
      place($("moment"), "the page in front of the session"),
      place($("here-one"), "your own line, at the top"),
      place(nodes.tray, "the session's controls"),
      place(nodes.side, "the panel beside the conversation"),
      place(nodes.elsewhereZone, "the words about another session"),
      place(nodes.elsewhereNote, "the note about another session"),
    ],
    picking: () => page.arrive.picking(),
    pickDone: (r) => page.arrive.pickDone(r),
    toList: () => page.leave.open(),
    heldBack: () => null,
    requestSeen: () => page.answer.inView(),
    showRequest: () => page.answer.show(),
    escapeAgain: () => page.now.escapeAgain(),
    render: () => render(),
  });
  const sn = session.nodes;
  Object.assign(page, { session, sn, here: () => (page.which === null ? null : { which: page.which, sessionId: page.state?.id ?? page.seen?.sessionId ?? null }), reach, lightChanged: () => scene.draw(), redraw: () => render(), lit: () => page.state && light(body.dataset.screen === "session") });

  // Started with --fake or --demo: said once, in one place that is always there, so nobody takes what the fake agent says for Claude's.
  // Where the window has no room for it beside the column, the stylesheet shows it under the words of the overview and of a new session instead.
  const MADE_UP = document.querySelector('meta[name="undivided-fake"]') ? "A made-up agent answers here. Nothing is sent to Claude." : "";
  if (MADE_UP) body.append(el("p", { class: "fake-mark", text: MADE_UP }));

  const lines = (page.lines = createLines(page));
  const moments = (page.moments = createMoments(page));
  const bell = (page.bell = createBell(page));
  page.settings = createSettings(page);
  const arrive = (page.arrive = createArrive(page));
  const box = (page.box = createBox(page));
  const pages = (page.pages = createPages(page));
  const leave = (page.leave = createLeave(page));
  const overview = (page.overview = createOverview(page));
  if (MADE_UP) for (const under of [$("ov-col").querySelector(".under"), pages.fresh.node.querySelector(".under")]) under.append(el("p", { class: "fake-mark flow", text: MADE_UP }));
  const now = (page.now = createNow(page, own));
  const conversation = (page.conversation = createConversation(page));
  const answer = (page.answer = createAnswer(page));
  const controls = (page.controls = createControls(page));
  const connect = (page.connect = createConnect(page));
  const programs = (page.programs = createPrograms(page));
  const elsewhere = (page.elsewhere = createElsewhere(page));
  const panels = (page.panels = createPanels(page));
  const wait = (page.wait = createWait(page));
  page.read = createRead(page);
  page.again = createAgain(page);
  const day = (page.day = createDay(page));

  // ---- the light -------------------------------------------------------------------------------------------------------------------

  /** Where the column you read ends, on the screen that is shown: the light stands there. */
  function edge() {
    const at = $(body.dataset.moment ? "moment" : body.dataset.screen === "session" ? "under" : "ov-col");
    const r = at?.getBoundingClientRect?.();
    if (!r?.width) return null;
    const side = parseFloat(globalThis.getComputedStyle?.(at.querySelector(".under") ?? at)?.paddingRight ?? "") || 0;
    return r.right - side;
  }
  const scene = (page.scene = createScene(document, $("scene"), { edge, foot: () => moments.foot }));
  const time = (iso) => {
    const t = Date.parse(iso ?? "");
    return Number.isFinite(t) ? t : null;
  };
  /** The light says what the words on the screen say: how this session stands, or on the overview what the large sentence begins with. */
  function light(inSession) {
    const { state, meta, seen } = page;
    if (inSession) {
      const cwd = rootOf(state.cwd ?? seen?.cwd ?? arrive.goingTo ?? null);
      const stands = meta.reading || isUnheard(meta) ? "closed" : standsOf(state);
      return scene.set({ cwd, stands, began: beganAt(state), since: stands === "working" ? null : sinceAt(state), land: moments.land });
    }
    const open = (meta.sessions ?? []).filter((x) => !x.ended);
    const first = isUnheard(meta) ? null : (open.find((x) => standsOf(x) === "waiting") ?? open.find((x) => standsOf(x) === "working"));
    if (!first || pages.isOpen || page.settings.isOpen) return scene.set({ cwd: null, stands: "closed", began: null, since: null, land: false });
    scene.set({ cwd: rootOf(first.cwd ?? null), stands: standsOf(first), began: time(first.turnStartedAt), since: null, land: false });
  }

  // ---- drawing, at most once per frame ----------------------------------------------------------------------------------

  let frame = null;
  function update(nextState, nextMeta) {
    box.keepDrafts(nextMeta);
    page.state = nextState;
    page.meta = nextMeta;
    session.set(nextState, nextMeta);
    now.title();
    if (silent && !nextMeta.silent) readLines();
    silent = nextMeta.silent === true;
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
    // A moment belongs to the screen it stands before.
    if (arrived || (changed && !inSession)) moments.close(false);
    if (changed && !inSession && page.seen) leave.hasLeft(page.seen);
    page.which = which;
    const { picked, forRequest } = arrived ? arrive.landed(knownCwd(which)) : { picked: false, forRequest: false };
    if (arrived) {
      page.seen = { which, past: reading, cwd: knownCwd(which), stands: "closed", href: hereHref(), sessionId: null };
      arrive.headFor(null); // said once, for the arrival; from here the session and the lists say where it is
      leave.came();
    }

    setScreen(inSession ? "session" : "overview");
    nodes.sessionScreen.classList.toggle("past", reading); // a past or watched session: nothing that sends is shown
    if (inSession) {
      const typingHere = document.activeElement === sn.prompt;
      session.applyPromptState(); // a box that is still shut cannot take the focus
      if (typingHere && sn.prompt.disabled) sn.log.focus(); // and one that shuts gives it to the conversation, not to nothing
      if (!sn.prompt.disabled && !sn.prompt.placeholder) sn.prompt.placeholder = "Say something";
    }
    if (changed && inSession) {
      pages.close(false); // a page over the overview does not wait there for the way back
      page.settings.close(false);
    }
    pages.fresh.refresh();
    if (changed || picked) {
      // Going in: the message box (a past one is read: the conversation). Coming out: the project just left, so Enter goes back.
      if (inSession) (reading || sn.prompt.disabled || (picked && forRequest) ? sn.log : sn.prompt).focus();
      else overview.focus();
    } else if (arrived && inSession && (lost(document.activeElement) || nodes.tray.contains(document.activeElement))) {
      // From one session to another. More was the one before's: it closes, so that Enter on Fork does not fork the fork, and the cursor is on the work.
      controls.close(false);
      box.focusWork();
    }
    restarted();
    session.renderBanners();
    if (inSession) {
      const { state } = page;
      // Only the session's own state says where it stands; until it has come (cwd still null), what the lists know stands.
      if (state.cwd) page.seen = { which, past: reading, cwd: state.cwd, stands: reading ? "closed" : standsOf(state), href: hereHref(), sessionId: state.id };
      lines.settle(page.here());
      if (page.meta.handle && state.cwd) box.settle(which, state.id);
      arrive.render(); // before the conversation is drawn: whether you stand in the doorway first
      page.again.render();
      wait.render(); // and a request comes to a clear page
      session.renderSession();
      conversation.render();
      answer.render();
      now.render();
      controls.render();
      connect.render();
      panels.sync();
      leave.render();
    } else if (changed) controls.close(false);
    elsewhere.render(inSession);
    overview.render(false);
    day.render();
    bell.render();
    light(inSession);
    if (firstDraw) {
      firstDraw = false;
      // Transitions only once the first screen is drawn: a page opened on a session does not fade into it.
      requestAnimationFrame(() => setTimeout(() => (body.dataset.ready = ""), 0));
    }
  }

  const lost = (node) => !node || node === body || Boolean(node.closest?.("[hidden]"));

  // Undivided was started again: this page belongs to the launch before, and can reach nothing until it is read again. What is written in it comes along.
  const reload = el("button", { type: "button", class: "go", text: "Reload this page" });
  reload.addEventListener("click", () => actions.reload());
  const again = el("div", { id: "restarted", class: "banner", role: "alert", hidden: true }, el("span", { text: "Undivided was started again. Reload this page to go on. What you have written stays." }), reload);
  $("banners").append(again);
  function restarted() {
    if (again.hidden === page.meta.restarted) again.hidden = !page.meta.restarted;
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

  /** Which screen is current: the overview or the project. How one gives way to the other is the stylesheet's; nothing here waits on it. */
  function setScreen(name) {
    if (body.dataset.screen !== name) body.dataset.screen = name;
    nodes.overview.classList.toggle("is-current", name === "overview");
    nodes.sessionScreen.classList.toggle("is-current", name === "session");
    reach();
  }
  /** What is not in sight is out of reach: no Tab, no screen reader, no click. Under a moment that is both screens. */
  function reach() {
    const free = body.dataset.moment ? null : body.dataset.screen;
    nodes.overview.inert = free !== "overview";
    nodes.sessionScreen.inert = free !== "session";
  }

  // Your lines are read once as the page opens, and again when you are back in it: another page may have written one. Until they have come nothing is
  // decided from their being empty.
  const readLines = () => lines.read().then((first) => first && render());
  let silent = false; // when Undivided answers again, what it could not be given before is offered again (lines.js)
  // What a reload would have lost: a draft, and a line the server does not have yet.
  const written = takeWritten();
  box.restore(written?.drafts);
  pages.fresh.restore(written?.first);
  lines.restore(written?.lines);
  readLines();
  /** You are leaving this window, or it is closing: what was not kept yet is, and that you were here. */
  function away() {
    lines.flush();
    keepWritten({ drafts: box.written(), lines: lines.unsent(), first: pages.fresh.written() });
    if (page.state?.cwd && (page.meta?.handle || page.meta?.reading)) lines.visit(page.state.cwd);
  }
  document.addEventListener("visibilitychange", () => document.hidden && away());
  globalThis.addEventListener?.("pagehide", away);

  /** The person is back in this window, perhaps from signing in in a terminal: what was missing is asked for again. */
  function returned() {
    overview.returned();
    pages.fresh.returned();
    readLines();
  }

  return { ...session, update, returned, askPrograms: programs.ask, notBegun: () => arrive.pickDone(null), listens: () => bell.listens, ...createKeys(page) };
}
