// A small file of Undivided's own that more than one process may change: the saved connections, the lines a person left for themselves.
// `undivided connect` and a running Undivided are two processes, and so are two Undivided on two ports.
//
//   const kept = createOwnFile(file);
//   await kept.change(make)      reads, changes and replaces the file with nobody else changing it in between: `make()` is called with the
//                                lock held and returns the new text whole. It may be called again, on what the file holds by then. What it
//                                throws comes out as it is, and nothing is written; a failure of the file system comes out as FileFailed.
//
// The file is 0600 in a 0700 folder, and is replaced whole (written beside it, then renamed), so a reader sees the old text or the new one.
// The lock is a file beside it. When the file is a link, the file it leads to is the one replaced.
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

const RENAME_RETRY = new Set(["EPERM", "EACCES", "EBUSY"]); // Windows, while another process has the file open (as in auth.js)
const LOCK_STALE_MS = 10_000; // a change takes a few milliseconds: a lock this old was left behind
const LOCK_WAIT_MS = 15_000;
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

/** The file could not be locked or written. `code`: the file system's, or ELOCKED when someone else kept the lock all the while. */
export class FileFailed extends Error {
  constructor(code) {
    super(`could not be written (${code})`);
    this.name = "FileFailed";
    this.code = code;
  }
}
const failed = (e) => new FileFailed(e?.code ?? "error");

/** Whether the process that wrote a lock has gone (its text begins with the process id). */
function holderGone(text) {
  const pid = Number.parseInt(text, 10);
  if (!(pid > 0)) return false; // not written yet: its age decides
  try {
    process.kill(pid, 0);
    return false;
  } catch (e) {
    return e?.code === "ESRCH";
  }
}

/** Takes the lock file at `lock`, waiting for whoever has it: { held(), release() }. Throws the file system's error, or one with the code ELOCKED. */
async function takeLock(lock) {
  const mine = `${process.pid} ${randomUUID()}\n`;
  const look = () => {
    try {
      return { text: fs.readFileSync(lock, "utf8"), age: Date.now() - fs.statSync(lock).mtimeMs };
    } catch {
      return null; // it has gone, or cannot be read just now
    }
  };
  for (const until = Date.now() + LOCK_WAIT_MS; ; await pause(5 + Math.random() * 20)) {
    try {
      fs.writeFileSync(lock, mine, { mode: 0o600, flag: "wx" });
      return { held: () => look()?.text === mine, release: () => void (look()?.text === mine && fs.rmSync(lock, { force: true })) };
    } catch (e) {
      if (e?.code !== "EEXIST" && !RENAME_RETRY.has(e?.code)) throw e;
      if (Date.now() > until) throw e.code === "EEXIST" ? Object.assign(new Error("locked"), { code: "ELOCKED" }) : e;
    }
    const other = look();
    if (!other || !(other.age > LOCK_STALE_MS || holderGone(other.text))) continue;
    // Left behind. It is moved away and looked at again, so that a lock someone else has just taken in its place is not lost.
    const aside = `${lock}.${randomUUID()}`;
    try {
      fs.renameSync(lock, aside);
      if (fs.readFileSync(aside, "utf8") !== other.text) fs.linkSync(aside, lock);
    } catch { /* another process was first */ }
    fs.rmSync(aside, { force: true });
  }
}

export function createOwnFile(file) {
  /** The file to replace: where `file` leads when it is a link (what was taken out must not stay there), else `file`. */
  function target() {
    try {
      return fs.realpathSync(file);
    } catch {
      try {
        return path.resolve(path.dirname(file), fs.readlinkSync(file)); // a link to a file that is not there yet
      } catch {
        return file;
      }
    }
  }

  async function write(text, real) {
    const tmp = `${real}.${process.pid}.tmp`;
    try {
      fs.rmSync(tmp, { force: true });
      fs.writeFileSync(tmp, text, { mode: 0o600, flag: "wx" });
      for (let i = 0; ; i++) {
        try {
          fs.renameSync(tmp, real);
          return;
        } catch (e) {
          if (i >= 20 || !RENAME_RETRY.has(e.code)) throw e;
          await pause(10 * (1 + (i >> 2)));
        }
      }
    } catch (e) {
      fs.rmSync(tmp, { force: true });
      throw failed(e);
    }
  }

  /** One change on what the file holds now. False when it has to be done again. */
  async function once(make) {
    let real;
    let lock;
    try {
      const dir = path.dirname(file);
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      if (process.platform !== "win32" && (fs.statSync(dir).mode & 0o077) !== 0) fs.chmodSync(dir, 0o700);
      real = target();
      lock = await takeLock(`${real}.lock`);
    } catch (e) {
      throw failed(e);
    }
    try {
      const text = make();
      if (!lock.held()) return false; // this process slept so long that the lock was taken for one left behind
      await write(text, real);
      return true;
    } finally {
      lock.release();
    }
  }

  // One change at a time in this process too.
  let turn = Promise.resolve();
  return {
    change(make) {
      const mine = turn.then(async () => {
        while (!(await once(make))) { /* again, on what the file holds by now */ }
      });
      turn = mine.catch(() => {});
      return mine;
    },
  };
}
