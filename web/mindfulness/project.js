// Mindfulness's project page: one project's sessions, the ones that need you first, then the newest. A session in a worktree of the project says which.
// From here a session is gone into, or a new one is begun in this folder. Built with createElement and textContent. Its look is pages.css.
import { el, put } from "../kit/dom.js";
import { agoWords, folderName } from "../kit/portfolio.js";
import { shownTitle } from "../kit/acts.js";
import { displayName } from "../kit/composer.js";
import { standsOf } from "../kit/stands.js";
import { createBelow } from "./below.js";
import { capital, hrefOf } from "./words.js";
import { plainClick } from "./common.js";

const OPEN = { waiting: "Needs an answer", working: "At work", finished: "Finished", stopped: "Stopped", failed: "Stopped by an error", new: "Open, nothing asked yet" };

/** What a session's row says of it: where it stands while it is open here, else when it was last active. */
export function sessionWords(row, now = Date.now()) {
  const stands = standsOf(row);
  if (stands !== "closed") return { stands, words: OPEN[stands] };
  if (row.live) return { stands, words: "Ended" };
  return { stands, words: row.updatedAt !== null ? capital(agoWords(row.updatedAt, now)) : "Some time ago" };
}

/**
 * @param {Document} document
 * @param {{ go: (href: string, row: object) => void, fresh: (cwd: string) => void, close: () => void, next: (cwd: string) => string }} actions
 */
export function createProjectPane(document, actions) {
  const back = el("button", { type: "button", text: "Back", title: "Back to the projects (Esc)" });
  const title = el("h1", { id: "proj-title", class: "say", tabIndex: -1 });
  const where = el("p", { class: "proj-where" });
  const next = el("p", { class: "proj-next" });
  const fresh = el("button", { type: "button", class: "press", text: "New session" });
  const list = el("ul", { class: "proj-sessions" });
  const above = el("div", { class: "above" }, title, next, list);
  const below = createBelow(above, () => [...list.querySelectorAll("a")].at(-1)?.focus({ preventScroll: true }));
  const node = el("section", { id: "projpane", class: "pane proj", hidden: true, "aria-labelledby": "proj-title" },
    above, el("div", { class: "sill" }, fresh, below.node),
    el("div", { class: "under" }, el("div", { class: "under-say" }, where), el("div", { class: "under-do" }, back)));
  let shown = null;

  back.addEventListener("click", () => actions.close());
  fresh.addEventListener("click", () => shown?.cwd && actions.fresh(shown.cwd));

  function render(project, now = Date.now()) {
    shown = project;
    title.textContent = displayName(project.name);
    where.textContent = displayName(project.cwd ?? "No folder recorded");
    const line = project.cwd ? actions.next(project.cwd) : "";
    next.hidden = !line;
    next.textContent = "";
    put(next, el("span", { class: "of", text: "You left a line: " }), el("span", { class: "mine", dir: "auto", text: line }));
    fresh.hidden = project.cwd === null;
    const at = document.activeElement;
    const held = list.contains(at) ? at.getAttribute("href") : null;
    list.textContent = "";
    for (const r of project.sessions) {
      const href = hrefOf(r);
      const w = sessionWords(r, now);
      const a = el("a", { class: "proj-go", href }, el("span", { class: "proj-name", dir: "auto", text: shownTitle(r.title, 140) }));
      a.addEventListener("click", (e) => {
        if (!plainClick(e)) return;
        e.preventDefault();
        actions.go(href, r);
      });
      const state = el("span", { class: "state", text: w.words });
      state.dataset.stands = w.stands;
      const tree = r.cwd && r.cwd !== project.cwd ? el("span", { class: "proj-tree", text: `in ${displayName(folderName(r.cwd))}`, title: r.cwd }) : null;
      const onClaudeAi = r.claudeAi ? el("span", { class: "proj-tree", text: "on claude.ai too" }) : null;
      list.append(put(el("li", {}), a, put(el("span", { class: "proj-meta" }), state, tree, onClaudeAi)));
    }
    below.check();
    if (held) [...list.querySelectorAll("a")].find((x) => x.getAttribute("href") === held)?.focus();
  }

  return {
    node,
    open(project, now) {
      render(project, now);
      node.hidden = false;
      above.scrollTop = 0;
      below.check();
      this.focus();
    },
    /** The lists have changed while the page is open. Null: the project is gone, and so is the page. */
    update(project, now) {
      if (node.hidden) return;
      if (!project) return actions.close();
      render(project, now);
    },
    focus: () => (list.querySelector("a") ?? title).focus(),
    close() {
      node.hidden = true;
      shown = null;
    },
    get isOpen() {
      return !node.hidden;
    },
    get key() {
      return shown ? (shown.cwd ?? "") : null;
    },
  };
}
