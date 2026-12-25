// The Claude adapter: the only code that talks to the Claude Code SDK (N17). It turns SDK
// messages into SessionEvents (via claude-map.js) and Undivided's commands into SDK calls.
// Claude Code stays the thing doing the work; this runs no agent loop, tools or prompts of its own.
//
//   const adapter = createAdapter({ query?, env?, connections?, pathToClaudeCodeExecutable?, capabilitiesRetryMs? });
//        `connections` is the store of src/connections.js; without one, every session runs on the Claude login.
//   adapter.capabilities({ connection? }?) -> Promise<{ modes: string[], models: { id, label, efforts }[], commands: { name, description, argumentHint? }[] }>
//        `commands` is the SDK's supportedCommands(), less the commands that stay in the Claude Code CLI (commands.js).
//   adapter.commandsIn(cwd) -> Promise<{ name, description, argumentHint? }[]>   what `/` offers in a session started in that folder, before any
//        session exists (the new-session window): see "A folder's commands" below. Never throws; with no folder, or when Claude Code cannot
//        say, it is capabilities().commands.
//   adapter.open({ cwd, resume?, mode?, model?, effort?, connection? }) -> Session
//        `connection` is the name of one (default: the one in use). It is fixed for the session. Throws ConnectionRefused, in words, when
//        it cannot be used.
//   adapter.inspect({ cwd }) -> Promise<{ ... }>   Claude-only: what is in effect, before any prompt
//   adapter.listSessions({ limit?, offset? }?) -> Promise<[{ sessionId, cwd, title, updatedAt, startedIn }]>   past sessions of
//        every project, newest first: all of them (paged for, up to MAX_PAST), or the `limit` from `offset`
//   adapter.history(sessionId) -> Promise<SessionEvent[]>   a past session, as the events the live mapper would have sent
//   adapter.renameSession(sessionId, title) -> Promise<string>   a session that is not live: the SDK's static function; the title as stored
//   adapter.forkPoint(sessionId, promptId) -> Promise<{ messageId }>   the message just before that prompt (the SDK's cut is inclusive)
//   adapter.checkOptions({ mode?, connection?, cwd? })   throws what open() would throw for them (nothing is opened)
//   adapter.heldElsewhere([{ sessionId, updatedAt? }]) -> Promise<Map<sessionId, { held: true | false | null, status? }>>   whether another
//        process has the session open (E3, below)
//   adapter.forkSession(sessionId, { upToMessageId?, title? }) -> Promise<{ sessionId }>   a new session; the original is untouched
//   Session: events (AsyncIterable<SessionEvent>), sessionId, send(text), interrupt(), close(),
//            answer(requestId, answer), setMode(mode), setModel(model, effort?), stopTask(taskId),
//            claudeAi { check(), connect({ title }), disconnect() },
//            rename(title) -> Promise<string>, rewindFiles(promptId, { dryRun? }) -> Promise<{ canRewind, error?, files, added, removed, skipped }>   (skipped: links a real restore did not follow)
//     stopTask: asks Claude Code's own query.stopTask to stop one background task (an id the session reported).
//            The service checks the id first; this does not look for one. It sends no prompt.
//     claudeAi: this session on claude.ai (claude-ai.js). check() -> { can, why?, keys, unread?, keysBeside?, unreadBeside? } asks Claude Code nothing and
//            starts nothing: `keys` are the names of the saved keys in the transcript, `unread: true` when it could not be looked through; `keysBeside` and
//            `unreadBeside` the same for the rest of what Claude Code kept of the project, which claude.ai can read (transcript-keys.js). connect({ title }) -> { url } (null: no
//            link that can be trusted); throws ActRefused, in words. disconnect() -> { confirmed }; it also stops a connect() that is under way.
//     answer: { allow: true, answers?, choice?, mode? } | { allow: false, message? }; see answers.js.
//     It throws AnswerRefused (and the request stays open) when the answer does not fit the request.
//
// A folder's commands: capabilities() asks with no settings sources, so its `commands` are the built-in ones only; the skills, the custom
// commands and the plugins a folder brings are known to a session started there (Session.commands()). commandsIn(cwd) asks for the same
// before there is a session: a query started as a session in `cwd` is (the same options as open()'s for the folder, the default settings
// sources, the same environment and executable; `persistSession: false`, no hooks and no MCP servers), sent no prompt, asked supportedCommands() and closed. The list is
// offeredCommands() of it, less what the SDK says is terminal-only (its initialization result), as Session.commands() gives it. Each
// query starts a Claude Code process, so: one query at a time per folder, whatever the number of callers; a list is kept `commandsTtlMs`
// (5 minutes), a failure `commandsRetryMs` (10 s); at most `commandsMax` (8) folders are kept, the oldest dropped first.
//
// Past sessions: the SDK lists and reads sessions itself, uncut,
// so Undivided has no transcript reader. listSessions() and history() call the SDK's
// listSessions, getSessionMessages, listSubagents and getSubagentMessages (claude-history.js maps them), and
// nothing else of the SDK's session functions (the acts above are separate, and reached only by their own methods): reading never
// writes to a transcript. A session id that came
// from a client is checked for its shape (session-id.js) before it reaches any of them, and open() checks
// `resume` the same way. A resumed session replays no history into its stream: its state starts from
// history(sessionId) reduced, and the live events follow (the session service does that).
//   `startedIn` is where the session was started, when the listing says. The SDK's listing has no such field,
//   so here it is always null; it is never guessed (the fake adapter fills it in). A client treats null as unknown.
//   The SDK's listSessions returns a limited number (300) when it is given no `limit`, so the whole list is read
//   a page at a time. That is also how one session is found by its id (the session service searches the whole
//   list), so it does not depend on the session being in the first page.
//
// Held elsewhere: Claude Code keeps a small file per running process in
// `<config dir>/sessions/<pid>.json` (the config dir is CLAUDE_CONFIG_DIR of `env`, else ~/.claude). heldElsewhere() reads those files
// and takes THREE keys only: `pid`, `sessionId` and `status` (a plain word such as busy, waiting or idle). Everything else in them
// (folders, names, sockets) is never kept, returned or logged. A file whose process is gone (`process.kill(pid, 0)`; a refusal for lack of
// permission counts as alive) is ignored. At most 500 files of at most 64 KiB are looked at. For each session asked about:
//   - a live registry entry names it: { held: true, status? };
//   - else its transcript was written in the last minute (`updatedAt`, `heldWindowMs` 60 s): { held: true } (the registry may be missing
//     or changed; a process that has just closed also looks like this for a minute);
//   - else { held: false } when the registry could be read and made sense (an empty folder does; files none of which have a pid and a
//     session id do not), else { held: null }: not known. A missing or changed registry is never an error.
// A process "has the session open" does not mean a turn is running: `status` says that, when it says anything. Options for tests:
// `registryDir`, `now`, `isAlive(pid)`, `heldWindowMs`. With `sessions` injected (a test's SDK) and no `registryDir`, the registry is not read: not known.
//
// Session acts: rename, fork and rewind. They are the only calls here that write, and each is a
// call Claude Code makes; Undivided adds no behaviour of its own to them.
//   - Rename: a live session through its own query (Query.renameSession; the SDK writes the title, and says so with a
//     `system/session_title_changed`, which the mapper turns into a `title` event). A session that is not live through the SDK's
//     static renameSession. The SDK can throw after it wrote the title, so after a throw the stored title is read back
//     (getSessionInfo) and that is what is reported. The SDK checks a title thinly, so Undivided checks it first (acts.js).
//   - Fork: forkSession(id, { upToMessageId }) makes a new session; the cut is inclusive, so "before this prompt" is the message
//     just before it (forkPoint). A fork has no checkpoints for the prompts it inherited, so it cannot rewind those.
//   - Rewind: Query.rewindFiles(promptId, { dryRun }). The dry run says which files would change; a real restore says nothing
//     about them, so a caller takes the dry run first. Only a prompt's own id works.
//   - D2a: `enableFileCheckpointing: true` is passed for EVERY session Undivided starts or resumes, because a
//     session that began without it can never rewind: Claude Code answers "File rewinding is not enabled", and it cannot be turned
//     on later. Claude Code then keeps a copy of each file it edits (under ~/.claude/file-history) so a rewind can put it back;
//     that is its own bookkeeping, and Undivided reads or writes none of it.
//   A rewind never sends a prompt: a resumed query that is sent nothing still answers rewindFiles.
//
// Options:
//   sessions  the SDK's session functions: the four readers { listSessions, getSessionMessages, listSubagents, getSubagentMessages }
//          and, for the acts, { renameSession, forkSession, getSessionInfo? }. `query` is injectable too (test/replay-sessions.js holds
//          recorded transcripts in memory and has no writers, so a reader-only double refuses the acts). Default: the real ones.
//   capabilitiesRetryMs  how long a failed capabilities() answer is kept before asking again (30 s).
//   commandsTtlMs, commandsRetryMs, commandsMax  how long a folder's list is kept (5 min), how long a failure is (10 s), how many folders (8).
//   now    the clock (ms) for what is kept, and for heldElsewhere (default Date.now).
//   query  the SDK's `query` function. Default: the real one, imported on first use, so tests
//          that pass their own (see replay-query.js) never load the SDK.
//   env    the environment the Claude Code process gets (default: this process's). ANTHROPIC_API_KEY
//          and ANTHROPIC_AUTH_TOKEN are removed from it: Undivided drives the user's own login.
//
// How a session is run:
// - Options as the CLI would start: the `claude_code` system prompt preset, the default settings
//   sources (the user's CLAUDE.md, rules and hooks apply), partial messages, and replay of user
//   messages (that is how a `prompt` event, and the moment a queued message is read, are known).
// - The agent's task list: `allowedTools` is exactly TaskCreate, TaskGet, TaskList and TaskUpdate,
//   the opt-in that makes Claude Code offer them in the SDK. A tool in `allowedTools` skips canUseTool, so these four
//   are never asked about (they only keep the agent's own list); every other tool still asks as before. Nothing else about
//   the tools or the permissions is set. The list the agent keeps reaches the state through claude-map.js.
// - Status: at the end of each turn (never on a timer) getContextUsage({ detail: "summary" }) is asked once and its
//   totalTokens, maxTokens and percentage are carried as a `context` event; a failure leaves what was known. When a query
//   starts, and after each turn, accountInfo() is asked: its subscriptionType (the plan name) is carried, and a `connection` event
//   { name, words, differs, perUse } says in words what the session runs on (describeReport of src/connections.js). The account's
//   email and organisation are never read into anything.
// - Connections: Claude Code's environment and the settings pinned above every settings file come from src/connections.js, which says
//   what that holds against and what not. The settings go over stdin (`settingsDelivery`), never as an argument of the process.
//   They are worked out again for each Claude Code process. Claude Code reads the person's settings again when they change, so before each
//   message that starts a turn they are looked at here too: when they changed, that process is ended and the message goes to a new one, which
//   resumes the session on the new settings or refuses in words. A message sent while a turn runs goes with the turn, on what it started with.
//   With them go the rules that keep the agent from the files the login and the saved keys are in (private-rules.js).
//   Every saved key is taken out of every event before it leaves this adapter. Text that streams arrives in pieces, and a key can be cut
//   anywhere: the end of a piece that could be the start of one is held back until the next piece, or the end of the block.
// - Links to those files: the session's folders (its own, those of the settings, one the person opened with an answer, and the one a command would
//   run in, a worktree's for example) are looked through for a link that leads there when the session is opened, and again before each command,
//   by a hook of the query's options (private-links.js). While there is one every command is asked about, and the person is told once per link.
//   Without one, a command is asked about only when it could bring one in, or when what runs beside it could. In a folder that has the files in it
//   the rules ask already.
// - A skill, a command, an output style or another file that Claude Code loads from a .claude folder and that is such a link: open() and
//   checkOptions() refuse, in words, and a session that runs is ended with the same words (a `turn_error`) before the model is sent anything more.
//   These two look at the project's own .claude folder and at those above it; the ones further down take a while, so they are gone through before the
//   session's first message, which is then answered with a `turn_error`.
// - Where Claude Code keeps what it remembers (`autoMemoryDirectory`) is pinned to what the person's own settings say, or to nothing: it loads the
//   MEMORY.md from there, whatever that is a link to, and lets commands read that folder, and a project's settings could name one.
// - /compact and /clear go through send() as the slash commands they are. /compact keeps the session id and is marked;
//   /clear starts a new session id, which the mapper announces, and the next query resumes that one.
// - A project's own programs (programs.js): hooks, MCP servers and settings that run commands. open() and checkOptions() throw ProgramsAsked while the
//   folder brings some and nobody has said whether they may start. After a "no" a session has `settingSources: ["user"]`, so nothing of the project's
//   is loaded. An answer that is changed counts from the next message, for which Claude Code is started again.
// - claude.ai: nothing connects a session but claudeAi.connect(), which is called for a person's press only. `remoteControlAtStartup: false` is pinned
//   for every session (the Claude Code of today heeds that setting in a terminal only; a later one may not), and SendUserFile is asked about
//   (private-rules.js). A new process is never connected: the event `claude_ai` says "off" at the end of each. /clear sent here disconnects first,
//   or the next conversation would go up under the same session; when that is not confirmed, it is not sent. While connected: a message that was
//   not sent here has `sentFrom` ("claude.ai" or "session"), known by the uuid that each message sent here is given (a command gets none, as Claude
//   Code would repeat it as a second row); a request that went away without an answer from here is `request_closed` with `allowed: null`, and the
//   result of its call then says what a person answered there (`answeredAt: "claude.ai"`, `allowed`), when one did. An answer from there can be a lasting
//   one: the folders it may have opened are looked through for links like those of an answer from here, and a mode it set is a `session` with `setFrom`.
// - Never a bypass mode (N4): `bypassPermissions` is refused in open() and setMode(), and
//   `allowDangerouslySkipPermissions` is never set. The person's own settings can name it as the mode to start in, and Claude Code takes that also from an
//   app: so it is switched off in the pinned settings (`disableBypassPermissionsMode`), and they are told (BYPASS_WORDS). `auto` is not offered either: untested.
// - Approvals: a tool call the settings do not already decide reaches `canUseTool`. That emits a
//   `request`; the call waits for `answer()`. Nothing is ever allowed without an answer.
//   Questions and plan approvals arrive as requests of type "question" (with `questions`) and
//   "plan" (with `plan`). The SDK's permission suggestions are shown as plain words
//   (`suggestions: [{ kind, label, destination, where }]`); the SDK's own objects stay in here, and
//   exactly one is echoed back, when the answer names it by `choice`. Never otherwise.
// - `send()` while a turn runs emits `queued {text, queueId}`; the SDK reads the message at its next
//   step and replays it, which is the `prompt` event, carrying the same `queueId` (null for a message
//   that was not queued). One `turn_end` covers both messages. A queued message that will never be
//   read (the SDK stream died, or the session closed) gets `unqueued {text, queueId, reason}`.
// - If the SDK's iterator throws (it did after an interrupt, when the input was closed), the
//   adapter emits `turn_error` and the session stays open: the next `send()` starts a new
//   query that resumes the same session. A `turn_error` ends the turn; no `turn_end` follows it
//   unless one was already sent.
// - Mode and model: tracked from the stream (`system/init`, `system/status`, assistant messages) and
//   from what Undivided set. Effort cannot be read back, so it is what Undivided last set (or null).
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createChannel } from "./channel.js";
import { createMapper } from "./claude-map.js";
import { describeSuggestions, normalizeQuestions, resolveAnswer } from "./answers.js";
import { historyEvents, isTypedPrompt } from "./claude-history.js";
import { assertSessionId, isSessionId } from "./session-id.js";
import { checkImages, describeImages, imageBlocks } from "./images.js";
import { checkCommand, cliOnlyNames, offeredCommands, slashName, terminalCommandsOf } from "./commands.js";
import { ActRefused, checkTitle, rewindAnswer } from "./acts.js";
import { childEnv, ConnectionRefused, connectionRefusal, describeChosen, describeReport, createKeyStream, HEADERS_WORDS, pinnedSettings, readProjectSettings, readUserSettings, redact, workingTrees } from "../connections.js";
import { BYPASS_WORDS, claudeFolder, HOME_WORDS, holdsPrivate, limitRules, privatePlaces, privateRules, sessionFolders } from "./private-rules.js";
import { createClaudeAi, refusalHere, WORDS } from "./claude-ai.js";
import { createPrograms, LATER_WORDS, NO_PROMPT, NO_WORDS } from "./programs.js";
import { keysBeside, keysInTranscript } from "./transcript-keys.js";
import { createLinkGuard, createWaiting, LINK_NOTICE, loadedWords, openedByRules, openedFolders, PARTLY_WORDS, sessionHooks, touched } from "./private-links.js";

// Every mode Claude Code has but the bypass one (N4): `auto` lets its classifier decide and still asks when unsure; `dontAsk` denies
// what is not already allowed.
const MODES = ["default", "acceptEdits", "plan", "auto", "dontAsk"];
const LOGIN_ONLY = { name: "Claude login", kind: "login" };
const TASK_TOOLS = ["TaskCreate", "TaskGet", "TaskList", "TaskUpdate"]; // the agent's own task list; see "How a session is run"
const DELTAS = new Set(["text_delta", "thinking_delta"]);
const ENDS_TEXT = new Set(["prompt", "sending", "turn_end", "turn_error", "cleared"]); // what closes text that was still arriving (state.js)
const PROMPT_KIND = { AskUserQuestion: "question", ExitPlanMode: "plan" };

function checkMode(mode) {
  if (/bypass/i.test(String(mode))) throw new Error("Undivided never starts or switches a session into bypass mode");
  if (!MODES.includes(mode)) throw new Error(`unsupported mode: ${mode}`);
}

const TITLE_MAX = 100;
const PAGE = 250; // sessions asked of the SDK at a time (below the 300 it returns when given no limit)
const MAX_PAST = 10_000; // the most sessions listSessions() reads in all

/** One line, at most TITLE_MAX characters. */
function oneLine(text) {
  const s = String(text ?? "").replace(/\s+/g, " ").trim();
  if (!s) return "(no title)";
  return s.length <= TITLE_MAX ? s : `${s.slice(0, TITLE_MAX - 1).trimEnd()}…`;
}

/** The SDK's listing entry as Undivided's past-session entry; null for one that is not usable. */
function pastEntry(e) {
  if (!e || !isSessionId(e.sessionId)) return null;
  const ms = typeof e.lastModified === "number" ? e.lastModified : Date.parse(e.lastModified ?? e.createdAt ?? "");
  const named = typeof e.customTitle === "string" && e.customTitle.trim() ? e.customTitle.trim() : null;
  return {
    sessionId: e.sessionId,
    cwd: typeof e.cwd === "string" && e.cwd ? e.cwd : null,
    title: oneLine(named || e.summary || e.firstPrompt),
    ...(named ? { customTitle: named } : {}), // only a session that was named (a rename, or the SDK's own title of a fork)
    updatedAt: Number.isFinite(ms) ? new Date(ms).toISOString() : null,
    startedIn: null, // the SDK's listing does not say
  };
}

const MAX_REGISTRY_FILES = 500;
const MAX_REGISTRY_BYTES = 64 * 1024;
const HELD_WINDOW_MS = 60_000;
const STOP_MS = 500; // how long a process that must send nothing more has to write down its conversation (stop())
const END_MS = 5000; // how long a process that was ended is waited for before the next one starts
const STATUS = /^[a-z_-]{1,20}$/;

/** A process id is running (a process we may not signal still is). */
function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === "EPERM";
  }
}

/**
 * For a Claude Code that is only asked something, in no session: by itself it would send a prompt that the folder has on a schedule
 * (.claude/scheduled_tasks.json), with nobody asked. So that is off, also above what a project can set, and it has no tools. /loop goes with it, and a session has that.
 */
const STILL = { CLAUDE_CODE_DISABLE_CRON: "1" };
const LOOP = { name: "loop", description: "Run a prompt or slash command on a recurring interval (e.g. /loop 5m /foo). Omit the interval to let the model self-pace.", argumentHint: "[interval] [prompt]" };
const withLoop = (list, env) => (!list.length || list.some((c) => c.name === LOOP.name) || env?.CLAUDE_CODE_DISABLE_CRON ? list : [...list, { ...LOOP }]);

export function createAdapter({ query, sessions, env = process.env, connections = null, programs = createPrograms({ env }), pathToClaudeCodeExecutable, capabilitiesRetryMs = 30_000, commandsTtlMs = 5 * 60_000, commandsRetryMs = 10_000, commandsMax = 8, registryDir, now = Date.now, isAlive = pidAlive, heldWindowMs = HELD_WINDOW_MS } = {}) {
  let sdk = null;
  const loadSdk = () => (sdk ??= import("@anthropic-ai/claude-agent-sdk"));
  const getQuery = async () => query ?? (await loadSdk()).query;
  // The four readers, and only those: nothing of the SDK that renames, tags, forks or deletes a session.
  const getReaders = async () => {
    const src = sessions ?? (await loadSdk());
    const readers = {};
    for (const name of ["listSessions", "getSessionMessages", "listSubagents", "getSubagentMessages"]) {
      if (typeof src?.[name] !== "function") throw new Error(`this SDK cannot read past sessions (no ${name})`);
      readers[name] = (...args) => src[name](...args);
    }
    return readers;
  };

  // The SDK's writers, found when an act needs them (never for reading): rename and fork, and getSessionInfo to read a title back.
  const getActs = async () => {
    const src = sessions ?? (await loadSdk());
    for (const name of ["renameSession", "forkSession"]) if (typeof src?.[name] !== "function") throw new Error(`this SDK cannot do that (no ${name})`);
    return {
      renameSession: (...a) => src.renameSession(...a),
      forkSession: (...a) => src.forkSession(...a),
      getSessionInfo: typeof src.getSessionInfo === "function" ? (...a) => src.getSessionInfo(...a) : null,
    };
  };

  /** The title the SDK has stored for a session, or null when it cannot be read. */
  async function storedTitle(acts, sessionId) {
    try {
      const info = acts.getSessionInfo ? await acts.getSessionInfo(sessionId) : null;
      return typeof info?.customTitle === "string" ? info.customTitle : null;
    } catch {
      return null;
    }
  }

  /**
   * Claude Code's registry of running processes: { known, byId: Map(sessionId -> status | null) }. Only pid, sessionId and status are
   * taken from a file, and only for a process that is alive. `known` is false when the folder cannot be read, has files none of
   * which look as expected, or could not be looked at whole: more than MAX_REGISTRY_FILES files, a file over MAX_REGISTRY_BYTES, or a
   * file that did not read or parse (it may be being written). A process found in what was read is held either way.
   */
  async function readRegistry() {
    if (registryDir === undefined && sessions) return { known: false, byId: new Map() }; // an injected SDK is a test's: no real processes to ask
    const dir = registryDir ?? path.join(env?.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude"), "sessions");
    let names;
    try {
      names = (await fs.promises.readdir(dir)).filter((n) => n.endsWith(".json"));
    } catch {
      return { known: false, byId: new Map() };
    }
    let complete = names.length <= MAX_REGISTRY_FILES;
    names = names.slice(0, MAX_REGISTRY_FILES);
    const byId = new Map();
    let recognised = 0;
    for (const name of names) {
      try {
        const file = path.join(dir, name);
        const st = await fs.promises.stat(file);
        if (!st.isFile()) continue;
        if (st.size > MAX_REGISTRY_BYTES) {
          complete = false;
          continue;
        }
        const raw = JSON.parse(await fs.promises.readFile(file, "utf8"));
        if (!raw || typeof raw !== "object" || !Number.isInteger(raw.pid) || raw.pid <= 0 || !isSessionId(raw.sessionId)) continue;
        recognised++;
        if (!isAlive(raw.pid)) continue;
        const status = typeof raw.status === "string" && STATUS.test(raw.status) ? raw.status : null;
        if (!byId.has(raw.sessionId) || (status && !byId.get(raw.sessionId))) byId.set(raw.sessionId, status);
      } catch (err) {
        if (err?.code !== "ENOENT") complete = false; // a file that went away is a process that ended; one that did not read or parse may be half-written
      }
    }
    return { known: complete && (names.length === 0 || recognised > 0), byId };
  }

  const withoutKeys = (value) => (connections ? connections.redact(value) : value);

  /**
   * What a query on a connection starts with: { connection, user, env, of, private, starts, options }. `options` are the environment and the pinned
   * settings, `of` is what private-rules.js is asked with, and `private` whether the session's folders have the private files in them.
   * `starts` is what programs.js says of the project's own programs; with "no" nothing of the project's is loaded.
   * Throws ConnectionRefused when the connection cannot be used, or when a credential would go where it does not belong, and ProgramsAsked when the
   * project brings programs of its own and nobody has said whether they may start.
   */
  const connect = (name, cwd, how) => connectTo(connections ? connections.resolve(name) : LOGIN_ONLY, cwd, how);

  /** The same for a connection that is already known, on the person's settings as they are now. `cwd`: the folder, when it is for one. `unasked`: what the project would start is held back by the caller, so nobody has to have been asked. */
  function connectTo(connection, cwd, { unasked = false } = {}) {
    const user = readUserSettings(env);
    const project = cwd ? readProjectSettings(cwd) : [];
    const no = connectionRefusal(env, connection, user, project);
    if (no) throw new ConnectionRefused(no, "login");
    const child = childEnv(env, connection, { variables: connections?.variables() ?? [], user });
    const of = { env, cwd, connection, user, folders: foldersOf(user, project), file: connections?.file };
    const loaded = cwd && loadedWords(loadsOf(of, sessionFolders(of)));
    if (loaded) throw new ConnectionRefused(loaded, "link");
    const starts = !cwd ? "none" : unasked ? programs.look(cwd).state : programs.check(cwd); // last: what a folder would start is not asked about where no session can run anyway
    const own = privateRules(of);
    const limits = limitRules(starts === "no" ? project : [], env); // the project's settings are not loaded then: what they hold back is said here
    const rules = { deny: [...own.deny, ...limits.deny], ask: [...own.ask, ...limits.ask] };
    const offline = starts === "no" && project.some((s) => s.offline); // it forbids claude.ai, and its settings are not loaded
    const settings = { ...pinnedSettings(env, connection, user), autoMemoryDirectory: user.memory ?? "", permissions: { ...rules, disableBypassPermissionsMode: "disable" }, remoteControlAtStartup: false, ...(offline ? { disableRemoteControl: true } : {}) };
    return { connection, user, env: child, of, private: holdsPrivate(of), starts, offline, options: { env: child, settings, settingsDelivery: "initialize", ...(starts === "no" ? { settingSources: ["user"] } : {}) } };
  }

  /** The folders that settings add to a session's own. The memory's is the person's alone: a project's does not count. */
  const foldersOf = (user, project) => [...[user, ...project].flatMap((s) => s.folders ?? []), ...(user.memory ? [user.memory] : [])];

  /** What private-links.js is asked with about what Claude Code loads from .claude folders: those of these folders, and of the repository's first working tree. */
  const loadsOf = (of, folders) => {
    const { top, first } = workingTrees(of.cwd);
    return { folders: [...folders, ...(first ? [path.join(first, path.relative(top, path.resolve(of.cwd)))] : [])], places: privatePlaces(of), skip: claudeFolder(env) };
  };

  // One query at a time answers every caller of a connection; a success is kept, a failure is kept for a short time
  // (a page can ask for this at will, and each fresh query starts a Claude Code process).
  const caps = new Map(); // the connection's name -> { of, cache: { value, until } | null, asking: Promise | null } (until: Infinity for a success)
  const CAPS_MAX = 20;

  async function askCapabilities(connected) {
    try {
      const fn = await getQuery();
      const input = createChannel();
      // Isolation (no settings sources, nothing saved): this only asks the SDK what it supports.
      const q = fn({ prompt: input, options: { env: { ...connected.env, ...STILL }, settings: { env: STILL }, tools: [], settingSources: [], persistSession: false, ...(pathToClaudeCodeExecutable ? { pathToClaudeCodeExecutable } : {}) } });
      try {
        const list = await q.supportedModels();
        const models = list.map((m) => ({ id: m.value, label: m.displayName ?? m.value, efforts: m.supportedEffortLevels ?? [] }));
        // Without settings sources this is the built-in list; a session's own (commands()) has the project's too.
        const commands = await Promise.resolve(q.supportedCommands?.()).then((rows) => withLoop(offeredCommands(rows), connected.env), () => []);
        return { value: { modes: [...MODES], models, commands }, until: Infinity };
      } finally {
        input.end();
        q.close();
      }
    } catch {
      return { value: { modes: [...MODES], models: [], commands: [] }, until: Date.now() + capabilitiesRetryMs };
    }
  }

  // The options a session's query starts with, as far as they are about the folder and not about a turn: the folder, the system
  // prompt, the task tools, the environment and the executable. The settings sources are left to the SDK's default (the user's and
  // the project's), which is what makes a project's own skills and commands known. open() adds what is for a turn to these.
  function startOptions(cwd, connected) {
    const o = { cwd, systemPrompt: { type: "preset", preset: "claude_code", ...(connected.starts === "no" ? { append: NO_PROMPT } : {}) }, allowedTools: [...TASK_TOOLS], ...connected.options };
    if (pathToClaudeCodeExecutable) o.pathToClaudeCodeExecutable = pathToClaudeCodeExecutable;
    return o;
  }

  // A folder's commands (see "A folder's commands" above): a list or a failure per folder, the oldest dropped past commandsMax.
  const folderCache = new Map(); // the answer about its programs and cwd -> { value: Command[] | null, until }  (null: it failed)
  const folderInFlight = new Map(); // cwd -> Promise<{ value, until }>

  async function askFolder(cwd) {
    const connected = connect(undefined, cwd, { unasked: true }); // nothing of the project's is started here, whatever was answered
    const fn = await getQuery();
    const input = createChannel(); // nothing is ever sent to it, and nothing is saved
    // Nobody has started a session in this folder: its hooks are not run and its MCP servers are not connected to, only its commands are read.
    const settings = { ...connected.options.settings, env: { ...connected.options.settings.env, ...STILL }, disableAllHooks: true };
    const options = startOptions(cwd, connected);
    const q = fn({ prompt: input, options: { ...options, env: { ...options.env, ...STILL }, tools: [], settings, strictMcpConfig: true, persistSession: false } });
    try {
      if (typeof q.supportedCommands !== "function") throw new Error("Claude Code did not answer");
      const rows = await q.supportedCommands();
      const init = await Promise.resolve(q.initializationResult?.()).catch(() => null);
      return withLoop(offeredCommands(rows, terminalCommandsOf(init)), connected.env);
    } finally {
      input.end();
      q.close();
    }
  }

  /** The SDK's listing as Undivided's entries, newest first: one page of `limit` from `offset`, or all (paged for). */
  async function listPast({ limit, offset = 0 } = {}) {
    const readers = await getReaders();
    const time = (e) => (e.updatedAt ? Date.parse(e.updatedAt) : -Infinity);
    const newestFirst = (list) => list.sort((a, b) => time(b) - time(a));
    if (limit !== undefined) return newestFirst((await readers.listSessions({ limit, offset })).map(pastEntry).filter(Boolean));
    const seen = new Set();
    const list = [];
    for (let at = 0; list.length < MAX_PAST; ) {
      const page = await readers.listSessions({ limit: PAGE, offset: at });
      if (!Array.isArray(page) || !page.length) break;
      const before = seen.size;
      for (const e of page) {
        const entry = pastEntry(e);
        if (entry && !seen.has(entry.sessionId)) {
          seen.add(entry.sessionId);
          list.push(entry);
        }
      }
      at += page.length;
      if (seen.size === before && page.every((e) => seen.has(e?.sessionId))) break; // nothing new: the SDK ignores `offset`
    }
    return newestFirst(list);
  }

  async function capabilities({ connection } = {}) {
    let connected;
    try {
      connected = connect(connection);
    } catch (e) {
      if (!(e instanceof ConnectionRefused)) throw e;
      return { modes: [...MODES], models: [], commands: [] }; // a session on it is refused in words; there is nothing to ask here
    }
    const of = JSON.stringify(connected.connection); // the same name with another key or address is another connection
    let entry = caps.get(connected.connection.name);
    if (entry?.of !== of) {
      entry = { of, cache: null, asking: null };
      caps.set(connected.connection.name, entry);
      while (caps.size > CAPS_MAX) caps.delete(caps.keys().next().value);
    }
    if (entry.cache && entry.cache.until > Date.now()) return entry.cache.value;
    entry.asking ??= askCapabilities(connected)
      .then((r) => (entry.cache = r))
      .finally(() => (entry.asking = null));
    return (await entry.asking).value;
  }

  return {
    /** What a project starts by itself, and what the person answered (programs.js). */
    programs,

    /** Whether another process has each session open (see "Held elsewhere" above). Never throws. */
    async heldElsewhere(entries = []) {
      const out = new Map();
      let registry;
      try {
        registry = await readRegistry();
      } catch {
        registry = { known: false, byId: new Map() };
      }
      const t = now();
      for (const e of entries) {
        const id = e?.sessionId;
        if (!isSessionId(id)) continue;
        if (registry.byId.has(id)) {
          const status = registry.byId.get(id);
          out.set(id, { held: true, ...(status ? { status } : {}) });
          continue;
        }
        const written = typeof e.updatedAt === "number" ? e.updatedAt : Date.parse(e.updatedAt ?? "");
        if (Number.isFinite(written) && t - written < heldWindowMs) out.set(id, { held: true });
        else out.set(id, { held: registry.known ? false : null });
      }
      return out;
    },

    capabilities,

    /** What `/` offers in a session started in `cwd` (see "A folder's commands" above). Never throws. */
    async commandsIn(cwd) {
      if (typeof cwd !== "string" || !cwd) return (await capabilities()).commands;
      const of = `${programs.look(cwd).state} ${cwd}`; // another answer about the project's programs is another list
      let found = folderCache.get(of);
      if (!found || found.until <= now()) {
        let asking = folderInFlight.get(of);
        if (!asking) {
          asking = askFolder(cwd)
            .then((value) => ({ value, until: now() + commandsTtlMs }), () => ({ value: null, until: now() + commandsRetryMs }))
            .then((r) => {
              folderCache.delete(of);
              folderCache.set(of, r);
              while (folderCache.size > commandsMax) folderCache.delete(folderCache.keys().next().value);
              return r;
            })
            .finally(() => folderInFlight.delete(of));
          folderInFlight.set(of, asking);
        }
        found = await asking;
      }
      return found.value ? found.value.map((c) => ({ ...c })) : (await capabilities()).commands;
    },

    /** What is in effect before any prompt: login, versions, settings sources, hooks, MCP servers. */
    async inspect({ cwd }) {
      const mod = query ? null : await loadSdk();
      const fn = query ?? mod.query;
      const input = createChannel();
      const q = fn({ prompt: input, options: { cwd, ...connect(undefined, cwd).options, systemPrompt: { type: "preset", preset: "claude_code" }, ...(pathToClaudeCodeExecutable ? { pathToClaudeCodeExecutable } : {}) } });
      try {
        const init = await q.initializationResult();
        const account = (await q.accountInfo?.()) ?? init.account ?? {};
        const mcp = (await q.mcpServerStatus?.()) ?? [];
        let settings = null;
        let settingsError = null;
        if (!mod?.resolveSettings) settingsError = query ? "a custom query was given" : "the SDK has no resolveSettings";
        else try {
          const r = await mod.resolveSettings({ cwd });
          const hooks = r.effective?.hooks ?? {};
          settings = {
            sources: r.sources.map((s) => ({ source: s.source, path: s.path ?? null })),
            hookEvents: Object.keys(hooks),
            hookCount: Object.values(hooks).reduce((n, list) => n + (Array.isArray(list) ? list.length : 0), 0),
            permissionRules: ["allow", "ask", "deny"].map((k) => `${k}:${r.effective?.permissions?.[k]?.length ?? 0}`).join(" "),
          };
        } catch (err) {
          settingsError = String(err?.message ?? err);
        }
        return { account, claudeCodeVersion: init.claude_code_version ?? null, mcpServers: mcp.map((s) => ({ name: s.name, status: s.status })), settings, settingsError, models: init.models ?? [] };
      } finally {
        input.end();
        q.close();
      }
    },

    /**
     * Past sessions of every project, newest first. Reads only. Without `limit`: all of them, a page at a time
     * (the SDK itself stops at 300), up to MAX_PAST. With `limit`: that many from `offset`.
     */
    listSessions: async (page) => withoutKeys(await listPast(page)),

    /** One past session as SessionEvents (what the live mapper would have sent for it). Reads only. */
    async history(sessionId) {
      assertSessionId(sessionId);
      const list = await historyEvents({ sessionId, sdk: await getReaders() });
      return withoutKeys(list);
    },

    /**
     * Renames a session that is not live (the SDK's static function). The title is checked first. Resolves to the title as stored:
     * the SDK can throw after it wrote it, so after a throw the stored title is read back, and only a title that is not the one asked for is an error.
     */
    async renameSession(sessionId, title) {
      assertSessionId(sessionId);
      const clean = checkTitle(title);
      const acts = await getActs();
      try {
        await acts.renameSession(sessionId, clean);
      } catch (err) {
        if ((await storedTitle(acts, sessionId)) !== clean) throw err;
      }
      return clean;
    },

    /**
     * The message to cut a fork at so that it holds everything before `promptId`: the message just before that prompt (the SDK's cut
     * is inclusive). Refused (ActRefused) when the id is not a prompt of the session, when it is the first one (nothing is before it),
     * and when the message before it is a tool call that has no result yet (what a cut there does is not known).
     */
    async forkPoint(sessionId, promptId) {
      assertSessionId(sessionId);
      const readers = await getReaders();
      const list = await readers.getSessionMessages(sessionId);
      const messages = Array.isArray(list) ? list : [];
      const at = typeof promptId === "string" && promptId ? messages.findIndex((m) => m?.uuid === promptId && isTypedPrompt(m)) : -1;
      if (at < 0) throw new ActRefused("That is not a prompt of this session.", "no_such_prompt");
      if (at === 0) throw new ActRefused("There is nothing before the first prompt to fork at.", "first_prompt");
      const before = messages[at - 1];
      if (typeof before?.uuid !== "string") throw new ActRefused("The message before that prompt has no id, so the conversation cannot be cut there.", "no_message_id");
      if (before.type === "assistant" && Array.isArray(before.message?.content) && before.message.content.some((b) => b?.type === "tool_use")) {
        throw new ActRefused("That prompt came while a tool call had no result yet, so the conversation cannot be cut cleanly before it.", "tool_call");
      }
      return { messageId: before.uuid };
    },

    /** A new session from `sessionId` (up to and including `upToMessageId`, when given). The original is not touched. */
    async forkSession(sessionId, { upToMessageId, title } = {}) {
      assertSessionId(sessionId);
      const clean = title === undefined ? undefined : checkTitle(title); // a title is checked as a rename's is, before the SDK is asked
      const acts = await getActs();
      const out = await acts.forkSession(sessionId, { ...(upToMessageId ? { upToMessageId } : {}), ...(clean ? { title: clean } : {}) });
      if (!isSessionId(out?.sessionId)) throw new Error("the SDK did not say which session the fork is");
      return { sessionId: out.sessionId };
    },

    /** Throws what open() would throw for these options (a mode Undivided does not allow), without opening anything. */
    checkOptions({ mode, connection, cwd } = {}) {
      if (mode != null) checkMode(mode);
      connect(connection, cwd);
    },

    open(opts = {}) {
      const { cwd, resume = null } = opts;
      if (!cwd) throw new Error("open() needs a cwd");
      if (resume !== null) assertSessionId(resume);
      if (opts.mode != null) checkMode(opts.mode); // no mode given: the user's own default applies
      let connected = connect(opts.connection, cwd); // the session keeps this connection, whatever is chosen, changed or removed later; see ensure() for the rest
      const secrets = [connected.connection.key];
      const without = (e) => redact(withoutKeys(e), secrets);

      const channel = createChannel();
      // Text that is still arriving: kind and agent -> { keys, last }. What is held back of it goes out before whatever ends it; the whole
      // block (`text`, `thinking`) says it all again, so nothing has to.
      const arriving = new Map();
      const letGo = (which = () => true) => {
        for (const [name, a] of [...arriving]) {
          if (!which(a.last)) continue;
          arriving.delete(name);
          const rest = a.keys.end();
          if (rest) channel.push(without({ ...a.last, text: rest }));
        }
      };
      const events = {
        push(e) {
          const agentId = e.agentId ?? null;
          if (DELTAS.has(e.kind)) {
            const name = `${e.kind} ${agentId}`;
            const a = arriving.get(name) ?? { keys: connections?.keyStream ? connections.keyStream(secrets) : createKeyStream(() => secrets) };
            arriving.set(name, { ...a, last: e });
            const text = a.keys.push(e.text);
            if (text) channel.push(without({ ...e, text }));
            return;
          }
          if (e.kind === "text" || e.kind === "thinking") arriving.delete(`${e.kind}_delta ${agentId}`);
          else if (ENDS_TEXT.has(e.kind)) letGo((last) => (last.agentId ?? null) === agentId || e.kind !== "prompt");
          channel.push(without(e));
        },
        end() {
          letGo();
          channel.end();
        },
      };
      const initialId = resume ?? randomUUID();
      const mapper = createMapper({ sessionId: initialId, cwd, tasks: opts.tasks });
      mapper.state.mode = opts.mode ?? null;
      mapper.state.model = opts.model ?? null;
      mapper.state.effort = opts.effort ?? null;
      const push = (list) => {
        for (const e of list) events.push(e);
      };

      let closed = false;
      let busy = false; // a turn is running (from send() until its result)
      const sent = []; // messages sent and not yet read by the SDK, in order: { text, queueId, sendId? } (queueId null if sent while idle; sendId when it was said at once)
      let queueSeq = 0;
      let sendSeq = 0;
      const pending = new Map(); // requestId -> { input, resolve }
      let saidPlan = null; // the plan and the connection's words, as last said
      let saidReport = null;
      let cur = null; // { input, q, ready }: the running SDK query, if any
      let ending = null; // a process that stop() is ending
      let rowsSeen = []; // the SDK's last list of commands, for the aliases of the blocked ones
      let terminalOnly = []; // what the SDK's init says is terminal-only (`terminal_slash_commands`)
      const resetNames = new Set(["clear", "reset", "new"]); // the names a /clear can be typed under: these, and the aliases the SDK reports
      let blocked = cliOnlyNames(); // the names that stay in the CLI: the list, the aliases the SDK reported, and its terminal-only commands

      push(mapper.note({}));
      if (connections) push([mapper.event("connection", describeChosen(connected.connection))]);
      if (connected.private) push([mapper.event("notice", { message: HOME_WORDS })]);
      if (connected.starts === "no") push([mapper.event("notice", { message: NO_WORDS })]);
      if (connected.user.bypass && opts.mode == null) push([mapper.event("notice", { message: BYPASS_WORDS })]);
      if (connected.user.addsHeaders && ["login", "cloud"].includes(connected.connection.kind)) push([mapper.event("notice", { message: HEADERS_WORDS })]);

      const mine = new Set(); // the uuids of the messages sent here
      const askedAway = new Set(); // calls whose request went away while the session was connected: their result says what was answered
      const saidHere = new Map(); // calls whose request was answered here while it was connected -> whether it was allowed: Claude Code may have taken an answer from there first
      let lastMode = opts.mode ?? null; // as last said
      let modeHere = null; // the mode that was asked for here, until Claude Code has said it
      let stoppedHere = false; // interrupt() was called for the turn that runs
      let theirs = null; // the uuid of a message or a command of claude.ai's that Claude Code is at
      let ran = null; // the same, of a command whose output has come: the row that repeats what was typed says nothing new
      let held = null; // the messages that wait for a /clear, which waits until the session is disconnected
      const claudeAi = createClaudeAi({
        start: () => ensure().ready,
        running: () => cur?.q ?? null,
        emit: (fields) => push([mapper.event("claude_ai", fields)]),
        say: (message) => push([mapper.event("notice", { message })]),
        redact: without,
        folder: path.basename(cwd),
        refuse(q) {
          try {
            const { connection, user, of, offline } = connectTo(connected.connection, cwd); // as things are now
            return refusalHere({ connection, env, user, offline, private: holdsPrivate({ ...of, folders: [...of.folders, ...letIn()] }), query: q });
          } catch (e) {
            return e?.code === "programs" ? LATER_WORDS : e.message;
          }
        },
      });

      const guard = createLinkGuard();
      const waiting = createWaiting();
      const opened = new Set(); // folders the person let the session into with an answer
      const perhaps = new Map(); // a call -> the folders that an answer to it on claude.ai may have let the session into
      const letIn = () => [...opened, ...[...perhaps.values()].flat()];
      /**
       * An answer given on claude.ai can be a lasting one, and Claude Code does not say so. It takes only what it offered there itself
       * (test/claude-ai-proof.test.js), so all of that counts, before the next command is judged, until the call's result says that it was refused.
       */
      const mayOpen = (call, suggestions) => {
        if (!claudeAi.on && !claudeAi.ever) return;
        const folders = openedFolders(Array.isArray(suggestions) ? suggestions : [], env);
        if (folders.length) perhaps.set(call, folders);
      };
      const saidLinks = new Set();
      /** Where a command could go from, as things are now (settings are read again: Claude Code does so too), and what it must not reach. */
      const reach = (at) => {
        const settings = [readUserSettings(env), ...readProjectSettings(cwd)];
        const roots = [...new Set([...sessionFolders({ env, cwd, folders: foldersOf(settings[0], settings.slice(1)) }), ...(at ? [at] : [])])];
        const rules = openedByRules(settings.flatMap((s) => s.opens ?? []), env);
        return { roots, opened: [...new Set([...letIn(), ...rules])].filter((d) => !roots.includes(d)), places: privatePlaces(connected.of) };
      };
      const sayLink = (words) => {
        if (closed || saidLinks.has(words)) return;
        saidLinks.add(words);
        push([mapper.event("notice", { message: `${words} ${LINK_NOTICE}` })]);
      };
      const judge = async ({ command, cwd: at, callId, agentId }) => {
        if (connected.private) return null; // the rules ask about every command
        const together = await waiting.command({ callId, agentId, command, cwd: at ?? cwd });
        const { reason, found } = await guard.judge({ ...reach(at), command, cwd: at ?? cwd });
        if (found) sayLink(reason);
        return reason ?? together;
      };
      if (!connected.private) judge({ command: "" }).catch(() => {}); // told before the first command, when there is a link already

      /**
       * Why this session may not run (any more), for what Claude Code would load as instructions, or null. `input`: a hook's, when one asks. Before a tool
       * nothing can have come to be that is not looked at after it, so then not every folder in the project is gone through.
       */
      let saidPartly = false;
      async function mayNotLoad(input = {}) {
        const trees = connected.private || input.hook_event_name === "PreToolUse" ? [] : [...new Set([cwd, input.cwd ?? cwd])];
        const { words, whole } = await guard.loaded({ trees, ...loadsOf(connected.of, [...reach(input.cwd).roots, ...touched({ cwd, ...input }, env.HOME || env.USERPROFILE)]) });
        if (!whole && !words && !saidPartly && !closed) {
          saidPartly = true;
          push([mapper.event("notice", { message: PARTLY_WORDS })]);
        }
        return words;
      }

      /**
       * Ends a Claude Code process when what it would load as instructions has come to lead to a private file. It waits for the hook that this is asked
       * by, and before each request to the model there is one: so none is answered any more, and nothing more is sent. It has a moment to write down
       * the conversation, and is then ended at once: close() would leave it two seconds, and it takes a hook without an answer for a refusal and goes on.
       */
      async function stop(c, input) {
        if (c.stopping) return c.stopping;
        const words = await mayNotLoad(input);
        return words ? endFor(c, words) : false;
      }
      if (!connected.private) mayNotLoad().catch(() => {}); // so that the first message does not wait for a large folder
      function endFor(c, words) {
        if (c.stopping) return c.stopping;
        ending = c.stopping = new Promise((r) => setTimeout(r, STOP_MS)).then(() => {
          try { if (c.pid) process.kill(c.pid, "SIGKILL"); } catch { /* it has gone already */ }
          try { c.q?.close(); } catch { /* the same */ }
          return true;
        });
        endRun(c, new ConnectionRefused(words, "link"));
        c.replaced = true;
        return c.stopping;
      }

      function buildOptions(c) {
        const o = {
          ...startOptions(cwd, connected),
          hooks: sessionHooks({ judge, waiting, stop: (input) => stop(c, input) }),
          includePartialMessages: true,
          extraArgs: { "replay-user-messages": null },
          canUseTool,
          enableFileCheckpointing: true, // D2a: a session without it can never rewind (see "Session acts" above)
        };
        if (mapper.state.mode) o.permissionMode = mapper.state.mode;
        if (mapper.state.model) o.model = mapper.state.model;
        if (mapper.state.effort) o.effort = mapper.state.effort;
        // Resume what exists: the session Claude Code has named, else the one we were asked to resume.
        // If it never named one (the first query died before init), start fresh with our own id.
        const prior = mapper.state.reported ? mapper.state.sessionId : resume;
        if (prior) o.resume = prior;
        else o.sessionId = initialId;
        return o;
      }

      function closeRequest(requestId, allowed, agentId = null) {
        const p = pending.get(requestId);
        if (!p) return null;
        pending.delete(requestId);
        push([mapper.event("request_closed", { requestId, allowed }, agentId)]);
        return p;
      }

      const given = (v) => (typeof v === "string" && v ? v : null);
      /** A path as Claude Code found it: when the project's own folder was reached by a link, by the name it was opened with. */
      const leadsTo = (p) => {
        let real = null;
        try { real = fs.realpathSync(cwd); } catch { /* the folder is gone: the path stays as it is */ }
        return real && real !== cwd && given(p)?.startsWith(real + path.sep) ? path.join(cwd, p.slice(real.length)) : given(p);
      };
      function canUseTool(toolName, input, o = {}) {
        const requestId = o.requestId ?? o.toolUseID ?? randomUUID();
        const agentId = typeof o.agentID === "string" && o.agentID ? o.agentID : null;
        const type = PROMPT_KIND[toolName] ?? "tool";
        // Only a tool call's suggestions are offered; the SDK's own objects stay here.
        const { shown, raw } = type === "tool" ? describeSuggestions(o.suggestions) : { shown: [], raw: [] };
        const questions = type === "question" ? normalizeQuestions(input) : undefined;
        const plan = type === "plan" ? (typeof input?.plan === "string" ? input.plan : "") : undefined;
        return new Promise((resolve) => {
          pending.set(requestId, { input, agentId, resolve, call: o.toolUseID ?? requestId, offered: o.suggestions, spec: { type, input, questions, suggestions: raw } });
          push([
            mapper.event(
              "request",
              {
                requestId,
                type,
                tool: toolName,
                input,
                title: o.title ?? o.displayName ?? toolName,
                description: o.description ?? null,
                // Claude Code's own: where the call really leads (through a link, or out of a command), and why it asks. A page cannot know either.
                blockedPath: leadsTo(o.blockedPath),
                decisionReason: given(o.decisionReason),
                decisionReasonType: given(o.decisionReasonType),
                suggestions: shown,
                ...(questions ? { questions } : {}),
                ...(plan !== undefined ? { plan } : {}),
                callId: o.toolUseID ?? null,
              },
              agentId,
            ),
          ]);
          o.signal?.addEventListener("abort", () => {
            const away = claudeAi.on && !stoppedHere; // answered there, or not asked any more: which of them is not known yet
            if (!pending.has(requestId)) return; // it was answered here
            mayOpen(o.toolUseID ?? requestId, o.suggestions);
            if (away && o.toolUseID) askedAway.add(o.toolUseID);
            const p = closeRequest(requestId, away ? null : false, agentId);
            if (p) p.resolve({ behavior: "deny", message: "The request was cancelled." });
          });
        });
      }

      /** A prompt that was not sent here, with who sent it; null for one that was. */
      function fromElsewhere({ origin, local, ...e }) {
        const id = local ? theirs : e.promptId;
        if (!claudeAi.ever || !id || mine.has(id) || (id !== theirs && !origin)) return null;
        if (local) ran = id;
        // As with one that waited here: a message read in the middle of a turn has no row in the transcript, so no id to name.
        const { promptId, ...rest } = e;
        return { ...(busy || local ? rest : e), queueId: null, sentFrom: origin === "peer" ? "session" : "claude.ai" };
      }

      /** Whether a person gave this answer (`user_temporary`, `user_permanent`, `user_reject`), and not a hook or a rule of the settings. */
      const byPerson = (decision) => String(decision?.by ?? "").startsWith("user");

      function handle(e, c = null) {
        if (e.kind === "claude_ai") return claudeAi.saw(e);
        if (e.kind === "prompt" && e.agentId === null) {
          stoppedHere = false;
          const other = fromElsewhere(e);
          if (other) {
            if (!e.local && e.promptId === ran) return;
            busy = true;
            return events.push(other);
          }
          delete e.origin;
          busy = true;
          // A local command has no user row: its output row says which command ran (the SDK says /usage for /cost).
          // The prompt is what was typed: the first message sent that is a command.
          let i;
          if (e.local) {
            const { local, ...rest } = e;
            i = sent.findIndex((x) => /^\s*\//.test(x.text));
            e = i >= 0 ? { ...rest, text: sent[i].text.trim() } : rest;
          } else {
            // By its uuid. Else the SDK reads messages in the order they were sent: the first unread one with this text (spaces around it do not count).
            i = e.promptId ? sent.findIndex((x) => x.uuid === e.promptId) : -1;
            if (i < 0) i = sent.findIndex((x) => x.text.trim() === e.text.trim());
          }
          e = { ...e, queueId: i >= 0 ? sent[i].queueId : null, ...(i >= 0 && sent[i].sendId ? { sendId: sent[i].sendId } : {}) };
          // A message read mid-turn has no row of its own in the transcript, so it has no id a fork or a rewind could name.
          if (e.queueId) {
            const { promptId, ...rest } = e;
            e = rest;
          }
          if (i >= 0) sent.splice(i, 1);
        } else if (e.kind === "session" && !e.setFrom && e.mode && e.mode !== lastMode) {
          // Claude Code says what an answer changed between the end of its request and the result of its call.
          if (e.mode !== modeHere && askedAway.size) e = { ...e, setFrom: "claude.ai" };
        } else if (e.kind === "turn_end") {
          busy = stoppedHere = false;
          modeHere = null;
          waiting.turnEnded();
        } else if (e.kind === "tool_result") {
          waiting.went(e.callId);
          const { decision, ...rest } = e;
          const here = saidHere.get(e.callId);
          const away = askedAway.delete(e.callId) || (saidHere.delete(e.callId) && decision !== undefined && decision.allowed !== here); // both at the same moment
          e = away && byPerson(decision) ? { ...rest, answeredAt: "claude.ai", allowed: decision.allowed } : rest;
          if (decision?.allowed !== false) for (const folder of perhaps.get(e.callId) ?? []) opened.add(folder);
          perhaps.delete(e.callId);
        } else if (e.kind === "background" && !e.running) waiting.ended(e.taskId);
        else if (e.kind === "cleared") {
          // /clear has no row that echoes it: the one sent (under any of its names) is spent, so it must not stay waiting to be read.
          const at = sent.findIndex((x) => resetNames.has(slashName(x.text) ?? ""));
          if (at >= 0) {
            const [spent] = sent.splice(at, 1);
            if (spent.queueId) e = { ...e, queueId: spent.queueId };
          }
        }
        if (e.kind === "session" && e.mode) {
          lastMode = e.mode;
          if (e.mode === modeHere) modeHere = null;
        }
        events.push(e);
        if (e.kind === "turn_end" && c) {
          refreshContext(c);
          learnAccount(c); // each time: a helper of the person's settings may have given its key since, and what a session runs on may change
        }
      }

      /** How full the context is, as the SDK says, after a turn: asked once per turn, never on a timer. A failure keeps what was known. */
      async function refreshContext(c) {
        try {
          if (typeof c.q?.getContextUsage !== "function") return;
          const u = await c.q.getContextUsage({ detail: "summary" });
          if (closed || !Number.isFinite(u?.totalTokens)) return;
          events.push(mapper.event("context", { used: u.totalTokens, max: Number.isFinite(u.maxTokens) ? u.maxTokens : null, ...(Number.isFinite(u.percentage) ? { percent: u.percentage } : {}) }));
        } catch { /* the numbers are not available now; the last ones stay */ }
      }

      /** What the session runs on, as Claude Code reports it, in words, and the plan's name. Said again only when it is not what was said last. */
      async function learnAccount(c) {
        try {
          const info = await c.q?.accountInfo?.();
          if (!info || closed || cur !== c) return;
          const plan = typeof info.subscriptionType === "string" && info.subscriptionType ? info.subscriptionType : null;
          const report = { name: connected.connection.name, ...describeReport(connected.connection, info, connected.user) };
          if (plan && plan !== saidPlan) push(mapper.note({ plan: (saidPlan = plan) }));
          const text = JSON.stringify(report);
          if (text !== saidReport) push([mapper.event("connection", report)]);
          saidReport = text;
        } catch { /* it cannot say now: what was said stays */ }
      }

      /** Messages that were queued and will not be read: say so, so nothing stays queued for ever. */
      function dropQueued(reason) {
        for (const x of sent.splice(0)) if (x.queueId) push([mapper.event("unqueued", { text: x.text, queueId: x.queueId, reason })]);
      }

      function endRun(c, error) {
        if (c.replaced) return; // ended by startAgain(): what comes next is another process's
        if (cur === c) cur = null;
        for (const [id] of [...pending]) {
          const p = closeRequest(id, false, pending.get(id)?.agentId ?? null);
          p?.resolve({ behavior: "deny", message: "The session ended." });
        }
        if (closed) return;
        push(mapper.lost()); // what ran in the background is not followed any more
        if (claudeAi.ended()) push([mapper.event("notice", { message: WORDS.ended })]);
        if (error || busy) {
          busy = false;
          dropQueued(error ? `Claude Code stopped: ${String(error?.message ?? error)}` : "Claude Code stopped before the turn finished");
          push([mapper.event("turn_error", { message: error ? String(error?.message ?? error) : "Claude Code stopped before the turn finished." })]);
        }
        if (!c.stopping) try { c.input.end(); } catch { /* already ended */ }
      }

      async function pump(c) {
        try {
          for await (const m of c.q) {
            if (c.stopping) await c.stopping; // to leave the loop closes the query, and with that the hook that stop() lets wait
            if (c.replaced) break;
            if (m?.type === "system" && m.subtype === "init") {
              terminalOnly = terminalCommandsOf(m);
              blocked = cliOnlyNames(rowsSeen, terminalOnly);
            }
            if (m?.type === "command_lifecycle") theirs = m.state === "completed" || mine.has(m.command_uuid) ? null : m.state === "started" ? m.command_uuid : theirs;
            for (const e of mapper.map(m)) handle(e, c);
          }
          endRun(c, null);
        } catch (err) {
          endRun(c, err);
        }
      }

      /** Whether the person's settings, or whether they can be used here, are not what the running process was started on. */
      function settingsChanged() {
        if (cur?.q && ![null, connected.starts === "no"].includes(startsNow())) return true;
        if (!cur?.q || (connected.connection.kind !== "login" && connected.connection.kind !== "cloud")) return false; // with a saved key they do not count
        try {
          const next = connectTo(connected.connection, cwd);
          if (next.user.unread) return false; // half written, perhaps: what runs goes on as it is, on one pair of address and key
          return JSON.stringify(next.options.settings) !== JSON.stringify(connected.options.settings);
        } catch (e) {
          return e?.code !== "programs"; // the new process says why, in words. Programs that came to the folder meanwhile are asked about when a session starts
        }
      }
      /** Whether the project's programs are kept from starting, as answered by now; null when it brings some that nobody has been asked about. */
      let saidStarts = null; // what was said of it last, when a process was ended for it
      const startsWords = (without) => (without ? "This project's own programs, settings, skills and commands are left out now." : "What this project brings, its settings, skills and commands among them, is loaded now.");
      function startsNow() {
        const { state } = programs.look(cwd);
        return state === "ask" ? null : state === "no";
      }

      /** Ends the running process between two turns, so that the next message starts one on the settings as they are now. */
      function endBeforeNext(changed = true) {
        const c = cur;
        cur = null;
        c.replaced = true;
        push(mapper.lost());
        const left = claudeAi.ended() ? WORDS.ended : "";
        const starts = startsNow();
        const why = starts === null || starts === (connected.starts === "no") ? "Your Claude Code settings changed. Claude Code starts again on them for this session." : `Claude Code starts again for this session. ${startsWords(starts)}`;
        saidStarts = starts;
        if (changed) push([mapper.event("notice", { message: `${why}${left && ` ${left}`}` })]);
        else if (left) push([mapper.event("notice", { message: left })]);
        c.input.end();
        try { c.q.close(); } catch { /* it has gone already */ }
        return Promise.race([c.pumped, new Promise((r) => setTimeout(r, END_MS).unref?.())]);
      }

      function ensure(after = null) {
        if (cur) return cur;
        const c = { input: createChannel(), q: null, ready: null, pumped: null, replaced: false, pid: null, stopping: null };
        cur = c;
        c.ready = (async () => {
          const fn = await getQuery();
          await after; // two processes do not write one transcript
          await ending;
          if (closed) return null;
          // The person's settings may have changed since the session was opened, or since its last process ended: what is pinned above them, and
          // whether the session may run at all, is worked out again for each process.
          const without = connected.starts === "no";
          try {
            connected = connectTo(connected.connection, cwd);
          } catch (e) {
            throw e?.code === "programs" ? new ConnectionRefused(LATER_WORDS, "programs") : e;
          }
          const now = connected.starts === "no";
          if (now !== without && saidStarts !== now) push([mapper.event("notice", { message: startsWords(now) })]); // the last process had ended by itself
          saidStarts = null;
          const words = await mayNotLoad();
          if (words) throw new ConnectionRefused(words, "link");
          if (closed) return null;
          waiting.clear();
          theirs = null;
          askedAway.clear(); // what the last process was asked, this one gives no result for
          saidHere.clear();
          // `onProcessSpawned` is the SDK's, though its types do not name it (test/private-links-proof.test.js sees that it still works).
          c.q = fn({ prompt: c.input, options: { ...buildOptions(c), onProcessSpawned: (pid) => (c.pid = pid) } });
          c.pumped = pump(c);
          learnAccount(c);
          return c.q;
        })().catch((err) => {
          endRun(c, err);
          return null;
        });
        return c;
      }

      /** Gives a message to Claude Code, and says so. */
      function put(words, images) {
        // Each message has a hook that looks at what is loaded, but not every command has: /compact asks the model for a summary without one.
        const no = cur?.q && !cur.stopping && loadedWords(loadsOf(connected.of, reach().roots));
        let after = null;
        if (no && busy) endFor(cur, no);
        else if (!busy && (no || settingsChanged())) after = endBeforeNext(!no);
        const c = ensure(after); // which says why, when the session may not run
        // A message is known again by its uuid. A command gets none: Claude Code would repeat it as a second row of the conversation.
        const uuid = /^\s*\//.test(words) ? null : randomUUID();
        const entry = { text: words, queueId: null, uuid };
        if (uuid) mine.add(uuid);
        if (busy) {
          entry.queueId = `q${++queueSeq}`;
          push([mapper.event("queued", { text: words, queueId: entry.queueId })]);
        } else {
          // No turn runs: the message is said at once, so the page shows it while Claude Code starts up and reads it.
          // (Not a slash command: what its row says, and whether it has one at all, is Claude Code's to tell. /clear has none.)
          busy = true;
          if (!/^\s*\//.test(words)) {
            entry.sendId = `s${++sendSeq}`;
            push([mapper.event("sending", { text: words, sendId: entry.sendId, ...(images.length ? { images: describeImages(images) } : {}) })]);
          }
        }
        sent.push(entry);
        const content = images.length ? [...imageBlocks(images), ...(words ? [{ type: "text", text: words }] : [])] : words;
        c.input.push({ type: "user", ...(uuid ? { uuid } : {}), message: { role: "user", content }, parent_tool_use_id: null });
      }

      return {
        events: channel,
        get sessionId() {
          return mapper.state.sessionId;
        },

        send(text, options) {
          if (closed) throw new Error("the session is closed");
          const images = checkImages(options?.images); // refused here, before anything is sent
          checkCommand(text, blocked);
          const words = images.length && !String(text ?? "").trim() ? "" : text; // an image alone has no text block
          if (!held && !(claudeAi.on && resetNames.has(slashName(words) ?? ""))) return put(words, images);
          const before = held;
          const mineNow = (held = (async () => {
            let go = (await before) ?? true;
            if (go && claudeAi.on && resetNames.has(slashName(words) ?? "")) {
              go = (await claudeAi.disconnect()).confirmed;
              if (go && !closed) push([mapper.event("notice", { message: WORDS.cleared })]);
            }
            if (held === mineNow) held = null;
            if (closed) return go;
            if (go) {
              try { put(words, images); } catch (e) { push([mapper.event("turn_error", { message: String(e?.message ?? e) })]); }
            } else if (busy) push([mapper.event("unqueued", { text: words, queueId: null, reason: "The session may still be connected to claude.ai" })]);
            else push([mapper.event("turn_error", { message: `Not sent: ${words}` })]);
            return go;
          })());
        },

        /** This session on claude.ai (claude-ai.js). */
        claudeAi: {
          async check() {
            if (closed) throw new Error("the session is closed");
            const why = claudeAi.open ? null : claudeAi.refusal();
            if (why) return { can: false, why, keys: [] };
            if (!connections) return { can: true, keys: [] };
            const of = () => ({ dir: claudeFolder(env), sessionId: mapper.state.sessionId, finder: connections.keyFinder() });
            const [own, near] = await Promise.all([keysInTranscript(of()), keysBeside({ ...of(), cwd })]);
            const beside = near.names.filter((name) => !own.names.includes(name));
            return { can: true, keys: own.names, ...(own.read ? {} : { unread: true }), ...(beside.length ? { keysBeside: beside } : {}), ...(near.read ? {} : { unreadBeside: true }) };
          },
          async connect({ title } = {}) {
            if (closed) throw new Error("the session is closed");
            // A /clear that is still to be read would take the next conversation up with it.
            if (held || sent.some((x) => resetNames.has(slashName(x.text) ?? ""))) throw new ActRefused(WORDS.clearing, "claude_ai");
            if (!busy && !claudeAi.on && settingsChanged()) ensure(endBeforeNext()); // the next message would end that process, and the connection with it
            return claudeAi.connect({ title });
          },
          disconnect: () => claudeAi.disconnect(),
        },

        /** This session's commands: the SDK's list for its folder and settings, less those that stay in the CLI. */
        async commands() {
          if (closed) throw new Error("the session is closed");
          const q = await ensure().ready;
          if (!q || typeof q.supportedCommands !== "function") throw new Error("Claude Code did not answer");
          const rows = await q.supportedCommands();
          const init = await Promise.resolve(q.initializationResult?.()).catch(() => null);
          terminalOnly = [...new Set([...terminalOnly, ...terminalCommandsOf(init)])];
          rowsSeen = rows;
          blocked = cliOnlyNames(rows, terminalOnly);
          for (const row of Array.isArray(rows) ? rows : []) {
            const all = [row?.name, ...(Array.isArray(row?.aliases) ? row.aliases : [])].filter((n) => typeof n === "string").map((n) => n.toLowerCase());
            if (all.some((n) => resetNames.has(n))) for (const n of all) resetNames.add(n);
          }
          return offeredCommands(rows, terminalOnly);
        },

        async interrupt() {
          const c = cur;
          if (!c) return;
          stoppedHere = true;
          const q = await c.ready;
          try { await q?.interrupt(); } catch { /* the turn may already be over */ }
        },

        answer(requestId, answer) {
          const p = pending.get(requestId);
          if (!p) return;
          const decision = resolveAnswer(p.spec, answer); // throws AnswerRefused: the request stays open
          for (const folder of openedFolders(decision.updatedPermissions, env)) opened.add(folder);
          if (claudeAi.on) {
            mayOpen(p.call, p.offered);
            saidHere.set(p.call, decision.behavior === "allow");
          }
          modeHere = decision.updatedPermissions?.findLast((u) => u.type === "setMode")?.mode ?? modeHere;
          closeRequest(requestId, decision.behavior === "allow", p.agentId);
          p.resolve(decision);
        },

        /** Stops one background task through Claude Code. The id is one the session reported (the service checks); it is not looked up here. */
        async stopTask(taskId) {
          if (closed) throw new Error("the session is closed");
          const q = cur ? await cur.ready : null;
          if (!q || typeof q.stopTask !== "function") throw new Error("Claude Code is not running a query that could stop it");
          await q.stopTask(taskId);
        },

        /**
         * Renames this session through its own query. Resolves to the title as stored. Refused (ActRefused) before the first prompt:
         * until Claude Code has named the session there is nothing to rename. A throw after the title was written is not an error
         * (the stored title is read back); a throw with another title stored is.
         */
        async rename(title) {
          if (closed) throw new Error("the session is closed");
          const clean = checkTitle(title);
          if (!resume && !mapper.state.reported) throw new ActRefused("A session cannot be renamed before its first prompt.", "not_started");
          const sessionId = mapper.state.sessionId;
          const q = await ensure().ready;
          if (!q || typeof q.renameSession !== "function") throw new Error("Claude Code did not answer");
          try {
            await q.renameSession(clean, sessionId);
          } catch (err) {
            let stored = null;
            try { stored = await storedTitle(await getActs(), sessionId); } catch { /* no way to read it back */ }
            if (stored !== clean) throw err;
          }
          if (!closed) push([mapper.event("title", { title: clean })]);
          return clean;
        },

        /**
         * Asks Claude Code to put the files back to how they were before `promptId` (a dry run only says what would change).
         * Sends no prompt. Resolves to { canRewind, error?, files, added, removed }: the files as Claude Code names them (absolute).
         */
        async rewindFiles(promptId, { dryRun = false } = {}) {
          if (closed) throw new Error("the session is closed");
          const q = await ensure().ready;
          if (!q || typeof q.rewindFiles !== "function") throw new Error("Claude Code did not answer");
          return rewindAnswer(await q.rewindFiles(promptId, dryRun ? { dryRun: true } : {}));
        },

        async setMode(next) {
          checkMode(next);
          modeHere = next;
          try {
            if (cur) await (await cur.ready)?.setPermissionMode(next);
          } finally {
            modeHere = null;
          }
          push(mapper.note({ mode: next }));
          lastMode = next;
        },

        async setModel(model, effort) {
          if (cur) {
            const q = await cur.ready;
            await q?.setModel(model);
            if (effort !== undefined && effort !== null) await q?.applyFlagSettings({ effortLevel: effort });
          }
          push(mapper.note(effort === undefined ? { model } : { model, effort }));
        },

        async close() {
          if (closed) return;
          for (const [id, p] of [...pending]) {
            closeRequest(id, false, p.agentId);
            p.resolve({ behavior: "deny", message: "The session was closed." });
          }
          dropQueued("The session was closed");
          claudeAi.ended();
          closed = true;
          guard.close();
          const c = cur;
          cur = null;
          if (c) {
            c.input.end();
            try { (c.q ?? (await c.ready))?.close(); } catch { /* ignore */ }
          }
          events.end();
        },
      };
    },
  };
}
