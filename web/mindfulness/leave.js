// Mindfulness: leaving. The way out of a project and back in. The session is let go, not stopped or closed: it goes on, or waits, without you. On the
// way out there is one page: that you are leaving, where it stands, and one line for next time if you want to leave one. It is passed by after under
// a minute in which nothing was asked, by Ctrl+Shift+S, and by the setting "Go straight through". What was just left is one line on the overview.
import { doingWords } from "../kit/plain.js";
import { beganAt, runningBehind, standsOf, standsWords } from "../kit/stands.js";
import { askedFor, rootOf } from "./words.js";
import { keptChoice, projectName } from "./common.js";
import { isUnheard } from "./wait.js";
import { watchView } from "../kit/watch.js";

const BRIEF_MS = 60_000;
/** The setting: a page on the way out, or none. The first is the default. */
export const PAUSES = keptChoice("undivided.pauses", ["pause", "through"]);

/** @param {import("./view.js").Page} page */
export function createLeave(page) {
  const { actions } = page;
  let left = null; // the session just left, for the way back in, for as long as the page is open; `read`: the list has been read again since
  let cameAt = 0; // when the session shown was gone into

  document.getElementById("to-overview").addEventListener("click", () => open());

  /** Out to the overview, at once: the session is let go, not stopped or closed. */
  function comeOut() {
    if (document.body.dataset.screen !== "session") return;
    page.arrive.headFor(null);
    page.lines.flush();
    actions.navigate("/");
  }

  /** Whether the way out is worth a word: not after a glance, and not when it was asked not to be. */
  function brief() {
    const { state } = page;
    if (!state?.cwd || PAUSES.read() === "through") return true;
    return Date.now() - cameAt < BRIEF_MS && !((beganAt(state) ?? 0) >= cameAt);
  }

  function words() {
    const { state, meta } = page;
    const stands = standsOf(state);
    const s = standsWords(stands, runningBehind(state));
    const asked = askedFor(state);
    if (meta.reading) return { lead: watchView(state, meta) ? "Another program runs this session, and goes on with it." : "This is a past session. Nothing is running in it.", lines: asked ? [{ label: "You had asked", text: asked }] : [] };
    if (isUnheard(meta)) return { lead: "Undivided is not answering, so where it stands is not known.", lines: asked ? [{ label: "You asked", text: asked }] : [] };
    const there = state.claudeAi?.stands === "connected" ? " It is on claude.ai, and you can go on there." : "";
    return { lead: `${stands === "working" ? doingWords(state).replace(/^It /, "The agent ").replace(/\.$/, ", and goes on without you.") : `${s.say} ${s.still}`}${there}`, lines: asked ? [{ label: "You asked", text: asked }] : [] };
  }

  function open() {
    if (document.body.dataset.screen !== "session") return;
    const { lines, moments, state } = page;
    if (moments.kind === "leave") return moments.close();
    if (brief()) return comeOut();
    const here = lines.here(page.here());
    const write = document.getElementById("moment-write");
    const carry = here && here !== lines.next(state.cwd) ? {
      text: `Carry over: ${here}`, title: "The line you came with, for next time too",
      run() {
        write.value = here;
        write.focus();
      },
    } : null;
    const go = (text) => {
      lines.setNext(state.cwd, text);
      comeOut();
    };
    moments.show({
      kind: "leave",
      say: `Leaving ${projectName(state.cwd)}.`,
      ...words(),
      write: { label: "A line for next time", placeholder: "A line for next time", value: lines.next(state.cwd) },
      press: "Leave",
      under: lines.where(),
      buttons: [{ text: "Stay", title: "Esc", run: () => moments.close() }, carry],
      enter: go,
      escape: () => moments.close(),
    });
  }

  /** The address of the session just left. One closed since is its past session, to read or resume; null when nothing of it was kept. */
  function wayBack() {
    if (!left) return null;
    const { meta } = page;
    if (left.past || meta.sessions === null || (!left.read && meta.sessions === left.then) || meta.sessions.some((s) => s.id === left.which)) return left.href;
    const kept = (meta.past ?? []).find((p) => p.sessionId === left.sessionId);
    return kept ? `/?p=${encodeURIComponent(kept.sessionId)}` : null;
  }

  return {
    /** The way out, with its page when there is a reason for one. */
    open,
    comeOut,
    /** Ctrl+Shift+S: straight out, or from the overview back in to the session just left (none left: nothing). */
    toggleOut() {
      if (document.body.dataset.screen === "session") return comeOut();
      const to = wayBack();
      if (to) page.arrive.goIn(to, left.cwd);
    },
    /** A session has come in place of another screen or session. */
    came() {
      cameAt = Date.now();
    },
    /** The overview has come in place of a session: `seen` is that session, as last drawn (view.js). */
    hasLeft(seen) {
      const out = (left = { ...seen, then: page.meta.sessions, read: false });
      page.lines.visit(seen.cwd);
      // The list on the page may be older than what you saw as you left. A read that another one overtakes is dropped by the store, and one can fail.
      (async () => {
        for (let i = 0; i < 3 && !out.read && out === left; i++) out.read = (await actions.readSessions?.()) === true;
      })();
    },
    /** While it shows: where the work stands may change under it. */
    render() {
      if (page.moments.kind === "leave") page.moments.update(words());
    },
    /** The session just left, or null. The same object until another one is left. */
    get last() {
      return left;
    },
    /** What the overview says of it, until the list says more: "You have left harbor-map. It is still working." "" when none was left. */
    said() {
      if (!left?.cwd) return "";
      const row = left.past ? null : (page.meta.sessions ?? []).find((s) => s.id === left.which);
      const old = !left.read && page.meta.sessions === left.then;
      const stands = left.past ? null : old ? left.stands : row ? standsOf(row) : left.read ? "closed" : left.stands;
      return `You have left ${projectName(left.cwd)}.${stands && stands !== "waiting" ? ` ${standsWords(stands).say}` : ""}`;
    },
    keyOf: () => (left ? rootOf(left.cwd ?? null) ?? "" : null),
  };
}
