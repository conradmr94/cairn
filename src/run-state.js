// Where a running cairn says which process it is, so that `cairn stop` and `cairn status` can find it after the terminal that
// started it has gone. One small file per port: <dir>/cairn-<port>.json = { pid, port, instance, startedAt, log, host, noAuth }. The serving
// process writes it once it listens and removes it when it stops cleanly. A file left by a crash names a process id that may
// since have gone to another program, so a note is only believed when its `instance` is the one the cairn on the port gives in
// its hello (X-Cairn-Instance): then the note was written by the process that is answering.
//
// <dir> is ~/.cairn/run, or $CAIRN_STATE_DIR (the tests use it to stay out of the real home). Only the user can read it.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const stateDir = (env = process.env) => env.CAIRN_STATE_DIR || path.join(os.homedir(), ".cairn", "run");

const statePath = (port, dir) => path.join(dir, `cairn-${port}.json`);

/** Makes the folder (only the user's) and returns it. */
export function ensureStateDir(dir = stateDir()) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

export function writeState(port, { pid, instance, startedAt, log = null, host = null, noAuth = false }, dir = stateDir()) {
  ensureStateDir(dir);
  fs.writeFileSync(statePath(port, dir), `${JSON.stringify({ pid, port, instance, startedAt, log, host, noAuth })}\n`, { mode: 0o600 });
}

/** What the cairn on `port` wrote, or null if there is no file, it is not for this port, or it is not what cairn writes. */
export function readState(port, dir = stateDir()) {
  try {
    const s = JSON.parse(fs.readFileSync(statePath(port, dir), "utf8"));
    if (!Number.isInteger(s?.pid) || s.pid <= 0 || s.port !== port) return null;
    return { pid: s.pid, port, instance: typeof s.instance === "string" ? s.instance : null, startedAt: typeof s.startedAt === "string" ? s.startedAt : null, log: typeof s.log === "string" ? s.log : null, host: typeof s.host === "string" ? s.host : null, noAuth: s.noAuth === true };
  } catch {
    return null;
  }
}

/** Removes the file for `port`, but only if it is still `pid`'s: a newer cairn's file is left alone. */
export function clearState(port, pid, dir = stateDir()) {
  if (readState(port, dir)?.pid !== pid) return;
  try {
    fs.unlinkSync(statePath(port, dir));
  } catch {
    // already gone
  }
}

/** Is there a process with this id? (A process of another user counts: it exists.) */
export function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
}
