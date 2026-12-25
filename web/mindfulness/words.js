// Mindfulness's words: what is said of a project, of all of them, of a session that waits elsewhere, and of when. No DOM, no network. Where
// something stands is the kit's (stands.js), and what the agent is doing is too (plain.js): this only puts them in sentences with names in them.
// Everything a person reads is said plainly, from their side; nothing is a count on a badge.
import { agoWords, folderName } from "../kit/portfolio.js";
import { cutWords, oneLine } from "../kit/format.js";
import { markdownWords } from "../kit/markdown.js";
import { displayName } from "../kit/composer.js";
import { watchedElsewhere } from "../kit/watch.js";
import { projectBehind, projectStands, behindWords } from "../kit/stands.js";
import { nowWords, wantsWords } from "../kit/plain.js";

/** What a project is known by on the page: its folder, or "" for sessions that say none. */
export const keyOf = (p) => p.cwd ?? "";

/** The most projects shown before the rest recede behind "Show all". */
export const SHOWN = 24;

/**
 * The session going into a project opens: a live session there that waits on you (the newest first, as the portfolio orders them),
 * else its live session that has not ended, else its newest session that can be read. Null if it has none. A project that says it
 * waits on you opens on the session that waits, not merely the newest.
 */
export function targetOf(project) {
  const rows = project?.sessions ?? [];
  const open = rows.filter((r) => r.live && !r.ended);
  return open.find((r) => r.stands === "waiting") ?? open[0] ?? rows.find((r) => r.sessionId) ?? rows[0] ?? null;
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

const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;

/** How long, in the largest measure that is true: "less than a minute", "6 minutes", "2 hours". Never seconds: nothing here counts. */
export function spanWords(ms) {
  if (!(ms >= MINUTE)) return "less than a minute";
  const of = (n, what) => `${n} ${what}${n === 1 ? "" : "s"}`;
  if (ms < HOUR) return of(Math.floor(ms / MINUTE), "minute");
  if (ms < DAY) return of(Math.floor(ms / HOUR), "hour");
  return of(Math.floor(ms / DAY), "day");
}

/** When, as one would say it: "today at 09:40", "yesterday at 18:12", "on Tuesday at 16:05", "on 12 December". */
export function whenWords(ms, now = Date.now()) {
  const d = new Date(ms), today = new Date(now);
  const clock = d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  const days = Math.round((new Date(now).setHours(0, 0, 0, 0) - new Date(ms).setHours(0, 0, 0, 0)) / DAY);
  if (days <= 0) return `today at ${clock}`;
  if (days === 1) return `yesterday at ${clock}`;
  if (days < 7) return `on ${d.toLocaleDateString("en-GB", { weekday: "long" })} at ${clock}`;
  return `on ${d.toLocaleDateString("en-GB", { day: "numeric", month: "long", ...(d.getFullYear() === today.getFullYear() ? {} : { year: "numeric" }) })}`;
}

export const capital = (s) => s.charAt(0).toUpperCase() + s.slice(1);
/** What a working row says it is at: a command by its own words, which is what one looks for in a list; anything else as the kit says it. */
function atWords(row) {
  const ran = /^Bash\s+(\S.*)$/.exec(oneLine(row?.now, 200));
  if (ran) return `running ${displayName(cutWords(ran[1], 48))}`;
  return nowWords(row)?.replace(/^It (is|has) /, (_, v) => (v === "is" ? "" : "has ")).replace(/\.$/, "") ?? "working";
}
const REST = { finished: "Finished", stopped: "Stopped", failed: "Stopped by an error", new: "Open, nothing asked yet" };

/**
 * What a row of the overview says of a project: what it wants of you, what it does and for how long, or how it was left. Only what the list of
 * sessions knows, and nothing that it does not.
 * @param {{ cwd: string | null, name: string, sessions: Array<object> }} project  as the kit's projects() gives it
 * @param {Map<string, object>} liveById the server's list of live sessions, by id
 * @returns {{ stands: string, say: string, old: boolean, there?: string, behind?: number, endedAt?: number | null }}  `old`: nothing happened there for more than a day;
 *   `there`: what is said after it, quietly, only when a session here is on claude.ai;
 *   `behind`: how many background tasks still run where no turn does; `endedAt`: when what is open there came to rest
 */
export function projectWords(project, liveById, now = Date.now()) {
  const there = thereWords(project, liveById);
  return { ...standing(project, liveById, now), ...(there ? { there } : {}) };
}
/** Of the session that is spoken of first, or else of another one here. */
function thereWords(project, liveById) {
  const stands = projectStands(project.sessions);
  const open = project.sessions.filter((r) => r.live && !r.ended);
  const on = (r) => Boolean(liveById.get(r.liveId)?.claudeAi);
  const spoken = open.filter((r) => r.stands === stands).map((r) => liveById.get(r.liveId)).filter(Boolean);
  const first = stands === "waiting" ? (spoken.find((x) => x.waitingFor) ?? spoken[0]) : spoken[0];
  return first?.claudeAi ? ", on claude.ai too" : open.some(on) ? ", another session on claude.ai" : "";
}
function standing(project, liveById, now) {
  const stands = projectStands(project.sessions);
  const rows = project.sessions.filter((r) => r.live && !r.ended && r.stands === stands);
  const live = rows.map((r) => liveById.get(r.liveId)).filter(Boolean);
  if (stands === "waiting") {
    const others = rows.length - 1;
    const more = others === 1 ? ", and so does another session here" : others > 1 ? `, and so do ${others} other sessions here` : "";
    const first = live.find((x) => x.waitingFor) ?? live[0];
    const say = wantsWords(first?.waitingFor);
    return { stands, say: `${capital(more && !say.startsWith("wants") ? "needs an answer" : say)}${more}`, old: false };
  }
  if (stands === "working") {
    const first = live[0];
    const doing = atWords(first);
    const long = Number.isFinite(first?.turnMs) && first.turnMs >= MINUTE ? `, ${spanWords(first.turnMs)} so far` : "";
    const others = rows.length - 1;
    return { stands, say: `${capital(doing)}${long}${others ? `, and ${others === 1 ? "another session" : `${others} other sessions`} too` : ""}`, old: false };
  }
  const ended = Math.max(...live.map((x) => Date.parse(x.turnEndedAt ?? "")).filter(Number.isFinite), -Infinity); // a session open here may not be in the list of past ones yet
  const known = newest(project);
  const last = ended > (known ?? -Infinity) ? ended : known;
  const ago = last === null ? "" : agoWords(last, now);
  const how = REST[stands] ?? "";
  const behind = projectBehind(project.sessions);
  const say = how ? `${how}${ago ? `, ${ago}` : ""}` : ago ? capital(ago) : "Some time ago";
  return { stands, say: behind ? `${behindWords(behind)} ${say}.` : say, old: !behind && (last === null || now - last > DAY), behind, endedAt: Number.isFinite(ended) ? ended : null };
}

/** Names as one says them: "a", "a and b", "a, b and 2 others". */
export function namesOf(names, most = 2) {
  if (names.length <= 1) return names[0] ?? "";
  if (names.length <= most) return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
  const rest = names.length - most;
  return `${names.slice(0, most).join(", ")} and ${rest === 1 ? "one other" : `${rest} others`}`;
}

const COUNT = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine"];

/**
 * The overview's one large sentence, in names, two at most, as the sentences it is made of. What waits always comes first, and is never left out.
 * @param {{ waiting: string[], working: string[], others: number, behind?: string[], failed?: string[] }} all names of projects, and how many projects are
 *   neither. `behind`: no turn runs there, and a background task still does; `failed`: an error stopped it, and you have not been there since
 */
export function headline({ waiting, working, others, behind = [], failed = [] }) {
  const broke = failed.length ? `${namesOf(failed)} ${failed.length === 1 ? "was" : "were"} stopped by an error.` : "";
  const out = [];
  if (waiting.length) out.push(`${namesOf(waiting)} ${waiting.length === 1 ? "needs" : "need"} an answer.`);
  if (working.length) {
    const room = Math.max(0, 2 - waiting.length);
    const who = room > 0 ? namesOf(working, room) : `${COUNT[working.length] ?? working.length} ${working.length === 1 ? "other" : "others"}`;
    out.push(`${who} ${working.length === 1 ? "is" : "are"} at work.`);
  }
  if (!out.length) {
    if (behind.length) return [`${namesOf(behind)} still ${behind.length === 1 ? "has" : "have"} a background task running.`, broke || "Nothing needs you."];
    return broke ? ["Nothing is running.", broke] : ["Nothing is running, and nothing needs you."];
  }
  if (broke) out.push(broke);
  else if (others > 0) out.push("The rest can wait.");
  return out;
}

/** What the large sentence begins with, without the names, for where they leave no room for the list that has them. null when nothing waits or works. */
export function headlineShort({ waiting, working }) {
  const say = (n, one, more) => `${COUNT[n] ?? n} ${n === 1 ? `project ${one}` : `projects ${more}`}.`;
  if (waiting.length) return say(waiting.length, "needs an answer", "need an answer");
  return working.length ? say(working.length, "is at work", "are at work") : null;
}

const TREE = /^(.+?)[\\/](?:\.claude[\\/]worktrees|\.worktrees)[\\/][^\\/]+(?:[\\/].*)?$/;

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
  const rank = (r) => (r.live && !r.ended ? (r.stands === "waiting" ? 0 : 1) : 2);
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
  if (typeof cwd !== "string" || /[\\/]\.undivided[\\/]demo[\\/]/.test(cwd)) return false; // --demo's own projects are there to be seen
  return /^\/(private\/)?(tmp|var\/folders)(\/|$)/.test(cwd) || /\/Library\/Application Support\/Claude\/scratch-workspaces(\/|$)/.test(cwd) || /[\\/]\.(undivided|cairn)[\\/]scratch([\\/]|$)/.test(cwd) || /^[A-Za-z]:\\Users\\[^\\]+\\AppData\\Local\\Temp(\\|$)/i.test(cwd);
}

/** Whether a project holds every word typed (any case): in its name, its folder, or a session's title. */
export function matches(project, query) {
  const words = String(query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = `${project.name} ${project.cwd ?? ""} ${project.sessions.map((r) => r.title).join(" ")}`.toLowerCase();
  return words.every((w) => hay.includes(w));
}

const sameProject = (x, here) => here !== null && rootOf(x.cwd) === rootOf(here);

/**
 * What is said while sessions other than the one shown wait for an answer: `label` the short words in the head ({ who, needs }), `say` the sentence a
 * screen reader is told once. Null and "" when nothing waits. A session is called by its project, or, in the project you are in (`here`, the folder of the
 * session shown), by its own name.
 */
export function elsewhereWords(waiting, here = null) {
  if (!waiting.length) return { say: "", label: null };
  const names = [...new Set(waiting.map((x) => (sameProject(x, here) ? `“${displayName(oneLine(x.title, 28))}”` : displayName(folderName(rootOf(x.cwd))))))];
  const one = waiting.length === 1 ? waiting[0] : null;
  const pair = names.slice(0, 2).join(" and ");
  // `who` may be cut short where there is little room, so two names are said only when they are short; `needs` never is.
  const who = names.length === 1 ? names[0] : names.length === 2 && pair.length <= 24 ? pair : `${names.length} others`;
  const label = { who, needs: names.length === 1 ? "needs an answer" : "need an answer" };
  const where = one ? (sameProject(one, here) ? `Another session here, ${names[0]},` : names[0]) : null;
  return { label, say: one ? `${where} ${wantsWords(one.waitingFor)}.` : `${namesOf(names)} need an answer.` };
}

/** One session that waits, in the note: the project, the session, and what it wants. */
export function waitingEntry(x) {
  return { project: displayName(folderName(rootOf(x.cwd))), session: displayName(oneLine(x.title, 80)), what: `${capital(wantsWords(x.waitingFor))}.` };
}

// ---- what was asked, and how it ended ------------------------------------------------------------------------------------------------

const own = (it) => (it.agentId ?? null) === null;
/** Whether a message says what is wanted, and does not only answer ("yes, go on") or give a command. */
const saysWhat = (text) => text.split(/\s+/).length >= 5 && !text.startsWith("/");

/** The request that set the work going: the newest message of yours that says what to do, not a word along the way. "" when there is none. */
export function askedFor(state, max = 200) {
  const mine = (state?.items ?? []).filter((it) => own(it) && it.type === "prompt" && !it.source && it.text?.trim()).map((it) => it.text.trim());
  const text = mine.findLast(saysWhat) ?? mine.at(-1) ?? "";
  return displayName(cutWords(text, max));
}

/** The last thing it said since you asked, as plain words. "" when it said nothing. */
export function endedWith(state, max = 260) {
  const items = state?.items ?? [];
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i];
    if (!own(it)) continue;
    if (it.type === "prompt" && !it.source) return "";
    if (it.type === "reply" && it.text?.trim()) return displayName(cutWords(markdownWords(it.text.slice(0, 6000)), max));
  }
  return "";
}
