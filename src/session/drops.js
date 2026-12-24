// A file dropped on the page that is not an image a prompt can carry. A browser gives a page the file's bytes and its name,
// never where it lives, so the server finds a path Claude Code can read:
//
//   placeDrop(cwd, name, bytes, { home? }?) -> Promise<{ path: string, original: boolean }>
//
// - When a file of that name with exactly those bytes is in the session's folder, the answer is that file, relative to the
//   folder (`original: true`): the agent then reads, and edits, the real one.
// - Otherwise the bytes are kept as a copy under <home>/.undivided/drops/<date>-<six hex>/<name> (only the user can read it) and the
//   answer is the copy's absolute path. Copies older than KEEP_DAYS are removed whenever a new one is made.
// - The name is used as a name only: no folder part, no control characters.
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { listFiles } from "./files.js";

export const MAX_DROP_BYTES = 10 * 1024 * 1024;
const KEEP_DAYS = 7;
const MAX_LOOKED_AT = 8;

export class DropRefused extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

export const dropsRoot = (home = os.homedir()) => path.join(home, ".undivided", "drops");

/** The file's own name, safe to use as one: no folder part, no control characters, not empty, not too long. */
export function dropName(name) {
  const base = String(name ?? "").split(/[\\/]/).pop().replace(/[\u0000-\u001f\u007f]/g, "").trim();
  if (!base || base === "." || base === "..") return "file";
  if (base.length <= 120) return base;
  const ext = path.extname(base).slice(0, 16);
  return base.slice(0, 120 - ext.length) + ext;
}

/** The file in `cwd` that has this name and exactly these bytes: its path relative to `cwd`, or null. */
async function findOriginal(cwd, name, bytes) {
  if (!cwd) return null;
  let found;
  try {
    found = await listFiles(cwd, name);
  } catch {
    return null;
  }
  const same = found.files.filter((f) => path.posix.basename(f) === name).slice(0, MAX_LOOKED_AT);
  for (const rel of same) {
    try {
      const full = path.join(cwd, rel);
      if ((await fs.stat(full)).size !== bytes.length) continue;
      if (bytes.equals(await fs.readFile(full))) return rel;
    } catch {
      // gone or unreadable: not this one
    }
  }
  return null;
}

/** Removes the copies made more than KEEP_DAYS ago. Never throws. */
async function prune(root, now) {
  try {
    for (const entry of await fs.readdir(root, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const dir = path.join(root, entry.name);
      const { mtimeMs } = await fs.stat(dir);
      if (now.getTime() - mtimeMs > KEEP_DAYS * 86_400_000) await fs.rm(dir, { recursive: true, force: true });
    }
  } catch {
    // nothing to clear, or it could not be cleared: the drop still goes ahead
  }
}

/**
 * @param {string | null} cwd the session's folder
 * @param {string} name the dropped file's name
 * @param {Buffer} bytes its contents
 * @param {{ home?: string, now?: Date }} [opts]
 */
export async function placeDrop(cwd, name, bytes, { home = os.homedir(), now = new Date() } = {}) {
  if (!Buffer.isBuffer(bytes)) throw new DropRefused("the file's contents are missing");
  if (bytes.length > MAX_DROP_BYTES) throw new DropRefused(`the file is over ${MAX_DROP_BYTES} bytes`, 413);
  const safe = dropName(name);
  const original = await findOriginal(cwd, safe, bytes);
  if (original) return { path: original, original: true };
  const root = dropsRoot(home);
  await prune(root, now);
  const dir = path.join(root, `${now.toISOString().slice(0, 10)}-${crypto.randomBytes(3).toString("hex")}`);
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, safe);
  await fs.writeFile(file, bytes, { mode: 0o600, flag: "wx" });
  return { path: file, original: false };
}
