// The store: the seam between Undivided's interface and everything else (requirements U5, U7).
//
// It is the ONLY file in web/ that talks to the server. An interface (the plain one, or an atmosphere on
// top of it) reads one session state and calls one set of commands, and reaches nothing else.
//
//   const store = createStore();                       // in the page; tests inject their own pieces
//
//   store.subscribe(fn)       fn(state) now and after every change; returns unsubscribe. `state` is a
//                             SessionState (src/session/state.js). Before a session is attached it is the
//                             empty initial state. Treat it as read-only.
//   store.getState()
//   store.commands            start({ cwd, mode?, model?, effort?, connection? })   makes a session and attaches to it; `connection` is
//                                                 the name of one of connections(), else the one in use
//                             connections()       a lookup: what sessions can run on: { ok: true, connections: [{ name, kind, words, perUse, builtIn,
//                                                 inUse, problem }], inUse, offers: [{ variable, kind, address?, header?, words }], problem, canChange }.
//                                                 Never a key. `canChange` is false over the network: keys are added on the computer itself.
//                             addConnection({ kind, name?, address?, header?, key | keyFrom, allowPlain?, use? })
//                             useConnection(name)  removeConnection(name)   each gives the same list again, or { ok: false, error, reason? }.
//                                                 The key is sent once and kept nowhere here; no error repeats it.
//                             capabilitiesOf(connection)   a lookup: { ok: true, capabilities } or { ok: false, error }: the models that go with it
//                             ready(connection?)  a lookup: { ok: true, state: "ready" | "signed_out" | "refused" | "unknown", words }: whether
//                                                 a session could start on that connection (or the one in use), and in words what to do if not
//                             prompt(text, { images? })   images: [{ mediaType, base64 }] (png, jpeg, gif, webp; the server
//                                                 checks the limits and says why in words). With images, `text` may be "".
//                                                 A command that stays in the terminal comes back { ok: false, error } with
//                                                 the command named. Only the type and data of an image are sent.
//                             files(query)        a lookup, not a command: { ok: true, files: [path], truncated } or
//                                                 { ok: false, error }, for the `@` picker. Names inside the session's folder;
//                                                 it never sets meta.error (the picker says what went wrong).
//                             lines()            reads the lines you left for yourself into meta.lines: { projects, sessions }, see GET /api/lines (null until read)
//                             setLine(change)    writes one ({ cwd, next }, { cwd, visit: true } or { sessionId, here }); both are quiet, never the banner
//                             commandsIn(cwd)    a lookup, not a command: { ok: true, commands: [{ name, description, argumentHint? }] }
//                                                 or { ok: false, error }: what `/` offers in a session started in that folder (a project's
//                                                 own skills and commands included), for the new-session window before a session
//                                                 exists. "" (no folder) is { ok: true, commands: [] }; it never sets meta.error.
//                             interrupt()
//                             stopTask(taskId)    stops a background task the session reported (a shell command or a subagent);
//                                                 `taskId` is a `state.background[].id`. The server refuses one it does not know
//                                                 or that has ended, and the store says why in words.
//                             answer(requestId, { allow: true, answers?, choice?, mode? } | { allow: false, message? })
//                                                 { ok: false, late: true } when it had its answer already, and no error is set: the page says it
//                             setMode(mode)  setModel(model, effort?)
//                             resume(sessionId, { confirm? })   opens a past session as a live one (its log starts with the history)
//                                                 and attaches to it. If Undivided already has it open, attaches to that
//                                                 one instead and says so: { ok: true, id, existing: true }. A session another
//                                                 program seems to hold is not resumed: { ok: false, needsConfirm: true, heldStatus?,
//                                                 error } (the server's words; not an error banner, a question for the person).
//                                                 `confirm: true` (exactly true, and only after a person pressed the answer)
//                                                 goes on to the server and resumes it; nothing else ever sends `confirm`.
//                             changes()           a lookup: what changed in the attached session's folder (or the past session's being read):
//                                                 { ok: true, basis, files, truncated, unavailable?, reason? } or { ok: false, error, status?, reason? }
//                             changeFile(path)    a lookup: one file's diff: { ok: true, path, diff, truncated, binary } or { ok: false, error, status?, reason? }
//                                                 Neither sets meta.error: the changes view shows the server's words itself.
//                             tree(path)          a lookup: what is in a folder of the attached session's folder (or the past session's being read), one
//                                                 level; `path` is relative to it ("" is the folder itself): { ok: true, path, entries: [{ name, kind: "dir" |
//                                                 "file", size?, ignored? }], truncated } or { ok: false, error, status? }
//                             file(path)          a lookup: one file of that folder, read only: { ok: true, path, size, text, truncated } (the first 512 KiB),
//                                                 or { ok: true, path, size, binary: true }, or { ok: true, path, size, image: true, src } where `src` is a
//                                                 data: URL of the image (PNG, JPEG, GIF or WebP, fetched with the token: an <img src> cannot send it), or
//                                                 { ok: false, error, status? } in the server's words. Neither sets meta.error: the files panel says it itself.
//                             shellRun(command)   the terminal (F33): runs one shell command in the attached live session's folder (the server's own
//                                                 reading of it, never the page's) and follows its output into meta.shell. Never for a past session.
//                                                 { ok: true, runId } or { ok: false, error, status? } in the server's words ("a command is already
//                                                 running": the terminal runs one at a time, the first goes on). The command is text of at most 8 KiB.
//                                                 Not written to the transcript; Claude does not see it. Neither this nor shellStop / shellLoad sets
//                                                 meta.error: the terminal says it itself.
//                             shellStop()         stops the run being followed (SIGTERM to its process group, SIGKILL after 3 s): { ok: true } or
//                                                 { ok: false, error }. meta.shell.exit follows when it has ended.
//                             shellLoad()         after a reload: reads which run the session has kept (GET .../shell) and, if there is one, follows it
//                                                 from its start (the server replays the last 1 MiB): { ok: true, running } or { ok: false, error }.
//                             close(id?)          closes a live or ended session (the attached one by default) and
//                                                 refreshes the lists. Whether to ask first is the interface's call.
//                             Each returns a promise of { ok: true } or { ok: false, error: "plain words" }
//                             (start also gives { id }). None of them throws.
//   store.claudeAi            A session on claude.ai (a beta), by its id. Each returns a promise and never throws, and none sets meta.error: the page
//                             says it itself. How the connection stands is the state's `claudeAi`.
//     look(id)                whether it can be connected: { ok: true, can, why, keys, unread, keysBeside, unreadBeside, agree } (`why` a sentence or null;
//                             `keys` the names of the saved keys in the conversation; `unread`: it could not be looked for them; `keysBeside` and
//                             `unreadBeside` the same for what else Claude Code kept of the project; `agree` the number of the text the server means),
//                             or { ok: false, error, status? }
//     connect(id, { agree, keys? })   only after a person's confirmed press: { ok: true, url } (null: not known), or { ok: false, error, status?, keys?,
//                             keysBeside? }: these when there is a saved key that was not named
//     disconnect(id)          { ok: true, confirmed } or { ok: false, error, status? }. It also stops a connect() that is under way
//   store.meta                What is around the session, read-only, exposed the same way:
//     subscribe(fn) / get()   { handle, reading, watching, watchOpening, watchOver, connection, note, attempt, capabilities, sessionCommands, sessions, past,
//                               pastLoading, pastError, notice, error, silent, restarted }
//        handle        the session's id, as kept in the page's URL, or null
//        reading       the id of the past session being read (or watched), or null. While it is set `handle` is null, the
//                      state is that session's history, and no command reaches any session: nothing can be sent.
//        watching      true while a past session that another program runs is followed (see watch); watchOver: why it no longer is, or null;
//                      watchOpening: the id of a watch that is being opened (the screen before it is already gone), else null
//        connection    "none" | "connecting" | "live" | "reconnecting" | "ended" | "gone" | "past" | "watching"
//        note          a plain sentence about the connection when it is not "live", else null
//        capabilities  { modes, models } from the adapter, or null until loaded. In a session they are those of its own connection
//        sessions      the live sessions [{ id, title, cwd, phase, waiting, waitingFor, ... }], or null until listed. `waitingFor` is what
//                      a waiting session waits for in one line of words ("Write notes.txt"), else null; the store passes it through.
//        past          the past sessions [{ sessionId, cwd, title, updatedAt, liveId }], newest first, or null until listed
//        pastLoading   a list of past sessions is being fetched; pastError: why it could not be, or null
//        notice        a plain sentence worth saying once (a resume that went to a session already open), or null
//        error         the last command or request that failed, in words, or null
//        silent        true while the server does not answer: the list of live sessions could not be read twice running. What the lists say is then
//                      what was last read, and may no longer be so
//        restarted     true once the server has refused this page's launch token: Undivided was started again since the page was opened, and only a
//                      reload of the page can reach it
//        shell         the terminal's run in the session shown, or null (none yet, or another session is shown):
//                      { running, command, output: [{ kind: "out" | "err", text }], exit: { code, signal, truncated } | null, error? }.
//                      `output` is the raw text the command printed, ANSI codes and all (the kit's terminal part takes them out and puts the
//                      rest on the page as text): consecutive pieces of one kind are one entry, the last 1 MiB of characters is kept, a new
//                      object is made at most every 50 ms while output comes and at once at the exit. `exit.truncated`: the server dropped
//                      older output. `error`: only when the run's stream could not be read (words). It follows the session: attach, detach,
//                      readPast and watch clear it.
//     attach(id) / detach()   which session the store follows
//     readPast(sessionId)     shows a past session's history as the state, read only: GET routes only, no stream
//     watch(sessionId)        follows a past session that another program runs (F18): GET /api/past/:id/stream, read with fetch
//                             because the route wants the launch token in the X-Undivided-Token header, which an EventSource cannot send.
//                             The state is the session's (`watching`, `watchNote`, `heldElsewhere`), `reading` is its id, `handle` stays
//                             null (nothing can be sent), `watching` is true and `connection` is "watching". When the stream ends
//                             (an `end` frame, or the server refusing a reconnect) `watching` is false, `watchOver` says why in words,
//                             `connection` is "past", and what was last read stays. A refusal (409, 429, 404) is { ok: false, error,
//                             status } in the server's words and is shown in the banner. { ok: true } once the first state arrived;
//                             { ok: true, id, existing: true } and the live session attached when Undivided has the session open itself.
//                             Resuming the session being watched (commands.resume) ends the watch first: the server refuses to resume what it watches.
//     loadCapabilities() / refreshSessions() / refreshPast()
//                             A list that is read again and has not changed is kept as the same array, so nothing is drawn again for it;
//                             of two reads of the live sessions under way, only the later one is kept. refreshSessions() resolves with true
//                             when what it read is the list now.
//     keepSessionsCurrent(everyMs = 2000, { whileHidden }?)   reads the list of live sessions again every `everyMs` (while the page is hidden only when
//                             `whileHidden()` says so: a bell that is on),
//                             so the list beside the open session says what each other session is doing. A read that fails says
//                             nothing in the banner (the open session's own connection says when Undivided is gone) and the last list
//                             stays; one that hangs is given up after 10 s. Returns a function that stops it; store.close() stops it too.
//     loadCommands()          reads the attached session's slash commands (a project's own included) into
//                             `sessionCommands`; until then, or if it cannot be read, capabilities.commands is the list
//     clearError() / clearNotice()
//   store.close()             stops everything (timers, the stream)
//
// How the state is kept: the server sends one `state` frame when a stream opens, then one `event` frame per
// SessionEvent. The store replaces its state on every `state` frame and folds every `event` frame in with the
// same `reduce` the server uses (src/session/state.js, served to the browser unchanged). When the stream
// drops, it reconnects by itself, with a growing pause, and the new `state` frame replaces what it had, so
// nothing is applied twice. Frames carry `id:` (a count of events); a frame already seen is skipped, and a gap
// (a frame missing) makes the store drop the stream and start over rather than show a state with a hole.
//
// Everything the store needs from outside is injectable: fetch, EventSource, the launch token, timers.
import { initialState, reduce } from "../src/session/state.js";

const DEFAULT_RETRY = { minMs: 250, maxMs: 5000 };
export const RESTARTED = "Undivided was started again. Reload this page to go on.";
const LIST_WAIT_MS = 10_000; // how long keepSessionsCurrent waits for one read of the live sessions

/** The launch token the server put in the page. */
function tokenFromPage() {
  return globalThis.document?.querySelector('meta[name="undivided-token"]')?.getAttribute("content") ?? null;
}

/**
 * @param {{ fetch?: Function, EventSource?: Function, token?: string | null, setTimeout?: Function, clearTimeout?: Function, retry?: { minMs: number, maxMs: number } }} [deps]
 */
export function createStore(deps = {}) {
  const plainFetch = deps.fetch ?? globalThis.fetch?.bind(globalThis);
  const EventSourceCtor = deps.EventSource ?? globalThis.EventSource;
  const token = deps.token !== undefined ? deps.token : tokenFromPage();
  const setTimer = deps.setTimeout ?? globalThis.setTimeout.bind(globalThis);
  const clearTimer = deps.clearTimeout ?? globalThis.clearTimeout.bind(globalThis);
  const retry = { ...DEFAULT_RETRY, ...(deps.retry ?? {}) };
  /** Every request goes through here: one that is refused because this page's token is of an earlier launch says so (`restarted`), in words that help. */
  const fetchFn = typeof plainFetch !== "function" ? plainFetch : async (url, init) => {
    const res = await plainFetch(url, init);
    if (res.status !== 403 || !token) return res;
    const body = await res.json().catch(() => null);
    const old = typeof body?.error === "string" && body.error.includes("X-Undivided-Token is required");
    if (old && !closed) setMeta({ restarted: true, error: null });
    return { ok: false, status: 403, headers: res.headers, body: null, json: async () => (old ? { ...body, error: RESTARTED } : body) };
  };

  let state = initialState({});
  let meta = { handle: null, reading: null, watching: false, watchOpening: null, watchOver: null, connection: "none", note: null, attempt: 0, capabilities: null, sessionCommands: null, sessions: null, past: null, pastLoading: false, pastError: null, notice: null, error: null, shell: null, lines: null, silent: false, restarted: false };
  const stateSubs = new Set();
  const metaSubs = new Set();

  let source = null; // the open EventSource
  let generation = 0; // changes whenever the source is replaced, so a late frame from an old one is ignored
  let lastSeq = NaN; // the `id:` of the last frame applied
  let timer = null;
  let closed = false;
  let readSeq = 0; // a read of a past session that is not the latest one is dropped
  let watchAbort = null; // the AbortController of the watch stream being read, if one is
  let listMissed = 0; // how many reads of the live sessions in a row brought nothing
  let listTimer = null; // the next read of the live sessions (keepSessionsCurrent), if one is due
  let listEvery = 0; // how often, in ms; 0 when the list is not being kept current
  let capsSeq = 0; // the same for a read of the capabilities
  let capsOf = null; // the connection whose models a session here asked for last
  let listSeq = 0; // a read of the live sessions that is not the latest one asked for is dropped

  // ---- state and meta ---------------------------------------------------------------------------

  function setState(next) {
    if (next === state) return;
    state = next;
    for (const fn of [...stateSubs]) call(fn, state);
    followConnection();
  }
  /** The models offered in a session are those of the connection it runs on. If they cannot be read, the list there was stays. */
  async function followConnection() {
    const name = state.connection?.name;
    if (!name || !meta.handle || name === capsOf) return;
    capsOf = name;
    const mine = ++capsSeq;
    const r = await commands.capabilitiesOf(name);
    if (mine !== capsSeq) return;
    if (r.ok) setMeta({ capabilities: r.capabilities });
    else if (!meta.capabilities) metaApi.loadCapabilities();
  }
  function setMeta(patch) {
    let changed = false;
    for (const k of Object.keys(patch)) if (meta[k] !== patch[k]) changed = true;
    if (!changed) return;
    meta = { ...meta, ...patch };
    for (const fn of [...metaSubs]) call(fn, meta);
  }
  function call(fn, value) {
    try {
      fn(value);
    } catch (e) {
      // A faulty subscriber must not break the others or the stream.
      globalThis.console?.error?.("Undivided: a subscriber threw", e);
    }
  }

  // ---- the stream -------------------------------------------------------------------------------

  const enc = encodeURIComponent;
  /** The shape of a session id (a UUID): checked here before one is put in a path, as the server checks it again. */
  const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  function open() {
    if (closed || !meta.handle) return;
    if (typeof EventSourceCtor !== "function") return setMeta({ connection: "gone", note: "This browser cannot receive the session's stream." });
    const mine = ++generation;
    const handle = meta.handle;
    setMeta({ connection: meta.attempt > 0 ? "reconnecting" : "connecting" });
    let es;
    try {
      es = new EventSourceCtor(`/api/sessions/${enc(handle)}/stream`);
    } catch (e) {
      return lost(mine, `Could not open the stream: ${e?.message ?? e}`);
    }
    source = es;
    let gotState = false;
    const current = () => mine === generation && !closed;
    const seqOf = (m) => (m?.lastEventId === undefined || m.lastEventId === "" || m.lastEventId === null ? NaN : Number(m.lastEventId));

    es.addEventListener("state", (m) => {
      if (!current()) return;
      const data = parse(m);
      if (!data) return lost(mine, "The server sent a state that could not be read.");
      gotState = true;
      lastSeq = seqOf(m);
      setState(data);
      setMeta({ connection: "live", note: null, attempt: 0 });
    });

    es.addEventListener("event", (m) => {
      if (!current() || !gotState) return;
      const data = parse(m);
      if (!data) return lost(mine, "The server sent an event that could not be read.");
      const seq = seqOf(m);
      if (Number.isFinite(seq) && Number.isFinite(lastSeq)) {
        if (seq <= lastSeq) return; // seen already
        if (seq > lastSeq + 1) return lost(mine, "An event was missed; getting the whole state again."); // a gap
      }
      if (Number.isFinite(seq)) lastSeq = seq;
      setState(reduce(state, data));
    });

    es.addEventListener("lines", (m) => {
      if (current()) tookLines(parse(m));
    });

    es.addEventListener("end", () => {
      if (!current()) return;
      // The session is over: no more events, and nothing to reconnect to.
      generation++;
      try { es.close(); } catch { /* ignore */ }
      source = null;
      setMeta({ connection: "ended", note: "This session has ended. You can still read it here until you close it." });
    });

    es.addEventListener("error", () => {
      if (!current()) return;
      lost(mine, "The connection to Undivided was lost.");
    });
  }

  /** The stream dropped, or cannot be trusted: close it and try again after a pause. */
  function lost(mine, note) {
    if (mine !== generation || closed) return;
    generation++;
    try { source?.close(); } catch { /* ignore */ }
    source = null;
    const attempt = meta.attempt + 1;
    setMeta({ connection: "reconnecting", note: `${note} Trying again (attempt ${attempt}).`, attempt });
    const wait = Math.min(retry.maxMs, retry.minMs * 2 ** (attempt - 1));
    clearTimer(timer);
    timer = setTimer(async () => {
      timer = null;
      if (closed || !meta.handle) return;
      // Before reconnecting: is the session still there? A restarted Undivided has forgotten it.
      const handle = meta.handle;
      const listed = await getJson("/api/sessions").catch(() => null);
      if (closed || meta.handle !== handle) return;
      if (Array.isArray(listed)) commands.lines(); // it answers: the token tells whether it is the one this page was opened by
      if (Array.isArray(listed) && !listed.some((s) => s.id === handle)) {
        return setMeta({ connection: "gone", note: "This session is no longer running here: it was closed, or Undivided was started again. If anything was said in it, it is among its project's past sessions, to read or resume." });
      }
      open();
    }, wait);
  }

  function stopStream() {
    dropShell();
    generation++;
    clearTimer(timer);
    timer = null;
    try { source?.close(); } catch { /* ignore */ }
    source = null;
    try { watchAbort?.abort(); } catch { /* ignore */ }
    watchAbort = null;
    lastSeq = NaN;
  }

  /** The person's own lines, whole, as the server has them now. Anything that is not that shape is left alone. */
  function tookLines(data) {
    if (!data || typeof data.projects !== "object" || typeof data.sessions !== "object" || !data.projects || !data.sessions) return false;
    setMeta({ lines: { projects: data.projects, sessions: data.sessions } });
    return true;
  }

  const parse = (m) => {
    try {
      const v = JSON.parse(m.data);
      return v && typeof v === "object" ? v : null;
    } catch {
      return null;
    }
  };

  // ---- the terminal (F33) ---------------------------------------------------------------------------------------
  //
  // One run is followed at a time: GET .../shell/:runId/stream, read with fetch for the same reason as the watch (the launch token goes in a
  // header). The server sends what it kept first (up to 1 MiB) and then what comes, so every stream starts from an empty output; a stream
  // that drops before `exit` is opened again a few times. Output is only ever stored as text here.

  const SHELL_KEEP = 1024 * 1024; // characters of output the page holds
  const SHELL_FLUSH_MS = 50;
  let shellGen = 0; // changes when another run is followed or following stops: what a stream says after that is dropped
  let shellCtl = null; // the AbortController of the stream being read
  let shellRunId = null; // the run followed, for stop
  let shellTimer = null; // the next publishing of what has come
  let shellCur = null; // the shell record being built (published as meta.shell)
  let shellPending = [];

  /** Stops following the run (not the run itself) and, unless `keep`, clears meta.shell. */
  function dropShell({ keep = false } = {}) {
    shellGen++;
    try { shellCtl?.abort(); } catch { /* ignore */ }
    shellCtl = null;
    clearTimer(shellTimer);
    shellTimer = null;
    shellPending = [];
    if (!keep) {
      shellRunId = null;
      shellCur = null;
      if (meta.shell !== null) setMeta({ shell: null });
    }
  }

  /** Puts what has come into the record and publishes it. */
  function publishShell(gen) {
    clearTimer(shellTimer);
    shellTimer = null;
    if (gen !== shellGen || !shellCur) return;
    for (const piece of shellPending.splice(0)) {
      const last = shellCur.output.at(-1);
      if (last && last.kind === piece.kind) last.text += piece.text;
      else shellCur.output.push({ kind: piece.kind, text: piece.text });
    }
    let total = shellCur.output.reduce((n, o) => n + o.text.length, 0);
    while (total > SHELL_KEEP && shellCur.output.length) {
      const first = shellCur.output[0];
      if (total - first.text.length >= SHELL_KEEP) {
        total -= first.text.length;
        shellCur.output.shift();
      } else {
        first.text = first.text.slice(total - SHELL_KEEP);
        total = SHELL_KEEP;
      }
    }
    setMeta({ shell: { ...shellCur, output: shellCur.output.map((o) => ({ ...o })) } });
  }

  async function followShell(handle, runId, gen) {
    const url = `/api/sessions/${enc(handle)}/shell/${enc(runId)}/stream`;
    const wanted = () => gen === shellGen && !closed;
    for (let attempt = 0; wanted(); attempt++) {
      if (attempt > 0) {
        if (attempt > 5) return unreadable(gen, "The connection to Undivided was lost, so the rest of the output cannot be shown.");
        await new Promise((r) => setTimer(r, 300 * attempt));
        if (!wanted()) return;
      }
      const ctl = new AbortController();
      shellCtl = ctl;
      let ended = false;
      try {
        const res = await fetchFn(url, { headers: { Accept: "text/event-stream", "X-Undivided-Token": token }, signal: ctl.signal });
        if (!wanted()) return;
        if (!res.ok) {
          const body = await res.json().catch(() => null);
          return unreadable(gen, typeof body?.error === "string" && body.error ? body.error : `The server answered ${res.status}.`);
        }
        // A new stream starts with what the server kept, from its start: what was shown is replaced.
        shellPending = [];
        shellCur.output = [];
        await readFrames(res, (frame) => {
          let data = null;
          try { data = JSON.parse(frame.data); } catch { /* ignore a frame that is not JSON */ }
          if (!data || typeof data !== "object") return;
          if ((frame.event === "out" || frame.event === "err") && typeof data.text === "string") {
            shellPending.push({ kind: frame.event, text: data.text });
            if (shellTimer === null) shellTimer = setTimer(() => publishShell(gen), SHELL_FLUSH_MS);
          } else if (frame.event === "exit") {
            ended = true;
            shellCur.running = false;
            shellCur.exit = { code: Number.isInteger(data.code) ? data.code : null, signal: typeof data.signal === "string" ? data.signal : null, truncated: data.truncated === true };
            publishShell(gen);
          }
        }, wanted);
      } catch (e) {
        if (!wanted()) return;
      }
      if (!wanted()) return;
      if (ended) return;
      publishShell(gen);
    }
  }

  function unreadable(gen, words) {
    if (gen !== shellGen || !shellCur) return;
    shellCur.running = false;
    shellCur.error = words;
    publishShell(gen);
  }

  /** Follows a run from its start: meta.shell is that run's, empty until its output comes. */
  function startShell(handle, runId, command, running = true) {
    dropShell();
    shellRunId = runId;
    shellCur = { running, command, output: [], exit: null };
    const gen = shellGen;
    setMeta({ shell: { ...shellCur, output: [] } });
    followShell(handle, runId, gen).catch(() => unreadable(gen, "The output of the command could not be read."));
  }

  // ---- watching a session another program runs (F18) ----------------------------------------------------
  //
  // The route is GET /api/past/:id/stream. It sends the same frames as a live session's stream (`state`, `event`, `end`, and `: ping`
  // comments), but it needs the launch token in a header, which an EventSource cannot set and which must never go in a URL, so it is read
  // with fetch and a reader, and the frames are cut out of the bytes here. What a frame does is what the live stream's does: a `state`
  // frame replaces the state, an `event` frame is folded in with `reduce` (a `held` event changes who holds the session, a `notice` is a line
  // of the log), a repeated frame is skipped, a gap starts over from a fresh state, and an `end` frame ends it for good.

  const WATCH_ENDED = "The server ended the watch.";

  /** Reads `res.body` as server-sent events and calls `onFrame({ event, lastEventId, data })` for each; resolves when the body ends, rejects if it fails. */
  async function readFrames(res, onFrame, stillWanted) {
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!stillWanted()) return;
        buffer = (buffer + decoder.decode(value, { stream: true })).replace(/\r\n/g, "\n");
        let cut;
        while ((cut = buffer.indexOf("\n\n")) >= 0) {
          const raw = buffer.slice(0, cut);
          buffer = buffer.slice(cut + 2);
          let event = "message";
          let id = "";
          const data = [];
          for (const line of raw.split("\n")) {
            if (!line || line.startsWith(":")) continue;
            const colon = line.indexOf(":");
            const field = colon < 0 ? line : line.slice(0, colon);
            const val = colon < 0 ? "" : line.slice(colon + 1).replace(/^ /, "");
            if (field === "event") event = val;
            else if (field === "id") id = val;
            else if (field === "data") data.push(val);
          }
          if (data.length || event === "end") {
            onFrame({ event, lastEventId: id, data: data.join("\n") });
            if (!stillWanted()) return;
          }
        }
      }
    } finally {
      try { await reader.cancel(); } catch { /* ignore */ }
    }
  }

  /** One request for the watch stream: { ok: true, res } or { ok: false, status, error, id? } (status 0: it could not be reached). */
  async function openWatch(sessionId, ctx) {
    let res;
    try {
      res = await fetchFn(`/api/past/${enc(sessionId)}/stream`, { headers: { Accept: "text/event-stream", "X-Undivided-Token": token }, signal: ctx.ctl.signal });
    } catch (e) {
      return { ok: false, status: 0, error: `Could not reach Undivided: ${e?.message ?? e}` };
    }
    if (!res.ok) {
      const data = await res.json().catch(() => null);
      return { ok: false, status: res.status, error: data?.error ?? `The server answered ${res.status}.`, id: typeof data?.id === "string" ? data.id : null };
    }
    if (!res.body || typeof res.body.getReader !== "function") {
      try { ctx.ctl.abort(); } catch { /* ignore */ }
      return { ok: false, status: 0, error: "This browser cannot read the stream of a watched session." };
    }
    return { ok: true, res };
  }

  /** Reads one open watch stream until it ends. `ctx`: { id, ctl, mine, gen, started, first }. */
  async function pumpWatch(ctx, res) {
    const live = () => !closed && (ctx.started ? ctx.gen === generation : ctx.mine === readSeq);
    let gotState = false;
    let finished = false;
    const seqOf = (m) => (m.lastEventId === "" ? NaN : Number(m.lastEventId));
    const bad = (words) => {
      finished = true;
      if (!ctx.started) {
        try { ctx.ctl.abort(); } catch { /* ignore */ }
        const first = ctx.first;
        ctx.first = null;
        return first?.(fail(words));
      }
      watchLost(ctx, words);
    };
    const onFrame = (m) => {
      if (!live() || finished) return;
      if (m.event === "state") {
        const data = parse(m);
        if (!data || !Array.isArray(data.items)) return bad("The server sent a state that could not be read.");
        if (!ctx.started) {
          // The first state of a new watch: now the page moves to it, and whatever was followed before is let go.
          stopStream();
          ctx.gen = ++generation;
          ctx.started = true;
          watchAbort = ctx.ctl;
        }
        gotState = true;
        lastSeq = seqOf(m);
        setState(data);
        setMeta({ handle: null, reading: ctx.id, watching: true, watchOpening: null, watchOver: null, sessionCommands: null, connection: "watching", note: null, attempt: 0, error: null, ...(ctx.first ? { notice: null } : {}) });
        const first = ctx.first;
        ctx.first = null;
        first?.({ ok: true });
      } else if (m.event === "event") {
        if (!gotState) return;
        const data = parse(m);
        if (!data) return bad("The server sent an event that could not be read.");
        const seq = seqOf(m);
        if (Number.isFinite(seq) && Number.isFinite(lastSeq)) {
          if (seq <= lastSeq) return; // seen already
          if (seq > lastSeq + 1) return bad("An event was missed; getting the whole state again."); // a gap
        }
        if (Number.isFinite(seq)) lastSeq = seq;
        setState(reduce(state, data));
      } else if (m.event === "lines") {
        tookLines(parse(m));
      } else if (m.event === "end") {
        finished = true;
        if (!ctx.started) {
          try { ctx.ctl.abort(); } catch { /* ignore */ }
          const first = ctx.first;
          ctx.first = null;
          return first?.(fail(WATCH_ENDED));
        }
        watchOver(ctx, WATCH_ENDED);
      }
    };
    try {
      await readFrames(res, onFrame, () => live() && !finished);
    } catch (e) {
      if (live() && !finished) bad(`The connection to Undivided was lost${e?.message ? ` (${e.message})` : ""}.`);
      return;
    }
    if (live() && !finished) bad("The connection to Undivided was lost.");
  }

  /** The stream of a watched session dropped, or cannot be trusted: try again after a pause. The state that comes replaces what is shown. */
  function watchLost(ctx, note) {
    if (closed || !ctx.started || ctx.gen !== generation) return;
    ctx.gen = ++generation;
    try { ctx.ctl.abort(); } catch { /* ignore */ }
    const attempt = meta.attempt + 1;
    setMeta({ connection: "reconnecting", note: `${note} Trying again (attempt ${attempt}).`, attempt });
    const wait = Math.min(retry.maxMs, retry.minMs * 2 ** (attempt - 1));
    clearTimer(timer);
    timer = setTimer(async () => {
      timer = null;
      if (closed || ctx.gen !== generation) return;
      ctx.ctl = new AbortController();
      watchAbort = ctx.ctl;
      const opened = await openWatch(ctx.id, ctx);
      if (closed || ctx.gen !== generation) return void ctx.ctl.abort();
      if (!opened.ok) return opened.status === 0 ? watchLost(ctx, opened.error) : watchOver(ctx, opened.error);
      pumpWatch(ctx, opened.res);
    }, wait);
  }

  /** The watch is over, for good: what was last read stays on screen, read only, and the words say why. */
  function watchOver(ctx, words) {
    if (closed || ctx.gen !== generation) return;
    ctx.gen = ++generation;
    clearTimer(timer);
    timer = null;
    try { ctx.ctl.abort(); } catch { /* ignore */ }
    if (watchAbort === ctx.ctl) watchAbort = null;
    setMeta({ watching: false, watchOver: words, connection: "past", note: null, attempt: 0 });
  }

  /** Stops following the watched session on purpose (the page is about to resume it), and says so; what was last read stays. */
  function stopWatching(words) {
    generation++;
    clearTimer(timer);
    timer = null;
    try { watchAbort?.abort(); } catch { /* ignore */ }
    watchAbort = null;
    setMeta({ watching: false, watchOver: words, connection: "past", note: null, attempt: 0 });
  }

  async function watch(sessionId) {
    if (typeof sessionId !== "string" || !SESSION_ID.test(sessionId)) return fail("That is not a session id.");
    if (!token) return fail("This page has no launch token; reload it from Undivided's own address.");
    if (typeof fetchFn !== "function") return fail("This browser cannot reach Undivided.");
    // Whatever was on screen is let go of now, not when the first state arrives: until then a previous screen's session must not be
    // reachable (a message, a rename, an answer would go to it while the page is on its way to something else).
    detach();
    setMeta({ watchOpening: sessionId });
    const mine = ++readSeq;
    const ctx = { id: sessionId, ctl: new AbortController(), mine, gen: 0, started: false, first: null };
    const opened = await openWatch(sessionId, ctx);
    if (mine !== readSeq || closed) {
      if (opened.ok) try { ctx.ctl.abort(); } catch { /* ignore */ }
      return { ok: false, error: "Another session was opened instead." };
    }
    if (!opened.ok) {
      if (opened.status === 409 && opened.id) {
        // Undivided has this session open itself: that one is Undivided's own, and it is the one to go to.
        attach(opened.id);
        setMeta({ notice: "That session is already open in Undivided, so this is the one that was open. Nothing is being watched." });
        return { ok: true, id: opened.id, existing: true };
      }
      setMeta({ watchOpening: null });
      return fail(opened.error, { status: opened.status });
    }
    const result = await new Promise((resolve) => {
      ctx.first = resolve;
      pumpWatch(ctx, opened.res);
    });
    if (result?.ok !== true && mine === readSeq && meta.watchOpening === sessionId) setMeta({ watchOpening: null });
    return result;
  }

  // ---- talking to the server ----------------------------------------------------------------------

  /** One GET that does not throw on an error status: { res, body }. `auth`: send the launch token too (the past-session routes want it). */
  async function getRaw(url, { auth = false } = {}) {
    const headers = { Accept: "application/json" };
    if (auth && token) headers["X-Undivided-Token"] = token;
    const res = await fetchFn(url, { headers });
    const body = await res.json().catch(() => null);
    return { res, body };
  }

  /** One GET. `auth`: send the launch token too (the past-session routes want it). */
  async function getJson(url, { auth = false } = {}) {
    const { res, body } = await getRaw(url, { auth });
    if (!res.ok) throw new Error(body?.error ?? `The server answered ${res.status}.`);
    return body;
  }

  /**
   * One POST. Resolves { ok, ...body } or { ok: false, error }; never throws, and remembers the error in meta.
   * `quiet`: the caller shows the words itself, next to its own control, so the page's banner is not used.
   */
  async function post(url, body, { quiet = false } = {}) {
    const bad = (error, extra) => (quiet ? { ok: false, error, ...extra } : fail(error, extra));
    if (!quiet) setMeta({ error: null });
    if (!token) return bad("This page has no launch token; reload it from Undivided's own address.");
    if (typeof fetchFn !== "function") return bad("This browser cannot reach Undivided.");
    try {
      const res = await fetchFn(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Undivided-Token": token },
        body: JSON.stringify(body ?? {}),
      });
      const data = await res.json().catch(() => null);
      if (res.status === 404 && data?.error === "no such request") return { ok: false, error: data.error, status: 404, late: true }; // it had its answer already: no alarm
      if (!res.ok) return bad(data?.error ?? `The server answered ${res.status}.`, { status: res.status, id: typeof data?.id === "string" ? data.id : null, data });
      return { ...(data && typeof data === "object" ? data : {}), ok: true };
    } catch (e) {
      return bad(`Could not reach Undivided: ${e?.message ?? e}`);
    }
  }
  /**
   * A dry run as the page uses it, from what the server sent (the answer to the look, or a changed list): the server's
   * shape is { files: string[], added, removed, conversation, more?, outside?: string[] }. `files` are the paths exactly
   * as sent (the ones `expect` carries), `outside` those of them that lie outside the session's folder, `more` how many
   * the server left out of a cut list. null when it is not that.
   */
  function dryRun(body) {
    if (!body || typeof body !== "object" || !Array.isArray(body.files) || !Number.isFinite(body.added) || !Number.isFinite(body.removed)) return null;
    const files = body.files.filter((f) => typeof f === "string");
    const named = new Set(Array.isArray(body.outside) ? body.outside.filter((f) => typeof f === "string") : []);
    return { ok: true, files, outside: files.filter((f) => named.has(f)), more: Number.isInteger(body.more) && body.more > 0 ? body.more : 0, added: body.added, removed: body.removed, conversation: body.conversation === true };
  }
  function fail(error, extra = {}) {
    if (error !== RESTARTED) setMeta({ error }); // that stands on the page already
    return { ok: false, error, ...extra };
  }
  const names = (list) => (Array.isArray(list) ? list.filter((n) => typeof n === "string") : []);
  /** A refusal that is only returned: the control it belongs to shows it. */
  const refuse = (error, extra = {}) => ({ ok: false, error, ...extra });

  /** A refusal because nobody has said whether the project's own programs may start: { ok: false, error, programs } for the page to ask, with no banner. Else null. */
  const programsOf = (r) => (r.status === 409 && r.data?.programs && Array.isArray(r.data.programs.list) ? refuse(r.error, { status: 409, programs: r.data.programs }) : null);

  /** The route of the session being looked at: the attached live one, or the past one being read (never a watched one's own stream). */
  function changesBase() {
    if (meta.handle) return `/api/sessions/${enc(meta.handle)}`;
    if (meta.reading) return `/api/past/${enc(meta.reading)}`;
    return null;
  }

  /** One GET with the token that never touches the banner: { ok: true, body } or { ok: false, error, status, reason? } in the server's words. */
  async function lookup(url) {
    if (!token) return refuse("This page has no launch token; reload it from Undivided's own address.");
    if (typeof fetchFn !== "function") return refuse("This browser cannot reach Undivided.");
    try {
      const { res, body } = await getRaw(url, { auth: true });
      if (!res.ok) return refuse(typeof body?.error === "string" && body.error ? body.error : `The server answered ${res.status}.`, { status: res.status, ...(typeof body?.reason === "string" ? { reason: body.reason } : {}) });
      return { ok: true, body };
    } catch (e) {
      return refuse(`Could not reach Undivided: ${e?.message ?? e}`, { status: 0 });
    }
  }

  /** What the server says of the connections, or a refusal when it is not that. */
  function connectionList(body) {
    if (!Array.isArray(body?.connections)) return refuse("The server sent something that is not a list of connections.");
    const { connections, inUse = null, problem = null, canChange = false } = body;
    return { ok: true, connections: connections.filter((c) => typeof c?.name === "string"), inUse, offers: Array.isArray(body.offers) ? body.offers : [], problem, canChange: canChange === true };
  }
  async function changeConnections(act, body) {
    const r = await post(`/api/connections${act}`, body, { quiet: true });
    if (r.ok) return connectionList(r);
    return refuse(r.error, typeof r.data?.reason === "string" ? { reason: r.data.reason } : {});
  }

  const onSession = (action, body) => (meta.handle ? post(`/api/sessions/${enc(meta.handle)}/${action}`, body) : Promise.resolve(fail("There is no session open.")));

  // ---- the public face ----------------------------------------------------------------------------

  const commands = {
    /** Reads the person's own lines into meta.lines. Quiet: they are a convenience, and the page keeps what it has when they cannot be read. */
    async lines() {
      const r = await lookup("/api/lines");
      if (!r.ok) return r;
      return tookLines(r.body) ? { ok: true } : refuse("The server sent something that is not your lines.");
    },
    /** Writes one: { cwd, next }, { cwd, visit: true } or { sessionId, here }. meta.lines is then what the server kept. */
    async setLine(change) {
      if (!token) return refuse("This page has no launch token; reload it from Undivided's own address.");
      if (typeof fetchFn !== "function") return refuse("This browser cannot reach Undivided.");
      try {
        const res = await fetchFn("/api/lines", { method: "PUT", headers: { "Content-Type": "application/json", "X-Undivided-Token": token }, body: JSON.stringify(change), keepalive: true });
        const body = await res.json().catch(() => null);
        if (!res.ok) return refuse(typeof body?.error === "string" && body.error ? body.error : `The server answered ${res.status}.`, { status: res.status });
        return tookLines(body) ? { ok: true } : refuse("The server sent something that is not your lines.");
      } catch (e) {
        return refuse(`Could not reach Undivided: ${e?.message ?? e}`, { status: 0 });
      }
    },
    async start({ cwd, mode, model, effort, connection } = {}) {
      if (typeof cwd !== "string" || !cwd.trim()) return fail("Type the project folder first.");
      const body = { cwd: cwd.trim() };
      if (mode) body.mode = mode;
      if (model) body.model = model;
      if (effort) body.effort = effort;
      if (connection) body.connection = connection;
      setMeta({ error: null });
      const r = await post("/api/sessions", body, { quiet: true });
      if (!r.ok) return programsOf(r) ?? fail(r.error, { status: r.status, id: r.id, data: r.data });
      attach(r.id);
      return { ok: true, id: r.id };
    },
    /** What a project in a folder starts by itself, and whether it may: { ok: true, programs: { cwd, state, list, more, mark } }. Nothing is started. */
    async programs(cwd) {
      const r = await lookup(`/api/programs?cwd=${enc(cwd)}`);
      return r.ok ? { ok: true, programs: r.body } : r;
    },
    /** A person's answer for a folder: { cwd, start, seen }. When there is something else by now than what was shown: { ok: false, programs }. */
    async setPrograms({ cwd, start, seen } = {}) {
      if (typeof start !== "boolean") return refuse("Say whether they may start.");
      const r = await post("/api/programs", { cwd, start, ...(seen === undefined ? {} : { seen }) }, { quiet: true });
      if (r.ok) return { ok: true, programs: r };
      return programsOf(r) ?? refuse(r.error);
    },
    async connections() {
      const r = await lookup("/api/connections");
      return r.ok ? connectionList(r.body) : r;
    },
    addConnection: ({ kind, name, address, header, key, keyFrom, allowPlain, use } = {}) => changeConnections("", { kind, name, address, header, key, keyFrom, allowPlain, use }),
    useConnection: (name) => changeConnections("/use", { name }),
    removeConnection: (name) => changeConnections("/remove", { name }),
    async ready(connection = null) {
      const r = await lookup(`/api/ready${connection ? `?connection=${enc(connection)}` : ""}`);
      return r.ok ? { ok: true, state: typeof r.body?.state === "string" ? r.body.state : "unknown", words: typeof r.body?.words === "string" ? r.body.words : null } : r;
    },
    async capabilitiesOf(connection) {
      const r = await lookup(`/api/capabilities?connection=${enc(connection)}`);
      return r.ok ? { ok: true, capabilities: r.body } : r;
    },
    prompt(text, { images } = {}) {
      const list = images === undefined ? [] : images;
      if (!Array.isArray(list)) return Promise.resolve(fail("Images are a list of { mediaType, base64 }."));
      if (list.some((i) => !i || typeof i.mediaType !== "string" || typeof i.base64 !== "string")) return Promise.resolve(fail("Each image needs its type and its data."));
      if (typeof text !== "string" || (!text.trim() && !list.length)) return Promise.resolve(fail("There is nothing to send."));
      const body = { text };
      if (list.length) body.images = list.map((i) => ({ mediaType: i.mediaType, base64: i.base64 })); // never the file, the name or anything else
      return onSession("prompt", body);
    },
    /** File names for the `@` picker: GET only, with the token; never an error banner (the picker shows what went wrong). */
    /** A lookup, not a command: the folders inside `path` (the home folder when not given), for choosing where a session starts. */
    async dirs(path, { hidden = false } = {}) {
      try {
        const data = await getJson(`/api/dirs?path=${enc(typeof path === "string" ? path : "")}${hidden ? "&hidden=1" : ""}`, { auth: true });
        if (!data || typeof data.path !== "string" || !Array.isArray(data.dirs)) throw new Error("the server sent something that is not a list of folders");
        return { ok: true, path: data.path, parent: typeof data.parent === "string" ? data.parent : null, home: typeof data.home === "string" ? data.home : null, dirs: data.dirs.filter((d) => typeof d === "string"), truncated: data.truncated === true };
      } catch (e) {
        return { ok: false, error: e?.message ?? String(e) };
      }
    },
    /** A new, empty folder for a session started without one: { ok: true, cwd } or { ok: false, error }. Starts nothing. */
    async scratch() {
      const r = await post("/api/scratch", {}, { quiet: true });
      return r.ok && typeof r.cwd === "string" ? { ok: true, cwd: r.cwd } : { ok: false, error: r.error ?? "Undivided could not make a scratch folder" };
    },
    /** A dropped file that is not an image: { ok: true, path, original } (where Claude Code can read it) or { ok: false, error }. Sends nothing. */
    async drop(name, base64) {
      if (!meta.handle) return { ok: false, error: "There is no session open." };
      const r = await post(`/api/sessions/${enc(meta.handle)}/drop`, { name, base64 }, { quiet: true });
      return r.ok && typeof r.path === "string" ? { ok: true, path: r.path, original: r.original === true } : { ok: false, error: r.error ?? "Undivided could not take the file" };
    },
    /** The same two before a session exists (the new-session window): `cwd` is the folder it will start in ("" for none). */
    async dropIn(cwd, name, base64) {
      const r = await post("/api/drop", { ...(cwd ? { cwd } : {}), name, base64 }, { quiet: true });
      return r.ok && typeof r.path === "string" ? { ok: true, path: r.path, original: r.original === true } : { ok: false, error: r.error ?? "Undivided could not take the file" };
    },
    async filesIn(cwd, query) {
      if (!cwd) return { ok: true, files: [], truncated: false };
      try {
        const data = await getJson(`/api/files?cwd=${enc(cwd)}&q=${enc(typeof query === "string" ? query : "")}`, { auth: true });
        if (!data || !Array.isArray(data.files)) throw new Error("the server sent something that is not a list of files");
        return { ok: true, files: data.files.filter((f) => typeof f === "string"), truncated: data.truncated === true };
      } catch (e) {
        return { ok: false, error: e?.message ?? String(e) };
      }
    },
    async commandsIn(cwd) {
      if (!cwd) return { ok: true, commands: [] };
      try {
        const data = await getJson(`/api/commands?cwd=${enc(cwd)}`, { auth: true });
        if (!data || !Array.isArray(data.commands)) throw new Error("the server sent something that is not a list of commands");
        return { ok: true, commands: data.commands.filter((c) => c && typeof c.name === "string") };
      } catch (e) {
        return { ok: false, error: e?.message ?? String(e) };
      }
    },
    async files(query) {
      if (!meta.handle) return { ok: false, error: "There is no session open." };
      try {
        const data = await getJson(`/api/sessions/${enc(meta.handle)}/files?q=${enc(typeof query === "string" ? query : "")}`, { auth: true });
        if (!data || !Array.isArray(data.files)) throw new Error("the server sent something that is not a list of files");
        return { ok: true, files: data.files.filter((f) => typeof f === "string"), truncated: data.truncated === true };
      } catch (e) {
        return { ok: false, error: e?.message ?? String(e) };
      }
    },
    /**
     * What changed in the folder of the session being looked at (a live one, or a past one being read): the server's list
     * { ok, basis, files, truncated } or, when git cannot give one, the same with `unavailable` (words) and `reason`. Read only,
     * GET with the token, never the page's banner: the panel shows the words itself.
     */
    async changes() {
      const base = changesBase();
      if (!base) return refuse("There is no session open to look at.");
      const r = await lookup(`${base}/changes`);
      if (!r.ok) return r;
      const d = r.body;
      if (!d || typeof d !== "object" || typeof d.basis !== "string" || !Array.isArray(d.files)) return refuse("The server sent something that is not a list of changes.");
      return {
        ok: true,
        basis: d.basis,
        files: d.files.filter((f) => f && typeof f.path === "string"),
        truncated: d.truncated === true,
        ...(typeof d.unavailable === "string" && d.unavailable ? { unavailable: d.unavailable, reason: typeof d.reason === "string" ? d.reason : null } : {}),
      };
    },
    /** One changed file's diff, from the list's own path: { ok, path, diff, truncated, binary }. */
    async changeFile(path) {
      if (typeof path !== "string" || !path) return refuse("There is no file to look at.");
      const base = changesBase();
      if (!base) return refuse("There is no session open to look at.");
      const r = await lookup(`${base}/changes/file?path=${enc(path)}`);
      if (!r.ok) return r;
      const d = r.body;
      if (!d || typeof d !== "object" || (d.binary !== true && typeof d.diff !== "string")) return refuse("The server sent something that is not a diff.");
      return { ok: true, path: typeof d.path === "string" ? d.path : path, diff: typeof d.diff === "string" ? d.diff : "", truncated: d.truncated === true, binary: d.binary === true };
    },
    /** A folder of the session's folder, one level: { ok, path, entries, truncated } (see the header). Read only, never the banner. */
    async tree(path) {
      const base = changesBase();
      if (!base) return refuse("There is no session open to look at.");
      const r = await lookup(`${base}/tree?path=${enc(typeof path === "string" ? path : "")}`);
      if (!r.ok) return r;
      const d = r.body;
      if (!d || typeof d !== "object" || typeof d.path !== "string" || !Array.isArray(d.entries)) return refuse("The server sent something that is not a list of files.");
      const entries = d.entries
        .filter((e) => e && typeof e.name === "string" && e.name && (e.kind === "dir" || e.kind === "file"))
        .map((e) => ({ name: e.name, kind: e.kind, ...(Number.isFinite(e.size) ? { size: e.size } : {}), ...(e.ignored === true ? { ignored: true } : {}) }));
      return { ok: true, path: d.path, entries, truncated: d.truncated === true };
    },
    /** One file of the session's folder: text, binary or an image (with `src`), see the header. */
    async file(path) {
      if (typeof path !== "string" || !path) return refuse("There is no file to look at.");
      const base = changesBase();
      if (!base) return refuse("There is no session open to look at.");
      const r = await lookup(`${base}/file?path=${enc(path)}`);
      if (!r.ok) return r;
      const d = r.body;
      if (!d || typeof d !== "object" || typeof d.path !== "string" || !Number.isFinite(d.size)) return refuse("The server sent something that is not a file.");
      if (d.image === true) {
        // The bytes come with the token, and go to the page as a data: URL (the page's CSP allows img-src data:, and an <img src> sends no header).
        try {
          const res = await fetchFn(`${base}/file?path=${enc(path)}&raw=1`, { headers: { "X-Undivided-Token": token } });
          const type = (res.headers?.get?.("content-type") ?? "").split(";")[0].trim().toLowerCase();
          if (!res.ok || !["image/png", "image/jpeg", "image/gif", "image/webp"].includes(type)) return refuse("Undivided could not read that image.", { status: res.status });
          const bytes = new Uint8Array(await res.arrayBuffer());
          let binary = "";
          for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
          return { ok: true, path: d.path, size: d.size, image: true, src: `data:${type};base64,${btoa(binary)}` };
        } catch (e) {
          return refuse(`Could not reach Undivided: ${e?.message ?? e}`, { status: 0 });
        }
      }
      if (d.binary === true) return { ok: true, path: d.path, size: d.size, binary: true };
      if (typeof d.text !== "string") return refuse("The server sent something that is not a file.");
      return { ok: true, path: d.path, size: d.size, text: d.text, truncated: d.truncated === true };
    },
    async shellRun(command) {
      const handle = meta.handle;
      if (!handle) return refuse("There is no session open.");
      if (typeof command !== "string" || !command.trim()) return refuse("Type a command first.");
      const r = await post(`/api/sessions/${enc(handle)}/shell`, { command }, { quiet: true });
      if (!r.ok) return refuse(r.error, { ...(r.status ? { status: r.status } : {}) });
      if (typeof r.runId !== "string" || !r.runId) return refuse("The server sent something that is not a run.");
      if (meta.handle !== handle) return { ok: true, runId: r.runId }; // another session is shown now: the run goes on there, unwatched
      startShell(handle, r.runId, command);
      return { ok: true, runId: r.runId };
    },
    async shellStop() {
      const handle = meta.handle;
      if (!handle || !shellRunId || !shellCur?.running) return refuse("Nothing is running.");
      const r = await post(`/api/sessions/${enc(handle)}/shell/${enc(shellRunId)}/stop`, {}, { quiet: true });
      return r.ok ? { ok: true } : refuse(r.error, { ...(r.status ? { status: r.status } : {}) });
    },
    async shellLoad() {
      const handle = meta.handle;
      if (!handle) return refuse("There is no session open.");
      const r = await lookup(`/api/sessions/${enc(handle)}/shell`);
      if (!r.ok) return r;
      const d = r.body;
      if (!d || typeof d !== "object" || (d.runId !== null && typeof d.runId !== "string")) return refuse("The server sent something that is not a run.");
      if (meta.handle !== handle) return refuse("Another session is shown now.");
      if (d.runId === null) return { ok: true, running: false };
      if (shellRunId === d.runId && shellCur) return { ok: true, running: shellCur.running }; // already followed
      startShell(handle, d.runId, typeof d.command === "string" ? d.command : "", d.running === true);
      return { ok: true, running: d.running === true };
    },
    interrupt: () => onSession("interrupt", {}),
    stopTask(taskId) {
      if (typeof taskId !== "string" || !taskId.trim()) return Promise.resolve(fail("There is no task to stop."));
      return onSession("stop-task", { taskId });
    },
    /**
     * `answer.allow` must be exactly true or false: nothing is ever approved by default (N4). Only what the
     * user chose goes on: for an allow, `answers` (text, or a list of text for a multi-select, per question),
     * `choice` (the number of one suggestion) and `mode` ("acceptEdits", to approve a plan); for a refusal,
     * a `message`. A field that is malformed, or does not belong to this kind of answer, refuses the whole
     * answer here, and nothing is sent.
     */
    answer(requestId, answer) {
      if (typeof requestId !== "string" || !requestId) return Promise.resolve(fail("There is no request to answer."));
      if (!answer || typeof answer !== "object" || typeof answer.allow !== "boolean") return Promise.resolve(fail("Say allow or deny."));
      const set = (k) => answer[k] !== undefined; // null is a malformed value, not an absent one
      const body = { allow: answer.allow };
      if (answer.allow) {
        if (set("choice")) {
          if (!Number.isInteger(answer.choice) || answer.choice < 0) return Promise.resolve(fail("A suggestion is chosen by its number."));
          body.choice = answer.choice;
        }
        if (set("mode")) {
          if (answer.mode !== "acceptEdits") return Promise.resolve(fail('A plan can be approved with the mode "acceptEdits" or with none.'));
          body.mode = answer.mode;
        }
        if (set("answers")) {
          const a = answer.answers;
          const ok = a && typeof a === "object" && !Array.isArray(a) && Object.values(a).every((v) => typeof v === "string" || (Array.isArray(v) && v.every((x) => typeof x === "string")));
          if (!ok) return Promise.resolve(fail("Answers are text, or a list of text, for each question."));
          body.answers = a;
        }
      } else {
        for (const k of ["choice", "mode", "answers"]) if (set(k)) return Promise.resolve(fail(`A refusal cannot carry ${k}.`));
        if (typeof answer.message === "string" && answer.message) body.message = answer.message;
      }
      return onSession("answer", { requestId, answer: body });
    },
    /**
     * Opens a past session as a live one and follows it; if Undivided already has it open, follows that one.
     * A session another program seems to hold is not resumed at first: the server refuses with `needsConfirm`, and this answers
     * { ok: false, needsConfirm: true, heldStatus? } with no banner, for the page to ask. `confirm: true` goes to the server only when
     * the caller passes exactly `{ confirm: true }`, which the page does after a deliberate press on the question, and never otherwise.
     */
    async resume(sessionId, { confirm } = {}) {
      if (typeof sessionId !== "string" || !sessionId) return fail("There is no session to resume.");
      setMeta({ error: null });
      const body = { resume: sessionId };
      if (confirm === true) body.confirm = true;
      // The server refuses to resume a session it is watching, so the page's own watch of this one ends first. It drops the watch when
      // the stream has closed, which can reach it a moment after this request: a refusal that says "watching" is asked again a few times.
      const own = meta.watching === true && meta.reading === sessionId;
      if (own) stopWatching("Watching was stopped so that this session could be resumed here.");
      let r = await post("/api/sessions", body, { quiet: true });
      for (let i = 1; own && i <= 5 && r.status === 409 && r.data?.watching === true; i++) {
        await new Promise((done) => setTimer(done, 60 * i));
        r = await post("/api/sessions", body, { quiet: true });
      }
      if (r.ok) {
        attach(r.id);
        if (typeof r.connection === "string") setMeta({ notice: `This session goes on with ${r.connection}, the connection in use now.` });
        return { ok: true, id: r.id };
      }
      if (r.status === 409 && r.id) {
        attach(r.id);
        setMeta({ notice: "That session was already open in Undivided, so this is the one that was open. Nothing was resumed." });
        return { ok: true, id: r.id, existing: true };
      }
      if (r.status === 409 && r.data?.heldElsewhere === true && r.data?.needsConfirm === true) {
        return { ok: false, error: r.error, needsConfirm: true, ...(typeof r.data.heldStatus === "string" ? { heldStatus: r.data.heldStatus } : {}) };
      }
      return programsOf(r) ?? fail(r.error);
    },
    /** Closes a session (the attached one when no id is given), then refreshes the lists. */
    async close(id = meta.handle) {
      if (typeof id !== "string" || !id) return fail("There is no session to close.");
      const r = await post(`/api/sessions/${enc(id)}/close`, {});
      if (!r.ok) return { ok: false, error: r.error };
      await Promise.all([metaApi.refreshSessions(), meta.past ? metaApi.refreshPast() : null]);
      return { ok: true };
    },
    // ---- the session acts (rename, fork, rewind) ----------------------------
    // Each answers { ok, ... } or { ok: false, error } in the server's own words, and none raises the page's
    // banner: the words belong next to the control that asked. Nothing is sent for what cannot be asked.

    /**
     * Renames the open session, or the one being read, or one named: `liveId` (a live handle) or `sessionId` (any
     * session, open or past). The server's check of the title (1 to 200 characters, one line) is the only one.
     */
    async rename(title, { sessionId, liveId } = {}) {
      if (typeof title !== "string") return refuse("Type a name first.");
      let url;
      let reads = null; // the past session whose title this page is showing, when it is the one renamed
      if (liveId !== undefined) {
        if (typeof liveId !== "string" || !liveId) return refuse("There is no session to rename.");
        url = `/api/sessions/${enc(liveId)}/title`;
      } else if (sessionId !== undefined) {
        if (!SESSION_ID.test(sessionId ?? "")) return refuse("That is not a session id.");
        url = `/api/past/${enc(sessionId)}/title`;
        if (meta.reading === sessionId) reads = sessionId;
      } else if (meta.handle) {
        url = `/api/sessions/${enc(meta.handle)}/title`;
      } else if (meta.reading) {
        url = `/api/past/${enc(meta.reading)}/title`;
        reads = meta.reading;
      } else {
        return refuse("There is no session open.");
      }
      const r = await post(url, { title }, { quiet: true });
      if (!r.ok) return refuse(r.error);
      const stored = typeof r.title === "string" ? r.title : title.trim();
      if (reads && meta.reading === reads && state.title !== stored) setState({ ...state, title: stored });
      await Promise.all([metaApi.refreshSessions(), meta.past ? metaApi.refreshPast() : null]);
      return { ok: true, title: stored };
    },

    /**
     * Forks a session into a new live one and follows it. With no `sessionId` it is the open session (or the one being
     * read); `at` is a prompt id: the fork holds everything before that prompt, otherwise everything.
     */
    async fork({ sessionId, at } = {}) {
      let id = sessionId;
      if (id === undefined) {
        if (meta.reading) id = meta.reading;
        else if (meta.handle) {
          id = state.id;
          if (!id) return refuse("This session has not had its first message yet, so there is nothing to fork.");
        } else return refuse("There is no session open.");
      }
      if (!SESSION_ID.test(typeof id === "string" ? id : "")) return refuse("That is not a session id.");
      if (at !== undefined && (typeof at !== "string" || !at)) return refuse("That is not a prompt.");
      // The fork starts with the model and effort the original has, when the page knows them: from its own state for the open
      // session (or the one being read), from the list for another live one. Never its mode: a fork starts in the default mode.
      const own = id === state.id && (meta.handle || meta.reading) ? state : (meta.sessions ?? []).find((s) => s && s.sessionId === id) ?? null;
      const body = { fork: id };
      if (at !== undefined) body.at = at;
      if (typeof own?.model === "string" && own.model) body.model = own.model;
      if (typeof own?.effort === "string" && own.effort) body.effort = own.effort;
      const r = await post("/api/sessions", body, { quiet: true });
      if (!r.ok) return programsOf(r) ?? refuse(r.error);
      attach(r.id);
      setMeta({ notice: at === undefined ? "This is a fork: a new session with the same conversation. The original session is kept as it was." : "This is a fork from before that prompt: a new session. The original session is kept as it was." });
      await metaApi.refreshSessions();
      return { ok: true, id: r.id };
    },

    /**
     * The dry run of a rewind to before a prompt of the open session: what would change, and whether the conversation
     * can go back too. Changes nothing. { ok, files, added, removed, conversation } or { ok: false, error, conversation? }.
     */
    async rewindPreview(promptId) {
      if (typeof promptId !== "string" || !promptId) return refuse("There is no prompt to look at.");
      if (!meta.handle) return refuse("There is no session open.");
      if (!token) return refuse("This page has no launch token; reload it from Undivided's own address.");
      let got;
      try {
        got = await getRaw(`/api/sessions/${enc(meta.handle)}/rewind?to=${enc(promptId)}`, { auth: true });
      } catch (e) {
        return refuse(`Could not reach Undivided: ${e?.message ?? e}`);
      }
      const { res, body } = got;
      if (!res.ok) return refuse(body?.error ?? `The server answered ${res.status}.`, typeof body?.conversation === "boolean" ? { conversation: body.conversation } : {});
      const look = dryRun(body);
      return look ?? refuse("The server sent something that is not a dry run.");
    },

    /**
     * Rewinds the open session to before a prompt: `files` puts the files back, `conversation` forks the conversation
     * from before it. With the conversation the page follows the new session (the original is kept).
     * { ok, id, moved } or { ok: false, error } (a partial result says in words which half happened).
     */
    async rewind({ to, files, conversation, expect, more } = {}) {
      if (typeof to !== "string" || !to) return refuse("There is no prompt to rewind to.");
      if ([files, conversation].some((v) => v !== undefined && typeof v !== "boolean")) return refuse("Say yes or no to each: the files, the conversation.");
      if (files !== true && conversation !== true) return refuse("Choose what to put back: the files, the conversation, or both.");
      if (expect !== undefined && (!Array.isArray(expect) || expect.some((f) => typeof f !== "string"))) return refuse("The list of files the question showed must be a list of paths.");
      if (more !== undefined && !(Number.isInteger(more) && more >= 0)) return refuse("The number of files not listed must be a whole number.");
      if (!meta.handle) return refuse("There is no session open.");
      // With the files, the server takes its own dry run first and restores nothing if the files differ from `expect`
      // (and, for a list that was cut, from `more`, how many were left out).
      const body = { to, files: files === true, conversation: conversation === true };
      if (files === true && expect !== undefined) body.expect = [...expect];
      if (files === true && more > 0) body.more = more;
      const r = await post(`/api/sessions/${enc(meta.handle)}/rewind`, body, { quiet: true });
      if (!r.ok) {
        const asks = programsOf(r);
        if (asks) return asks;
        const changed = r.status === 409 && r.data?.changed === true ? dryRun(r.data) : null;
        return refuse(r.error, changed ? { status: r.status, changed } : r.status ? { status: r.status } : {});
      }
      const id = typeof r.id === "string" && r.id ? r.id : meta.handle;
      const moved = id !== meta.handle;
      if (moved) {
        attach(id);
        setMeta({ notice: "The conversation was taken back to before that prompt, in this new session. The original session is kept as it was." });
        await metaApi.refreshSessions();
      }
      const skipped = Number.isInteger(r.skipped) && r.skipped > 0 ? r.skipped : 0;
      const left = Array.isArray(r.left) ? r.left.filter((f) => typeof f === "string") : [];
      return { ok: true, id, moved, skipped, left, unchecked: r.unchecked === true };
    },
    setMode(mode) {
      if (typeof mode !== "string" || !mode) return Promise.resolve(fail("Choose a mode."));
      return onSession("mode", { mode });
    },
    setModel(model, effort) {
      if (typeof model !== "string" || !model) return Promise.resolve(fail("Choose a model."));
      return onSession("model", effort ? { model, effort } : { model });
    },
  };

  function attach(id) {
    if (closed || typeof id !== "string" || !id) return;
    if (id === meta.handle && source) return;
    stopStream();
    readSeq++;
    state = initialState({});
    for (const fn of [...stateSubs]) call(fn, state);
    setMeta({ handle: id, reading: null, watching: false, watchOpening: null, watchOver: null, sessionCommands: null, connection: "connecting", note: null, attempt: 0, error: null, notice: null });
    open();
  }

  function detach() {
    stopStream();
    readSeq++;
    state = initialState({});
    for (const fn of [...stateSubs]) call(fn, state);
    setMeta({ handle: null, reading: null, watching: false, watchOpening: null, watchOver: null, sessionCommands: null, connection: "none", note: null, attempt: 0, notice: null });
  }

  const metaApi = {
    subscribe(fn) {
      metaSubs.add(fn);
      call(fn, meta);
      return () => metaSubs.delete(fn);
    },
    get: () => meta,
    attach,
    detach,
    watch,
    async loadCapabilities() {
      const mine = ++capsSeq;
      try {
        const capabilities = await getJson("/api/capabilities");
        if (mine === capsSeq) setMeta({ capabilities });
      } catch (e) {
        if (mine === capsSeq) setMeta({ error: `Could not read what the session can do: ${e.message}` });
      }
    },
    async loadCommands() {
      const handle = meta.handle;
      if (!handle) return;
      try {
        const data = await getJson(`/api/sessions/${enc(handle)}/commands`, { auth: true });
        if (meta.handle === handle && data && Array.isArray(data.commands)) setMeta({ sessionCommands: data.commands.filter((c) => c && typeof c.name === "string") });
      } catch {
        // Not readable: the adapter's list stays in use, and nothing is said.
      }
    },
    async refreshSessions({ quiet = false } = {}) {
      const mine = ++listSeq;
      try {
        const list = await getJson("/api/sessions");
        if (mine !== listSeq) return; // a newer read was asked for: this one, slower, is older
        if (listMissed > 0) commands.lines(); // it was away, and may have been started again
        listMissed = 0;
        if (meta.silent) setMeta({ silent: false });
        // The same list read again is the same array: a subscriber that compares lists draws nothing for it.
        const same = Array.isArray(list) && Array.isArray(meta.sessions) && JSON.stringify(list) === JSON.stringify(meta.sessions);
        if (!same) setMeta({ sessions: list });
        return true;
      } catch (e) {
        if (mine !== listSeq) return;
        if (++listMissed >= 2 && !meta.silent) setMeta({ silent: true }); // once may be chance
        if (!quiet) setMeta({ error: `Could not list the live sessions: ${e.message}` });
      }
    },
    keepSessionsCurrent(everyMs = 2000, { whileHidden = () => false } = {}) {
      clearTimer(listTimer);
      listEvery = Number.isFinite(everyMs) && everyMs > 0 ? everyMs : 2000;
      const due = () => {
        listTimer = setTimer(async () => {
          listTimer = null;
          if (closed || !listEvery) return;
          // A read that hangs is given up waiting for after LIST_WAIT_MS, so the refreshing goes on; if it answers later it is
          // dropped as older than the next one.
          if (!globalThis.document?.hidden || whileHidden()) {
            let give;
            await Promise.race([metaApi.refreshSessions({ quiet: true }), new Promise((r) => (give = setTimer(r, LIST_WAIT_MS)))]);
            clearTimer(give);
          }
          if (!closed && listEvery && listTimer === null) due();
        }, listEvery);
      };
      due();
      return () => {
        listEvery = 0;
        clearTimer(listTimer);
        listTimer = null;
      };
    },
    async refreshPast() {
      if (meta.pastLoading) return;
      setMeta({ pastLoading: true });
      try {
        const list = await getJson("/api/past", { auth: true });
        if (!Array.isArray(list)) throw new Error("the server sent something that is not a list");
        const same = Array.isArray(meta.past) && JSON.stringify(list) === JSON.stringify(meta.past);
        setMeta({ past: same ? meta.past : list, pastLoading: false, pastError: null });
      } catch (e) {
        setMeta({ pastLoading: false, pastError: `Could not list the past sessions: ${e.message}` });
      }
    },
    async readPast(sessionId) {
      if (typeof sessionId !== "string" || !sessionId) return fail("There is no past session to read.");
      const mine = ++readSeq;
      let data;
      try {
        data = await getJson(`/api/past/${enc(sessionId)}`, { auth: true });
        if (!data || !Array.isArray(data.items)) throw new Error("the server sent something that is not a session");
      } catch (e) {
        return mine === readSeq ? fail(`Could not read that past session: ${e.message}`) : { ok: false, error: "Another session was opened instead." };
      }
      if (mine !== readSeq || closed) return { ok: false, error: "Another session was opened instead." };
      stopStream();
      setState(data);
      setMeta({ handle: null, reading: sessionId, watching: false, watchOpening: null, watchOver: null, sessionCommands: null, connection: "past", note: "This is a past session. You are only reading it: nothing here can be sent.", attempt: 0, error: null, notice: null });
      return { ok: true };
    },
    clearError: () => setMeta({ error: null }),
    clearNotice: () => setMeta({ notice: null }),
  };

  // A session on claude.ai (a beta). Not among the commands: it is about the session of the id it is given, and the page says itself what comes of it.
  const claudeAi = {
    async look(id) {
      if (typeof id !== "string" || !id) return refuse("There is no session open.");
      const r = await lookup(`/api/sessions/${enc(id)}/claude-ai`);
      if (!r.ok) return r;
      const { can, why, unread, unreadBeside, agree } = r.body ?? {};
      return { ok: true, can: can === true, why: typeof why === "string" ? why : null, keys: names(r.body?.keys), unread: unread === true, keysBeside: names(r.body?.keysBeside), unreadBeside: unreadBeside === true, agree: Number.isInteger(agree) ? agree : null };
    },
    async connect(id, { agree, keys } = {}) {
      if (typeof id !== "string" || !id) return refuse("There is no session open.");
      const r = await post(`/api/sessions/${enc(id)}/claude-ai`, { on: true, agree, ...(keys ? { keys } : {}) }, { quiet: true });
      if (r.ok) return { ok: true, url: typeof r.url === "string" ? r.url : null };
      return refuse(r.error, { ...(r.status ? { status: r.status } : {}), ...(Array.isArray(r.data?.keys) ? { keys: names(r.data.keys), keysBeside: names(r.data.keysBeside) } : {}) });
    },
    async disconnect(id) {
      if (typeof id !== "string" || !id) return refuse("There is no session open.");
      const r = await post(`/api/sessions/${enc(id)}/claude-ai`, { on: false }, { quiet: true });
      return r.ok ? { ok: true, confirmed: r.confirmed === true } : refuse(r.error, r.status ? { status: r.status } : {});
    },
  };

  return {
    subscribe(fn) {
      stateSubs.add(fn);
      call(fn, state);
      return () => stateSubs.delete(fn);
    },
    getState: () => state,
    commands,
    claudeAi,
    meta: metaApi,
    close() {
      closed = true;
      listEvery = 0;
      clearTimer(listTimer);
      listTimer = null;
      stopStream();
      stateSubs.clear();
      metaSubs.clear();
    },
  };
}
