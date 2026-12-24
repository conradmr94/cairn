import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export function tempRoot(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "undivided-test-"));
  // Tried again for a while: Windows refuses to remove a folder that a process which has just ended still holds.
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  return dir;
}

export function waitFor(check, { timeoutMs = 2000, everyMs = 20 } = {}) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const tick = () => {
      let v;
      try { v = check(); } catch (e) { return reject(e); }
      if (v) return resolve({ value: v, ms: Date.now() - start });
      if (Date.now() - start > timeoutMs) return reject(new Error(`timed out after ${timeoutMs}ms`));
      setTimeout(tick, everyMs);
    };
    tick();
  });
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
