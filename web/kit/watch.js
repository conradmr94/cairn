// The kit's (web/kit/), shared by every theme; web/plain/watch.js passes it on under its old name.
// Watching a session that another program runs, and resuming one that seems to be held (PLAN-2026-12-07-2, E5; F18). Pure: text and
// small records in and out, so every rule is tested without a page. The store follows the stream; the view puts these words on
// screen. Nothing here sends anything, binds a key or builds HTML.
//
// "Held elsewhere" has three answers and they are three different things, never merged:
//   true     another program has the session open (with, when it says, what it is doing: working, waiting for an answer, idle)
//   false    nobody else has it open
//   not given (null or absent)   cairn does not know; it does not guess either way
import { displayName } from "./composer.js";

/** What the other program's status means, in words. */
const STATUS = { busy: "it is working", waiting: "it is waiting for an answer", idle: "it is idle" };

/** The status in words ("it is working"), or "" when there is none or it is not one cairn knows. */
export function statusWords(status) {
  return typeof status === "string" && Object.hasOwn(STATUS, status) ? STATUS[status] : "";
}

/** "held" | "free" | "unknown": the three answers, from an entry of the past list or a state (`heldElsewhere` true, false, or not a boolean). */
export function heldKind(entry) {
  const h = entry?.heldElsewhere;
  return h === true ? "held" : h === false ? "free" : "unknown";
}

/**
 * Whether a past session is opened by watching it: another program has it open and is not idle in it (it works, waits for an answer,
 * or does not say). One that another program only keeps open, idle, is read like any past session; resuming it still asks first.
 */
export function watchedElsewhere(entry) {
  return entry?.heldElsewhere === true && entry.heldStatus !== "idle";
}

/**
 * What the sessions list says about a past session, in words, whichever of the three answers it is.
 * @returns {{ kind: "held" | "free" | "unknown", text: string }}
 */
export function heldWords(entry) {
  const kind = heldKind(entry);
  if (kind === "held") {
    const s = statusWords(entry.heldStatus);
    if (!watchedElsewhere(entry)) return { kind, text: "Open in another program, which is idle. Resuming it here asks first." };
    return { kind, text: `Running in another program${s ? ` (${s})` : ""}. Open it to watch it; it cannot be driven from here.` };
  }
  if (kind === "free") return { kind, text: "No other program has it open." };
  return { kind, text: "Not known whether another program has it open." };
}

/** The sentence a watched session's screen starts with, and always says: used when the server's own words did not arrive. */
export const WATCH_FALLBACK = "This session is running in another program. cairn is only watching it, so it cannot be driven from here: nothing can be sent to it, answered, stopped, renamed, forked or rewound.";

/** Said when the watch ended and the session is shown as it was last read. */
export const WATCH_OVER = "The watch has ended. What is shown is what was last read.";

/**
 * What a session screen says about watching, or null when it is not a watched session.
 *   following  the stream is open and the other program still has the session (or it is not known): read only, cannot be driven
 *   released   the stream is open but the other program let go of the session: it can be read again, or resumed
 *   over       the stream ended or could not go on: what was last read is shown
 * `offers`: what can be done then, which is only what is true (read it fresh, resume it, or go back to the list).
 * @param {object} state the session state (watching, watchNote, heldElsewhere, heldStatus)
 * @param {{ reading?: string|null, watching?: boolean, watchOver?: string|null }} meta
 * @returns {null | { mode: "following" | "released" | "over", head: string, words: string, held: string, offers: { read: boolean, resume: boolean, back: boolean } }}
 */
export function watchView(state, meta) {
  const over = typeof meta?.watchOver === "string" && meta.watchOver !== "";
  if (!meta?.reading || !(meta.watching === true || over)) return null;
  const note = typeof state?.watchNote === "string" && state.watchNote ? state.watchNote : WATCH_FALLBACK;
  const kind = heldKind(state);
  const s = kind === "held" ? statusWords(state?.heldStatus) : "";
  if (over) {
    // What is claimed here is only what is known: the watch ended, and what is shown is the last reading. Whether another program has
    // the session open now is not known any more, so nothing is said about it.
    return {
      mode: "over",
      head: "The watch has ended",
      words: `${meta.watchOver} ${WATCH_OVER}`,
      held: "Nothing newer is being read. If another program has this session open, resuming it here asks first.",
      offers: { read: true, resume: true, back: true },
    };
  }
  if (kind === "free") {
    return {
      mode: "released",
      head: "The other program no longer has this session open",
      words: "It is not running elsewhere now. What is shown is what was last read, and it is still only being watched. You can read it fresh, or resume it here.",
      held: "No other program has it open now.",
      offers: { read: true, resume: true, back: true },
    };
  }
  return {
    mode: "following",
    head: "Watching: running in another program",
    words: note,
    held: kind === "held" ? `Another program has it open${s ? `; ${s}` : ""}.` : "Not known whether another program still has it open.",
    offers: { read: false, resume: false, back: false },
  };
}

/** The heading and one line for the screen's phase while watching (the status line at the top). */
export function watchPhase(view) {
  if (!view) return null;
  if (view.mode === "following") return { word: "Watching", now: "Read only. Running in another program." };
  if (view.mode === "released") return { word: "Watching", now: "Read only. The other program has let go of it." };
  return { word: "Watched", now: "Read only. The watch has ended." };
}

// ---- the question before a resume of a session another program holds ---------------------------------------------------------------

/** The server's refusal of a resume (409 with `needsConfirm`): { ok: false, needsConfirm, heldStatus? } or null when it is something else. */
export function heldRefusal(r) {
  if (!r || r.ok !== false || r.needsConfirm !== true) return null;
  return { status: typeof r.heldStatus === "string" ? r.heldStatus : null, words: typeof r.error === "string" ? r.error : "" };
}

/**
 * The question's words: that another program has the session open, and that two writers can lose a turn. `status` is what the
 * other program is doing, when it said. The server's own sentence follows, as it was sent.
 */
export function heldQuestion({ title = "", status = null, serverWords = "" } = {}) {
  const s = statusWords(status);
  const name = displayName(title) || "this session";
  return {
    head: `Resume "${name}" while another program has it open?`,
    body: `Another program has this session open${s ? ` (${s})` : ""}. If you resume it here as well, two writers share one conversation: one of them can overwrite the other's turn, and a turn can be lost.`,
    server: serverWords ? `The server said: ${displayName(serverWords)}` : "",
    yes: "Resume it anyway",
    no: "No, do not resume it",
  };
}

/**
 * Whether a held resume may still go ahead at the press: cairn must not have opened that session itself in the meantime (then the
 * question is out of date: it is the session cairn has open that should be gone to).
 */
export function mayResumeHeld({ open = false } = {}) {
  if (open) return { ok: false, why: "cairn has that session open now, so there is nothing to resume. Go to it from the list." };
  return { ok: true, why: null };
}

/**
 * Whether anything that acts on a session may be reachable: not while a session is watched, nor while a watch is being opened (before
 * its first state has arrived, what is on screen could still be a previous screen's). A past session that is only read is the view's own case.
 * @param {{ watching?: boolean, watchOpening?: string|null }} meta
 */
export function mayDrive(meta) {
  if (meta?.watchOpening) return { ok: false, why: "A session is being opened to watch. Nothing can be sent, answered, stopped, renamed, forked or rewound from here until it is." };
  if (meta?.watching === true) return { ok: false, why: WATCH_FALLBACK };
  return { ok: true, why: null };
}
