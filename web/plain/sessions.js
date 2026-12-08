// Plain's list of sessions (the sidebar beside the open session): how much of it is drawn, and which keys do what on it and on a
// session's screen. No DOM, no network, so it is all tested without a page (test/web-view.test.js).
//
// What the list shows (its rows, how they are grouped and ordered, the filter, resume and close checks, when in words) is the
// kit's portfolio (web/kit/portfolio.js), which every theme shares; it is passed on from here so the old names still work.
export {
  NO_FOLDER, agoWords, folderName, resumeCheck, sessionRows, rowWhen, rowStatus, groupRows, filterRows, latestInFolder, closeCheck,
} from "../kit/portfolio.js";

// ---- drawing a page at a time ---------------------------------------------------------------------------------------------

/** The first `shown + size` rows, and how many are left out: a long list is drawn a page at a time. */
export function pageOf(rows, shown, size) {
  const take = Math.max(0, Number(shown) || 0) + (size > 0 ? size : 50);
  return { rows: rows.slice(0, take), hidden: Math.max(0, rows.length - take), more: rows.length > take };
}

// ---- keys ----------------------------------------------------------------------------------------------------------------

const plain = (e) => !(e.ctrlKey || e.metaKey || e.altKey || e.isComposing);

/**
 * What a key does on the sessions list: "filter" (/), "new" (n), "list" (into the list), "next", "prev", "first",
 * "last", "open" (Enter on a row), "clear" (Escape in the filter box with words in it); or null. No key resumes
 * or closes anything: those are buttons.
 * @param {{ key: string, ctrlKey?: boolean, metaKey?: boolean, altKey?: boolean, repeat?: boolean, isComposing?: boolean }} e
 * @param {{ inField: boolean, onRow: boolean, isFilter?: boolean, filterHasText?: boolean, emptyFolder?: boolean }} ctx
 */
export function listKey(e, { inField, onRow, isFilter = false, filterHasText = false, emptyFolder = false }) {
  // Ctrl+/ reaches the filter from anywhere on the list, the folder box included: a plain / is a letter there.
  if (e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && !e.isComposing && e.key === "/") return "filter";
  if (!plain(e)) return null;
  if (inField) {
    // The folder box has focus when the page opens: Down from it, while it is empty, goes into the list.
    if (emptyFolder && e.key === "ArrowDown") return "list";
    if (!isFilter) return null;
    if (e.key === "ArrowDown" || e.key === "Enter") return e.repeat && e.key === "Enter" ? null : "list";
    if (e.key === "Escape") return filterHasText ? "clear" : "list";
    return null;
  }
  if (e.key === "/") return "filter";
  if (e.key === "n") return "new";
  if (e.key === "ArrowDown" || e.key === "j") return onRow ? "next" : "list";
  if (!onRow) return null;
  if (e.key === "ArrowUp" || e.key === "k") return "prev";
  if (e.key === "Home") return "first";
  if (e.key === "End") return "last";
  if (e.key === "Enter" && !e.repeat) return "open";
  return null;
}

/**
 * The key that folds the list of sessions away and brings it back: Ctrl+Shift+S, from anywhere, the message box too (it moves no
 * cursor). "fold" or null. A chord, so that no letter typed is ever taken; Shift so that no editing chord of a text box is.
 */
export function foldKey(e) {
  if (!e.ctrlKey || !e.shiftKey || e.metaKey || e.altKey || e.repeat || e.isComposing) return null;
  return e.code === "KeyS" || e.key === "S" || e.key === "s" ? "fold" : null;
}

// What a key does on a session's screen (a, s) and whether the message box is shut are the kit's (web/kit/screen.js).
export { screenKey, promptState } from "../kit/screen.js";
