// The session service: owns the live sessions of one adapter (no HTTP in here).
//
//   const service = createSessionService({ adapter });
//   service.capabilities({ connection? }?) -> Promise<{ modes, models }>        (the adapter's; the models are those of the connection)
//   service.commandsIn(cwd)         -> Promise<{ name, description, argumentHint? }[]>   what `/` offers in a session started in that
//                                      folder, before one exists: the adapter's commandsIn(cwd), else its capabilities' commands. Sends
//                                      no prompt. The caller has checked that `cwd` is a folder.
//   service.create({ cwd, mode?, model?, effort?, connection? }) -> LiveSession        throws if the adapter refuses. `connection` is the
//                                      name of one (src/connections.js); without it the adapter takes the one in use. A session keeps the
//                                      one it started on. `resume` takes the one in use; a fork or a rewind of an open session keeps its own.
//   service.get(id)                 -> LiveSession | undefined
//   service.list()                  -> SessionSummary[]   { id, sessionId, title, cwd, phase, turnOk, now, turnStartedAt, turnEndedAt,
//                                      turnMs, turnEnd, mode, model, effort, waiting, waitingFor, ended }.
//                                      `waitingFor` is null (nothing waits, or the session has ended), or the first waiting request in words (see waitingWords): one line, at most
//                                      120 characters, and nothing of the request but the tool and its subject, a question's first line,
//                                      or "a plan to approve". Never its input, content, options or suggestions.
//                                      `now` is what the agent is doing, in words, while a turn runs and nothing waits ("Read token.ts",
//                                      "Writing a reply", "Working"): one line, at most 120 characters, as above; else null.
//                                      `turnStartedAt` and `turnEndedAt` are ISO times (null: no turn yet, still running, or not known),
//                                      `turnMs` how long the turn has run or took, by this computer's clock (another device's may differ), and
//                                      `turnEnd` how it ended: "ok", "stopped" (by the user), "failed", or null while one runs or before any.
//                                      `claudeAi`, "connected" or "reconnecting", only when it is on claude.ai.
//                                      `background` how many background tasks still run: they go on when the turn is over.
//   service.shutdown()              -> Promise<void>                       closes every session (N13)
//   service.listPast({ limit?, offset? }?) -> Promise<PastSession[]>   the adapter's past sessions, newest first (all of
//                                      them without `limit`), each with `liveId`: the id of the Undivided session that
//                                      has it open, else null
//   service.findPast(sessionId)     -> Promise<PastSession>     by id, however many sessions there are (a search of the
//                                      adapter's whole list); throws BadSessionId, PastNotFound, NotSupported
//   service.readPast(sessionId)     -> Promise<SessionState>    a past session's state: initialState folded with the
//                                      adapter's history(sessionId) through `reduce`, as a live session's is
//   service.liveOf(sessionId)       -> LiveSession | null       the running session that has that Claude Code session
//   service.resume(past, { mode?, model?, effort? }) -> Promise<LiveSession>
//                                      opens `past` (an entry of listPast) with the adapter's open({ cwd, resume }); its
//                                      state starts as readPast's and the live events follow. Throws AlreadyLive (a live
//                                      session has it, or one is being opened), TooManySessions, NotSupported. Nothing is
//                                      sent to the session: no prompt, no answer. The folder is the past session's own.
//
//   service.renamePast(sessionId, title) -> Promise<string>   renames a session by its id: through the live
//                                      session that has it open, else the adapter's renameSession. The title is checked first
//                                      (acts.js: trimmed, 1 to 200 characters, one line). Resolves to the title as stored.
//   service.fork(sessionId, { at?, cwd?, mode?, model?, effort? }) -> Promise<LiveSession>   a new live session that is a fork of
//                                      that session (open in Undivided or not); the original is untouched. `at` is a prompt id of the
//                                      original (what the state's prompt items carry as `promptId`): the fork holds everything
//                                      before that prompt; without it, everything. Its state has `forkedFrom: { sessionId, at }`.
//                                      Throws BadSessionId, PastNotFound, NoSuchPrompt, ActRefused (the first prompt has nothing before
//                                      it), SessionBusy (the original is in the middle of a turn), TooManySessions, NotSupported,
//                                      ActFailed. Nothing is sent to either session.
//
// Watching and held elsewhere (watch.js, and the adapter's `heldElsewhere`):
//   service.watch(sessionId)        -> Promise<Watch>   starts (or joins) a read-only watch of a past session that another process
//                                      runs: a Watch (watch.js) whose state says `watching: true`, and whose rows arrive as its transcript
//                                      grows. Throws BadSessionId, PastNotFound, NotSupported, AlreadyLive (Undivided has it open: that is
//                                      Undivided's own, not watched), TooManyWatched. It never opens the session, sends or writes anything.
//   service.watchedOf(sessionId)    -> Watch | undefined      service.isWatching(sessionId) -> boolean (watched, or its watch is being opened)      service.watched() -> [{ sessionId, listeners }]
//   While a session is watched, everything that would change it is refused with RunningElsewhere (a 409 in words, before the adapter or
//   the SDK is asked anything): resume, fork, renamePast. (The server refuses its other routes by the same rule.) Undivided never writes to
//   a session it watches.
//   listPast entries and readPast's state carry `heldElsewhere: true | false | null` (null: not known; absent from a state then) and,
//   when true and known, `heldStatus` ("busy", "waiting", "idle"): the adapter's `heldElsewhere(entries)` answer, asked once per call.
//   A session Undivided itself has open is `false` (it is not "elsewhere"). An adapter without `heldElsewhere` says null for all.
//   service.resume(past, { ..., confirm? }): a session held elsewhere (heldElsewhere true) is refused with HeldElsewhere (carrying
//   `heldStatus`) unless `confirm: true`: two processes writing one transcript lose a turn silently. Undivided never
//   sets `confirm` itself: a person does, after being told. A fork's own opening (forkInto) is not asked: it is Undivided's file.
//   service.renamePast(sessionId, title) also refuses a session held elsewhere (HeldElsewhere): never rename what another process runs.
//
// Options: { adapter, maxSessions = 16, maxEnded = 16, closeTimeoutMs = 5000, onWarning?(message), onDrop?(live), reduce?, watch? }. `onDrop` is called
// when a session leaves the list for good (closed, or the oldest ended one dropped to keep to maxEnded), so the terminal's run can end with it.
// `reduce` is a seam for tests; it defaults to state.js's. `watch` is watch.js's options ({ pollMs, maxPollMs, backoff, maxWatched, openGraceMs }).
//
//   LiveSession: { id, cwd, state (current SessionState), seq, ended, cleared, send, commands, interrupt, answer,
//                  setMode, setModel, stopTask, subscribe({ onEvent, onEnd }) }
//     stopTask(taskId)  stops a background task: only one in state.background that is still running. Throws UnknownTask
//                  (not one the session reported) or TaskEnded (it ended, a stop is already on the way, or Claude Code could not stop it); then nothing reaches the session. Stopping sends no prompt.
//     cleared      true once /clear began a new Claude Code session in this one. The handle (`id`) stays valid; `state.id`
//                  is the new session's id and `liveOf` knows the session by that, not by the old one.
//     send(text, { images? }?)  `images` is [{ mediaType, base64 }]. Checked here first (and again by the adapter): an
//                  image Undivided will not send throws ImageRefused (adapter/images.js), a command that stays in the CLI
//                  throws CliOnlyCommand (adapter/commands.js); nothing reaches the session then, so nothing
//                  happens in it. The adapter's send gets the images only when there are some.
//     rename(title)  renames the session through the adapter session; resolves to the title as stored, and the state's title
//                  follows (a `title` event). Throws BadTitle before the adapter is asked. Allowed in the middle of a turn.
//     rewindPreview(to)  the dry run: { files, added, removed, conversation, more?, outside? } for the prompt id `to` (a `promptId` of
//                  this session's state since its last /clear), files relative to the session's folder where inside it, at most 200
//                  (`more` counts the others; `outside` lists those of `files` that are not in the folder). `conversation` says
//                  whether the conversation can be rewound to it too (false for the first prompt). Changes nothing; sends no prompt;
//                  runs under act() ("rewind check"). Throws NoSuchPrompt, SessionBusy (a turn is running, another act is, or a
//                  background task or a subagent is: the words name it), CannotRewind (Claude Code says it cannot: `reason` in its
//                  words, `conversation` as above), ActFailed, NotSupported.
//     rewind({ to, files, conversation, expect, more })  resolves to { id, skipped?, left?, unchecked? }: the session to go on in.
//                  `files` puts the files back: `expect` (the `files` the user was shown, any order; `more` the preview's) is REQUIRED
//                  (ActRefused "expect_required"). A fresh dry run is taken; if it does not name exactly those files, RewindChanged
//                  (carries the new list) and nothing is restored. Then the restore, then one more dry run (`left`: files still
//                  differing; `unchecked`: that look failed; `skipped`: links the restore did not follow), and a `rewound` event in the
//                  log; a restore that throws still leaves a `rewound` marker with `failed: true` and ends in ActFailed ("partway ...
//                  may have changed"). `conversation` forks the conversation just before that prompt into a new live session (its id
//                  is the answer; this one stays open); both do the restore first. `conversation` for the first prompt is ActRefused
//                  before anything is done. A place for the fork is held before the restore. Nothing is sent to the session. If the
//                  restore was made and the fork then failed, RewindPartial says so. Refused like the preview while a background task
//                  or a subagent runs.
//     claudeAi     { check(), connect({ keys }), disconnect() }: the session on claude.ai (claude-ai.js). Allowed in the middle of a turn. A new
//                  session, a resumed one, a fork and a rewound conversation are never connected.
//     act(name, fn)  runs fn while no turn is running and no other act is: SessionBusy otherwise. While it runs, send() is refused.
//     commands()   the session's slash commands: the adapter session's own list, else the adapter's capabilities'.
//     cwd          the folder the session was opened in (fixed; the state's `cwd` may follow Claude Code's report).
//
// For each session the service runs one loop over the adapter's events. Every event is folded through
// `reduce` (so `state` is always current) and then handed to the subscribers, in that order, in one
// synchronous step. The loop runs whether or not anyone is subscribed: closing a page does not stop a
// session (N11).
//
// `subscribe` is synchronous too. It returns the state as it is at that instant and registers the
// listener in the same step, so the listener's first event is the one right after that state: no gap
// and no duplicate between the two. `seq` counts the events folded so far; the state returned has
// the `seq` it was taken at, and each event is delivered with its own (the previous one plus one).
//
// A session closed by `live.close()` or by shutdown leaves the service once its subscribers have been told
// (`onEnd`). One that ended on its own (the adapter ended its stream or it failed) stays, `ended: true`,
// with its final state readable over the usual routes, until the user closes it; it does not count toward
// `maxSessions` and it is not "live" for resume. Only the newest `maxEnded` (16) such sessions are kept: when one
// more ends, the oldest ended one is dropped, so sessions that keep failing to start cannot grow memory or the list. There is no idle reaper: a session with no page open keeps
// running until it is closed (N11). At most `maxSessions` running at once.
//
// If the reducer throws on an event, the session goes on: the state keeps what it had, a visible
// `unknown` notice (with the error and the event) is folded in its place, and subscribers get that
// notice instead of the event. If the adapter's event stream itself fails, the service folds a
// `turn_error`, closes what is left waiting (pending requests, queued messages), closes the adapter
// session (nothing is left running with no one reading it) and the session ends.
//
// The id: it is the adapter session's id at open time. The Claude adapter may later learn a different
// id from Claude Code (and /clear starts a new one); `state.id` then follows it (that is the id to resume with),
// but the service's `id` stays as it was, so a page's handle never changes.
//
// Undivided keeps no store of sessions (N3): everything here is in memory and gone when the process ends.
import { initialState, reduce as reduceState, reduceAll as reduceAllState } from "./state.js";
import { isSessionId } from "../adapter/session-id.js";
import { checkImages } from "../adapter/images.js";
import { checkCommand } from "../adapter/commands.js";
import { ActRefused, BadTitle, MAX_FILES, checkTitle, isOutside, relativeTo } from "../adapter/acts.js";
import { TooManyWatched, createWatcher } from "./watch.js";
import { createClaudeAi, isOn } from "./claude-ai.js";

export { TooManyWatched };

const CLOSE_TIMEOUT_MS = 5000;
const MAX_SESSIONS = 16;
const MAX_ENDED = 16; // ended sessions kept for reading; beyond this the oldest is dropped
const FIRST_PROMPT = "There is nothing before the first prompt, so the conversation cannot go back to it. Rewind the files only, or fork from a later prompt.";

/**
 * @typedef {Object} Subscriber
 * @property {(event: Object, seq: number) => void} onEvent
 * @property {() => void} [onEnd]    The session has ended: no more events will come.
 */

/**
 * @param {{ adapter: Object, closeTimeoutMs?: number }} opts
 */
export function createSessionService({ adapter, closeTimeoutMs = CLOSE_TIMEOUT_MS, maxSessions = MAX_SESSIONS, maxEnded = MAX_ENDED, onWarning = () => {}, onDrop = () => {}, reduce = reduceState, watch: watchOptions = {} }) {
  if (!adapter || typeof adapter.open !== "function") throw new Error("createSessionService needs an adapter");
  // Sessions this service itself had open and let go of, by Claude Code session id -> when. For a minute after a close the adapter
  // can only say "written recently, so perhaps held" (no status); when the writer was Undivided itself, that is not "elsewhere".
  const released = new Map();
  const RELEASED_MS = 2 * 60 * 1000;
  const wasOurs = (sessionId) => {
    const at = released.get(sessionId);
    if (at === undefined) return false;
    if (Date.now() - at < RELEASED_MS) return true;
    released.delete(sessionId);
    return false;
  };
  if (typeof adapter.heldElsewhere === "function") {
    const inner = adapter;
    adapter = Object.create(inner);
    adapter.heldElsewhere = async (entries) => {
      const answer = await inner.heldElsewhere(entries);
      for (const [sid, a] of answer ?? []) if (a?.held === true && !a.status && wasOurs(sid)) answer.set(sid, { held: false });
      return answer;
    };
  }
  const watcher = typeof adapter.history === "function" ? createWatcher({ adapter, ...watchOptions }) : null;
  /** @type {Map<string, ReturnType<typeof makeLive>>} */
  const sessions = new Map();
  const resuming = new Set(); // Claude Code session ids being opened by resume() right now
  let reserved = 0; // places held for a fork that has not been opened yet (it is refused before it writes, not after)
  const keptEnded = []; // sessions that ended on their own and are kept for reading, oldest first

  /** A history folded into a state, in one pass. An event the reducer cannot fold is skipped: it is the past. */
  const foldAll = (state, events) =>
    reduce === reduceState
      ? reduceAllState(state, events)
      : events.reduce((st, event) => {
          try { return reduce(st, event); } catch { return st; }
        }, state);
  let stopped = false;

  /** Sessions that are running (an ended one, kept so it can be read, is not) plus those being opened. */
  const runningCount = () => [...sessions.values()].filter((s) => !s.ended).length + resuming.size + reserved;

  /** The running Undivided session that has this Claude Code session (by the id Claude Code gave it, else by its own id). */
  function liveOf(sessionId) {
    // A session that was cleared (/clear) is a new Claude Code session: the old id no longer names it, even as its handle.
    for (const s of sessions.values()) if (!s.ended && (s.state.id === sessionId || (s.id === sessionId && !s.cleared))) return s;
    return null;
  }

  /** One past session's listing entry, by id: found in the adapter's whole list, not its first page. */
  async function findPast(sessionId) {
    if (!isSessionId(sessionId)) throw new BadSessionId();
    if (typeof adapter.listSessions !== "function") throw new NotSupported();
    const found = (await adapter.listSessions()).find((p) => p.sessionId === sessionId);
    if (!found) throw new PastNotFound();
    return found;
  }

  /** Whether another process holds each of these past sessions: Map(sessionId -> { held: boolean | null, status? }). Never throws. */
  async function heldMap(entries) {
    const out = new Map();
    if (typeof adapter.heldElsewhere !== "function" || !entries.length) return out;
    try {
      const answer = await adapter.heldElsewhere(entries.map((p) => ({ sessionId: p.sessionId, updatedAt: p.updatedAt ?? null })));
      for (const p of entries) {
        const a = answer?.get?.(p.sessionId);
        if (typeof a?.held === "boolean") out.set(p.sessionId, { held: a.held, ...(a.held && typeof a.status === "string" && a.status ? { status: a.status } : {}) });
      }
    } catch {
      /* not known */
    }
    return out;
  }

  /** `heldElsewhere` (and `heldStatus`) of a listing entry: a session Undivided has open is not elsewhere. */
  function heldFields(past, map) {
    if (liveOf(past.sessionId)) return { heldElsewhere: false };
    const h = map.get(past.sessionId);
    return h ? { heldElsewhere: h.held, ...(h.status ? { heldStatus: h.status } : {}) } : { heldElsewhere: null };
  }

  const watching = (sessionId) => watcher?.get(sessionId);
  // Ids whose watch is being opened right now (the history is read before the watch exists): they count as watched from the first step,
  // so a resume, fork or rename cannot slip in between and leave one session both live and watched.
  const watchOpening = new Map();
  const isWatching = (sessionId) => Boolean(watching(sessionId) || watchOpening.has(sessionId));

  async function pastList(page) {
    if (typeof adapter.listSessions !== "function") throw new NotSupported();
    return adapter.listSessions(page);
  }

  /** A prompt of the main conversation in a state, by the id a fork or a rewind names: { item, first } or NoSuchPrompt. */
  function findPrompt(state, to) {
    // After a /clear the session is a new Claude Code session: the prompts before it belong to the old one and name nothing here.
    const cleared = state.items.findLastIndex((i) => i.type === "cleared");
    const list = state.items.slice(cleared + 1).filter((i) => i.type === "prompt" && i.agentId === null && !i.source);
    const item = typeof to === "string" && to ? list.find((i) => i.promptId === to) : undefined;
    if (!item) throw new NoSuchPrompt();
    return { item, first: list[0] === item };
  }

  /** Whether the adapter can cut a fork just before this prompt (it can say no: the first prompt, a tool call with no result). */
  async function canFork(sessionId, to) {
    if (typeof adapter.forkPoint !== "function" || typeof adapter.forkSession !== "function") return false;
    try {
      await adapter.forkPoint(sessionId, to);
      return true;
    } catch {
      return false;
    }
  }

  /** What the user is told when something the SDK did fails: our own refusals pass as they are. */
  function failure(what, err) {
    const ours = [ActRefused, BadTitle, SessionEnded, SessionBusy, CannotRewind, RewindChanged, TooManySessions, NotSupported, PastNotFound, BadSessionId, NoSuchPrompt, ActFailed];
    return ours.some((c) => err instanceof c) ? err : new ActFailed(`Claude Code could not ${what}: ${String(err?.message ?? err)}`);
  }

  /**
   * A new session that is a fork of `sessionId`: the adapter forks it, then it is opened as a resume (nothing is sent to it).
   * `upToMessageId` is the cut when the caller already asked the adapter for it; else `at` (a prompt id) is turned into one.
   */
  /** Holds a place for a session about to be made, or throws TooManySessions. Returns the (repeatable) release. */
  function reserve() {
    if (runningCount() >= maxSessions) throw new TooManySessions(maxSessions);
    reserved++;
    let released = false;
    return () => {
      if (!released) {
        released = true;
        reserved--;
      }
    };
  }

  /** What opening a session with these options would refuse (a mode Undivided does not allow), said before anything is written. */
  function checkOpenOptions({ mode, model, effort, connection, cwd }) {
    if (typeof adapter.checkOptions !== "function") return;
    try {
      adapter.checkOptions({ mode, model, effort, ...(connection !== undefined ? { connection } : {}), ...(cwd ? { cwd } : {}) });
    } catch (err) {
      if (err?.name === "ProgramsAsked") throw err; // it is a question, not a refusal
      throw new ActRefused(String(err?.message ?? err), "bad_options");
    }
  }

  /**
   * A new session that is a fork of `sessionId`: the adapter forks it, then it is opened as a resume (nothing is sent to it).
   * `upToMessageId` is the cut when the caller already asked the adapter for it; else `at` (a prompt id) is turned into one.
   * Everything that can refuse the fork (options, a free place) is decided before the fork is written; `slot` is a place the caller
   * already holds (and releases through here).
   */
  async function forkInto(sessionId, { at, upToMessageId, cwd, mode, model, effort, connection, slot } = {}) {
    let release = slot;
    try {
      if (typeof adapter.forkPoint !== "function" || typeof adapter.forkSession !== "function") throw new NotSupported("this adapter cannot fork a session");
      checkOpenOptions({ mode, model, effort, connection, cwd });
      release ??= reserve();
      let cut = upToMessageId;
      if (at !== undefined && cut === undefined) {
        try {
          cut = (await adapter.forkPoint(sessionId, at)).messageId;
        } catch (err) {
          throw failure("find where to cut the conversation", err);
        }
      }
      let made;
      try {
        made = await adapter.forkSession(sessionId, cut === undefined ? {} : { upToMessageId: cut });
      } catch (err) {
        throw failure("fork the session", err);
      }
      try {
        const past = await findPast(made.sessionId);
        release(); // the place is given up in the same step that resume() claims it
        return await resumeSession({ ...past, cwd: cwd ?? past.cwd }, { mode, model, effort, connection, forkedFrom: { sessionId, at: at ?? null } });
      } catch (err) {
        if (err instanceof TooManySessions) throw err;
        throw new ActFailed(`The fork was made (session ${made.sessionId}) but could not be opened: ${String(err?.message ?? err)}`);
      }
    } finally {
      release?.();
    }
  }

  function makeLive(id, session, info, seed = [], stateId = id) {
    // A resumed session is known by the id Claude Code gave it, even when the service key is a fallback.
    // It starts from its history.
    let state = foldAll(initialState({ ...info, id: stateId }), seed);
    let seq = 0;
    let ended = false;
    let closing = null;
    let closeRequested = false;
    let cleared = false;
    const stopping = new Set(); // task ids with a stop on the way
    const subscribers = new Set();
    let acting = null; // the name of the act (rewind, fork) under way, if any
    let awaitingTurn = false; // a message was sent and its turn has not ended yet

    const fold = (event) => {
      const before = state;
      try {
        state = reduce(state, event);
      } catch (err) {
        // Keep the session; show what happened, and pass subscribers the notice instead of the event.
        event = { sessionId: id, agentId: null, parentAgentId: null, ts: new Date().toISOString(), kind: "unknown", raw: { undividedError: `Undivided could not read an event: ${err?.message ?? err}`, event } };
        try { state = reduce(state, event); } catch { /* the notice itself could not be folded; deliver it anyway */ }
      }
      if (event.kind === "cleared") cleared = true;
      if (event.kind === "turn_end" || event.kind === "turn_error") awaitingTurn = false;
      seq++;
      for (const sub of [...subscribers]) {
        try {
          sub.onEvent(event, seq);
        } catch {
          subscribers.delete(sub); // a listener that throws is dropped; it must not stop the session
        }
      }
      claudeAi.saw(before, event);
    };

    const synthetic = (kind, fields) => ({ sessionId: id, agentId: null, parentAgentId: null, ts: new Date().toISOString(), kind, ...fields });

    const claudeAi = createClaudeAi({ session, cwd: info.cwd ?? null, models: async () => (await adapter.capabilities(state.connection ? { connection: state.connection.name } : {}))?.models, state: () => state, say: (kind, fields) => fold(synthetic(kind, fields)) });

    /** The event stream is gone: nothing may be left waiting on it. */
    const failStream = (err) => {
      const reason = `The session's event stream failed: ${err?.message ?? err}`;
      fold(synthetic("turn_error", { message: reason }));
      for (const r of [...state.requests]) fold(synthetic("request_closed", { requestId: r.requestId, allowed: false, agentId: r.agentId ?? null }));
      const ids = state.queueIds ?? [];
      [...state.queue].forEach((text, i) => fold(synthetic("unqueued", { text, queueId: ids[i] ?? null, reason })));
      Promise.resolve().then(() => session.close()).catch(() => {}); // not left running with no one reading it
    };

    /** A session has left the list for good (closed, or the oldest ended one dropped): whoever keeps something for it is told. */
    const dropped = (gone) => {
      try { onDrop(gone); } catch (e) { onWarning(`a session's cleanup failed: ${e?.message ?? e}`); }
    };

    const finish = () => {
      if (!ended) {
        if (state.claudeAi) fold(synthetic("claude_ai", { stands: "off" })); // a process that has ended is connected to nothing
        ended = true;
        for (const sub of [...subscribers]) {
          try { sub.onEnd?.(); } catch { /* ignore */ }
        }
        subscribers.clear();
      }
      // Closed by the user (or shutdown): gone, after the subscribers were told. Ended on its own: it stays,
      // readable, with the other few that did; the oldest of those goes when there are more than maxEnded.
      for (const sid of [live.state?.id, id]) if (isSessionId(sid)) released.set(sid, Date.now());
      if (closeRequested) {
        if (sessions.get(id) === live) sessions.delete(id);
        const at = keptEnded.indexOf(live);
        if (at >= 0) keptEnded.splice(at, 1);
        dropped(live);
      } else if (!keptEnded.includes(live)) {
        keptEnded.push(live);
        while (keptEnded.length > maxEnded) {
          const old = keptEnded.shift();
          if (sessions.get(old.id) === old) sessions.delete(old.id);
          dropped(old);
        }
      }
    };

    // The loop over the adapter's events. It ends when the adapter ends the stream (close) or throws.
    const done = (async () => {
      try {
        for await (const event of session.events) fold(event);
      } catch (err) {
        failStream(err);
      } finally {
        finish();
      }
    })();

    const live = {
      id,
      cwd: info.cwd ?? null,
      get state() {
        return state;
      },
      get seq() {
        return seq;
      },
      get ended() {
        return ended;
      },
      /** True once /clear started a new Claude Code session in this one: `id` stays the handle, `state.id` is the new one. */
      get cleared() {
        return cleared;
      },

      /** @param {Subscriber} sub @returns {{ state: Object, seq: number, ended: boolean, unsubscribe: () => void }} */
      subscribe(sub) {
        const snapshot = { state, seq, ended };
        if (!ended) subscribers.add(sub);
        return { ...snapshot, unsubscribe: () => subscribers.delete(sub) };
      },

      send(text, options) {
        assertOpen();
        if (acting) throw new SessionBusy(`A ${acting} is under way; send the message when it is done.`);
        const images = checkImages(options?.images);
        checkCommand(text);
        if (images.length) session.send(text, { images });
        else session.send(text);
        awaitingTurn = true;
      },
      async commands() {
        assertOpen();
        if (typeof session.commands === "function") return session.commands();
        return (await adapter.capabilities())?.commands ?? [];
      },
      async interrupt() {
        assertOpen();
        await session.interrupt();
      },
      answer(requestId, answer) {
        assertOpen();
        session.answer(requestId, answer);
      },
      /**
       * Stops a background task the session itself reported (state.background) and that is still running.
       * Anything else throws UnknownTask or TaskEnded and nothing reaches the session.
       */
      async stopTask(taskId) {
        assertOpen();
        const task = typeof taskId === "string" ? state.background.find((b) => b.id === taskId) : undefined;
        if (!task) throw new UnknownTask();
        if (!task.running) throw new TaskEnded();
        if (typeof session.stopTask !== "function") throw new NotSupported();
        if (stopping.has(task.id)) throw new TaskEnded("that task is already being stopped");
        stopping.add(task.id);
        try {
          await session.stopTask(task.id);
        } catch (err) {
          // No query to stop it in, or the SDK refused (usually: it ended just now). Not a server fault.
          throw new TaskEnded(`Claude Code could not stop that task (it may have just ended): ${String(err?.message ?? err)}`);
        } finally {
          stopping.delete(task.id);
        }
      },
      async setMode(mode) {
        assertOpen();
        await session.setMode(mode);
        claudeAi.modeSet();
      },
      async setModel(model, effort) {
        assertOpen();
        await session.setModel(model, effort);
      },
      claudeAi: {
        async check() {
          assertOpen();
          return claudeAi.check();
        },
        async connect(options) {
          assertOpen();
          return claudeAi.connect(options);
        },
        async disconnect() {
          assertOpen();
          return claudeAi.disconnect();
        },
      },

      // ---- session acts ----

      /** True while a turn runs or a message waits for one: nothing may be rewound or forked then. */
      get busy() {
        return isBusy();
      },

      /** Runs `fn` while no turn is running and no other act is. While it runs, send() is refused. */
      async act(name, fn) {
        assertOpen();
        if (acting) throw new SessionBusy(`A ${acting} is already under way.`);
        if (isBusy()) throw new SessionBusy();
        acting = name;
        try {
          return await fn();
        } finally {
          acting = null;
        }
      },

      async rename(title) {
        assertOpen();
        const clean = checkTitle(title);
        if (typeof session.rename !== "function") throw new NotSupported("this adapter cannot rename a session");
        let stored;
        try {
          stored = await session.rename(clean);
        } catch (err) {
          throw failure("rename the session", err);
        }
        if (typeof stored !== "string" || !stored) stored = clean;
        if (!ended && state.title !== stored) fold(synthetic("title", { title: stored }));
        return stored;
      },

      async rewindPreview(to) {
        assertOpen();
        const { first } = findPrompt(state, to);
        // Under the guard of the acts: a dry run beside a restore would read files half put back.
        return live.act("rewind check", async () => {
          assertQuiet();
          const r = await dryRun(to);
          const conversation = !first && (await canFork(state.id, to));
          if (!r.canRewind) throw new CannotRewind(r.error, { conversation });
          return { ...shown(r), conversation };
        });
      },

      async rewind({ to, files = false, conversation = false, expect, more = 0 } = {}) {
        assertOpen();
        const { first } = findPrompt(state, to);
        if (!files && !conversation) throw new ActRefused("Say what to rewind: the files, the conversation, or both.", "nothing_to_do");
        if (conversation && first) throw new ActRefused(FIRST_PROMPT, "first_prompt");
        return live.act("rewind", async () => {
          assertQuiet();
          if (files && !Array.isArray(expect)) {
            throw new ActRefused("To put the files back, send the list of files you were shown (expect), so that only those are put back.", "expect_required");
          }
          const sessionId = state.id;
          let upToMessageId;
          let slot = null;
          try {
            if (conversation) {
              // Everything that can refuse the conversation part is asked before a file is touched, and its place is held.
              if (typeof adapter.forkPoint !== "function" || typeof adapter.forkSession !== "function") throw new NotSupported("this adapter cannot fork a session");
              checkOpenOptions({ connection: state.connection?.name, cwd: info.cwd });
              slot = reserve();
              try {
                upToMessageId = (await adapter.forkPoint(sessionId, to)).messageId;
              } catch (err) {
                throw failure("find where to cut the conversation", err);
              }
            }
            const result = {};
            if (files) {
              const r = await dryRun(to);
              if (!r.canRewind) throw new CannotRewind(r.error, { conversation: conversation || (!first && (await canFork(sessionId, to))) });
              const now = shown(r);
              if (!sameFiles(now, expect, more)) {
                throw new RewindChanged({ ...now, conversation: conversation || (!first && (await canFork(sessionId, to))) });
              }
              Object.assign(result, await restore(to, now));
            }
            if (!conversation) return { id, ...result };
            try {
              const forked = await forkInto(sessionId, { at: to, upToMessageId, cwd: info.cwd, slot, connection: state.connection?.name });
              return { id: forked.id, ...result };
            } catch (err) {
              const why = err instanceof Error ? err.message : String(err);
              throw files ? new RewindPartial(`The files were put back, but the conversation could not be rewound: ${why}`) : err;
            }
          } finally {
            slot?.();
          }
        });
      },

      /** Closes the adapter session; resolves when its event loop has finished (or the timeout passes). */
      close() {
        closeRequested = true;
        closing ??= (async () => {
          let timer;
          try {
            const outcome = await Promise.race([
              Promise.resolve(session.close()).then(() => "closed"),
              new Promise((resolve) => (timer = setTimeout(() => resolve("timeout"), closeTimeoutMs))),
            ]);
            if (outcome === "timeout") onWarning(`session ${id} did not close within ${closeTimeoutMs} ms; its Claude Code process may still be running`);
          } catch { /* closing must not throw */ }
          clearTimeout(timer);
          let grace;
          await Promise.race([done, new Promise((resolve) => (grace = setTimeout(resolve, 50)))]);
          clearTimeout(grace);
          finish();
        })();
        return closing;
      },
    };

    function assertOpen() {
      if (ended || closing) throw new SessionEnded();
    }

    function isBusy() {
      if (awaitingTurn || state.queue.length > 0 || state.requests.length > 0) return true;
      return (state.phase === "working" || state.phase === "waiting" || state.phase === "failed") && state.turnOk === null;
    }

    /** What a rewind would change, as it is shown: the files relative to the folder where inside it (at most MAX_FILES, the rest counted). */
    function shown(r) {
      const all = r.files.map((f) => relativeTo(info.cwd, f));
      const files = all.slice(0, MAX_FILES);
      const outside = files.filter(isOutside);
      return { files, ...(all.length > files.length ? { more: all.length - files.length } : {}), ...(outside.length ? { outside } : {}), added: r.added, removed: r.removed };
    }

    /** Whether a fresh dry run names what the user was shown: the same files (order aside) and the same number beyond the cut. */
    function sameFiles(now, expect, more) {
      if (!expect.every((f) => typeof f === "string")) return false;
      if ((now.more ?? 0) !== (Number.isInteger(more) && more > 0 ? more : 0)) return false;
      if (now.files.length !== expect.length) return false;
      const seen = new Set(now.files);
      return new Set(expect).size === expect.length && expect.every((f) => seen.has(f));
    }

    /** A background task or a subagent that is still running can write while the files are put back (or be read half way). */
    function assertQuiet() {
      const tasks = state.background.filter((b) => b.running);
      if (tasks.length) {
        const what = tasks.map((b) => b.label || b.kind).filter(Boolean).slice(0, 3).join(", ");
        throw new SessionBusy(`A background task is still running (${what}). It could write files while they are put back: stop it or wait for it to end, then rewind.`);
      }
      const agents = state.agents.filter((a) => a.status === "running");
      if (agents.length) {
        const what = agents.map((a) => a.task || a.name).filter(Boolean).slice(0, 3).join(", ");
        throw new SessionBusy(`A subagent is still running${what ? ` (${what})` : ""}. It could write files while they are put back: wait for it to finish, then rewind.`);
      }
    }

    /**
     * The real restore of what was shown, then a second look at what still differs. Folds the `rewound` marker whatever happens
     * (a restore that stopped partway says so). Resolves to the extra answer: { skipped?, left?, unchecked? }.
     */
    async function restore(to, now) {
      const base = { to, files: now.files, more: now.more, outside: now.outside, added: now.added, removed: now.removed };
      let done;
      try {
        done = await session.rewindFiles(to, {});
      } catch (err) {
        const why = String(err?.message ?? err);
        fold(synthetic("rewound", { ...base, failed: true }));
        throw new ActFailed(`Claude Code failed partway through putting the files back (${why}). Some files may have changed: look at them before going on.`);
      }
      if (done?.canRewind === false) throw new CannotRewind(done.error);
      const skipped = Number.isFinite(done?.skipped) && done.skipped > 0 ? done.skipped : 0;
      let left = [];
      let unchecked = false;
      try {
        const again = await session.rewindFiles(to, { dryRun: true });
        if (again?.canRewind === false || !Array.isArray(again?.files)) unchecked = true;
        else left = again.files.map((f) => relativeTo(info.cwd, f)).slice(0, MAX_FILES);
      } catch {
        unchecked = true;
      }
      fold(synthetic("rewound", { ...base, skipped, left, unchecked }));
      return { ...(skipped ? { skipped } : {}), ...(left.length ? { left } : {}), ...(unchecked ? { unchecked: true } : {}) };
    }

    /** Claude Code's dry run for a rewind to prompt `to`: { canRewind, error?, files, added, removed }, the files as it names them. */
    async function dryRun(to) {
      if (typeof session.rewindFiles !== "function") throw new NotSupported("this adapter cannot rewind files");
      try {
        return await session.rewindFiles(to, { dryRun: true });
      } catch (err) {
        throw failure("check what a rewind would change", err);
      }
    }

    return live;
  }

  /** The public resume: not a watched session, and a session held elsewhere only when the caller says it knows (`confirm: true`). */
  async function resumePast(past, { confirm = false, ...options } = {}) {
    const sessionId = past?.sessionId;
    if (isSessionId(sessionId)) {
      if (isWatching(sessionId)) throw new RunningElsewhere();
      if (confirm !== true && !liveOf(sessionId) && !resuming.has(sessionId)) {
        const held = (await heldMap([past])).get(sessionId);
        if (held?.held === true) throw new HeldElsewhere(HELD_RESUME, { status: held.status, needsConfirm: true });
      }
    }
    return resumeSession(past, options);
  }

  async function resumeSession(past, { mode, model, effort, connection, forkedFrom } = {}) {
    if (stopped) throw new Error("the service is shutting down");
    const sessionId = past?.sessionId;
    if (!isSessionId(sessionId)) throw new BadSessionId();
    if (typeof adapter.history !== "function") throw new NotSupported();
    // Checked and claimed in one synchronous step, before anything is awaited: two resumes of one session cannot both pass.
    const running = liveOf(sessionId);
    if (running || resuming.has(sessionId)) throw new AlreadyLive(running?.id ?? null);
    if (runningCount() >= maxSessions) throw new TooManySessions(maxSessions);
    resuming.add(sessionId);
    try {
      const events = await adapter.history(sessionId); // read first: if it fails, nothing was opened
      if (stopped) throw new Error("the service is shutting down");
      const opts = { cwd: past.cwd, resume: sessionId };
      // The task list goes on from where the history left it: a new task call must not start a list of its own.
      const tasks = foldAll(initialState({ id: sessionId, cwd: past.cwd }), events).tasks;
      if (Array.isArray(tasks) && tasks.length) opts.tasks = tasks;
      if (mode !== undefined) opts.mode = mode;
      if (model !== undefined) opts.model = model;
      if (effort !== undefined) opts.effort = effort;
      if (connection !== undefined) opts.connection = connection;
      const session = adapter.open(opts);
      let id = session.sessionId;
      if (!id || sessions.has(id)) id = `s-${sessions.size + 1}-${Date.now().toString(36)}`;
      const info = { cwd: past.cwd, mode: mode ?? null, model: model ?? null, effort: effort ?? null, title: past.customTitle ?? null, ...(forkedFrom ? { forkedFrom } : {}) };
      const live = makeLive(id, session, info, events, sessionId);
      sessions.set(id, live);
      return live;
    } finally {
      resuming.delete(sessionId);
    }
  }

  return {
    capabilities: (options) => (options ? adapter.capabilities(options) : adapter.capabilities()),

    async commandsIn(cwd) {
      if (typeof adapter.commandsIn === "function") return adapter.commandsIn(cwd);
      return (await adapter.capabilities())?.commands ?? [];
    },

    create({ cwd, mode, model, effort, connection } = {}) {
      if (stopped) throw new Error("the service is shutting down");
      if (runningCount() >= maxSessions) throw new TooManySessions(maxSessions);
      const opts = { cwd };
      if (mode !== undefined) opts.mode = mode;
      if (model !== undefined) opts.model = model;
      if (effort !== undefined) opts.effort = effort;
      if (connection !== undefined) opts.connection = connection;
      const session = adapter.open(opts);
      let id = session.sessionId;
      if (!id || sessions.has(id)) id = `s-${sessions.size + 1}-${Date.now().toString(36)}`;
      const live = makeLive(id, session, { cwd, mode: mode ?? null, model: model ?? null, effort: effort ?? null });
      sessions.set(id, live);
      return live;
    },

    get: (id) => sessions.get(id),

    liveOf,

    /** Past sessions, newest first: all of them, or `{ limit, offset }` of them. */
    async listPast(page) {
      const list = await pastList(page);
      const held = await heldMap(list);
      return list.map((p) => ({ ...p, liveId: liveOf(p.sessionId)?.id ?? null, ...heldFields(p, held) }));
    },

    findPast,

    async readPast(sessionId) {
      const past = await findPast(sessionId);
      if (typeof adapter.history !== "function") throw new NotSupported();
      const events = await adapter.history(sessionId);
      // A session Undivided has open is not "elsewhere", and its own state says nothing of it: a reload shows what the live state does.
      const held = liveOf(sessionId) ? {} : heldFields(past, await heldMap([past]));
      return foldAll(initialState({ id: sessionId, cwd: past.cwd, title: past.customTitle ?? null, ...held }), events);
    },

    resume: resumePast,

    async watch(sessionId) {
      if (stopped) throw new Error("the service is shutting down");
      if (!isSessionId(sessionId)) throw new BadSessionId();
      if (!watcher || typeof adapter.listSessions !== "function") throw new NotSupported();
      const running = liveOf(sessionId);
      if (running || resuming.has(sessionId)) throw new AlreadyLive(running?.id ?? null);
      const existing = watcher.get(sessionId);
      if (existing) return existing;
      watchOpening.set(sessionId, (watchOpening.get(sessionId) ?? 0) + 1);
      try {
        const past = await findPast(sessionId);
        const opened = await watcher.open(past);
        // Nothing can open the session while it is opening here (every act refuses it), but if one did, it is not watched.
        if (stopped || liveOf(sessionId) || resuming.has(sessionId)) {
          opened.close();
          throw new AlreadyLive(liveOf(sessionId)?.id ?? null);
        }
        return opened;
      } finally {
        const left = (watchOpening.get(sessionId) ?? 1) - 1;
        if (left > 0) watchOpening.set(sessionId, left);
        else watchOpening.delete(sessionId);
      }
    },

    watchedOf: (sessionId) => watching(sessionId),
    /** Whether the session is watched or its watch is being opened: nothing may change it then. */
    isWatching,

    watched: () => watcher?.list() ?? [],

    async renamePast(sessionId, title) {
      if (!isSessionId(sessionId)) throw new BadSessionId();
      const clean = checkTitle(title);
      const open = liveOf(sessionId);
      if (open) return open.rename(clean);
      if (isWatching(sessionId)) throw new RunningElsewhere();
      const past = await findPast(sessionId);
      const held = (await heldMap([past])).get(sessionId);
      if (held?.held === true) throw new HeldElsewhere(HELD_RENAME, { status: held.status });
      if (typeof adapter.renameSession !== "function") throw new NotSupported("this adapter cannot rename a session");
      let stored;
      try {
        stored = await adapter.renameSession(sessionId, clean);
      } catch (err) {
        throw failure("rename the session", err);
      }
      return typeof stored === "string" && stored ? stored : clean;
    },

    async fork(sessionId, { at, cwd, mode, model, effort, connection } = {}) {
      if (stopped) throw new Error("the service is shutting down");
      if (!isSessionId(sessionId)) throw new BadSessionId();
      if (isWatching(sessionId)) throw new RunningElsewhere();
      const open = liveOf(sessionId);
      if (open) {
        // An open session is checked from its own state first: nothing reaches the adapter for a prompt it does not have.
        if (at !== undefined && findPrompt(open.state, at).first) throw new ActRefused(FIRST_PROMPT, "first_prompt");
        return open.act("fork", () => forkInto(sessionId, { at, cwd: cwd ?? open.cwd, mode, model, effort, connection: connection ?? open.state.connection?.name }));
      }
      const past = await findPast(sessionId);
      return forkInto(sessionId, { at, cwd: cwd ?? past.cwd, mode, model, effort, connection });
    },

    list() {
      return [...sessions.values()].map((s) => ({
        id: s.id,
        sessionId: s.state.id,
        title: s.state.title,
        cwd: s.state.cwd,
        phase: s.state.phase,
        turnOk: s.state.turnOk,
        now: !s.ended && !s.state.requests.length && s.state.now ? oneLine(s.state.now) || "Working" : null,
        turnStartedAt: s.state.turnStartedAt,
        turnEndedAt: s.state.turnEndedAt,
        turnMs: turnMs(s.state),
        turnEnd: s.state.turnEnd,
        background: s.ended ? 0 : s.state.background.filter((b) => b.running === true).length,
        mode: s.state.mode,
        model: s.state.model,
        effort: s.state.effort,
        waiting: s.state.requests.length,
        waitingFor: s.ended ? null : waitingWords(s.state),
        ...(!s.ended && isOn(s.state) ? { claudeAi: s.state.claudeAi.stands } : {}),
        ended: s.ended,
      }));
    },

    async shutdown() {
      stopped = true;
      watcher?.close();
      await Promise.all([...sessions.values()].map((s) => s.close()));
    },
  };
}

const WAITING_WORDS_MAX = 120;
// Characters that draw nothing or change how the text around them is laid out (bidi marks and overrides, zero-width marks, the BOM):
// taken out, not made into spaces, so a name cannot be dressed up as another ("inv<RLO>txt.exe").
const INVISIBLE = /[\u200B-\u200F\u202A-\u202E\u2060\u2066-\u2069\uFEFF]/g;

/**
 * One line of at most WAITING_WORDS_MAX UTF-16 units: invisible and bidi characters are taken out, whitespace and control
 * characters become single spaces, and a cut never leaves half of a surrogate pair.
 */
function oneLine(text) {
  const t = String(text).replace(INVISIBLE, "").replace(/[\u0000-\u001f\u007f-\u009f\s]+/g, " ").trim();
  if (t.length <= WAITING_WORDS_MAX) return t;
  let end = WAITING_WORDS_MAX - 1;
  const last = t.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1; // the cut would fall between the halves of a pair
  return `${t.slice(0, end).trimEnd()}\u2026`;
}

/**
 * What a session waits for, in words, from its first waiting request: null when none waits. A tool request is the label of its
 * step ("Write fake.txt": the tool and its subject, as the page already shows the step) when exactly one open step of that tool and
 * agent can be the one; the request carries no call id, so with none or several it is the tool's name alone, never a guess and never
 * the request's own description or reason. A question is the first line of its first question; a plan is "a plan to approve".
 * Nothing else of the request is used, so nothing else of it can leave in the list.
 * @param {{ requests: Object[], items: Object[] }} state
 * @returns {string | null}
 */
function waitingWords(state) {
  const r = state.requests[0];
  if (!r) return null;
  let words = "";
  if (r.type === "plan") words = "a plan to approve";
  else if (r.type === "question") {
    const q = Array.isArray(r.questions) ? r.questions[0]?.question : null;
    const first = typeof q === "string" ? q.replace(INVISIBLE, "").split(/\r\n|[\r\n\u2028\u2029]/).find((l) => l.trim()) : null;
    words = first ?? "a question";
  } else if (typeof r.tool === "string" && r.tool) {
    const open = state.items.filter((it) => it.type === "step" && it.ok === null && it.tool === r.tool && (it.agentId ?? null) === (r.agentId ?? null));
    words = open.length === 1 && typeof open[0].label === "string" && open[0].label ? open[0].label : r.tool;
  } else words = "a request";
  return oneLine(words) || "a request";
}

/** How long the latest turn has run, or took: null when its beginning, or its end once it is over, is not known. */
function turnMs({ turnStartedAt, turnEndedAt, turnEnd }) {
  const from = Date.parse(turnStartedAt ?? "");
  const to = turnEnd === null ? Date.now() : Date.parse(turnEndedAt ?? "");
  return Number.isFinite(from) && Number.isFinite(to) ? Math.max(0, to - from) : null;
}

const HELD_RESUME = "Another process seems to have this session open. If you resume it here, two processes write to one transcript, and one of them can silently lose a turn. Resume it only if you know the other one has stopped.";
const HELD_RENAME = "Another process seems to have this session open, so Undivided does not rename it from here: a second writer to one transcript can silently lose a turn. Rename it where it runs.";

/**
 * Undivided is watching this session: another process runs it, and nothing here may change it.
 * A 409 in words, said before the adapter or the SDK is asked anything.
 */
export class RunningElsewhere extends Error {
  constructor() {
    super("This session is running elsewhere, in another Claude Code process, and Undivided is only watching it. Nothing can be sent to it, answered, stopped, renamed, forked, rewound or resumed from here. Stop watching it, or use the process that runs it.");
    this.name = "RunningElsewhere";
  }
}

/**
 * Another process seems to have this session open (the adapter says so; it can be wrong either way). `status` is that process's
 * ("busy", "waiting", "idle") when known. `needsConfirm`: the same call with `confirm: true` goes on.
 */
export class HeldElsewhere extends Error {
  constructor(message, { status, needsConfirm = false } = {}) {
    super(message);
    this.name = "HeldElsewhere";
    this.heldStatus = status;
    this.needsConfirm = needsConfirm;
  }
}

/** A command reached a session that has ended or is closing. */
export class SessionEnded extends Error {
  constructor() {
    super("the session has ended");
    this.name = "SessionEnded";
  }
}

/** The service already has as many live sessions as it allows. */
export class TooManySessions extends Error {
  constructor(max) {
    super(`Undivided already has ${max} live sessions; close one first`);
    this.name = "TooManySessions";
  }
}

/** The session id is not a session id (see session-id.js). */
export class BadSessionId extends Error {
  constructor() {
    super("that is not a session id");
    this.name = "BadSessionId";
  }
}

/** The session reported no background task with that id. */
export class UnknownTask extends Error {
  constructor() {
    super("no such task");
    this.name = "UnknownTask";
  }
}

/** The background task has already ended; there is nothing to stop. */
export class TaskEnded extends Error {
  constructor(message = "that task has already ended") {
    super(message);
    this.name = "TaskEnded";
  }
}

/** The adapter lists no past session with that id. */
export class PastNotFound extends Error {
  constructor() {
    super("no such past session");
    this.name = "PastNotFound";
  }
}

/** The adapter cannot list, read or resume past sessions. */
export class NotSupported extends Error {
  constructor(message = "this adapter cannot list, read or resume past sessions") {
    super(message);
    this.name = "NotSupported";
  }
}

/**
 * A running Undivided session already has that Claude Code session (or one is being opened for it).
 * `liveId` is that session's id, or null while it is still being opened. Undivided cannot tell whether
 * a terminal is running the session; this knows only what Undivided itself has open.
 */
export class AlreadyLive extends Error {
  constructor(liveId = null) {
    super("that session is already open in Undivided");
    this.name = "AlreadyLive";
    this.liveId = liveId;
  }
}

/** A rewind or fork was asked while a turn is running (or another act is), so nothing was done. */
export class SessionBusy extends Error {
  constructor(message = "The session is in the middle of a turn; wait for it to finish (or stop it) first.") {
    super(message);
    this.name = "SessionBusy";
  }
}

/** The id is not a prompt of this session's own conversation. */
export class NoSuchPrompt extends Error {
  constructor() {
    super("That is not a prompt of this session.");
    this.name = "NoSuchPrompt";
  }
}

/**
 * Claude Code says the files cannot be rewound (its reason is the message). `conversation` is whether the conversation could
 * still be rewound to that prompt, when known, so a client can offer that alone.
 */
export class CannotRewind extends Error {
  constructor(reason, { conversation } = {}) {
    super(reason || "Claude Code says the files cannot be rewound to that prompt.");
    this.name = "CannotRewind";
    this.conversation = conversation;
  }
}

/**
 * The files a rewind would change are not the ones the user was shown. Nothing was restored. Carries the new list, as a preview
 * would give it, so that the client can ask again.
 */
export class RewindChanged extends Error {
  constructor({ files, more, outside, added, removed, conversation }) {
    super("The files that would change are not the ones you were shown: they have changed since. Nothing was put back. Look at the new list and confirm again.");
    this.name = "RewindChanged";
    this.files = files;
    this.more = more;
    this.outside = outside;
    this.added = added;
    this.removed = removed;
    this.conversation = conversation;
  }
}

/** Claude Code failed at an act (rename, fork, rewind). The message says which and why. */
export class ActFailed extends Error {
  constructor(message) {
    super(message);
    this.name = "ActFailed";
  }
}

/** The files were put back, but the conversation part of the rewind failed after it. */
export class RewindPartial extends ActFailed {
  constructor(message) {
    super(message);
    this.name = "RewindPartial";
  }
}
