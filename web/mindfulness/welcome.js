// Mindfulness's welcome: what the overview says while there is no project on it. What this is, one way to begin, and, when Claude Code says that nobody is
// signed in, or the connection in use cannot be used, what to do about that first. It asks nothing and sends nothing itself: overview.js gives it the answer
// of GET /api/ready. Its one press stands on the line (index.html, #welcome-begin). Built with createElement and textContent. Its look is welcome.css.
import { el } from "../kit/dom.js";
import { displayName, setTextIfChanged } from "../kit/composer.js";

/**
 * @param {Document} document
 * @param {{ begin: () => void, connect: (button: HTMLElement) => void }} actions
 */
export function createWelcome(document, actions) {
  const begin = document.getElementById("welcome-begin");
  const first = el("p", { id: "welcome-first", class: "welcome-first", role: "status" });
  const connect = el("button", { id: "welcome-connect", type: "button", class: "go", text: "Connections" });
  const need = el("div", { class: "welcome-need", hidden: true }, first, connect);
  const node = el("section", { id: "welcome", class: "welcome", hidden: true, "aria-labelledby": "ov-title" },
    need,
    el("p", { text: "Undivided is a place to work with Claude Code. An agent works for minutes at a time, and attention tends to go somewhere else meanwhile. Here one sentence says what it is doing, and says when it needs you." }),
    el("p", { text: "You can keep one line about what you are here to do. It stays on the computer Undivided runs on, and the agent never sees it." }),
    el("p", { class: "of", text: "Begin with a folder on that computer: the code you want to work on, or an empty one." }));
  begin.addEventListener("click", () => actions.begin());
  connect.addEventListener("click", () => actions.connect(connect));

  return {
    node,
    title: "A quiet place to work with an agent.",
    show(on) {
      node.hidden = !on;
      begin.hidden = !on;
    },
    /** What GET /api/ready said: only what has to be done first is shown. `saved`: the name of a connection that is saved and not in use. */
    ready(r, saved = null) {
      const words = r?.ok && (r.state === "signed_out" || r.state === "refused") && r.words ? `${displayName(r.words)}${saved ? ` Or use ${displayName(saved)}, which is saved but not in use: choose it under Connections.` : ""}` : "";
      if (!words && document.activeElement === connect) begin.focus(); // the button goes: the cursor stays on the page
      need.hidden = !words;
      setTextIfChanged(first, words);
    },
    focus: () => begin.focus(),
    contains: (n) => node.contains(n) || n === begin,
    get isShown() {
      return !node.hidden;
    },
  };
}
