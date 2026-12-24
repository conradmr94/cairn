// Mindfulness's words: what the overview says of each project, where going in leads, what the orb says, and where a project left
// stands. No DOM, no network. Everything a person reads is said plainly, from their side; nothing is counted on a badge (R8).
import { agoWords, folderName } from "../kit/portfolio.js";
import { oneLine } from "../kit/format.js";
import { displayName } from "../kit/composer.js";
import { watchedElsewhere } from "../kit/watch.js";

/** The most projects shown before the rest recede behind "Show all" (the user has ~80); and the most shown as large covers. */
export const NEAR = 3;
export const SHOWN = 24;

/**
 * The session going into a project opens: a live session there that waits on you (the newest first, as the portfolio orders them),
 * else its live session that has not ended, else its newest session that can be read. Null if it has none. A project that says it
 * waits on you opens on the session that waits, not merely the newest.
 */
export function targetOf(project) {
  const rows = project?.sessions ?? [];
  const open = rows.filter((r) => r.live && !r.ended);
  return open.find((r) => r.phaseKind === "waiting") ?? open[0] ?? rows.find((r) => r.sessionId) ?? rows[0] ?? null;
}

/** The address of a session: live, watched (held by another program), or read. */
export function hrefOf(row) {
  const enc = encodeURIComponent;
  if (row.live && row.liveId) return `/?s=${enc(row.liveId)}`;
  if (watchedElsewhere(row)) return `/?w=${enc(row.sessionId)}`;
  return `/?p=${enc(row.sessionId)}`;
}

/** The newest time any session of a project was active, or null. */
function newest(project) {
  let best = null;
  for (const r of project.sessions) if (r.updatedAt !== null && (best === null || r.updatedAt > best)) best = r.updatedAt;
  return best;
}

/**
 * What the overview says of a project: whether anything there waits on you (and for what, as the list says it), is working, or is
 * open; else when it was last active. Only what the list of sessions knows (R5: the project just left says more, see leftWords).
 * @param {{ cwd: string | null, name: string, sessions: Array<object> }} project  as the kit's projects() gives it
 * @param {Map<string, object>} liveById the server's list of live sessions, by id (for waitingFor)
 * @returns {{ kind: "waiting" | "working" | "open" | "quiet", state: string, when: string }}
 */
export function projectWords(project, liveById, now = Date.now()) {
  const open = project.sessions.filter((r) => r.live && !r.ended);
  const last = newest(project);
  const when = last === null ? (open.length ? "" : "Last active at a time not known.") : `Last active ${agoWords(last, now)}.`;
  const waiting = open.filter((r) => r.phaseKind === "waiting");
  if (waiting.length) {
    const fors = waiting.map((r) => liveById.get(r.liveId)?.waitingFor).filter((x) => typeof x === "string" && x.trim());
    const what = fors.length ? `: ${displayName(oneLine(fors[0], 90)).replace(/[.?!:;,]+$/, "")}` : "";
    const others = waiting.length - 1;
    const more = others === 1 ? ", and in another session here" : others > 1 ? `, and in ${others} other sessions here` : "";
    return { kind: "waiting", state: `Waiting on you${what}${more}.`, when: "" };
  }
  const working = open.filter((r) => r.phaseKind === "working" || r.phaseKind === "failed");
  if (working.length) return { kind: "working", state: working.length === 1 ? "Working now." : "Working now, in more than one session.", when: "" };
  if (open.length) return { kind: "open", state: "Open, and done for now.", when };
  return { kind: "quiet", state: "", when };
}

/**
 * What a cover or card says at a glance: one short line ("Waiting on you", "Working", "4 minutes ago", "Yesterday"). A cover may
 * add what the session waits for, when that is short. The whole sentence (projectWords) is said to a screen reader and in a tooltip.
 * @returns {{ kind: string, short: string, full: string }}
 */
export function shortWords(project, liveById, now = Date.now(), { cover = false } = {}) {
  const w = projectWords(project, liveById, now);
  const full = [w.state, w.when].filter(Boolean).join(" ");
  const cap = (t) => t.charAt(0).toUpperCase() + t.slice(1);
  if (w.kind === "waiting") {
    const what = /^Waiting on you: ([^,]*?)(,|\.$)/.exec(w.state)?.[1] ?? "";
    return { kind: w.kind, short: cover && what && what.length <= 34 ? `Waiting on you: ${what}` : "Waiting on you", full };
  }
  if (w.kind === "working") return { kind: w.kind, short: "Working", full };
  const last = newest(project);
  if (last !== null) return { kind: w.kind, short: cap(agoWords(last, now)), full };
  return { kind: w.kind, short: w.kind === "open" ? "Open" : "Some time ago", full };
}

/** Whether a project holds every word typed (any case): in its name, its folder, or a session's title. */
const TREE = /^(.+?)\/(?:\.claude\/worktrees|\.worktrees)\/[^/]+(?:\/.*)?$/;

/** The project a folder belongs to: a git worktree kept inside a repository (.claude/worktrees/x, .worktrees/x) belongs to the repository. */
export function rootOf(cwd) {
  if (typeof cwd !== "string") return cwd ?? null;
  return TREE.exec(cwd)?.[1] ?? cwd;
}

/**
 * The kit's projects with each repository's worktrees gathered under the repository. The order stays (a project is where its first
 * part was); inside one: sessions waiting on you, then open ones, then the newest first.
 * @param {Array<{ cwd: string | null, name: string, sessions: object[] }>} list
 */
export function gather(list) {
  const byRoot = new Map();
  for (const p of list) {
    const root = rootOf(p.cwd);
    const g = byRoot.get(root);
    if (g) g.sessions.push(...p.sessions);
    else byRoot.set(root, { cwd: root, name: root === p.cwd ? p.name : folderName(root), sessions: [...p.sessions] });
  }
  const rank = (r) => (r.live && !r.ended ? (r.phaseKind === "waiting" ? 0 : 1) : 2);
  const time = (r) => (r.updatedAt === null ? (r.live ? Infinity : -Infinity) : r.updatedAt);
  for (const g of byRoot.values()) g.sessions.sort((a, b) => rank(a) - rank(b) || (time(a) === time(b) ? 0 : time(a) > time(b) ? -1 : 1));
  return [...byRoot.values()];
}

/**
 * A folder nobody chose as a project: a temporary one (a test's, a tool's scratch space) or one that Undivided (or cairn, as it was
 * called before) or the Claude desktop app made for a session started without a folder. The page of projects sets these aside until
 * asked for; their sessions are still found by typing.
 * @param {string | null} cwd
 */
export function isAside(cwd) {
  if (typeof cwd !== "string") return false;
  return /^\/(private\/)?(tmp|var\/folders)(\/|$)/.test(cwd) || /\/Library\/Application Support\/Claude\/scratch-workspaces(\/|$)/.test(cwd) || /\/\.(undivided|cairn)\/scratch(\/|$)/.test(cwd);
}

export function matches(project, query) {
  const words = String(query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = `${project.name} ${project.cwd ?? ""} ${project.sessions.map((r) => r.title).join(" ")}`.toLowerCase();
  return words.every((w) => hay.includes(w));
}

/**
 * The orb's words, for the sessions other than the one shown that wait on you (the kit's waitingElsewhere): what it says once, to
 * a screen reader, and its name as a control. Both empty when nothing waits.
 */
export function orbWords(waiting) {
  if (!waiting.length) return { say: "", label: "" };
  const where = [...new Set(waiting.map((x) => displayName(folderName(x.cwd))))];
  const names = where.length === 1 ? where[0] : `${where.slice(0, -1).join(", ")} and ${where.at(-1)}`;
  const one = waiting.length === 1 ? waiting[0] : null;
  const what = one?.waitingFor ? `: ${displayName(oneLine(one.waitingFor, 90))}` : "";
  const say = one ? `A session in ${names} is waiting on you${what}.` : `Sessions in ${names} are waiting on you.`;
  return { say, label: `Waiting on you elsewhere, in ${names}. Open to see what for (o).` };
}

/** One waiting session in the orb's panel: the project, the session, and what it waits for. */
export function waitingEntry(x) {
  return {
    project: displayName(folderName(x.cwd)),
    session: displayName(oneLine(x.title, 80)),
    what: x.waitingFor ? `Waiting on you: ${displayName(oneLine(x.waitingFor, 160))}` : `Waiting on you: ${x.words}`,
  };
}
