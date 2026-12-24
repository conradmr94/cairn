// The kit's (web/kit/), shared by every theme.
// The session's status (F23, F24, F26, F27) as plain functions from state to words: the agent's task list, the
// background tasks, how full the context is, the cost and the plan, and Claude Code's own rate-limit message.
// No DOM, no network; the view draws what these say (tested in test/web-view.test.js).
//
// What it never does: say a number the SDK did not give (a percentage, a window size), interpret a rate-limit
// message, show anything about the account but the plan's name, or bind a key to stop, compact or clear. Those three
// take two deliberate presses (confirmStep), and compact and clear are the slash commands of the same name, sent as
// the ordinary prompts they are.
import { count } from "./format.js";
import { displayName } from "./composer.js";
import { heldQuestion, mayResumeHeld } from "./watch.js";

const list = (v) => (Array.isArray(v) ? v : []);
const plural = (n, one, many) => `${count(n)} ${n === 1 ? one : many}`;

// Text that came from outside (the agent's task text, a background task's label, Claude Code's rate-limit message) is
// shown with bidi and control characters made visible (composer.js displayName), so it cannot display as something else.
// What it said is never changed for any other use: only what is drawn.
/** One line: its line breaks are spaces. */
const shownLine = (t) => displayName(String(t ?? "").replace(/\r?\n|\r/g, " "));
/** Several lines: each line made safe, the line breaks kept. */
const shownLines = (t) => String(t ?? "").split(/\r\n|\n|\r/).map(displayName).join("\n");

// ---- F24: the task list -----------------------------------------------------------------------------------------

const TASK_WORDS = { completed: "done", in_progress: "in progress", pending: "not started" };

/** How far the agent's task list has got: counts and a sentence. */
export function taskProgress(tasks) {
  const all = list(tasks);
  const done = all.filter((t) => t.status === "completed").length;
  const doing = all.filter((t) => t.status === "in_progress").length;
  const todo = all.length - done - doing;
  if (!all.length) return { total: 0, done: 0, doing: 0, todo: 0, words: "No task list: the agent has not made one." };
  const parts = [`${done} of ${all.length} done`];
  if (doing) parts.push(`${doing} in progress`);
  if (todo) parts.push(`${todo} not started`);
  return { total: all.length, done, doing, todo, words: `Tasks: ${parts.join(", ")}.` };
}

/** Each task in the agent's order, with its status in words. */
export function taskRows(tasks) {
  return list(tasks).map((t) => ({ id: t.id, text: shownLine(t.text), status: t.status, words: TASK_WORDS[t.status] ?? "not started" }));
}

// ---- F23: background tasks ------------------------------------------------------------------------------------------

const KIND_WORDS = { bash: "shell command", agent: "subagent" };

/** "started at 10:03:22" (the viewer's own clock), or that it is not known. */
function startedWords(iso) {
  const t = typeof iso === "string" ? Date.parse(iso) : NaN;
  if (!Number.isFinite(t)) return "start time not known";
  return `started at ${new Date(t).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false })}`;
}

/**
 * The background tasks as rows, in the order they started. `live`: the session is reachable and running; only then is
 * a task that was running still called running, and only then can one be stopped. Otherwise it is "unfinished": it was
 * running when the session ended or was last seen, and nothing here knows whether it still does.
 */
export function backgroundRows(background, { live }) {
  return list(background).map((b) => {
    const status = !b.running ? "ended" : live ? "running" : "unfinished";
    return {
      id: b.id,
      kind: b.kind,
      kindWords: KIND_WORDS[b.kind] ?? String(b.kind),
      label: shownLine(b.label),
      note: typeof b.note === "string" && b.note ? shownLine(b.note) : null,
      status,
      running: status === "running",
      canStop: status === "running",
      words: status === "running" ? "running" : status === "ended" ? "ended" : "unfinished: it was running when the session ended or was last seen, and whether it still runs is not known",
      started: startedWords(b.startedAt),
    };
  });
}

/** "3 background tasks, 2 running", or that there are none. */
export function backgroundHeading(rows) {
  const all = list(rows);
  if (!all.length) return "No background tasks.";
  const running = all.filter((r) => r.status === "running").length;
  const unfinished = all.filter((r) => r.status === "unfinished").length;
  const tail = unfinished ? `${count(unfinished)} not known to have ended` : running ? `${count(running)} running` : "none running";
  return `${plural(all.length, "background task", "background tasks")}, ${tail}`;
}

// ---- F26: context, compaction, clear -----------------------------------------------------------------------------------

/** How full the context is, with the numbers as the SDK gave them; "not known" when they are not there. */
export function contextWords(context) {
  if (!context || !Number.isFinite(context.used)) return "Context: not known. Claude Code reports it at the end of a turn.";
  const percent = Number.isFinite(context.percent) ? ` (${context.percent}%)` : "";
  if (Number.isFinite(context.max)) return `Context: ${count(context.used)} of ${count(context.max)} tokens used${percent}.`;
  return `Context: ${count(context.used)} tokens used${percent}; the size of the window was not reported.`;
}

/** What the context line is, and what it is not: a count of its own, not the compaction marker's. */
export function contextNote() {
  return "This figure is Claude Code's own reading at the end of the last turn. It can differ from the \"after\" count in a compaction marker in the log, which Claude Code measured at that moment.";
}

const tokens = (n) => (Number.isFinite(n) ? `${count(n)} tokens` : "not known");

/** The words for a compaction or clear marker in the log: what it says, and what it means for what is shown. */
export function markerWords(item) {
  if (item?.type === "cleared") {
    return { head: "The conversation was cleared", detail: "A new conversation starts here. What was said before stays in this log, but Claude no longer has it." };
  }
  const how = item?.trigger === "manual" ? "Compacted on request (manual)" : item?.trigger === "auto" ? "Compacted automatically" : "How it was started is not known";
  return {
    head: "The conversation was compacted",
    detail: `${how}. Context before: ${tokens(item?.before)}. After: ${tokens(item?.after)}. What was said before stays in this log; Claude goes on from a summary of it.`,
  };
}

// ---- what the session runs on ------------------------------------------------------------------------------------------

/**
 * What the session runs on, as Claude Code reported it (the server's words, src/connections.js): { words, differs, cost }, or null when
 * it is not known (a past session does not say). `differs` is the warning when that is not what was chosen. `cost` is only for a
 * connection billed by use: under a subscription a cost at list prices says little.
 */
export function runsOn(state) {
  const c = state?.connection;
  if (typeof c?.words !== "string" || !c.words) return null;
  const usd = state.usage?.costUsd;
  const cost = !c.perUse ? null
    : Number.isFinite(usd) ? `About $${usd > 0 && usd < 0.01 ? "0.01" : usd.toFixed(2)} so far. This is an estimate: Claude Code counts it at Anthropic's prices.`
      : "An estimate of the cost shows here after the first turn.";
  return { words: shownLine(c.words), differs: typeof c.differs === "string" && c.differs ? shownLine(c.differs) : null, cost };
}

// ---- F27: plan, rate limits -------------------------------------------------------------------------------------------

/** The plan's name, and nothing else about the account. */
export function planWords(account) {
  return typeof account?.plan === "string" && account.plan ? `Plan: ${account.plan}` : "Plan: not known";
}

/** Claude Code's rate-limit message exactly as it was given (not trimmed, not read), or null when there is none. */
export function limitsText(limits) {
  return typeof limits?.text === "string" && limits.text ? limits.text : null;
}

/** The same message for showing in full: its own lines kept, bidi and control characters made visible. */
export function limitsShown(limits) {
  const text = limitsText(limits);
  return text === null ? null : shownLines(text);
}

const LIMIT_NAMES = { five_hour: "5-hour limit", seven_day: "Weekly limit", seven_day_opus: "Weekly Opus limit", seven_day_sonnet: "Weekly Sonnet limit", overage: "Extra usage" };
const LIMIT_PART = /^([A-Za-z0-9_ ]+): ([a-z_ ]+?)(, using overage)?(?:, utilization (\d+(?:\.\d+)?))?(?:, resets (\d{4}-\d\d-\d\dT[\d:.]+Z))?$/;

/**
 * The message in words a person reads, one line per limit: "Weekly limit: 66% used. Resets Sun 13 Dec, 21:00." The message is the
 * adapter's own line (`<kind>: <status>[, using overage][, utilization N][, resets ISO]`, joined by "; "); a part that is not in that
 * shape is shown as it was given, never guessed at. Null when there is no message. `when(date)` words a time (tests pass their own).
 */
export function limitsReadable(limits, { when = resetWords } = {}) {
  const text = limitsText(limits);
  if (text === null) return null;
  return text.split("; ").map((part) => {
    const m = LIMIT_PART.exec(part.trim());
    if (!m) return shownLine(part);
    const [, kind, status, overage, used, resets] = m;
    const name = LIMIT_NAMES[kind] ?? `${kind.replace(/_/g, " ")} limit`.replace(/ limit limit$/, " limit");
    const out = [];
    if (status === "rejected") out.push(`${name} reached.`);
    else if (used !== undefined) out.push(`${name}: ${Math.round(Number(used) * 100)}% used.`);
    else out.push(`${name}: ${status.replace(/_/g, " ")}.`);
    if (overage) out.push("Using extra usage.");
    const at = resets ? new Date(resets) : null;
    if (at && Number.isFinite(at.getTime())) out.push(`Resets ${when(at)}.`);
    return out.join(" ");
  });
}

/** A reset time in the reader's own zone: "Sun 13 Dec, 16:00". */
function resetWords(date) {
  try {
    return new Intl.DateTimeFormat(undefined, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(date);
  } catch {
    return date.toISOString();
  }
}

/** How many characters of it the one-line form keeps. */
export const LIMITS_LINE_MAX = 240;
/** What the always-visible line says before the message. */
export const LIMITS_PREFIX = "Usage:";

/** The message on one line, cut at LIMITS_LINE_MAX with an ellipsis if it is longer (the whole of it is in the status). */
export function limitsLine(limits) {
  const text = limitsText(limits);
  if (text === null) return null;
  const one = shownLine(text);
  return one.length > LIMITS_LINE_MAX ? `${one.slice(0, LIMITS_LINE_MAX)}…` : one;
}

// ---- the line that is always there --------------------------------------------------------------------------------------------

/** Whether there is anything to show for a session that is only being read. */
export function hasStatus(state) {
  return list(state?.tasks).length > 0 || list(state?.background).length > 0 || Boolean(state?.context || state?.usage || state?.account || state?.limits);
}

/** One line: what is known, in words. It never says what a rate-limit message means. */
export function statusSummary(state, { live, sinceClear = false }) {
  const parts = [];
  const progress = taskProgress(state?.tasks);
  if (progress.total) parts.push(`tasks ${progress.done} of ${progress.total} done`);
  const rows = backgroundRows(state?.background, { live });
  if (rows.length) {
    if (rows.some((r) => r.status === "unfinished")) parts.push("background tasks: not known to be running");
    else {
      const running = rows.filter((r) => r.running).length;
      parts.push(running ? `${plural(running, "background task", "background tasks")} running` : `${plural(rows.length, "background task", "background tasks")}, none running`);
    }
  }
  const c = state?.context;
  parts.push(!c || !Number.isFinite(c.used) ? "context not known" : Number.isFinite(c.percent) ? `context ${c.percent}% full` : `context ${count(c.used)} tokens`);
  // No cost: a list-price estimate says little under a subscription, and it was dropped from what is shown (2026-12-08).
  if (typeof state?.account?.plan === "string" && state.account.plan) parts.push(`plan ${state.account.plan}`);
  return `Status (t to open or close): ${parts.join("; ")}`;
}

// ---- keys -------------------------------------------------------------------------------------------------------------------------------

/**
 * What a key does for the status: "to-status" (t) toggles it; or null. It moves the focus and does nothing else. A t with
 * the keyboard on a waiting request is not for the status (`inRequest`). No key stops a task, compacts or clears: those
 * are buttons, and each needs a second press (confirmStep).
 */
export function statusKey(e, { inField, inSession, hasStatus: any, inRequest = false }) {
  if (inField || inRequest || !inSession || !any) return null;
  if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || e.repeat || e.isComposing) return null;
  return e.key === "t" ? "to-status" : null;
}

/** What t does now: closed, it opens and goes to the summary; open, it closes and goes back to the message box (if there is one). */
export function statusToggle({ open, hasPrompt }) {
  if (!open) return { open: true, focus: "summary" };
  return { open: false, focus: hasPrompt ? "prompt" : "summary" };
}

/** How to close the opened status, in words. */
export function closeHint() {
  return "Press t again, or Enter or Space on the line above, to close this.";
}

// ---- the three things that need a second press ------------------------------------------------------------------------------------------

const KINDS = new Set(["stop", "compact", "clear", "rewind", "resume"]); // rewind: `id` is the prompt (acts.js); resume: `id` is the session another program holds (watch.js)

/**
 * The state of the "are you sure" step. `current` is the question being asked, `{ kind, id }`, or null.
 * `ask` asks one (replacing any other); `yes` runs it only if it is the very question asked (same kind, same task);
 * `no` drops it. Anything else changes nothing, and nothing runs.
 * @returns {{ pending: { kind: string, id: string | null } | null, run: { kind: string, id: string | null } | null }}
 */
export function confirmStep(current, event) {
  const pending = current ?? null;
  const kind = event?.kind;
  const id = event?.id ?? null;
  switch (event?.do) {
    case "ask":
      return KINDS.has(kind) ? { pending: { kind, id }, run: null } : { pending, run: null };
    case "yes":
      return pending && pending.kind === kind && pending.id === id ? { pending: null, run: { kind, id } } : { pending, run: null };
    case "no":
      return { pending: null, run: null };
    default:
      return { pending, run: null };
  }
}

/** The second press is ignored this long after the question appears: a double click on Stop must not land on Yes. */
export const CONFIRM_ARM_MS = 400;

/**
 * confirmStep with the two guards a press needs. `yes` runs nothing if the question is younger than CONFIRM_ARM_MS
 * (`sinceAskMs`; not a number is too young), and it is checked again now that what it was about is still so: a task
 * must still be stoppable (`canStop`), and /compact or /clear needs the session live and idle (mayRunCommand). When it
 * is no longer so the question is dropped and `why` says why.
 * @returns {{ pending: { kind: string, id: string | null } | null, run: { kind: string, id: string | null } | null, why: string | null }}
 */
export function answerStep(current, event, { sinceAskMs, live, turnActive, canStop, open } = {}) {
  const step = confirmStep(current, event);
  if (event?.do !== "yes" || !step.run) return { ...step, why: null };
  if (!(Number.isFinite(sinceAskMs) && sinceAskMs >= CONFIRM_ARM_MS)) return { pending: current ?? null, run: null, why: "That came too soon after the question; press it again." };
  if (step.run.kind === "stop") {
    return canStop ? { ...step, why: null } : { pending: null, run: null, why: "That task can no longer be stopped: it ended." };
  }
  if (step.run.kind === "resume") {
    const ok = mayResumeHeld({ open: open === true });
    return ok.ok ? { ...step, why: null } : { pending: null, run: null, why: ok.why };
  }
  const may = step.run.kind === "rewind" ? mayRewind({ live, turnActive }) : mayRunCommand({ live, turnActive });
  return may.ok ? { ...step, why: null } : { pending: null, run: null, why: may.why };
}

/** The text of the slash command a control sends: exactly /compact or /clear; null for anything else (stopping a task is not a prompt). */
export function statusCommand(kind) {
  return kind === "compact" ? "/compact" : kind === "clear" ? "/clear" : null;
}

/** Whether /compact or /clear may be sent now: the session is live and no turn is running. */
export function mayRunCommand({ live, turnActive }) {
  if (!live) return { ok: false, why: "The session is not live, so nothing can be sent to it." };
  if (turnActive) return { ok: false, why: "Claude is working on a turn. Wait for it to finish, or stop it first." };
  return { ok: true, why: null };
}

/** Whether a rewind may be asked or run now: the session is live and no turn is running (the server refuses it mid-turn too). */
export function mayRewind({ live, turnActive }) {
  if (!live) return { ok: false, why: "The session is not live, so it cannot be rewound." };
  if (turnActive) return { ok: false, why: "Claude is working on a turn. A rewind waits until it has finished." };
  return { ok: true, why: null };
}

/** The question asked before each, and what its two buttons say. `label` names the task or the session; `status` is what the other program is doing (resume). */
export function confirmWords(kind, { label = "", status = null } = {}) {
  switch (kind) {
    case "resume": {
      const q = heldQuestion({ title: label, status });
      return { question: `${q.head} ${q.body}`, yes: q.yes, no: q.no };
    }
    case "stop":
      return { question: `Stop the background task "${label}"? It ends now and cannot be started again from here.`, yes: "Yes, stop it", no: "No, keep it running" };
    case "compact":
      return { question: "Send /compact? Claude Code summarises the conversation to free up context. What was said stays in this log.", yes: "Send /compact", no: "Cancel" };
    case "clear":
      return { question: "Send /clear? This starts a new conversation: Claude no longer has what was said so far, though it stays in this log.", yes: "Send /clear", no: "Cancel" };
    case "rewind":
      return { question: "Rewind to before this prompt? It can overwrite or remove files, and it cannot be undone from here.", yes: "Rewind", no: "Cancel" };
    default:
      return { question: "", yes: "", no: "" };
  }
}
