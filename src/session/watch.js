// Watching a session another process runs (PLAN-2026-12-07-2, E3; F18). cairn only reads it: nothing here writes, sends or opens.
//
//   const watcher = createWatcher({ adapter, pollMs?, maxPollMs?, backoff?, maxWatched?, openGraceMs? })
//   watcher.open({ sessionId, cwd, customTitle? }) -> Promise<Watch>   reads the session through the adapter and starts a watch (or
//                                      returns the one there is); throws TooManyWatched
//   watcher.get(sessionId) -> Watch | undefined      watcher.list() -> [{ sessionId, listeners }]      watcher.close()
//   Watch: { id, state, seq, ended, listeners, subscribe({ onEvent(event, seq), onState(state, seq), onEnd() }), close() }
//     subscribe() is synchronous, as a live session's: it returns { state, seq, ended, unsubscribe } and registers the listener in the
//     same step, so the next thing it hears comes right after that state. `onState` is a REBUILD: the whole state, replacing what the
//     listener had (the session's list changed under it); every other change is an `onEvent`, in order, once each.
//
// Where it reads: only through the adapter. `adapter.history(sessionId)` (what the session says now, as SessionEvents; the Claude
// adapter's is the SDK's reader, which follows the file whole line by whole line) and `adapter.heldElsewhere([{ sessionId, updatedAt }])`
// (whether another process has it open, and its status). There is no file name, folder or file system in this module.
//
// What a poll does. It reads the history again and compares it with what it has already shown (by digest, ignoring times):
// - shown is a prefix of the new list: the new events are folded and delivered, in order, once each;
// - it is not: the state is rebuilt from what is there now and delivered as a rebuild. When nothing that was shown has changed or gone (each
//   of the main agent's rows and of every subagent's is still the start of its own row list: rows were only added, a subagent's in the
//   middle of the list; or the turn went on after the end that was shown, which is gone) the rebuild has no notice. When something shown
//   changed or went (the record changed under the reader: a second writer branched it), a `notice` says so in words, claiming only that
//   the record changed and was read again, so nothing is shown twice without a word.
// - `held` events say when the other process's status changed ("busy", "waiting", "idle") or it let go.
// The end of the latest turn is not known from the transcript: the Claude adapter makes one up after the last message. So while the
// registry says the other process is busy or waiting it is withheld; while it only knows that it was written recently (no status) it
// is withheld until a poll finds nothing new; when the process is idle, or not held, it is shown at once. A shown end is never taken
// back while the list is only getting longer.
//
// Bounds (the defaults; `watch: { ... }` in the server's or service's options sets them):
//   pollMs 1000        the first wait after anything changed; maxPollMs 8000 the longest wait; each poll that finds nothing waits
//                      backoff (1.5) times the last wait, up to that. Polls never overlap (one timer, set after a poll ends)
//   maxWatched 8       sessions watched at once (TooManyWatched beyond it); the same session watched by many pages is one watch
//   listeners          a watch with no listener stops polling and is dropped at once; one that gets none within openGraceMs (5000) is too
//   failures           a poll whose read throws changes nothing and is tried again later; after 5 in a row one `notice` says so
//                      (no path, no message of the reader), and one more only after a read has worked in between
// Timers are unref'd: a watch never keeps the process alive.
import { createHash } from "node:crypto";
import { initialState, reduce as reduceState, reduceAll } from "./state.js";

const POLL_MS = 1000;
const MAX_POLL_MS = 8000;
const BACKOFF = 1.5;
const MAX_WATCHED = 8;
const OPEN_GRACE_MS = 5000;
const FAILURES_BEFORE_NOTICE = 5;

export const WATCH_NOTE = "This session is running in another Claude Code process. cairn is only watching it, so it cannot be driven from here: nothing can be sent to it, answered, stopped, renamed, forked or rewound.";
const BRANCH_NOTICE = "This session's record changed somewhere before its end, so cairn read it again and rebuilt the list from what is stored now. That can happen when another process also writes to it. Some rows may have changed or gone.";
const FAILED_NOTICE = "cairn could not read this session's transcript for a while. It keeps trying, and shows what it last read.";

/** The watcher is already watching as many sessions as it allows. */
export class TooManyWatched extends Error {
  constructor(max) {
    super(`cairn is already watching ${max} sessions; stop watching one first`);
    this.name = "TooManyWatched";
  }
}

const digest = (event) => {
  const { ts: _ts, ...rest } = event; // a time is not what an event says (and a rebuilt one may be stamped again)
  return createHash("sha1").update(JSON.stringify(rest)).digest("hex");
};
const isPrefix = (head, list) => head.length <= list.length && head.every((d, i) => d === list[i]);
const laneOf = (event) => event.agentId ?? null; // the main agent's rows, or one subagent's
/** Every lane (the main agent's rows, each subagent's) shown so far is still the start of the same lane of `digests`: nothing shown changed or went, rows were only added (a subagent's go in the middle of the list). */
function lanesKept(shown, shownLanes, digests, lanes) {
  const of = (ds, ls) => {
    const out = new Map();
    ds.forEach((d, i) => out.set(ls[i], [...(out.get(ls[i]) ?? []), d]));
    return out;
  };
  const now = of(digests, lanes);
  for (const [lane, list] of of(shown, shownLanes)) if (!isPrefix(list, now.get(lane) ?? [])) return false;
  return true;
}
const same = (a, b) => a.length === b.length && isPrefix(a, b);

/** What an adapter says about a session being held: { held: boolean | null, status?: string }. */
function normalize(answer) {
  const held = typeof answer?.held === "boolean" ? answer.held : null;
  return { held, ...(held && typeof answer?.status === "string" && answer.status ? { status: answer.status } : {}) };
}

/** When to show the end of the latest turn: "now", "hold" (the process is working) or "settle" (until a poll finds nothing new). */
function tailPolicy({ held, status }) {
  if (held !== true || status === "idle") return "now";
  return status === "busy" || status === "waiting" ? "hold" : "settle";
}

export function createWatcher({ adapter, pollMs = POLL_MS, maxPollMs = MAX_POLL_MS, backoff = BACKOFF, maxWatched = MAX_WATCHED, openGraceMs = OPEN_GRACE_MS } = {}) {
  if (!adapter || typeof adapter.history !== "function") throw new Error("createWatcher needs an adapter that can read a session's history");
  const watches = new Map(); // sessionId -> Watch
  const opening = new Map(); // sessionId -> Promise<Watch>
  let closed = false;

  async function heldOf(sessionId, events) {
    if (typeof adapter.heldElsewhere !== "function") return { held: null };
    try {
      const updatedAt = events.at(-1)?.ts ?? null; // the last thing written, which is when the transcript last was
      const answers = await adapter.heldElsewhere([{ sessionId, updatedAt }]);
      return normalize(answers?.get?.(sessionId));
    } catch {
      return { held: null };
    }
  }

  function make({ sessionId, cwd = null, customTitle = null }, events, firstHeld) {
    const subs = new Set();
    let ended = false;
    let seq = 0;
    let held = firstHeld;
    let timer = null;
    let grace = null;
    let delay = pollMs;
    let failures = 0;
    let failed = false;
    let prevFull = events.map(digest);
    let emitted = [];
    let emittedLanes = [];
    let tailShown = false;
    const info = () => ({ id: sessionId, cwd, title: customTitle, watching: true, watchNote: WATCH_NOTE, heldElsewhere: held.held, heldStatus: held.status });
    let state = initialState(info());

    const split = (all, full, settled) => {
      const tail = all.length > 0 && all.at(-1).kind === "turn_end";
      const policy = tailPolicy(held);
      const hold = tail && (policy === "hold" || (policy === "settle" && !settled));
      return { visible: hold ? all.slice(0, -1) : all, digests: hold ? full.slice(0, -1) : full, tailNow: tail && !hold };
    };

    const synthetic = (kind, fields) => ({ sessionId, agentId: null, parentAgentId: null, ts: new Date().toISOString(), kind, ...fields });

    const emit = (event) => {
      try {
        state = reduceState(state, event);
      } catch {
        return; // an event the reducer cannot fold is skipped: a watched session is not stopped for one
      }
      seq++;
      for (const sub of [...subs]) {
        try { sub.onEvent?.(event, seq); } catch { subs.delete(sub); }
      }
    };

    const rebuild = (visible, digests, notice) => {
      let next = reduceAll(initialState(info()), visible);
      if (notice) next = reduceState(next, synthetic("notice", { message: notice }));
      state = next;
      emitted = digests;
      emittedLanes = visible.map(laneOf);
      seq++;
      for (const sub of [...subs]) {
        try { sub.onState?.(state, seq); } catch { subs.delete(sub); }
      }
    };

    /** Brings the shown list to `visible`. Resolves whether anything was shown. */
    const catchUp = (visible, digests, tailNow) => {
      if (isPrefix(emitted, digests)) {
        const fresh = visible.slice(emitted.length);
        emitted = digests;
        emittedLanes = visible.map(laneOf);
        tailShown = tailNow;
        for (const e of fresh) emit(e);
        return fresh.length > 0;
      }
      // The end that was shown is held back again: what was shown stays (it is the same list).
      if (tailShown && digests.length === emitted.length - 1 && isPrefix(digests, emitted)) return false;
      const lanes = visible.map(laneOf);
      // Nothing that was shown has changed, and rows were only added in the middle (a subagent that went on writing: its rows sit
      // after the call that started it), or the turn went on after its end was shown (that end is gone, the rest is the same):
      // the list is read again, quietly. Anything else is a record that changed under the reader: it says so.
      const quiet = lanesKept(emitted, emittedLanes, digests, lanes) || (tailShown && lanesKept(emitted.slice(0, -1), emittedLanes.slice(0, -1), digests, lanes));
      rebuild(visible, digests, quiet ? null : BRANCH_NOTICE);
      tailShown = tailNow;
      return true;
    };

    const applyHeld = (next) => {
      if (next.held === null) return false; // not known: what was said stays
      if (next.held === held.held && next.status === held.status) return false;
      held = next;
      emit(synthetic("held", { heldElsewhere: next.held, ...(next.status ? { heldStatus: next.status } : {}) }));
      return true;
    };

    const stop = () => {
      clearTimeout(timer);
      clearTimeout(grace);
      timer = grace = null;
    };

    function schedule(changed) {
      if (ended || subs.size === 0) return;
      delay = changed ? pollMs : Math.min(Math.max(1, Math.round(delay * backoff)), maxPollMs);
      timer = setTimeout(poll, delay);
      timer.unref?.();
    }

    async function poll() {
      timer = null;
      if (ended) return;
      let all;
      try {
        all = await adapter.history(sessionId);
        if (!Array.isArray(all)) throw new Error("no history");
        failures = 0;
        failed = false;
      } catch {
        if (ended) return;
        if (++failures >= FAILURES_BEFORE_NOTICE && !failed) {
          failed = true;
          emit(synthetic("notice", { message: FAILED_NOTICE }));
        }
        return schedule(false);
      }
      const next = await heldOf(sessionId, all);
      if (ended) return;
      let changed = applyHeld(next);
      const full = all.map(digest);
      const settled = same(full, prevFull);
      prevFull = full;
      const { visible, digests, tailNow } = split(all, full, settled);
      changed = catchUp(visible, digests, tailNow) || changed;
      schedule(changed);
    }

    const watch = {
      id: sessionId,
      get state() {
        return state;
      },
      get seq() {
        return seq;
      },
      get ended() {
        return ended;
      },
      get listeners() {
        return subs.size;
      },
      subscribe(sub) {
        const snapshot = { state, seq, ended };
        if (ended) return { ...snapshot, unsubscribe() {} };
        subs.add(sub);
        clearTimeout(grace);
        grace = null;
        if (subs.size === 1 && timer === null) schedule(true);
        return {
          ...snapshot,
          unsubscribe() {
            if (subs.delete(sub) && subs.size === 0) watch.close();
          },
        };
      },
      close() {
        if (ended) return;
        ended = true;
        stop();
        if (watches.get(sessionId) === watch) watches.delete(sessionId);
        for (const sub of [...subs]) {
          try { sub.onEnd?.(); } catch { /* ignore */ }
        }
        subs.clear();
      },
    };

    // What is shown first: the list as it is now, with the end of the turn held back if the other process is working.
    const first = split(events, prevFull, false);
    state = reduceAll(initialState(info()), first.visible);
    emitted = first.digests;
    emittedLanes = first.visible.map(laneOf);
    tailShown = first.tailNow;
    grace = setTimeout(() => {
      if (subs.size === 0) watch.close();
    }, openGraceMs);
    grace.unref?.();
    return watch;
  }

  return {
    async open(past) {
      if (closed) throw new Error("the watcher is shut down");
      const id = past?.sessionId;
      const existing = watches.get(id) ?? (await opening.get(id));
      if (existing && !existing.ended) return existing;
      if (watches.size + opening.size >= maxWatched) throw new TooManyWatched(maxWatched);
      const made = (async () => {
        const events = await adapter.history(id);
        if (!Array.isArray(events)) throw new Error("the adapter gave no history");
        const held = await heldOf(id, events);
        if (closed) throw new Error("the watcher is shut down");
        const watch = make(past, events, held);
        watches.set(id, watch);
        return watch;
      })();
      opening.set(id, made);
      try {
        return await made;
      } finally {
        opening.delete(id);
      }
    },
    get: (id) => watches.get(id),
    list: () => [...watches.values()].map((w) => ({ sessionId: w.id, listeners: w.listeners })),
    close() {
      closed = true;
      for (const w of [...watches.values()]) w.close();
    },
  };
}
