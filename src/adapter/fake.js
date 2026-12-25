// A fake adapter with the same interface as claude.js: deterministic, scriptable by the words in
// the prompt, no SDK, no network. For tests and for driving a server or a browser UI by hand.
//
//   const adapter = createAdapter({ delayMs: 25 });   // delayMs: the pause between streamed chunks
//   const adapter = createAdapter({ writeRules: true }); // see "suggest" below
//   const adapter = createAdapter({ backgroundMs: 5000 }); // how long a `background` task runs (default 320 x delayMs)
//   const adapter = createAdapter({ signedIn: false }); // nobody is signed in: inspect() says so, and a session on the Claude login ends its turn
//        with Claude Code's words for it. adapter.signIn(true | false) changes it, as a person does in a terminal.
//   const adapter = createAdapter({ demo, past }); // a made-up agent at work (src/adapter/demo.js, `undivided --demo`): demo({ cwd, text, tool, say, sleep })
//        does each turn whose prompt does not begin with "fake ", and returns the last reply, or { failed: words }
//   const adapter = createAdapter({ clock }); // for tests only (no flag and no route reaches it): { now, setTimeout, clearTimeout } in place of the real ones
//   const adapter = createAdapter({ writeFiles: true }); // the `write` word really writes (and a rewind restores) files, see "Session acts"
//
// The prompt's words choose what the turn does (whole words, any case). They can be combined; the
// parts run in this order, then a closing reply is streamed:
//
//   think     streams some thinking first
//   unknown   emits an `unknown` event (a message type the adapter does not know), then goes on
//   agent     the main agent calls the Agent tool; a subagent spawns, runs one Bash step, ends
//   write     a Write tool call that needs approval: `request`, then waits for answer(). Allowed:
//             the file is "written". Denied: the result is "Denied by the user." (ok: false)
//   question  an AskUserQuestion call with two questions (one single choice, one multi-select): a
//             `request` of type "question" that waits for answer(). Answered: the tool's result says what
//             was answered, in the SDK's words. Declined: "no answer" and the turn goes on.
//   plan      an ExitPlanMode call: a `request` of type "plan" with the plan as markdown. Approved: the
//             session leaves plan mode (a `session` event with the mode it was in before, or
//             acceptEdits if the answer chose it); the reply says so. Sent back (allow: false): the tool's
//             result carries the framed message, the mode stays, and the reply says it was not approved.
//             It asks whatever the mode is; open the session with mode "plan" to look like the real thing.
//   suggest   a Bash call (`touch fake-allowed.txt`) that needs approval and offers four suggestions
//             (see fakeSuggestions): a rule for the project (localSettings), one for the user's own
//             settings (userSettings), a folder and a mode, both for the session. Echoing one is
//             recorded on `session.decisions` and nothing else happens, unless the adapter was made
//             with { writeRules: true }: then a rule whose destination is localSettings or
//             projectSettings is written to <cwd>/.claude/settings.local.json or settings.json, as
//             Claude Code would (a userSettings rule is never written). tools/smoke.js --fake uses that.
//   fail      a Bash step that fails (exit code 1), then the turn goes on
//   slow      a slow streamed reply (about 8x slower per chunk), then two Bash steps of about
//             20 chunks' time each, with a pause between them where a message sent mid-turn is read
//   tasks     the agent keeps a task list: three TaskCreate calls, then TaskUpdate calls, each
//             followed by a `tasks` event with the whole list; it ends as completed, in_progress, pending
//   background  a Bash call with run_in_background: a `background` event (running) and a short reply. The task
//             runs for `backgroundMs` (default 320 x delayMs); then it ends by itself: `background` (running:
//             false), and the extra turn Claude Code makes on its own: a `prompt` with source "task-notification",
//             a reply, a `turn_end`. If a turn is running it waits for it. session.stopTask(id) ends it at once, with
//             no turn after it. Timers are unref'd and cleared when the session closes.
//   status    the turn's end carries the cost so far (`usage`, cumulative, $0.0123 a turn) and the turns, a
//             `context` event follows with the numbers, and the session announces a plan name ("Fake plan")
//   mismatch  the session then reports that it runs on something else than the connection chosen, as the Claude adapter would say it
//   limit     a `limits` event with a rate-limit text that is not the normal one, in plain words
//   error     ends the turn with `turn_error` (no `turn_end`), like an SDK stream error
//   (none)    a short reply that quotes the prompt
//
// Connections: with createAdapter({ connections }) (the store of src/connections.js) a session takes one by name, or the one in use, as
// the Claude adapter does, and refuses one that cannot be used. It says at once what was chosen and, in its first turn, what it "runs on"
// (a `connection` event). No key is used or sent anywhere. The models offered are those of the connection: Opus is not there on a gateway.
//
// Images and commands (E2):
// - send(text, { images: [{ mediaType, base64 }] }) takes images as the Claude adapter does, and refuses what it refuses
//   (ImageRefused, CliOnlyCommand) before anything happens. The `prompt` event says `images: [{ mediaType, bytes }]`.
// - capabilities().commands and session.commands() list FAKE_COMMANDS as the real list is shaped, less the one that
//   stays in the CLI (`doctor`, alias `checkup`: in the raw list on purpose, so the filter is exercised).
// - commandsIn(cwd) (a folder's commands before a session exists) is that list plus one that names the folder, as a project's own
//   skill would: `project-<the folder's name>`, so a test can tell whose list it is. With no folder it is capabilities().commands.
// - /compact and /clear (E3): /compact is the prompt as typed, `compacted` (manual, with token counts: after is less than
//   before), the end of the turn, then a smaller `context`. /clear has no prompt row, as in the real thing: running
//   background tasks end, `cleared` (with the old session id), a new session id (`session`, and `session.sessionId`
//   follows it), the end of the turn. A cleared session has no tasks, no cost and a small context.
// - A slash command is never matched by the words above. /context and /usage (alias /cost) are local, as in the real
//   thing: the prompt as typed, one reply, the end of the turn. /hello <word> is a custom command: the prompt as typed
//   and one reply. Any other name is plain text, and the words choose the script.
//
// Session acts: rename, fork and rewind, with what the Claude adapter does, deterministically.
// - Every `prompt` event typed by the user (not one read from the queue mid-turn, and not a task notification) carries a
//   `promptId` (fake-prompt-N): the id a fork or a rewind names. A past session's prompts have them too.
// - The fake keeps what each session said (its durable events: prompts, replies, steps, ends of turns), so history(sessionId) works
//   for a session that is open or was forked, and listSessions() lists it (after its first prompt, startedIn "undivided"). An entry
//   carries `customTitle` once it was renamed or is a fork ("<title> (fork)").
// - adapter.renameSession(id, title), adapter.forkPoint(id, promptId) -> { messageId }, adapter.forkSession(id, { upToMessageId, title })
//   -> { sessionId }, and session.rename(title) (a `title` event), session.rewindFiles(promptId, { dryRun }) as claude.js has them.
//   forkPoint refuses what the Claude adapter refuses (ActRefused: the first prompt, an unknown prompt, a dangling tool call).
//   A fork copies the events up to and including the message, with new prompt ids, and has no file checkpoints of its own: it cannot
//   rewind a prompt it inherited ("No file checkpoint found for this message.").
// - The `write` word takes two optional tokens: `file=<name>` (a name in the session's folder; default fake.txt) and `text=<word>`
//   (the content; default a). Each allowed Write is a checkpointed change of its prompt. A dry run (rewindFiles(P, { dryRun: true }))
//   lists, as absolute paths, the files whose content now differs from before prompt P, in the order they first changed, with
//   `added` (lines the files had before P) and `removed` (lines they have now); a real restore puts them back and forgets those
//   changes. The files are only tracked in memory unless the adapter is made with { writeFiles: true }: then they are written, and
//   restored, on disk (use it only in a folder made for the test; tools/smoke.js --fake does).
//
// Watching and "held elsewhere": what another process does to a session, deterministically.
// - adapter.heldElsewhere(entries) -> Map(sessionId -> { held: true | false | null, status? }) is what the service asks for the
//   listing, a past session's state and a resume. Out of the box the registry is NOT KNOWN: every answer is { held: null }, so no
//   listing or state says anything about it (the fields are absent). Once the adapter is made with `held` or `hold()` is called the
//   registry is known: a held session is { held: true, status }, every other { held: false }. There is no age rule in the fake.
// - createAdapter({ held: { [sessionId]: "busy" | "waiting" | "idle" } }) starts with those sessions held (a status of null is
//   held with no status); adapter.hold(sessionId, status = "busy") marks one held or changes its status; adapter.release(sessionId)
//   unmarks it; adapter.forgetRegistry() goes back to "not known".
// - adapter.writeElsewhere(sessionId, events) appends durable events (prompt, thinking, text, tool, tool_result, spawn, agent_end,
//   turn_end) to that session's transcript as another process would: sessionId, agentId (null), ts (now) are filled in unless given,
//   and a prompt gets a promptId. history(sessionId) gives them from then on and listSessions() moves its `updatedAt`.
// - adapter.branchElsewhere(sessionId, keep, events) keeps the first `keep` events of the transcript and appends `events` instead of
//   the rest, as a second writer that branched the chain does: what history() returned before is no longer a prefix of what it returns.
// None of these is something Undivided's code can call: they are for a test or a hand-driven demo.
//
// On claude.ai (a beta): the three methods of the Claude adapter's session, over a made-up Claude Code, with everything that is decided and said
// about it as it is there (claude-ai.js). Nothing is sent. connect() answers after 300 ms with MADE_UP_LINK, which leads nowhere.
// - createAdapter({ programs }) (createPrograms() of programs.js): a folder that brings programs of its own is asked about as with the real one.
//   Nothing is ever started. Without it no folder is.
// - createAdapter({ claudeAi: { refuse, never, offFails, onMs, offMs, unread } }), for tests: `refuse` is an error Claude Code would give
//   ({ message?, refusalCause?, errorCode? }, or its message alone), `never` gives no answer, `offFails` does not confirm that it is off, `onMs` and
//   `offMs` are how long is waited, and `unread` says that the transcript could not be read.
// - A saved key is looked for in what the session said, as it was said, and in what the other sessions of its folder said (check()).
// - adapter.fromClaudeAi(sessionId, act) does what someone does there, to a session that is connected; `sessionId` is the one it was opened with, or
//   the one it has now. One act at a time:
//     { say: text }              a message: a `prompt` with sentFrom "claude.ai" (or { say, from: "session" }: another Claude session), read as one from here is
//     { answer: "allow" | "deny" }   answers the first request that waits: `request_closed` with allowed null, then a `tool_result` that says how.
//                                { answer: "allow", fails: true }: the step then fails. A question gets its first option, a plan the mode before it.
//     { mode }, { model }, { effort }   changes it: a `session` with setFrom "claude.ai"
//     { stop: true }             stops the turn
//     { state: "reconnecting" | "connected" | "failed" }   what Claude Code says of the connection ({ state: "failed", taken: true }: another program has it)
//
// Behaviour worth knowing when driving it by hand:
// - interrupt() ends the turn at once with `turn_end { ok: false, stopped: true }`; a pending request is closed.
// - answer() is checked the way the Claude adapter checks it (answers.js): an answer that does not fit
//   throws AnswerRefused and the request stays open. `session.decisions` lists, for a test, what the
//   SDK would have been given back: [{ tool, input, result }].
// - send() during a turn emits `queued`; the message is read (a `prompt` event) at the next
//   pause between steps of the same turn (only `slow` has such pauses; otherwise right after the
//   turn ends, as a turn of its own). One `turn_end` covers a message read mid-turn. `queued` and the
//   later `prompt` carry the same `queueId`; a message still queued at close() gets `unqueued`.
// - Sessions are in memory; `resume` reuses the id and, like the real thing, replays nothing: a client gets
//   the earlier turns from history(sessionId).
// - Past sessions, the same three calls as the Claude adapter (E3): listSessions() lists the in-memory
//   past sessions newest first as [{ sessionId, cwd, title, updatedAt, startedIn }], history(sessionId)
//   gives one's SessionEvents (reducing them gives a finished session), and open({ cwd, resume }) opens
//   it. By default there are three (see fakePast): two folders, one started in a terminal and one in
//   Undivided, one with a subagent, one with a thinking block and a failed step. The folders are real ones
//   on this machine (this process's working folder and the temp folder), so a resume's folder check
//   passes. createAdapter({ past: [{ sessionId, cwd, title, updatedAt, startedIn, events }] }) replaces them.
// - Like the Claude adapter, bypass mode is refused. Modes: default, acceptEdits, plan.
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createChannel } from "./channel.js";
import os from "node:os";
import { describeSuggestions, normalizeQuestions, resolveAnswer } from "./answers.js";
import { assertSessionId } from "./session-id.js";
import { checkImages, describeImages } from "./images.js";
import { checkCommand, offeredCommands, slashName } from "./commands.js";
import { ActRefused, checkTitle } from "./acts.js";
import { describeChosen, describeReport } from "../connections.js";
import { NO_WORDS } from "./programs.js";
import { WORDS, createClaudeAi, refusalHere } from "./claude-ai.js";

const MODES = ["default", "acceptEdits", "plan"];
const EFFORTS = ["low", "medium", "high", "xhigh", "max"];
const MODELS = [
  { id: "haiku", label: "Haiku (fake)", efforts: EFFORTS },
  { id: "sonnet", label: "Sonnet (fake)", efforts: EFFORTS },
  { id: "opus", label: "Opus (fake)", efforts: EFFORTS },
];
const ABORT = Symbol("abort");
export const MADE_UP_LINK = "https://claude.ai/code/session_madeup";
const CONNECT_MS = 300;

/** What the fake's `supportedCommands()` would say, in the SDK's shape (aliases included, as the SDK does). */
const FAKE_COMMANDS = [
  { name: "context", description: "Show current context usage", argumentHint: "", aliases: [] },
  { name: "usage", description: "Show session cost, plan usage, and what's contributing to your limits", argumentHint: "", aliases: ["cost", "stats"] },
  { name: "hello", description: "Say hello to a word (a custom command of the fake)", argumentHint: "<word>", aliases: [] },
  { name: "compact", description: "Compact the conversation, keeping a summary", argumentHint: "<optional custom summarization instructions>", aliases: [] },
  { name: "clear", description: "Clear the conversation and start a new session", argumentHint: "", aliases: ["reset", "new"] },
  { name: "doctor", description: "Health-check the setup (stays in the CLI)", argumentHint: "", aliases: ["checkup"] },
];
const LOCAL_OUTPUT = {
  context: "## Context Usage\n\nThe fake adapter does not measure context. This is its stand-in for /context.",
  usage: "## Usage\n\nThe fake adapter has no plan and no cost. This is its stand-in for /cost.",
};
const LOCAL_NAMES = { context: "context", usage: "usage", cost: "usage", stats: "usage" };

/** The SDK's own suggestion objects the fake's "suggest" request offers (what stays server-side). */
export function fakeSuggestions(cwd) {
  return [
    { type: "addRules", rules: [{ toolName: "Bash", ruleContent: "touch fake-allowed.txt" }], behavior: "allow", destination: "localSettings" },
    { type: "addRules", rules: [{ toolName: "Bash", ruleContent: "touch:*" }], behavior: "allow", destination: "userSettings" },
    { type: "addDirectories", directories: [cwd], destination: "session" },
    { type: "setMode", mode: "acceptEdits", destination: "session" },
  ];
}

const FAKE_QUESTIONS = {
  questions: [
    { question: "Which fruit do you prefer?", header: "Fruit", options: [{ label: "Apple", description: "A crisp apple" }, { label: "Pear", description: "A soft pear" }], multiSelect: false },
    { question: "Which toppings do you want?", header: "Toppings", options: [{ label: "Cream", description: "Whipped cream" }, { label: "Nuts", description: "Chopped nuts" }, { label: "Honey", description: "A spoon of honey" }], multiSelect: true },
  ],
};

const FAKE_PLAN = {
  plan: "# Plan: create fake.txt\n\n## Steps\n1. Write `fake.txt` in the current folder with the content `hi`.\n2. Read it back to check.\n",
  planFilePath: "/fake/plans/fake-plan.md",
};

/** What Claude Code tells the model once a question is answered. */
const answeredText = (answers) => {
  const pairs = Object.entries(answers).map(([q, a]) => `"${q}"="${a}"`);
  return pairs.length === 1
    ? `Your questions have been answered: ${pairs[0]}. You can now continue with these answers in mind.`
    : `The user answered: ${pairs.join(", ")}. Read the answers carefully and continue.`;
};

/** A rule as Claude Code writes it into a settings file: Tool(content). */
const ruleString = (r) => (r.ruleContent ? `${r.toolName}(${r.ruleContent})` : r.toolName);

/** Adds the rules of an echoed addRules suggestion to <cwd>/.claude/settings.local.json or settings.json. */
function writeRules(cwd, suggestion) {
  const file = path.join(cwd, ".claude", suggestion.destination === "projectSettings" ? "settings.json" : "settings.local.json");
  let settings = {};
  try { settings = JSON.parse(fs.readFileSync(file, "utf8")); } catch { /* a new file */ }
  const list = (settings.permissions ??= {})[suggestion.behavior] ??= [];
  for (const r of suggestion.rules) if (!list.includes(ruleString(r))) list.push(ruleString(r));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(settings, null, 2)}\n`);
}

/**
 * The fake's past sessions: in-memory data, with ids that look like real ones and fixed times.
 * `events` are the SessionEvents history() returns, built the way the live adapter's would be.
 */
export function fakePast({ cwd = process.cwd(), tmp = os.tmpdir() } = {}) {
  const make = (sessionId, at) => {
    let n = 0;
    const events = [];
    const add = (kind, fields = {}, agentId = null) => {
      const ts = new Date(Date.parse(at) + 1000 * ++n).toISOString();
      events.push({ sessionId, agentId, parentAgentId: null, ts, kind, ...fields });
    };
    return { events, add };
  };

  const a = make("f0000000-0000-4000-8000-000000000001", "2026-12-05T16:00:00.000Z");
  a.add("session", { model: "claude-haiku-5-5" });
  a.add("prompt", { text: "Tidy the README: fix any typos.", promptId: "fake-prompt-past-a1" });
  a.add("tool", { callId: "past-a1", name: "Read", input: { file_path: `${cwd}/README.md` }, detail: "README.md" });
  a.add("tool_result", { callId: "past-a1", ok: true, result: "# Project\n\nThis is the readme, with three typos." });
  a.add("tool", { callId: "past-a2", name: "Edit", input: { file_path: `${cwd}/README.md`, old_string: "teh", new_string: "the" }, detail: "README.md" });
  a.add("tool_result", { callId: "past-a2", ok: true, result: "The file has been updated." });
  a.add("text", { text: "I fixed three typos in README.md." });
  a.add("turn_end", { ok: true });
  a.add("prompt", { text: "Thanks. Which ones?", promptId: "fake-prompt-past-a2" });
  a.add("text", { text: "\"teh\" to \"the\", \"recieve\" to \"receive\" and \"seperate\" to \"separate\"." });
  a.add("turn_end", { ok: true });

  const b = make("f0000000-0000-4000-8000-000000000002", "2026-12-06T09:00:00.000Z");
  const agent = "past-agent-1";
  b.add("session", { model: "claude-haiku-5-5" });
  b.add("prompt", { text: "Use a subagent to count the files in this folder.", promptId: "fake-prompt-past-b1" });
  b.add("tool", { callId: "past-b1", name: "Agent", input: { description: "Count entries", subagent_type: "general-purpose", prompt: "Run ls and count the entries." }, detail: "Count entries" });
  b.add("spawn", { callId: "past-b1", name: "general-purpose", detail: "Count entries", prompt: "Run ls and count the entries." }, agent);
  b.add("tool", { callId: "past-b2", name: "Bash", input: { command: "ls | wc -l" }, detail: "ls" }, agent);
  b.add("tool_result", { callId: "past-b2", ok: true, result: "3" }, agent);
  b.add("agent_end", { ok: true, result: "There are 3 entries." }, agent);
  b.add("tool_result", { callId: "past-b1", ok: true, result: "There are 3 entries." });
  b.add("text", { text: "The subagent counted 3 entries." });
  b.add("turn_end", { ok: true });

  const c = make("f0000000-0000-4000-8000-000000000003", "2026-12-01T11:00:00.000Z");
  c.add("session", { model: "claude-haiku-5-5" });
  c.add("prompt", { text: "Explain what the build script does.", promptId: "fake-prompt-past-c1" });
  c.add("thinking", { text: "The user wants the build script explained; I should read it first." });
  c.add("tool", { callId: "past-c1", name: "Bash", input: { command: "cat build.sh" }, detail: "cat" });
  c.add("tool_result", { callId: "past-c1", ok: false, result: "cat: build.sh: No such file or directory" });
  c.add("text", { text: "There is no build script in this folder, so there is nothing to explain." });
  c.add("turn_end", { ok: true });

  return [
    { sessionId: b.events[0].sessionId, cwd: tmp, title: "Count the files", updatedAt: b.events.at(-1).ts, startedIn: "undivided", events: b.events },
    { sessionId: a.events[0].sessionId, cwd, title: "Tidy the README", updatedAt: a.events.at(-1).ts, startedIn: "terminal", events: a.events },
    { sessionId: c.events[0].sessionId, cwd, title: "Explain the build script", updatedAt: c.events.at(-1).ts, startedIn: "terminal", events: c.events },
  ];
}

function checkMode(mode) {
  if (/bypass/i.test(String(mode))) throw new Error("Undivided never starts or switches a session into bypass mode");
  if (!MODES.includes(mode)) throw new Error(`unsupported mode: ${mode}`);
}

const NO_CHECKPOINT = "No file checkpoint found for this message.";
// What a past session keeps of a conversation: the events history() gives. Never a delta, a request or a status.
const DURABLE = new Set(["session", "prompt", "thinking", "text", "tool", "tool_result", "spawn", "agent_end", "turn_end"]);
const lineCount = (text) => (text == null || text === "" ? 0 : text.split("\n").length);

// Not globalThis itself: in a browser that has a property for every element with an id.
const CLOCK = { now: () => Date.now(), setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (timer) => clearTimeout(timer) };

export function createAdapter({ delayMs = 25, writeRules: persistRules = false, past = fakePast(), backgroundMs = delayMs * 320, writeFiles = false, held = null, connections = null, signedIn = true, demo = null, clock = CLOCK, claudeAi: madeUp = {}, programs = null } = {}) {
  const stepMs = delayMs * 20;
  const slowMs = delayMs * 8;
  const nowIso = () => new Date(clock.now?.() ?? Date.now()).toISOString();

  // ---- another process (see "Watching" in the header) ----
  /** sessionId -> status ("busy", "waiting", "idle" or null) of the sessions another process holds; null: the registry is not known. */
  let registry = held ? new Map(Object.entries(held)) : held === null ? null : new Map();
  const STATUSES = new Set(["busy", "waiting", "idle", null]);
  const checkStatus = (status) => {
    if (!STATUSES.has(status)) throw new Error(`a held status is busy, waiting, idle or null, not ${status}`);
    return status;
  };
  for (const status of registry?.values() ?? []) checkStatus(status);

  // ---- session acts (see "Session acts" in the header) ----
  let promptSeq = 0;
  let messageSeq = 0;
  const newPromptId = () => `fake-prompt-${++promptSeq}`;
  const newMessageId = () => `fake-message-${++messageSeq}`;
  /** sessionId -> { sessionId, cwd, entries: [{ mid, event }], customTitle, startedIn }: what a session said, in order. */
  const records = new Map();
  /** sessionId -> { prompts: promptIds in order, changes: [{ promptId, file, before, after }], files: Map file -> content }: the file checkpoints. */
  const tracks = new Map();

  /** The record of a session: kept, or made from the past session of that id, or (with a folder) a new one. */
  function recordFor(sessionId, cwd = null, model = null) {
    let r = records.get(sessionId);
    if (r) return r;
    const p = past.find((x) => x.sessionId === sessionId);
    if (p) r = { sessionId, cwd: p.cwd, entries: p.events.map((event) => ({ mid: newMessageId(), event: structuredClone(event) })), customTitle: p.customTitle ?? null, startedIn: p.startedIn ?? null };
    else if (cwd) r = { sessionId, cwd, entries: [{ mid: newMessageId(), event: { sessionId, agentId: null, parentAgentId: null, ts: new Date().toISOString(), kind: "session", ...(model ? { model } : {}) } }], customTitle: null, startedIn: "undivided" };
    else return null;
    records.set(sessionId, r);
    return r;
  }

  /** Remembers a durable event of a session (as history() will give it). */
  function remember(event, cwd, model) {
    if (!DURABLE.has(event.kind) || event.kind === "session" || (event.kind === "prompt" && event.source)) return;
    const { queueId, usage, sentFrom, answeredAt, allowed, ...rest } = event; // a transcript does not say these
    recordFor(event.sessionId, cwd, model)?.entries.push({ mid: newMessageId(), event: rest });
  }

  const firstPromptText = (r) => r.entries.find((x) => x.event.kind === "prompt" && !x.event.agentId)?.event.text ?? "";
  const oneLine = (text) => {
    const t = String(text).replace(/\s+/g, " ").trim();
    return !t ? "(no title)" : t.length <= 100 ? t : `${t.slice(0, 99).trimEnd()}\u2026`;
  };
  const titleOf = (r) => r.customTitle ?? oneLine(firstPromptText(r));
  const lastTs = (r) => r.entries.at(-1)?.event.ts ?? null;

  /** Stores a title: on the session's record and on its past entry, so the next listing shows it. */
  function storeTitle(sessionId, title) {
    const r = recordFor(sessionId);
    if (r) r.customTitle = title;
    const p = past.find((x) => x.sessionId === sessionId);
    if (p) {
      p.title = title;
      p.customTitle = title;
    }
    if (!r && !p) throw new Error(`Session ${sessionId} not found`);
  }

  function trackOf(sessionId) {
    let t = tracks.get(sessionId);
    if (!t) tracks.set(sessionId, (t = { prompts: [], changes: [], files: new Map() }));
    return t;
  }
  const readDisk = (file) => {
    try { return fs.readFileSync(file, "utf8"); } catch { return null; }
  };
  const currentContent = (t, file) => (writeFiles ? readDisk(file) : (t.files.get(file) ?? null));

  /** What putting the files back to how they were before prompt P would change (see "Session acts"). */
  function plan(sessionId, promptId) {
    const t = tracks.get(sessionId);
    const at = t ? t.prompts.indexOf(promptId) : -1;
    if (at < 0) return null;
    const targets = new Map(); // file -> its content before the first change from P on
    for (const c of t.changes) if (t.prompts.indexOf(c.promptId) >= at && !targets.has(c.file)) targets.set(c.file, c.before);
    const list = [...targets].filter(([file, before]) => currentContent(t, file) !== before);
    return { t, at, list, added: list.reduce((n, [, before]) => n + lineCount(before), 0), removed: list.reduce((n, [file]) => n + lineCount(currentContent(t, file)), 0) };
  }

  function rewindFiles(sessionId, promptId, { dryRun = false } = {}) {
    const p = plan(sessionId, promptId);
    if (!p) {
      if (dryRun) return { canRewind: false, error: NO_CHECKPOINT, files: [], added: 0, removed: 0 };
      throw new Error(NO_CHECKPOINT);
    }
    const files = p.list.map(([file]) => file);
    if (dryRun) return { canRewind: true, files, added: p.added, removed: p.removed };
    for (const [file, before] of p.list) {
      if (writeFiles) {
        if (before === null) fs.rmSync(file, { force: true });
        else fs.writeFileSync(file, before);
      } else if (before === null) p.t.files.delete(file);
      else p.t.files.set(file, before);
    }
    p.t.changes = p.t.changes.filter((c) => p.t.prompts.indexOf(c.promptId) < p.at);
    return { canRewind: true, files: [], added: 0, removed: 0 };
  }

  /** The message to cut a fork at so that it holds everything before `promptId` (as claude.js does). */
  function forkPoint(sessionId, promptId) {
    const r = recordFor(sessionId);
    if (!r) throw new ActRefused("That session is not known.", "no_such_session");
    const at = r.entries.findIndex((x) => x.event.kind === "prompt" && !x.event.agentId && x.event.promptId === promptId);
    if (at < 0) throw new ActRefused("That is not a prompt of this session.", "no_such_prompt");
    const firstPrompt = r.entries.findIndex((x) => x.event.kind === "prompt" && !x.event.agentId);
    if (at === firstPrompt || at === 0) throw new ActRefused("There is nothing before the first prompt to fork at.", "first_prompt");
    const open = new Set();
    for (const { event: e } of r.entries.slice(0, at)) {
      if (e.kind === "tool") open.add(e.callId);
      else if (e.kind === "tool_result") open.delete(e.callId);
    }
    if (open.size) throw new ActRefused("That prompt came while a tool call had no result yet, so the conversation cannot be cut cleanly before it.", "tool_call");
    return { messageId: r.entries[at - 1].mid };
  }

  function forkSession(sessionId, { upToMessageId, title } = {}) {
    assertSessionId(sessionId);
    const r = recordFor(sessionId);
    if (!r) throw new Error(`Session ${sessionId} not found`);
    let entries = r.entries;
    if (upToMessageId !== undefined) {
      const at = entries.findIndex((x) => x.mid === upToMessageId);
      if (at < 0) throw new Error(`Message ${upToMessageId} not found in session ${sessionId}`);
      entries = entries.slice(0, at + 1);
    }
    const id = randomUUID();
    const ids = new Map();
    const copy = entries.map(({ event }) => {
      const e = { ...structuredClone(event), sessionId: id };
      if (e.promptId) {
        if (!ids.has(e.promptId)) ids.set(e.promptId, newPromptId());
        e.promptId = ids.get(e.promptId);
      }
      return { mid: newMessageId(), event: e };
    });
    records.set(id, { sessionId: id, cwd: r.cwd, entries: copy, customTitle: title ?? `${titleOf(r)} (fork)`, startedIn: "undivided" });
    return { sessionId: id };
  }

  /** Appends durable events to a session's transcript as a process other than this adapter's would. */
  function append(sessionId, events) {
    assertSessionId(sessionId);
    const r = recordFor(sessionId);
    if (!r) throw new Error(`Session ${sessionId} not found`);
    for (const given of events) {
      if (!DURABLE.has(given?.kind) || given.kind === "session") throw new Error(`writeElsewhere takes durable events, not ${given?.kind}`);
      const event = { sessionId, agentId: null, parentAgentId: null, ts: new Date().toISOString(), ...structuredClone(given) };
      if (event.kind === "prompt" && !event.promptId && !event.source) event.promptId = newPromptId();
      r.entries.push({ mid: newMessageId(), event });
    }
  }

  const open = new Set(); // the sessions that run: { is(sessionId), there(act) }

  return {
    ...(programs ? { programs } : {}),
    /** What someone does to a session on claude.ai (test and demo seam; see the header). */
    fromClaudeAi(sessionId, act) {
      const found = [...open].find((s) => s.is(sessionId));
      if (!found) throw new Error("no such running session");
      return found.there(act ?? {});
    },

    // ---- what another process does (test and demo seams; see the header) ----
    hold(sessionId, status = "busy") {
      assertSessionId(sessionId);
      checkStatus(status);
      registry ??= new Map();
      registry.set(sessionId, status);
    },
    release(sessionId) {
      registry ??= new Map();
      registry.delete(sessionId);
    },
    forgetRegistry() {
      registry = null;
    },
    writeElsewhere(sessionId, events) {
      append(sessionId, events);
    },
    branchElsewhere(sessionId, keep, events = []) {
      assertSessionId(sessionId);
      const r = recordFor(sessionId);
      if (!r) throw new Error(`Session ${sessionId} not found`);
      if (!Number.isInteger(keep) || keep < 1 || keep > r.entries.length) throw new Error("keep is how many events of the transcript stay");
      r.entries = r.entries.slice(0, keep);
      append(sessionId, events);
    },

    /** Whether another process holds each session (see the header): Map(sessionId -> { held, status? }). */
    async heldElsewhere(entries = []) {
      const out = new Map();
      for (const e of entries) {
        const id = e?.sessionId;
        if (typeof id !== "string") continue;
        if (!registry) out.set(id, { held: null });
        else if (registry.has(id)) out.set(id, { held: true, ...(registry.get(id) ? { status: registry.get(id) } : {}) });
        else out.set(id, { held: false });
      }
      return out;
    },

    signIn(on = true) {
      signedIn = on;
    },

    /** The part of the Claude adapter's inspect() that the check before a start reads: whose login it is, as accountInfo() says it. */
    async inspect() {
      return { account: signedIn ? { apiProvider: "firstParty", subscriptionType: "Fake plan" } : { apiProvider: "firstParty", tokenSource: "none" } };
    },

    async capabilities({ connection } = {}) {
      let kind = "login";
      try {
        kind = connections?.resolve(connection).kind ?? "login";
      } catch { /* it cannot be used: a session on it is refused */ }
      return { modes: [...MODES], models: MODELS.filter((m) => kind !== "gateway" || m.id !== "opus").map((m) => ({ ...m, efforts: [...m.efforts] })), commands: offeredCommands(FAKE_COMMANDS) };
    },

    /** What `/` offers in a session started in `cwd`: the commands of capabilities() and one that names the folder (see the header). */
    async commandsIn(cwd) {
      const base = offeredCommands(FAKE_COMMANDS);
      if (typeof cwd !== "string" || !cwd) return base;
      const name = path.basename(cwd).toLowerCase().replace(/[^a-z0-9_.-]+/g, "-").replace(/^-+|-+$/g, "") || "folder";
      return [...base, { name: `project-${name}`, description: `A skill of the folder ${cwd}`, argumentHint: "<what>" }];
    },

    /** Past sessions, newest first: the given ones, and the sessions this adapter has run or forked (once they have a prompt). */
    async listSessions({ limit, offset = 0 } = {}) {
      const known = new Set(past.map((p) => p.sessionId));
      const own = [...records.values()]
        .filter((r) => !known.has(r.sessionId) && r.entries.some((x) => x.event.kind === "prompt"))
        .map((r) => ({ sessionId: r.sessionId, cwd: r.cwd, title: titleOf(r), updatedAt: lastTs(r), startedIn: r.startedIn, ...(r.customTitle ? { customTitle: r.customTitle } : {}) }));
      const given = past.map(({ events, ...entry }) => {
        const r = records.get(entry.sessionId);
        return { ...entry, ...(r && lastTs(r) ? { updatedAt: lastTs(r) } : {}) };
      });
      const all = [...given, ...own].sort((x, y) => Date.parse(y.updatedAt) - Date.parse(x.updatedAt));
      return limit === undefined ? all.slice(offset) : all.slice(offset, offset + limit);
    },

    /** One past session's events (copies: a caller may change them). */
    async history(sessionId) {
      assertSessionId(sessionId);
      const r = records.get(sessionId);
      if (r) return r.entries.map((x) => structuredClone(x.event));
      const found = past.find((p) => p.sessionId === sessionId);
      if (!found) throw new Error("no such past session");
      return structuredClone(found.events);
    },

    /** Renames a session that is not live. Resolves to the title as stored. */
    async renameSession(sessionId, title) {
      assertSessionId(sessionId);
      const clean = checkTitle(title);
      storeTitle(sessionId, clean);
      return clean;
    },

    async forkPoint(sessionId, promptId) {
      assertSessionId(sessionId);
      return forkPoint(sessionId, promptId);
    },

    async forkSession(sessionId, options = {}) {
      const title = options.title === undefined ? undefined : checkTitle(options.title); // as claude.js: checked before anything is made
      return forkSession(sessionId, { ...options, title });
    },

    /** Throws what open() would throw for these options, without opening anything. */
    checkOptions({ mode, cwd } = {}) {
      if (mode != null) checkMode(mode);
      if (cwd) programs?.check(cwd);
    },

    open(opts = {}) {
      const { cwd, resume = null } = opts;
      if (!cwd) throw new Error("open() needs a cwd");
      if (resume !== null) assertSessionId(resume);
      const mode0 = opts.mode ?? "default";
      checkMode(mode0);
      const connection = connections ? connections.resolve(opts.connection) : null;
      const starts = programs?.check(cwd) ?? "none";
      let id = resume ?? randomUUID(); // /clear starts a new one
      const info = { cwd, mode: mode0, model: opts.model ?? "haiku" };
      if (opts.effort) info.effort = opts.effort;

      const events = createChannel();
      const queue = [];
      const pending = new Map(); // requestId -> { spec, name, input, resolve(decision) }
      const decisions = []; // what the SDK would have been given back, for a test
      let modeBeforePlan = mode0 === "plan" ? "default" : mode0;
      let stopped = false; // the user interrupted the running turn
      let stoppedThere = false; // and that was on claude.ai
      let busy = false;
      let closed = false;
      let ac = null;
      let seq = 0;
      // Status (E3): what the keywords `tasks`, `background` and `status` and the commands /compact and /clear work on.
      let taskList = []; // [{ id, text, status }]
      const bgTasks = new Map(); // task id -> { label, running, timer }
      let tracking = false; // a `status` turn happened: turns now carry usage and a context reading
      let costUsd = 0;
      let turns = 0;
      let contextUsed = 12_000;
      const CONTEXT_MAX = 200_000;

      const ev = (kind, fields = {}, agentId = null, parentAgentId = null) => ({ sessionId: id, agentId, parentAgentId, ts: nowIso(), kind, ...fields });
      const emit = (kind, fields, agentId, parentAgentId) => {
        const e = ev(kind, fields, agentId, parentAgentId);
        events.push(e);
        remember(e, cwd, info.model);
      };
      // On claude.ai: what stands in for Claude Code's own switch, and the rest as in the Claude adapter.
      const program = {
        enableRemoteControl(on) {
          return new Promise((resolve, reject) => {
            if (on ? madeUp.never : madeUp.offFails) return;
            if (!on) return resolve();
            clock.setTimeout(() => {
              if (madeUp.refuse) reject(typeof madeUp.refuse === "string" ? new Error(madeUp.refuse) : Object.assign(new Error(madeUp.refuse.message ?? ""), madeUp.refuse));
              else resolve({ session_url: MADE_UP_LINK });
            }, CONNECT_MS);
          });
        },
      };
      const refusal = (query) => refusalHere({ connection: connection ?? { kind: "login" }, query });
      const say = (message) => emit("notice", { message });
      const claudeAi = createClaudeAi({
        start: async () => program,
        running: () => program,
        refuse: refusal,
        emit: (fields) => emit("claude_ai", fields),
        say,
        redact: connections?.redact,
        folder: path.basename(cwd),
        ...(madeUp.onMs ? { onMs: madeUp.onMs } : {}),
        ...(madeUp.offMs ? { offMs: madeUp.offMs } : {}),
      });
      let turnPrompt = null; // the promptId of the turn that is running: what its file changes belong to
      const announce = (setFrom = null) => emit("session", { ...info, ...(setFrom ? { setFrom } : {}) });
      announce();
      if (starts === "no") say(NO_WORDS);
      let saidConnection = "";
      const sayConnection = (report) => {
        if (JSON.stringify(report) !== saidConnection) emit("connection", report);
        saidConnection = JSON.stringify(report);
      };
      if (connection) sayConnection(describeChosen(connection));
      /** What the session "runs on": what Claude Code's accountInfo() would say for the connection, or for another one. */
      const reportConnection = (differs) => {
        const key = { apiKeySource: "ANTHROPIC_API_KEY" };
        const token = { tokenSource: "ANTHROPIC_AUTH_TOKEN" };
        const { kind, header, provider } = connection;
        const right = kind === "login" ? { subscriptionType: "Fake plan" } : kind === "cloud" ? { apiProvider: provider } : kind === "anthropic" || header === "x-api-key" ? key : token;
        sayConnection({ name: connection.name, ...describeReport(connection, differs ? (kind === "login" ? key : { subscriptionType: "Fake plan" }) : right) });
      };
      let differs = false;

      const wait = (ms) =>
        new Promise((resolve, reject) => {
          if (ac.signal.aborted) return reject(ABORT);
          const t = clock.setTimeout(() => {
            ac.signal.removeEventListener("abort", onAbort);
            resolve();
          }, ms);
          const onAbort = () => {
            clock.clearTimeout(t);
            reject(ABORT);
          };
          ac.signal.addEventListener("abort", onAbort, { once: true });
        });

      async function stream(text, perChunk = delayMs, agentId = null, parent = null) {
        for (const chunk of text.match(/\S+\s*/g) ?? []) {
          await wait(perChunk);
          emit("text_delta", { text: chunk }, agentId, parent);
        }
        emit("text", { text }, agentId, parent);
      }

      async function think(text) {
        for (const chunk of text.match(/\S+\s*/g) ?? []) {
          await wait(delayMs);
          emit("thinking_delta", { text: chunk });
        }
        emit("thinking", { text });
      }

      /**
       * One tool step. `approval`: ask first, as a request of type `kind` ("tool", "question" or "plan").
       * `allowResult(decision)` is the result text when it ran; `onAllow(decision)` runs just before it.
       */
      async function tool(name, input, { detail = null, result = "ok", ok = true, approval = false, kind = "tool", suggestions = [], allowResult, onAllow, agentId = null, parent = null, ms = stepMs } = {}) {
        const callId = `fake-call-${++seq}`;
        emit("tool", { callId, name, input, detail }, agentId, parent);
        let decision = { behavior: "allow", updatedInput: input };
        if (approval) {
          const requestId = `fake-req-${++seq}`;
          const { shown, raw } = describeSuggestions(suggestions);
          const questions = kind === "question" ? normalizeQuestions(input) : undefined;
          const title = { question: "Claude has a question for you", plan: "Claude wants your approval for a plan" }[kind] ?? `Claude wants to use ${name}`;
          emit(
            "request",
            { requestId, type: kind, tool: name, input, title, description: detail, suggestions: shown, ...(questions ? { questions } : {}), ...(kind === "plan" ? { plan: input.plan } : {}), callId },
            agentId,
            parent,
          );
          try {
            decision = await new Promise((resolve, reject) => {
              pending.set(requestId, { spec: { type: kind, input, questions, suggestions: raw }, name, input, resolve });
              if (ac.signal.aborted) return reject(ABORT);
              ac.signal.addEventListener("abort", () => reject(ABORT), { once: true });
            });
          } catch (e) {
            // Stopped on claude.ai: Claude Code says only that it is not asked any more, and gives the step no answer.
            if (pending.delete(requestId)) emit("request_closed", { requestId, allowed: stoppedThere ? null : false }, agentId, parent);
            throw e;
          }
          emit("request_closed", { requestId, allowed: decision.there ? null : decision.behavior === "allow" }, agentId, parent);
        }
        const there = decision.there ? { answeredAt: "claude.ai", allowed: decision.behavior === "allow" } : {};
        if (decision.behavior !== "allow") {
          emit("tool_result", { callId, ok: false, result: decision.message, ...there }, agentId, parent);
          return { ran: false, callId, decision };
        }
        if (decision.fails) {
          await wait(ms);
          emit("tool_result", { callId, ok: false, result: "Exit code 1", ...there }, agentId, parent);
          return { ran: true, callId, decision };
        }
        onAllow?.(decision);
        await wait(ms);
        emit("tool_result", { callId, ok, result: allowResult ? allowResult(decision) : result, ...there }, agentId, parent);
        return { ran: true, callId, decision };
      }

      /** A Write that was allowed: a change the next rewind to an earlier prompt can put back. */
      function writeChange(file, content) {
        const t = trackOf(id);
        const before = currentContent(t, file);
        t.changes.push({ promptId: turnPrompt, file, before, after: content });
        t.files.set(file, content);
        if (writeFiles) {
          fs.mkdirSync(path.dirname(file), { recursive: true });
          fs.writeFileSync(file, content);
        }
      }

      /** A message sent mid-turn is read now. */
      function readQueued() {
        // What Claude Code makes a turn of its own about (an `auto` entry) waits for the turn to end.
        for (const q of queue.filter((x) => !x.auto)) {
          queue.splice(queue.indexOf(q), 1);
          emit("prompt", { text: q.text, queueId: q.queueId, ...(q.sentFrom ? { sentFrom: q.sentFrom } : {}), ...(q.images?.length ? { images: describeImages(q.images) } : {}) });
        }
      }

      let turnStatus = false;

      async function script(text) {
        turnStatus = false;
        if (demo && !/^fake\s/i.test(text)) {
          if (connection) reportConnection(false);
          const step = async (...a) => {
            const r = await tool(...a);
            readQueued();
            return r;
          };
          const last = await demo({ cwd, text, tool: step, say: (t, per = 25) => stream(t, per), sleep: wait });
          if (last.failed) {
            emit("turn_error", { message: last.failed });
            return false;
          }
          await stream(last, 28);
          return true;
        }
        const has = (w) => new RegExp(`\\b${w}\\b`, "i").test(text);
        let reply = `You said: ${JSON.stringify(text)}. This is the fake adapter.`;
        if (has("think")) await think("Let me think about what is being asked, then answer plainly.");
        if (has("unknown")) emit("unknown", { raw: { type: "fake_unknown_message", note: "a message type the adapter does not know" } });
        if (has("agent")) {
          const call = await (async () => {
            const callId = `fake-call-${++seq}`;
            const taskId = `fake-agent-${++seq}`;
            emit("tool", { callId, name: "Agent", input: { description: "Count entries", subagent_type: "general-purpose", prompt: "Run ls and count the entries." }, detail: "Count entries" });
            emit("spawn", { callId, name: "general-purpose", detail: "Count entries", prompt: "Run ls and count the entries." }, taskId, null);
            await tool("Bash", { command: "ls | wc -l" }, { detail: "ls", result: "3", agentId: taskId, parent: null });
            emit("agent_end", { ok: true, result: "There are 3 entries." }, taskId, null);
            emit("tool_result", { callId, ok: true, result: "There are 3 entries." });
            return callId;
          })();
          void call;
          reply = "The subagent counted 3 entries.";
        }
        if (has("question")) {
          const r = await tool("AskUserQuestion", FAKE_QUESTIONS, {
            detail: "2 questions",
            approval: true,
            kind: "question",
            allowResult: (d) => answeredText(d.updatedInput.answers),
          });
          reply = r.ran ? `You answered: ${Object.values(r.decision.updatedInput.answers).join("; ")}.` : "No answer was given, so I carried on without one.";
        }
        if (has("plan")) {
          const r = await tool("ExitPlanMode", FAKE_PLAN, {
            detail: "plan",
            approval: true,
            kind: "plan",
            onAllow: (d) => {
              // Approving leaves plan mode: for the mode it was in before, or the one the answer chose.
              const chosen = d.updatedPermissions?.find((u) => u.type === "setMode")?.mode;
              const next = chosen ?? (info.mode === "plan" ? modeBeforePlan : info.mode);
              if (next !== info.mode) {
                info.mode = next;
                announce();
              }
            },
            allowResult: () => `User has approved your plan. You can now start coding.\n\n## Approved Plan:\n${FAKE_PLAN.plan}`,
          });
          reply = r.ran ? `The plan is approved; the mode is now ${info.mode}.` : `The plan was not approved: ${r.decision.message}`;
        }
        if (has("suggest")) {
          const r = await tool("Bash", { command: "touch fake-allowed.txt", description: "Create an empty file" }, {
            detail: "touch",
            approval: true,
            suggestions: fakeSuggestions(cwd),
            result: "(Bash completed with no output)",
            onAllow: (d) => {
              for (const u of d.updatedPermissions ?? []) {
                if (persistRules && u.type === "addRules" && (u.destination === "localSettings" || u.destination === "projectSettings")) writeRules(cwd, u);
              }
            },
          });
          reply = r.ran ? "Done: fake-allowed.txt was created." : "The command was denied, so I did not run it.";
        }
        if (has("write")) {
          // `file=<name>` and `text=<word>` choose the file and what is written (see "Session acts"); the defaults are fake.txt and a.
          const name = /\bfile=([\w.-]+)/i.exec(text)?.[1] ?? "fake.txt";
          const content = /\btext=(\S+)/i.exec(text)?.[1] ?? "a";
          const file = `${cwd}/${name}`;
          const r = await tool("Write", { file_path: file, content }, { detail: name, approval: true, result: "The file has been written successfully.", onAllow: () => writeChange(file, content) });
          reply = r.ran ? `I wrote ${name}.` : "The Write was denied by the user, so I stopped.";
        }
        if (has("fail")) {
          await tool("Bash", { command: "false" }, { detail: "false", ok: false, result: "Exit code 1" });
          reply = "That step failed (exit code 1).";
        }
        if (has("tasks")) {
          const say = (list) => emit("tasks", { tasks: list.map((t) => ({ ...t })) });
          for (const subject of ["say-hi", "say-ho", "say-hum"]) {
            const n = taskList.length + 1;
            await tool("TaskCreate", { subject, description: `${subject} task` }, { detail: null, result: `Task #${n} created successfully: ${subject}` });
            taskList = [...taskList, { id: String(n), text: subject, status: "pending" }];
            say(taskList);
          }
          for (const [taskId, status] of [["1", "in_progress"], ["1", "completed"], ["2", "in_progress"]]) {
            await tool("TaskUpdate", { taskId, status }, { detail: null, result: `Updated task #${taskId} status` });
            taskList = taskList.map((t) => (t.id === taskId ? { ...t, status } : t));
            say(taskList);
          }
          reply = "The task list is up to date.";
        }
        if (has("background")) {
          const taskId = `fake-bg-${++seq}`;
          const label = "Run sleep 60 in background";
          await tool("Bash", { command: "sleep 60", description: label, run_in_background: true }, { detail: "sleep", result: `Command running in background with ID: ${taskId}.` });
          const timer = setTimeout(() => backgroundEnded(taskId), backgroundMs);
          timer.unref?.();
          bgTasks.set(taskId, { label, running: true, timer });
          emit("background", { taskId, taskKind: "bash", label, running: true, startedAt: new Date().toISOString() });
          reply = "started";
        }
        if (has("mismatch")) differs = true;
        if (connection) reportConnection(differs);
        if (has("status")) {
          turnStatus = true;
          if (!info.plan) {
            info.plan = "Fake plan";
            announce();
          }
        }
        if (has("limit")) emit("limits", { text: `five_hour: allowed_warning, utilization 0.92, resets ${new Date(Date.now() + 3_600_000).toISOString()}` });
        if (has("slow")) {
          await stream("Working through this slowly, one careful step at a time, so there is time to interrupt me or to send another message.", slowMs);
          await tool("Bash", { command: "sleep 2; echo one" }, { detail: "sleep", result: "one" });
          readQueued();
          await tool("Bash", { command: "sleep 2; echo two" }, { detail: "sleep", result: "two" });
          readQueued();
          reply = "Both steps finished.";
        }
        if (has("error")) {
          emit("turn_error", { message: "The fake adapter was asked to fail." });
          return false;
        }
        await stream(reply);
        return true;
      }

      /** The end of a turn; once a `status` turn has happened it also says the cost so far and how full the context is. */
      function endTurn(counts) {
        if (!tracking) return emit("turn_end", { ok: true });
        if (counts) {
          turns++;
          costUsd = Math.round((costUsd + 0.0123) * 1e6) / 1e6;
          contextUsed += 1_500;
        }
        emit("turn_end", { ok: true, usage: { costUsd, turns } });
        emit("context", { used: contextUsed, max: CONTEXT_MAX, percent: Math.round((contextUsed / CONTEXT_MAX) * 100) });
      }

      /** A background task ran to its end: it is marked, and Claude Code makes a turn of its own about it. */
      function backgroundEnded(taskId) {
        const b = bgTasks.get(taskId);
        if (!b?.running || closed) return;
        b.running = false;
        emit("background", { taskId, running: false });
        const entry = { text: `Background command "${b.label}" completed`, queueId: null, images: [], auto: true };
        if (busy) queue.push(entry); // read when the running turn is over; it was not typed, so there is no `queued`
        else run(entry);
      }

      async function turn({ text, queueId = null, images = [], auto = false, sentFrom = null }) {
        ac = new AbortController();
        stopped = stoppedThere = false;
        try {
          const name = slashName(text);
          if (auto) {
            emit("prompt", { text, queueId: null, source: "task-notification" });
            await stream("The background command finished.");
            endTurn(true);
            return;
          }
          // Sent from here, it disconnects first: the next conversation would go up under the same session. Asked for there, it stays connected.
          if (name === "clear" && !sentFrom && claudeAi.on) {
            if (!(await claudeAi.disconnect()).confirmed) {
              if (queueId) emit("unqueued", { text, queueId, reason: "The session may still be connected to claude.ai" });
              return emit("turn_error", { message: `Not sent: ${text.trim()}` });
            }
            say(WORDS.cleared);
          }
          if (name === "clear") {
            // No prompt row, as in the real thing: the old conversation ends and a new session id begins.
            for (const [taskId, b] of bgTasks) {
              if (!b.running) continue;
              clearTimeout(b.timer);
              b.running = false;
              emit("background", { taskId, running: false });
            }
            emit("cleared", queueId ? { queueId } : {});
            id = randomUUID();
            announce();
            taskList = [];
            costUsd = 0;
            turns = 0;
            contextUsed = 3_000;
            endTurn(false);
            return;
          }
          // A message read mid-turn (queueId) has no row of its own in a transcript, so it has no id to fork or rewind at.
          const promptId = queueId ? null : newPromptId();
          if (promptId) {
            trackOf(id).prompts.push(promptId);
            turnPrompt = promptId;
          }
          emit("prompt", { text, queueId, ...(promptId ? { promptId } : {}), ...(sentFrom ? { sentFrom } : {}), ...(images.length ? { images: describeImages(images) } : {}) });
          if (name === "compact") {
            const before = contextUsed;
            contextUsed = Math.round(before * 0.3);
            emit("compacted", { trigger: "manual", before, after: contextUsed });
            tracking = true;
            endTurn(false);
            return;
          }
          if (name && (LOCAL_NAMES[name] || name === "hello")) {
            // A command: its own reply, never chosen by the words in it.
            const arg = text.trim().split(/\s+/).slice(1).join(" ");
            emit("text", { text: LOCAL_NAMES[name] ? LOCAL_OUTPUT[LOCAL_NAMES[name]] : `Hello, ${arg || "world"}! (the fake's custom command)` });
            emit("turn_end", { ok: true });
            return;
          }
          if (!signedIn && (connection?.kind ?? "login") === "login") {
            emit("text", { text: "Not logged in · Please run /login" });
            emit("turn_end", { ok: false });
            return;
          }
          const ended = await script(text);
          if (ended) {
            if (turnStatus) tracking = true;
            endTurn(turnStatus);
          }
        } catch (e) {
          if (e !== ABORT) throw e;
          emit("turn_end", stopped ? { ok: false, stopped: true } : { ok: false });
        }
      }

      async function run(first) {
        busy = true;
        try {
          let next = first;
          while (next !== undefined && !closed) {
            await turn(next);
            next = queue.shift();
          }
        } finally {
          busy = false;
        }
      }

      const firstId = id;
      /** See fromClaudeAi() in the header. */
      function there({ say: text, from = "claude.ai", answer, fails = false, mode, model, effort, stop, state, taken = false }) {
        if (closed || !claudeAi.open) throw new Error("the session is not connected to claude.ai");
        if (typeof text === "string") {
          const entry = { text, queueId: null, images: [], sentFrom: from };
          if (busy) queue.push(entry);
          else run(entry);
        } else if (answer === "allow" || answer === "deny") {
          const [requestId, p] = pending.entries().next().value ?? [];
          if (!p) throw new Error("no request waits");
          pending.delete(requestId);
          const answers = p.spec.questions ? { answers: Object.fromEntries(p.spec.questions.map((q) => [q.question, q.options[0].label])) } : {};
          const decision = answer === "allow" ? resolveAnswer(p.spec, { allow: true, ...answers }) : { behavior: "deny", message: "The user doesn't want to proceed with this tool use." };
          p.resolve({ ...decision, there: true, fails });
        } else if (mode !== undefined) {
          checkMode(mode);
          if (mode === info.mode) return;
          if (mode === "plan") modeBeforePlan = info.mode;
          info.mode = mode;
          announce();
          announce("claude.ai"); // as Claude Code does it: the mode, and then that it was set there
        } else if (model !== undefined || effort !== undefined) {
          Object.assign(info, model !== undefined ? { model } : {}, effort !== undefined ? { effort } : {});
          announce("claude.ai");
        } else if (stop === true) {
          stopped = stoppedThere = true;
          ac?.abort();
        } else if (state === "reconnecting" || state === "connected") claudeAi.saw({ stands: state });
        else if (state === "failed") claudeAi.saw({ stands: "lost", ...(taken ? { why: WORDS.taken } : {}) });
        else throw new Error("fromClaudeAi takes one of say, answer, mode, model, effort, stop and state");
      }
      const running = { is: (x) => x === id || x === firstId, there };
      open.add(running);

      return {
        events,

        claudeAi: {
          /** As the Claude adapter says it: whether it can be done, and the names of the saved keys that stand in what was said. */
          check() {
            const why = refusal(program);
            if (why) return { can: false, why };
            const named = (list) => {
              const finder = connections?.keyFinder?.();
              finder?.push(JSON.stringify(list.map((r) => r.entries.map((x) => x.event))));
              return finder?.found() ?? [];
            };
            const keys = named([records.get(id)].filter(Boolean));
            const keysBeside = named([...records.values()].filter((r) => r.cwd === cwd && r.sessionId !== id)).filter((name) => !keys.includes(name));
            return { can: true, keys, ...(keysBeside.length ? { keysBeside } : {}), ...(madeUp.unread ? { unread: true } : {}) };
          },
          connect: (options) => claudeAi.connect(options),
          disconnect: () => claudeAi.disconnect(),
        },

        get sessionId() {
          return id;
        },
        decisions,

        /** Ends a running background task of this session at once; no turn follows. Throws for any other id. */
        async stopTask(taskId) {
          const b = bgTasks.get(taskId);
          if (!b?.running) throw new Error("no such running task");
          clearTimeout(b.timer);
          b.running = false;
          emit("background", { taskId, running: false });
        },

        send(text, options) {
          if (closed) throw new Error("the session is closed");
          const images = checkImages(options?.images);
          checkCommand(text);
          if (busy) {
            const queueId = `fake-q${++seq}`;
            queue.push({ text, queueId, images });
            emit("queued", { text, queueId });
          } else run({ text, queueId: null, images });
        },

        async commands() {
          return offeredCommands(FAKE_COMMANDS);
        },

        async interrupt() {
          stopped = true;
          ac?.abort();
        },

        answer(requestId, answer) {
          const p = pending.get(requestId);
          if (!p) return;
          const decision = resolveAnswer(p.spec, answer); // throws AnswerRefused: the request stays open
          pending.delete(requestId);
          decisions.push({ tool: p.name, input: p.input, result: decision });
          p.resolve(decision);
        },

        /** Renames this session: a `title` event. Refused before it has said anything (as the Claude adapter refuses). */
        async rename(title) {
          if (closed) throw new Error("the session is closed");
          const clean = checkTitle(title);
          if (!recordFor(id)) throw new ActRefused("A session cannot be renamed before its first prompt.", "not_started");
          storeTitle(id, clean);
          emit("title", { title: clean });
          return clean;
        },

        /** The dry run says which files a rewind to `promptId` would change; without it they are put back. Sends no prompt. */
        async rewindFiles(promptId, { dryRun = false } = {}) {
          if (closed) throw new Error("the session is closed");
          return rewindFiles(id, promptId, { dryRun });
        },

        async setMode(mode) {
          checkMode(mode);
          if (mode === "plan" && info.mode !== "plan") modeBeforePlan = info.mode;
          info.mode = mode;
          announce();
        },

        async setModel(model, effort) {
          info.model = model;
          if (effort !== undefined && effort !== null) info.effort = effort;
          announce();
        },

        async close() {
          if (closed) return;
          for (const q of queue.splice(0)) if (!q.auto && !q.sentFrom) emit("unqueued", { text: q.text, queueId: q.queueId, reason: "The session was closed" });
          for (const b of bgTasks.values()) clearTimeout(b.timer);
          claudeAi.ended();
          open.delete(running);
          closed = true;
          ac?.abort();
          await new Promise((r) => setImmediate(r)); // let an aborted turn close its request
          events.end();
        },
      };
    },
  };
}
