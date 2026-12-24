// Folders, for choosing where a session starts: the names of the folders inside one folder, and a scratch folder for a session
// started with none. Names only: nothing here reads a file's contents. The server asks for the token before either is used.
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

export const MAX_DIRS = 500;

export class DirRefused extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

/**
 * The folders inside `input` (the home folder when nothing is given), by name, sorted. Hidden ones (a leading dot) only when asked.
 * A link is listed when it leads to a folder.
 * @param {string | null | undefined} input an absolute path
 * @param {{ home?: string, hidden?: boolean }} [opts]
 * @returns {Promise<{ path: string, parent: string | null, home: string, dirs: string[], truncated: boolean }>}
 */
export async function listDirs(input, { home = os.homedir(), hidden = false } = {}) {
  const asked = input === null || input === undefined || input === "" ? home : input;
  if (typeof asked !== "string" || asked.includes("\0") || asked.length > 4096) throw new DirRefused("path must be a folder's path");
  const expanded = asked === "~" ? home : asked.startsWith("~/") ? path.join(home, asked.slice(2)) : asked;
  if (!path.isAbsolute(expanded)) throw new DirRefused("path must be absolute (it starts with / or ~)");
  const dir = path.resolve(expanded);
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch (e) {
    if (e?.code === "ENOENT" || e?.code === "ENOTDIR") throw new DirRefused("There is no folder at that path.", 404);
    if (e?.code === "EACCES" || e?.code === "EPERM") throw new DirRefused("Undivided is not allowed to read that folder.", 403);
    throw new DirRefused("Undivided could not read that folder.", 502);
  }
  const names = [];
  for (const entry of entries) {
    if (!hidden && entry.name.startsWith(".")) continue;
    if (entry.isDirectory()) names.push(entry.name);
    else if (entry.isSymbolicLink()) {
      const st = await fs.stat(path.join(dir, entry.name)).catch(() => null);
      if (st?.isDirectory()) names.push(entry.name);
    }
  }
  names.sort((a, b) => a.localeCompare(b, "en", { sensitivity: "base" }));
  const parent = path.dirname(dir);
  return { path: dir, parent: parent === dir ? null : parent, home, dirs: names.slice(0, MAX_DIRS), truncated: names.length > MAX_DIRS };
}

/** Where Undivided keeps the folders it makes for sessions started without one. */
export const scratchRoot = (home = os.homedir()) => path.join(home, ".undivided", "scratch");

/**
 * Makes a new, empty folder for a session started without one: <home>/.undivided/scratch/scratch-<date>-<six hex>.
 * @returns {Promise<string>} its path
 */
export async function makeScratch({ home = os.homedir(), now = new Date() } = {}) {
  const root = scratchRoot(home);
  const day = now.toISOString().slice(0, 10);
  const dir = path.join(root, `scratch-${day}-${crypto.randomBytes(3).toString("hex")}`);
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  return dir;
}
