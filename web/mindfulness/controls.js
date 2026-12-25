// Mindfulness: the session's controls, in a sheet one step away: the kit's bar (mode, model, effort, rename, fork, stop, close), this
// project's sessions, the look and the keys. On the page it is called More. The sheet is a step aside, not a place that stays over the work: it
// closes when the cursor goes elsewhere. place.js puts the kit's parts in it; settings.js the look; its own look is controls.css.
import { el, put } from "../kit/dom.js";
import { setTextIfChanged } from "../kit/composer.js";
import { shownTitle } from "../kit/acts.js";
import { projects, agoWords } from "../kit/portfolio.js";
import { claudeAiWords } from "../kit/claude-ai.js";
import { hrefOf } from "./words.js";
import { plainClick } from "./common.js";

// Where each of them stands, in a word or two beside its name.
const STANDS = { waiting: "needs an answer", working: "working", finished: "finished", stopped: "stopped", failed: "stopped by an error", new: "nothing asked yet" };
const HERE_SHOWN = 8; // sessions of this project listed among the controls before "Show all"

/** @param {import("./view.js").Page} page */
export function createControls(page) {
  const $ = (id) => document.getElementById(id);
  const trayToggle = $("tray-toggle");
  const trayHead = $("tray-head");
  const trayNote = $("tray-note");
  const hereSessions = $("here-sessions");
  const hereAllButton = $("here-all");
  const newHere = $("new-here");
  const { tray } = page.nodes;

  trayToggle.addEventListener("click", () => (tray.hidden ? openTray(true) : closeTray(true)));
  $("tray-close").addEventListener("click", () => closeTray(true));
  newHere.addEventListener("click", () => {
    if (!page.state?.cwd) return;
    page.arrive.picking();
    closeTray(false);
    Promise.resolve(page.actions.start(page.state.cwd)).then(page.arrive.pickDone);
  });
  hereAllButton.addEventListener("click", () => {
    hereAll = true;
    hereSig = null;
    renderHere();
    hereSessions.querySelectorAll("a")[HERE_SHOWN]?.focus();
  });
  // The sheet of controls closes when the cursor goes elsewhere (Rename, a session chosen, Ctrl+. to a request): it is a step
  // aside, not a place that stays over the work. Not on the way back to a request it lies over: closed as that is pressed, it would move the request
  // under the pointer.
  document.addEventListener("focusin", (e) => {
    const t = e.target;
    if (!tray.hidden && t instanceof HTMLElement && !tray.contains(t) && t !== trayToggle && t !== document.body && !(page.answer.covered && t.classList.contains("readback"))) closeTray(false);
  });

  function openTray(focusIn) {
    page.panels.close(false);
    tray.hidden = false;
    trayToggle.setAttribute("aria-expanded", "true");
    renderTray();
    page.programs.opened();
    page.answer.place(); // in a narrow window a request that waits stands aside for it
    page.lightChanged();
    if (focusIn) trayHead.focus();
  }
  function closeTray(back) {
    if (tray.hidden) return;
    const had = tray.contains(document.activeElement);
    tray.hidden = true;
    trayToggle.setAttribute("aria-expanded", "false");
    page.answer.place();
    page.lightChanged();
    if (back && had) trayToggle.focus();
  }

  function renderTray() {
    const { state, meta } = page;
    if (tray.hidden || !state || !meta) return;
    const waits = Boolean(meta.handle) && (state.requests?.length ?? 0) > 0;
    trayNote.hidden = !waits;
    setTextIfChanged(trayNote, waits ? "This session needs an answer from you. Esc closes this; Ctrl+. goes to the request." : "");
    renderHere();
  }

  let hereSig = null;
  let hereAll = false;
  /** This project's sessions, among the controls: each one gone to (live) or read (past); the one shown is marked. */
  function renderHere() {
    const { state, meta } = page;
    const cwd = state?.cwd ?? null;
    const onClaudeAi = Boolean(meta.handle) && claudeAiWords(state).on; // of the one shown its own state knows it sooner than the list
    const sig = [meta.sessions, meta.past, cwd, meta.handle, meta.reading, hereAll, onClaudeAi];
    if (hereSig && sig.every((v, i) => v === hereSig[i])) return;
    hereSig = sig;
    const mine = cwd ? projects({ live: meta.sessions ?? [], past: meta.past ?? [] }).find((p) => p.cwd === cwd) : null;
    const rows = mine?.sessions ?? [];
    const shown = hereAll ? rows : rows.slice(0, HERE_SHOWN);
    const at = document.activeElement;
    const heldHref = hereSessions.contains(at) ? at.getAttribute("href") : null;
    hereSessions.textContent = "";
    const now = Date.now();
    for (const r of shown) {
      const href = hrefOf(r);
      const current = (r.live && r.liveId === meta.handle) || (!r.live && r.sessionId === meta.reading);
      const a = el("a", { href, dir: "auto", text: shownTitle(r.title, 80) });
      if (current) a.setAttribute("aria-current", "page");
      a.addEventListener("click", (e) => {
        if (!plainClick(e)) return;
        e.preventDefault();
        closeTray(false);
        if (current) return void page.box.focusWork();
        page.arrive.picking(r.live && r.stands === "waiting");
        page.actions.navigate(href);
      });
      const when = r.live && !r.ended ? STANDS[r.stands] ?? "open" : r.updatedAt !== null ? `last active ${agoWords(r.updatedAt, now)}` : "";
      hereSessions.append(put(el("li", { class: current ? "current" : "" }), a, when ? el("span", { class: r.stands === "waiting" && r.live ? "when needs" : "when", text: when }) : null, (current ? onClaudeAi : r.claudeAi) ? el("span", { class: "when", text: "on claude.ai too" }) : null));
    }
    if (!rows.length) hereSessions.append(el("li", { class: "when", text: "No other session is recorded for this folder yet." }));
    hereAllButton.hidden = hereAll || rows.length <= HERE_SHOWN;
    hereAllButton.textContent = `Show all ${rows.length} sessions`;
    newHere.disabled = !cwd;
    if (heldHref) [...hereSessions.querySelectorAll("a")].find((a) => a.getAttribute("href") === heldHref)?.focus();
  }

  return {
    /** Opens the sheet (`focusIn`: with the cursor in it). A panel beside the conversation closes: one of the two is open at a time. */
    open: openTray,
    /** Closes it. `back`: the cursor, if it was in there, goes to the button that opened it. */
    close: closeTray,
    /** With every render inside a project (nothing is done while it is closed). */
    render: renderTray,
    get isOpen() {
      return !tray.hidden;
    },
  };
}
