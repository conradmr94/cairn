import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initialState, reduce } from "../src/session/state.js";
import { createAdapter as createFake } from "../src/adapter/fake.js";

// The adapter's pure mapper (E2). It is not on this branch: T12 skips until it is merged.
// If E2 names it differently, this block is the one place to change.
const MAPPER_MODULE = "../src/adapter/claude-map.js";
const MAPPER_EXPORT = "createMapper"; // createMapper() -> { map(sdkMessage) -> SessionEvent[] }
const mapperModule = await import(MAPPER_MODULE).catch((err) => {
  if (err?.code === "ERR_MODULE_NOT_FOUND" && String(err.message).includes("claude-map")) return null;
  throw err;
});

// ---- helpers ----------------------------------------------------------------------------------

let clock = 0;
/** A SessionEvent with the common fields filled in. */
const ev = (kind, fields = {}) => ({
  sessionId: "s1",
  agentId: null,
  parentAgentId: null,
  ts: new Date(Date.UTC(2026, 11, 6, 10, 0, clock++)).toISOString(),
  kind,
  ...fields,
});

const run = (events, state = initialState({ id: "s1", cwd: "/work" })) => events.reduce(reduce, state);

const deepFreeze = (v) => {
  if (v && typeof v === "object" && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const k of Object.keys(v)) deepFreeze(v[k]);
  }
  return v;
};

const tool = (callId, name = "Bash", detail = "ls", input = { command: "ls" }, extra = {}) =>
  ev("tool", { callId, name, input, detail, ...extra });
const result = (callId, ok, text = "", extra = {}) => ev("tool_result", { callId, ok, result: text, ...extra });
const req = (requestId, extra = {}) =>
  ev("request", { requestId, type: "tool", tool: "Write", input: { file_path: "/work/a.txt" }, title: "Write a.txt", description: null, suggestions: [], ...extra });

// ---- T8 to T11 --------------------------------------------------------------------------------

test("deltas fold into one reply", () => {
  let s = run([ev("prompt", { text: "hi" }), ev("text_delta", { text: "Hel" })]);
  assert.deepEqual(s.live, { text: "Hel", thinking: "" });
  s = run([ev("text_delta", { text: "lo, " }), ev("text_delta", { text: "world" })], s);
  assert.equal(s.live.text, "Hello, world");
  assert.equal(s.items.filter((i) => i.type === "reply").length, 0, "no reply item until the whole text arrives");

  s = run([ev("text", { text: "Hello, world" })], s);
  assert.equal(s.live, null);
  const replies = s.items.filter((i) => i.type === "reply");
  assert.equal(replies.length, 1);
  assert.equal(replies[0].text, "Hello, world");
  assert.equal(replies[0].agentId, null);
});

test("deltas fold into one reply: thinking fills live.thinking and is cleared by the whole block", () => {
  let s = run([ev("prompt", { text: "hi" }), ev("thinking_delta", { text: "hm" }), ev("thinking_delta", { text: "m" })]);
  assert.deepEqual(s.live, { text: "", thinking: "hmm" });
  s = run([ev("thinking", { text: "hmm" }), ev("text_delta", { text: "ok" })], s);
  assert.deepEqual(s.live, { text: "ok", thinking: "" });
  s = run([ev("text", { text: "ok" })], s);
  assert.equal(s.live, null);
  assert.equal(s.items.filter((i) => i.type === "reply").length, 1);
});

test("a request sets waiting", () => {
  let s = run([ev("prompt", { text: "write it" }), tool("c1", "Write", "a.txt", { file_path: "/work/a.txt" })]);
  assert.equal(s.phase, "working");

  s = run([req("r1")], s);
  assert.equal(s.phase, "waiting");
  assert.equal(s.requests.length, 1);
  assert.equal(s.requests[0].requestId, "r1");
  assert.equal(s.requests[0].tool, "Write");
  assert.deepEqual(s.requests[0].input, { file_path: "/work/a.txt" });

  s = run([ev("request_closed", { requestId: "r1", allowed: true })], s);
  assert.deepEqual(s.requests, []);
  assert.equal(s.phase, "working");
});

test("a request sets waiting: two requests keep it waiting until both close", () => {
  let s = run([ev("prompt", { text: "go" }), req("r1"), req("r2")]);
  s = run([ev("request_closed", { requestId: "r1", allowed: true })], s);
  assert.equal(s.phase, "waiting");
  assert.deepEqual(s.requests.map((r) => r.requestId), ["r2"]);
  s = run([ev("request_closed", { requestId: "r2", allowed: false })], s);
  assert.equal(s.phase, "working");
  s = run([ev("request_closed", { requestId: "nope", allowed: true })], s);
  assert.equal(s.phase, "working", "closing an unknown request changes nothing");
});

test("a failed step sets failed", () => {
  let s = run([ev("prompt", { text: "go" }), tool("c1"), result("c1", false, "boom")]);
  assert.equal(s.phase, "failed");
  const step = s.items.find((i) => i.type === "step");
  assert.equal(step.ok, false);
  assert.equal(step.result, "boom");

  // The next step starting does not clear it; it succeeding does.
  s = run([tool("c2")], s);
  assert.equal(s.phase, "failed");
  s = run([result("c2", true, "fine")], s);
  assert.equal(s.phase, "working");

  // Or the turn ending does.
  s = run([tool("c3"), result("c3", false, "bad")], s);
  assert.equal(s.phase, "failed");
  s = run([ev("turn_end", { ok: true })], s);
  assert.equal(s.phase, "finished");
});

test("a failed step sets failed: a pending request still shows waiting, and the failure returns after it", () => {
  let s = run([ev("prompt", { text: "go" }), tool("c1"), result("c1", false, "boom"), req("r1")]);
  assert.equal(s.phase, "waiting");
  s = run([ev("request_closed", { requestId: "r1", allowed: true })], s);
  assert.equal(s.phase, "failed", "nothing has succeeded since the failure");
});

test("turn end sets finished", () => {
  let s = initialState({});
  assert.equal(s.phase, "idle", "no turn yet");
  s = run([ev("prompt", { text: "go" })], s);
  assert.equal(s.phase, "working");
  s = run([ev("text", { text: "done" }), ev("turn_end", { ok: true })], s);
  assert.equal(s.phase, "finished");
  assert.equal(s.live, null);

  s = run([ev("prompt", { text: "again" })], s);
  assert.equal(s.phase, "working", "a new prompt starts a new turn");
  s = run([ev("turn_end", { ok: false })], s);
  assert.equal(s.phase, "finished", "an interrupted turn is finished too");
  assert.equal(s.turnOk, false);
});

// ---- the rest of the reducer's duties ---------------------------------------------------------

test("a queued message waits in the queue until its prompt arrives", () => {
  let s = run([ev("prompt", { text: "first" }), ev("queued", { text: "second" }), ev("queued", { text: "third" })]);
  assert.deepEqual(s.queue, ["second", "third"]);
  s = run([ev("prompt", { text: "second" })], s);
  assert.deepEqual(s.queue, ["third"]);
  assert.deepEqual(s.items.filter((i) => i.type === "prompt").map((i) => i.text), ["first", "second"]);

  // Two identical queued messages: one prompt takes off one.
  s = run([ev("queued", { text: "again" }), ev("queued", { text: "again" }), ev("prompt", { text: "again" })], s);
  assert.deepEqual(s.queue, ["third", "again"]);
});

test("the title is the first prompt, shortened", () => {
  let s = run([ev("prompt", { text: "  Fix the\n  login   bug  " })]);
  assert.equal(s.title, "Fix the login bug");
  s = run([ev("prompt", { text: "something else" })], s);
  assert.equal(s.title, "Fix the login bug", "later prompts do not rename it");

  const long = run([ev("prompt", { text: "word ".repeat(100) })]);
  assert.ok(long.title.length <= 60, `title is ${long.title.length} characters`);
  assert.ok(long.title.endsWith("…"));
  assert.equal(initialState({}).title, null);
});

test("session events update id, cwd, mode, model and effort", () => {
  let s = initialState({});
  assert.equal(s.id, null);
  s = run([ev("session", { sessionId: "abc", cwd: "/w", mode: "default", model: "haiku", effort: null })], s);
  assert.deepEqual([s.id, s.cwd, s.mode, s.model, s.effort], ["abc", "/w", "default", "haiku", null]);
  s = run([ev("session", { sessionId: "abc", mode: "acceptEdits" })], s);
  assert.deepEqual([s.id, s.cwd, s.mode, s.model, s.effort], ["abc", "/w", "acceptEdits", "haiku", null], "fields not in the event stay");
  s = run([ev("session", { sessionId: "abc", model: "sonnet", effort: "high" })], s);
  assert.deepEqual([s.model, s.effort, s.mode], ["sonnet", "high", "acceptEdits"]);
  assert.equal(s.phase, "idle", "a session event is not a turn");
});

test("initialState takes what is known about the session", () => {
  const s = initialState({ id: "x", cwd: "/p", mode: "plan", model: "opus", effort: "max" });
  assert.deepEqual(
    { id: s.id, cwd: s.cwd, mode: s.mode, model: s.model, effort: s.effort, phase: s.phase },
    { id: "x", cwd: "/p", mode: "plan", model: "opus", effort: "max", phase: "idle" },
  );
  assert.deepEqual([s.items, s.requests, s.agents, s.queue, s.live, s.now, s.contextUsed], [[], [], [], [], null, null, null]);
  assert.equal(initialState().phase, "idle", "sessionInfo may be left out");
});

test("subagents: spawn and agent_end keep agents current and steps carry their agentId", () => {
  let s = run([
    ev("prompt", { text: "delegate" }),
    tool("call-agent", "Agent", "Count entries", { prompt: "count" }),
    ev("spawn", { agentId: "a1", parentAgentId: null, callId: "call-agent", name: "Agent", detail: "Count entries" }),
  ]);
  assert.equal(s.agents.length, 1);
  assert.deepEqual(
    { id: s.agents[0].id, parentAgentId: s.agents[0].parentAgentId, callId: s.agents[0].callId, task: s.agents[0].task, status: s.agents[0].status },
    { id: "a1", parentAgentId: null, callId: "call-agent", task: "Count entries", status: "running" },
  );
  assert.equal(s.items.filter((i) => i.type === "step").length, 1, "spawn after the tool event is not a second step");

  s = run([tool("sub-1", "Bash", "ls", { command: "ls" }, { agentId: "a1", parentAgentId: null }), result("sub-1", true, "0", { agentId: "a1" })], s);
  const sub = s.items.find((i) => i.id === "sub-1");
  assert.equal(sub.agentId, "a1");
  assert.equal(sub.ok, true);
  assert.equal(s.items.find((i) => i.id === "call-agent").agentId, null, "the Agent step belongs to the caller");

  s = run([ev("agent_end", { agentId: "a1", ok: true, result: "empty" }), result("call-agent", true, "report")], s);
  assert.equal(s.agents.length, 1);
  assert.deepEqual([s.agents[0].status, s.agents[0].ok, s.agents[0].result], ["done", true, "empty"]);

  s = run([ev("spawn", { agentId: "a2", parentAgentId: null, callId: "c9", name: "Agent", detail: "second" }), ev("agent_end", { agentId: "a2", ok: false, result: "died" })], s);
  assert.deepEqual(s.agents.map((a) => [a.id, a.status]), [["a1", "done"], ["a2", "failed"]]);
  assert.equal(s.items.find((i) => i.id === "c9").tool, "Agent", "a spawn with no earlier tool event still shows as a step");
});

test("now says in plain words what the agent is doing", () => {
  let s = initialState({});
  assert.equal(s.now, null);
  s = run([ev("prompt", { text: "go" })], s);
  assert.equal(typeof s.now, "string", "working but nothing to name yet");
  s = run([tool("c1", "Read", "token.ts", { file_path: "/w/token.ts" })], s);
  assert.equal(s.now, "Read token.ts");
  s = run([result("c1", true, "x")], s);
  s = run([ev("text_delta", { text: "so" })], s);
  assert.match(s.now, /reply|writing/i);
  s = run([req("r1", { title: "Write a.txt" })], s);
  assert.match(s.now, /waiting for you/i);
  s = run([ev("request_closed", { requestId: "r1", allowed: true }), ev("turn_end", { ok: true })], s);
  assert.equal(s.now, null);
});

test("unknown event kinds stay visible and nothing throws", () => {
  const before = run([ev("prompt", { text: "go" })]);
  let s = run([ev("unknown", { raw: { type: "brand_new", x: 1 } })], before);
  const u = s.items.at(-1);
  assert.equal(u.type, "unknown");
  assert.deepEqual(u.raw, { type: "brand_new", x: 1 });
  assert.equal(s.phase, before.phase);

  s = run([ev("banana", { x: 2 })], s);
  const b = s.items.at(-1);
  assert.equal(b.type, "unknown");
  assert.equal(b.kind, "banana");
  assert.equal(b.raw.x, 2, "the whole event is kept");

  assert.equal(reduce(s, null), s);
  assert.equal(reduce(s, {}), s, "an event with no kind is ignored");
  assert.doesNotThrow(() => reduce(s, ev("tool_result", { callId: "never-seen", ok: true, result: "r" })));
  const orphan = reduce(s, ev("tool_result", { callId: "never-seen", ok: true, result: "r" }));
  assert.ok(orphan.items.some((i) => i.id === "never-seen"), "a result with no step is kept visible");
});

test("a turn error is visible, ends the turn as failed, and the next prompt works", () => {
  let s = run([ev("prompt", { text: "go" }), ev("text_delta", { text: "part" }), ev("turn_error", { message: "stream died" })]);
  assert.equal(s.phase, "failed");
  assert.equal(s.live, null);
  assert.ok(s.items.some((i) => i.type === "error" && i.message === "stream died"));
  assert.ok(s.items.some((i) => i.type === "reply" && i.text === "part"), "text already shown is not lost");
  s = run([ev("prompt", { text: "retry" })], s);
  assert.equal(s.phase, "working");
});

test("reduce is pure: it never mutates its input", () => {
  const events = [
    ev("session", { cwd: "/w", mode: "default", model: "haiku", effort: null }),
    ev("prompt", { text: "go" }),
    ev("queued", { text: "later" }),
    ev("thinking_delta", { text: "t" }),
    ev("thinking", { text: "t" }),
    ev("text_delta", { text: "a" }),
    ev("text", { text: "a" }),
    tool("c1"),
    req("r1"),
    ev("request_closed", { requestId: "r1", allowed: true }),
    result("c1", false, "bad"),
    ev("spawn", { agentId: "a1", parentAgentId: null, callId: "c2", name: "Agent", detail: "d" }),
    tool("s1", "Bash", "ls", { command: "ls" }, { agentId: "a1" }),
    result("s1", true, "ok", { agentId: "a1" }),
    ev("agent_end", { agentId: "a1", ok: true, result: "r" }),
    ev("prompt", { text: "later" }),
    ev("unknown", { raw: { z: 1 } }),
    ev("weird"),
    ev("turn_error", { message: "x" }),
    ev("turn_end", { ok: false }),
  ];
  let s = deepFreeze(initialState({}));
  for (const e of events) {
    deepFreeze(e);
    const snapshot = JSON.stringify(s);
    const next = reduce(s, e); // would throw (ESM is strict) if it wrote to a frozen object
    assert.equal(JSON.stringify(s), snapshot, `input state changed by ${e.kind}`);
    s = deepFreeze(next);
  }
  // Same events, same result.
  assert.deepEqual(events.reduce(reduce, initialState({})), s);
});

test("state.js is browser-safe: no imports, no Node globals", () => {
  const src = readFileSync(new URL("../src/session/state.js", import.meta.url), "utf8");
  assert.doesNotMatch(src, /^\s*import\s/m);
  assert.doesNotMatch(src, /\brequire\s*\(/);
  assert.doesNotMatch(src, /\b(process|Buffer|__dirname|__filename)\b/);
});

// ---- T12 --------------------------------------------------------------------------------------

const FIXTURE_DIR = new URL("./fixtures/claude-session/", import.meta.url);
const readJsonl = (name) =>
  readFileSync(new URL(name, FIXTURE_DIR), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));

const resultText = (content) =>
  typeof content === "string" ? content
    : Array.isArray(content) ? content.filter((b) => b?.type === "text").map((b) => b.text).join("")
    : content == null ? "" : String(content);

/**
 * What Claude Code's own transcript says happened, in order: prompts, replies and steps.
 * A user row is a prompt unless it is a tool result or the harness's "[Request interrupted by user]" row.
 * A step's outcome comes from the tool_result row with the same tool_use id (is_error true is a failure).
 */
function fromTranscript(rows) {
  const outcome = new Map();
  for (const r of rows) {
    if (r.type !== "user" || !Array.isArray(r.message?.content)) continue;
    for (const b of r.message.content) {
      if (b?.type === "tool_result") outcome.set(b.tool_use_id, { ok: b.is_error !== true, result: resultText(b.content) });
    }
  }
  const seq = [];
  for (const r of rows) {
    const c = r.message?.content;
    if (r.type === "user") {
      if (r.interruptedByCancel || r.rowSource === "harness") continue;
      if (typeof c === "string") seq.push({ type: "prompt", text: c });
      else if (Array.isArray(c) && c.length && c.every((b) => b?.type === "text")) seq.push({ type: "prompt", text: c.map((b) => b.text).join("") });
    } else if (r.type === "assistant" && Array.isArray(c)) {
      for (const b of c) {
        if (b.type === "text" && b.text) seq.push({ type: "reply", text: b.text });
        if (b.type === "tool_use") seq.push({ type: "step", id: b.id, tool: b.name, input: b.input, ...(outcome.get(b.id) ?? { ok: null, result: null }) });
      }
    }
  }
  return seq;
}

/** The same shape, from the reduced state's items. */
const comparable = (item) =>
  item.type === "step"
    ? { type: "step", id: item.id, tool: item.tool, input: item.input, ok: item.ok, result: item.result }
    : { type: item.type, text: item.text };

// The stream shows a message sent mid-turn being read (a replayed user message); Claude Code's transcript
// file has no row for it. It is the one prompt the state has that the transcript does not.
const MID_TURN_MESSAGE = "After that, also say the word PINECONE.";

test("a real session reduces to what its transcript says", {
  skip: mapperModule ? false : "src/adapter/claude-map.js is not on this branch; run this after E2 and E3 are merged",
}, () => {
  assert.equal(typeof mapperModule[MAPPER_EXPORT], "function", `${MAPPER_MODULE} must export ${MAPPER_EXPORT}()`);
  const mapper = mapperModule[MAPPER_EXPORT]();

  const transcript = readJsonl("transcript.jsonl");
  const subTranscript = readJsonl("transcript-subagent.jsonl");
  const expected = fromTranscript(transcript);
  const expectedSub = fromTranscript(subTranscript).filter((i) => i.type === "step");

  // Guard the expectations themselves, so the comparison cannot pass on an empty or shrunken fixture.
  assert.deepEqual(
    ["prompt", "reply", "step"].map((t) => expected.filter((i) => i.type === t).length),
    [6, 6, 6],
    "the transcript holds 6 prompts, 6 replies and 6 main-agent steps",
  );
  assert.equal(expectedSub.length, 1);
  assert.equal(expected.some((i) => i.type === "prompt" && i.text === MID_TURN_MESSAGE), false);

  // Stream in, state out.
  let state = initialState({});
  for (const { m } of readJsonl("stream.jsonl")) for (const e of mapper.map(m)) state = reduce(state, e);

  // Prompts, replies and steps of the main agent, in order. Replies are compared in full.
  const main = state.items.filter((i) => i.agentId === null && ["prompt", "reply", "step"].includes(i.type));
  const mid = main.filter((i) => i.type === "prompt" && i.text === MID_TURN_MESSAGE);
  assert.equal(mid.length, 1, "the mid-turn message was read once");
  const got = main.filter((i) => i !== mid[0]).map(comparable);
  assert.deepEqual(got, expected);

  // The denied Write is a failed step with the refusal as its result; the allowed one succeeded.
  const writes = got.filter((i) => i.type === "step" && i.tool === "Write");
  assert.deepEqual(writes.map((w) => w.ok), [true, false]);
  assert.match(writes[1].result, /Denied by the user/);

  // The interrupted last turn: its partial reply is kept, the harness's interrupt row is not a prompt,
  // and the turn is over but did not end well.
  assert.equal(transcript.at(-1).interruptedByCancel, true, "the fixture's last turn was interrupted");
  assert.equal(got.at(-1).type, "reply");
  assert.equal(got.at(-1).text, "one");
  assert.equal(state.items.some((i) => i.type === "prompt" && /Request interrupted/.test(i.text)), false);
  assert.equal(state.phase, "finished");
  assert.equal(state.turnOk, false);

  // The subagent: one agent, finished, its own steps as its transcript has them.
  assert.equal(state.agents.length, 1);
  const agent = state.agents[0];
  assert.equal(agent.status, "done");
  const subSteps = state.items.filter((i) => i.type === "step" && i.agentId !== null);
  assert.ok(subSteps.every((i) => i.agentId === agent.id), "every subagent step carries that agent's id");
  assert.deepEqual(subSteps.map(comparable), expectedSub);
  const agentStep = got.find((i) => i.type === "step" && i.tool === "Agent");
  assert.ok(agentStep && agentStep.ok === true, "the Agent call itself is one step in the main agent's list");

  // Facts the session events must have carried, checked against the transcript's own rows.
  const first = transcript.find((r) => r.sessionId);
  assert.equal(state.id, first.sessionId);
  assert.equal(state.cwd, first.cwd);
  assert.equal(state.mode, transcript.find((r) => r.permissionMode).permissionMode);
  assert.equal(state.model, transcript.find((r) => r.type === "assistant").message.model);
  assert.equal(state.title, expected[0].text, "the title is the first prompt (short enough to need no cutting)");

  // Nothing left over.
  assert.deepEqual([state.queue, state.requests, state.live, state.now], [[], [], null, null]);
});

// ---- queued messages that are matched by id, and ones that are never sent ----------------------

test("a queued message is taken off by its id, not by its text", () => {
  // "x" was sent twice before the first was read: the first prompt is not the queued one.
  let s = run([ev("prompt", { text: "x", queueId: null }), ev("queued", { text: "x", queueId: "q1" }), ev("queued", { text: "y", queueId: "q2" }), ev("queued", { text: "x", queueId: "q3" })]);
  assert.deepEqual(s.queue, ["x", "y", "x"]);
  s = run([ev("prompt", { text: "x", queueId: "q3" })], s);
  assert.deepEqual(s.queue, ["x", "y"], "the id picks the entry, even though an earlier one has the same text");
  s = run([ev("prompt", { text: "x", queueId: "q1" }), ev("prompt", { text: "y", queueId: "q2" })], s);
  assert.deepEqual(s.queue, []);
  // A prompt that was never queued (queueId null) leaves the queue alone.
  s = run([ev("queued", { text: "z", queueId: "q4" }), ev("prompt", { text: "z", queueId: null })], s);
  assert.deepEqual(s.queue, ["z"]);
});

test("a queued message that will not be sent leaves the queue and is shown as not sent", () => {
  let s = run([ev("prompt", { text: "A" }), ev("queued", { text: "B", queueId: "q1" }), ev("queued", { text: "B", queueId: "q2" })]);
  s = run([ev("unqueued", { text: "B", queueId: "q1", reason: "Claude Code stopped" })], s);
  assert.deepEqual(s.queue, ["B"]);
  const notice = s.items.find((i) => i.type === "error" && /not sent/i.test(i.label));
  assert.ok(notice, "a visible notice");
  assert.match(notice.message, /B/);
  assert.match(notice.message, /Claude Code stopped/);
  // Not an unknown kind.
  assert.equal(s.items.some((i) => i.type === "unknown"), false);
  s = run([ev("unqueued", { text: "B", queueId: "q2", reason: "closed" })], s);
  assert.deepEqual(s.queue, []);
});

// ---- what the answers need from the state -------------------------------

test("a request keeps its questions, its plan and its suggestions", () => {
  const questions = [{ question: "Which fruit?", header: "Fruit", options: [{ label: "Apple", description: "a" }, { label: "Pear", description: "b" }], multiSelect: false }];
  const suggestions = [{ kind: "rule", label: 'Always allow the command "touch a"', destination: "localSettings", where: "this project, only for you (.claude/settings.local.json)" }];
  let s = run([
    ev("request", { requestId: "q1", type: "question", tool: "AskUserQuestion", input: { questions }, title: "Question", description: null, suggestions: [], questions }),
    ev("request", { requestId: "p1", type: "plan", tool: "ExitPlanMode", input: { plan: "# Plan" }, title: "Plan", description: null, suggestions: [], plan: "# Plan" }),
    ev("request", { requestId: "t1", type: "tool", tool: "Bash", input: { command: "touch a" }, title: "Bash", description: null, suggestions }),
  ]);
  const [q, p, t] = s.requests;
  assert.deepEqual(q.questions, questions);
  assert.equal(q.plan, null);
  assert.equal(p.plan, "# Plan");
  assert.equal(p.questions, null);
  assert.deepEqual(t.suggestions, suggestions);
  assert.equal(t.questions, null);
  assert.equal(t.plan, null);
  assert.equal(s.phase, "waiting");
  // An older event with none of them still reduces, to nulls and an empty list.
  s = run([req("r9")]);
  assert.equal(s.requests[0].questions, null);
  assert.equal(s.requests[0].plan, null);
  assert.deepEqual(s.requests[0].suggestions, []);
  assert.deepEqual([s.requests[0].blockedPath, s.requests[0].decisionReason, s.requests[0].decisionReasonType], [null, null, null]);
  // Where Claude Code found that it leads, and why it asks, are kept apart from the agent's own input.
  s = run([req("r9", { blockedPath: "/etc/hosts", decisionReason: "Path is outside", decisionReasonType: "workingDir" })]);
  assert.deepEqual([s.requests[0].blockedPath, s.requests[0].decisionReason, s.requests[0].decisionReasonType], ["/etc/hosts", "Path is outside", "workingDir"]);
});

test("thinking is kept and a stop is marked", async () => {
  // A thinking block that ends with text is kept as an item, in its place, and leaves `live` clear.
  let s = run([
    ev("prompt", { text: "go" }),
    ev("thinking_delta", { text: "weigh " }),
    ev("thinking_delta", { text: "it" }),
    ev("thinking", { text: "weigh it" }),
    ev("text_delta", { text: "ok" }),
    ev("text", { text: "ok" }),
  ]);
  assert.deepEqual(s.items.map((i) => i.type), ["prompt", "thinking", "reply"]);
  const kept = s.items[1];
  assert.equal(kept.text, "weigh it");
  assert.equal(kept.agentId, null);
  assert.equal(typeof kept.label, "string");
  assert.equal(s.live, null);

  // An empty block (the signature only) leaves nothing behind; one with only blanks neither.
  s = run([ev("prompt", { text: "go" }), ev("thinking", { text: "" }), ev("thinking", { text: "  \n" }), ev("thinking", {})]);
  assert.deepEqual(s.items.map((i) => i.type), ["prompt"]);

  // A subagent's thinking is kept with its agent; it does not touch the main agent's live text.
  s = run([ev("prompt", { text: "go" }), ev("text_delta", { text: "main" }), ev("thinking", { text: "sub thought", agentId: "a1", parentAgentId: null })]);
  assert.equal(s.items.at(-1).type, "thinking");
  assert.equal(s.items.at(-1).agentId, "a1");
  assert.deepEqual(s.live, { text: "main", thinking: "" });

  // Thinking still streaming when the turn ends is not a finished block: nothing is kept for it.
  s = run([ev("prompt", { text: "go" }), ev("thinking_delta", { text: "half a tho" }), ev("turn_end", { ok: true })]);
  assert.equal(s.items.some((i) => i.type === "thinking"), false);

  // A turn the user stopped is marked, and the mark stays when a queued message follows it.
  s = run([ev("prompt", { text: "go" }), ev("queued", { text: "next", queueId: "q1" }), ev("text_delta", { text: "part" }), ev("turn_end", { ok: false, stopped: true })]);
  assert.equal(s.turnOk, false);
  assert.equal(s.phase, "finished");
  const marks = s.items.filter((i) => i.type === "stopped");
  assert.equal(marks.length, 1);
  assert.equal(marks[0].agentId, null);
  assert.equal(typeof marks[0].label, "string");
  assert.equal(s.items.at(-1), marks[0], "the mark comes after what was shown of the turn");
  assert.ok(s.items.some((i) => i.type === "reply" && i.text === "part"), "what was shown is kept");
  s = run([ev("prompt", { text: "next", queueId: "q1" }), ev("text", { text: "answer" })], s);
  assert.equal(s.items.filter((i) => i.type === "stopped").length, 1, "still marked after the next prompt");
  assert.equal(s.phase, "working");
  assert.equal(s.turnOk, null);

  // A turn that failed is not "stopped by the user", and a clean end is not either.
  s = run([ev("prompt", { text: "go" }), ev("turn_end", { ok: false }), ev("prompt", { text: "again" }), ev("turn_end", { ok: true })]);
  assert.equal(s.items.some((i) => i.type === "stopped"), false);

  // The same through the fake adapter: it thinks, streams, and is stopped.
  const fake = createFake({ delayMs: 2 }).open({ cwd: "/scratch/work" });
  const seen = [];
  const reader = (async () => {
    for await (const e of fake.events) {
      seen.push(e);
      if (e.kind === "turn_end") break;
    }
  })();
  fake.send("think about this slowly (think) (slow)");
  while (!seen.some((e) => e.kind === "text_delta")) await new Promise((r) => setTimeout(r, 5));
  await fake.interrupt();
  await reader;
  await fake.close();
  s = seen.reduce(reduce, initialState({}));
  const thought = seen.filter((e) => e.kind === "thinking_delta").map((e) => e.text).join("");
  assert.ok(thought.length > 0);
  assert.equal(s.items.find((i) => i.type === "thinking").text, thought);
  assert.equal(s.live, null);
  assert.equal(s.items.at(-1).type, "stopped");
  assert.equal(s.turnOk, false);
});

test("thinking and a stop are kept when a recorded session is reduced", {
  skip: mapperModule ? false : "src/adapter/claude-map.js is not on this branch",
}, () => {
  const mapper = mapperModule[MAPPER_EXPORT]();
  const stream = readJsonl("stream.jsonl").map((r) => r.m);
  // The recording's thinking blocks are empty (signature only); give the first reply one with text.
  const at = stream.findIndex((m) => m.type === "assistant");
  const thought = "Considering the question before answering.";
  stream.splice(at, 0, { type: "assistant", message: { model: stream[at].message.model, role: "assistant", content: [{ type: "thinking", thinking: thought, signature: "sig" }] }, parent_tool_use_id: null, session_id: stream[at].session_id });
  let state = initialState({});
  for (const m of stream) for (const e of mapper.map(m)) state = reduce(state, e);
  const thinking = state.items.filter((i) => i.type === "thinking");
  assert.equal(thinking.length, 1, "the empty blocks are not kept");
  assert.equal(thinking[0].text, thought);
  assert.ok(state.items.indexOf(thinking[0]) < state.items.findIndex((i) => i.type === "reply"), "it comes before the reply it led to");
  const stops = state.items.filter((i) => i.type === "stopped");
  assert.equal(stops.length, 1, "only the interrupted last turn is marked");
  assert.equal(state.items.at(-1), stops[0]);
  assert.equal(state.turnOk, false);
});

// ---- claude.ai ------------------------------------------------------------------------------------------

test("claude.ai: how it stands follows the events, and off is null", () => {
  let s = initialState({});
  assert.equal(s.claudeAi, null);
  const see = (fields) => (s = reduce(s, { kind: "claude_ai", ...fields })).claudeAi;
  const url = "https://claude.ai/code/session_madeup";
  assert.deepEqual(see({ stands: "connecting" }), { stands: "connecting", url: null, why: null });
  assert.deepEqual(see({ stands: "connected", url }), { stands: "connected", url, why: null });
  assert.deepEqual(see({ stands: "reconnecting" }), { stands: "reconnecting", url, why: null }, "the link was said once");
  assert.deepEqual(see({ stands: "lost", why: "Because." }), { stands: "lost", url, why: "Because." });
  assert.deepEqual(see({ stands: "somewhere" }), { stands: "lost", url, why: "Because." }, "what it does not know changes nothing");
  assert.deepEqual(see({ stands: "connecting" }), { stands: "connecting", url: null, why: null }, "a new connection has a new link");
  assert.equal(see({ stands: "off", why: "No answer." }), null);
  assert.equal(s.claudeAiRefused, "No answer.", "why it came to nothing");
  see({ stands: "connecting" });
  assert.ok(!("claudeAiRefused" in s), "until the next try");
  see({ stands: "off" });
  assert.ok(!("claudeAiRefused" in s));
  assert.equal(s.items.length, 0);
});

test("claude.ai: who sent a prompt is kept, and it takes no message out of the queue here", () => {
  let s = reduce(initialState({}), { kind: "queued", text: "same", queueId: "q1" });
  s = reduce(s, { kind: "prompt", text: "same", sentFrom: "claude.ai" });
  assert.deepEqual(s.queue, ["same"]);
  s = reduce(s, { kind: "prompt", text: "same", queueId: "q1" });
  s = reduce(s, { kind: "prompt", text: "same", queueId: null, sentFrom: "somewhere" });
  assert.deepEqual(s.queue, []);
  assert.deepEqual(s.items.map((i) => [i.sentFrom, i.source]), [["claude.ai", undefined], [undefined, undefined], [undefined, undefined]]);
});

test("claude.ai: a request that went away claims nothing until the result says what was answered", () => {
  const asked = [
    { kind: "tool", callId: "c1", name: "Write", input: {} },
    { kind: "request", requestId: "r1", callId: "c1", type: "tool", tool: "Write", input: {} },
    { kind: "request_closed", requestId: "r1", allowed: null },
  ].reduce(reduce, initialState({}));
  assert.deepEqual(asked.requests, []);
  assert.equal("denied" in asked.items[0], false);
  const after = (fields) => {
    const { ok, denied, answeredAt } = reduce(asked, { kind: "tool_result", callId: "c1", result: "x", ...fields }).items[0];
    return [ok, denied, answeredAt];
  };
  assert.deepEqual(after({ ok: false, answeredAt: "claude.ai", allowed: false }), [false, true, "claude.ai"]);
  assert.deepEqual(after({ ok: false, answeredAt: "claude.ai", allowed: true }), [false, undefined, "claude.ai"], "allowed, and it failed");
  assert.deepEqual(after({ ok: true, answeredAt: "claude.ai", allowed: true }), [true, undefined, "claude.ai"]);
  assert.deepEqual(after({ ok: false }), [false, undefined, undefined], "it was not answered");
  const no = reduce(reduce(asked, { kind: "request", requestId: "r2", callId: "c1", type: "tool", tool: "Write", input: {} }), { kind: "request_closed", requestId: "r2", allowed: false });
  assert.equal(no.items[0].denied, true);
  const both = reduce(no, { kind: "tool_result", callId: "c1", result: "x", ok: true, answeredAt: "claude.ai", allowed: true }).items[0];
  assert.deepEqual([both.ok, "denied" in both, both.answeredAt], [true, false, "claude.ai"], "a no from here that came second is not what was done");
});
