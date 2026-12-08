// The plain view: Plain's own page around the kit's session. The list of projects and sessions beside the session (the sidebar),
// the page that says no session is open, and where the kit's parts sit on the page (place.js). The session itself (its bar, the
// conversation, a request and the rules for answering it, the message box, the status, the acts, the changes, the banners) is the
// kit's (web/kit/session.js): this draws the page around it, in the order the page has always been drawn.
//
// Everything shown is built with createElement and textContent.
import { count } from "../kit/format.js";
import { phaseWords } from "../kit/phase.js";
import { sessionRows, groupRows, filterRows, latestInFolder, rowStatus, agoWords, waitingElsewhere } from "../kit/portfolio.js";
import { pageOf, listKey, foldKey } from "./sessions.js";
import { shownTitle, closesForm } from "../kit/acts.js";
import { watchView, heldWords, watchedElsewhere } from "../kit/watch.js";
import { setTextIfChanged, displayName } from "../kit/composer.js";
import { createTyping } from "../kit/typing.js";
import { createSessionView } from "../kit/session.js";
import { el, put } from "../kit/dom.js";
import { placeSession } from "./place.js";
import { inThisTheme } from "../kit/themes.js";

const $ = (id) => document.getElementById(id);

const PAGE_ROWS = 100; // the sessions list draws this many rows, and "show more" adds this many
const NARROW = "(max-width: 999px)"; // a window this narrow folds the list of sessions away while a session is open
const FOLD_KEY = "Ctrl+Shift+S";
const PICK_MS = 10_000; // a session chosen in the list takes the cursor to its message box when it arrives within this long

/**
 * @param {{ start: (cwd: string) => void,
 *           files: (query: string) => Promise<object>, loadCommands: () => void,
 *           stopTask: (taskId: string) => Promise<void>, sendCommand: (text: string) => Promise<void>,
 *           dismissError: () => void, dismissNotice: () => void, refreshSessions: () => void,
 *           navigate: (href: string) => void,
 *           resume: (sessionId: string, opts?: { confirm?: boolean }) => Promise<{ ok: boolean, id?: string, error?: string, needsConfirm?: boolean, heldStatus?: string }>,
 *           changes: () => Promise<{ ok: boolean, basis?: string, files?: object[], truncated?: boolean, unavailable?: string, error?: string }>,
 *           changeFile: (path: string) => Promise<{ ok: boolean, path?: string, diff?: string, truncated?: boolean, binary?: boolean, error?: string }>,
 *           close: (id: string, confirmed: boolean) => Promise<{ done?: true, confirm?: string, failed?: true }>,
 *           rename: (title: string, opts?: { sessionId?: string, liveId?: string }) => Promise<{ ok: boolean, title?: string, error?: string }>,
 *           fork: (opts?: { sessionId?: string, at?: string }) => Promise<{ ok: boolean, id?: string, error?: string }>,
 *           rewindPreview: (promptId: string) => Promise<object>,
 *           rewind: (req: { to: string, files: boolean, conversation: boolean }) => Promise<{ ok: boolean, id?: string, moved?: boolean, error?: string }> }} actions
 *        the theme's own; the session's (send, stop, answer, setMode, setModel, setEffort) are the kit's, added by `kit.sessionView`
 * @param {{ sessionView: Function } | null} [kit] the kit entry (start.js startKit); without it, `actions` must hold the session's own too
 */
export function createView(actions, kit = null) {
  const nodes = {
    start: $("start"), session: $("session"),
    sidebar: $("sidebar"), sidebarToggle: $("sidebar-toggle"), railSay: $("rail-say"), sideWaiting: $("side-waiting"), startHint: $("start-hint"), sideNew: $("side-new"), startNew: $("start-new"), startForm: $("startform"),
    filter: $("filter"), groups: $("groups"), listStatus: $("list-status"), more: $("more"),
  };

  let state = null;
  let meta = null;
  let frame = null;
  let onSessionScreen = null;
  let onPastScreen = null;

  // The session is the kit's: its parts sit where they always have (place.js), and it is handed Plain's typing place and hooks. Made
  // through the kit's entry (start.js) when there is one, which adds the session's own actions; without one, from the actions given.
  const makeSession = kit ? (a, o) => kit.sessionView(a, o) : (a, o) => createSessionView(placeSession(document), a, o);
  const session = makeSession(actions, {
    // The list of sessions beside the session is a typing place: its filter, the folder box, a row's name, and every control in it.
    typing: [{ typing: createTyping({ form: nodes.sidebar }), node: nodes.sidebar, words: "the list of sessions" }],
    picking: () => picking(),
    pickDone: (r) => pickDone(r),
    toList: () => focusList(),
    heldBack: () => (nodes.start.hidden ? null : nodes.filter),
    render: () => render(),
  });
  const sn = session.nodes;

  // ---- wiring that belongs to the view ------------------------------------------------------------

  $("startform").addEventListener("submit", (e) => {
    e.preventDefault();
    picking(); // beside a session too: the new one, once it is open, has the cursor
    Promise.resolve(actions.start($("cwd").value)).then(pickDone);
  });
  $("refresh").addEventListener("click", () => actions.refreshSessions());
  nodes.filter.addEventListener("input", () => {
    listPage = 0;
    renderList(true);
  });
  nodes.more.addEventListener("click", () => {
    listPage += PAGE_ROWS;
    renderList(true);
  });
  nodes.sidebarToggle.addEventListener("click", () => toggleSidebar());

  // ---- drawing, at most once per frame --------------------------------------------------------------

  function update(nextState, nextMeta) {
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
    };
    frame = run;
    timer = setTimeout(run, 120); // a page in the background gets no animation frames
    requestAnimationFrame(run);
  }

  function title() {
    if (!meta?.handle && !meta?.reading) return void (document.title = "cairn");
    const word = meta.reading ? (watchView(state, meta) ? "Watching" : "Past session") : phaseWords(state).word;
    const name = state.title ?? state.cwd ?? "session";
    document.title = `${word} - ${shownTitle(name, 40)} - cairn`;
  }

  function render() {
    if (!state || !meta) return;
    const reading = Boolean(meta.reading);
    const inSession = Boolean(meta.handle) || reading;
    const changed = inSession !== onSessionScreen || reading !== onPastScreen;
    // A session chosen in the list (a row, New session, Resume, Continue, Fork) has arrived: the cursor goes to it, as it did when the
    // list was a page of its own, and a narrow window folds the list away again. Any other arrival moves nothing.
    const which = meta.reading ?? meta.handle ?? null;
    const arrived = which !== null && which !== shownWhich;
    shownWhich = which;
    const picked = arrived && pickedAt !== null && performance.now() - pickedAt < PICK_MS;
    if (arrived) pickedAt = null;
    onSessionScreen = inSession;
    onPastScreen = reading;
    session.screen(inSession, reading); // leaving a session closes its open question or rename form; a question about resuming goes
    nodes.start.hidden = inSession;
    nodes.session.hidden = !inSession;
    nodes.session.classList.toggle("past", reading);
    if (changed) placeFolderBox(inSession);
    if (picked && sidebarMode === "open") sidebarMode = "auto";
    applySidebar();
    if (inSession) session.applyPromptState(); // a box that is still shut cannot take the focus
    if (changed || picked) (!inSession ? $("cwd") : reading ? sn.log : sn.prompt).focus(); // before the request panel, which may take the focus
    session.renderBanners();
    renderList(false); // the list of sessions is always on the page, beside the session or beside the page that says none is open
    if (inSession) session.renderSession();
  }

  // ---- the list of sessions beside the session: where it is, and folding it away ------------------------------------------------

  let shownWhich = null; // the live handle or past id the page last showed
  let pickedAt = null; // when a session was last chosen in the list (performance.now()), until it arrives
  const picking = () => void (pickedAt = performance.now());
  /** A pick that did not happen (refused, or a question asked instead) does not take the cursor when something else arrives later. */
  const pickDone = (r) => {
    if (!r?.ok) pickedAt = null;
  };
  // "auto": shown, unless the window is narrow and a session is open. "open" and "shut": what the button or the key last chose.
  let sidebarMode = "auto";
  const narrow = globalThis.matchMedia?.(NARROW) ?? null;
  narrow?.addEventListener?.("change", () => applySidebar());

  function sidebarShown() {
    if (sidebarMode !== "auto") return sidebarMode === "open";
    return !(narrow?.matches && onSessionScreen);
  }

  function applySidebar() {
    const on = sidebarShown();
    nodes.sidebar.hidden = !on;
    nodes.sidebarToggle.setAttribute("aria-expanded", String(on));
    document.body.dataset.sidebar = on ? "shown" : "folded";
    // Folded, the button says how many other sessions wait on you, kept current by the same refresh; said once, politely.
    const others = on ? 0 : waitingElsewhere(meta, meta?.handle ?? null).length;
    const words = others ? `Sessions: ${others} waiting on you (${FOLD_KEY})` : `Sessions (${FOLD_KEY})`;
    setTextIfChanged(nodes.sidebarToggle, words);
    nodes.sidebarToggle.classList.toggle("waiting", others > 0);
    setTextIfChanged(nodes.railSay, others ? `Sessions: ${others} waiting on you.` : "");
    // In a narrow window the open list lies over the session: if the session shown waits on you, the list says so at its top.
    const covered = on && onSessionScreen && Boolean(narrow?.matches) && Boolean(meta?.handle) && (state?.requests?.length ?? 0) > 0;
    nodes.sideWaiting.hidden = !covered;
    setTextIfChanged(nodes.sideWaiting, covered ? `The session shown is waiting on you, under this list. Close this list: ${FOLD_KEY} or Esc.` : "");
    // With no session and the list folded, the page says how to bring it back rather than pointing at it.
    setTextIfChanged(nodes.startHint, on
      ? "Choose a session in the list, press New session beside one of its projects, or start a session in another folder here."
      : `The list of sessions is folded away: the Sessions button at the left, or ${FOLD_KEY}, brings it back. Or start a session in a folder here.`);
  }

  /** The button and Ctrl+Shift+S. Folding it while the focus is in it puts the focus back on the page, never on nothing. */
  function toggleSidebar() {
    const had = nodes.sidebar.contains(document.activeElement);
    sidebarMode = sidebarShown() ? "shut" : "open";
    applySidebar();
    if (had && nodes.sidebar.hidden) focusMain();
  }

  /** Shows the list (the keys and s that go into it unfold it first). */
  function showSidebar() {
    if (!sidebarShown()) sidebarMode = "open";
    applySidebar();
  }

  /** The focus on the page beside the list: the open session's message box when it takes text, its log otherwise, or the folder box. */
  function focusMain() {
    if (!onSessionScreen) return $("cwd").focus();
    (sn.prompt.disabled || nodes.session.classList.contains("past") ? sn.log : sn.prompt).focus();
  }

  // Where the cursor was on the page beside the list, so that folding the list (Esc in a narrow window) puts it back there.
  let mainFocus = null;
  document.addEventListener("focusin", (e) => {
    if (e.target instanceof HTMLElement && !nodes.sidebar.contains(e.target) && e.target !== nodes.sidebarToggle) mainFocus = e.target;
  });

  /**
   * Esc with the focus in the list: never the session's stop. A row's question is closed (Keep it open); otherwise a narrow window's
   * list is folded and the cursor goes back where it was; otherwise nothing. True when the focus was in the list (the key is the list's).
   */
  function sidebarEscape(e) {
    const t = e.target;
    if (!(t instanceof HTMLElement) || !nodes.sidebar.contains(t)) return false;
    const row = t.closest("[data-key]");
    if (row && confirming.has(row.dataset.key)) {
      confirming.delete(row.dataset.key);
      renderList(true);
      rowNodes.get(row.dataset.key)?.querySelector("button.closebtn")?.focus();
      return true;
    }
    if (narrow?.matches && onSessionScreen && !nodes.sidebar.hidden) {
      sidebarMode = "auto";
      applySidebar();
      const back = mainFocus;
      if (back?.isConnected && !back.disabled && !back.closest("[hidden]")) back.focus();
      else focusMain();
    }
    return true;
  }

  /** The row of the session already shown was chosen: a narrow window folds the list again, and the cursor goes to the session. */
  function backToShown() {
    if (sidebarMode === "open") sidebarMode = "auto";
    applySidebar();
    focusMain();
  }

  /** s: to the list, on the open session's own row (or the row the arrow keys were on). */
  function focusList() {
    showSidebar();
    const here = nodes.groups.querySelector("li.current") ?? rowNodes.get(activeKey) ?? null;
    const link = here?.querySelector("a.open") ?? nodes.groups.querySelector("a.open");
    if (link) link.focus();
    else nodes.filter.focus();
  }

  /** The folder box for a new session: on the page that says no session is open, or in the list while a session is. */
  function placeFolderBox(inSession) {
    const to = inSession ? nodes.sideNew : nodes.startNew;
    if (nodes.startForm.parentNode !== to) to.append(nodes.startForm);
  }

  // ---- the list of sessions ---------------------------------------------------------------------------

  const enc = encodeURIComponent;
  let allRows = []; // every row, made when the lists change
  let allGroups = []; // the rows grouped and ordered, made at the same time
  let listSig = null; // [sessions, past, loading, error, filter text, page] as last drawn
  let listPage = 0; // how many extra pages of rows have been asked for, in rows
  let dataFrom = [null, null];
  let activeKey = null; // the row the arrow keys are on (the only one in the Tab order)
  const rowNodes = new Map(); // key -> li, for the rows drawn
  let currentKey = null; // the row of the session shown beside the list, if it has one
  let openNow = { handle: null, reading: null, phase: null, kind: null };

  /** The session shown beside the list, as its row says it: a live one's phase is read from its own state, which is newer than the list's. */
  function openRow() {
    const handle = meta.handle ?? null;
    const reading = handle ? null : meta.reading ?? null;
    let phase = null;
    let kind = null;
    if (handle && meta.connection === "ended") [phase, kind] = ["Ended", "ended"];
    else if (handle && meta.connection === "live") {
      const waiting = state.requests?.length ?? 0;
      // The header's own words (phaseWords, with how the turn ended), so the row never says Finished beside a header that says Stopped.
      const word = phaseWords(state).word;
      phase = waiting ? `${word} (${waiting} request${waiting === 1 ? "" : "s"} waiting)` : word;
      kind = waiting > 0 ? "waiting" : state.phase;
    }
    openNow = { handle, reading, phase, kind };
    return openNow;
  }
  const confirming = new Map(); // key -> why: rows whose Close is waiting for its second step

  /** The sessions list. Drawn only when its data, the filter or the page changed; never more than PAGE_ROWS rows at a time. */
  function renderList(force) {
    const q = nodes.filter.value;
    const open = openRow();
    const sig = [meta.sessions, meta.past, meta.pastLoading && meta.past === null, meta.pastError, q, listPage, open.handle, open.reading, open.phase, open.kind];
    if (!force && listSig && sig.every((v, i) => v === listSig[i])) return;
    listSig = sig;

    if (dataFrom[0] !== meta.sessions || dataFrom[1] !== meta.past) {
      dataFrom = [meta.sessions, meta.past];
      allRows = sessionRows({ live: meta.sessions ?? [], past: meta.past ?? [] });
      allGroups = groupRows(allRows);
    }
    currentKey = open.handle ? `live:${open.handle}` : open.reading ? allRows.find((r) => r.sessionId === open.reading)?.key ?? null : null;
    const filtered = allGroups.map((g) => ({ ...g, rows: filterRows(g.rows, q) })).filter((g) => g.rows.length);
    const flat = filtered.flatMap((g) => g.rows);
    const page = pageOf(flat, listPage, PAGE_ROWS);
    const keep = new Set(page.rows);
    const shown = filtered.map((g) => ({ ...g, rows: g.rows.filter((r) => keep.has(r)) })).filter((g) => g.rows.length);

    // Whatever in the list has the focus has it again after the list is drawn again: the same control of the same row or project.
    const at = document.activeElement;
    const held = nodes.groups.contains(at) ? controlOf(at) : null;
    const caret = at instanceof HTMLInputElement ? [at.selectionStart, at.selectionEnd, at.selectionDirection] : null;

    rowNodes.clear();
    const frag = document.createDocumentFragment();
    for (const g of shown) frag.append(makeGroup(g));
    nodes.groups.textContent = "";
    nodes.groups.append(frag);
    if (!rowNodes.has(activeKey)) activeKey = page.rows[0]?.key ?? null;
    setActive(activeKey);
    for (const id of inflight) {
      const c = findControl(id);
      if (c) c.disabled = true; // a button whose request is on its way stays pressed
    }
    if (held) {
      const back = findControl(held);
      if (back) {
        back.focus();
        if (back instanceof HTMLInputElement && caret) {
          const [from, to, direction] = caret;
          const end = back.value.length;
          back.setSelectionRange(Math.min(from ?? end, end), Math.min(to ?? end, end), direction ?? "none"); // where the caret was, not the end
        }
      }
    }

    nodes.more.hidden = !page.more;
    if (page.more) nodes.more.textContent = `Show ${Math.min(PAGE_ROWS, page.hidden)} more (${count(page.hidden)} not shown; type in the filter to narrow the list)`;

    const parts = [];
    if (meta.pastLoading && meta.past === null) parts.push("Loading past sessions...");
    if (meta.pastError) parts.push(meta.pastError);
    if (meta.sessions === null && meta.past === null && !meta.pastLoading && !meta.pastError) parts.push("Loading sessions...");
    else if (!allRows.length && !meta.pastLoading) parts.push("No session yet. Start one with the folder box.");
    else if (allRows.length) {
      const where = allGroups.length === 1 ? "1 folder" : `${count(allGroups.length)} folders`;
      parts.push(q.trim() ? `${count(flat.length)} of ${count(allRows.length)} sessions match.` : `${count(allRows.length)} sessions in ${where}.`);
      if (q.trim() && !flat.length) parts.push("Nothing matches; clear the filter to see them all.");
    }
    nodes.listStatus.textContent = parts.join(" ");
  }

  // -- a control of the list, named so that it can be found again in a list drawn afresh: its row's key or its project's folder, and its
  //    kind (the tag and the class it was made with).
  const inflight = new Set(); // controls whose request is on its way
  const scopeOf = (n) => {
    const row = n.closest("[data-key]");
    if (row) return `row:${row.dataset.key}`;
    const sec = n.closest("section.group");
    return sec ? `group:${sec.dataset.group}` : null;
  };
  function controlOf(n) {
    const scope = scopeOf(n);
    const cls = n.className.trim().split(/\s+/)[0];
    return scope && cls ? `${scope}|${n.localName}.${cls}` : null;
  }
  function findControl(id) {
    const [scope, what] = id.split("|");
    let box = null;
    if (scope.startsWith("row:")) box = rowNodes.get(scope.slice(4)) ?? null;
    else box = [...nodes.groups.querySelectorAll("section.group")].find((sec) => `group:${sec.dataset.group}` === scope) ?? null;
    if (!box) return null;
    return box.querySelector(what) ?? (scope.startsWith("row:") ? box.querySelector("a.open") : null);
  }
  /** Marks `node` as busy until `promise` settles (a redraw keeps it disabled meanwhile); `done` runs after. */
  function busyWhile(node, promise) {
    const id = controlOf(node);
    if (id) inflight.add(id);
    node.disabled = true;
    return Promise.resolve(promise).finally(() => {
      if (id) inflight.delete(id);
    });
  }

  function makeGroup(g) {
    const sec = el("section", { class: "group" });
    sec.dataset.group = g.cwd ?? "";
    sec.append(el("h3", { class: "gtitle" }, el("span", { class: "gname", text: g.name }), g.cwd ? el("span", { class: "gpath", text: g.cwd }) : el("span", { class: "gpath", text: "These sessions do not say where they were." })));
    // A new session in this project's folder, with no path typed: the folder is the one its sessions ran in.
    const fresh = g.cwd ? el("button", { type: "button", class: "newhere", tabIndex: -1, text: "New session" }) : null;
    if (fresh) {
      fresh.setAttribute("aria-label", `New session in ${displayName(g.name)}`);
      fresh.title = `Start a new session in ${displayName(g.cwd)}`;
      fresh.addEventListener("click", () => {
        picking();
        Promise.resolve(actions.start(g.cwd)).then(pickDone);
      });
    }
    const latest = g.cwd ? latestInFolder(allRows, g.cwd) : null;
    let b = null;
    if (latest) {
      b = el("button", { type: "button", class: "continue", tabIndex: -1, text: `Continue the latest here: ${shownTitle(latest.title, 50)} (${latest.live && latest.updatedAt === null ? "open now" : agoWords(latest.updatedAt, Date.now())})` });
      b.setAttribute("aria-describedby", "resume-note");
      b.addEventListener("click", () => {
        picking();
        const cwd = g.cwd;
        const again = () => [...nodes.groups.querySelectorAll("section.group")].find((sec) => sec.dataset.group === cwd)?.querySelector("button.continue") ?? null;
        busyWhile(b, session.resumeSession(() => actions.resume(latest.sessionId), latest.sessionId, latest.title, again).then((r) => (pickDone(r), r))).finally(() => {
          const now = again() ?? b;
          now.disabled = false;
        });
      });
    }
    if (fresh || b) sec.append(put(el("p", { class: "gactions" }), fresh, b));
    const ul = el("ul", { class: "srows" });
    for (const r of g.rows) ul.append(makeRow(r));
    sec.append(ul);
    return sec;
  }

  function makeRow(r) {
    const here = r.key === currentKey;
    const li = el("li", { class: `srow${r.live ? " live" : ""}${here ? " current" : ""}` });
    li.dataset.key = r.key;
    rowNodes.set(r.key, li);
    // A past session that another program has open is opened by watching it (F18); one that is not, or that is not known to be, is read.
    const watchIt = !r.live && watchedElsewhere(r);
    // The row's own address is in the theme the page is served from (/t/<name>/?s=..., or /?s=... at /), so opening it in a new tab stays.
    const href = inThisTheme(globalThis.location?.pathname ?? "/", r.live ? `/?s=${enc(r.liveId)}` : watchIt ? `/?w=${enc(r.sessionId)}` : `/?p=${enc(r.sessionId)}`);
    const open = el("a", { class: "open", href, tabIndex: -1, text: shownTitle(r.title, 120) });
    open.title = here ? "This session is the one shown" : r.live ? "Go to this session (the one shown now keeps running)" : watchIt ? "Watch this session: another program has it open, so it cannot be driven from here" : "Read this past session";
    if (here) open.setAttribute("aria-current", "true");
    open.addEventListener("click", (e) => {
      if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      if (here) return void backToShown(); // it is already the one shown: back to it, as a pick that arrived
      picking();
      actions.navigate(href);
    });
    open.addEventListener("focus", () => setActive(r.key));
    const held = r.live ? null : heldWords(r);
    // A live session's phase is words of its own, kept current, so a session that needs you is seen from any other (the open one's from
    // its own state, the others' from the list the store keeps current).
    const status = rowStatus(here && openNow.phase ? { ...r, phase: openNow.phase, phaseKind: openNow.kind, ended: openNow.kind === "ended" } : r, Date.now());
    const phase = status.phase ? el("strong", { class: "rphase", text: status.phase }) : null;
    if (phase && status.kind) phase.dataset.phase = status.kind;
    put(li, open, phase, here ? el("span", { class: "here", text: "Showing" }) : null, status.when ? el("span", { class: "when", text: status.when }) : null, held ? el("span", { class: "held", "data-held": held.kind, text: held.text }) : null); // put() leaves out what is not there: append(null) would write the text "null"

    const acts = el("span", { class: "acts" });
    const edit = renaming.get(r.key);
    if (edit) acts.append(rowRenameForm(r, edit));
    else if (!r.live) {
      const b = el("button", { type: "button", class: "resume", tabIndex: -1, text: watchIt ? "Resume (asks first)" : "Resume", disabled: !r.resume.ok });
      b.setAttribute("aria-label", `Resume: ${shownTitle(r.title, 60)}`);
      b.setAttribute("aria-describedby", "resume-note");
      b.addEventListener("click", () => {
        picking();
        busyWhile(b, session.resumeSession(() => actions.resume(r.sessionId), r.sessionId, r.title, () => rowButton(r.key, "resume")).then((x) => (pickDone(x), x))).finally(() => {
          const now = rowButton(r.key, "resume") ?? b;
          now.disabled = !r.resume.ok;
        });
      });
      acts.append(b);
      if (!r.resume.ok) acts.append(el("span", { class: "why", text: r.resume.why }));
    } else {
      const why = confirming.get(r.key);
      if (why === undefined) {
        const b = el("button", { type: "button", class: "closebtn", tabIndex: -1, text: r.ended ? "Close (it has ended)" : "Close" });
        b.setAttribute("aria-label", `Close: ${shownTitle(r.title, 60)}`);
        b.addEventListener("click", () => {
          afterRowClose(r, busyWhile(b, actions.close(r.liveId, false)));
        });
        acts.append(b);
      } else {
        const yes = el("button", { type: "button", class: "yes", tabIndex: -1, text: "Close it anyway" });
        const no = el("button", { type: "button", class: "keep", tabIndex: -1, text: "Keep it open" });
        yes.addEventListener("click", () => {
          afterRowClose(r, busyWhile(yes, actions.close(r.liveId, true)));
        });
        no.addEventListener("click", () => {
          confirming.delete(r.key);
          renderList(true);
          rowNodes.get(r.key)?.querySelector("button.closebtn")?.focus();
        });
        acts.append(el("span", { class: "confirm", role: "alert" }, el("span", { class: "why", text: why }), yes, no));
      }
    }
    if (!edit) acts.append(...rowActs(r));
    const said = rowSay.get(r.key);
    if (said) acts.append(el("span", { class: "problem rowprob", role: "alert", text: displayName(said) }));
    li.append(acts);
    return li;
  }

  // -- a row's Rename and Fork (F19): the same acts as the session's own header, for any session in the list, open or past.
  //    The server's words are shown in the row, and what was typed is kept.

  const renaming = new Map(); // key -> { text, problem, busy }: rows whose name is being edited
  const rowSay = new Map(); // key -> words: what the server said to a Fork that did not happen
  const rowBusy = new Set(); // keys with a fork on its way
  const rowButton = (key, cls) => rowNodes.get(key)?.querySelector(`button.${cls}`) ?? null;

  /** Rename and Fork for a row. A session that has not had its first message has no id to fork, and says so. */
  function rowActs(r) {
    const name = shownTitle(r.title, 60);
    const rename = el("button", { type: "button", class: "renamebtn", tabIndex: -1, text: "Rename" });
    rename.setAttribute("aria-label", `Rename: ${name}`);
    rename.addEventListener("click", () => {
      renaming.set(r.key, { text: r.title === "(no title)" ? "" : r.title, problem: "" });
      rowSay.delete(r.key);
      renderList(true);
      const input = rowNodes.get(r.key)?.querySelector("input.rowname");
      input?.focus();
      input?.select();
    });
    const fork = el("button", { type: "button", class: "forkbtn", tabIndex: -1, text: "Fork", disabled: !r.sessionId || rowBusy.has(r.key) });
    fork.setAttribute("aria-label", `Fork: ${name}. This makes a new session; this one is kept.`);
    fork.addEventListener("click", async () => {
      if (rowBusy.has(r.key)) return;
      rowBusy.add(r.key);
      fork.disabled = true;
      rowSay.delete(r.key);
      picking();
      const res = await actions.fork({ sessionId: r.sessionId });
      rowBusy.delete(r.key);
      pickDone(res);
      if (res.ok) return; // the page has moved to the new session
      rowSay.set(r.key, res.error);
      renderList(true);
      rowButton(r.key, "forkbtn")?.focus();
    });
    return [rename, fork, r.sessionId ? null : el("span", { class: "why", text: "A fork needs its first message." })].filter(Boolean);
  }

  /** The row while its name is edited: the field, Save, Cancel, and what the server said, if it refused. */
  function rowRenameForm(r, edit) {
    const form = el("form", { class: "rowrename" });
    const input = el("input", { type: "text", class: "rowname", autocomplete: "off", spellcheck: false, value: edit.text, "aria-label": `New name for: ${shownTitle(r.title, 60)}` });
    const save = el("button", { type: "submit", class: "rowsave", tabIndex: -1, text: "Save name", disabled: Boolean(edit.busy) });
    const cancel = el("button", { type: "button", class: "rowcancel", tabIndex: -1, text: "Cancel" });
    const close = () => {
      renaming.delete(r.key);
      renderList(true);
      rowButton(r.key, "renamebtn")?.focus();
    };
    input.addEventListener("input", () => void (edit.text = input.value));
    form.addEventListener("keydown", (e) => {
      // Escape anywhere in the row's form (the field, Save or Cancel) closes it and nothing else: the page's Esc is for stopping a turn.
      if (!closesForm(e)) return;
      e.preventDefault();
      close();
    });
    cancel.addEventListener("click", close);
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (edit.busy) return;
      edit.busy = true;
      save.disabled = true;
      const res = await actions.rename(input.value, { liveId: r.liveId ?? undefined, sessionId: r.sessionId ?? undefined });
      edit.busy = false;
      if (res.ok) return close();
      edit.text = input.value; // what was typed stays, whatever the list did meanwhile
      edit.problem = res.error;
      renderList(true);
      rowNodes.get(r.key)?.querySelector("input.rowname")?.focus();
    });
    form.append(input, save, cancel);
    if (edit.problem) {
      input.setAttribute("aria-invalid", "true");
      form.append(el("span", { class: "problem rowprob", role: "alert", text: displayName(edit.problem) }));
    }
    return form;
  }

  /** A row's Close was pressed: either it is done (the list refreshes itself), or it needs its second step. */
  async function afterRowClose(row, promise) {
    const at = [...nodes.groups.querySelectorAll("a.open")].findIndex((a) => rowNodes.get(row.key)?.contains(a));
    const r = await promise;
    if (r.confirm) {
      confirming.set(row.key, r.confirm);
      renderList(true);
      rowNodes.get(row.key)?.querySelector("button.keep")?.focus();
    } else {
      confirming.delete(row.key);
      renderList(true);
      // The row that was closed may be gone, and the focus with it: put it on the row that took its place.
      const lost = !document.activeElement || document.activeElement === document.body || !document.activeElement.isConnected;
      if (lost) {
        const now = [...nodes.groups.querySelectorAll("a.open")];
        (now[Math.min(Math.max(at, 0), now.length - 1)] ?? nodes.filter).focus();
      }
    }
  }


  /** Only the active row is in the Tab order: Tab goes from it to its buttons, and past the rest. */
  function setActive(key) {
    const tab = (li, on) => {
      if (!li) return;
      li.classList.toggle("active", on);
      for (const n of li.querySelectorAll("a.open, button")) n.tabIndex = on ? 0 : -1;
      for (const n of li.closest(".group")?.querySelectorAll("button.continue, button.newhere") ?? []) n.tabIndex = on ? 0 : -1;
    };
    if (activeKey !== key) tab(rowNodes.get(activeKey), false);
    activeKey = key;
    tab(rowNodes.get(key), true);
  }

  /** A key on the sessions list (see sessions.js listKey). True when it was ours. */
  function listKeyed(e, inField) {
    const t = e.target;
    const onRow = t instanceof HTMLElement && t.classList.contains("open") && nodes.groups.contains(t);
    const command = listKey(e, { inField, onRow, isFilter: t === nodes.filter, filterHasText: nodes.filter.value.length > 0,
      emptyFolder: t === $("cwd") && $("cwd").value === "" });
    if (!command) return false;
    if (onSessionScreen) {
      // Beside a session the list's keys are the list's only while the focus is in it; elsewhere they are the session's (/ is the
      // message box, the arrows scroll). Ctrl+/ is the one chord that reaches the filter from anywhere.
      const chord = command === "filter" && e.ctrlKey;
      if (!chord && !(t instanceof HTMLElement && nodes.sidebar.contains(t))) return false;
      // n in the list is always the folder box: y and n never answer from the list (it counts as a typing place).
    }
    showSidebar();
    const links = () => [...nodes.groups.querySelectorAll("a.open")];
    const go = (link) => link?.focus();
    const at = links().indexOf(t);
    switch (command) {
      case "filter":
        nodes.filter.focus();
        nodes.filter.select();
        break;
      case "new":
        $("cwd").focus();
        break;
      case "clear":
        nodes.filter.value = "";
        listPage = 0;
        renderList(true);
        break;
      case "list":
        // From the filter (Down or Enter), always the first row: a predictable place to start. From elsewhere, the row the keys were on.
        go(t === nodes.filter ? links()[0] : rowNodes.get(activeKey)?.querySelector("a.open") ?? links()[0]);
        break;
      case "next":
        go(links()[Math.min(at + 1, links().length - 1)]);
        break;
      case "prev":
        if (at <= 0) nodes.filter.focus();
        else go(links()[at - 1]);
        break;
      case "first":
        go(links()[0]);
        break;
      case "last":
        go(links().at(-1));
        break;
      case "open":
        t.click();
        break;
    }
    return true;
  }

  return {
    ...session,
    update,
    /** A key on the sessions list (/, n, arrows, j, k, Enter); true when it was one of those. */
    listKey: listKeyed,
    /** Esc with the focus in the list: the list's own (see sidebarEscape), never the session's stop. True when it was the list's. */
    sidebarEscape,
    /** Ctrl+Shift+S, from anywhere: folds the list of sessions away or brings it back. True when it was that key. */
    sidebarKey(e) {
      if (foldKey(e) !== "fold") return false;
      toggleSidebar();
      return true;
    },
    focusStart: () => $("cwd").focus(),
    controls: { ...sn, ...nodes },
  };
}
