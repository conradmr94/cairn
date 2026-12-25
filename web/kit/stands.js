// The kit's (web/kit/): where a session or a project stands. One function, for every screen: the overview, the way in, the quiet view, the way
// out, and the end of the day all ask this, so no two of them can say different things of the same session. No DOM, no network.
//
//   standsOf(x)             -> "working" | "waiting" | "finished" | "stopped" | "failed" | "closed" | "new"
//   projectStands(rows)     -> the same, for all of a project's sessions: what needs you first, then what works, then the newest
//   standsWords(stands, n)  -> { say, still }   whole sentences: "It has finished."  "Nothing is running." `n`: background tasks that still run
//   runningBehind(x)        -> how many background tasks still run, whatever became of the turn that started them
//   projectBehind(rows)     -> the same, for all of a project's sessions
//   behindWords(n)          -> "One background task is still running."  "" for none
//   beganAt(state)          -> when what it works on now, or worked on last, was asked (epoch ms, or null)
//   sinceAt(state)          -> when it came to stand as it does
//
// `x` is any of the three things the page knows a session as: a summary of the server's list, a row of the portfolio, or a session's whole state.
//   working    a turn runs (a step of it may have failed: the turn goes on)
//   waiting    it needs an answer from you
//   finished   the last turn ended by itself
//   stopped    you stopped the last turn
//   failed     an error ended the last turn
//   closed     it does not run here (a past session, or one that has ended)
//   new        it is open, and nothing has been asked in it

const ENDED = { ok: "finished", stopped: "stopped", failed: "failed" };

export function standsOf(x) {
  if (!x || typeof x !== "object") return "closed";
  if (typeof x.stands === "string") return x.stands; // a row of the portfolio: worked out when it was made
  if (x.ended === true) return "closed";
  if (x.waiting > 0 || x.requests?.length > 0) return "waiting";
  // How the last turn ended, when that is known in a word: an error and a stop by hand can leave the same phase.
  if (x.phase !== "working" && x.phase !== "waiting" && ENDED[x.turnEnd]) return ENDED[x.turnEnd];
  switch (x.phase) {
    case "waiting": return "waiting";
    case "working": return "working";
    case "failed": return x.turnOk === false ? "failed" : "working";
    case "finished": return x.turnOk === false ? "stopped" : "finished";
    case "idle": return "new";
    default: return "closed";
  }
}

/** The first of these that any session of the project is, is what is said of the project. */
const ORDER = ["waiting", "working"];

/** Where a project stands, from the rows of its sessions (portfolio.js), newest first. */
export function projectStands(rows) {
  const all = (rows ?? []).map(standsOf);
  return ORDER.find((s) => all.includes(s)) ?? all.find((s) => s !== "closed") ?? "closed";
}

/** How many background tasks still run in a project, over all its sessions. */
export const projectBehind = (rows) => (rows ?? []).reduce((n, r) => n + runningBehind(r), 0);

const WORDS = {
  working: { say: "It is still working.", still: "It goes on without you." },
  waiting: { say: "It is waiting for your answer.", still: "It will wait." },
  finished: { say: "It has finished.", still: "Nothing is running." },
  stopped: { say: "You stopped it.", still: "Nothing is running." },
  failed: { say: "It was stopped by an error.", still: "Nothing is running." },
  closed: { say: "It is closed.", still: "Nothing is running." },
  new: { say: "Nothing has been asked here yet.", still: "Nothing is running." },
};
export function standsWords(stands, behind = 0) {
  const words = WORDS[stands] ?? WORDS.closed;
  return behind > 0 && words.still === WORDS.closed.still && stands !== "closed" ? { ...words, still: behindWords(behind) } : words;
}

export function runningBehind(x) {
  if (!x || typeof x !== "object" || x.ended === true) return 0;
  return Array.isArray(x.background) ? x.background.filter((b) => b?.running === true).length : Number.isInteger(x.background) && x.background > 0 ? x.background : 0;
}

export const behindWords = (n) => (n > 0 ? `${n === 1 ? "One background task is" : `${n} background tasks are`} still running.` : "");

const timeOf = (ts) => {
  const t = typeof ts === "number" ? ts : Date.parse(ts ?? "");
  return Number.isFinite(t) ? t : null;
};
const own = (it) => it && (it.agentId ?? null) === null;

/** When you asked for what it works on now, or worked on last. A message nobody typed (a task's end, a subagent's report) is not one. */
export function beganAt(state) {
  const began = timeOf(state?.turnStartedAt);
  if (began !== null) return began;
  const items = Array.isArray(state?.items) ? state.items : [];
  return timeOf(items.findLast((it) => own(it) && it.type === "prompt" && !it.source && it.ts)?.ts);
}

/** When it came to stand as it does: a request's own time while one waits, else the last thing that happened. */
export function sinceAt(state) {
  if (state?.requests?.length) return timeOf(state.requests[0].ts) ?? timeOf(state.items?.findLast((it) => it?.ts)?.ts);
  if (standsOf(state) === "working") return beganAt(state);
  return timeOf(state?.turnEndedAt) ?? timeOf(state?.items?.findLast((it) => it?.ts)?.ts);
}
