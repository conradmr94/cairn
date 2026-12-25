// The kit's (web/kit/), shared by every theme.
// The session acts as the page words them: rename, fork, and rewind (F19, F20). Pure: text in,
// text and small records out, so each rule is tested without a page. The store (web/store.js) talks to the server; the
// view (view.js) puts these words on screen. Nothing here sends, binds a letter key, or builds HTML.
//
// Anything that comes from outside the page (a title, a file path from the dry run, a refusal's words) is shown through
// displayName, so a bidi or control character is visible and not obeyed.
import { displayName } from "./composer.js";
import { oneLine, count } from "./format.js";

/** The dry run names this many files; the head counts all of them and `more` says how many were left out. */
export const FILES_SHOWN = 30;

const plural = (n, one, many = `${one}s`) => `${count(n)} ${n === 1 ? one : many}`;

// ---- which prompts offer an act ---------------------------------------------------------------------------------------

const isMainPrompt = (i) => i && i.type === "prompt" && (i.agentId ?? null) === null && !i.source;

/**
 * The prompts of the main conversation that can be named (they carry a `promptId`): item id to { promptId, first }.
 * `first` is the first prompt of the conversation, as the server counts it (service.js findPrompt), named or not: the
 * first prompt has nothing before it, so it offers no fork-before and no conversation rewind. A subagent's prompt, a
 * notice the harness wrote as a prompt, and one the adapter gave no id are left out.
 * @returns {Map<string, { promptId: string, first: boolean }>}
 */
export function promptActs(items) {
  const out = new Map();
  if (!Array.isArray(items)) return out;
  let seen = false;
  for (const item of items) {
    if (!isMainPrompt(item)) continue;
    const first = !seen;
    seen = true;
    if (typeof item.promptId === "string" && item.promptId) out.set(item.id, { promptId: item.promptId, first });
  }
  return out;
}

/** Said on a row of a message that was sent while Claude was working: it has no id, so nothing can be forked or rewound to it. */
export const UNNAMED_WORDS = "This message cannot be forked or rewound to: it was sent while Claude was working, so it has no place to cut at.";

/** The prompts of the main conversation that the user typed and nothing can name (no `promptId`): a set of item ids. */
export function unnamedPrompts(items) {
  const out = new Set();
  if (!Array.isArray(items)) return out;
  for (const item of items) if (isMainPrompt(item) && !(typeof item.promptId === "string" && item.promptId)) out.add(item.id);
  return out;
}

/** Said where a rewind would be offered and every choice is already known to be shut. */
export const FORKED_FILES_WORDS = "Files cannot be put back in a forked session: Claude Code keeps no file record for the part it took from the original.";

/**
 * Whether a prompt's row offers a rewind at all. The first prompt of a forked session has nothing before it and no file
 * record, so every choice is shut: no button, and the words say why.
 * @returns {{ offered: boolean, why: string | null }}
 */
export function rewindOffer({ first = false, forked = false } = {}) {
  if (first && forked) return { offered: false, why: `Nothing comes before this first prompt, and ${FORKED_FILES_WORDS.charAt(0).toLowerCase()}${FORKED_FILES_WORDS.slice(1)}` };
  return { offered: true, why: null };
}

/** Whether no choice of the question is open. */
export const allShut = (choices) => !choices.some((c) => c.available);

/** What Escape does in the rewind question: "close" while it is looking or asking; "keep" once a press was made. */
export function rewindEscape(rw) {
  if (!rw) return "none";
  return rw.phase === "looking" || rw.phase === "asking" ? "close" : "keep";
}

/** Whether a question that arrives late may take the focus: only from itself, or from the button that opened it. */
export function mayRefocus(where) {
  return Boolean(where) && (where.inBox === true || where.onOpener === true);
}

/** A key held down so that it repeats: Enter or Space again is not a new press. */
export function isHeld(e) {
  return Boolean(e) && e.repeat === true && (e.key === "Enter" || e.key === " ");
}

/** Escape in a form closes it, unless it is part of composing text or has a modifier. */
export function closesForm(e) {
  return Boolean(e) && e.key === "Escape" && !e.isComposing && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey;
}

/**
 * A key pressed on a prompt's act buttons: only where the focus goes next. Never a letter, never Enter, Escape or a
 * modifier, so no key here changes anything. In a text field the arrows are the field's own.
 * @returns {"prev" | "next" | "first" | "last" | null}
 */
export function actsKey(e, { inField = false } = {}) {
  if (inField || !e || e.isComposing || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return null;
  switch (e.key) {
    case "ArrowUp":
      return "prev";
    case "ArrowDown":
      return "next";
    case "Home":
      return "first";
    case "End":
      return "last";
    default:
      return null;
  }
}

// ---- names ------------------------------------------------------------------------------------------------------------

/** A title on one line, cut to `max`, with hidden characters made visible. */
export const shownTitle = (title, max = 120) => displayName(oneLine(title, max));

/** The session's name for the header: its title, or words saying it has none. */
export function nameWords(title) {
  const t = typeof title === "string" ? title.trim() : "";
  return t ? shownTitle(t) : "(not named yet)";
}

// ---- the dry run in words ---------------------------------------------------------------------------------------------

const shownFiles = (files) => (Array.isArray(files) ? files.filter((f) => typeof f === "string") : []);

const OUTSIDE = "outside this session's folder";

/** What a files rewind does to the disk, in plain words: shown whenever files are a choice. */
export const FILE_EFFECT_WORDS = "Files Claude created since then are deleted. Other files are overwritten with their earlier content. Changes made by shell commands are not undone.";

/** How many files the dry run is about: the ones listed and the ones the server left out. */
export const shownCount = (preview) => (preview && preview.ok === true ? shownFiles(preview.files).length + asCount(preview.more) : 0);
const asCount = (n) => (Number.isInteger(n) && n > 0 ? n : 0);
const outsideOf = (preview) => new Set(Array.isArray(preview?.outside) ? preview.outside.filter((f) => typeof f === "string") : []);

/**
 * What a rewind to before a prompt would do, in words, from the dry run the store returned.
 * `first`: the prompt is the first of the conversation, which the conversation cannot be taken back to.
 * `files` are the paths the page shows (one that lies outside the session's folder says so beside it); `more` is how many
 * are not shown (the page's cut and the server's, when it cut the list) and `moreWords` says it; `outside` says how many lie
 * outside the folder.
 * `effects` is what a files rewind does to the disk (null when no file would change); `note` says files cannot be put back in a forked session.
 * @returns {{ head: string, files: string[], more: number, moreWords: string | null, outside: string | null, lines: string | null, conversation: string, warning: string | null, effects: string | null, note: string | null }}
 */
export function previewWords(preview, { first = false, forked = false } = {}) {
  const ok = Boolean(preview) && preview.ok === true;
  const canConversation = Boolean(preview) && preview.conversation === true && !first;
  const conversation = canConversation
    ? "The conversation can be taken back to before this prompt. That makes a new session; this session is kept as it is."
    : first
      ? "The conversation cannot be taken back: this is the first prompt, so nothing comes before it."
      : "The conversation cannot be taken back to before this prompt.";
  if (!ok) {
    const error = typeof preview?.error === "string" && preview.error.trim() ? displayName(preview.error.trim()) : "Could not ask what a rewind would change.";
    return { head: error, files: [], more: 0, moreWords: null, outside: null, lines: null, conversation, warning: null, effects: null, note: forked ? FORKED_FILES_WORDS : null };
  }
  const all = shownFiles(preview.files);
  const outsideSet = outsideOf(preview);
  const listed = asCount(preview.more);
  const n = all.length + listed;
  const added = Number.isFinite(preview.added) ? preview.added : 0;
  const removed = Number.isFinite(preview.removed) ? preview.removed : 0;
  const more = Math.max(0, all.length - FILES_SHOWN) + listed;
  const outsideN = all.filter((f) => outsideSet.has(f)).length;
  return {
    head: n === 0 ? "No file would change." : `${plural(n, "file")} would change.`,
    files: all.slice(0, FILES_SHOWN).map((f) => (outsideSet.has(f) ? `${displayName(f)} (${OUTSIDE})` : displayName(f))),
    more,
    moreWords: more > 0 ? `${count(more)} more ${more === 1 ? "file" : "files"} not listed` : null,
    outside: outsideN > 0 ? `${count(outsideN)} of these ${outsideN === 1 ? "lies" : "lie"} ${OUTSIDE}.` : null,
    lines: n === 0 ? null : `Putting them back would add ${plural(added, "line")} and remove ${plural(removed, "line")}.`,
    conversation,
    warning: n === 0 ? null : "Edits you made to these files yourself since then are lost too.",
    effects: n === 0 ? null : FILE_EFFECT_WORDS,
    note: null,
  };
}

/**
 * The three things a rewind can do, in a fixed order, none chosen for the user: each with its words, whether it is open,
 * and, when it is shut, why (the server's own words when it gave them).
 * @returns {{ value: "files" | "conversation" | "both", label: string, available: boolean, why: string | null }[]}
 */
export function rewindChoices(preview, { first = false, forked = false } = {}) {
  const ok = Boolean(preview) && preview.ok === true;
    let filesWhy = null;
  if (!preview) filesWhy = "The dry run could not be read.";
  else if (!ok) filesWhy = forked ? FORKED_FILES_WORDS : typeof preview.error === "string" && preview.error.trim() ? displayName(preview.error.trim()) : "The files cannot be put back.";
  else if (shownCount(preview) === 0) filesWhy = "No file would change, so there is nothing to put back.";
  let conversationWhy = null;
  if (first) conversationWhy = "This is the first prompt: nothing comes before it, so there is no conversation to take back.";
  else if (!preview) conversationWhy = "The dry run could not be read.";
  else if (preview.conversation !== true) conversationWhy = "Claude Code cannot take the conversation back to before this prompt.";
  const bothWhy = filesWhy ?? conversationWhy;
  return [
    { value: "files", label: "Put the files back, and keep the conversation as it is", available: filesWhy === null, why: filesWhy },
    { value: "conversation", label: "Take the conversation back into a new session, and leave the files as they are", available: conversationWhy === null, why: conversationWhy },
    { value: "both", label: "Put the files back and take the conversation back into a new session", available: bothWhy === null, why: bothWhy },
  ];
}

/** What a choice asks the server for; null for anything that is not one of the three. */
export function rewindRequest(value) {
  switch (value) {
    case "files":
      return { files: true, conversation: false };
    case "conversation":
      return { files: false, conversation: true };
    case "both":
      return { files: true, conversation: true };
    default:
      return null;
  }
}

/** What the confirming button says for the choice made (nothing chosen yet says so). */
export function confirmLabel(value) {
  switch (value) {
    case "files":
      return "Put the files back";
    case "conversation":
      return "Take the conversation back into a new session";
    case "both":
      return "Put the files back and take the conversation back into a new session";
    default:
      return "Choose what to rewind first";
  }
}

/** Said when the second look, at the press, is not what the question showed. Nothing was rewound. */
export const RECHECK_WORDS = "What the rewind would do has changed since the question was asked. Read it again: nothing was rewound.";

/** Said when the server took its own look at the press and the files were not the ones the question showed. Nothing was rewound. */
export const LIST_CHANGED_WORDS = "The files that would change are not the ones this question showed. The new list is below: nothing was rewound, and nothing will be until you choose again.";

/** Whether two dry runs say the same thing (the order of the files is not a difference). Nothing seen is nothing confirmed. */
export function samePreview(a, b) {
  if (!a || !b) return false;
  if ((a.ok === true) !== (b.ok === true)) return false;
  if ((a.conversation === true) !== (b.conversation === true)) return false;
  if (a.ok !== true) return (a.error ?? "") === (b.error ?? "");
  if (a.added !== b.added || a.removed !== b.removed) return false;
  if (asCount(a.more) !== asCount(b.more)) return false;
  const outA = [...outsideOf(a)].sort();
  const outB = [...outsideOf(b)].sort();
  if (outA.length !== outB.length || outA.some((f, i) => f !== outB[i])) return false;
  const x = [...shownFiles(a.files)].sort();
  const y = [...shownFiles(b.files)].sort();
  return x.length === y.length && x.every((f, i) => f === y[i]);
}

// ---- the marker in the log --------------------------------------------------------------------------------------------

const LEFT_SHOWN = FILES_SHOWN;

/** What was not put back, in words (empty when all of it was): files Claude Code left alone (`skipped`: a link is or was in the way, or it could not
    make or read its copy of the file; it gives one count for all of these), and paths that still differ. */
function notRestored({ skipped, left, unchecked }) {
  const alone = asCount(skipped);
  const paths = shownFiles(left);
  const parts = [];
  if (alone > 0) parts.push(`${plural(alone, "file")} ${alone === 1 ? "was" : "were"} not restored: Claude Code leaves a file as it is when there is a link in the way, or when it has no safe copy of it.`);
  if (paths.length > 0) {
    const more = paths.length > LEFT_SHOWN ? ` and ${count(paths.length - LEFT_SHOWN)} more` : "";
    parts.push(`${plural(paths.length, "file")} still ${paths.length === 1 ? "differs" : "differ"} from how ${paths.length === 1 ? "it was" : "they were"} before that prompt: ${paths.slice(0, LEFT_SHOWN).map(displayName).join(", ")}${more}.`);
  }
  if (unchecked === true) parts.push("It could not be confirmed that all of them were put back: Claude Code was not able to look again.");
  return parts.join(" ");
}

/** What the page says once the files were put back and the conversation stayed: how many, and anything that was not. */
export function putBackWords({ count: n = 0, skipped = 0, left = [], unchecked = false } = {}) {
  const rest = notRestored({ skipped, left, unchecked });
  const done = rest ? `${plural(n, "file")} ${n === 1 ? "was" : "were"} put back to before that prompt, but not all of it.` : `${plural(n, "file")} ${n === 1 ? "was" : "were"} put back to before that prompt.`;
  return `${done}${rest ? ` ${rest}` : ""} The conversation was not changed.`;
}

/**
 * The log's note that files were put back: what, how many lines, what was not put back, and that the conversation was not
 * changed. `failed`: the restore stopped partway, so files may be half put back; `unchecked`: the look afterwards failed, so
 * it is not known that all were put back. It is live only (the state does not keep it for a reload), and says so.
 * @returns {{ head: string, detail: string }}
 */
export function rewoundWords(item) {
  const all = shownFiles(item?.files);
  const outsideSet = outsideOf(item);
  const listed = asCount(item?.more);
  const n = all.length + listed;
  const failed = item?.failed === true;
  const added = Number.isFinite(item?.added) ? item.added : 0;
  const removed = Number.isFinite(item?.removed) ? item.removed : 0;
  const shown = all.slice(0, FILES_SHOWN).map((f) => (outsideSet.has(f) ? `${displayName(f)} (${OUTSIDE})` : displayName(f))).join(", ");
  const unlisted = Math.max(0, all.length - FILES_SHOWN) + listed;
  const more = unlisted > 0 ? ` and ${count(unlisted)} more ${unlisted === 1 ? "file" : "files"} not listed` : "";
  const rest = notRestored(item ?? {});
  let what;
  if (failed) what = `Of ${plural(n, "file")}${n ? `: ${shown}${more}` : ""}, some may be put back and some not, and a file may be half put back. Look at them before going on.`;
  else if (n === 0) what = "No file had to change.";
  else what = `${plural(n, "file")}: ${shown}${more}. Putting them back added ${plural(added, "line")} and removed ${plural(removed, "line")}.`;
  const head = failed
    ? "The restore stopped partway: some files may be half put back."
    : item?.unchecked === true && !rest.includes("still differ") && !(asCount(item?.skipped) > 0)
      ? "Files were put back to before a prompt, but it could not be confirmed that all were."
      : rest
        ? "Files were put back to before a prompt, but not all of it."
        : "Files were put back to before a prompt.";
  return {
    head,
    detail: `${what}${rest && !failed ? ` ${rest}` : ""} The conversation was not changed. This note is only in this view while it is open: it is not saved, so it will not be there after a reload.`,
  };
}
