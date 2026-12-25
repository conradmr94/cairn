// The kit's (web/kit/), shared by every theme.
// What changed in a session's folder, as the page words it. Pure: the server's list and a file's diff go
// in, words and rows come out, so each rule is tested without a page. The server builds the list with git (src/session/changes.js) and
// the store fetches it; nothing here runs git, writes anything or builds HTML.
//
// What the server sends (the code is the spec):
//   list   { basis, files: [{ path, status, added, removed, from?, untracked?, binary?, partial? }], truncated }
//          or, when there is no list to give, 200 with { basis, files: [], truncated: false, unavailable: <words>, reason }
//   file   { path, diff, truncated, binary? }, or 409 { error, reason } when there is no list to take it from
// Every word the server sends is shown as it was sent, through displayName (a file name or a message could hide a character).
import { displayName } from "./composer.js";
import { count } from "./format.js";

/** Said when the server's list does not carry its own basis sentence. The server's is always used when it is there. */
export const BASIS_FALLBACK = "These are the uncommitted changes in this folder, compared with the last commit.";

const STATUS = {
  modified: "Modified",
  added: "Added",
  deleted: "Deleted",
  renamed: "Renamed",
  unmerged: "Unmerged (a conflict)",
};

/** A file's status as a word. A status Undivided does not know is shown as sent, never guessed. */
export function statusLabel(file) {
  const base = Object.hasOwn(STATUS, file?.status) ? STATUS[file.status] : displayName(String(file?.status ?? "Changed"));
  if (file?.status === "added" && file.untracked === true) return "New (not tracked by git)";
  return base;
}

/** The counts of a file in words: "2 lines added, 1 removed", or that it is a binary file with no counts. */
export function countWords(file) {
  if (file?.binary === true) return "binary file, no line counts";
  const a = Number.isFinite(file?.added) ? file.added : 0;
  const r = Number.isFinite(file?.removed) ? file.removed : 0;
  const lines = (n) => `${count(n)} ${n === 1 ? "line" : "lines"}`;
  return `${lines(a)} added, ${count(r)} removed${file?.partial === true ? " (counted from the start of the file only)" : ""}`;
}

/** The short form shown on the row: "+2 -1", or "binary". Always together with the words of countWords (as the row's label). */
export function countShort(file) {
  if (file?.binary === true) return "binary";
  const a = Number.isFinite(file?.added) ? file.added : 0;
  const r = Number.isFinite(file?.removed) ? file.removed : 0;
  return `+${count(a)} -${count(r)}${file?.partial === true ? " (partly counted)" : ""}`;
}

/** One row of the list: the name as shown, the status, the counts, and what the button says to a screen reader. */
export function fileRow(file) {
  const path = displayName(file?.path ?? "");
  const status = statusLabel(file);
  const from = file?.status === "renamed" && typeof file.from === "string" && file.from ? `from ${displayName(file.from)}` : "";
  const short = countShort(file);
  const label = `${path}: ${status}${from ? `, ${from}` : ""}, ${countWords(file)}. Show what changed.`;
  return { path, status, from, short, label };
}

/**
 * The line over the list: how many files, or why there are none. `list` is the server's answer (see above).
 * @returns {{ kind: "files" | "none" | "unavailable", text: string }}
 */
export function listSummary(list) {
  if (!list || typeof list !== "object") return { kind: "unavailable", text: "No list of changes was read." };
  if (typeof list.unavailable === "string" && list.unavailable) return { kind: "unavailable", text: displayName(list.unavailable) };
  const n = Array.isArray(list.files) ? list.files.length : 0;
  if (n === 0) return { kind: "none", text: "There are no uncommitted changes in this folder." };
  const cut = list.truncated === true ? "the first " : "";
  return { kind: "files", text: `${cut}${count(n)} ${n === 1 ? "file" : "files"} changed.` };
}

/** Said when the list is cut: how many are shown and that there are more. */
export function truncatedWords(list) {
  if (list?.truncated !== true) return null;
  const n = Array.isArray(list.files) ? list.files.length : 0;
  return `Only the first ${count(n)} files are listed; there are more changed files than this page asks the server for.`;
}

/** The basis, in the server's words, or the fallback. Shown always, above the list. */
export function basisWords(list) {
  return typeof list?.basis === "string" && list.basis ? displayName(list.basis) : BASIS_FALLBACK;
}

/**
 * Why a lookup did not work, in words: the server's own `error` or `unavailable`, and when it said nothing, what it was.
 * `result` is what the store returned ({ ok: false, error, status? }).
 */
export function problemWords(result, what = "the changes") {
  const words = typeof result?.error === "string" && result.error ? result.error : typeof result?.unavailable === "string" ? result.unavailable : "";
  if (words) return displayName(words);
  return `Could not read ${what}.`;
}

/** What to say under a diff: that it is cut, that it is binary, that it is empty. null when there is nothing to add. */
export function diffNote(result) {
  if (result?.binary === true) return "This is a binary file: git shows no text for it, so there is nothing to read here.";
  if (typeof result?.diff === "string" && result.diff === "") return "Git shows no text changes for this file.";
  if (result?.truncated === true) return "This diff is cut here: it is longer than the server sends, so the rest is not shown.";
  return null;
}

// ---- the diff, line by line ---------------------------------------------------------------------------------------------------------------------------------

/** Where a hunk is, in words, from git's own line for it ("@@ -10,6 +10,8 @@ function slackAt(") -> "Line 10, in function slackAt("). */
function hunkWords(line, show) {
  const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,(\d+))? @@ ?(.*)$/.exec(line);
  if (!m) return show(line); // three-way, or not git's: as it came
  const at = m[3] === "0" ? m[1] : m[2]; // a hunk that only takes away: where it was
  return `Line ${count(Math.max(1, Number(at)))}${m[4].trim() ? `, in ${show(m[4].trim())}` : ""}`;
}

/**
 * The diff's lines with what each is: "head" (the lines git writes before the first hunk), "hunk" (@@: where the lines after it are, in words),
 * "add" (+), "remove" (-), "context" (a line that did not change), "note" (\ No newline at end of file). `mark` is the text of the column that
 * tells them apart without colour: "+", "-", " " (context), or "" (head, hunk and note). Tabs become four spaces and hidden characters are made
 * visible (displayName); a trailing line break gives no empty last row.
 * @returns {Array<{ kind: string, mark: string, text: string }>}
 */
export function diffRows(diff) {
  if (typeof diff !== "string" || diff === "") return [];
  const lines = diff.split("\n");
  if (lines.at(-1) === "") lines.pop();
  const rows = [];
  let inHunk = false;
  const show = (t) => displayName(t.replace(/\t/g, "    "));
  for (const line of lines) {
    if (line.startsWith("@@")) {
      inHunk = true;
      rows.push({ kind: "hunk", mark: "", text: hunkWords(line, show) });
    } else if (line.startsWith("diff --git ") || (!inHunk && !/^[-+ \\]/.test(line))) {
      inHunk = false;
      rows.push({ kind: "head", mark: "", text: show(line) });
    } else if (!inHunk && (line.startsWith("---") || line.startsWith("+++"))) {
      rows.push({ kind: "head", mark: "", text: show(line) });
    } else if (line.startsWith("\\")) {
      rows.push({ kind: "note", mark: "", text: show(line) });
    } else if (line.startsWith("+")) {
      rows.push({ kind: "add", mark: "+", text: show(line.slice(1)) });
    } else if (line.startsWith("-")) {
      rows.push({ kind: "remove", mark: "-", text: show(line.slice(1)) });
    } else if (line.startsWith(" ")) {
      rows.push({ kind: "context", mark: " ", text: show(line.slice(1)) });
    } else {
      rows.push({ kind: "context", mark: " ", text: show(line) });
    }
  }
  return rows;
}

/** How many diff rows are drawn first, and how many each "show more" adds: a long diff must not freeze the page. */
export const DIFF_FIRST = 1500;
export const DIFF_CHUNK = 3000;

/** The words of the button that adds more rows. */
export function moreRowsWords(left) {
  return left <= DIFF_CHUNK ? `Show the last ${count(left)} lines` : `Show ${count(DIFF_CHUNK)} more lines (${count(left)} not shown)`;
}
