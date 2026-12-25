// The kit's (web/kit/): a session, the same in every theme. buildSession(document) makes its parts as elements, detached, for a
// theme to place where it likes and style as it likes (web/kit/parts.js); createSessionView(parts, actions, options) holds all
// they do: the bar, the conversation, a request and the rules for answering it, the message box and its queue, the status and
// the subagents, rename, fork and rewind, the changes, the banners, and the bars over a past or watched session.
//
// A letter that is one of the page's shortcuts acts only when it is pressed alone, as y and n do (typing.js createAlone). Letters pressed one after
// another are writing, wherever the cursor is, and they go into the message box, the first one too.
//
// Everything shown is built with createElement and textContent. Session text (a reply, a command, a file's
// content) is never given to the browser as HTML. Long text is capped, with a button to show more, so a
// huge result cannot freeze the page.
import { modeLabel, effortLabel, count, toText, inputParts, firstLine, oneLine, selectOptions, modelName, resolveModelId } from "./format.js";
import { turnActive, phaseWords } from "./phase.js";
import { resumeCheck } from "./portfolio.js";
import { promptState, screenKey } from "./screen.js";
import { agentList, outWords, agentsHeading } from "./agents.js";
import { createAnswerGuard } from "./guard.js";
import {
  taskProgress, taskRows, backgroundRows, backgroundHeading, contextWords, markerWords, planWords, limitsText, limitsLine, limitsShown, limitsReadable, LIMITS_PREFIX, contextNote, closeHint, hasStatus, statusSummary, runsOn,
  statusKey, statusToggle, answerStep, confirmStep, statusCommand, mayRunCommand, mayRewind, confirmWords,
} from "./status.js";
import {
  promptActs, actsKey, shownTitle, nameWords, previewWords, rewindChoices, rewindRequest, confirmLabel, samePreview, RECHECK_WORDS, LIST_CHANGED_WORDS, putBackWords, rewoundWords,
  unnamedPrompts, UNNAMED_WORDS, rewindOffer, allShut, rewindEscape, mayRefocus, isHeld, closesForm, shownCount,
} from "./acts.js";
import { watchView, watchPhase, heldQuestion, heldRefusal, mayDrive } from "./watch.js";
import { fileRow, diffRows, basisWords, listSummary, truncatedWords, problemWords, diffNote, DIFF_FIRST, DIFF_CHUNK, moreRowsWords } from "./changes.js";
import { splitActions } from "./layout.js";
import { createComposer } from "./composer-ui.js";
import { imagesWords, setTextIfChanged, displayName } from "./composer.js";
import { createTyping, createFieldTyping, createAlone, guardPress, combineTyping, pageKey, isTextEntry, isPressable } from "./typing.js";
import {
  KEY_WINDOW_MS, LETTER_BEFORE_MS, requestKind, keyHelp, mayTakeFocus, TO_REQUEST_CHORD, allowAnswer, denyAnswer, suggestionChoices, suggestionAnswer,
  emptyPick, applyPick, unanswered, questionAnswer, planText, planRest, planAnswer,
} from "./request.js";
import { CLOSED_THERE, TOO_LATE, claudeAiWords, saidThere } from "./claude-ai.js";
import { askWords, stepLine, stepFate, NO_WORDS, visible } from "./plain.js";
import { drawAsk, drawRest, drawAlways, drawAnswers, saidWhy, codeLine, watchBelow } from "./ask.js";
import { el, put } from "./dom.js";
import { renderMarkdown } from "./markdown.js";

export { sessionActions } from "./actions.js";
export { buildSession } from "./parts.js";

/** The parts a session has (buildSession makes them all); createSessionView needs every one, placed or not. */
const PART_NAMES = ["bar", "pastBar", "watchBar", "agents", "status", "statusSay", "limits", "acts", "changes", "log", "queue", "request", "composer", "error", "notice", "heldq"];

/** Throws, naming every part that was not passed. */
function checkParts(parts) {
  const missing = PART_NAMES.filter((name) => !parts?.[name] || parts[name].nodeType !== 1);
  if (missing.length) throw new TypeError(`createSessionView: missing parts: ${missing.join(", ")}. Every part must be passed; a part a theme does not show may stay unplaced or hidden.`);
}

/** Throws, saying what is wrong, when a typing place the theme hands in is not one. */
function checkTyping(places) {
  if (!Array.isArray(places)) throw new TypeError("createSessionView: options.typing must be a list of { typing, node, words }");
  places.forEach((place, i) => {
    const at = `createSessionView: options.typing[${i}]`;
    if (!place || typeof place !== "object") throw new TypeError(`${at} must be { typing, node, words }`);
    const t = place.typing;
    if (!t || ["inside", "hasFocus", "sinceKey", "reset"].some((k) => typeof t[k] !== "function")) throw new TypeError(`${at}.typing must be what createTyping returns (inside, hasFocus, sinceKey, reset)`);
    if (!place.node || typeof place.node.contains !== "function") throw new TypeError(`${at}.node must be the element the typing place is`);
    if (typeof place.words !== "string" || !place.words.trim()) throw new TypeError(`${at}.words must say where it is, in words`);
  });
}

/** The element with this id in one of the parts (a part itself, or inside one), wherever the theme has put them. */
function inParts(parts, id) {
  for (const part of Object.values(parts)) {
    if (!part) continue;
    if (part.id === id) return part;
    const found = part.querySelector(`#${id}`);
    if (found) return found;
  }
  return null;
}

const PROSE_FIRST = 20_000; // characters of a reply or message drawn at first
const RESULT_FIRST = 4_000; // characters of a step's input or result drawn at first
const CHUNK = 100_000; // how much each "show more" adds
const LIVE_TAIL = 20_000; // while text is still arriving, only its tail is drawn
const ARM_MS = 500; // after a request appears, nothing answers it for this long
const NOT_KNOWN = "not known until your first message";
const EMPTY_LIVE = "Nothing has been said yet. Type a message below. Enter sends, Shift+Enter starts a new line, Esc stops the turn. Start with / for a command, or type @ for a file.";
const QUEUED_READ = "What you have queued is still read, as the next turn.";
const TAIL_ITEMS = 200; // a log opened with more items than this is drawn from its tail; "show earlier" adds this many

/** Text in a <pre>: the first `first` characters, then a button that adds `CHUNK` more at a time. */
function cappedPre(text, { first = RESULT_FIRST, className = "" } = {}) {
  const wrap = el("div", { class: "capped" });
  const pre = el("pre", { class: `text ${className}`.trim(), dir: /\bprose\b/.test(className) ? "auto" : false, tabIndex: -1 });
  let shown = Math.min(first, text.length);
  pre.textContent = text.slice(0, shown);
  wrap.append(pre);
  if (shown < text.length) {
    const more = el("button", { type: "button", class: "more" });
    const label = () => {
      const left = text.length - shown;
      more.textContent = left <= CHUNK ? `Show all (${count(left)} more characters)` : `Show ${count(CHUNK)} more (${count(left)} not shown)`;
    };
    label();
    more.addEventListener("click", () => {
      const to = text.length - shown <= CHUNK ? text.length : shown + CHUNK;
      pre.append(text.slice(shown, to));
      shown = to;
      if (shown >= text.length) {
        more.hidden = true;
        pre.focus();
      } else label();
    });
    wrap.append(more);
  }
  return wrap;
}

/** A reply, drawn as Markdown, with the same cap: "show more" draws it again with more of the text. */
function cappedMarkdown(text, { first = PROSE_FIRST } = {}) {
  const wrap = el("div", { class: "capped" });
  let shown = Math.min(first, text.length);
  let body = renderMarkdown(text.slice(0, shown));
  wrap.append(body);
  if (shown < text.length) {
    const more = el("button", { type: "button", class: "more" });
    const label = () => {
      const left = text.length - shown;
      more.textContent = left <= CHUNK ? `Show all (${count(left)} more characters)` : `Show ${count(CHUNK)} more (${count(left)} not shown)`;
    };
    label();
    more.addEventListener("click", () => {
      shown = text.length - shown <= CHUNK ? text.length : shown + CHUNK;
      const next = renderMarkdown(text.slice(0, shown));
      wrap.insertBefore(next, body);
      body.remove();
      body = next;
      if (shown >= text.length) {
        more.hidden = true;
        body.tabIndex = -1;
        body.focus();
      } else label();
    });
    wrap.append(more);
  }
  return wrap;
}

/** Prose (a message you sent, thinking) with the same cap. */
const prose = (text) => cappedPre(text, { first: PROSE_FIRST, className: "prose" });

const hiddenWords = (text) => `[the first ${count(text.length - LIVE_TAIL)} characters are hidden while the text is still arriving]`;
const tailOf = (text) => (text.length > LIVE_TAIL ? `${hiddenWords(text)}\n${text.slice(-LIVE_TAIL)}` : text);

/**
 * The session's behaviour, on the parts buildSession made (or any elements with the same ids).
 * @param {object} parts what buildSession returned, placed by the theme
 * @param {object} actions what the parts ask for: sessionActions(store, view) for the session's own commands, and the theme's
 *        start, navigate, resume, close, rename, fork, rewindPreview, rewind, changes, changeFile, files, loadCommands, stopTask,
 *        sendCommand, refreshSessions, dismissError, dismissNotice
 * @param {{ typing?: Array<{ typing: ReturnType<typeof createTyping>, node: HTMLElement, words: string }>,
 *           picking?: () => void, pickDone?: (r: object) => void, toList?: (() => void) | null,
 *           heldBack?: () => HTMLElement | null, render?: () => void, requestSeen?: () => boolean, showRequest?: () => void,
 *           escapeAgain?: () => void }} [options] the theme's own places and hooks:
 *        typing   more places where typing happens (the theme's own boxes and lists): a request never takes the focus from them,
 *                 and y and n never answer from them or within 2 seconds of a key in them. `words` says where, to the user.
 *        picking, pickDone   a session chosen from the theme's list is on its way (a confirmed resume of a held session), or did not come
 *        toList   the s key: to the theme's list of sessions (none: s is left alone)
 *        heldBack   where the focus goes when the resume question closes and the control that asked is gone (default the log)
 *        requestSeen, showRequest   whether the request that waits is in sight (while it is not, y and n answer nothing), and what brings it there
 *        escapeAgain   an Esc came so soon after one that closed something that it stopped nothing: the theme says that another one does
 *        render   the theme's own drawing, when it draws the page around the session (default this view's render)
 */
export function createSessionView(parts, actions, options = {}) {
  checkParts(parts);
  const places = options.typing ?? [];
  checkTyping(places);
  const $ = (id) => inParts(parts, id);
  const picking = options.picking ?? (() => {});
  const pickDone = options.pickDone ?? (() => {});
  const toList = options.toList ?? null;
  const heldBack = options.heldBack ?? (() => null);
  const redraw = () => (options.render ?? render)();
  const requestSeen = options.requestSeen ?? (() => true);

  const nodes = {
    error: $("error"), errorText: $("error-text"),
    phase: $("phase"), now: $("now"), conn: $("conn"), where: $("where"),
    mode: $("mode"), model: $("model"), effort: $("effort"), stop: $("stop"),
    log: $("log"), empty: $("empty"), items: $("items"), jump: $("jump"),
    liveThinking: $("live-thinking"), liveText: $("live-text"),
    queue: $("queue"), queueList: $("queue-list"), request: $("request"), requestHint: $("request-hint"),
    prompt: $("prompt"), send: $("send"), form: $("promptform"),
    notice: $("notice"), noticeText: $("notice-text"), close: $("close"), closeConfirm: $("close-confirm"), closeWhy: $("close-why"),
    closeYes: $("close-yes"), closeNo: $("close-no"), pastbar: $("pastbar"), resume: $("resume"), resumeWhy: $("resume-why"),
    pastmodel: $("pastmodel"), runs: $("runs"), runsWords: $("runs-words"), runsDiffers: $("runs-differs"), runsCost: $("runs-cost"), earlier: $("earlier"),
    agents: $("agents"), agentsSummary: $("agents-summary"), agentsList: $("agents-list"), agentsLine: $("agents-line"), agentsCount: $("agents-count"),
    status: $("statuspanel"), statusSummary: $("status-summary"), statusBody: $("status-body"), limits: $("limits"), limitsText: $("limits-text"), statusSay: $("status-say"),
    name: $("name"), rename: $("rename"), fork: $("fork"),
    acts: $("acts"), actsSay: $("acts-say"), actsProblem: $("acts-problem"), actsDismiss: $("acts-dismiss"),
    renameForm: $("renameform"), nameInput: $("name-input"), renameSave: $("rename-save"), renameCancel: $("rename-cancel"), renameProblem: $("rename-problem"),
    rewindBox: $("rewind-q"),
    watchbar: $("watchbar"), watchHead: $("watch-head"), watchWords: $("watch-words"), watchHeld: $("watch-held"), watchRead: $("watch-read"), watchResume: $("watch-resume"), watchBack: $("watch-back"),
    heldq: $("heldq"), heldHead: $("heldq-head"), heldBody: $("heldq-body"), heldServer: $("heldq-server"), heldWhy: $("heldq-why"), heldYes: $("heldq-yes"), heldNo: $("heldq-no"),
    changes: $("changes"), changesOpen: $("changes-open"), changesTitle: $("changes-title"), changesRefresh: $("changes-refresh"), changesClose: $("changes-close"),
    changesBasis: $("changes-basis"), changesSummary: $("changes-summary"), changesList: $("changes-list"), changesDiff: $("changes-diff"),
  };

  let state = null;
  let meta = null;
  let frame = null;
  let stick = true; // the log follows new text while the reader is at the bottom
  let stopping = null; // { turn }: the turn that was asked to stop, by when it began; null when none was
  const guard = createAnswerGuard({ armMs: ARM_MS }); // every answer, key or click, goes through this
  let gated = []; // [{ node, ok }]: the controls that send an answer; each is enabled only when the guard is ready and ok() holds
  let armTimer = null;
  let shownRequest = null; // the request object drawn in the panel
  let onSessionScreen = null;
  let onPastScreen = null;
  let watched = false; // the session on screen is one another program runs, or ran: only watched, never driven (watch.js)

  // ---- wiring that belongs to the view ------------------------------------------------------------

  $("error-dismiss").addEventListener("click", () => actions.dismissError());
  $("notice-dismiss").addEventListener("click", () => actions.dismissNotice());
  nodes.resume.addEventListener("click", () => {
    if (!meta?.reading || nodes.resume.disabled) return;
    nodes.resume.disabled = true; // once; it is enabled again when the answer is in, if the resume did not happen
    resumeSession(() => actions.resume(meta.reading), meta.reading, state?.title ?? "", () => nodes.resume).finally(() => (nodes.resume.disabled = !resumeCheck({ cwd: state?.cwd }).ok));
  });
  nodes.watchBack.addEventListener("click", () => actions.navigate("/"));
  nodes.watchResume.addEventListener("click", () => {
    if (!meta?.reading || nodes.watchResume.disabled) return;
    nodes.watchResume.disabled = true;
    resumeSession(() => actions.resume(meta.reading), meta.reading, state?.title ?? "", () => nodes.watchResume).finally(() => (nodes.watchResume.disabled = !resumeCheck({ cwd: state?.cwd }).ok));
  });
  nodes.watchRead.addEventListener("click", () => {
    if (meta?.reading) actions.navigate(`/?p=${encodeURIComponent(meta.reading)}`);
  });
  nodes.heldYes.addEventListener("click", () => pressHeld((opts) => actions.resume(heldAsk.sessionId, opts)));
  nodes.heldNo.addEventListener("click", () => closeHeld(true));
  nodes.heldq.addEventListener("keydown", (e) => {
    if (isHeld(e) && e.target instanceof HTMLButtonElement) return void e.preventDefault(); // a held Enter is not another press
    if (!closesForm(e)) return;
    e.preventDefault(); // Escape closes the question and changes nothing; it is not the page's stop-the-turn either
    closeHeld(true);
  });
  nodes.changesOpen.addEventListener("click", () => (changesOpen ? closeChanges(true) : openChanges()));
  nodes.changesRefresh.addEventListener("click", () => loadChanges(diffFor));
  nodes.changesClose.addEventListener("click", () => closeChanges(true));
  nodes.close.addEventListener("click", () => {
    if (meta?.handle) afterClose(actions.close(meta.handle, false));
  });
  nodes.closeYes.addEventListener("click", () => {
    if (!meta?.handle) return;
    nodes.closeYes.disabled = true;
    afterClose(actions.close(meta.handle, true));
  });
  nodes.closeNo.addEventListener("click", () => {
    nodes.closeConfirm.hidden = true;
    nodes.close.focus();
  });
  nodes.agentsCount.addEventListener("click", () => openAgents());
  nodes.earlier.addEventListener("click", () => showEarlier());
  nodes.stop.addEventListener("click", () => actions.stop());
  const composer = createComposer({
    nodes: {
      prompt: nodes.prompt, form: $("promptform"), picker: $("picker"), pickerWords: $("picker-words"), pickerList: $("picker-list"),
      attachments: $("attachments"), attach: $("attach"), attachInput: $("attach-input"), problem: $("prompt-problem"),
    },
    actions,
    meta: () => meta,
  });
  // The message form is where the typing is: its keys and focus moves hold y and n back (typing.js), and a request never takes its focus.
  // The rename field (in the acts panel, with the rewind question) counts the same way: a name being typed is typing.
  // Every box on the page counts too, whoever made it (a theme that names none of its own is still safe), and so do the places the
  // theme names (such as a list of sessions beside the session: its filter, the folder box, a row's name, and every control in it): a
  // request never takes the focus from them, and y and n never answer from them or within 2 seconds of a key in them.
  const typing = places.reduce((all, place) => combineTyping(all, place.typing), combineTyping(combineTyping(createTyping({ form: $("promptform") }), createTyping({ form: $("acts") })), createFieldTyping({ doc: document })));
  // A letter in a word is never an answer: y and n are held back for a moment, and dropped when another key comes before or after.
  let tookBackBy = null; // the Esc that took an answer back, and did nothing else
  let answering = false; // what `alone` holds is an answer, not one of the page's letters
  const alone = createAlone({
    doc: document,
    dropped: (why, e) => {
      if (answering) {
        sayNoAnswer(why);
        tookBackBy = e;
      }
      answering = false;
    },
    takesBack: (e) => nodes.request.contains(e.target) && Boolean(e.target?.closest?.("button, summary, input, textarea")),
  });
  /** Which typing place has the cursor, in words. */
  function typingWhere() {
    const at = document.activeElement;
    const named = places.find((place) => place.node.contains(at));
    if (named) return named.words;
    if (nodes.form.contains(at) || nodes.acts.contains(at) || !isTextEntry(at)) return "the message box";
    return "a box you are typing in";
  }
  nodes.mode.addEventListener("change", () => actions.setMode(nodes.mode.value));
  nodes.model.addEventListener("change", () => actions.setModel(nodes.model.value));
  nodes.effort.addEventListener("change", () => actions.setEffort(nodes.effort.value));
  $("promptform").addEventListener("submit", (e) => {
    e.preventDefault();
    actions.send();
  });
  nodes.log.addEventListener("scroll", () => {
    stick = nodes.log.scrollHeight - nodes.log.scrollTop - nodes.log.clientHeight < 40;
    if (stick) nodes.jump.hidden = true;
  });
  nodes.jump.addEventListener("click", () => {
    stick = true;
    toBottom();
    nodes.log.focus();
  });

  // ---- drawing, at most once per frame --------------------------------------------------------------

  function update(nextState, nextMeta) {
    set(nextState, nextMeta);
    if (frame) return;
    let timer = null;
    const run = () => {
      if (!frame) return;
      frame = null;
      clearTimeout(timer);
      redraw();
    };
    frame = run;
    timer = setTimeout(run, 120); // a page in the background gets no animation frames
    requestAnimationFrame(run);
  }

  /** The state and meta to draw from, without drawing: for a theme that draws the page around the session itself. */
  function set(nextState, nextMeta) {
    state = nextState;
    meta = nextMeta;
    composer.moveTo(meta?.reading ? null : meta?.handle ?? null); // at once, as the words in the box do: Enter never sends one session's image to another
  }

  /**
   * The session's own drawing, for a theme that leaves the page to the kit: the screen it is on, the message box, the cursor into the
   * session when one arrives, the banners, and the session. A theme that draws more calls the steps itself.
   */
  function render() {
    if (!state || !meta) return;
    const reading = Boolean(meta.reading);
    const inSession = Boolean(meta.handle) || reading;
    const changed = screen(inSession, reading);
    if (inSession) applyPromptState(); // a box that is still shut cannot take the focus
    if (changed && inSession) (reading ? nodes.log : nodes.prompt).focus(); // before the request panel, which may take the focus
    renderBanners();
    if (inSession) renderSession();
  }

  /**
   * The screen is a session (live, or read) or none. Leaving a session closes an open question or rename form; any change closes the
   * question about resuming, which was about the screen it was asked on. True when the screen changed.
   */
  function screen(inSession, reading) {
    const changed = inSession !== onSessionScreen || reading !== onPastScreen;
    const leaving = !inSession && Boolean(onSessionScreen);
    onSessionScreen = inSession;
    onPastScreen = reading;
    if (leaving) resetActs(); // back to no session: an open question or rename form is closed, not waiting there
    if (changed) closeHeld(false); // a question about resuming was about the screen it was asked on
    return changed;
  }

  function renderBanners() {
    renderError();
    renderNotice();
  }

  function applyPromptState() {
    const { closed, placeholder } = promptState(meta);
    if (closed && !nodes.prompt.disabled && typing.hasFocus() && typing.sinceKey() < KEY_WINDOW_MS) boxTakenAt = performance.now();
    nodes.prompt.disabled = closed;
    nodes.send.disabled = closed;
    composer.setEnabled(!closed);
    nodes.prompt.placeholder = placeholder;
  }

  function renderError() {
    nodes.error.hidden = !meta.error;
    nodes.errorText.textContent = meta.error ?? "";
  }

  function renderNotice() {
    nodes.notice.hidden = !meta.notice;
    nodes.noticeText.textContent = meta.notice ?? "";
  }

  /** The session screen's Close was pressed. */
  async function afterClose(promise) {
    nodes.close.disabled = true;
    const r = await promise;
    nodes.close.disabled = false;
    nodes.closeYes.disabled = false;
    if (r.confirm) {
      nodes.closeWhy.textContent = r.confirm;
      nodes.closeConfirm.hidden = false;
      nodes.closeNo.focus();
    } else {
      nodes.closeConfirm.hidden = true;
      if (r.failed) nodes.close.focus();
    }
  }

  // ---- a session ----------------------------------------------------------------------------------

  let sessionShown = null; // the handle or past id the session screen was last drawn for
  function renderSession() {
    const reading = Boolean(meta.reading);
    const watch = watchView(state, meta);
    watched = watch !== null || !mayDrive(meta).ok; // watched, or a watch is opening: nothing that acts is reachable
    const live = meta.connection === "live";
    const { word, detail } = phaseWords(state);
    const active = !reading && turnActive(state);
    if (stopping && (!active || state.turnStartedAt !== stopping.turn)) stopping = null; // it is over; what runs now is what was queued behind it
    const which = meta.reading ?? meta.handle;
    if (which !== sessionShown) {
      sessionShown = which;
      composer.reset({ images: false }); // what was attached stays with its session (set)
      nodes.closeConfirm.hidden = true;
      for (const d of renderedItems) d.node.remove(); // never keep another session's log, whatever its item ids say
      renderedItems = [];
      lastItems = null;
      firstDrawn = 0;
      stick = true;
      nodes.agents.open = false;
      nodes.status.open = false;
      asking = null;
      statusSig = null;
      agentNodes.clear();
      nodes.agentsList.textContent = "";
      lastAgents = null;
      resetActs();
      closeChanges(false);
      closeHeld(false);
    }

    const gone = meta.connection === "gone";
    const phaseNow = watchPhase(watch);
    nodes.phase.textContent = phaseNow ? phaseNow.word : reading ? "Past session" : gone ? "Not running" : stopping ? "Stopping" : meta.connection === "ended" ? "Ended" : word;
    nodes.phase.dataset.phase = phaseNow ? "watching" : reading ? "past" : gone ? "gone" : meta.connection === "ended" ? "ended" : state.phase;
    nodes.now.textContent = phaseNow ? phaseNow.now : reading ? "Read only. Nothing here can be sent." : gone ? "" : stopping ? "Asked the session to stop." : detail;
    nodes.where.textContent = state.cwd ?? (reading ? "(this session does not say which folder it was in)" : "");
    nodes.where.title = state.cwd ?? state.title ?? ""; // the whole path, for when a short window cuts it short

    const note = meta.connection === "connecting" ? "Connecting to the session..." : live ? null : meta.note;
    nodes.conn.hidden = !note;
    nodes.conn.textContent = note ?? "";
    nodes.conn.dataset.connection = meta.connection;
    if (meta.connection === "reconnecting") nodes.now.textContent = `${nodes.now.textContent} (as of the last update)`.trim();

    renderControls(active);
    renderPastBar();
    renderWatchBar(watch);
    nodes.close.textContent = meta.connection === "ended" ? "Close this ended session" : "Close session";
    renderItems();
    settleSteps();
    renderLive();
    renderQueue();
    renderRequest();
    renderAgents();
    renderStatus();
    renderActs();

    // Nothing is said of a session that is not open here: what was said in it is not known.
    nodes.empty.hidden = state.items.length > 0 || Boolean(state.live) || gone;
    nodes.empty.textContent = watched ? "Nothing has been read from this session yet." : reading ? "No messages were recorded in this past session." : EMPTY_LIVE;
    if (stick) toBottom();
    else if (nodes.log.scrollHeight > nodes.log.clientHeight && contentGrew()) nodes.jump.hidden = false;
  }

  /** The bar over a past session: what it is, and the one control that resumes it. */
  function renderPastBar() {
    const reading = Boolean(meta.reading) && !watched; // a watched session has its own bar
    nodes.pastbar.hidden = !reading;
    if (!reading) return;
    const check = resumeCheck({ cwd: state.cwd });
    nodes.resume.disabled = !check.ok;
    nodes.resumeWhy.textContent = check.why ?? "";
  }

  /** The bar over a session another program runs: that it cannot be driven from here, always; and, when the watch is over, what can be done. */
  function renderWatchBar(watch) {
    nodes.watchbar.hidden = !watch;
    nodes.watchbar.dataset.mode = watch?.mode ?? "";
    if (!watch) return;
    const check = resumeCheck({ cwd: state.cwd });
    setTextIfChanged(nodes.watchHead, watch.head);
    setTextIfChanged(nodes.watchWords, watch.words);
    setTextIfChanged(nodes.watchHeld, watch.offers.resume && !check.ok ? `${watch.held} ${check.why}` : watch.held);
    nodes.watchRead.hidden = !watch.offers.read;
    nodes.watchResume.hidden = !watch.offers.resume;
    nodes.watchBack.hidden = !watch.offers.back;
    if (!heldAsk || !heldAsk.busy) nodes.watchResume.disabled = !check.ok;
  }

  let lastHeight = 0;
  function contentGrew() {
    const grew = nodes.log.scrollHeight > lastHeight;
    lastHeight = nodes.log.scrollHeight;
    return grew;
  }
  function toBottom() {
    nodes.log.scrollTop = nodes.log.scrollHeight;
    lastHeight = nodes.log.scrollHeight;
  }

  // -- mode, model, effort, stop

  const selectMemo = new WeakMap();
  function fillSelect(select, options, value, disabled) {
    const sig = JSON.stringify([options, value, disabled]);
    if (selectMemo.get(select) === sig) return;
    selectMemo.set(select, sig);
    select.textContent = "";
    for (const o of options) select.append(el("option", { value: o.value, text: o.label, disabled: o.disabled }));
    select.value = value ?? "";
    select.disabled = disabled;
  }

  /** What the session runs on, the warning when that is not what was chosen, and the cost where use is billed. */
  function renderRuns() {
    const runs = runsOn(state);
    nodes.runs.hidden = !runs;
    for (const [node, text] of [[nodes.runsWords, runs?.words], [nodes.runsDiffers, runs?.differs], [nodes.runsCost, runs?.cost]]) {
      node.hidden = !text;
      if (node.textContent !== (text ?? "")) node.textContent = text ?? "";
    }
  }

  function renderControls(active) {
    renderRuns();
    const caps = meta.capabilities;
    const modes = caps?.modes ?? [];
    const models = caps?.models ?? [];

    // The real adapter reports mode and model with the session's first message; until then they are
    // said to be unknown, never guessed.
    const modeOptions = selectOptions(modes, state.mode, { label: modeLabel, unknown: NOT_KNOWN });
    fillSelect(nodes.mode, modeOptions, state.mode ?? "", !caps || meta.connection !== "live");

    // The model by its name: a full id such as "claude-haiku-5-5" is the list's "haiku"; one the list does not know stays as it is.
    const modelId = resolveModelId(state.model, models) ?? state.model;
    const modelOptions = selectOptions(models.map((m) => m.id), modelId, { label: (id) => modelName(id, models) ?? id, unknown: NOT_KNOWN });
    fillSelect(nodes.model, modelOptions, modelId ?? "", !caps || !models.length || meta.connection !== "live");
    nodes.pastmodel.hidden = !meta.reading || !state.model;
    nodes.pastmodel.textContent = state.model ? `Model: ${modelName(state.model, models)}` : "";

    const efforts = models.find((m) => m.id === modelId)?.efforts ?? [];
    const effortOptions = efforts.map((e) => ({ value: e, label: effortLabel(e) }));
    if (!state.effort) effortOptions.unshift({ value: "", label: "its usual effort", disabled: true });
    else if (!efforts.includes(state.effort)) effortOptions.unshift({ value: state.effort, label: `${effortLabel(state.effort)} (current)`, disabled: true });
    fillSelect(nodes.effort, effortOptions, state.effort ?? "", !efforts.length || meta.connection !== "live");

    nodes.stop.disabled = !active || stopping !== null;
    nodes.stop.textContent = stopping ? "Stopping..." : "Stop (Esc)";
    nodes.stop.title = active && state.queue.length ? QUEUED_READ : "";
  }

  // -- the conversation

  let renderedItems = []; // [{ item, node }]: the items from `firstDrawn` on
  let firstDrawn = 0; // items before this are not drawn (a long log is opened from its tail; "show earlier" adds more)
  let lastItems = null;

  function renderItems() {
    if (state.items === lastItems) return;
    lastItems = state.items;
    const items = state.items;
    actsFor(items);
    // Items only ever append, so what is drawn stays valid up to the first one whose id differs
    // (which happens when a reconnect replaced the state, or another session was opened).
    let keep = 0;
    while (keep < renderedItems.length && firstDrawn + keep < items.length && renderedItems[keep].item.id === items[firstDrawn + keep].id) keep++;
    for (let i = renderedItems.length - 1; i >= keep; i--) renderedItems[i].node.remove();
    renderedItems.length = keep;
    // Nothing kept: a new log. A long one is drawn from its tail, so opening a session of thousands of items stays quick.
    if (keep === 0) firstDrawn = Math.max(0, items.length - TAIL_ITEMS);
    for (let i = 0; i < renderedItems.length; i++) {
      const item = items[firstDrawn + i];
      const drawn = renderedItems[i];
      if (drawn.item === item) continue;
      if (item.type === "step" && drawn.node instanceof HTMLDetailsElement) {
        updateStep(drawn.node, item);
        drawn.item = item;
      } else {
        const node = makeItem(item);
        drawn.node.replaceWith(node);
        renderedItems[i] = { item, node };
      }
    }
    const frag = document.createDocumentFragment();
    for (let idx = firstDrawn + renderedItems.length; idx < items.length; idx++) {
      const node = makeItem(items[idx]);
      frag.append(node);
      renderedItems.push({ item: items[idx], node });
    }
    nodes.items.append(frag);
    renderEarlierButton();
    settleActs();
  }

  function renderEarlierButton() {
    nodes.earlier.hidden = firstDrawn === 0;
    if (firstDrawn > 0) nodes.earlier.textContent = `Show ${Math.min(TAIL_ITEMS, firstDrawn)} earlier items (${count(firstDrawn)} not shown)`;
  }

  /** Draws the items before the first one shown, a block at a time, and keeps the reader where they were. */
  function showEarlier() {
    if (firstDrawn === 0) return;
    const from = Math.max(0, firstDrawn - TAIL_ITEMS);
    actsFor(state.items);
    const before = nodes.log.scrollHeight - nodes.log.scrollTop;
    const frag = document.createDocumentFragment();
    const added = [];
    for (let i = from; i < firstDrawn; i++) {
      const node = makeItem(state.items[i]);
      frag.append(node);
      added.push({ item: state.items[i], node });
    }
    nodes.items.prepend(frag);
    renderedItems = [...added, ...renderedItems];
    firstDrawn = from;
    nodes.log.scrollTop = nodes.log.scrollHeight - before;
    renderEarlierButton();
    settleActs();
    if (firstDrawn === 0) nodes.log.focus();
  }

  function agentOf(id) {
    return state.agents.find((a) => a.id === id) ?? null;
  }
  function depthOf(id) {
    let depth = 0;
    for (let at = id; at !== null && at !== undefined && depth < 4; depth++) at = agentOf(at)?.parentAgentId ?? null;
    return Math.max(1, depth);
  }
  /** Marks an item that belongs to a subagent: indentation, a rule at the left, and its name in words. */
  function belong(node, item) {
    if (item.agentId === null || item.agentId === undefined) return null;
    const a = agentOf(item.agentId);
    node.classList.add("sub");
    node.dataset.depth = String(Math.min(depthOf(item.agentId), 3));
    return el("span", { class: "agent", text: `subagent ${a?.name ?? ""}${a?.task ? `: ${a.task}` : ""}`.trim() });
  }

  function makeItem(item) {
    switch (item.type) {
      case "prompt": {
        if (item.source === "agent-message") {
          // A subagent's report handed back: not the user's words, so no "You", and nothing to rewind or fork from.
          const node = el("div", { class: "item report" });
          return put(node, el("span", { class: "tag", text: "Subagent report" }), cappedMarkdown(item.text));
        }
        const node = el("div", { class: item.sentFrom ? "item prompt away" : "item prompt" });
        const from = item.sentFrom === "claude.ai" ? "From claude.ai" : item.sentFrom ? "From another Claude session" : "You";
        const who = belong(node, item);
        const attached = imagesWords(item.images);
        const act = watched ? null : promptActMap.get(item.id); // a watched session is not driven: no fork or rewind under a prompt
        return put(node, el("span", { class: "tag", text: who ? "Prompt to subagent" : from }), who, prose(item.text), attached ? el("p", { class: "attached", text: attached }) : null, act ? actRow(item, act) : unnamedSet.has(item.id) && !item.sending ? el("p", { class: "hint unnamed", text: UNNAMED_WORDS }) : null);
      }
      case "reply": {
        const node = el("div", { class: "item reply" });
        const who = belong(node, item);
        return put(node, el("span", { class: "tag", text: "Claude" }), who, cappedMarkdown(item.text));
      }
      case "step":
        return makeStep(item);
      case "thinking":
        return makeThinking(item);
      case "notice": {
        const node = el("div", { class: "item marker", role: "status" });
        return put(node, el("span", { class: "tag", text: "Notice" }), el("strong", { text: displayName(item.label ?? "") }));
      }
      case "stopped": {
        const node = el("div", { class: "item stopped", role: "status" });
        return put(node, el("strong", { text: item.label || "You stopped this turn" }));
      }
      case "compacted":
      case "cleared": {
        const { head, detail } = markerWords(item);
        const node = el("div", { class: "item marker", role: "status" });
        return put(node, el("span", { class: "tag", text: item.type === "compacted" ? "Compacted" : "Cleared" }), el("strong", { text: head }), el("p", { class: "hint", text: detail }));
      }
      case "rewound": {
        const { head, detail } = rewoundWords(item);
        const node = el("div", { class: "item marker", role: "status" });
        return put(node, el("span", { class: "tag", text: "Rewound" }), el("strong", { text: head }), el("p", { class: "hint", text: detail }));
      }
      case "error": {
        const node = el("div", { class: "item error" });
        const who = belong(node, item);
        return put(node, el("span", { class: "tag", text: "Error" }), who, el("strong", { text: item.label }), item.message ? cappedPre(item.message, { first: RESULT_FIRST }) : null);
      }
      default: {
        const node = el("details", { class: "item unknown" });
        node.append(el("summary", { text: item.label ?? "A message Undivided does not recognise" }));
        node.addEventListener("toggle", () => {
          if (node.open && !node.querySelector(".capped")) node.append(cappedPre(toText(item.raw), { first: RESULT_FIRST }));
        });
        return node;
      }
    }
  }

  // Thinking that ended: kept in the log, closed, with its first words on the line; it opens to the whole text.
  function makeThinking(item) {
    const node = el("details", { class: "item thought" });
    const who = belong(node, item);
    node.append(put(el("summary"), el("span", { class: "tag", text: "Thinking" }), who, el("span", { class: "label", dir: "auto", text: oneLine(item.text, 120) })));
    node.addEventListener("toggle", () => {
      if (node.open && !node.querySelector(".capped")) node.append(cappedPre(item.text, { first: PROSE_FIRST, className: "prose" }));
    });
    return node;
  }

  // A step: one line that opens to its input and result. The body is drawn when it is first opened.
  function makeStep(item) {
    const node = el("details", { class: "item step" });
    node.append(el("summary"), el("div", { class: "body" }));
    node.addEventListener("toggle", () => {
      if (node.open) fillStepBody(node);
    });
    updateStep(node, item);
    return node;
  }

  /** Whether the turn a step is of is over, and not by its own end: what was still open in it will not go on. */
  function cutOff(item) {
    if (meta.reading ? !watched : ["stopped", "failed"].includes(state.turnEnd)) return true;
    const { items } = state;
    const end = items.findLastIndex((it) => it.type === "stopped");
    return end >= 0 && items.indexOf(item) < end;
  }

  /** The open steps, and those that ended as their turn did, are drawn again when it is over: nothing in them has changed, but they have. */
  function settleSteps() {
    const over = `${state.turnEnd} ${state.items.findLastIndex((it) => it.type === "stopped")}`;
    if (over === settledFor) return;
    settledFor = over;
    for (const d of renderedItems) if (d.item.type === "step" && d.item.ok !== true && d.node instanceof HTMLDetailsElement) updateStep(d.node, d.item);
  }
  let settledFor = "";

  function updateStep(node, item) {
    node._item = item;
    const fate = stepFate(item, item.ok !== true && cutOff(item));
    const status = fate ? "" : item.ok === null ? "Now:" : item.ok ? "Done:" : "Failed:";
    node.dataset.status = fate ?? (item.ok === null ? "running" : item.ok ? "ok" : "failed");
    const onClaudeAi = item.answeredAt === "claude.ai";
    const reason = fate === "unfinished" ? "" : item.ok === false && item.result ? firstLine(onClaudeAi && fate === "denied" ? saidThere(toText(item.result)) : toText(item.result)) : "";
    node.classList.remove("sub");
    const who = belong(node, item);
    const summary = node.firstElementChild;
    summary.textContent = "";
    const parts = [status ? el("span", { class: "st", text: status }) : null, who, el("span", { class: "label", title: oneLine(item.label, 200), text: oneLine(stepLine(item, fate), 200) }), reason && !(fate === "denied" && reason === NO_WORDS) ? el("span", { class: "why", text: visible(reason) }) : null, onClaudeAi && fate !== "denied" ? el("span", { class: "of", text: "Allowed on claude.ai" }) : null].filter(Boolean);
    put(summary, ...parts.flatMap((n) => [n, " "]).slice(0, -1)); // read aloud, the parts are words of one line and not one word
    if (node.open) fillStepBody(node);
  }

  function fillStepBody(node) {
    const item = node._item;
    const body = node.lastElementChild;
    body.textContent = "";
    const parts = inputParts(item.input);
    body.append(el("h3", { text: "Input" }));
    if (!parts.length) body.append(el("p", { class: "hint", text: "No input recorded." }));
    for (const [key, text] of parts) body.append(el("div", { class: "part" }, el("span", { class: "key", text: key }), cappedPre(text)));
    body.append(el("h3", { text: "Result" }));
    const result = toText(item.result);
    if (item.ok === null) body.append(el("p", { class: "hint", text: cutOff(item) ? "Its turn ended before it did, so there is no result." : "Still running. No result yet." }));
    else if (!result) body.append(el("p", { class: "hint", text: "The step returned nothing." }));
    else body.append(cappedPre(result));
  }

  // -- text still arriving

  let drawnLive = { text: "", thinking: "" };
  function renderLive() {
    const live = state.live ?? { text: "", thinking: "" };
    setLive(nodes.liveThinking, "thinking", live.thinking);
    setLive(nodes.liveText, "text", live.text);
  }
  function setLive(section, key, text) {
    section.hidden = !text;
    if (drawnLive[key] === text) return;
    drawnLive[key] = text;
    if (key !== "text") section.lastElementChild.textContent = tailOf(text);
    // The reply still arriving is drawn as Markdown too, so it does not change shape when it ends.
    else if (text.length > LIVE_TAIL) section.lastElementChild.replaceChildren(el("p", { class: "hint", text: hiddenWords(text) }), renderMarkdown(text.slice(-LIVE_TAIL)));
    else section.lastElementChild.replaceChildren(renderMarkdown(text));
  }

  // -- the queue

  let lastQueue = null;
  function renderQueue() {
    if (state.queue === lastQueue) return;
    lastQueue = state.queue;
    nodes.queue.hidden = state.queue.length === 0;
    nodes.queueList.textContent = "";
    for (const text of state.queue) nodes.queueList.append(el("li", {}, el("span", { class: "tag", text: "queued" }), el("span", { class: "text", dir: "auto", text: oneLine(text, 500) })));
  }

  // -- subagents (F22): a count that is always on screen while any is out, and a list of what each was asked,
  //    its steps, whether it runs, and what it returned. What the list says is agents.js's.

  let lastAgents = null; // { agents, items, live, list }
  const agentNodes = new Map(); // id -> { node, body, sig }

  function currentAgents() {
    const live = !meta.reading && ["live", "reconnecting", "connecting"].includes(meta.connection);
    const last = lastAgents;
    if (last && last.agents === state.agents && last.items === state.items && last.live === live) return last.list;
    lastAgents = { agents: state.agents, items: state.items, live, list: agentList(state, { live }) };
    return lastAgents.list;
  }

  function renderAgents() {
    const list = currentAgents();
    const out = outWords(list);
    nodes.agents.hidden = list.length === 0;
    nodes.agentsLine.hidden = !out;
    nodes.agentsCount.textContent = out ? `${out} (a to see them)` : "";
    nodes.agentsSummary.textContent = `${agentsHeading(list)}${list.length ? " (a)" : ""}`;
    if (!nodes.agents.open) return;
    // In place: a subagent's node stays, so what is open and where the reader is are not lost when a step arrives.
    const seen = new Set();
    for (const a of list) {
      seen.add(a.id);
      let entry = agentNodes.get(a.id);
      if (!entry) {
        const node = el("details", { class: "agent-entry" });
        const body = el("div", { class: "agent-body" });
        node.append(el("summary"), body);
        node.addEventListener("toggle", () => {
          if (node.open) fillAgent(agentNodes.get(a.id));
        });
        entry = { node, body, sig: null, agent: a };
        agentNodes.set(a.id, entry);
        nodes.agentsList.append(node);
      }
      entry.agent = a;
      entry.node.dataset.depth = String(a.depth);
      entry.node.dataset.status = a.status;
      const summary = entry.node.firstElementChild;
      summary.textContent = "";
      put(summary, el("span", { class: "st", text: a.words.split(":")[0] }), el("span", { class: "label", text: oneLine(`${a.name}${a.task ? `: ${a.task}` : ""}`, 160) }), a.doing ? el("span", { class: "doing", text: `now: ${oneLine(a.doing, 80)}` }) : null);
      if (entry.node.open) fillAgent(entry);
    }
    for (const [id, entry] of agentNodes) {
      if (seen.has(id)) continue;
      entry.node.remove();
      agentNodes.delete(id);
    }
    // Keep the list in the agents' order.
    list.forEach((a, i) => {
      const node = agentNodes.get(a.id).node;
      if (nodes.agentsList.children[i] !== node) nodes.agentsList.insertBefore(node, nodes.agentsList.children[i] ?? null);
    });
  }

  function fillAgent(entry) {
    const a = entry.agent;
    const sig = `${a.status}|${a.steps.length}|${a.steps.map((s) => s.status[0]).join("")}|${a.result.length}`;
    if (entry.sig === sig) return;
    entry.sig = sig;
    const body = entry.body;
    body.textContent = "";
    body.append(el("h4", { text: "Asked" }));
    body.append(a.prompt ? cappedMarkdown(a.prompt, { first: RESULT_FIRST }) : el("p", { class: "hint", text: "What it was asked was not recorded." }));
    body.append(el("h4", { text: `Steps (${a.steps.length})` }));
    if (!a.steps.length) body.append(el("p", { class: "hint", text: a.running ? "It has taken no step yet." : "No step was recorded." }));
    else body.append(el("ul", { class: "agent-steps", "aria-label": `Steps of ${a.name}` }, a.steps.map((s) => el("li", { "data-status": s.status },
      el("span", { class: "st", text: s.status }), el("span", { class: "label", text: oneLine(s.label, 300) }), s.why ? el("span", { class: "why", text: s.why }) : null))));
    body.append(el("h4", { text: "Returned" }));
    if (a.running) body.append(el("p", { class: "hint", text: "Still running. Nothing returned yet." }));
    else if (a.status === "unfinished") body.append(el("p", { class: "hint", text: "No result was recorded: the session ended, or was read, before it finished." }));
    else if (!a.result) body.append(el("p", { class: "hint", text: a.status === "failed" ? "It failed and returned nothing." : "It returned nothing." }));
    else body.append(cappedMarkdown(a.result, { first: RESULT_FIRST }));
  }

  nodes.agents.addEventListener("toggle", () => {
    if (nodes.agents.open && state) renderAgents();
  });

  /** Opens the subagent list and puts the keyboard on it (the count's button, and the a key). */
  function openAgents() {
    if (nodes.agents.hidden) return;
    nodes.agents.open = true;
    renderAgents();
    nodes.agentsSummary.focus();
  }

  // -- the status (F23, F24, F26, F27): one line that is always there, and a list under it. What it says is status.js's.
  //    It never takes the keyboard: only the t key, or a press on one of its own buttons, moves the focus into it.

  let statusSig = null; // what the open list was last drawn from
  let asking = null; // the question being asked before a stop, a compact or a clear: { kind, id }
  let askedAt = 0; // when it appeared (performance.now()), for the 400 ms before its Yes works
  let clearedMemo = { items: null, value: false };

  const turnIsActive = () => Boolean(!meta.reading && turnActive(state));
  /** Whether the conversation was cleared at some point: the cost shown is then Claude Code's count since that. */
  function sinceClear() {
    if (clearedMemo.items !== state.items) clearedMemo = { items: state.items, value: state.items.some((i) => i.type === "cleared") };
    return clearedMemo.value;
  }
  /** The control in the open list that has this key (a stop, compact, clear, yes or no); no selector string is built from an id. */
  const statusControl = (key) => [...nodes.statusBody.querySelectorAll("[data-key]")].find((n) => n.dataset.key === key) ?? null;
  const askKey = (kind, id) => `ask:${kind}${id ? `:${id}` : ""}`;

  /** The question is told to a screen reader from one place that is set once when it appears, not from nodes that are rebuilt. */
  function announceQuestion(text) {
    if (nodes.statusSay.textContent !== text) nodes.statusSay.textContent = text;
  }

  function renderStatus() {
    const reading = Boolean(meta.reading);
    const live = !reading && meta.connection === "live";
    nodes.status.hidden = reading && !hasStatus(state);
    const line = limitsReadable(state.limits)?.join(" ") ?? null;
    nodes.limits.hidden = line === null;
    if (line !== null && nodes.limitsText.textContent !== line) nodes.limitsText.textContent = line;
    if (nodes.status.hidden) return;
    const since = sinceClear();
    const summary = statusSummary(state, { live, sinceClear: since });
    if (nodes.statusSummary.textContent !== summary) nodes.statusSummary.textContent = summary;
    if (asking && !confirmStillAsked(live)) {
      const hadFocus = nodes.statusBody.contains(document.activeElement);
      asking = null;
      announceQuestion("");
      statusSig = null;
      if (hadFocus) nodes.statusSummary.focus();
    }
    if (!nodes.status.open) return;
    const sig = [state.tasks, state.background, state.context, state.usage, state.account, state.limits, live, turnIsActive(), reading, asking, since];
    if (statusSig && sig.every((v, i) => v === statusSig[i])) return;
    statusSig = sig;
    fillStatus(live, since);
  }

  /** A question is dropped when what it was about is gone: the task ended, or the session cannot take the command now. */
  function confirmStillAsked(live) {
    if (asking.kind === "stop") return backgroundRows(state.background, { live }).some((r) => r.id === asking.id && r.canStop);
    return mayRunCommand({ live, turnActive: turnIsActive() }).ok;
  }

  /** One press on a control of the status: the question, its answer, or what it runs. */
  function pressStatus(event, focusKey) {
    const live = !meta.reading && meta.connection === "live";
    const canStop = event.kind === "stop" && backgroundRows(state.background, { live }).some((r) => r.id === event.id && r.canStop);
    const before = asking;
    const step = answerStep(asking, event, { sinceAskMs: performance.now() - askedAt, live, turnActive: turnIsActive(), canStop });
    asking = step.pending;
    if (event.do === "ask" && asking) {
      askedAt = performance.now();
      asking = { ...asking, label: event.label ?? "" };
      announceQuestion(confirmWords(asking.kind, { label: asking.label }).question);
    } else if (!asking) announceQuestion(step.why ?? "");
    statusSig = null;
    renderStatus();
    if (step.run) {
      nodes.statusSummary.focus();
      if (step.run.kind === "stop") actions.stopTask(step.run.id);
      else {
        const text = statusCommand(step.run.kind);
        if (text) actions.sendCommand(text);
      }
      return;
    }
    if (before && !asking && event.do === "yes") nodes.statusSummary.focus(); // the question was dropped: say so, and go back to the line
    else if (focusKey) statusControl(focusKey)?.focus();
  }

  /** Draws the open list again. A button that had the focus gets it back, if it is still there. */
  function fillStatus(live, since) {
    const body = nodes.statusBody;
    const focusKey = body.contains(document.activeElement) ? document.activeElement.dataset.key ?? null : null;
    const reading = Boolean(meta.reading);
    body.textContent = "";
    /** A section. `name` and `empty` are for a theme: it may leave out a section that has nothing to show. */
    const section = (name, empty, title, ...kids) => body.append(put(el("section", { class: "stsec", "data-sec": name, "data-empty": empty ? "true" : "false" }, el("h3", { text: title })), ...kids));
    /** The pair of buttons that asks, then does. The "no" has the focus when the question appears. */
    const question = (kind, id, label) => {
      const words = confirmWords(kind, { label });
      const yes = el("button", { type: "button", text: words.yes });
      const no = el("button", { type: "button", text: words.no });
      yes.dataset.key = "yes";
      no.dataset.key = "no";
      yes.addEventListener("click", () => pressStatus({ do: "yes", kind, id }));
      no.addEventListener("click", () => pressStatus({ do: "no" }, askKey(kind, id)));
      // Not an alert of its own: it is announced once, from #status-say, when it appears.
      return el("span", { class: "stconfirm" }, el("span", { class: "why", text: words.question }), yes, no);
    };
    const asker = (kind, id, text, label, disabled, askLabel) => {
      const b = el("button", { type: "button", text, disabled });
      b.dataset.key = askKey(kind, id);
      b.addEventListener("click", () => pressStatus({ do: "ask", kind, id, label: askLabel }, "no"));
      if (label) b.setAttribute("aria-label", label);
      return b;
    };
    const asked = (kind, id) => asking?.kind === kind && asking?.id === (id ?? null);

    body.append(el("p", { class: "hint stclose", text: closeHint() }));

    // The agent's task list.
    const progress = taskProgress(state.tasks);
    const rows = taskRows(state.tasks);
    section("tasks", rows.length === 0, "Task list", el("p", { class: "stwords", text: progress.words }),
      rows.length ? el("ul", { class: "stlist" }, rows.map((r) => el("li", { "data-status": r.status }, el("span", { class: "st", text: r.words }), el("span", { class: "label", text: r.text })))) : null);

    // Background tasks, with a stop for each one that runs.
    const bg = backgroundRows(state.background, { live });
    section("background", bg.length === 0, "Background tasks", el("p", { class: "stwords", text: backgroundHeading(bg) }),
      bg.length ? el("ul", { class: "stlist" }, bg.map((r) => el("li", { "data-status": r.status },
        el("span", { class: "st", text: r.status }), el("span", { class: "kind", text: r.kindWords }), el("span", { class: "label", text: r.label }), el("span", { class: "started", text: r.started }),
        r.status === "unfinished" ? el("span", { class: "unfinished-why", text: r.words }) : null,
        r.note ? el("span", { class: "unfinished-why", text: r.note }) : null,
        r.canStop && !reading ? (asked("stop", r.id) ? question("stop", r.id, r.label) : asker("stop", r.id, "Stop", `Stop background task: ${oneLine(r.label, 80)}`, false, r.label)) : null))) : null);

    // How full the context is, and the two commands that make room.
    const may = mayRunCommand({ live, turnActive: turnIsActive() });
    const controls = reading ? null : asked("compact", null) ? question("compact", null) : asked("clear", null) ? question("clear", null)
      : el("div", { class: "stactions" }, asker("compact", null, "Compact: sum up the conversation to make room", null, !may.ok), asker("clear", null, "Clear: start with an empty context", null, !may.ok),
        may.ok ? el("span", { class: "hint stasks", text: "Each one asks again before it sends the command." }) : el("span", { class: "hint", text: may.why }));
    section("context", false, "Context", el("p", { class: "stwords", text: contextWords(state.context) }), el("p", { class: "hint stnote", text: contextNote() }), controls);

    const lines = limitsReadable(state.limits);
    section("plan", !state.account?.plan && !lines, "Plan and limits", el("p", { class: "stwords", text: planWords(state.account) }), ...(lines ?? []).map((text) => el("p", { class: "stwords limits-line", text })));

    if (focusKey) statusControl(focusKey)?.focus();
  }

  nodes.status.addEventListener("toggle", () => {
    if (nodes.status.open && state && meta) {
      statusSig = null;
      renderStatus();
    }
  });

  /** The t key: closed, it opens the status and puts the keyboard on its line; open, it closes it and goes back to the message box. */
  function toggleStatus() {
    if (nodes.status.hidden) return;
    const hasPrompt = Boolean(meta?.handle) && !nodes.prompt.closest("[hidden]");
    const step = statusToggle({ open: nodes.status.open, hasPrompt });
    nodes.status.open = step.open;
    statusSig = null;
    renderStatus();
    (step.focus === "prompt" ? nodes.prompt : nodes.statusSummary).focus();
  }

  // -- letters pressed with the cursor in no box

  let written = { text: "", at: -Infinity }; // what was typed at the page just now, and has not become a shortcut or gone into the box
  let boxTakenAt = -Infinity; // when the message box was shut under someone who was typing in it

  /** Whether words can go into the message box now. */
  const canWrite = () => Boolean(meta?.handle) && !nodes.prompt.disabled;
  function writeToBox(text) {
    const box = nodes.prompt;
    box.focus();
    const at = typeof box.selectionStart === "number" ? box.selectionStart : box.value.length;
    const to = typeof box.selectionEnd === "number" ? box.selectionEnd : at;
    box.value = box.value.slice(0, at) + text + box.value.slice(to);
    box.setSelectionRange?.(at + text.length, at + text.length);
    box.dispatchEvent(new Event("input", { bubbles: true }));
  }

  /**
   * A character typed with the cursor in no box. Alone it is a shortcut, `act`, once it is clear that it is alone; after another one it is writing, and
   * both go into the message box. True when it was taken here. y and n of a request, and the slash that goes to the box, are left to `key`.
   */
  function letter(e, inField, act) {
    if (inField || !onSessionScreen || !state || e.ctrlKey || e.metaKey || e.altKey || e.repeat || e.isComposing || e.keyCode === 229) return false;
    if (typeof e.key !== "string" || [...e.key].length !== 1) return false;
    const now = performance.now();
    if (now - boxTakenAt < KEY_WINDOW_MS) {
      boxTakenAt = now; // still typing at the box that was shut: it does nothing here until there is a pause
      return true;
    }
    const on = written.text !== "" && now - written.at < LETTER_BEFORE_MS;
    const space = e.key === " ";
    if (space && (!on || isPressable(e.target))) return false; // it presses a button, or scrolls
    written = { text: (on ? written.text : "") + e.key, at: now };
    const answers = ["allow", "deny"].includes(commandOf(e, { inField, ...ANY_TIME }));
    if (on) {
      if (answers && /^[yn]+$/i.test(written.text)) return false; // no word: someone is answering, and the answer's own rules say what becomes of it
      if (canWrite()) {
        const { text } = written;
        written.text = "";
        writeToBox(text);
      }
      return true;
    }
    if (answers || e.key === "/") return false;
    const which = sessionShown;
    alone.hold(e.key, () => {
      written.text = "";
      if (onSessionScreen && which === sessionShown) act();
    });
    return true;
  }

  // -- the request waiting on the user: the most prominent thing on the page.
  // What may be pressed and what each control sends is decided in request.js; this only draws it.

  function renderRequest() {
    const request = meta?.handle ? state.requests[0] : undefined; // a past session shows no request: there is nothing to answer
    const byUs = guard.answering;
    guard.show(request?.requestId ?? null);
    const panel = nodes.request;
    if (shownRequest && request?.requestId !== shownRequest.requestId) keepWhy(byUs);
    // Seen, the short of it; said, the whole of it. Written once for each request, so it is not said again.
    if (request && request.requestId !== shownRequest?.requestId) {
      nodes.requestHint.hidden = false;
      nodes.requestHint.textContent = "";
      nodes.requestHint.append(el("span", { "aria-hidden": "true", text: `${TO_REQUEST_CHORD} to answer` }), el("span", { class: "sr", text: `A request is waiting for you, above. Press ${TO_REQUEST_CHORD} to go to it, from here too. Nothing typed in this box can answer it.` }));
    }
    if (!request) {
      const hadFocus = shownRequest && (panel.contains(document.activeElement) || document.activeElement === document.body);
      // Gone, and not by an answer from here, while its turn goes on: another window answered it, or it is no longer asked. That is said.
      if (shownRequest && shownFor === meta?.handle && isKnown() && !byUs && !stopping && turnIsActive()) closedElsewhere = true;
      // An answer held for it is for nothing now. With no request before either, what is held is one of the page's keys, and a session at work is drawn many times a second.
      if (shownRequest) alone.drop();
      panel.hidden = true;
      panel.textContent = "";
      shownRequest = null;
      sayClosed();
      gated = [];
      below = null;
      clearTimeout(armTimer);
      if (hadFocus) nodes.prompt.focus(); // the question is answered; carry on typing
      return;
    }
    const more = state.requests.length - 1;
    // The same request, as far as the page is concerned, even if the state was replaced by a reconnect: what
    // has been typed into it stays.
    if (shownRequest && request.requestId === shownRequest.requestId) {
      const note = panel.querySelector(".more-waiting");
      if (note) note.textContent = moreWords(more);
      below?.check();
      return;
    }
    shownRequest = request;
    shownFor = meta.handle;
    closedElsewhere = false;
    tooLate = false;
    sentWhy = "";
    sentWhole = false;
    alone.drop(); // a letter meant for the request before this one
    askSaid = el("p", { class: "ask-said", role: "status" });
    panel.textContent = "";
    panel.hidden = false;
    panel.scrollTop = 0; // the new request starts at its top, not where the last one was scrolled to (its body is new too)
    gated = [];

    const kind = requestKind(request);
    const who = request.agentId ? agentOf(request.agentId) : null;
    const words = kind === "question" || kind === "plan" ? null : askWords(request, state.cwd);
    panel.dataset.kind = words?.kind ?? kind;
    panel.append(el("h2", { id: "request-title", text: words?.head ?? (kind === "question" ? "The agent has a question for you." : "The agent has a plan for you to read.") }));
    panel.setAttribute("aria-labelledby", "request-title");
    if (who || request.agentId) panel.append(el("p", { class: "from", text: visible(`Asked by subagent ${who?.name ?? ""}${who?.task ? `: ${who.task}` : ""}`.trim()) }));
    if (kind === "other") panel.append(el("p", { class: "hint", text: `Undivided does not know this kind of request (${displayName(oneLine(String(request.type), 60))}). It can only be allowed or denied as it stands.` }));

    const send = (answer) => {
      if (answer) answerNow(request.requestId, answer);
    };
    /** A button that sends an answer: enabled once the guard is armed and `ok()` holds. */
    const control = (text, className, answer, ok = () => true) => {
      const b = el("button", { type: "button", class: className, text });
      const typedOn = guardPress(b, { alone, refused: () => sayNoAnswer("typed") });
      b.addEventListener("click", () => {
        if (!typedOn()) send(answer());
      });
      gated.push({ node: b, ok });
      return b;
    };

    if (kind === "question") drawQuestions(panel, request, control);
    else if (kind === "plan") drawPlan(panel, request, control);
    else drawTool(panel, request, control, kind === "tool", words);

    const own = el("div", { class: "req-own" }, el("p", { class: "more-waiting", text: moreWords(more) }), el("details", { class: "req-keys" }, el("summary", { text: "Keys" }), el("p", { class: "hint keys", text: keyHelp(request) })));
    panel.append(own);

    // What is long scrolls in a body; the buttons that answer are a footer outside it, so they never cover the heading or the subject.
    const { body, foot } = splitActions([...panel.children], (n) => n.classList.contains("actions"));
    const bodyNode = el("div", { class: "request-body" });
    bodyNode.append(...body);
    panel.append(bodyNode);
    // Whenever any of it is out of sight, that is said right beside the answers.
    below = watchBelow(document, bodyNode);
    panel.append(el("div", { class: "request-foot" }, el("div", { class: "ask-top" }, below.node, askSaid), ...foot));

    const why = panel.querySelector(".ask-why");
    if (why && begun.get(request.requestId)?.why) {
      why.value = begun.get(request.requestId).why;
      why.dispatchEvent(new Event("input", { bubbles: true }));
    }
    why?.addEventListener("input", () => (begunFor(request.requestId).why = why.value));

    // The buttons cannot be pressed until the request has been on screen for a moment, nor once answered.
    armed();

    // Bring the request into focus, unless the cursor is in the message form (the box or any of its buttons): it never takes the focus from there (see mayTakeFocus).
    const take = mayTakeFocus({ boxFocused: typing.hasFocus() });
    if (take) panel.focus();
    else own.append(el("p", { class: "stayed sr", text: `Your cursor is in ${typingWhere()}, so it stayed there and nothing you type can answer this. Press ${TO_REQUEST_CHORD} to come to this request.` }));
    below.check();
  }

  let shownFor = null; // the session the request drawn is of
  let sentWhy = ""; // the reason an answer from here took along
  let sentWhole = false; // an answer from here to a question took along what was typed in it
  /** Whether the session's own state has come. Until then it says of nothing that it is not there. */
  const isKnown = () => Boolean(state?.cwd ?? state?.id);
  const begun = new Map(); // requestId -> { why, picks }: what was written or chosen and not sent, there again when you come back from another project
  const begunFor = (id) => begun.get(id) ?? begun.set(id, {}).get(id);
  let closedElsewhere = false; // the last request went away without an answer from this page
  let tooLate = false; // the last answer from here came after the request had one
  /** A reason that was written and did not go with an answer is not lost: it is put in the message box, unsent. */
  function keepWhy(byUs) {
    if (shownFor !== meta?.handle) return; // another session is shown: the request waits, with what was begun in it
    if (!isKnown()) return; // coming back to it: what waits is not known yet, and it may well be this
    // Your own words in answer to a question are such words too, unless they went with the answer.
    const typed = requestKind(shownRequest) === "question" ? (sentWhole ? [] : [...nodes.request.querySelectorAll("input.other")].map((n) => n.value.trim()).filter(Boolean)) : [];
    const why = [saidWhy(nodes.request), ...typed].filter(Boolean).join("\n");
    begun.delete(shownRequest.requestId);
    if (why && !(byUs && why === sentWhy) && !nodes.prompt.disabled) composer.restore(why);
  }
  /** In place of the request's hint in the message form, until the turn is over or another request comes. */
  function sayClosed() {
    if (!turnIsActive() || shownFor !== meta?.handle) {
      closedElsewhere = false;
      tooLate = false;
    }
    const words = tooLate ? TOO_LATE : !closedElsewhere ? "" : claudeAiWords(state).on ? CLOSED_THERE : "That request is closed. It was answered in another window, or is not asked any more.";
    if (nodes.requestHint.textContent !== words) nodes.requestHint.textContent = words;
    nodes.requestHint.hidden = !words;
  }

  /** What a key asks for (request.js). `from`, `sinceKeyMs`: what counts as typing, and how long ago the last of it was. */
  const waitingRequest = () => (meta?.handle ? state?.requests[0] ?? null : null); // a past session cannot be answered
  const ANY_TIME = { from: { ...typing, sinceKey: () => Infinity }, sinceKeyMs: Infinity }; // as if nothing had been typed
  function commandOf(e, { inField, from, sinceKeyMs }) {
    const command = pageKey(e, { typing: from, request: waitingRequest(), inSession: Boolean(meta?.handle), isField: () => inField, sinceKeyMs });
    return (command === "allow" || command === "deny") && !requestSeen() ? null : command; // what cannot be seen is not answered
  }

  let below = null; // "There is more below", for the request shown
  let askSaid = null; // where it is said what a key did, or did not do, to the request
  const moreWords = (more) => (more > 0 ? `${more} more request${more === 1 ? "" : "s"} waiting after this one.` : "");
  const NO_ANSWER = { typed: "That was typing, so it answered nothing.", held: "It was held down, so it answered nothing.", other: "Another key or press came, so it answered nothing." };
  /** What a key did not do, in the words beside the answers. */
  const sayNoAnswer = (why) => sayOfKey(NO_ANSWER[why]);
  /** `words` beside the answers; `answer`, the one that is about to be sent, is marked until it is, or is not. */
  function sayOfKey(words, answer = null) {
    if (!askSaid || !shownRequest) return;
    setTextIfChanged(askSaid, words);
    for (const g of gated) g.node.classList.toggle("coming", answer !== null && g.node.classList.contains(answer));
  }

  /** A tool request: what it wants and the thing itself, whole; Allow and Deny; and, folded, the choices that also save a rule. */
  function drawTool(panel, request, control, byKey, words) {
    panel.append(...drawAsk(words), drawAnswers(control, words, byKey, syncButtons));
    const choices = suggestionChoices(request);
    if (choices.length) panel.append(drawAlways(choices, (c) => {
      const b = control(c.rule, c.broad ? "suggest broad" : "suggest", () => suggestionAnswer(request, c.index));
      b.setAttribute("aria-label", c.text);
      return b;
    }));
  }

  /** The questions, each with its options and a box for the user's own words; Submit only when all are answered. */
  function drawQuestions(panel, request, control) {
    const questions = Array.isArray(request.questions) ? request.questions : [];
    const picks = (begunFor(request.requestId).picks ??= questions.map(emptyPick));
    const groups = questions.map((q, qi) => {
      const field = el("fieldset", { class: "q" }, el("legend", { dir: "auto", text: visible(q.header ? `${q.header}: ${q.question}` : q.question) }));
      field.append(el("p", { class: "hint", text: q.multiSelect ? "Choose any number, or add your own words." : "Choose one, or type your own words." }));
      const inputs = (q.options ?? []).map((o) => {
        const input = el("input", { type: q.multiSelect ? "checkbox" : "radio", name: `q${qi}`, value: o.label });
        input.addEventListener("change", () => {
          picks[qi] = applyPick(q, picks[qi], { option: o.label, on: input.checked });
          sync();
        });
        field.append(el("label", { class: "opt" }, input, el("span", { class: "optlabel", dir: "auto", text: visible(o.label) }), o.description ? el("span", { class: "optdesc", dir: "auto", text: visible(o.description) }) : null));
        return input;
      });
      const other = el("input", { type: "text", class: "other", dir: "auto", autocomplete: "off", spellcheck: false, "aria-label": `Your own answer to: ${visible(q.question)}` });
      other.addEventListener("input", () => {
        picks[qi] = applyPick(q, picks[qi], { other: other.value });
        sync();
      });
      other.addEventListener("keydown", (e) => {
        // Enter in a box moves on; it never sends.
        if (e.key !== "Enter" || e.isComposing) return;
        e.preventDefault();
        const next = groups[qi + 1]?.first ?? (submit.disabled ? null : submit);
        next?.focus();
      });
      field.append(el("label", { class: "otherline" }, el("span", { text: "Other: " }), other));
      panel.append(field);
      return { first: inputs[0] ?? other, inputs, other, q };
    });
    const submit = control("Submit answers", "allow", () => questionAnswer(request, picks), () => questions.length > 0 && !unanswered(questions, picks).length);
    const decline = control("Decline to answer", "deny", denyAnswer);
    if (!questions.length) panel.append(el("p", { class: "hint", text: "No questions could be read from this request. You can decline it." }));

    function sync() {
      groups.forEach((g, qi) => {
        const pick = picks[qi];
        for (const input of g.inputs) input.checked = pick.selected.includes(input.value);
        if (g.other.value !== pick.other) g.other.value = pick.other;
      });
      // Beside the answers, where a Submit that cannot be pressed yet is seen: why it cannot.
      const left = unanswered(questions, picks);
      const names = left.map((i) => visible(questions[i].header || questions[i].question)).join(", ");
      setTextIfChanged(askSaid, !left.length ? "" : questions.length === 1 ? "Not answered yet." : left.length === 1 && names.length <= 20 ? `Still to answer: ${names}.` : `${left.length} still to answer.`);
      syncButtons();
    }
    panel.append(el("div", { class: "actions" }, submit, decline));
    sync();
  }

  /** The plan, whole (capped like a result), and the three things to do with it. */
  function drawPlan(panel, request, control) {
    const text = planText(request);
    const rest = planRest(request);
    if (text === null) panel.append(el("p", { class: "what", text: "This request came with no plan text to read, so it cannot be approved here. You can still reject it." }));
    else panel.append(el("div", { class: "plan", tabIndex: 0, role: "region", "aria-label": "The plan, to read" }, cappedMarkdown(visible(text))));
    if (rest.length) panel.append(el("p", { class: "hint", text: "This came with the plan:" }), drawRest(rest));
    const note = el("textarea", { id: "plan-changes", class: "ask-why", rows: 1, dir: "auto", autocomplete: "off", placeholder: "Say what should change, or why not", "aria-label": "Say what should change, or why not" });
    const answer = (text, name, does, answerOf, ok) => Object.assign(control(text, name, answerOf, ok), { title: does });
    const no = () => planAnswer(request, "changes", note.value);
    const tell = answer("Send these changes", "tell", "The plan is not approved. It is told what you wrote, and plans again.", no, () => note.value.trim() !== "");
    tell.hidden = true;
    note.addEventListener("input", () => {
      tell.hidden = note.value.trim() === "";
      syncButtons();
    });
    // Yes and no side by side, as for every request; the yes that also lets it change files without asking comes after them.
    const whole = () => text !== null;
    panel.append(el("div", { class: "actions" },
      answer("Approve", "allow", "The plan is approved, and it begins. It still asks before it changes or runs anything new.", () => planAnswer(request, "approve"), whole),
      answer("Reject", "deny", "The plan is not approved. It is told no, with your words if you wrote any.", no),
      answer("Approve and accept edits", "allow", "The plan is approved, and from now on it changes files without asking.", () => planAnswer(request, "acceptEdits"), whole),
      el("span", { class: "ask-no" }, note, tell)));
  }

  /** The answers are shut now, and open once the guard is armed. */
  function armed() {
    syncButtons();
    clearTimeout(armTimer);
    armTimer = setTimeout(syncButtons, ARM_MS + 20);
  }

  function syncButtons() {
    if (!shownRequest) return;
    const ready = guard.ready(shownRequest.requestId);
    for (const g of gated) g.node.disabled = !(ready && g.ok());
  }

  /** The one way to answer, for every button and key: nothing gets past the guard but a deliberate answer. */
  function answerNow(requestId, answer) {
    if (!guard.take(requestId)) return;
    sentWhy = answer.message ?? "";
    sentWhole = answer.allow === true;
    actions.answer(requestId, answer);
    // The button pressed is shut now, and a shut button loses the cursor: the request keeps it, and gives it to the message box when it goes.
    if (nodes.request.contains(document.activeElement)) nodes.request.focus();
    syncButtons();
  }


  // -- the session acts: rename and fork (F19), rewind (F20). What each says is acts.js's. The server's
  //    refusals are shown in its own words, next to what asked. No key here changes anything: the arrows on a prompt's buttons
  //    move the focus, and every change is a button that is pressed (a rewind: after a question that has the focus on its safe
  //    answer, and a second look at the press).

  let unnamedSet = new Set(); // item ids of prompts the user typed that have no id: nothing can fork or rewind to them
  let promptActMap = new Map(); // item id -> { promptId, first }: the prompts that offer an act
  let promptActItems = null;
  let acting = false; // a fork is on its way
  let renameOpen = false;
  let renameBusy = false;
  let rw = null; // the rewind question: { promptId, itemId, first, excerpt, phase, preview, choice, pending, askedAt, recheck, ui }
  let sayTimer = null;
  let actStop = null; // the act button that is the one stop in the Tab order

  function actsFor(items) {
    if (promptActItems !== items) {
      promptActItems = items;
      promptActMap = promptActs(items);
      unnamedSet = unnamedPrompts(items);
    }
    return promptActMap;
  }

  /** The panel is there while it has something to show, and gone otherwise. */
  function layoutActs() {
    nodes.acts.hidden = !(renameOpen || rw || nodes.actsSay.textContent || nodes.actsProblem.textContent);
  }

  /** One line of what happened, told to a screen reader once (only when the words change) and gone after a while. */
  function say(text) {
    setTextIfChanged(nodes.actsSay, text);
    clearTimeout(sayTimer);
    if (text) {
      sayTimer = setTimeout(() => {
        setTextIfChanged(nodes.actsSay, "");
        layoutActs();
      }, 10_000);
    }
    layoutActs();
  }

  /** What the server refused, in its words, with a way to dismiss it. */
  function problem(text) {
    setTextIfChanged(nodes.actsProblem, text ? displayName(text) : "");
    nodes.actsProblem.hidden = !text;
    nodes.actsDismiss.hidden = !text;
    layoutActs();
  }
  nodes.actsDismiss.addEventListener("click", () => {
    const hadFocus = nodes.acts.contains(document.activeElement);
    problem("");
    if (hadFocus) (actButton(null) ?? nodes.log).focus();
  });

  /** Back to nothing: another session was opened, so nothing asked here carries over. */
  function resetActs() {
    clearTimeout(sayTimer);
    renameOpen = false;
    renameBusy = false;
    acting = false;
    rw = null;
    actStop = null;
    nodes.renameForm.hidden = true;
    nodes.nameInput.value = "";
    setRenameProblem("");
    drawRewind();
    setTextIfChanged(nodes.actsSay, "");
    problem("");
  }

  function renderActs() {
    const reading = Boolean(meta.reading);
    const over = !reading && (meta.connection === "gone" || meta.connection === "ended");
    nodes.rename.hidden = over || watched;
    nodes.fork.hidden = over || watched;
    setTextIfChanged(nodes.name, nameWords(state.title));
    // A turn that began, or a connection that went, while a rewind was being asked: the question goes, and the reason is said.
    if (rw && rw.phase !== "working") {
      const may = mayRewind({ live: !reading && meta.connection === "live", turnActive: turnIsActive() });
      if (!may.ok) dropRewind(may.why);
    }
  }

  // -- rename

  function setRenameProblem(text) {
    setTextIfChanged(nodes.renameProblem, text ? displayName(text) : "");
    nodes.renameProblem.hidden = !text;
    if (text) nodes.nameInput.setAttribute("aria-invalid", "true");
    else nodes.nameInput.removeAttribute("aria-invalid");
  }

  function openRename() {
    if (!state || !meta || (!meta.handle && !meta.reading) || watched) return;
    problem("");
    if (!renameOpen) {
      renameOpen = true;
      nodes.renameForm.hidden = false;
      nodes.nameInput.value = state.title ?? "";
      setRenameProblem("");
      layoutActs();
    }
    nodes.nameInput.focus();
    nodes.nameInput.select();
  }

  function closeRename(back) {
    renameOpen = false;
    nodes.renameForm.hidden = true;
    setRenameProblem("");
    layoutActs();
    if (back) toWork(nodes.rename);
  }
  /** The cursor back to `node`; or, where that is out of sight by now, to the work: the message box when it takes text, else the conversation. */
  function toWork(node = null) {
    (node && !node.closest("[hidden]") ? node : nodes.prompt.disabled || meta?.reading ? nodes.log : nodes.prompt).focus();
  }

  nodes.rename.addEventListener("click", openRename);
  nodes.renameCancel.addEventListener("click", () => closeRename(true));
  nodes.nameInput.addEventListener("input", () => {
    if (!nodes.renameProblem.hidden) setRenameProblem(""); // typing again: the old refusal is not about this
  });
  nodes.renameForm.addEventListener("keydown", (e) => {
    // "Escape" in the rename form (field, Save, Cancel) closes it and stops no turn.
    if (!closesForm(e)) return;
    e.preventDefault();
    closeRename(true);
  });
  nodes.renameForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (renameBusy) return;
    renameBusy = true;
    nodes.renameSave.disabled = true;
    const typed = nodes.nameInput.value;
    const r = await actions.rename(typed);
    renameBusy = false;
    nodes.renameSave.disabled = false;
    if (!renameOpen) return; // another session was opened meanwhile
    if (!r.ok) {
      setRenameProblem(r.error); // the server's words, next to the field; what was typed stays
      nodes.nameInput.focus();
      return;
    }
    closeRename(true);
    say(`Renamed to "${shownTitle(r.title)}".`);
  });

  // -- fork

  /** Fork the session: at its latest point (no `at`), or from before a prompt. The page moves to the new session (main.js). */
  async function forkAt(at) {
    if (acting || watched) return;
    acting = true;
    problem("");
    say("");
    const r = await actions.fork(at === undefined ? {} : { at });
    acting = false;
    if (!r.ok) problem(r.error);
  }
  nodes.fork.addEventListener("click", () => forkAt(undefined));

  // -- the buttons on a prompt's row, and the one Tab stop among them

  function actRow(item, act) {
    const excerpt = shownTitle(item.text, 60);
    const row = el("div", { class: "actrow" });
    const button = (cls, text, label, run) => {
      const b = el("button", { type: "button", class: `act ${cls}`, tabIndex: -1, text });
      b.dataset.item = item.id;
      b.setAttribute("aria-label", `${label}: ${excerpt}`);
      b.addEventListener("click", run);
      b.addEventListener("focus", () => {
        actStop = b; // the one the reader chose stays the Tab stop
        markStop(b);
      });
      return b;
    };
    if (!act.first) row.append(button("fork-act", "Fork before this prompt", "Fork a new session from before this prompt", () => forkAt(act.promptId)));
    const offer = rewindOffer({ first: act.first, forked: Boolean(state?.forkedFrom) });
    if (offer.offered) row.append(button("rewind-act", "Rewind to before this prompt", "Rewind to before this prompt", () => openRewind(item, act)));
    else row.append(el("span", { class: "hint nooffer", text: offer.why }));
    return row;
  }

  const shownAct = (b) => b.getClientRects().length > 0;
  const allActs = () => [...nodes.items.querySelectorAll("button.act")].filter(shownAct);
  /** The act button of a prompt (the Rewind one, or a Fork one), or the one that is the Tab stop when no item is named. */
  function actButton(itemId, cls = "rewind-act") {
    if (itemId === null) return actStop?.isConnected ? actStop : null;
    return allActs().find((b) => b.dataset.item === itemId && b.classList.contains(cls)) ?? null;
  }

  function markStop(b) {
    for (const n of nodes.items.querySelectorAll("button.act")) n.tabIndex = n === b ? 0 : -1;
  }

  /** After the log changed: exactly one act button is in the Tab order, the one last used or else the newest prompt's. */
  function settleActs() {
    const list = allActs();
    if (!list.length) return void (actStop = null);
    const newest = list.at(-1).dataset.item;
    markStop(actStop && list.includes(actStop) ? actStop : list.find((b) => b.dataset.item === newest));
  }

  // Up, Down, Home and End move between the act buttons: only the focus.
  nodes.items.addEventListener("keydown", (e) => {
    const t = e.target;
    if (!(t instanceof HTMLButtonElement) || !t.classList.contains("act")) return;
    if (isHeld(e)) return void e.preventDefault(); // a held Enter is not another press: it must not open and close the question over and over
    const move = actsKey(e, { inField: false });
    if (!move) return;
    const list = allActs();
    const at = list.indexOf(t);
    const to = move === "prev" ? list[Math.max(0, at - 1)] : move === "next" ? list[Math.min(list.length - 1, at + 1)] : move === "first" ? list[0] : list.at(-1);
    e.preventDefault();
    to?.focus();
  });

  // -- rewind: a question that has the focus on its safe answer, and a second look at the press

  function openRewind(item, act) {
    if (watched) return;
    if (rw) return void rw.ui?.cancel?.focus();
    problem("");
    say("");
    const may = mayRewind({ live: !meta.reading && meta.connection === "live", turnActive: turnIsActive() });
    if (!may.ok) return problem(may.why);
    const mine = { promptId: act.promptId, itemId: item.id, first: act.first, excerpt: shownTitle(item.text, 80), phase: "looking", preview: null, choice: null, pending: null, askedAt: 0, recheck: null, ui: null };
    rw = mine;
    drawRewind();
    mine.ui.cancel.focus({ preventScroll: true });
    nodes.acts.scrollTop = 0;
    look(mine);
  }

  /** The dry run, then the question: changes nothing. */
  async function look(mine) {
    const preview = await actions.rewindPreview(mine.promptId);
    if (rw !== mine) return;
    const here = focusWhere(mine);
    ask(mine, preview, null);
    settle(mine, here);
  }

  /** Where the focus is, as the question sees it: in its own box, or on the button that opened it. */
  function focusWhere(mine) {
    const at = document.activeElement;
    return { inBox: nodes.rewindBox.contains(at), onOpener: Boolean(at) && at === actButton(mine.itemId), onBody: !at || at === document.body };
  }

  /** The question is (re)drawn: its safe answer has the focus only if the focus was the question's, and it opens at its top. */
  function settle(mine, here) {
    if (rw !== mine || !mine.ui?.cancel) return;
    if (mayRefocus(here)) mine.ui.cancel.focus({ preventScroll: true });
    nodes.acts.scrollTop = 0; // the heading and the files first
    const rwBody = nodes.rewindBox.querySelector(".rwbody");
    if (rwBody) rwBody.scrollTop = 0;
  }

  /** The question appears (or appears again, with `recheck` saying why): nothing is chosen, the clock for the second press starts, and the safe answer has the focus. */
  function ask(mine, preview, recheck) {
    mine.preview = preview;
    mine.choice = null;
    mine.recheck = recheck;
    mine.pending = confirmStep(null, { do: "ask", kind: "rewind", id: mine.promptId }).pending;
    mine.askedAt = performance.now();
    mine.phase = "asking";
    drawRewind();
  }

  function drawRewind() {
    const box = nodes.rewindBox;
    box.textContent = "";
    box.hidden = !rw;
    layoutActs();
    if (!rw) return;
    const mine = rw;
    const cancel = el("button", { type: "button", class: "rewind-cancel", text: "Cancel: change nothing" });
    cancel.addEventListener("click", () => closeRewind(true));
    mine.ui = { cancel, confirm: null };
    // What is long scrolls in the body; the buttons are a footer outside it, so they are never below its scroll (the tool request's way).
    const body = el("div", { class: "rwbody" });
    body.append(el("h3", { id: "rewind-title", text: "Rewind to before this prompt?" }), el("p", { class: "excerpt", text: `The prompt: ${mine.excerpt}` }));
    if (mine.phase === "looking") {
      body.append(el("p", { text: "Looking at what a rewind would change. Nothing has been changed." }));
      box.append(body, el("div", { class: "rwactions" }, cancel));
      return;
    }
    if (mine.phase === "working") {
      body.append(el("p", { text: "Rewinding. Please wait." }));
      box.append(body);
      mine.ui = null;
      return;
    }
    const forked = Boolean(state?.forkedFrom);
    const words = previewWords(mine.preview, { first: mine.first, forked });
    if (mine.recheck) body.append(el("p", { class: "recheck", id: "rewind-recheck", text: mine.recheck }));
    body.append(el("p", { class: "rwhead", id: "rewind-head", text: words.head }));
    if (words.files.length) {
      const list = el("ul", { class: "rwfiles", "aria-label": "Files that would change" }, words.files.map((f) => el("li", { text: f })));
      if (words.moreWords) list.append(el("li", { text: words.moreWords }));
      body.append(list);
    } else if (words.moreWords) body.append(el("p", { text: words.moreWords }));
    if (words.outside) body.append(el("p", { class: "outside", text: words.outside }));
    if (words.lines) body.append(el("p", { text: words.lines }));
    body.append(el("p", { id: "rewind-conv", text: words.conversation }));
    if (words.effects) body.append(el("p", { class: "warn", text: words.effects }));
    if (words.warning) body.append(el("p", { class: "warn", text: words.warning }));
    if (words.note) body.append(el("p", { class: "warn", text: words.note }));
    cancel.setAttribute("aria-describedby", `${mine.recheck ? "rewind-recheck " : ""}rewind-head rewind-conv`);

    const choices = rewindChoices(mine.preview, { first: mine.first, forked });
    if (allShut(choices)) {
      // Nothing can be rewound to here: the reasons, and one way out. No choice to make and nothing to confirm.
      cancel.textContent = "Close";
      body.append(el("p", { class: "rwhead", text: "Nothing can be rewound to before this prompt." }), el("ul", { class: "rwfiles" }, [...new Set(choices.map((c) => c.why).filter(Boolean))].map((w) => el("li", { text: w }))));
      box.append(body, el("div", { class: "rwactions" }, cancel));
      return;
    }
    // The choices are not in the scrolling body: they sit between it and the buttons, always on screen, so that there is a choice, and
    // what it is, is the first thing seen as the question opens. Tab goes through them, then the confirm, then Cancel.
    const group = el("fieldset", { class: "rwchoices" }, el("legend", { id: "rewind-choices-legend", text: "What should be rewound? Nothing is chosen for you." }));
    cancel.setAttribute("aria-describedby", `${mine.recheck ? "rewind-recheck " : ""}rewind-head rewind-conv rewind-choices-legend`);
    for (const c of choices) {
      const input = el("input", { type: "radio", name: "rewind-choice", value: c.value, disabled: !c.available, checked: mine.choice === c.value });
      input.addEventListener("change", () => {
        if (!input.checked) return;
        mine.choice = c.value;
        syncConfirm(mine);
      });
      // A choice that is not available says so in two words on its own line; why is said in full in the body (a list there), where a
      // screen reader is pointed at it too. That keeps the choices to one line each, so they all fit on screen with the buttons.
      if (!c.available) input.setAttribute("aria-describedby", "rewind-why");
      group.append(el("label", { class: "opt" }, input, el("span", { class: "optlabel", text: c.label }), !c.available ? el("span", { class: "optdesc", text: "(not available)", title: c.why ?? "" }) : null));
    }
    const whys = [...new Set(choices.filter((c) => !c.available && c.why).map((c) => c.why))];
    if (whys.length) body.append(el("ul", { class: "rwfiles rwwhy", id: "rewind-why", "aria-label": "Why a choice is not available" }, whys.map((w) => el("li", { text: w }))));
    body.append(el("p", { class: "hint", text: "Nothing is changed until you press the confirm button, and what it would do is looked at again when you press it." }));
    const confirm = el("button", { type: "button", class: "rewind-confirm", text: confirmLabel(mine.choice), disabled: !mine.choice });
    confirm.addEventListener("click", () => pressRewind(mine));
    mine.ui.confirm = confirm;
    box.append(body, group, el("div", { class: "rwactions" }, confirm, cancel));
  }

  function syncConfirm(mine) {
    const c = mine.ui?.confirm;
    if (!c) return;
    c.textContent = confirmLabel(mine.choice);
    c.disabled = !mine.choice;
  }

  /** The question is closed; with `back`, the focus goes back to the prompt it was asked from. */
  function closeRewind(back) {
    const mine = rw;
    rw = null;
    drawRewind();
    if (back && mine) (actButton(mine.itemId) ?? nodes.log).focus();
  }

  /** The question is dropped because it can no longer be answered; the reason is said, and the focus is not lost. */
  function dropRewind(why) {
    const hadFocus = nodes.rewindBox.contains(document.activeElement);
    const mine = rw;
    rw = null;
    drawRewind();
    problem(why ?? "");
    if (hadFocus) (why ? nodes.actsDismiss : actButton(mine?.itemId ?? null) ?? nodes.log).focus();
  }

  nodes.rewindBox.addEventListener("keydown", (e) => {
    if (isHeld(e) && e.target instanceof HTMLButtonElement) return void e.preventDefault(); // a held Enter is not another press
    // Escape closes the question and changes nothing; it is not the page's stop-the-turn either. Once a press was made
    // (checking, working) it does not close it from under the rewind: the outcome is not lost.
    if (!closesForm(e) || !rw) return;
    e.preventDefault();
    if (rewindEscape(rw) === "close") closeRewind(true);
  });

  /** The confirming press: ignored for 400 ms after the question appears, and asked again that the session is live and idle. */
  async function pressRewind(mine) {
    if (rw !== mine || mine.phase !== "asking" || !mine.choice) return;
    const live = !meta.reading && meta.connection === "live";
    const step = answerStep(mine.pending, { do: "yes", kind: "rewind", id: mine.promptId }, { sinceAskMs: performance.now() - mine.askedAt, live, turnActive: turnIsActive() });
    mine.pending = step.pending;
    if (!step.run) {
      if (!step.pending) dropRewind(step.why);
      else say(step.why ?? "");
      return;
    }
    // A second look, now: the question was about what the dry run said then.
    mine.phase = "checking";
    nodes.rewindBox.focus({ preventScroll: true }); // the focus is the box's while it looks: a later move elsewhere is the person's, and is left alone
    mine.ui.confirm.disabled = true;
    mine.ui.confirm.textContent = "Looking again...";
    const again = await actions.rewindPreview(mine.promptId);
    if (rw !== mine) return;
    const request = rewindRequest(mine.choice);
    const open = rewindChoices(again, { first: mine.first, forked: Boolean(state?.forkedFrom) }).find((c) => c.value === mine.choice)?.available === true;
    if (!request || !open || !samePreview(mine.preview, again)) {
      const here = focusWhere(mine);
      ask(mine, again, RECHECK_WORDS);
      settle(mine, here);
      return;
    }
    const may = mayRewind({ live: !meta.reading && meta.connection === "live", turnActive: turnIsActive() });
    if (!may.ok) return dropRewind(may.why);
    mine.phase = "working";
    const filesBack = request.files ? shownCount(mine.preview) : 0; // the files listed and the ones the server did not list
    drawRewind();
    nodes.rewindBox.focus({ preventScroll: true });
    // Asked once: the files go with the list this question showed, and the server looks again before it restores anything.
    const r = await actions.rewind({ to: mine.promptId, ...request, ...(request.files ? { expect: [...mine.preview.files], more: mine.preview.more ?? 0 } : {}) });
    if (rw !== mine) return;
    if (r.changed) {
      // Not the files that were shown: nothing was restored. The new list is the question now, asked again from nothing chosen; never sent again by itself.
      const here = focusWhere(mine);
      ask(mine, r.changed, `${LIST_CHANGED_WORDS} The server said: ${displayName(r.error)}`);
      settle(mine, here);
      return;
    }
    if (!r.ok) return dropRewind(r.error); // in the server's words, including "the files were put back, but ..."
    closeRewind(!r.moved);
    const said = putBackWords({ count: filesBack, skipped: r.skipped, left: r.left, unchecked: r.unchecked });
    const partial = request.files && (r.skipped > 0 || r.left?.length > 0 || r.unchecked);
    if (!r.moved) say(request.files ? said : "");
    else if (partial) problem(said); // the new session was opened: the files that were left are still said
  }

  // -- resuming a session another program seems to hold. The server refuses such a resume until it is
  //    confirmed; this is the question that asks. Its safe answer has the focus, its Yes is ignored for 400 ms, and it is looked at
  //    again at the press (the same pattern as the status's questions). The confirmation goes to the server only from pressHeld.

  let heldAsk = null; // { sessionId, title, status, serverWords, pending, askedAt, back, busy, dropped }

  /** Resumes a past session with `send` (a call of actions.resume made by the click that asked). A session another program holds comes back as a question, never as a resume. */
  async function resumeSession(send, sessionId, title, back) {
    const r = await send();
    const held = heldRefusal(r);
    if (held) askHeld({ sessionId, title, status: held.status, serverWords: held.words, back });
    return r;
  }

  function askHeld({ sessionId, title, status, serverWords, back }) {
    const first = confirmStep(null, { do: "ask", kind: "resume", id: sessionId });
    heldAsk = { sessionId, title, status, serverWords, pending: first.pending, askedAt: performance.now(), back: back ?? null, busy: false, dropped: null };
    drawHeld(null);
    nodes.heldNo.focus();
  }

  /** The question as it is now; `why` is what the last press said, if it did nothing. */
  function drawHeld(why) {
    const ask = heldAsk;
    nodes.heldq.hidden = !ask;
    if (!ask) return;
    const q = heldQuestion({ title: ask.title, status: ask.status, serverWords: ask.serverWords });
    setTextIfChanged(nodes.heldHead, q.head);
    setTextIfChanged(nodes.heldBody, ask.dropped ? ask.dropped : q.body);
    setTextIfChanged(nodes.heldServer, q.server);
    nodes.heldServer.hidden = !q.server || Boolean(ask.dropped);
    setTextIfChanged(nodes.heldWhy, why ?? "");
    nodes.heldWhy.hidden = !why;
    setTextIfChanged(nodes.heldYes, q.yes);
    setTextIfChanged(nodes.heldNo, ask.dropped ? "Close" : q.no);
    nodes.heldYes.hidden = Boolean(ask.dropped);
    nodes.heldYes.disabled = ask.busy;
    nodes.heldNo.disabled = ask.busy;
  }

  /** The question is closed and nothing was resumed; with `back`, the focus goes back to the button that asked. */
  function closeHeld(back) {
    const ask = heldAsk;
    if (!ask) return;
    heldAsk = null;
    drawHeld(null);
    if (back) {
      const to = ask.back?.();
      (to?.isConnected ? to : heldBack() ?? nodes.log).focus();
    }
  }

  /** The press of Yes: too soon is ignored, the session is looked at again, and only then is the resume sent with its confirmation. `send` is the click's call of actions.resume. */
  async function pressHeld(send) {
    const ask = heldAsk;
    if (!ask || ask.busy || ask.dropped) return;
    const since = performance.now() - ask.askedAt;
    ask.busy = true;
    drawHeld(null);
    await actions.refreshSessions(); // a fresh list: has Undivided opened that session itself meanwhile?
    if (heldAsk !== ask) return;
    ask.busy = false;
    const open = Boolean(meta?.sessions?.some((x) => x.sessionId === ask.sessionId));
    const step = answerStep(ask.pending, { do: "yes", kind: "resume", id: ask.sessionId }, { sinceAskMs: since, open });
    ask.pending = step.pending;
    if (!step.run) {
      if (!step.pending) ask.dropped = step.why ?? "That question is out of date.";
      drawHeld(step.pending ? step.why : null);
      nodes.heldNo.focus();
      return;
    }
    ask.busy = true;
    drawHeld(null);
    picking(); // the resume confirmed here is the one chosen in the list
    const r = await send({ confirm: true });
    pickDone(r);
    if (heldAsk !== ask) return;
    if (r?.ok) return closeHeld(false); // the page moves to the session
    const again = heldRefusal(r);
    ask.busy = false;
    if (again) {
      // Still held, and the server wants it said again: the question is asked afresh, from nothing pressed.
      ask.status = again.status;
      ask.serverWords = again.words;
      ask.pending = confirmStep(null, { do: "ask", kind: "resume", id: ask.sessionId }).pending;
      ask.askedAt = performance.now();
      drawHeld(null);
      nodes.heldNo.focus();
      return;
    }
    closeHeld(true); // the server's words are in the banner
  }

  // -- the changes: what changed in the session's folder, as git says it, for a live session and for a
  //    past one being read. Read only: a list, and one file's diff when it is asked for. It is read when it is opened and when Refresh
  //    is pressed, and at no other time. What each line says is changes.js's; the words of a refusal are the server's.

  let changesOpen = false;
  let changesSeq = 0; // a list that is not the latest asked for is dropped
  let diffSeq = 0; // so is a diff
  let diffFor = null; // the path of the file whose diff is open
  let changesFiles = []; // the files of the list shown, as the server sent them

  function openChanges() {
    if (!meta || (!meta.handle && !meta.reading)) return;
    changesOpen = true;
    nodes.changes.hidden = false;
    nodes.changesOpen.setAttribute("aria-expanded", "true");
    loadChanges(null);
    nodes.changesTitle.focus();
  }

  function closeChanges(back) {
    const wasOpen = changesOpen;
    changesOpen = false;
    changesSeq++;
    diffSeq++;
    diffFor = null;
    changesFiles = [];
    nodes.changes.hidden = true;
    nodes.changesOpen.setAttribute("aria-expanded", "false");
    nodes.changesList.textContent = "";
    nodes.changesList.hidden = false;
    nodes.changesDiff.textContent = "";
    nodes.changesDiff.hidden = true;
    nodes.changesSummary.hidden = false;
    if (back && wasOpen) nodes.changesOpen.focus();
  }

  /** Reads the list. `keep`: the path of a diff that was open, which is read again if the file is still in the new list. */
  async function loadChanges(keep) {
    const mine = ++changesSeq;
    diffSeq++;
    nodes.changesRefresh.disabled = true;
    setTextIfChanged(nodes.changesBasis, basisWords(null));
    setTextIfChanged(nodes.changesSummary, "Reading the changes from git...");
    const r = await actions.changes();
    if (mine !== changesSeq || !changesOpen) return;
    nodes.changesRefresh.disabled = false;
    nodes.changesList.textContent = "";
    nodes.changesList.hidden = false;
    nodes.changesDiff.textContent = "";
    nodes.changesDiff.hidden = true;
    nodes.changesSummary.hidden = false;
    diffFor = null;
    changesFiles = [];
    if (!r.ok) {
      setTextIfChanged(nodes.changesSummary, problemWords(r));
      return;
    }
    setTextIfChanged(nodes.changesBasis, basisWords(r));
    const sum = listSummary(r);
    const cut = truncatedWords(r);
    setTextIfChanged(nodes.changesSummary, cut ? `${sum.text} ${cut}` : sum.text);
    changesFiles = sum.kind === "files" ? r.files : [];
    for (const file of changesFiles) {
      const row = fileRow(file);
      const b = el("button", { type: "button", class: "chfile" }, el("span", { class: "chstatus", text: row.status }), el("span", { class: "chpath", text: row.path }), row.from ? el("span", { class: "chfrom", text: row.from }) : null, el("span", { class: "chcount", text: row.short }));
      b.setAttribute("aria-label", row.label);
      b.dataset.path = file.path;
      b.addEventListener("click", () => showDiff(file, true));
      nodes.changesList.append(el("li", {}, b));
    }
    const again = keep === null || keep === undefined ? null : changesFiles.find((f) => f.path === keep);
    if (again) showDiff(again, false);
    else if (keep) setTextIfChanged(nodes.changesSummary, `${nodes.changesSummary.textContent} The file whose changes were open is not in this list any more.`);
  }

  /** One file's diff, in place of the list, with a +/- column that tells added from removed. `move`: put the focus on it. */
  async function showDiff(file, move) {
    const mine = ++diffSeq;
    diffFor = file.path;
    const row = fileRow(file);
    const box = nodes.changesDiff;
    box.textContent = "";
    const back = el("button", { type: "button", class: "chback", text: "Back to the list" });
    back.addEventListener("click", () => {
      diffSeq++;
      diffFor = null;
      box.textContent = "";
      box.hidden = true;
      nodes.changesSummary.hidden = false;
      nodes.changesList.hidden = false;
      nodes.changesList.querySelector(`button[data-path="${CSS.escape(file.path)}"]`)?.focus();
    });
    const note = el("span", { class: "chnote", role: "status", text: "Reading the diff from git..." });
    const rows = el("div", { class: "chrows", tabIndex: 0, role: "region", "aria-label": `What changed in ${row.path}`, hidden: true });
    box.append(el("div", { class: "chdiffhead" }, back, el("strong", { class: "chpath", text: row.path }), el("span", { class: "chstatus", text: [row.status, row.from].filter(Boolean).join(", ") }), note), rows);
    box.hidden = false;
    nodes.changesList.hidden = true;
    nodes.changesSummary.hidden = true; // the list's own line is back with the list; the diff gets the room
    if (move) back.focus();
    const r = await actions.changeFile(file.path);
    if (mine !== diffSeq || !changesOpen) return;
    if (!r.ok) {
      note.textContent = problemWords(r, "that file's changes");
      note.classList.add("problem");
      return;
    }
    const all = diffRows(r.diff);
    const words = diffNote(r);
    note.textContent = words ?? `${count(all.filter((x) => x.kind === "add").length)} added, ${count(all.filter((x) => x.kind === "remove").length)} removed.`;
    if (!all.length) return;
    rows.hidden = false;
    let shown = 0;
    const draw = (to) => {
      const frag = document.createDocumentFragment();
      for (; shown < Math.min(to, all.length); shown++) {
        const x = all[shown];
        // git's own first lines are "before" on the page, where "head" is the name of the page's header
        frag.append(el("div", { class: `drow ${x.kind === "head" ? "before" : x.kind}` }, el("span", { class: "mark", text: x.mark }), codeLine(x.text)));
      }
      rows.append(frag);
    };
    draw(DIFF_FIRST);
    if (shown < all.length) {
      const more = el("button", { type: "button", class: "chmore" });
      const label = () => void (more.textContent = moreRowsWords(all.length - shown));
      label();
      more.addEventListener("click", () => {
        draw(shown + DIFF_CHUNK);
        if (shown >= all.length) {
          more.hidden = true;
          rows.focus();
        } else label();
      });
      box.append(more);
    }
  }
  // -- end of changes

  return {
    update,
    // For a theme that draws the page around the session itself: the steps of render(), in that order.
    set,
    screen,
    applyPromptState,
    renderBanners,
    renderSession,
    render,
    turnActive: () => Boolean(state && meta?.handle && turnActive(state)),
    /**
     * A key pressed anywhere on the page, outside the message box's own handling. True when it was a shortcut
     * (the caller then stops the browser from also acting on it). What each key does is request.js's decision.
     */
    key(e, inField) {
      const request = waitingRequest();
      const command = commandOf(e, { inField, from: typing, sinceKeyMs: alone.sinceOther() });
      if (!command) {
        if (commandOf(e, { inField, ...ANY_TIME })) sayNoAnswer("typed"); // it would have answered, had nothing been typed just before
        return false;
      }
      if (command === "allow" || command === "deny") {
        // Held for a moment: a letter that another one follows was the start of a word. It is seen at once, and a letter or Esc takes it back; going on
        // to something else does not. Only a request that is still the one shown is answered.
        const { requestId } = request;
        if (!guard.ready(requestId)) return true;
        sayOfKey(command === "allow" ? "Allowing it. A letter or Esc takes that back." : "Saying no. A letter or Esc takes that back.", command);
        alone.hold(e.key, () => {
          answering = false;
          written.text = "";
          sayOfKey("");
          if (shownRequest?.requestId !== requestId) return;
          const why = saidWhy(nodes.request); // a reason that is written goes with the no
          answerNow(requestId, command === "allow" ? allowAnswer() : why ? { allow: false, message: why } : denyAnswer());
        }, { sure: true });
        answering = true;
      }
      else if (command === "to-request") {
        options.showRequest?.();
        const scroller = nodes.request.querySelector(".request-body");
        if (scroller) scroller.scrollTop = 0;
        nodes.request.focus();
        // A deliberate move to the request: the wait after a key in a form is over (the next key there starts it again). Of what was typed at the page,
        // only the chord clears it: r is a letter too, and "try" ends in a y.
        typing.reset();
        if (e.ctrlKey) alone.reset();
      }
      else nodes.prompt.focus();
      return true;
    },
    letter,
    tookBack: (e) => e === tookBackBy,
    escapeAgain: () => options.escapeAgain?.(),
    // The keys of a list of sessions beside the session are the theme's: with none, they are no one's (web/kit/keys.js asks these).
    listKey: () => false,
    sidebarEscape: () => false,
    sidebarKey: () => false,
    /** A key on a session's screen, live or past: a (subagents), t (the status), s (the theme's list); true when it was one of those. */
    screenKey(e, inField) {
      const command = screenKey(e, { inField, inSession: Boolean(onSessionScreen), hasAgents: !nodes.agents.hidden });
      const ours = command === "to-agents" || (command === "to-sessions" && toList !== null);
      if (command === "to-agents") openAgents();
      else if (ours) toList();
      if (ours) return true;
      const inRequest = !nodes.request.hidden && nodes.request.contains(document.activeElement);
      if (statusKey(e, { inField, inSession: Boolean(onSessionScreen), hasStatus: !nodes.status.hidden, inRequest }) !== "to-status") return false;
      toggleStatus();
      return true;
    },
    /** The request is in sight again, where something else was: for a moment nothing answers it, as when it came. */
    requestBack() {
      guard.again();
      armed();
    },
    /**
     * The answer did not go through: the buttons and keys work again. `late`: it had its answer already, from another window or from claude.ai. The
     * server's word that it is closed is on its way, or has come.
     */
    answerFailed(requestId, late = false) {
      if (late) {
        if (shownFor !== meta?.handle || (shownRequest && shownRequest.requestId !== requestId)) return; // another one is asked by now
        const why = sentWhy; // it went nowhere: the words are kept, as they are when a request goes away by itself
        sentWhy = "";
        sentWhole = false;
        tooLate = true;
        if (shownRequest) return sayOfKey(TOO_LATE);
        if (why && !nodes.prompt.disabled) composer.restore(why);
        return sayClosed();
      }
      guard.release(requestId);
      syncButtons();
    },
    markStopping() {
      stopping = { turn: state?.turnStartedAt ?? null };
      redraw();
    },
    clearStopping() {
      stopping = null;
      redraw();
    },
    /** Forget what the selects showed, so they show the state again (a command was refused). */
    resyncControls() {
      for (const s of [nodes.mode, nodes.model, nodes.effort]) selectMemo.delete(s);
      redraw();
    },
    /** A key in the message box: "send" when the caller should send, true when the composer took it, false when it is the browser's own. */
    boxKey: (e) => composer.keydown(e),
    pickerVisible: () => composer.pickerVisible(),
    closePicker: () => composer.closePicker(),
    boxEmptied: () => composer.emptied(),
    attachedCount: () => composer.attachedCount(),
    takeImages: () => composer.takeImages(),
    sent: (ids) => composer.sent(ids),
    restoreText: (text) => composer.restore(text),
    showProblem: (text) => composer.showProblem(text),
    clearProblem: () => composer.clearProblem(),
    focusPrompt: () => nodes.prompt.focus(),
    /** Resumes a past session with `send` (a click's call of actions.resume); one another program holds is asked about first. */
    resumeSession,
    prompt: nodes.prompt,
    log: nodes.log,
    nodes,
  };
}
