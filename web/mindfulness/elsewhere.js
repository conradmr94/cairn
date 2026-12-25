// Mindfulness: another session needs an answer while you are in this one. A few words come in the head, at the right, in the one warm colour: which one,
// by name. Only a request or a question brings them, never progress and never an end. They take no cursor and move nothing; pressed (or o), they open a
// note with what each one wants and the way to it. Its look is elsewhere.css.
import { el } from "../kit/dom.js";
import { setTextIfChanged } from "../kit/composer.js";
import { waitingElsewhere } from "../kit/portfolio.js";
import { elsewhereWords, waitingEntry } from "./words.js";

const SHORT = 9; // letters: what is said of who waits is never cut when it is no longer than this (elsewhere.css)

/** @param {import("./view.js").Page} page */
export function createElsewhere(page) {
  const $ = (id) => document.getElementById(id);
  const word = $("elsewhere");
  const said = $("elsewhere-say");
  const list = $("elsewhere-list");
  const later = $("elsewhere-later");
  const { elsewhereZone: zone, elsewhereNote: note } = page.nodes;

  word.addEventListener("click", () => (note.hidden ? open() : close(false)));
  later.addEventListener("click", () => close(true));

  let sig = "";
  function render(inSession) {
    const { meta } = page;
    const waiting = inSession ? waitingElsewhere(meta, meta.handle ?? null) : [];
    const { say, label } = elsewhereWords(waiting, page.state?.cwd ?? page.seen?.cwd ?? null);
    const had = document.activeElement === word || note.contains(document.activeElement);
    word.hidden = !label;
    const words = label ? `${label.who} ${label.needs}` : "";
    if (word.textContent !== words) {
      word.textContent = "";
      if (label) word.append(el("span", { class: label.who.length <= SHORT ? "who short" : "who", text: label.who }), " ", el("span", { class: "needs", text: label.needs }));
    }
    word.title = label ? "What it wants, and the way to it (o)" : "";
    setTextIfChanged(said, say);
    const now = JSON.stringify(waiting.map((x) => [x.id, x.cwd, x.title, x.waitingFor ?? x.words]));
    if (now !== sig) {
      sig = now;
      const held = list.contains(document.activeElement) ? document.activeElement.dataset.id : null;
      list.textContent = "";
      for (const x of waiting) list.append(entry(x));
      if (held) [...list.querySelectorAll("button")].find((b) => b.dataset.id === held)?.focus();
    }
    if (label) return;
    close(false);
    if (had) page.box.focusWork(); // the words were where the cursor was, and they have gone: it goes back to the work, not to nothing
  }

  function entry(x) {
    const w = waitingEntry(x);
    const go = el("button", { type: "button", class: "go", text: "Go to it", "aria-label": `Go to it: ${w.project}, ${w.session}` });
    go.dataset.id = x.id;
    go.addEventListener("click", () => {
      close(false);
      page.arrive.goIn(`/?s=${encodeURIComponent(x.id)}`, x.cwd, true);
    });
    return el("li", {}, el("p", {}, el("strong", { text: w.project }), " ", el("span", { class: "of", text: w.session })), el("p", { text: w.what }), go);
  }

  function open() {
    if (word.hidden) return;
    note.hidden = false;
    word.setAttribute("aria-expanded", "true");
  }
  function close(back = false) {
    if (note.hidden) return;
    const had = note.contains(document.activeElement);
    note.hidden = true;
    word.setAttribute("aria-expanded", "false");
    if (back && had) word.focus();
  }

  return {
    /** With every render, inside a project or not (on the overview the large sentence says who waits). */
    render,
    close,
    get isOn() {
      return !word.hidden;
    },
    /** The key (o): to the words, the note open. You asked; nothing else moves. */
    goTo() {
      open();
      word.focus();
    },
    /** Esc on `t`, in the words or the note. */
    escape(t) {
      if (note.hidden && zone.contains(t)) return page.box.focusWork();
      close(true);
    },
  };
}
