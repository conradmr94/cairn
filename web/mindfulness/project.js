// Mindfulness's project page: one project's sessions, the ones that need you first, then the newest. A session in a worktree of the
// project says which. From here a session is gone into, or a new one is begun in this folder. Built with createElement and textContent.
import { el, put } from "../kit/dom.js";
import { agoWords, folderName } from "../kit/portfolio.js";
import { shownTitle } from "../kit/acts.js";
import { displayName } from "../kit/composer.js";
import { hrefOf } from "./words.js";
import { backButton } from "./fresh.js";
import { drawArt } from "./art.js";

const capital = (s) => s.charAt(0).toUpperCase() + s.slice(1);

/** What a session's row says of it: its phase while it is open here, else when it was last active. */
export function sessionWords(row, now = Date.now()) {
  if (row.live && !row.ended) return { kind: row.phaseKind ?? "open", words: row.phase ?? "Open" };
  if (row.live && row.ended) return { kind: "quiet", words: "Ended" };
  return { kind: "quiet", words: row.updatedAt !== null ? capital(agoWords(row.updatedAt, now)) : "Some time ago" };
}

/**
 * @param {Document} document
 * @param {{ go: (href: string, row: object) => void, fresh: (cwd: string) => void, close: () => void }} actions
 */
export function createProjectPane(document, actions) {
  const back = backButton(document, "Back to projects (Esc)");
  const title = el("h1", { id: "proj-title", tabIndex: -1 });
  const where = el("p", { class: "proj-where" });
  const fresh = el("button", { type: "button", class: "pill go", text: "New session" });
  const art = el("span", { class: "art proj-art", "aria-hidden": "true" });
  const list = el("ul", { class: "proj-sessions" });
  const col = el("div", { class: "pane-col" }, list);
  const node = el("section", { id: "projpane", class: "pane proj", hidden: true },
    el("header", { class: "pane-head" }, back, art, el("div", { class: "pane-names" }, title, where), fresh),
    col);
  node.setAttribute("aria-labelledby", "proj-title");
  let shown = null;

  back.addEventListener("click", () => actions.close());
  fresh.addEventListener("click", () => shown?.cwd && actions.fresh(shown.cwd));

  function render(project, now = Date.now()) {
    shown = project;
    title.textContent = displayName(project.name);
    where.textContent = displayName(project.cwd ?? "No folder recorded");
    fresh.hidden = project.cwd === null;
    art.textContent = "";
    const picture = drawArt(document, project.cwd, { detail: false }); // the project's own picture, small, beside its name
    if (picture) art.append(picture);
    const at = document.activeElement;
    const held = list.contains(at) ? at.getAttribute("href") : null;
    list.textContent = "";
    for (const r of project.sessions) {
      const href = hrefOf(r);
      const w = sessionWords(r, now);
      const a = el("a", { class: "proj-go", href }, el("span", { class: "proj-name", dir: "auto", text: shownTitle(r.title, 140) }));
      a.addEventListener("click", (e) => {
        if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        actions.go(href, r);
      });
      const state = el("span", { class: "state", text: w.words });
      state.dataset.kind = w.kind;
      const tree = r.cwd && r.cwd !== project.cwd ? el("span", { class: "proj-tree", text: `in ${displayName(folderName(r.cwd))}`, title: r.cwd }) : null;
      list.append(put(el("li", {}), a, put(el("span", { class: "proj-meta" }), state, tree)));
    }
    if (held) [...list.querySelectorAll("a")].find((x) => x.getAttribute("href") === held)?.focus();
  }

  return {
    node,
    open(project, now) {
      render(project, now);
      node.hidden = false;
      this.focus();
    },
    /** The lists have changed while the page is open. Null: the project is gone, and so is the page. */
    update(project, now) {
      if (node.hidden) return;
      if (!project) return actions.close();
      render(project, now);
    },
    /** Puts the note about the project just left over its sessions. */
    top(note) {
      if (note.parentNode !== col) col.insertBefore(note, list);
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
