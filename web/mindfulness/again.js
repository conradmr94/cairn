// Mindfulness: beginning again. After ten minutes in which this window was left, or whenever you ask for it (b), one page says what you were here for
// and what happened meanwhile, and hands back a message you had half written. Any key you type goes into that message, so it is never in the way.
// It never comes by itself while a request waits anywhere, over another moment, or between you and what you are typing: only as you come back, and only once.
import { cutWords, oneLine } from "../kit/format.js";
import { markdownWords } from "../kit/markdown.js";
import { displayName } from "../kit/composer.js";
import { doingWords, stepsWords } from "../kit/plain.js";
import { behindWords, runningBehind, standsOf } from "../kit/stands.js";
import { waitingElsewhere } from "../kit/portfolio.js";
import { askedFor, namesOf } from "./words.js";
import { keptChoice, plainKey, projectName } from "./common.js";

export const LEFT_MS = 10 * 60_000;
/** The setting: the page after ten minutes away, or none. The first is the default. */
export const AGAIN = keptChoice("undivided.again", ["on", "off"]);

const time = (ts) => (typeof ts === "string" ? Date.parse(ts) : Number(ts ?? NaN));
const OVER = { finished: "Meanwhile it has finished.", stopped: "You stopped it.", failed: "Meanwhile an error stopped it." };

/** @param {import("./view.js").Page} page */
export function createAgain(page) {
  const { sn, nodes } = page;
  let awayAt = null;

  const away = () => void (awayAt ??= Date.now());
  function back() {
    const from = awayAt;
    awayAt = null;
    if (from !== null && Date.now() - from >= LEFT_MS && AGAIN.read() === "on") open(from);
  }
  document.addEventListener("visibilitychange", () => (document.hidden ? away() : back()));
  globalThis.addEventListener?.("blur", away);
  globalThis.addEventListener?.("focus", back);

  /** What happened since `from`: what it did, whether it is over, and the last thing it said. */
  function meanwhile(from) {
    const { state, meta } = page;
    if (meta.connection === "gone") return [{ text: "Meanwhile this session was closed, or Undivided was started again." }];
    if (meta.connection !== "live") return [{ text: "Undivided has not answered yet, so what happened meanwhile is not known." }];
    const since = (state.items ?? []).filter((it) => time(it.ts) > from && (it.agentId ?? null) === null);
    const steps = since.filter((it) => it.type === "step");
    const reply = since.findLast((it) => it.type === "reply" && it.text?.trim());
    const stands = standsOf(state);
    const out = [];
    if (stands === "working") out.push({ text: steps.length ? `Meanwhile it has gone on: ${stepsWords(steps)}. ${doingWords(state)}` : `Meanwhile it has gone on. ${doingWords(state)}` });
    else out.push({ text: since.length ? OVER[stands] ?? "Meanwhile it has ended." : "Nothing has changed here meanwhile." });
    if (stands !== "working" && runningBehind(state)) out.push({ text: behindWords(runningBehind(state)) });
    if (reply) out.push({ label: "It last said", text: displayName(cutWords(markdownWords(reply.text.slice(0, 6000)), 240)) });
    return out;
  }

  let since = null; // the page that shows: since when you were away
  function words() {
    const { state, lines } = page;
    const here = lines.here(page.here());
    const asked = askedFor(state);
    const half = sn.prompt.value;
    return {
      say: here || asked,
      mine: Boolean(here),
      lead: `${projectName(state.cwd)}. ${here ? "You were here for this." : "You had asked for this."}`,
      lines: [
        ...(since === null ? [] : meanwhile(since)),
        ...(here && asked ? [{ label: "You had asked", text: asked }] : []),
        ...(half.trim() ? [{ label: "You had begun to write", text: cutWords(half, 240) }] : []),
      ],
      under: `${half.trim() ? "What you had begun to write is still in the box. Go on typing, or begin." : "Or start typing."}${others()}`,
    };
  }
  /** What waits elsewhere: the word for it in the head is out of sight here. */
  function others() {
    const names = [...new Set(waitingElsewhere(page.meta, page.meta.handle).map((x) => oneLine(projectName(x.cwd), 32)))];
    return names.length ? `\n${namesOf(names)} ${names.length === 1 ? "needs" : "need"} an answer, and will wait.` : "";
  }

  /** `from`: since when you were away; null when you asked for this yourself. */
  function open(from = null) {
    const { meta, state, moments } = page;
    const at = document.activeElement;
    if (document.body.dataset.screen !== "session" || !meta?.handle || moments.kind || !(state?.items?.length > 0) || state.requests?.length > 0) return false;
    if (from !== null && waitingElsewhere(meta, meta.handle).length) return false; // the word that something needs you is what you should see first
    // In the middle of something else: a panel, the controls, a question, a list to choose from, or any box but the message's.
    if (nodes.side.contains(at) || nodes.tray.contains(at) || sn.acts?.contains(at) || page.session.pickerVisible() || (at !== sn.prompt && ["INPUT", "TEXTAREA", "SELECT"].includes(at?.tagName))) return false;
    since = from;
    const w = words();
    if (!w.say) return false;
    const go = () => moments.close();
    moments.show({
      kind: "again",
      ...w,
      press: "Begin again",
      buttons: [{
        text: "Something else now", title: "Write another one thing",
        run() {
          moments.close(false);
          page.now.editHere();
        },
      }],
      enter: go,
      escape: go,
      /** Typing goes where it always goes: into the message, where its cursor was. */
      key(e) {
        // Space presses the word on the line; but in the middle of a message it is a space of it.
        if (e.key.length !== 1 || (e.key === " " && !sn.prompt.value.trim())) return false;
        moments.close();
        const box = sn.prompt;
        if (box.disabled || document.activeElement !== box) return true;
        if (box.setRangeText) box.setRangeText(e.key, box.selectionStart, box.selectionEnd, "end");
        else box.value += e.key;
        box.dispatchEvent(new Event("input", { bubbles: true }));
        return true;
      },
      typing(e) {
        const paste = (e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "v";
        if (!paste && !(plainKey(e) && ["Dead", "Process", "Unidentified", "Backspace"].includes(e.key))) return false;
        moments.close();
        return true;
      },
    });
    return true;
  }

  return {
    open,
    /** With every render while it shows: what happened meanwhile may only now be known. A request that comes ends it: that is what there is to do. */
    render() {
      if (page.moments.kind !== "again") return;
      if (page.state.requests?.length > 0) return page.moments.close(false);
      page.moments.update(words());
    },
  };
}
