// Mindfulness's leaving note: where the project you have just stepped out of stands (R5), so it can be put down. One note, on the page
// you land on (the project's own, or all projects): what the agent is doing there now, what you last asked, and the last thing it said.
//
// It takes no focus and moves nothing: it is there when the page comes, and only the line with its state changes afterwards, and
// that keeps its height whatever it says (one line; two in a narrow window). A screen reader is told it once, politely, as you arrive; what changes later is not read out. It goes when you go back in, and
// when it is dismissed. The words are words.js's (leftOff, leftWords); this draws them. Built with createElement and textContent.
import { el } from "../kit/dom.js";
import { setTextIfChanged } from "../kit/composer.js";

/**
 * @param {Document} document
 * @param {{ back: () => void, dismiss: () => void }} actions
 */
export function createLeftNote(document, actions) {
  const name = el("span", { class: "left-name" });
  const now = el("span", { class: "left-now", dir: "auto" });
  const title = el("h2", { id: "left-title", class: "left-title" }, name, " ", now);
  const back = el("button", { id: "left-back", type: "button", class: "pill", text: "Go back in", title: "Back into the session you just left (Ctrl+Shift+S)" });
  const dismiss = el("button", { id: "left-dismiss", type: "button", class: "pill quiet", text: "Put away" });
  dismiss.setAttribute("aria-label", "Put this note away. Nothing in the project changes.");
  const lines = el("dl", { class: "left-lines" });
  // The place of the one optional line of the user's own, "Next time": after what was said, before the buttons. Nothing fills it yet.
  const next = el("div", { class: "left-next", hidden: true });
  const node = el("section", { id: "left-note", class: "left", hidden: true }, title, lines, next, el("div", { class: "left-do" }, back, dismiss));
  node.setAttribute("aria-labelledby", "left-title");
  // What a screen reader is told, once. It is in the page from the start, so what is written into it is read out.
  const say = el("p", { id: "left-say", class: "sr", role: "status" });
  back.addEventListener("click", () => actions.back());
  dismiss.addEventListener("click", () => actions.dismiss());

  let shown = "";
  return {
    node,
    say,
    /** Draws the note: `called` is the project's name, `words` leftWords()'s, `into` whether there is a session to go back into. */
    show(called, words, into = true) {
      if (!into && document.activeElement === back) dismiss.focus();
      back.hidden = !into;
      setTextIfChanged(name, `You left ${called}.`);
      setTextIfChanged(now, words.now);
      now.dataset.kind = words.kind;
      const sig = JSON.stringify(words.lines);
      if (sig !== shown) {
        shown = sig;
        lines.textContent = "";
        for (const l of words.lines) lines.append(el("div", {}, el("dt", { text: l.label }), el("dd", { dir: "auto", text: l.text })));
        lines.hidden = !words.lines.length;
      }
      node.hidden = false;
    },
    /** Says it once to a screen reader. */
    tell(called, words) {
      say.textContent = [`You left ${called}. ${words.now}`, ...words.lines.map((l) => `${l.label}: ${l.text}${/[.!?\u2026]$/.test(l.text) ? "" : "."}`)].join(" ");
    },
    hide() {
      node.hidden = true;
      say.textContent = "";
    },
  };
}
