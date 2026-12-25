// Mindfulness: waiting. One key, and there is only one sentence, your own line, and the light, until the work needs you or is done: then it comes
// back by itself. It never answers, stops or sends anything, and leaving it changes nothing. The sentence is what the agent is doing (the kit's
// plain.js), and is held for a few seconds so that it can be read; a screen reader is told only what is new under the line, not every step. When
// Undivided itself no longer answers it says that, and nothing of the agent: a page that is looked at to know how things stand must not guess.
import { doingWords } from "../kit/plain.js";
import { displayName } from "../kit/composer.js";
import { oneLine } from "../kit/format.js";
import { waitingElsewhere } from "../kit/portfolio.js";
import { beganAt } from "../kit/stands.js";
import { namesOf, rootOf, spanWords } from "./words.js";
import { projectName } from "./common.js";

const STEADY_MS = 6000; // a sentence stays at least this long
const NAME_MAX = 32; // a folder's name in a small line
const TRIES = 3; // a stream that drops is there again within a second: only after that is anything said

/** Whether the server has not been heard from for a while, so what is known of the session may be old. */
export const isUnheard = (meta) => meta?.silent === true || (meta?.connection === "reconnecting" && meta.attempt >= TRIES);

/** @param {import("./view.js").Page} page */
export function createWait(page) {
  const button = document.getElementById("quiet");
  const waits = () => (page.state?.requests?.length ?? 0) > 0;
  const over = () => page.meta?.connection === "gone" || page.meta?.connection === "ended"; // it does not run here any more, whatever it was doing last
  const can = () => Boolean(page.meta?.handle) && page.session.turnActive() && !waits() && !over();
  let steadyAt = 0;
  let silent = false; // the sentence that shows says that Undivided does not answer
  let gaveWay = false; // in this render the quiet view closed because the work needs you: the bell, asked after it, still counts you as away (bell.js)
  let timer = null;
  button.addEventListener("click", () => open());

  function words() {
    const { state, meta } = page;
    if (isUnheard(meta)) return { say: "Undivided is not answering.", lead: "Until it does, this page cannot know what the agent is doing. It keeps trying.", under: "When it answers again, what it is doing is said here again." };
    const began = beganAt(state);
    const long = began === null ? 0 : Date.now() - began;
    const say = doingWords(state).replace(/^It (?=is |has )/, `${projectName(state.cwd)} `); // whose work it is, once
    return { say, lead: long >= 60_000 ? `At work for ${spanWords(long)}.` : began === null ? "" : "Begun just now.", under: under() };
  }
  /** What else waits: said here, because the word for it in the head is out of sight. */
  function under() {
    const others = waitingElsewhere(page.meta, page.meta.handle ?? null);
    const away = "You can look away. The work comes back here when it needs you, or when it is done." + (page.state.claudeAi?.stands === "connected" ? " It can also be answered on claude.ai." : "");
    if (!others.length) return away;
    const names = [...new Set(others.map((x) => oneLine(projectName(x.cwd), NAME_MAX)))];
    const here = others.every((x) => rootOf(x.cwd) === rootOf(page.state.cwd));
    const who = !here ? namesOf(names) : others.length === 1 ? `Another session here, “${displayName(oneLine(others[0].title, NAME_MAX))}”,` : `${others.length} other sessions here`;
    return `${away}\n${who} ${(here ? others : names).length === 1 ? "needs" : "need"} an answer, and will wait.`;
  }

  function open() {
    if (!can()) return false;
    const { lines, moments } = page;
    const here = lines.here(page.here());
    steadyAt = Date.now();
    silent = isUnheard(page.meta);
    moments.show({
      kind: "wait",
      ...words(),
      lines: here ? [{ label: "You are here to", text: here, mine: true }] : [],
      buttons: [
        { text: "Back to the work", title: "The conversation again. It goes on either way. (w, or Esc)", key: "W", run: () => moments.close() },
        { text: "Something to read", title: "Four short pieces, on attention and on working with an agent", run: () => page.read.open() },
        page.bell.control(),
      ],
      escape: () => moments.close(),
      key(e) {
        if (e.key !== "w" || e.repeat) return false;
        moments.close();
        return true;
      },
    });
    return true;
  }

  /** With every render: the sentence follows the work, and the page comes back when it is over. */
  function render() {
    const { moments } = page;
    button.hidden = !can();
    clearTimeout(timer);
    gaveWay = false;
    if (moments.kind === "read") return page.read.render(!can());
    if (moments.kind !== "wait") return;
    if (!can()) {
      gaveWay = waits();
      return moments.close(!gaveWay); // a request comes to a clear page: the kit's own rule decides about the cursor
    }
    tell();
  }
  /** The words as they are now. The sentence is held until it can have been read; what else waits, and that Undivided is silent, is said at once. */
  function tell() {
    clearTimeout(timer);
    if (page.moments.kind !== "wait" || !can()) return; // the next render ends it, and the bell hears of it then
    const left = STEADY_MS - (Date.now() - steadyAt);
    const w = words();
    if (left > 0 && isUnheard(page.meta) === silent) {
      page.moments.update({ under: w.under });
      return void (timer = setTimeout(tell, left));
    }
    steadyAt = Date.now();
    silent = isUnheard(page.meta);
    page.moments.update(w);
    timer = setTimeout(tell, STEADY_MS); // how long it has been is true too, when nothing else changes
  }

  return {
    /** The quiet view, when a turn is running and nothing waits for an answer; false when there is nothing to wait for. */
    open,
    render,
    /** Whether the person is in the quiet view, or reading from it, or was until what is being drawn now ended it. */
    get isOn() {
      return gaveWay || page.moments.kind === "wait" || page.moments.kind === "read";
    },
  };
}
