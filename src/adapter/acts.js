// Session acts (PLAN-2026-12-07-2, E2): what cairn checks itself before the SDK is asked to rename, fork or rewind.
// Shared by the Claude adapter, the fake adapter and the session service, so all of them refuse the same things.
import path from "node:path";

export const TITLE_MAX = 200;

/** A title that is not acceptable. The message is for the user. */
export class BadTitle extends Error {
  constructor(message) {
    super(message);
    this.name = "BadTitle";
  }
}

/** The act cannot be done, and `message` says why in words (a first prompt has nothing before it; the SDK has no checkpoint). */
export class ActRefused extends Error {
  /** @param {string} message @param {string} [code]  "first_prompt" | "no_such_prompt" | "cannot_rewind" | "tool_call" | string */
  constructor(message, code = "refused") {
    super(message);
    this.name = "ActRefused";
    this.code = code;
  }
}

// A line ends at any of these (the SDK stores a title as one line of a file, and thinly validates it).
const LINE_BREAK = /[\n\r\v\f\u0085\u2028\u2029\0]/;
// The rest of the C0 and C1 controls (ESC, BEL, DEL, the single-character CSI U+009B ...), a tab included: a title is plain text.
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
// Characters that reorder what is shown around them (embeddings, overrides and isolates): a title could not be read as written.
const BIDI = /[\u202a-\u202e\u2066-\u2069]/;
// A surrogate half with no partner: not text, and it would not survive being written to a file.
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
// What shows nothing: white space, zero-width and other format characters, and the fillers that draw blank.
const INVISIBLE = /[\p{White_Space}\p{Cf}\p{Default_Ignorable_Code_Point}\u2800\u3164\u115f\u1160]/gu;

/**
 * The title as it will be stored: trimmed, 1 to 200 characters, one line, plain text. Throws BadTitle (in words) otherwise.
 * Refused: control characters (a tab too), bidi controls, lone surrogates, and a title with no visible character.
 * A title is never changed beyond trimming it.
 * @param {unknown} title
 * @returns {string}
 */
export function checkTitle(title) {
  if (typeof title !== "string") throw new BadTitle("A title must be text.");
  const clean = title.trim();
  if (!clean) throw new BadTitle("A title cannot be empty.");
  if ([...clean].length > TITLE_MAX) throw new BadTitle(`A title can be at most ${TITLE_MAX} characters.`);
  if (LINE_BREAK.test(clean)) throw new BadTitle("A title must be on one line.");
  if (CONTROL.test(clean)) throw new BadTitle("A title cannot contain control characters.");
  if (BIDI.test(clean)) throw new BadTitle("A title cannot contain characters that change the direction of the text.");
  if (LONE_SURROGATE.test(clean)) throw new BadTitle("A title must be valid text.");
  if (!clean.replace(INVISIBLE, "")) throw new BadTitle("A title needs at least one visible character.");
  return clean;
}

/** The most files a preview, an answer and a marker carry; the rest are counted (`more`). */
export const MAX_FILES = 200;

/** A path that is not inside the session's folder (it is still absolute after relativeTo). */
export const isOutside = (file) => typeof file === "string" && path.isAbsolute(file);

/** `file` relative to `cwd` when it is inside it, else as it was given. */
export function relativeTo(cwd, file) {
  if (typeof file !== "string" || !cwd || !path.isAbsolute(file)) return file;
  const rel = path.relative(cwd, file);
  return rel && !rel.startsWith("..") && !path.isAbsolute(rel) ? rel.split(path.sep).join("/") : file;
}

/**
 * What an SDK `rewindFiles` answer says, in cairn's shape: { canRewind, error?, files, added, removed, skipped }.
 * `folder` makes the paths relative where they are inside it.
 */
export function rewindAnswer(r, folder) {
  const files = Array.isArray(r?.filesChanged) ? r.filesChanged.filter((f) => typeof f === "string").map((f) => relativeTo(folder, f)) : [];
  const n = (v) => (Number.isFinite(v) ? v : 0);
  return {
    canRewind: r?.canRewind === true,
    ...(typeof r?.error === "string" && r.error ? { error: r.error } : {}),
    files,
    added: n(r?.insertions),
    removed: n(r?.deletions),
    skipped: n(r?.skippedLinks), // a real restore says only this (links it did not follow); a dry run has none
  };
}
