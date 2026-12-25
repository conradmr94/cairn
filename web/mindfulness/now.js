// Mindfulness: being in it. Under the line, in words and at all times: what the agent is doing, or how it stands. In the head: the project's name, which
// is the way out, and the one thing you are here to do, which is yours alone. Also the title of the window. When the session runs on something other
// than what was chosen, that is said over the line until it is put away. The elements are place.js's and index.html's; the look is now.css.
import { setTextIfChanged, displayName } from "../kit/composer.js";
import { shownTitle } from "../kit/acts.js";
import { phaseWords } from "../kit/phase.js";
import { folderName } from "../kit/portfolio.js";
import { runsOn } from "../kit/status.js";
import { watchView } from "../kit/watch.js";
import { doingExactly, doingWords } from "../kit/plain.js";
import { behindWords, runningBehind, standsOf } from "../kit/stands.js";
import { TO_REQUEST_CHORD } from "../kit/request.js";
import { projectName } from "./common.js";
import { LINE_MAX } from "./lines.js";

const STANDS = { waiting: "It needs an answer from you.", finished: "It has finished.", stopped: "You stopped it.", failed: "It was stopped by an error.", new: "", closed: "This session has ended." };

/**
 * @param {import("./view.js").Page} page
 * @param {ReturnType<import("./place.js").placeSession>} own what place.js made
 */
export function createNow(page, own) {
  const $ = (id) => document.getElementById(id);
  const hereName = $("here-name");
  const hereTitle = $("here-title");
  const hereOne = $("here-one");
  const { sn, session } = page;
  hereOne.maxLength = LINE_MAX;

  // It does not run here any more: the way back to it stands beside the words that say so.
  const resume = own.nowResume;
  const over = () => (["gone", "ended"].includes(page.meta?.connection) ? page.state?.id ?? page.box.idOf(page.which) : null);
  resume.addEventListener("click", async () => {
    const id = over();
    if (!id || resume.disabled) return;
    resume.disabled = true;
    page.arrive.picking();
    await session.resumeSession(() => page.actions.resume(id), id, page.state?.title ?? "", () => resume);
    resume.disabled = false;
  });

  let againUntil = 0; // an Esc closed something, and the next came too soon after it to be about the turn: until then that is said
  let warnHidden = null; // the warning put away, with the session it was about
  own.runsWarnHide.addEventListener("click", () => {
    warnHidden = `${page.which} ${runsOn(page.state)?.differs}`;
    renderNow();
    page.box.focusWork();
  });
  hereOne.addEventListener("input", () => page.lines.setHere(page.here(), hereOne.value));
  hereOne.addEventListener("blur", () => {
    page.lines.flush();
    renderWhere();
  });
  hereOne.addEventListener("keydown", (e) => {
    if ((e.key !== "Enter" && e.key !== "Escape") || e.isComposing) return;
    e.preventDefault();
    e.stopPropagation();
    page.box.focusWork();
  });

  function renderNow() {
    const { state, meta } = page;
    const stands = standsOf(state);
    const working = Boolean(meta.handle) && stands === "working" && session.turnActive();
    const stopping = working && /stopping/i.test(sn.stop.textContent);
    const again = working && !stopping && performance.now() < againUntil;
    const conn = sn.conn.hidden || meta.reading ? "" : sn.conn.textContent;
    setTextIfChanged(own.nowSay, conn || (meta.reading ? (watchView(state, meta) ? "Another program runs this session. You can only watch it here." : "A past session. Nothing runs in it.") : again ? "Esc again stops it." : working ? "" : !state.cwd ? "" : `${STANDS[stands]} ${["finished", "stopped", "failed"].includes(stands) ? behindWords(runningBehind(state)) : ""}`.trim()));
    resume.hidden = meta.reading || !over();
    setTextIfChanged(own.nowWords, conn || !working ? "" : stopping ? "It is stopping." : doingWords(state));
    const exact = conn || !working || stopping ? "" : doingExactly(state);
    setTextIfChanged(own.nowExact, exact);
    own.nowExact.title = exact;
    // The way to the request from a box, where its letters are letters; the stylesheet shows it while the cursor is not on the request.
    const asks = Boolean(meta.handle) && stands === "waiting" && !conn;
    setTextIfChanged(own.nowHint, asks ? `${TO_REQUEST_CHORD} to answer` : working && !stopping && !conn && !again ? (state.queue?.length ? "Esc stops it; what is queued is read next" : "Esc stops it") : "");
    const runs = runsOn(state);
    const differs = runs?.differs ?? null;
    own.runsWarn.hidden = !differs || `${page.which} ${differs}` === warnHidden;
    setTextIfChanged(own.runsWarnWords, own.runsWarn.hidden ? "" : `${runs.words} ${differs}`);
  }

  function renderWhere() {
    const { state, meta, seen } = page;
    const cwd = state.cwd ?? seen?.cwd ?? null;
    setTextIfChanged(hereName, displayName(folderName(cwd)));
    setTextIfChanged(hereTitle, state.title ? shownTitle(state.title, 80) : meta.reading ? "A past session" : "A new session");
    hereName.title = [cwd, "Leave (s). Nothing in it changes."].filter(Boolean).join("\n");
    if (document.activeElement === hereOne) return; // it is being written
    const line = page.lines.here(page.here());
    if (hereOne.value !== line) hereOne.value = line;
    hereOne.title = line;
  }

  return {
    /** With every render inside a project. */
    render() {
      renderNow();
      renderWhere();
    },
    /** An Esc stopped nothing, because the one before it closed something: that the next one does is said, for as long as it takes to read. */
    escapeAgain() {
      againUntil = performance.now() + 4000;
      renderNow();
      setTimeout(renderNow, 4050);
    },
    /** The cursor in the one thing, with what is there chosen, so that writing replaces it. */
    editHere() {
      hereOne.focus();
      hereOne.select?.();
    },
    /** The window's title, at once with every change (a window in the background draws nothing else in time). */
    title() {
      const { state, meta, seen } = page;
      if (!meta?.handle && !meta?.reading) return void (document.title = "Undivided");
      const word = meta.reading ? (watchView(state, meta) ? "Watching" : "Past session") : meta.connection === "gone" ? "Not running" : phaseWords(state).word;
      document.title = `${word} - ${projectName(state.cwd ?? seen?.cwd ?? page.arrive.goingTo)} - Undivided`;
    },
  };
}
