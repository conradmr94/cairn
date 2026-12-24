// Coming from cairn, the name Undivided had before. What the command and the server still know of the old name is here:
//
//   movePassword()        the login password, brought once from ~/.cairn/auth.json to ~/.undivided/auth.json
//   dropOldPassword()     the old record, removed once Undivided has one of its own
//   oldNotes()            what older versions noted of their processes, for every port: one that still runs keeps its password
//   isOldHello(hello)     is it an older version that answers on the port?  OLD_INSTANCE_HEADER: which run it is
//   readOldState(port)    the note an older version left of its process (~/.cairn/run/cairn-<port>.json)
//   olderVersion(url)     how it is named to the user
//
// Everything else under ~/.cairn stays where it is, and nothing there is ever deleted: Claude Code resumes a session by its folder's path,
// so ~/.cairn/scratch has to stay for the sessions started there, and old conversations name the files in ~/.cairn/drops. New ones go under
// ~/.undivided. The page's part is in web/mindfulness/: face-early.js brings the look settings over, words.js (isAside) knows both folders.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { authPath, readPasswordRecord, recordFrom } from "./auth.js";
import { isAlive, readNote } from "./run-state.js";

const oldHome = () => path.join(os.homedir(), ".cairn");

export const oldAuthPath = () => path.join(oldHome(), "auth.json");

/** Is there anything at `file` (a link that leads nowhere counts)? Throws when that cannot be told. */
function exists(file) {
  try {
    fs.lstatSync(file);
    return true;
  } catch (e) {
    if (e.code === "ENOENT" || e.code === "ENOTDIR") return false;
    throw e;
  }
}

/**
 * Brings the login password record from its old place, when there is one there and none in the new place.
 *
 * The record is written whole beside the new place, only for the user (0600, in a 0700 folder), and then linked into it. A link never
 * replaces a file, so of two starts at once one moves it and the other finds it there, and a password set meanwhile is kept. Where the
 * file system has no links it is written straight into the new place, which does not replace a file either. The old file goes last, so
 * there is no moment without a record. A file that is not a password record is not brought: it would only look like a password that is
 * set. A failure changes nothing: without a record in the new place no login is accepted and a start that needs one is refused, so it is
 * never taken for "no login needed".
 * @param {{ from?: string, to?: string, keepOld?: boolean }} [opts] `keepOld`: an older version still runs and signs people in with the old
 *   file, so it stays; a later call removes it. `from` and `to` are for tests
 * @returns {{ moved: boolean, problem: string | null }} `moved`: the new place has it now, from this call. `problem`: what went wrong, in words
 */
export function movePassword({ from = oldAuthPath(), to = authPath(), keepOld = false } = {}) {
  let tmp = null;
  try {
    if (!exists(from)) {
      try { clearMoving(to); } catch { /* the new folder cannot be used: whoever needs it says so */ }
      return { moved: false, problem: null };
    }
    clearMoving(to);
    if (exists(to)) return { moved: false, problem: keepOld ? null : dropOldPassword({ from, to }) };
    if (!fs.statSync(from).isFile()) throw new Error("it is not a file");
    const record = fs.readFileSync(from);
    if (!recordFrom(record.toString("utf8"))) return { moved: false, problem: `the older version's password file ${from} does not hold a password that Undivided can read, so none was brought over` };
    fs.mkdirSync(path.dirname(to), { recursive: true, mode: 0o700 });
    tmp = movingPath(to, process.pid);
    fs.writeFileSync(tmp, record, { mode: 0o600, flag: "wx" });
    try {
      fs.linkSync(tmp, to);
    } catch (e) {
      if (e.code === "EEXIST") throw e;
      writeNew(to, record); // no links here; when it is something else that is wrong, this fails too and says it
    }
  } catch (e) {
    // Another start was first (its record is in the new place, or it took the old file while this one was reading it): nothing is wrong.
    return { moved: false, problem: isThere(to) ? null : `the login password could not be moved from ${from} to ${to} (${e.message})` };
  } finally {
    if (tmp !== null) removeQuietly(tmp);
  }
  return { moved: true, problem: keepOld ? null : dropOldPassword({ from, to }) };
}

/**
 * Removes the old record once Undivided has one of its own that took its place: the same one, or one set later. Otherwise the old password
 * would be back if the new file were ever removed. A new file that is no record, or an old password set since (with the older version,
 * after going back to it), leaves the old one alone. Not to be called while an older version runs, which still signs people in with it.
 * @returns {string | null} what went wrong, in words
 */
export function dropOldPassword({ from = oldAuthPath(), to = authPath() } = {}) {
  try {
    if (!exists(from) || !fs.statSync(from).isFile() || !readPasswordRecord(to)) return null;
    if (!fs.readFileSync(from).equals(fs.readFileSync(to)) && fs.statSync(to).mtimeMs <= fs.statSync(from).mtimeMs) return null;
    fs.rmSync(from, { force: true });
    return null;
  } catch (e) {
    if (!isThere(from)) return null; // another start removed it meanwhile
    return `the login password is now in ${to}, but the old file ${from} could not be removed (${e.message})`;
  }
}

/** Writes a file that is not there yet, whole or not at all. Throws EEXIST when it is there. */
function writeNew(file, data) {
  const fd = fs.openSync(file, "wx", 0o600);
  try {
    fs.writeFileSync(fd, data);
  } catch (e) {
    removeQuietly(file);
    throw e;
  } finally {
    fs.closeSync(fd);
  }
}

const movingPath = (to, pid) => `${to}.${pid}.moving`;

/** Removes the copies that a start killed in the middle of the move left beside the new place. One whose process lives may be in use. */
function clearMoving(to) {
  const dir = path.dirname(to);
  if (!isThere(dir)) return;
  for (const name of fs.readdirSync(dir)) {
    const pid = Number(/\.(\d+)\.moving$/.exec(name)?.[1]);
    if (pid > 0 && path.join(dir, name) === movingPath(to, pid) && (pid === process.pid || !isAlive(pid))) removeQuietly(path.join(dir, name));
  }
}

function removeQuietly(file) {
  try {
    fs.rmSync(file, { force: true });
  } catch {
    // left where it is: only the user can read it, and nothing does
  }
}

function isThere(file) {
  try {
    return exists(file);
  } catch {
    return false;
  }
}

/** The header an older version says on its hello which run it is in. */
export const OLD_INSTANCE_HEADER = "x-cairn-instance";

/** Is this (parsed) answer to GET /api/hello an older version's: { cairn: true, version, themes? } and nothing else? */
export function isOldHello(h) {
  const keys = Object.keys(h ?? {}).sort().join();
  return h?.cairn === true && typeof h.version === "string" && (keys === "cairn,version" || keys === "cairn,themes,version");
}

const oldStateDir = () => path.join(oldHome(), "run");

/** What an older version on `port` wrote of its process, as readState gives it (src/run-state.js), or null. */
export const readOldState = (port, dir = oldStateDir()) => readNote(path.join(dir, `cairn-${port}.json`), port);

/** The notes of older versions on any port whose process is there. A process id may have gone to another program since, so ask the port. */
export function oldNotes(dir = oldStateDir()) {
  let names = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    // no older version has run here
  }
  return names.map((name) => readOldState(Number(/^cairn-(\d+)\.json$/.exec(name)?.[1]), dir)).filter((st) => st !== null && isAlive(st.pid));
}

/** The start of a sentence about an older version that is running at `url`. */
export const olderVersion = (url) => `An older version, from when Undivided was called cairn, is running at ${url}`;
