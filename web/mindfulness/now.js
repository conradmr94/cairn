// Mindfulness: being in it, and waiting. What the agent is doing now, in words, at all times (R1): the line above the message box, the
// word and the dot in the head, the title of the window; and where you are (the project, the session). The words are the kit's own, from
// its bar in the sheet of controls. When the session runs on something other than what was chosen, that is said here too, until it is put
// away. The line's elements are made by place.js; its look is now.css.
import { setTextIfChanged, displayName } from "../kit/composer.js";
import { shownTitle } from "../kit/acts.js";
import { phaseWords } from "../kit/phase.js";
import { folderName } from "../kit/portfolio.js";
import { runsOn } from "../kit/status.js";
import { watchView } from "../kit/watch.js";

/**
 * @param {import("./view.js").Page} page
 * @param {{ nowline: HTMLElement, nowPhase: HTMLElement, nowWords: HTMLElement, nowHint: HTMLElement, runsWarn: HTMLElement,
 *   runsWarnWords: HTMLElement, runsWarnHide: HTMLElement }} own what place.js made
 */
export function createNow(page, own) {
  const $ = (id) => document.getElementById(id);
  const hereName = $("here-name");
  const hereTitle = $("here-title");
  const hereState = $("here-state");
  const hereWord = $("here-word");
  const { sn, session } = page;

  let warnHidden = null; // the warning put away, with the session it was about
  own.runsWarnHide.addEventListener("click", () => {
    warnHidden = `${page.which} ${runsOn(page.state)?.differs}`;
    renderNow();
    (sn.prompt.disabled ? sn.log : sn.prompt).focus();
  });

  /** R1: the kit's phase and its detail, said above the message box, in full. */
  function renderNow() {
    const { state, meta } = page;
    setTextIfChanged(own.nowPhase, sn.phase.textContent);
    const detail = sn.now.textContent;
    const conn = sn.conn.hidden || meta.reading ? "" : sn.conn.textContent; // a past session says so once, in its own bar
    const runs = runsOn(state);
    const differs = runs?.differs ?? null;
    const key = differs && `${page.which} ${differs}`;
    own.runsWarn.hidden = !differs || key === warnHidden; // what a session runs on, when it is not what was chosen
    setTextIfChanged(own.runsWarnWords, own.runsWarn.hidden ? "" : `${runs.words} ${differs}`);
    setTextIfChanged(own.nowWords, [detail, conn].filter(Boolean).join(" "));
    setTextIfChanged(own.nowHint, session.turnActive() ? "Esc stops the turn" : "");
    const phase = sn.phase.dataset.phase ?? "";
    own.nowline.dataset.phase = phase;
    hereState.dataset.phase = phase;
    setTextIfChanged(hereWord, sn.phase.textContent);
  }

  /** The head: the project's name and the session's. */
  function renderWhere() {
    const { state, meta, seen } = page;
    const name = displayName(folderName(state.cwd ?? seen?.cwd ?? null));
    setTextIfChanged(hereName, name);
    setTextIfChanged(hereTitle, state.title ? shownTitle(state.title, 80) : meta.reading ? "A past session" : "A new session");
    hereName.title = state.cwd ?? "";
    hereTitle.title = state.title ?? "";
  }

  return {
    /** With every render inside a project. */
    render() {
      renderNow();
      renderWhere();
    },
    /** The window's title, at once with every change (a window in the background draws nothing else in time). */
    title() {
      const { state, meta, seen } = page;
      if (!meta?.handle && !meta?.reading) return void (document.title = "Undivided");
      const word = meta.reading ? (watchView(state, meta) ? "Watching" : "Past session") : meta.connection === "gone" ? "Not running" : phaseWords(state).word;
      document.title = `${word} - ${shownTitle(folderName(state.cwd ?? seen?.cwd ?? page.arrive.goingTo), 40)} - Undivided`;
    },
  };
}
