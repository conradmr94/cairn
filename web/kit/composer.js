// The kit's (web/kit/), shared by every theme.
// The message box's logic as plain functions: which images may be attached, what opens the `@` file picker and the
// `/` command picker, how they are filtered and what picking puts in the box, and which key does what in which
// state. No DOM, no network, so it is all tested without a page (test/web-view.test.js).
//
// Nothing here sends anything. A picked command or file is only text in the box until the user sends it.
// The image limits are the server's (src/adapter/images.js); a test holds the two lists of numbers together.

// ---- images (F6) --------------------------------------------------------------------------------------------

/** The types the server takes. */
export const IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];
/** At most this many images with one prompt. */
export const MAX_IMAGES = 5;
/** One image, as base64 characters (the server counts what is sent, not the file). */
export const MAX_IMAGE_BASE64 = 5 * 1024 * 1024;
/** All of a prompt's images together, as base64 characters. */
export const MAX_TOTAL_IMAGE_BASE64 = 15 * 1024 * 1024;

// ---- names as they are shown ---------------------------------------------------------------------------------------

// Bidi controls and control characters are not drawn as themselves: a file or command name could otherwise display as a
// different name (an "exe" reversed to look like ".txt"). What is inserted into the box or sent is always the real name.
// Nor is anything drawn for a character Unicode says to ignore (a Hangul filler, a variation selector, a tag letter), or for the blank Braille
// pattern: words could be carried in them that nobody sees. Only the mark that makes an emoji of the sign before it may stay as it is.
const UNSAFE_TO_SHOW = /(?:(?<![\p{Extended_Pictographic}0-9#*])\uFE0F|(?!\uFE0F)[\u0000-\u001F\u007F-\u009F\u2028\u2029\u2800\uFFF9-\uFFFB\p{Default_Ignorable_Code_Point}])+/gu;
/** The visible stand-in for a character that is not shown. */
export const PLACEHOLDER = "\uFFFD";
const RUN = 4; // more of them in a row than this are counted, not drawn one by one
const standIn = (run) => {
  const n = [...run].length;
  return n > RUN ? `${PLACEHOLDER}[${n} characters that cannot be seen]` : PLACEHOLDER.repeat(n);
};

/** A name as it may be displayed: characters that draw nothing, or turn the text around, replaced by a visible placeholder. */
export const displayName = (name) => String(name ?? "").replace(UNSAFE_TO_SHOW, standIn);

/** Writes `text` into `node` only when it differs, so a screen reader is not told the same thing again. True when it wrote. */
export function setTextIfChanged(node, text) {
  if (node.textContent === text) return false;
  node.textContent = text;
  return true;
}

const TYPE_NAMES = { "image/png": "PNG", "image/jpeg": "JPEG", "image/gif": "GIF", "image/webp": "WebP" };
const MAX_RAW = Math.floor((MAX_IMAGE_BASE64 * 3) / 4);

/** How many base64 characters `bytes` bytes become. */
export const base64Size = (bytes) => 4 * Math.ceil(Math.max(0, bytes) / 3);

const trimmed = (v) => String(v).replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");
const figure = (v) => trimmed(v < 10 ? v.toFixed(2) : v.toFixed(1));

/** "812 bytes", "1.5 KiB", "3.75 MiB". */
export function sizeWords(bytes) {
  const n = Math.max(0, Number(bytes) || 0);
  if (n === 1) return "1 byte";
  if (n < 1024) return `${n} bytes`;
  if (n < 1024 * 1024) return `${figure(n / 1024)} KiB`;
  return `${figure(n / (1024 * 1024))} MiB`;
}

/** "PNG", "JPEG", "GIF", "WebP"; any other type as it is; none as words. */
export function typeWords(mediaType) {
  if (typeof mediaType !== "string" || !mediaType) return "a file of unknown type";
  return TYPE_NAMES[mediaType] ?? mediaType;
}

/** What a chip says under its name: the type and the size, in words. */
export const chipWords = (image) => `${typeWords(image.mediaType)}, ${sizeWords(image.bytes)}`;

/** The Attach button's words: how many are attached, out of how many a prompt can carry. */
export const attachLabel = (count) => (count > 0 ? `Attach another image (${count} of ${MAX_IMAGES})` : "Attach image");

/** A chip's Remove button for a screen reader: the name, the words, and its place, so two of one name differ. */
export function removeLabel(image, index, total) {
  const name = displayName(image.name);
  const shown = name.length > 60 ? `${name.slice(0, 59)}\u2026` : name;
  return `Remove ${shown} (${chipWords(image)}), image ${index + 1} of ${total}`;
}

/** What was dropped, as [{ file, isDirectory }]: the files to try, and the names of the folders (which are refused). */
export function splitDropped(entries) {
  const files = [];
  const folders = [];
  for (const e of Array.isArray(entries) ? entries : []) {
    if (e?.isDirectory) folders.push(e.file?.name ?? "");
    else if (e?.file) files.push(e.file);
  }
  return { files, folders };
}

/** The most a dropped file that is not an image may hold (the server keeps a copy when it is not in the session's folder). */
export const MAX_DROP_BYTES = 10 * 1024 * 1024;

/** Whether a dropped or chosen file goes with the prompt as an image; any other file is named in the message by its path. */
export const isImageFile = (file) => IMAGE_TYPES.includes(file?.type);

/** What goes in the message box for a dropped file: `@path` for one in the session's folder, the path itself for a copy. */
export function dropWords(path, original) {
  const quoted = /\s/.test(path) ? `"${path}"` : path;
  return original && quoted === path ? `@${path}` : quoted;
}

/** `piece` put into `text` at `cursor`, with a space on each side where there is none. @returns {{ text: string, cursor: number }} */
export function insertAtCursor(text, cursor, piece) {
  const at = Math.max(0, Math.min(Number.isInteger(cursor) ? cursor : text.length, text.length));
  const before = text.slice(0, at);
  const after = text.slice(at);
  const head = before + (before && !/\s$/.test(before) ? " " : "") + piece + " ";
  return { text: head + after.replace(/^ /, ""), cursor: head.length };
}

/** Why a dropped folder is not attached. */
export const folderWhy = (name) => `"${displayName(name) || "This item"}" is a folder. Undivided takes files, not folders: drop the files themselves.`;

/**
 * Whether `candidate` ({ name, mediaType, bytes }) may join the images already attached (`current`, each with `bytes`).
 * `why` is in plain words and names the file.
 * @returns {{ ok: true } | { ok: false, why: string }}
 */
export function checkAttach(current, candidate) {
  const name = `"${displayName(candidate.name) || "this file"}"`;
  if (!IMAGE_TYPES.includes(candidate.mediaType)) return { ok: false, why: `${name} is not an image Undivided can send (${typeWords(candidate.mediaType)}). Use PNG, JPEG, GIF or WebP.` };
  if (!(candidate.bytes > 0)) return { ok: false, why: `${name} is empty.` };
  if (base64Size(candidate.bytes) > MAX_IMAGE_BASE64) {
    return { ok: false, why: `${name} is ${sizeWords(candidate.bytes)}. One image can be at most ${sizeWords(MAX_RAW)} (${sizeWords(MAX_IMAGE_BASE64)} once it is prepared for sending).` };
  }
  if (current.length >= MAX_IMAGES) return { ok: false, why: `${name} would be image ${current.length + 1}; a prompt can carry at most ${MAX_IMAGES}. Remove one first.` };
  const total = current.reduce((sum, i) => sum + base64Size(i.bytes), 0) + base64Size(candidate.bytes);
  if (total > MAX_TOTAL_IMAGE_BASE64) return { ok: false, why: `${name} would take the images over ${sizeWords(MAX_TOTAL_IMAGE_BASE64)} together (as they are sent). Remove one first.` };
  return { ok: true };
}

/** Several candidates at once, in order: those that fit, and the reason for each that does not. */
export function attachAll(current, candidates) {
  const have = [...current];
  const accepted = [];
  const refused = [];
  for (const c of candidates) {
    const r = checkAttach(have, c);
    if (r.ok) {
      have.push(c);
      accepted.push(c);
    } else refused.push({ name: c.name, why: r.why });
  }
  return { accepted, refused };
}

/** The images waiting for the next prompt. Each keeps whatever the caller gave it (the file) and gets an id. */
export function createAttachments() {
  let items = [];
  let n = 0;
  return {
    add(candidates) {
      const { accepted, refused } = attachAll(items, candidates);
      const added = accepted.map((c) => ({ ...c, id: `img${++n}` }));
      items = [...items, ...added];
      return { added, refused };
    },
    remove(id) {
      const before = items.length;
      items = items.filter((i) => i.id !== id);
      return items.length !== before;
    },
    list: () => [...items],
    /** Takes images that were attached before, as they were. */
    put(list) {
      items = [...items, ...list];
    },
    /** Empties the list and hands back what was in it. */
    clear() {
      const gone = items;
      items = [];
      return gone;
    },
  };
}

/**
 * What a paste should attach: the image files on the clipboard, unless it also carries text (a copied table comes with a
 * picture of itself; the words are what was meant, and they paste as they always did). `files`: [{ type }], `types`: the
 * clipboard's data types.
 */
export function pastedImages(files, types) {
  const images = (Array.isArray(files) ? files : []).filter((f) => typeof f?.type === "string" && f.type.startsWith("image/"));
  if (Array.isArray(types) && types.includes("text/plain")) return [];
  return images;
}

/** Whether there is something to send: words, or at least one image. */
export const sendable = (text, imageCount) => (typeof text === "string" && text.trim().length > 0) || imageCount > 0;

/**
 * The box after a message was refused: the refused words go back in front of anything typed since, and neither is dropped.
 * `current`: what is in the box now, `cursor`: where the cursor is in it. The cursor stays where it was in the new text.
 */
export function mergeRefused(refused, current, cursor = 0) {
  const r = typeof refused === "string" ? refused : "";
  const c = typeof current === "string" ? current : "";
  if (!c) return { text: r, cursor: r.length };
  if (!r) return { text: c, cursor: Math.min(Math.max(cursor, 0), c.length) };
  const sep = /\s$/.test(r) ? "" : "\n";
  return { text: r + sep + c, cursor: r.length + sep.length + Math.min(Math.max(cursor, 0), c.length) };
}

/** What a prompt in the log says of its images (the state carries each one's type and size, never the picture). Null for none. */
export function imagesWords(images) {
  if (!Array.isArray(images) || !images.length) return null;
  const list = images.map(chipWords).join("; ");
  return `${images.length} image${images.length === 1 ? "" : "s"} went with this prompt: ${list}.`;
}

// ---- what opens a picker --------------------------------------------------------------------------------------

const isSpace = (c) => /\s/.test(c);

/**
 * The picker the cursor is in, or null.
 *   command: the message starts with "/" and the cursor is in its first word. The word is the query.
 *   file:    the cursor is in a word that starts with "@" (the "@" is first, or follows a space or new line).
 * `start` and `end` span the whole word, including the part after the cursor; what picking replaces.
 * @returns {{ kind: "command" | "file", start: number, end: number, query: string } | null}
 */
export function composerTrigger(text, cursor) {
  if (typeof text !== "string") return null;
  const c = Math.min(Math.max(Number.isInteger(cursor) ? cursor : text.length, 0), text.length);
  const wordEnd = (from) => {
    let end = from;
    while (end < text.length && !isSpace(text[end])) end++;
    return end;
  };
  if (text[0] === "/") {
    const end = wordEnd(0);
    if (c >= 1 && c <= end) return { kind: "command", start: 0, end, query: text.slice(1, c) };
  }
  let start = c;
  while (start > 0 && !isSpace(text[start - 1])) start--;
  if (text[start] === "@" && start < c) return { kind: "file", start, end: wordEnd(c), query: text.slice(start + 1, c) };
  return null;
}

/** No picker, nothing dismissed. */
export const closedPicker = Object.freeze({ trigger: null, dismissed: null, index: 0 });

const same = (a, b) => a.kind === b.kind && a.start === b.start;

/**
 * The picker after the text or the cursor changed. A word whose picker was closed with Esc stays closed while only the
 * cursor moves in it, and opens again when the text is typed in (`typed`); the choice moved to is kept while the query is
 * the same, and goes back to the top when it changes. `prev`: { trigger, dismissed, index }.
 */
export function pickerUpdate(prev, text, cursor, { typed = false } = {}) {
  const t = composerTrigger(text, cursor);
  if (!t) return closedPicker;
  if (prev.dismissed && same(prev.dismissed, t) && !typed) return { trigger: null, dismissed: prev.dismissed, index: 0 };
  const keep = prev.trigger && same(prev.trigger, t) && prev.trigger.query === t.query;
  return { trigger: t, dismissed: null, index: keep ? prev.index : 0 };
}

/** Esc: close the picker that is open, and keep it closed for that word. */
export function pickerDismiss(prev) {
  if (!prev.trigger) return prev;
  return { trigger: null, dismissed: { kind: prev.trigger.kind, start: prev.trigger.start }, index: 0 };
}

/** Up or down, wrapping round. An index left over from a longer list is first brought back to the last. */
export function moveIndex(index, count, direction) {
  if (!(count > 0)) return 0;
  const at = Math.min(Math.max(index, 0), count - 1);
  return direction === "prev" ? (at - 1 + count) % count : (at + 1) % count;
}

// ---- slash commands (F8) -----------------------------------------------------------------------------------------

/** The commands to offer: the session's own list when it is known, else the adapter's. Never one Undivided made up. */
export function commandList(meta) {
  if (Array.isArray(meta?.sessionCommands)) return meta.sessionCommands;
  if (Array.isArray(meta?.capabilities?.commands)) return meta.capabilities.commands;
  return [];
}

const wordStart = /[\p{L}\p{N}]/u;

/** Whether a description says `q`: anywhere for 4 or more characters, else only at the start of one of its words. */
function describes(description, q) {
  const d = description.toLowerCase();
  if (q.length >= 4) return d.includes(q);
  for (let i = d.indexOf(q); i !== -1; i = d.indexOf(q, i + 1)) if (i === 0 || !wordStart.test(d[i - 1])) return true;
  return false;
}

/**
 * The commands that match what was typed after the "/": a name that is the query, then names that start with it, then
 * names that contain it, then descriptions that say it (only for 4 or more characters, or at the start of a word).
 * Within a group the shorter name first, then by name. Names that start with "_" come last, unless it was typed.
 * Nothing typed is all of them, by name. The label and description are for showing (see displayName); `name` and `insert` are real.
 * @returns {Array<{ name: string, insert: string, label: string, hint: string, description: string }>}
 */
export function commandChoices(commands, query = "") {
  const q = String(query).toLowerCase();
  const demote = !q.startsWith("_");
  const out = [];
  for (const row of Array.isArray(commands) ? commands : []) {
    if (!row || typeof row.name !== "string" || !row.name) continue;
    const name = row.name.toLowerCase();
    const description = typeof row.description === "string" ? row.description : "";
    const hint = typeof row.argumentHint === "string" ? row.argumentHint : "";
    let rank;
    if (!q) rank = 0;
    else if (name === q) rank = 0;
    else if (name.startsWith(q)) rank = 1;
    else if (name.includes(q)) rank = 2;
    else if (describes(description, q)) rank = 3;
    else continue;
    out.push({
      last: demote && name.startsWith("_") ? 1 : 0,
      rank,
      length: q ? name.length : 0,
      key: name,
      choice: { name: row.name, insert: `/${row.name}`, label: displayName(`/${row.name}${hint ? ` ${hint}` : ""}`), hint: displayName(hint), description: displayName(description) },
    });
  }
  out.sort((a, b) => a.last - b.last || a.rank - b.rank || a.length - b.length || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return out.map((o) => o.choice);
}

/** The files the picker offers, for showing: `value` is what picking inserts (the real path), `label` what is drawn. */
export const fileChoices = (paths) => (Array.isArray(paths) ? paths : []).map((p) => ({ value: `@${p}`, label: displayName(p), note: "" }));

/** A list of picker rows as one string, so a redraw can tell whether the rows themselves changed or only the choice. */
export const rowsSignature = (rows) => JSON.stringify(rows.map((r) => [r.value, r.label, r.note]));

// ---- what picking puts in the box ----------------------------------------------------------------------------------

/**
 * The text and cursor after picking: `value` ("/name" or "@path") replaces the word the picker was for, a space follows
 * it (unless one is already there), and the cursor lands after that space. Only text; nothing is sent.
 */
export function insertPick(text, trigger, value) {
  const after = text.slice(trigger.end);
  const head = text.slice(0, trigger.start) + value;
  return { text: head + (after.startsWith(" ") ? "" : " ") + after, cursor: head.length + 1 };
}

/** The line under the picker: what is there, and what the keys do. */
export function pickerWords({ kind, count, loading, error, truncated, query }) {
  if (kind === "command") {
    if (count > 0) return `${count} command${count === 1 ? "" : "s"}. Up and Down choose, Enter or Tab put it in the box, Esc closes. Nothing is sent until you press Enter again.`;
    if (query) return `No command matches /${displayName(query)}. Enter sends it as you typed it.`;
    return "This session lists no commands. Enter sends what you typed.";
  }
  if (error) return `Could not list the files: ${error}. Enter sends your message as it is.`;
  if (loading) return "Looking for files... Esc closes this.";
  if (count > 0) {
    const more = truncated ? ` Only the first ${count} are shown: type more to narrow them.` : "";
    return `${count} file${count === 1 ? "" : "s"} match. Up and Down choose, Enter or Tab put the name in the box, Esc closes.${more}`;
  }
  if (query) return `No file matches "${displayName(query)}". Enter sends your message as it is.`;
  return "This folder has no files to list. Enter sends your message as it is.";
}

// ---- keys ------------------------------------------------------------------------------------------------------------

/**
 * What a key pressed in the message box does: "send" | "pick" | "next" | "prev" | "close" | "hold" (it is taken and
 * does nothing) | null (the browser's own).
 *
 * While a picker has something to pick, Enter and Tab pick, and Enter never sends. While one is still looking, Enter
 * does nothing. A picker with nothing in it leaves Enter to send what is typed. A held Enter acts once.
 * Esc is the box's only while a picker is showing; otherwise it is the page's, and stops the turn.
 *
 * @param {{ key: string, keyCode?: number, ctrlKey?: boolean, metaKey?: boolean, altKey?: boolean, shiftKey?: boolean, repeat?: boolean, isComposing?: boolean }} e
 * @param {{ visible: boolean, count: number, loading: boolean }} picker `visible`: a picker is showing; `count`: choices in it
 */
export function boxKeyAction(e, { visible, count, loading }) {
  if (e.isComposing || e.keyCode === 229) return null;
  const alone = !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey;
  const choices = visible && count > 0;
  switch (e.key) {
    case "Enter":
      if (e.shiftKey) return null;
      if (e.repeat) return "hold";
      if (choices) return "pick";
      if (visible && loading) return "hold";
      return "send";
    case "Tab":
      return choices && alone ? "pick" : null;
    case "ArrowDown":
      return choices && alone ? "next" : null;
    case "ArrowUp":
      return choices && alone ? "prev" : null;
    case "Escape":
      return visible ? "close" : null;
    default:
      return null;
  }
}

/** What Esc does anywhere on the page is the kit's (web/kit/keys.js), as every theme's keys are. */
export { escapeAction } from "./keys.js";

// ---- asking for file names ----------------------------------------------------------------------------------------------

/**
 * Asks for file names as the user types: waits for a pause, asks once for the last thing typed, and drops any answer
 * that is not for the newest question. `run(query)` resolves { ok, files?, truncated?, error? }; a throw is an answer in words.
 */
export function createLookup({ run, onResult, debounceMs = 120, setTimer = (fn, ms) => globalThis.setTimeout(fn, ms), clearTimer = (t) => globalThis.clearTimeout(t) }) {
  let latest = 0;
  let timer = null;
  return {
    ask(query) {
      const mine = ++latest;
      clearTimer(timer);
      timer = setTimer(async () => {
        timer = null;
        let answer;
        try {
          answer = await run(query);
        } catch (e) {
          answer = { ok: false, error: e?.message ?? String(e) };
        }
        if (mine === latest) onResult(query, answer);
      }, debounceMs);
    },
    /** Nothing asked so far is wanted any more. */
    cancel() {
      latest++;
      clearTimer(timer);
      timer = null;
    },
  };
}
