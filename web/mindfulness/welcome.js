// Mindfulness's welcome: what the page of projects shows while there is no project on it. One line on what this is, one way to begin
// (choose a folder), and, when Claude Code says that nobody is signed in, or the connection in use cannot be used, what to do about that
// first. It asks nothing and sends nothing itself: overview.js gives it the answer of GET /api/ready. Built with createElement and textContent.
import { el } from "../kit/dom.js";
import { displayName, setTextIfChanged } from "../kit/composer.js";
import { drawArt } from "./art.js";

const SCENE = "/undivided/over still water"; // no project's folder: only what the picture here is made from

/**
 * @param {Document} document
 * @param {{ begin: () => void, connect: (button: HTMLElement) => void }} actions
 */
export function createWelcome(document, actions) {
  const art = el("span", { class: "art welcome-art", "aria-hidden": "true" });
  const picture = drawArt(document, SCENE);
  if (picture) art.append(picture);
  const first = el("p", { id: "welcome-first", class: "welcome-first" });
  const connect = el("button", { id: "welcome-connect", type: "button", class: "pill", text: "Connections" });
  const need = el("div", { class: "welcome-need", hidden: true }, first, connect);
  const begin = el("button", { id: "welcome-begin", type: "button", class: "pill go", text: "Choose a folder" });
  const node = el("section", { id: "welcome", class: "welcome", hidden: true },
    art,
    el("div", { class: "welcome-words" },
      el("h2", { id: "welcome-title", text: "One project at a time" }),
      el("p", { class: "welcome-lead", text: "Undivided is a quiet place to work with Claude Code. A project fills the window while you are in it, and when you step out you are told where it stands." }),
      need,
      el("p", { class: "welcome-how", text: "Begin with a folder on this computer: the code you want to work on, or an empty one." }),
      el("div", { class: "row" }, begin)));
  node.setAttribute("aria-labelledby", "welcome-title");
  first.setAttribute("role", "status");
  begin.addEventListener("click", () => actions.begin());
  connect.addEventListener("click", () => actions.connect(connect));

  return {
    node,
    /** What GET /api/ready said: only what has to be done first is shown. `saved`: the name of a connection that is saved and not in use. */
    ready(r, saved = null) {
      const words = r?.ok && (r.state === "signed_out" || r.state === "refused") && r.words ? `${displayName(r.words)}${saved ? ` Or use ${displayName(saved)}, which is saved but not in use: choose it under Connections.` : ""}` : "";
      if (!words && document.activeElement === connect) begin.focus(); // the button goes: the cursor stays on the page
      need.hidden = !words;
      setTextIfChanged(first, words);
    },
    focus: () => begin.focus(),
    get isShown() {
      return !node.hidden;
    },
  };
}
