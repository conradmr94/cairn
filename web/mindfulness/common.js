// Mindfulness: the few small things that several of the page's files use. Nothing here keeps anything or draws anything.
import { displayName } from "../kit/composer.js";
import { el } from "../kit/dom.js";
import { folderName } from "../kit/portfolio.js";
import { rootOf } from "./words.js";

/** A key pressed on its own (Shift aside), not a shortcut and not part of a character being composed. */
export const plainKey = (e) => !(e.ctrlKey || e.metaKey || e.altKey || e.isComposing);
/** Ctrl+Shift+`letter` (a capital), once however long it is held. */
export const chord = (e, letter) => e.ctrlKey && e.shiftKey && !e.metaKey && !e.altKey && !e.repeat && !e.isComposing && (e.code === `Key${letter}` || e.key === letter || e.key === letter.toLowerCase());
/** Ctrl+`sign`, once however long it is held. */
export const ctrlSign = (e, sign) => (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && !e.repeat && !e.isComposing && e.key === sign;

export const setProp = (node, name, value) => node?.style?.setProperty?.(name, value);
export const dropProp = (node, name) => node?.style?.removeProperty?.(name);

/** A plain click on a link: one that the page takes, and not one that asks for a new tab or window. */
export const plainClick = (e) => e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;

/** What a project is called, from any folder of it (a worktree is its repository's). */
export const projectName = (cwd) => displayName(folderName(rootOf(cwd ?? null)));

/** Puts a sentence in `node`, if it is another one than is there. A word with a hyphen in it (a name, a file, an option) stays on one line. */
export function saySentence(node, text) {
  if (node.textContent === text) return;
  node.textContent = "";
  text.split(/(\S*-\S+)/).forEach((part, i) => {
    if (i % 2 && part.length < 30) node.append(el("span", { class: "whole", text: part }));
    else node.append(part);
  });
}

/** The page's localStorage, or null where there is none (or it is refused). Asked for when needed. */
export function pageStorage() {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/** What was written in this window and is nowhere else yet, over a reload: kept in the window's own storage, taken out once. */
const WRITTEN = "undivided.written";
export function keepWritten(what) {
  try {
    globalThis.sessionStorage?.setItem(WRITTEN, JSON.stringify(what));
  } catch {
    // refused: a reload then loses it, as it always did
  }
}
export function takeWritten() {
  try {
    const what = JSON.parse(globalThis.sessionStorage?.getItem(WRITTEN) ?? "null");
    globalThis.sessionStorage?.removeItem(WRITTEN);
    return what && typeof what === "object" ? what : null;
  } catch {
    return null;
  }
}

/** One of a few choices kept in localStorage under `key`: read() gives it (the first when none is kept), keep(id) keeps it. */
export function keptChoice(key, ids) {
  let now = null;
  return {
    read() {
      let v = null;
      try {
        v = pageStorage()?.getItem(key) ?? null;
      } catch {
        // refused: what was chosen on this page, or the first
      }
      return ids.includes(v) ? v : now ?? ids[0];
    },
    keep(id) {
      now = ids.includes(id) ? id : ids[0];
      try {
        pageStorage()?.setItem(key, now);
      } catch {
        // refused: it holds for this page only
      }
      return now;
    },
  };
}
