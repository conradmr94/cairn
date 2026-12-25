// The kit's (web/kit/), shared by every theme: the files panel's part. The session's folder as a tree that
// opens a folder when it is chosen, and a pane that reads one file with its line numbers. Reading only: nothing here writes, runs
// or sends anything. It ships no look: a theme places `node` and styles it by the ids and classes below. Everything that came from
// the server (a name, a line of a file, a refusal) reaches the page as text (createTextNode / textContent), never as HTML, and the
// one element made from data is the <img> of an image the store has already fetched, whose `src` must be a data: URL of a PNG,
// JPEG, GIF or WebP.
//
//   const part = createFilesPart(document, { tree, file })
//     tree(path)  -> Promise<{ ok, entries?: [{ name, kind: "dir" | "file", size?, ignored? }], truncated?, error? }>    store.commands.tree
//     file(path)  -> Promise<{ ok, text?, truncated?, binary?, image?, src?, error? }>                                  store.commands.file
//   part.node     the part's element (`#files`), hidden until open()
//   part.open()   shows it, reads the top folder, and puts the focus on its title (`#files-title`). Resolves when the top folder is drawn.
//                 Every folder starts closed and no file is chosen. Nothing is read again unless a folder is opened or Refresh is pressed.
//   part.close()  hides it and forgets what it showed (an answer still on the way is dropped). Returning the focus is the caller's.
//
// What is in it (ids and classes are fixed: a page holds one files part):
//   #files            section, aria-labelledby=files-title
//     .files-head       #files-title (h2, tabindex -1), #files-refresh (button), #files-close (button)
//     #files-status     p, role=status: what is being read, or why it could not be (the server's words), hidden when there is nothing to say
//     #files-tree       ul of the top folder; each entry is li.files-entry[data-kind="dir"|"file"] holding
//                         button.files-name  the name and nothing else; a folder's has aria-expanded; the file shown has aria-current=true
//                         span.files-size    "12 B", "3.4 KB" (a file's)
//                         span.files-ignored "ignored by git" (an entry git ignores; the li has data-ignored="true")
//                         ul.files-children  an opened folder's entries; li.files-empty "Nothing in this folder." or li.files-cut when it is cut
//     #files-view       section, hidden until a file is chosen, aria-labelledby=files-view-title
//       #files-back        button: closes the file, and the focus goes back to its name in the tree. For a theme that shows the file in the tree's
//                          place where there is no room for both; one that never does may leave it out of sight
//       #files-view-title  h3, tabindex -1, the file's path: the focus goes here when a file is chosen
//       #files-view-note   p, role=status: what to know about it (cut, not text, empty, why it could not be read)
//       #files-lines       div of div.files-line, each span.files-num (the number, from 1) and span.files-text (the line)
//       #files-more        button, hidden unless a long file has lines not drawn yet
//       #files-image       div holding the one <img class="files-picture"> of an image
import { displayName } from "./composer.js";
import { count } from "./format.js";
import { problemWords } from "./changes.js";

/** How many lines of a file are drawn first, and how many each "show more" adds: a long file must not freeze the page. */
export const FILE_FIRST = 2000;
export const FILE_CHUNK = 4000;

const IMAGE_SRC = /^data:image\/(?:png|jpeg|gif|webp);base64,[A-Za-z0-9+/]*={0,2}$/;

/** A size in words: "0 B", "12 B", "3.4 KB", "1.2 MB". */
export function sizeWords(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n < 0) return "";
  if (n < 1024) return `${count(n)} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`;
  return `${(n / (1024 * 1024)).toFixed(n < 10 * 1024 * 1024 ? 1 : 0)} MB`;
}

/** A file's text as its lines, each made safe to show (hidden characters visible, a tab as four spaces); no row for a last line break. */
export function fileLines(text) {
  if (typeof text !== "string" || text === "") return [];
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines.map((line) => displayName(line.replace(/\r$/, "").replace(/\t/g, "    ")));
}

/** The words of the button that draws more lines. */
export const moreLinesWords = (left) => (left <= FILE_CHUNK ? `Show the last ${count(left)} lines` : `Show ${count(FILE_CHUNK)} more lines (${count(left)} not shown)`);

export function createFilesPart(document, { tree, file }) {
  const el = (tag, attrs = {}, ...kids) => {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) if (v !== false && v !== null && v !== undefined) node.setAttribute(k, v === true ? "" : String(v));
    for (const kid of kids) if (kid !== null && kid !== undefined && kid !== false) node.append(typeof kid === "object" ? kid : document.createTextNode(String(kid)));
    return node;
  };

  const title = el("h2", { id: "files-title", tabindex: "-1" }, "Files in this folder");
  const refresh = el("button", { id: "files-refresh", type: "button" }, "Refresh");
  const closeButton = el("button", { id: "files-close", type: "button" }, "Close the files");
  const status = el("p", { id: "files-status", class: "files-status", role: "status", hidden: true });
  const root = el("ul", { id: "files-tree", class: "files-tree", "aria-label": "Folders and files" });
  const back = el("button", { id: "files-back", type: "button" }, "Back to the list");
  const viewTitle = el("h3", { id: "files-view-title", tabindex: "-1" });
  const viewNote = el("p", { id: "files-view-note", class: "files-note", role: "status" });
  const lines = el("div", { id: "files-lines", class: "files-lines" });
  const more = el("button", { id: "files-more", type: "button", hidden: true });
  const picture = el("div", { id: "files-image", class: "files-image", hidden: true });
  const view = el("section", { id: "files-view", class: "files-view", "aria-labelledby": "files-view-title", hidden: true }, back, viewTitle, viewNote, lines, more, picture);
  const node = el("section", { id: "files", class: "files", "aria-labelledby": "files-title", hidden: true },
    el("div", { class: "line files-head" }, title, refresh, closeButton), status, root, view);

  let isOpen = false;
  let generation = 0; // changes when the part is opened, closed or refreshed: an answer from before is dropped
  let viewSeq = 0; // the file asked for last is the one shown
  let selected = null; // the button of the file shown
  let shown = null; // its path
  /** path -> { button, item, children, loading }: the entries drawn, so Refresh can open again what was open. */
  let drawn = new Map();
  let pending = []; // lines of the file shown that are not drawn yet
  let numbered = 0;

  const say = (words) => {
    status.textContent = words;
    status.hidden = !words;
  };
  const join = (parent, name) => (parent ? `${parent}/${name}` : name);

  function clearView() {
    viewSeq++;
    selected?.removeAttribute("aria-current");
    selected = null;
    shown = null;
    pending = [];
    numbered = 0;
    view.hidden = true;
    viewTitle.textContent = "";
    viewNote.textContent = "";
    lines.textContent = "";
    more.hidden = true;
    more.textContent = "";
    picture.textContent = "";
    picture.hidden = true;
  }

  function drawLines() {
    const chunk = pending.splice(0, numbered === 0 ? FILE_FIRST : FILE_CHUNK);
    for (const text of chunk) {
      numbered++;
      lines.append(el("div", { class: "files-line" }, el("span", { class: "files-num" }, String(numbered)), el("span", { class: "files-text" }, text)));
    }
    more.hidden = pending.length === 0;
    if (pending.length) more.textContent = moreLinesWords(pending.length);
  }

  async function show(path, button) {
    const mine = ++viewSeq;
    selected?.removeAttribute("aria-current");
    selected = button;
    shown = path;
    button.setAttribute("aria-current", "true");
    pending = [];
    numbered = 0;
    lines.textContent = "";
    more.hidden = true;
    picture.textContent = "";
    picture.hidden = true;
    viewTitle.textContent = displayName(path);
    viewNote.textContent = "Reading the file...";
    view.hidden = false;
    viewTitle.focus();
    const r = await file(path);
    if (mine !== viewSeq || !isOpen) return;
    if (!r?.ok) {
      viewNote.textContent = problemWords(r, "that file");
      return;
    }
    if (r.image === true) {
      if (typeof r.src === "string" && IMAGE_SRC.test(r.src)) {
        picture.append(el("img", { class: "files-picture", src: r.src, alt: displayName(path) }));
        picture.hidden = false;
        viewNote.textContent = "";
      } else viewNote.textContent = "This is an image, but it could not be shown here.";
      return;
    }
    if (r.binary === true) {
      viewNote.textContent = "This file is not text (it is binary, or not UTF-8), so there is nothing to read here.";
      return;
    }
    pending = fileLines(r.text);
    const empty = pending.length === 0;
    viewNote.textContent = r.truncated === true ? "This file is longer than the server sends, so only the start of it is shown; the rest is cut." : empty ? "This file is empty." : "";
    drawLines();
  }

  /** Draws `entries` of the folder `parent` into `list`. */
  function draw(list, parent, answer) {
    const entries = Array.isArray(answer.entries) ? answer.entries : [];
    for (const entry of entries) {
      if (!entry || typeof entry.name !== "string" || !entry.name || (entry.kind !== "dir" && entry.kind !== "file")) continue;
      const path = join(parent, entry.name);
      const isDir = entry.kind === "dir";
      const button = el("button", { class: "files-name", type: "button", ...(isDir ? { "aria-expanded": "false" } : {}) }, displayName(entry.name));
      const item = el("li", { class: "files-entry", "data-kind": entry.kind, ...(entry.ignored === true ? { "data-ignored": "true" } : {}) }, button);
      if (!isDir && Number.isFinite(entry.size)) item.append(el("span", { class: "files-size" }, sizeWords(entry.size)));
      if (entry.ignored === true) item.append(el("span", { class: "files-ignored" }, "ignored by git"));
      const record = { button, item, children: null, loading: false };
      drawn.set(path, record);
      button.addEventListener("click", () => (isDir ? toggle(path) : show(path, button)));
      list.append(item);
    }
    if (entries.length === 0 && parent) list.append(el("li", { class: "files-empty" }, "Nothing in this folder."));
    if (answer.truncated === true) list.append(el("li", { class: "files-cut" }, `Only the first ${count(entries.length)} entries are listed; there are more in this folder.`));
  }

  /** Opens a folder (reads it and draws its entries under it), or closes it when it is open. */
  async function toggle(path) {
    const record = drawn.get(path);
    if (!record || record.loading) return;
    if (record.children) {
      record.children.remove();
      record.children = null;
      record.button.setAttribute("aria-expanded", "false");
      return;
    }
    await expand(path);
  }

  async function expand(path) {
    const record = drawn.get(path);
    if (!record || record.children || record.loading) return;
    const mine = generation;
    record.loading = true;
    say("Reading the folder...");
    const r = await tree(path);
    record.loading = false;
    if (mine !== generation || !isOpen) return;
    if (!r?.ok) return say(problemWords(r, "that folder"));
    say("");
    const children = el("ul", { class: "files-children", "aria-label": displayName(path) });
    record.children = children;
    record.button.setAttribute("aria-expanded", "true");
    record.item.append(children);
    draw(children, path, r);
  }

  /** Reads the top folder again, and opens again the folders that were open (those still there). */
  async function load(open = []) {
    const mine = ++generation;
    root.textContent = "";
    drawn = new Map();
    say("Reading the folder...");
    const r = await tree("");
    if (mine !== generation || !isOpen) return;
    if (!r?.ok) return say(problemWords(r, "the files"));
    say("");
    draw(root, "", r);
    if (r.entries?.length === 0) root.append(el("li", { class: "files-empty" }, "Nothing in this folder."));
    for (const path of open) {
      if (mine !== generation) return;
      await expand(path);
    }
  }

  refresh.addEventListener("click", () => {
    const openFolders = [...drawn].filter(([, r]) => r.children).map(([p]) => p).sort((a, b) => a.length - b.length);
    return load(openFolders);
  });
  closeButton.addEventListener("click", () => part.close());
  back.addEventListener("click", () => {
    const to = drawn.get(shown)?.button ?? root.querySelector(".files-name"); // the tree may have been read again since
    clearView();
    to?.focus();
  });
  more.addEventListener("click", () => drawLines());

  const part = {
    node,
    async open() {
      isOpen = true;
      clearView();
      node.hidden = false;
      title.focus();
      await load();
    },
    close() {
      isOpen = false;
      generation++;
      clearView();
      root.textContent = "";
      drawn = new Map();
      say("");
      node.hidden = true;
    },
  };
  return part;
}
