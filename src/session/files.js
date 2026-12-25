// File names for the composer's "@" picker: the names of files in a session's folder that match
// a few typed letters. Names only: nothing here opens a file to read it. Below the picker's part, the files panel's two reads
//: a folder's entries and one file's contents, read only (see "The files panel").
//
//   listFiles(dir, q, { limit?, maxScan?, timeMs? }?) -> Promise<{ files: string[], truncated: boolean }>
//
// - `files` are paths relative to `dir` (forward slashes), at most `limit` (50), those whose path contains `q`
//   (case does not matter), the ones whose name starts with `q` first. `truncated`: the search stopped early (it
//   found `limit`, or hit a bound below), so there may be more.
// - It refuses a `q` that is not a plain filter: over MAX_QUERY (200) characters, with a NUL, or with a `..` segment
//   (FileQueryRefused). It throws the file system's own error when `dir` is gone (ENOENT).
// - Where the names come from: `git ls-files` (tracked and untracked files that git does not ignore) when `dir` is in
//   a git work tree, else a walk that skips dot folders and node_modules and follows the folder's own .gitignore as far
//   as a few lines of glob can (comments, `*`, `?`, `**`, a leading or trailing `/`, `!`; only the one at the top of the
//   folder). A walk is bounded in depth and stops at `maxScan` (20000) names; both stop at `timeMs` (1500 ms). git's whole list is
//   filtered by the query before anything is cut, so a file late in a big list is found (git's output is bounded by its buffer).
// - It stays inside the folder: `dir` is realpath'd, and every candidate is realpath'd and must still be inside it and be
//   a file, so a link that points out of the folder (or nowhere) is never listed and never followed. git is run only through
//   git.js, reading only (`ls-files`); where that will not run it (a partial clone and an older git), the walk is what there is.
import fs from "node:fs";
import path from "node:path";
import { createGit, tokens } from "./git.js";
import { PRIVATE_WORDS } from "./private-files.js";

export const MAX_QUERY = 200;
const LIMIT = 50;
const MAX_SCAN = 20_000;
const TIME_MS = 1500;
const MAX_DEPTH = 12;
const MAX_CHECKS = 400; // candidates looked at on disk for one answer (a few links that fail do not cost the answer)
const GIT_BUFFER = 8 * 1024 * 1024;
const { look, run } = createGit();
const IGNORE_STEPS = 10_000_000; // comparisons for one answer, under a second: a .gitignore that asks for more is not followed to its end
const SKIP_DIRS = new Set(["node_modules"]);

/** The query is not a plain filter. */
export class FileQueryRefused extends Error {
  constructor(message) {
    super(message);
    this.name = "FileQueryRefused";
  }
}

/** Checks `q`; returns it lower-cased. */
export function checkQuery(q) {
  if (typeof q !== "string") throw new FileQueryRefused("q must be text");
  if (q.length > MAX_QUERY) throw new FileQueryRefused(`q is over ${MAX_QUERY} characters`);
  if (q.includes("\0")) throw new FileQueryRefused("q must not contain a NUL character");
  if (q.split(/[\\/]/).includes("..")) throw new FileQueryRefused("q must not contain a .. segment");
  return q.toLowerCase();
}

/** git's list of the folder's files, or null when git has none to give. */
async function gitList(root, ms) {
  const out = await run(root, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], look(ms), GIT_BUFFER);
  return out.fail || out.overflow ? null : tokens(out);
}

/**
 * Whether `text` is what `glob` (`*` and `?`) says, whole; `one` compares two pieces and `star` knows the piece that stands for any number.
 * It goes back to the last star only, so it takes at most the product of the two lengths: made into a regular expression, one line of a
 * folder's .gitignore with a dozen stars could keep Undivided busy for years. `left.steps` bounds a whole .gitignore of such lines.
 */
function globs(glob, text, one, star, left) {
  let g = 0;
  let t = 0;
  let backTo = -1;
  let from = 0;
  while (t < text.length) {
    if (--left.steps < 0) return false;
    if (g < glob.length && star(glob[g])) {
      backTo = g++;
      from = t;
    } else if (g < glob.length && one(glob[g], text[t])) {
      g++;
      t++;
    } else if (backTo >= 0) {
      g = backTo + 1;
      t = ++from;
    } else return false;
  }
  return { rest: glob.slice(g) };
}
const inName = (glob, name, left) => {
  const end = globs(glob, name, (g, c) => g === "?" || g === c, (g) => g === "*", left);
  return !!end && /^\**$/.test(end.rest);
};
/** Both as lists of names. `**` stands for any number of folders; at the end, for everything inside. */
const inPath = (glob, names, left) => globs(glob, names, (g, name) => inName(g, name, left), (g) => g === "**", left)?.rest?.length === 0;

/** The folder's own .gitignore as a test `(relativePath, isDir) => ignored`. Only a regular file at the top is read. */
async function loadIgnore(root) {
  let text = "";
  try {
    const file = path.join(root, ".gitignore");
    const st = await fs.promises.lstat(file);
    if (st.isFile() && st.size <= 64 * 1024) text = await fs.promises.readFile(file, "utf8");
  } catch {
    /* none */
  }
  const rules = [];
  for (const raw of text.split(/\r?\n/)) {
    let line = raw.trimEnd();
    if (line !== raw && line.endsWith("\\")) line += " "; // a space at the end that is meant
    if (!line || line.startsWith("#")) continue;
    const negate = line.startsWith("!");
    if (negate) line = line.slice(1);
    const dirOnly = line.endsWith("/");
    if (dirOnly) line = line.slice(0, -1);
    const anchored = line.includes("/");
    line = line.replace(/^\//, "");
    if (!line) continue;
    rules.push({ negate, dirOnly, glob: anchored ? line.split("/") : ["**", line] });
  }
  const left = { steps: IGNORE_STEPS };
  return (rel, isDir) => {
    const names = rel.split("/");
    let ignored = false;
    for (const r of rules) if ((!r.dirOnly || isDir) && inPath(r.glob, names, left)) ignored = !r.negate;
    return ignored;
  };
}

/** Names under `root` by a bounded walk: { names, complete } (complete: nothing was left unvisited). */
async function walk(root, { maxScan, deadline }) {
  const ignored = await loadIgnore(root);
  const names = [];
  let complete = true;
  const queue = [{ rel: "", depth: 0 }];
  let seen = 0;
  while (queue.length) {
    if (Date.now() >= deadline) return { names, complete: false };
    const { rel, depth } = queue.shift();
    let entries;
    try {
      entries = await fs.promises.readdir(path.join(root, rel), { withFileTypes: true });
    } catch {
      continue; // unreadable: skipped
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      if (++seen > maxScan || Date.now() >= deadline) return { names, complete: false };
      const child = rel ? `${rel}/${entry.name}` : entry.name;
      if (ignored(child, entry.isDirectory())) continue;
      if (entry.isDirectory()) {
        if (entry.name.startsWith(".") || SKIP_DIRS.has(entry.name)) continue;
        if (depth + 1 > MAX_DEPTH) complete = false;
        else queue.push({ rel: child, depth: depth + 1 });
      } else names.push(child); // a link is a candidate; realpath decides later whether it is a file inside the folder
    }
  }
  return { names, complete };
}

const rank = (name, q) => {
  const base = name.slice(name.lastIndexOf("/") + 1).toLowerCase();
  return base.startsWith(q) ? 0 : base.includes(q) ? 1 : 2;
};

export async function listFiles(dir, q = "", { limit = LIMIT, maxScan = MAX_SCAN, timeMs = TIME_MS } = {}) {
  const needle = checkQuery(q);
  const deadline = Date.now() + timeMs;
  const root = await fs.promises.realpath(dir);
  if (!(await fs.promises.stat(root)).isDirectory()) throw Object.assign(new Error("not a directory"), { code: "ENOTDIR" });
  if (Date.now() >= deadline) return { files: [], truncated: true };

  let truncated = false;
  let names = await gitList(root, deadline - Date.now());
  if (!names) {
    const walked = await walk(root, { maxScan, deadline });
    names = walked.names;
    truncated = !walked.complete;
  }

  const matches = names
    .map((n) => n.replaceAll("\\", "/"))
    .filter((n) => n.toLowerCase().includes(needle))
    .sort((a, b) => rank(a, needle) - rank(b, needle) || a.length - b.length || (a < b ? -1 : a > b ? 1 : 0));

  const files = [];
  let checked = 0;
  for (const rel of matches) {
    if (files.length >= limit) break;
    if (++checked > MAX_CHECKS || Date.now() >= deadline) {
      truncated = true;
      break;
    }
    if (rel.startsWith("/") || rel.split("/").includes("..")) continue;
    try {
      const real = await fs.promises.realpath(path.join(root, rel));
      const inside = path.relative(root, real);
      if (!inside || inside.startsWith("..") || path.isAbsolute(inside)) continue; // out of the folder
      if ((await fs.promises.stat(real)).isFile()) files.push(rel);
    } catch {
      /* gone, or a link to nowhere: not listed */
    }
  }
  if (matches.length > files.length && files.length >= limit) truncated = true;
  return { files, truncated };
}

// The files panel: read-only, inside the session's folder.
//
//   listTree(dir, rel?)  -> Promise<{ path, entries: [{ name, kind: "dir" | "file", size?, ignored? }], truncated }>
//   readFile(dir, rel, { isPrivate? }?)   -> Promise<{ path, size, text, truncated } | { path, size, binary: true } | { path, size, image: true }>
//   readImage(dir, rel, { isPrivate? }?)  -> Promise<{ path, type, bytes }>
//   All three throw TreePathRefused { status } (400: not a plain path, or a folder where a file is wanted and the reverse; 403: one of
//   Undivided's own files that hold a key or a password, as `isPrivate` says (private-files.js); 404: not there,
//   or not inside the folder; 413: an image over the bound; 415: not an image) or the file system's own error when `dir` is gone.
//
// - `rel` is a path relative to `dir` with forward slashes ("" is the folder itself; "." segments and a trailing slash are dropped, and
//   `path` in the answer is the plain form). It is refused (400) when it is absolute, has a `..` segment (either slash), a NUL, or is
//   over MAX_PATH. A `.git` segment is never listed and never read, by that name or through a link (404).
// - Inside the folder: `dir` is realpath'd and so is the target, which must still be under it (a link that leads out, or nowhere, is a
//   404 and an entry that is one is not listed). A file is opened by its real path with O_NOFOLLOW; after the open its path is resolved again and must still be inside the folder
//   and be the very file (same device and inode) that is open, else it is a 404 (a parent swapped for a link in between).
// - A folder lists at most MAX_ENTRIES (500): folders first, then names (case does not matter, then code units); `truncated` says there
//   were more. `size` is a file's, in bytes. `ignored: true` marks what git ignores: `git ls-files --others --ignored --exclude-standard
//   --directory` (the folder's own work tree, read only, as listFiles runs git), or, when that cannot be run, the folder's own top
//   .gitignore as far as listFiles reads one. A tracked file is never marked.
// - A file is read for at most MAX_TEXT (512 KiB). An image is known by its first bytes only (PNG, JPEG, GIF, WebP) and offered up to
//   MAX_IMAGE (10 MiB); a file with a NUL in its first 8000 bytes, or whose bytes are not UTF-8, is `binary`, and so is an image over
//   the bound. An SVG is text. `readImage` is for the raw bytes and refuses what is not an image by its first bytes (415).
// - Nothing logs a name or a byte, and no error message carries one.

export const MAX_ENTRIES = 500;
export const MAX_TEXT = 512 * 1024;
export const MAX_IMAGE = 10 * 1024 * 1024;
const MAX_PATH = 4096;
const BINARY_PROBE = 8000;
const MAX_LINKS = 1000; // links resolved for one folder
const GIT_MS = 1500;

/** The path asked for is not one this can show. `status` is the HTTP status that fits. */
export class TreePathRefused extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = "TreePathRefused";
    this.status = status;
  }
}

const leadsOut = (rel) => rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel);
const hasGit = (rel) => rel.split(path.sep).some((seg) => seg.toLowerCase() === ".git");

/** The plain form of `rel` ("" for the folder itself): its segments joined with "/". Throws TreePathRefused 400. */
export function cleanPath(rel) {
  if (typeof rel !== "string") throw new TreePathRefused("path must be text");
  if (rel.length > MAX_PATH || rel.includes("\0")) throw new TreePathRefused("that is not a path in the folder");
  if (rel.startsWith("/") || rel.startsWith("\\") || path.isAbsolute(rel) || /^[A-Za-z]:/.test(rel)) throw new TreePathRefused("path must be relative to the session's folder");
  if (rel.split(/[\\/]/).includes("..")) throw new TreePathRefused("path must not leave the session's folder (no .. segment)");
  return rel.split("/").filter((seg) => seg !== "" && seg !== ".").join("/"); // a backslash is a character of a name, as on any other system than Windows
}

/** The real folder, and the real path of `plain` inside it: { root, real } (throws TreePathRefused 404 when it is not there, is out, or is .git). */
async function resolveInside(dir, plain) {
  const root = await fs.promises.realpath(dir);
  if (!plain) return { root, real: root };
  if (plain.split("/").some((seg) => seg.toLowerCase() === ".git")) throw new TreePathRefused("not found in the session's folder", 404);
  let real;
  try {
    real = await fs.promises.realpath(path.join(root, plain));
  } catch {
    throw new TreePathRefused("not found in the session's folder", 404);
  }
  const inside = path.relative(root, real);
  if (inside !== "" && (leadsOut(inside) || hasGit(inside))) throw new TreePathRefused("not found in the session's folder", 404);
  return { root, real };
}

/** What git ignores under `rel` of the work tree that holds `root`: a Set of paths relative to `root` (a folder ends in "/"), or null. */
async function gitIgnored(root, rel) {
  const out = await run(root, ["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory", "--", rel || "."], look(GIT_MS));
  return out.fail || out.overflow ? null : new Set(tokens(out));
}

const byName = (a, b) => {
  const x = a.name.toLowerCase();
  const y = b.name.toLowerCase();
  return x < y ? -1 : x > y ? 1 : a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
};

export async function listTree(dir, rel = "") {
  const plain = cleanPath(rel);
  const { root, real } = await resolveInside(dir, plain);
  let st;
  try {
    st = await fs.promises.stat(real);
  } catch {
    throw new TreePathRefused("not found in the session's folder", 404);
  }
  if (!st.isDirectory()) throw new TreePathRefused("that is a file, not a folder");

  const found = await fs.promises.readdir(real, { withFileTypes: true });
  let truncated = false;
  const items = [];
  let links = 0;
  for (const ent of found) {
    if (ent.name.toLowerCase() === ".git") continue;
    if (ent.isDirectory()) items.push({ name: ent.name, kind: "dir" });
    else if (ent.isFile()) items.push({ name: ent.name, kind: "file" });
    else if (ent.isSymbolicLink()) {
      if (++links > MAX_LINKS) {
        truncated = true;
        continue;
      }
      try {
        const target = await fs.promises.realpath(path.join(real, ent.name));
        const inside = path.relative(root, target);
        if (inside === "" || leadsOut(inside) || hasGit(inside)) continue; // out of the folder, or .git: not listed
        const t = await fs.promises.stat(target);
        if (t.isDirectory()) items.push({ name: ent.name, kind: "dir" });
        else if (t.isFile()) items.push({ name: ent.name, kind: "file" });
      } catch {
        /* a link to nowhere: not listed */
      }
    }
  }
  items.sort((a, b) => (a.kind === b.kind ? byName(a, b) : a.kind === "dir" ? -1 : 1));
  if (items.length > MAX_ENTRIES) {
    items.length = MAX_ENTRIES;
    truncated = true;
  }

  // What git ignores. `real` may be a link's target, but the folder asked for is what git is asked about, by its path under the root.
  const within = path.relative(root, real).split(path.sep).join("/");
  const gitSet = await gitIgnored(root, within);
  const ignoredByFile = gitSet ? null : await loadIgnore(root);
  const wholeIgnored = gitSet?.has(`${within}/`) ?? false;
  const entries = [];
  for (const it of items) {
    const relName = within ? `${within}/${it.name}` : it.name;
    const ignored = gitSet ? wholeIgnored || gitSet.has(it.kind === "dir" ? `${relName}/` : relName) : ignoredByFile(relName, it.kind === "dir");
    const entry = { name: it.name, kind: it.kind };
    if (it.kind === "file") {
      try {
        entry.size = (await fs.promises.stat(path.join(real, it.name))).size;
      } catch {
        continue; // gone since it was listed
      }
    }
    if (ignored) entry.ignored = true;
    entries.push(entry);
  }
  return { path: plain, entries, truncated };
}

/** The kind of image these first bytes are ("image/png" ...), or null. Only these four; an SVG is text. */
function imageType(head) {
  if (head.length >= 8 && head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return "image/jpeg";
  if (head.length >= 6 && (head.subarray(0, 6).toString("latin1") === "GIF87a" || head.subarray(0, 6).toString("latin1") === "GIF89a")) return "image/gif";
  if (head.length >= 12 && head.subarray(0, 4).toString("latin1") === "RIFF" && head.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
  return null;
}

/** Opens the file at `plain` for reading, never through a link: { handle, size, real } (the caller closes it). */
async function openFile(dir, rel, isPrivate = () => false) {
  const plain = cleanPath(rel);
  if (!plain) throw new TreePathRefused("path must be the name of a file");
  const { root, real } = await resolveInside(dir, plain);
  let handle;
  try {
    const st = await fs.promises.stat(real);
    if (st.isDirectory()) throw new TreePathRefused("that is a folder, not a file");
    if (!st.isFile()) throw new TreePathRefused("that is not a regular file", 404);
    handle = await fs.promises.open(real, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
    const again = await handle.stat();
    if (!again.isFile()) throw new TreePathRefused("that is not a regular file", 404);
    // O_NOFOLLOW covers the last name only. If a folder above it was swapped for a link after the check, what was opened may be
    // elsewhere: the path must still lead, link by link, to a place inside the folder, and to the very file that is open.
    const now = await fs.promises.realpath(real);
    const inside = path.relative(root, now);
    if (now !== real || inside === "" || leadsOut(inside) || hasGit(inside)) throw new TreePathRefused("not found in the session's folder", 404);
    const same = await fs.promises.stat(now);
    if (same.dev !== again.dev || same.ino !== again.ino) throw new TreePathRefused("not found in the session's folder", 404);
    if (isPrivate(now, again)) throw new TreePathRefused(PRIVATE_WORDS, 403);
    return { handle, size: again.size, plain };
  } catch (e) {
    await handle?.close().catch(() => {});
    if (e instanceof TreePathRefused) throw e;
    throw new TreePathRefused("not found in the session's folder", 404);
  }
}

export async function readFile(dir, rel, { isPrivate } = {}) {
  const { handle, size, plain } = await openFile(dir, rel, isPrivate);
  try {
    const want = Math.min(size, MAX_TEXT + 4); // a few bytes over, so a character cut at the bound is whole or dropped, not half
    const buf = Buffer.alloc(want);
    const { bytesRead } = await handle.read(buf, 0, want, 0);
    const bytes = buf.subarray(0, bytesRead);
    const type = imageType(bytes);
    if (type) return size <= MAX_IMAGE ? { path: plain, size, image: true } : { path: plain, size, binary: true };
    if (bytes.subarray(0, BINARY_PROBE).includes(0)) return { path: plain, size, binary: true };
    const cut = size > MAX_TEXT;
    const body = bytes.subarray(0, Math.min(bytes.length, MAX_TEXT));
    let text;
    try {
      // Not UTF-8 is not text. A character cut in two at the end of a bounded read is dropped (the decoder holds it back).
      const decoder = new TextDecoder("utf-8", { fatal: true });
      text = decoder.decode(body, { stream: cut });
    } catch {
      return { path: plain, size, binary: true };
    }
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    return { path: plain, size, text, truncated: cut };
  } finally {
    await handle.close().catch(() => {});
  }
}

export async function readImage(dir, rel, { isPrivate } = {}) {
  const { handle, size, plain } = await openFile(dir, rel, isPrivate);
  try {
    const head = Buffer.alloc(Math.min(size, 16));
    await handle.read(head, 0, head.length, 0);
    const type = imageType(head);
    if (!type) throw new TreePathRefused("raw is for PNG, JPEG, GIF and WebP images only", 415);
    if (size > MAX_IMAGE) throw new TreePathRefused("that image is over 10 MiB", 413);
    const bytes = Buffer.alloc(size);
    const { bytesRead } = await handle.read(bytes, 0, size, 0);
    return { path: plain, type, bytes: bytes.subarray(0, bytesRead) };
  } finally {
    await handle.close().catch(() => {});
  }
}
