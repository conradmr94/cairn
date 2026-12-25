// The lines a person leaves for themselves: one for the next time they open a project, one for what they are doing in a session, and when they
// were last in a project. They are the person's own: never handed to the agent, never written in a project, never sent anywhere.
//
//   const lines = createLines({ file?, now? });
//   lines.read()          -> { projects: { [cwd]: { next?: { text, at }, lastHere? } }, sessions: { [sessionId]: { here?: { text, at } } } }
//                            `at` and `lastHere` are milliseconds since 1970. Throws LinesRefused (502) when the file is there and does not read.
//   await lines.write(change) -> the same, with the change in it. A change is one of
//        { cwd, next: text | null }      the line for next time; null, or a text with nothing in it, takes it away
//        { cwd, visit: true }            the person is here now (may come together with `next`)
//        { sessionId, here: text | null }
//                            Throws LinesRefused { status, message }: 400 in words for anything else, 502 when it could not be kept.
//
// A text is one line of at most MAX_TEXT characters: line ends and tabs become spaces, and control characters and those that draw nothing or
// turn the text around them (bidi) are taken out. One that is longer is refused rather than cut, so nobody loses the end of a sentence.
//
// Kept in ~/.undivided/lines.json (own-file.js: 0600, replaced whole, one change at a time across processes). The file is read each time, so
// what another Undivided on this computer wrote is seen. A file that does not read is never written over: it may hold someone's lines.
// At most MAX_PROJECTS projects and MAX_SESSIONS sessions are kept: beyond that the oldest go, those without a line first.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isSessionId } from "../adapter/session-id.js";
import { createOwnFile } from "../own-file.js";

export const MAX_TEXT = 280;
const MAX_CWD = 4096;
const MAX_PROJECTS = 2000;
const MAX_SESSIONS = 2000;

/** Where they are kept. With the fake agent (`fake`) in a file of its own, as its connections are. */
export const linesPath = (home = os.homedir(), fake = false) => path.join(home, ".undivided", fake ? "lines-fake.json" : "lines.json");

export class LinesRefused extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = "LinesRefused";
    this.status = status;
  }
}

/** A person's text as one plain line; "" when nothing is left of it. */
export function plainLine(text) {
  return String(text)
    .replace(/[\t\n\v\f\r\u0085\u2028\u2029]+/g, " ")
    .replace(/[\p{Cc}\u00ad\u061c\u180e\u200b\u200e\u200f\u202a-\u202e\u2060-\u206f\ufeff\ufff9-\ufffb]|\p{Cs}/gu, "") // Cs: half of a pair, alone. A joiner (U+200D) stays: names and emoji are written with it.
    .trim();
}

const lineOf = (v) => (v && typeof v.text === "string" && plainLine(v.text) && Number.isFinite(v.at) ? { text: plainLine(v.text).slice(0, MAX_TEXT), at: v.at } : null);
const isFolder = (cwd) => typeof cwd === "string" && cwd.length <= MAX_CWD && !cwd.includes("\0") && path.isAbsolute(cwd);

/** The entries that are what they should be, each with only what this knows. */
function entries(raw, isName, shape) {
  const from = raw && typeof raw === "object" && !Array.isArray(raw) ? Object.entries(raw) : [];
  return from.filter(([name]) => isName(name)).map(([name, v]) => [name, shape(v ?? {})]).filter(([, v]) => Object.keys(v).length);
}

/** The newest `max`, a line counting before a visit. */
function bounded(list, max, line) {
  if (list.length <= max) return list;
  const at = ([, v]) => v[line]?.at ?? v.lastHere ?? 0;
  const keep = new Set([...list].sort((a, b) => !!b[1][line] - !!a[1][line] || at(b) - at(a)).slice(0, max));
  return list.filter((e) => keep.has(e));
}

export function createLines({ file = linesPath(), now = Date.now } = {}) {
  const kept = createOwnFile(file);
  const UNREADABLE = `Your lines in ${file} could not be read, so nothing was changed there. Mend the file, or move it away to begin a new one.`;

  function read() {
    let raw;
    try {
      raw = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch (e) {
      if (e?.code === "ENOENT") raw = { version: 1 };
    }
    if (raw?.version !== 1) throw new LinesRefused(UNREADABLE, 502);
    const project = (v) => {
      const next = lineOf(v.next);
      return { ...(next ? { next } : {}), ...(Number.isFinite(v.lastHere) ? { lastHere: v.lastHere } : {}) };
    };
    const session = (v) => {
      const here = lineOf(v.here);
      return here ? { here } : {};
    };
    return { projects: Object.fromEntries(entries(raw.projects, isFolder, project)), sessions: Object.fromEntries(entries(raw.sessions, isSessionId, session)) };
  }

  /** What was asked as a function on what is kept. Throws LinesRefused in words. */
  function checked(change) {
    const has = (k) => change[k] !== undefined;
    const line = (value) => {
      if (value === null) return null;
      if (typeof value !== "string") throw new LinesRefused("A line is text, or null to take it away.");
      const text = plainLine(value);
      if (text.length > MAX_TEXT) throw new LinesRefused(`A line can be at most ${MAX_TEXT} characters long. This one is ${text.length}.`);
      return text ? { text, at: now() } : null;
    };
    const put = (all, name, key, value) => {
      const { [key]: _, ...rest } = Object.hasOwn(all, name) ? all[name] : {};
      return { ...all, [name]: value === null ? rest : { ...rest, [key]: value } };
    };
    if (has("cwd") && !has("sessionId") && !has("here") && (has("next") || has("visit"))) {
      if (!isFolder(change.cwd)) throw new LinesRefused("cwd must be the whole path of a folder.");
      if (has("visit") && change.visit !== true) throw new LinesRefused("visit can only be true.");
      const next = has("next") ? line(change.next) : undefined;
      return (data) => {
        let projects = data.projects;
        if (next !== undefined) projects = put(projects, change.cwd, "next", next);
        if (has("visit")) projects = put(projects, change.cwd, "lastHere", Math.max(now(), projects[change.cwd]?.lastHere ?? 0));
        return { ...data, projects };
      };
    }
    if (has("sessionId") && has("here") && !has("cwd") && !has("next") && !has("visit")) {
      if (!isSessionId(change.sessionId)) throw new LinesRefused("sessionId must be a session id.");
      const here = line(change.here);
      return (data) => ({ ...data, sessions: put(data.sessions, change.sessionId, "here", here) });
    }
    throw new LinesRefused("Say what to keep: { cwd, next }, { cwd, visit: true } or { sessionId, here }.");
  }

  return {
    read,
    async write(change) {
      const apply = checked(change);
      let after;
      try {
        await kept.change(() => {
          const data = apply(read());
          const some = (all) => Object.entries(all).filter(([, v]) => Object.keys(v).length);
          after = { projects: Object.fromEntries(bounded(some(data.projects), MAX_PROJECTS, "next")), sessions: Object.fromEntries(bounded(some(data.sessions), MAX_SESSIONS, "here")) };
          return `${JSON.stringify({ version: 1, ...after }, null, 2)}\n`;
        });
      } catch (e) {
        if (e instanceof LinesRefused) throw e;
        throw new LinesRefused(`Your line could not be saved to ${file} (${e?.code ?? "error"}).`, 502);
      }
      return after;
    },
  };
}
