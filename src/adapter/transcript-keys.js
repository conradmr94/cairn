// Whether a saved key stands in a session's conversation, or in what lies beside it, looked up in the transcript as Claude Code wrote it: what Undivided itself passes on
// has its keys taken out already (redact() in src/connections.js), so a search there finds nothing. Reading only, and no value is ever returned.
//
//   keysInTranscript({ dir, sessionId, finder }) -> Promise<{ names: string[], read: boolean }>
//        dir      the person's Claude folder (claudeFolder(env) in private-rules.js)
//        finder   connections.keyFinder(): one for each search
//        names    the names the found keys were saved under
//        read     false when there was no transcript to read, or not all of it could be read: `names` may then leave one out
//   keysBeside({ dir, sessionId, cwd, finder, limitMs? }) -> the same, for all else that Claude Code keeps in the project's folder there: the
//        transcripts of its other sessions, long outputs, and Claude's notes. Connecting does not send them, but claude.ai can read each of them
//        while a session of the project is connected (seen with the real Claude Code). `read` is false when there was more than `limitMs` of it.
//
// The transcript is <dir>/projects/<a folder for the project>/<session id>.jsonl, with those of its subagents under <session id>/. It is found by
// the id alone, so it does not matter how Claude Code writes the project's folder. It is read a piece at a time, whatever its size. Long outputs are kept
// under <session id>/tool-results/, and the transcript then has only their beginning. Before anything was said there is no transcript: then the
// project's folder is known by its name, the session's folder with a dash for every sign that is no letter and no digit.
import fs from "node:fs";
import path from "node:path";
import { isSessionId } from "./session-id.js";

const LIMIT_MS = 8000;

/** Byte for byte: a key is plain letters and signs, and no character is cut between two pieces. `until`: when to stop, as Date.now() has it. */
async function lookIn(file, finder, until = Infinity) {
  // A pipe with this name would never end: only a file is read.
  if (!(await fs.promises.stat(file)).isFile()) throw new Error("not a file");
  for await (const piece of fs.createReadStream(file, { encoding: "latin1", highWaterMark: 1024 * 1024 })) {
    if (Date.now() > until) throw new Error("too much to read");
    finder.push(piece);
  }
  finder.push("\n"); // the end of one file and the start of the next are no key
}

export async function keysInTranscript({ dir, sessionId, finder }) {
  if (!isSessionId(sessionId)) return { names: [], read: false };
  const projects = path.join(dir, "projects");
  let read = false;
  let whole = true;
  let folders;
  try {
    folders = await fs.promises.readdir(projects);
  } catch {
    return { names: [], read: false };
  }
  for (const folder of folders) {
    const own = path.join(projects, folder, sessionId);
    try {
      await lookIn(`${own}.jsonl`, finder);
      read = true;
    } catch (e) {
      if (e?.code !== "ENOENT" && e?.code !== "ENOTDIR") whole = false;
      continue;
    }
    let others = [];
    try {
      others = await fs.promises.readdir(own, { recursive: true });
    } catch (e) {
      if (e?.code !== "ENOENT") whole = false;
    }
    for (const name of others.filter((n) => n.endsWith(".jsonl"))) await lookIn(path.join(own, name), finder).catch(() => (whole = false));
  }
  return { names: finder.found(), read: read && whole };
}

/** The name Claude Code gives a project's folder; of a long one only the beginning is known, and `begins` says so. */
function projectName(cwd) {
  let real = cwd;
  try { real = fs.realpathSync(cwd); } catch { /* it is gone: by the name it had */ }
  const name = real.replace(/[^a-zA-Z0-9]/g, "-");
  return { name: name.slice(0, 200), begins: name.length > 200 };
}

export async function keysBeside({ dir, sessionId, cwd, finder, limitMs = LIMIT_MS }) {
  if (!finder.wants) return { names: [], read: true }; // no key was saved
  const projects = path.join(dir, "projects");
  const until = Date.now() + limitMs;
  const { name, begins } = projectName(cwd);
  let whole = true;
  const listed = (at, options) => fs.promises.readdir(at, options).catch((e) => {
    if (e?.code !== "ENOENT" && e?.code !== "ENOTDIR") whole = false;
    return [];
  });
  for (const folder of await listed(projects)) {
    const at = path.join(projects, folder);
    if (folder !== name && !(begins && folder.startsWith(name)) && !fs.existsSync(path.join(at, `${sessionId}.jsonl`))) continue;
    const own = (file) => file.endsWith(".jsonl") && (file === path.join(at, `${sessionId}.jsonl`) || file.startsWith(path.join(at, sessionId) + path.sep));
    for (const entry of await listed(at, { recursive: true, withFileTypes: true })) {
      const file = path.join(entry.parentPath ?? entry.path, entry.name);
      if (!entry.isFile() || own(file)) continue; // that is the conversation itself
      await lookIn(file, finder, until).catch((e) => { if (e?.code !== "ENOENT") whole = false; });
      if (Date.now() > until) return { names: finder.found(), read: false };
    }
  }
  return { names: finder.found(), read: whole };
}
