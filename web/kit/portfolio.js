// The kit's (web/kit/): the portfolio, the same in every theme. Every project and its sessions (a past one, a live one, or the two
// merged), how they are grouped and ordered, which match a filter, which can be resumed and why not, when a close needs a second
// step; who is waiting on the user other than the session shown; and where a session stands. No DOM, no network.
//
// A row is one session: a past one (from GET /api/past), a live one (from GET /api/sessions), or the two merged when a live
// session is a resumed past one. `startedIn` is never carried: where a session was started is not known for real sessions, and
// Undivided does not guess it.
import { summaryWords, turnActive, phaseWords } from "./phase.js";
import { runningBehind, standsOf } from "./stands.js";

export const NO_FOLDER = "No folder recorded";
const UNTITLED = "(no title)";

// ---- when, in words -----------------------------------------------------------------------------------------

/** "just now", "12 minutes ago", "yesterday", "3 months ago"... from an ISO time; "at an unknown time" if it cannot be read. */
export function agoWords(iso, now = Date.now()) {
  const t = typeof iso === "number" ? iso : Date.parse(iso);
  if (!Number.isFinite(t)) return "at an unknown time";
  const s = Math.max(0, Math.round((now - t) / 1000));
  const unit = (n, one, many) => (n === 1 ? one : `${n} ${many} ago`);
  if (s < 45) return "just now";
  if (s < 90) return "a minute ago";
  const min = Math.round(s / 60);
  if (min < 60) return `${min} minutes ago`;
  const hours = Math.round(s / 3600);
  if (hours < 24) return unit(hours, "an hour ago", "hours");
  const days = Math.floor(s / 86400);
  if (days < 2) return "yesterday";
  if (days < 14) return `${days} days ago`;
  if (days < 60) return `${Math.floor(days / 7)} weeks ago`;
  if (days < 365) return `${Math.floor(days / 30)} months ago`;
  return "over a year ago";
}

// A Windows path (C:\work, C:/work, \\server\share) is told by how it starts. Elsewhere a backslash is a letter like any other in a name.
const DRIVE = /^(?:[A-Za-z]:[\\/]|\\\\[^\\/]+[\\/][^\\/]+[\\/]?)/;

/** Whether a folder's path is whole: it starts at the root, or at a drive. */
export const isWholePath = (path) => typeof path === "string" && (path.startsWith("/") || DRIVE.test(path));

/** The way to a folder, each step a folder of its own: /a/b is /, /a, /a/b; C:\a is C:\, C:\a. */
export function folderSteps(path) {
  const drive = DRIVE.exec(path)?.[0] ?? null;
  const sep = drive ? "\\" : "/";
  const root = drive ? drive.replace(/[\\/]*$/, sep) : "/";
  const steps = [{ name: root, path: root }];
  for (const name of path.slice(drive ? drive.length : 0).split(drive ? /[\\/]+/ : /\/+/).filter(Boolean)) {
    const at = steps.at(-1).path;
    steps.push({ name, path: `${at}${at.endsWith(sep) ? "" : sep}${name}` });
  }
  return steps;
}

/** The folder `name` inside the folder `path`. */
export const folderInside = (path, name) => {
  const sep = DRIVE.test(path) ? "\\" : "/";
  return `${path}${path.endsWith(sep) ? "" : sep}${name}`;
};

/** A folder by its last part. */
export function folderName(cwd) {
  if (typeof cwd !== "string" || !cwd.trim()) return NO_FOLDER;
  return isWholePath(cwd) ? folderSteps(cwd).at(-1).name : cwd.replace(/\/+$/, "").split("/").at(-1);
}

// ---- resumable or not ---------------------------------------------------------------------------------------

/** Whether a past session can be resumed: it must say which folder it was in. */
export function resumeCheck({ cwd } = {}) {
  if (typeof cwd === "string" && cwd.trim()) return { ok: true, why: null };
  return { ok: false, why: "This session does not say which folder it was in, so it cannot be resumed. You can still read it." };
}

// ---- rows -----------------------------------------------------------------------------------------------------

const timeOf = (iso) => {
  const t = typeof iso === "number" ? iso : Date.parse(iso);
  return Number.isFinite(t) ? t : null;
};
const clean = (s) => (typeof s === "string" ? s.replace(/\s+/g, " ").trim() : "");

/**
 * The rows of the screen. `live` is GET /api/sessions, `past` is GET /api/past. A live session that has a
 * past record (a resumed one, or one that has had its first message) is one row, with the record's title and
 * time. `hay` is the lower-case text the filter searches, made here once.
 * @returns {Array<{ key: string, live: boolean, ended: boolean, liveId: string | null, sessionId: string | null, title: string, cwd: string | null, updatedAt: number | null, phase: string | null, stands: string, heldElsewhere?: boolean | null, heldStatus?: string, resume: { ok: boolean, why: string | null }, hay: string }>}
 */
export function sessionRows({ live = [], past = [] } = {}) {
  const liveById = new Map();
  const liveBySessionId = new Map();
  for (const s of live ?? []) {
    liveById.set(s.id, s);
    if (s.sessionId) liveBySessionId.set(s.sessionId, s);
  }
  const used = new Set();
  const rows = [];
  for (const p of past ?? []) {
    const summary = (p.liveId && liveById.get(p.liveId)) || liveBySessionId.get(p.sessionId) || null;
    if (summary) used.add(summary.id);
    const liveId = summary?.id ?? p.liveId ?? null;
    rows.push(makeRow({
      key: liveId ? `live:${liveId}` : `past:${p.sessionId}`,
      live: liveId !== null, ended: summary?.ended === true, liveId, sessionId: p.sessionId,
      title: clean(p.title) || clean(summary?.title), cwd: p.cwd ?? summary?.cwd ?? null,
      updatedAt: timeOf(p.updatedAt), phase: summary ? summaryWords(summary) : null, stands: standsOf(summary), ...behindOf(summary), ...thereOf(summary),
      // Whether another program has this past session open: true, false, or not known (null: the entry did not say). A session Undivided
      // has open itself is Undivided's, and nothing is said of it.
      ...(liveId === null ? heldOf(p) : {}),
    }));
  }
  for (const s of live ?? []) {
    if (used.has(s.id)) continue;
    rows.push(makeRow({
      key: `live:${s.id}`, live: true, ended: s.ended === true, liveId: s.id, sessionId: s.sessionId ?? null,
      title: clean(s.title), cwd: s.cwd ?? null, updatedAt: null, phase: summaryWords(s), stands: standsOf(s), ...behindOf(s), ...thereOf(s),
    }));
  }
  return rows;
}

/** The background tasks that still run in a session, on its row only when there are any. */
const behindOf = (s) => (runningBehind(s) ? { background: runningBehind(s) } : {});

/** That a session is on claude.ai, on its row only when it is. */
const thereOf = (s) => (s?.claudeAi && !s.ended ? { claudeAi: s.claudeAi } : {});

/** The held state of a past entry as the row carries it: `heldElsewhere` is true, false or null (not known), `heldStatus` only with true. */
function heldOf(p) {
  const held = typeof p?.heldElsewhere === "boolean" ? p.heldElsewhere : null;
  return { heldElsewhere: held, ...(held === true && typeof p.heldStatus === "string" && p.heldStatus ? { heldStatus: p.heldStatus } : {}) };
}

function makeRow(r) {
  const title = r.title || UNTITLED;
  const cwd = typeof r.cwd === "string" && r.cwd.trim() ? r.cwd : null;
  return {
    ...r,
    title,
    cwd,
    // A session open in Undivided is gone to, not resumed.
    resume: r.live ? { ok: false, why: "This session is already open in Undivided." } : resumeCheck({ cwd }),
    hay: `${title} ${cwd ?? ""}${r.live ? " live" : ""}${r.ended ? " ended" : ""}`.toLowerCase(),
  };
}

/** The words for when a row was last active, or what it is doing now. */
export function rowWhen(row, now = Date.now()) {
  const last = row.updatedAt === null ? null : `last active ${agoWords(row.updatedAt, now)}`;
  if (!row.live) return last ?? "last active at an unknown time";
  if (row.ended) return last ? `ended; ${last}` : "ended";
  return `open now: ${row.phase ?? "running"}${last ? `; ${last}` : ""}`;
}

/**
 * What a row says in the sidebar: a live session's phase in words, on its own so it can be seen from any other session ("Working",
 * "Waiting on you (1 request waiting)"), with `kind` for the style; and when it was last active.
 * @returns {{ phase: string | null, kind: string | null, when: string }}
 */
export function rowStatus(row, now = Date.now()) {
  const last = row.updatedAt === null ? null : `last active ${agoWords(row.updatedAt, now)}`;
  if (!row.live) return { phase: null, kind: null, when: last ?? "last active at an unknown time" };
  if (row.ended) return { phase: "Ended", kind: "ended", when: last ?? "" };
  return { phase: row.phase ?? "Open in Undivided", kind: row.stands ?? null, when: last ?? "" };
}

// ---- grouping and order -------------------------------------------------------------------------------------------

// Newest first; a live session with no time of its own counts as now.
const stamp = (r) => (r.updatedAt === null ? (r.live ? Infinity : -Infinity) : r.updatedAt);
const newestFirst = (a, b) => {
  if (a.live !== b.live) return a.live ? -1 : 1; // live first inside a folder
  const x = stamp(a), y = stamp(b);
  if (x !== y) return x > y ? -1 : 1;
  return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
};

/**
 * Rows grouped by project folder. The folder with a live session comes first, then by newest session; the
 * rows with no folder come last. Inside a folder: live sessions, then newest first.
 * @returns {Array<{ cwd: string | null, name: string, rows: Array<Object> }>}
 */
export function groupRows(rows) {
  const groups = new Map();
  for (const r of rows) {
    const g = groups.get(r.cwd) ?? { cwd: r.cwd, name: folderName(r.cwd), rows: [], rank: -Infinity };
    g.rows.push(r);
    g.rank = Math.max(g.rank, r.live ? Infinity : stamp(r));
    groups.set(r.cwd, g);
  }
  const list = [...groups.values()];
  for (const g of list) g.rows.sort(newestFirst);
  list.sort((a, b) => {
    if ((a.cwd === null) !== (b.cwd === null)) return a.cwd === null ? 1 : -1;
    if (a.rank !== b.rank) return a.rank > b.rank ? -1 : 1;
    return String(a.cwd) < String(b.cwd) ? -1 : 1;
  });
  return list.map(({ cwd, name, rows: rs }) => ({ cwd, name, rows: rs }));
}

// ---- the filter -------------------------------------------------------------------------------------------

/** The rows that contain every word typed (any case) in their title or folder. With nothing typed: the same array. */
export function filterRows(rows, query) {
  const words = String(query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return rows;
  return rows.filter((r) => words.every((w) => r.hay.includes(w)));
}

/** The newest past session of a folder (the one "continue the latest" resumes), whatever the filter. Null if there is none. */
export function latestInFolder(rows, cwd) {
  if (typeof cwd !== "string" || !cwd) return null;
  let best = null;
  for (const r of rows) {
    if (r.cwd !== cwd || !r.sessionId) continue;
    if (best === null || stamp(r) > stamp(best) || (stamp(r) === stamp(best) && r.key < best.key)) best = r;
  }
  return best;
}

// ---- closing --------------------------------------------------------------------------------------------------------

/**
 * Whether closing needs a second, deliberate step. Takes a live session's summary (phase, waiting, ended) or its
 * whole state (phase, turnOk, requests). A turn running, or a request waiting, needs it; an ended one does not.
 * @returns {{ confirm: boolean, why: string | null }}
 */
export function closeCheck(s) {
  if (!s || s.ended) return { confirm: false, why: null };
  const waiting = typeof s.waiting === "number" ? s.waiting : Array.isArray(s.requests) ? s.requests.length : 0;
  // With turnOk it is known whether the turn is still going; without it, a failed step may be either.
  const running = "turnOk" in s ? turnActive(s) : s.phase === "working" || s.phase === "waiting" || s.phase === "failed";
  if (waiting > 0) return { confirm: true, why: `${waiting === 1 ? "A request is" : `${waiting} requests are`} waiting on you. Closing now drops ${waiting === 1 ? "it" : "them"}; the agent never gets an answer.` };
  if (running) return { confirm: true, why: "A turn is still running. Closing now stops it." };
  return { confirm: false, why: null };
}

// ---- the portfolio, as a theme asks for it -----------------------------------------------------------------------------------

/**
 * Every project and its sessions, as the list of sessions groups them (sessionRows, then groupRows): the project with a live
 * session first, then by newest session; inside one, live sessions, then newest first.
 * @returns {Array<{ cwd: string | null, name: string, sessions: Array<Object> }>}
 */
export function projects({ live = [], past = [] } = {}) {
  return groupRows(sessionRows({ live, past })).map(({ cwd, name, rows }) => ({ cwd, name, sessions: rows }));
}

/**
 * The live sessions other than the one shown that are waiting on the user (a request or a question; never one that is working,
 * finished, failed or ended), in the order of the list the store keeps current. `title` is what the list shows for it (its past
 * record's title when it has one), `words` its phase as the list says it ("Waiting on you (1 request waiting)"). `waitingFor` is
 * there when the server's list says it: what the session waits for, in one line of words ("Write notes.txt"), or null.
 * @param {{ sessions?: Array<Object> | null, past?: Array<Object> | null } | null} meta  the store's meta
 * @param {string | null} shownId  the live session shown (meta.handle), or null
 * @returns {Array<{ id: string, cwd: string | null, title: string, words: string, waitingFor?: string | null }>}
 */
export function waitingElsewhere(meta, shownId) {
  const waiting = (meta?.sessions ?? []).filter((x) => x && !x.ended && x.waiting > 0 && x.id !== shownId);
  if (!waiting.length) return [];
  const rows = new Map(sessionRows({ live: waiting, past: meta?.past ?? [] }).filter((r) => r.liveId !== null).map((r) => [r.liveId, r]));
  return waiting.map((x) => {
    const row = rows.get(x.id);
    const out = { id: x.id, cwd: row?.cwd ?? null, title: row?.title ?? UNTITLED, words: summaryWords(x) };
    // What it waits for, as the server's list says it (a line of words); only when the list says anything.
    if (Object.hasOwn(x, "waitingFor")) out.waitingFor = typeof x.waitingFor === "string" ? x.waitingFor : null;
    return out;
  });
}

/**
 * Where a session stands, from the state the page holds for it: its phase in the words the bar uses (phaseWords), what the
 * user last asked it ("(image)" for a message of pictures alone, as a title says it) and what it last said (the session's own, not
 * a subagent's; what it is saying now, while it writes); null for one not there yet. `saidSince`: it said that after it was asked.
 * `saying`: it is still being written.
 * @returns {{ phaseWords: { word: string, detail: string }, lastAsked: string | null, lastSaid: string | null, saidSince: boolean, saying: boolean }}
 */
export function standing(state) {
  const items = Array.isArray(state?.items) ? state.items : [];
  const last = (fits) => items.findLastIndex((it) => it && (it.agentId ?? null) === null && typeof it.text === "string" && fits(it));
  const asked = last((it) => it.type === "prompt" && !it.source && (it.text || it.images?.length)); // a message nobody typed has a source
  const said = last((it) => it.type === "reply" && it.text.trim());
  const now = typeof state?.live?.text === "string" && state.live.text.trim() ? state.live.text : null;
  return {
    phaseWords: phaseWords(state ?? { phase: "idle" }),
    lastAsked: asked < 0 ? null : items[asked].text || "(image)",
    lastSaid: now ?? (said < 0 ? null : items[said].text),
    saidSince: now !== null || said > asked,
    saying: now !== null,
  };
}
