// Mindfulness: arriving. Going into a project is your own move, and changes nothing in it. This remembers what was chosen until it is there: which
// folder, and whether you go to answer a request, so that the cursor lands in the right place. And after four hours or more away it stands in the
// doorway for a moment: the line you left yourself, when you were here, the request that set the work going, and how it ended. Enter begins; "Only
// read the conversation" starts nothing. Nothing is shown when something waits for you or is at work there: then the work itself is what you came for. Nor when you
// have begun to type or have already been reading it: the doorway comes before the room, or not at all.
import { watchView } from "../kit/watch.js";
import { beganAt, sinceAt, standsOf } from "../kit/stands.js";
import { askedFor, endedWith, whenWords } from "./words.js";
import { oneLineOf } from "./lines.js";
import { projectName } from "./common.js";

const PICK_MS = 10_000; // a session chosen here takes the cursor to its message box when it arrives within this long
export const AWAY_MS = 4 * 60 * 60_000; // away this long, a project is arrived in
const READING_MS = 1000; // its conversation has been on the page this long: you are in it

const ENDED = { finished: "The agent's last words", stopped: "You stopped it. The agent's last words", failed: "An error stopped it. The agent's last words", closed: "The agent's last words" };

/** @param {import("./view.js").Page} page */
export function createArrive(page) {
  const { sn } = page;
  let pickedAt = null; // when a session was chosen here (performance.now()), until it arrives
  // Gone to because a request waits there (the word in the head, a project that needs an answer): the cursor lands in the conversation, not the
  // message box, so the kit's request takes it when it is drawn. Nothing is answered by arriving.
  let toRequest = false;
  let goingTo = null; // the folder of the project chosen, until its session's own state says where it is
  let due = null; // the session just gone to, until it is known whether to stand in the doorway or go straight in
  let seenAt = null; // since when its conversation has been there to read
  let taken = null; // { cwd, next? }: the next session is the one just arrived in, picked up: it was arrived in already

  // Whatever is being written there, wherever the cursor is: from then on nothing is put in front of it.
  page.nodes.sessionScreen.addEventListener("input", () => void (due = null), true);

  const picking = (forRequest = false) => {
    pickedAt = performance.now();
    toRequest = forRequest;
  };

  /** With every render inside a project, before the kit draws it: until the session's own words are here, nothing is decided. */
  function maybe() {
    const { state, meta, lines, moments } = page;
    if (moments.kind === "arrive" && ["waiting", "working"].includes(standsOf(state)) && !meta.reading) return moments.close(standsOf(state) === "working"); // something began while you stood there
    if (due === null || due !== page.which || !state.cwd) return;
    if (!lines.known) {
      seenAt ??= Date.now();
      if (Date.now() - seenAt > READING_MS) due = null;
      return;
    }
    if (!(state.items?.length > 0)) {
      if (!meta.reading && meta.connection === "live") due = null; // nothing was said in it: there is nothing to come back to
      return;
    }
    due = null;
    const stands = standsOf(state);
    // When you were here: when you last left it, or when you last asked for something. Not when the agent was done, which may have been in the night.
    const here = Math.max(beganAt(state) ?? 0, lines.lastHere(state.cwd) ?? 0);
    const last = here || (sinceAt(state) ?? 0);
    if (stands === "waiting" || stands === "working" || !last || Date.now() - last < AWAY_MS || watchView(state, meta)) return;
    const next = lines.next(state.cwd);
    const asked = askedFor(state);
    const said = endedWith(state);
    if (!next && !asked) return;
    const reading = Boolean(meta.reading);
    const begin = (text) => {
      const one = oneLineOf(text) || next;
      if (one) lines.setHere(page.here(), one);
      const begun = next && one === next; // begun with; another line leaves this one for next time
      page.moments.close();
      if (!reading || sn.resume.disabled) return void (begun && lines.setNext(state.cwd, ""));
      taken = { cwd: state.cwd, next: begun ? next : null }; // the line goes once it has begun: it may not, when something is asked first
      picking();
      sn.resume.click(); // the kit's own Resume: a session that another program holds is asked about first
    };
    page.moments.show({
      kind: "arrive",
      say: next || `Back in ${projectName(state.cwd)}.`,
      mine: Boolean(next),
      lead: `${next ? `${projectName(state.cwd)}. ` : ""}${here ? "You were last here" : "Nothing has happened here since"} ${whenWords(last)}.`,
      lines: [asked ? { label: "You had asked", text: asked } : null, said ? { label: ENDED[stands] ?? ENDED.closed, text: said } : null].filter(Boolean),
      write: { label: "The one thing you are here to do", placeholder: next ? "Begin with this line, or write another" : "What is the one thing now?" },
      press: "Begin",
      under: lines.where(),
      buttons: [{ text: "Only read the conversation", title: "The conversation as it is. Nothing starts. (Esc)", run: () => page.moments.close() }],
      enter: begin,
      escape: () => page.moments.close(),
    });
  }

  return {
    /** A session has been chosen, or one is being started; `pickDone(r)` with the answer, which forgets it when it failed. */
    picking,
    pickDone(r) {
      if (r?.ok) return;
      pickedAt = null;
      taken = null;
    },
    /** Into a session, by its address. `forRequest`: to answer what waits there. */
    goIn(href, cwd, forRequest = false) {
      picking(forRequest);
      goingTo = cwd ?? null;
      page.actions.navigate(href);
    },
    /** The folder being gone to, until the session there has come; `headFor(cwd)` sets it, with nothing else. */
    get goingTo() {
      return goingTo;
    },
    headFor(cwd) {
      goingTo = cwd ?? null;
    },
    /** A session has come: whether it was chosen here a moment ago, and whether for its request. Asked once, for each. */
    landed(cwd = null) {
      const { lines } = page;
      const picked = pickedAt !== null && performance.now() - pickedAt < PICK_MS;
      const said = { picked, forRequest: toRequest };
      const here = taken && (cwd === null || cwd === taken.cwd);
      if (here && taken.next && lines.next(taken.cwd) === taken.next) lines.setNext(taken.cwd, "");
      due = here ? null : page.which;
      seenAt = null;
      taken = null;
      pickedAt = null;
      toRequest = false;
      return said;
    },
    render: maybe,
  };
}
