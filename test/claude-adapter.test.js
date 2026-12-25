// The Claude adapter and its mapping, against the recorded session (no SDK is loaded).
// What the adapter must and must not do.
// At the end: what the adapter shows of questions, plans and suggestions and
// exactly what it gives the SDK back, against the recordings in test/fixtures/claude-answers/.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { initialState, reduce } from "../src/session/state.js";
import { createAdapter } from "../src/adapter/claude.js";
import { createMapper } from "../src/adapter/claude-map.js";
import { createReplayQuery, parseStream, parseRequests } from "../src/adapter/replay-query.js";
import { AnswerRefused } from "../src/adapter/answers.js";

const read = (name) => fs.readFileSync(new URL(`./fixtures/claude-session/${name}`, import.meta.url), "utf8");
const rows = parseStream(read("stream.jsonl"));
const transcript = read("transcript.jsonl").split("\n").filter(Boolean).map((l) => JSON.parse(l));

function recorded(part) {
  return rows.find((r) => r.type === "user" && r.isReplay && typeof r.message.content === "string" && r.message.content.includes(part)).message.content;
}

function watch(session) {
  const events = [];
  let wake = null;
  (async () => {
    for await (const e of session.events) {
      events.push(e);
      if (wake) wake();
    }
  })();
  return {
    events,
    async until(pred, { from = 0, ms = 3000, what = "event" } = {}) {
      const end = Date.now() + ms;
      for (;;) {
        for (let i = from; i < events.length; i++) if (pred(events[i], i)) return { event: events[i], index: i };
        if (Date.now() > end) throw new Error(`timed out waiting for ${what}; saw: ${events.map((e) => e.kind).join(", ")}`);
        await new Promise((r) => {
          wake = r;
          setTimeout(r, 25);
        });
      }
    },
    kind(k, opts = {}) {
      return this.until((e) => e.kind === k, { what: k, ...opts });
    },
  };
}

test("a stream error does not end the session", async (t) => {
  const query = createReplayQuery({ rows, failAfterInterrupt: 1 });
  const adapter = createAdapter({ query, env: {} });
  const session = adapter.open({ cwd: "/scratch/work" });
  t.after(() => session.close());
  const w = watch(session);

  session.send(recorded("numbers 1 to 600"));
  await w.kind("text_delta");
  await session.interrupt();
  const { index: endAt } = await w.kind("turn_end");
  const { event: err, index: errAt } = await w.kind("turn_error");
  assert.ok(errAt > endAt, "the error follows the interrupted turn's end");
  assert.match(err.message, /error result/);

  session.send(recorded("one short sentence about granite"));
  const second = await w.until((e, i) => e.kind === "turn_end" && i > errAt, { what: "the next turn ending" });
  assert.equal(second.event.ok, true);
  assert.equal(query.calls.length, 2, "the adapter started a new query");
  const id = w.events.filter((e) => e.kind === "session").at(-1).sessionId;
  assert.equal(query.calls[1].options.resume, id, "and resumed the same session");
});

test("an error while a turn runs ends that turn with turn_error", async (t) => {
  const adapter = createAdapter({
    env: {},
    query: ({ prompt }) => {
      // A query whose iterator throws as soon as it has read a prompt.
      const it = prompt[Symbol.asyncIterator]();
      let thrown = false;
      const q = {
        async next() {
          if (thrown) return { done: true };
          await it.next();
          thrown = true;
          throw new Error("the process went away");
        },
        [Symbol.asyncIterator]: () => q,
        interrupt: async () => {},
        close() {},
      };
      return q;
    },
  });
  const session = adapter.open({ cwd: "/scratch/work" });
  t.after(() => session.close());
  const w = watch(session);
  session.send("hello");
  const { event } = await w.kind("turn_error");
  assert.match(event.message, /process went away/);
  session.send("again"); // the session is still open: this must not throw
});

test("the SDK is started the way the CLI would, with no bypass and no API key", async (t) => {
  const saved = { ...process.env };
  const query = createReplayQuery({ rows });
  const adapter = createAdapter({ query, env: { PATH: "/bin", ANTHROPIC_API_KEY: "sk-test", ANTHROPIC_AUTH_TOKEN: "tok-test", KEEP_ME: "1" } });
  const session = adapter.open({ cwd: "/scratch/work", mode: "acceptEdits" });
  t.after(() => session.close());
  const w = watch(session);
  session.send(recorded("one short sentence about granite"));
  await w.kind("turn_end");
  const { options } = query.calls[0];
  assert.deepEqual(options.systemPrompt, { type: "preset", preset: "claude_code" });
  assert.equal(options.includePartialMessages, true);
  assert.ok("replay-user-messages" in options.extraArgs);
  assert.equal(options.settingSources, undefined, "the default settings sources are used");
  assert.equal(options.cwd, "/scratch/work");
  assert.equal(options.permissionMode, "acceptEdits");
  assert.equal(typeof options.canUseTool, "function");
  assert.notEqual(options.permissionMode, "bypassPermissions");
  assert.ok(!options.allowDangerouslySkipPermissions);
  assert.equal(options.env.ANTHROPIC_API_KEY, undefined);
  assert.equal(options.env.ANTHROPIC_AUTH_TOKEN, undefined);
  assert.equal(options.env.KEEP_ME, "1");
  assert.deepEqual({ ...process.env }, saved, "the process's own environment is untouched");
});

test("bypass mode is never accepted", async (t) => {
  const query = createReplayQuery({ rows });
  const adapter = createAdapter({ query, env: {} });
  assert.throws(() => adapter.open({ cwd: "/scratch/work", mode: "bypassPermissions" }), /bypass/i);
  const session = adapter.open({ cwd: "/scratch/work" });
  t.after(() => session.close());
  await assert.rejects(session.setMode("bypassPermissions"), /bypass/i);
  const caps = await adapter.capabilities();
  assert.ok(!caps.modes.includes("bypassPermissions"));
  assert.ok(caps.modes.includes("default") && caps.modes.includes("plan"));
});

test("capabilities list the models with their efforts", async () => {
  const adapter = createAdapter({ query: createReplayQuery({ rows }), env: {} });
  const caps = await adapter.capabilities();
  assert.deepEqual(caps.models.map((m) => m.id), ["haiku", "sonnet", "opus"]);
  assert.deepEqual(caps.models[0].efforts, ["low", "medium", "high", "xhigh", "max"]);
  assert.equal(typeof caps.models[0].label, "string");
});

test("mode, model and effort changes reach the SDK and the stream", async (t) => {
  const query = createReplayQuery({ rows });
  const adapter = createAdapter({ query, env: {} });
  const session = adapter.open({ cwd: "/scratch/work" });
  t.after(() => session.close());
  const w = watch(session);
  session.send(recorded("one short sentence about granite"));
  await w.kind("turn_end");
  const sessions = () => w.events.filter((e) => e.kind === "session");
  const n = sessions().length;

  await session.setMode("acceptEdits");
  await session.setModel("sonnet", "high");
  await session.setModel("haiku");
  await session.setModel("sonnet", "low");
  const log = query.calls[0].query.log;
  assert.deepEqual(log.setPermissionMode, ["acceptEdits"]);
  assert.deepEqual(log.setModel, ["sonnet", "haiku", "sonnet"], "every switch is sent, the second and third too");
  assert.deepEqual(log.applyFlagSettings, [{ effortLevel: "high" }, { effortLevel: "low" }]);
  await w.until((e, i) => i >= n && e.kind === "session" && e.mode === "acceptEdits", { what: "mode session event" });
  const last = sessions().at(-1);
  assert.equal(last.model, "sonnet");
  assert.equal(last.effort, "low");
  assert.equal(last.mode, "acceptEdits");
  assert.ok(sessions().some((e) => e.model === "haiku"), "the middle switch was reported too");
  assert.equal(w.events.some((e) => e.kind === "prompt" && /local-command/.test(e.text ?? "")), false, "the SDK's echo of a model change is not a prompt");
});

test("close ends the event stream and closes open requests", async () => {
  const adapter = createAdapter({ query: createReplayQuery({ rows }), env: {} });
  const session = adapter.open({ cwd: "/scratch/work" });
  const w = watch(session);
  session.send(recorded("allow.txt"));
  await w.kind("request");
  await session.close();
  const closed = await w.kind("request_closed");
  assert.equal(closed.event.allowed, false);
});

// The mapping, on its own (E3's T12 and the browser use the same function).

function mapAll() {
  const mapper = createMapper();
  const events = [];
  for (const m of rows) events.push(...mapper.map(m));
  return events;
}

test("the recorded session maps to the events the plan lists", () => {
  const events = mapAll();
  const kinds = new Set(events.map((e) => e.kind));
  for (const k of ["session", "prompt", "text_delta", "text", "tool", "tool_result", "spawn", "agent_end", "turn_end"]) assert.ok(kinds.has(k), `has ${k}`);
  assert.equal(events.filter((e) => e.kind === "turn_end").length, 6);
  assert.deepEqual(events.filter((e) => e.kind === "turn_end").map((e) => e.ok), [true, true, true, true, true, false]);
  assert.equal(events.filter((e) => e.kind === "prompt").length, 7, "six prompts and the one sent mid-turn");
  assert.equal(events.filter((e) => e.kind === "unknown").length, 0, "nothing in the recording is unknown to the mapping");
  for (const e of events) {
    assert.equal(typeof e.sessionId, "string");
    assert.ok("agentId" in e && "parentAgentId" in e && typeof e.ts === "string", `${e.kind} carries the common fields`);
  }
});

test("replies map to the transcript's text, whole", () => {
  const events = mapAll();
  const mine = events.filter((e) => e.kind === "text" && e.agentId === null).map((e) => e.text);
  const theirs = transcript
    .filter((r) => r.type === "assistant" && !r.isSidechain)
    .flatMap((r) => (Array.isArray(r.message.content) ? r.message.content : []))
    .filter((b) => b.type === "text")
    .map((b) => b.text);
  assert.ok(theirs.length > 0);
  assert.deepEqual(mine, theirs);
});

test("a subagent is listed with its task, steps and result", () => {
  const events = mapAll();
  const spawn = events.find((e) => e.kind === "spawn");
  assert.equal(spawn.agentId, "ac717f5e0ea122135");
  assert.equal(spawn.parentAgentId, null);
  assert.equal(spawn.name, "general-purpose");
  assert.equal(spawn.detail, "Count entries in work directory");
  const call = events.find((e) => e.kind === "tool" && e.name === "Agent");
  assert.equal(spawn.callId, call.callId);
  const steps = events.filter((e) => e.agentId === spawn.agentId);
  const inner = steps.filter((e) => e.kind === "tool");
  assert.equal(inner.length, 1);
  assert.equal(inner[0].name, "Bash");
  assert.equal(inner[0].parentAgentId, null);
  assert.ok(steps.some((e) => e.kind === "tool_result" && e.callId === inner[0].callId));
  const end = events.find((e) => e.kind === "agent_end");
  assert.equal(end.agentId, spawn.agentId);
  assert.equal(end.ok, true);
  assert.match(end.result, /empty/);
  assert.ok(events.indexOf(spawn) < events.indexOf(inner[0]) && events.indexOf(inner[0]) < events.indexOf(end));
});

test("a step carries its input whole, and a refused one is not ok", () => {
  const events = mapAll();
  const writes = events.filter((e) => e.kind === "tool" && e.name === "Write");
  assert.equal(writes.length, 2);
  assert.deepEqual(writes[0].input, { file_path: "/scratch/work/allow.txt", content: "a" });
  assert.equal(writes[0].detail, "allow.txt");
  const results = events.filter((e) => e.kind === "tool_result" && writes.some((w) => w.callId === e.callId));
  assert.deepEqual(results.map((r) => r.ok), [true, false]);
  assert.match(results[1].result, /Denied by the user/);
});

test("a message sent mid-turn comes back as a prompt, and a model change echo does not", () => {
  const mapper = createMapper();
  const prompts = [];
  for (const m of rows) for (const e of mapper.map(m)) if (e.kind === "prompt") prompts.push(e.text);
  assert.ok(prompts.includes("After that, also say the word PINECONE."));
  const echo = mapper.map({ type: "user", isReplay: true, parent_tool_use_id: null, session_id: "s", message: { role: "user", content: "<local-command-stdout>Set model to sonnet</local-command-stdout>" } });
  assert.deepEqual(echo, []);
});

test("messages the mapping does not know become unknown events", () => {
  const mapper = createMapper();
  const raw = { type: "something_new", n: 1 };
  const [e] = mapper.map(raw);
  assert.equal(e.kind, "unknown");
  assert.deepEqual(e.raw, raw);
  const [f] = mapper.map({ type: "system", subtype: "a_new_subtype", session_id: "s" });
  assert.equal(f.kind, "unknown");
  assert.deepEqual(mapper.map({ type: "system", subtype: "status", status: "requesting", session_id: "s" }), [], "known noise is dropped");
});

test("per-step and per-turn summaries from Claude Code are dropped quietly, other new subtypes still surface", () => {
  const mapper = createMapper();
  const summary = { type: "system", subtype: "task_summary", detail: "Reading README.md", uuid: "u1", session_id: "s", written_at: 1 };
  assert.deepEqual(mapper.map(summary), []);
  assert.deepEqual(mapper.map({ type: "system", subtype: "post_turn_summary", session_id: "s", uuid: "u2" }), []);
  const [e] = mapper.map({ type: "system", subtype: "task_summary_v2", session_id: "s" });
  assert.equal(e.kind, "unknown", "a subtype that only looks similar is not noise");
});

test("background_tasks_changed, sent when a subagent starts and ends, is dropped quietly", () => {
  const mapper = createMapper();
  const msg = { type: "system", subtype: "background_tasks_changed", uuid: "u1", session_id: "s", written_at: 1,
    tasks: [{ task_id: "t1", run_id: "r1", task_type: "local_agent", subagent_type: "general-purpose", description: "Count entries", start_time: 1 }] };
  assert.deepEqual(mapper.map(msg), []);
  assert.deepEqual(mapper.map({ ...msg, tasks: [] }), [], "and when none are left");
  const [e] = mapper.map({ type: "system", subtype: "background_tasks_changed_v2", session_id: "s" });
  assert.equal(e.kind, "unknown", "a subtype that only looks similar still surfaces");
});

// ---- review fixes -----------------------------------------------------------------------------

import { createChannel } from "../src/adapter/channel.js";

/** A query whose messages the test feeds by hand. Each call gets its own stream. */
function scripted() {
  const calls = [];
  const query = ({ prompt, options }) => {
    const channel = createChannel();
    const inputs = [];
    (async () => {
      for await (const m of prompt) inputs.push(m.message.content);
    })();
    const it = channel[Symbol.asyncIterator]();
    const q = { next: () => it.next(), return: () => it.return(), [Symbol.asyncIterator]: () => q, interrupt: async () => {}, close: () => channel.end() };
    calls.push({ options, inputs, channel });
    return q;
  };
  const replay = (text, extra = {}) => ({ type: "user", message: { role: "user", content: text }, isReplay: true, parent_tool_use_id: null, session_id: "sess-1", ...extra });
  return { query, calls, replay, feed: (m, i = calls.length - 1) => calls[i].channel.push(m), fail: (err, i = calls.length - 1) => calls[i].channel.fail(err) };
}

test("a queued message that will not be delivered is reported as unqueued", async (t) => {
  const sc = scripted();
  const session = createAdapter({ query: sc.query, env: {} }).open({ cwd: "/scratch/work" });
  t.after(() => session.close());
  const w = watch(session);
  session.send("A");
  session.send("B");
  const { event: queued } = await w.kind("queued");
  assert.equal(typeof queued.queueId, "string");
  await new Promise((r) => setTimeout(r, 10));
  sc.fail(new Error("boom"));
  const { event: gone, index } = await w.kind("unqueued");
  assert.equal(gone.text, "B");
  assert.equal(gone.queueId, queued.queueId);
  assert.match(gone.reason, /boom/);
  const { index: errAt } = await w.kind("turn_error");
  assert.ok(index < errAt, "the unsent message is reported before the turn error");
});

test("a queued message still waiting when the session closes is reported as unqueued", async () => {
  const sc = scripted();
  const session = createAdapter({ query: sc.query, env: {} }).open({ cwd: "/scratch/work" });
  const w = watch(session);
  session.send("A");
  session.send("B");
  await w.kind("queued");
  await session.close();
  const { event } = await w.kind("unqueued");
  assert.equal(event.text, "B");
});

test("queued messages are matched by their place in line, not by their text", async (t) => {
  const sc = scripted();
  const session = createAdapter({ query: sc.query, env: {} }).open({ cwd: "/scratch/work" });
  t.after(() => session.close());
  const w = watch(session);
  session.send("x");
  session.send("x"); // queued: the first has not been read yet
  session.send("x");
  await w.until(() => w.events.filter((e) => e.kind === "queued").length === 2, { what: "two queued events" });
  const queued = w.events.filter((e) => e.kind === "queued");
  assert.equal(queued.length, 2);
  assert.notEqual(queued[0].queueId, queued[1].queueId);
  for (let n = 0; n < 3; n++) sc.feed(sc.replay("x"));
  await w.until((e, i) => e.kind === "prompt" && w.events.filter((x) => x.kind === "prompt").length === 3 && i >= 0, { what: "three prompts" });
  const prompts = w.events.filter((e) => e.kind === "prompt");
  assert.deepEqual(prompts.map((p) => p.queueId), [null, queued[0].queueId, queued[1].queueId]);
});

test("an assistant message with a made-up model does not change the model", () => {
  const mapper = createMapper();
  mapper.map({ type: "system", subtype: "init", cwd: "/w", model: "claude-haiku-5-5", permissionMode: "default", session_id: "s" });
  const out = mapper.map({ type: "assistant", message: { model: "<synthetic>", role: "assistant", content: [{ type: "text", text: "API Error" }] }, parent_tool_use_id: null, session_id: "s" });
  assert.deepEqual(out.map((e) => e.kind), ["text"]);
  assert.equal(mapper.state.model, "claude-haiku-5-5");
});

test("a restart before Claude Code reported the session starts a fresh one", async (t) => {
  const sc = scripted();
  const session = createAdapter({ query: sc.query, env: {} }).open({ cwd: "/scratch/work" });
  t.after(() => session.close());
  const w = watch(session);
  session.send("A");
  await new Promise((r) => setTimeout(r, 10)); // the query is started a tick after send()
  sc.fail(new Error("died at start"));
  await w.kind("turn_error");
  session.send("B");
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(sc.calls.length, 2);
  assert.ok(sc.calls[0].options.sessionId, "the first query was given a session id");
  assert.equal(sc.calls[1].options.resume, undefined, "nothing exists to resume");
  assert.equal(sc.calls[1].options.sessionId, sc.calls[0].options.sessionId);
});

test("a session opened with resume resumes it, and a restart resumes the reported session", async (t) => {
  const sc = scripted();
  const session = createAdapter({ query: sc.query, env: {} }).open({ cwd: "/scratch/work", resume: "0ad5e551-0000-4000-8000-000000000001" });
  t.after(() => session.close());
  const w = watch(session);
  session.send("A");
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(sc.calls[0].options.resume, "0ad5e551-0000-4000-8000-000000000001");
  assert.equal(sc.calls[0].options.sessionId, undefined);
  sc.feed(sc.replay("A"));
  sc.fail(new Error("later"));
  await w.kind("turn_error");
  session.send("B");
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(sc.calls[1].options.resume, "sess-1");
});

test("no permission mode is passed when none was asked for", async (t) => {
  const sc = scripted();
  const session = createAdapter({ query: sc.query, env: {} }).open({ cwd: "/scratch/work" });
  t.after(() => session.close());
  session.send("A");
  await new Promise((r) => setTimeout(r, 10));
  assert.equal("permissionMode" in sc.calls[0].options, false, "the user's own default applies");
});

test("content the mapping does not understand is kept, not dropped", () => {
  const mapper = createMapper();
  const base = { parent_tool_use_id: null, session_id: "s" };
  const blocks = [{ type: "redacted_thinking", data: "xx" }, { type: "server_tool_use", id: "t1", name: "web_search", input: {} }, { type: "brand_new_block" }];
  const out = mapper.map({ type: "assistant", message: { model: "claude-haiku-5-5", role: "assistant", content: [...blocks, { type: "text", text: "hi" }] }, ...base });
  assert.deepEqual(out.filter((e) => e.kind === "unknown").map((e) => e.raw.type), ["server_tool_use", "brand_new_block"], "redacted thinking is bookkeeping, dropped quietly");
  assert.ok(out.some((e) => e.kind === "text"));
  const bookkeeping = mapper.map({ type: "assistant", message: { model: "claude-haiku-5-5", role: "assistant", content: [{ type: "redacted_thinking", data: "xx" }, { type: "thinking", thinking: "", signature: "sig" }] }, ...base });
  assert.deepEqual(bookkeeping, []);

  const image = { type: "image", source: { type: "base64", media_type: "image/png", data: "AA" } };
  // E2: an image the SDK replays (base64) is a prompt with `images`; one it cannot read (not base64) is still kept as unknown.
  const onlyImage = mapper.map({ type: "user", isReplay: true, message: { role: "user", content: [image] }, ...base });
  assert.deepEqual(onlyImage.map((e) => e.kind), ["prompt"]);
  assert.deepEqual(onlyImage[0].images, [{ mediaType: "image/png", bytes: 1 }]);
  const linked = mapper.map({ type: "user", isReplay: true, message: { role: "user", content: [{ type: "image", source: { type: "url", url: "https://example.invalid/x.png" } }] }, ...base });
  assert.deepEqual(linked.map((e) => e.kind), ["unknown"]);
  assert.equal(linked[0].raw.message.content[0].type, "image");

  const res = mapper.map({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: [image] }] }, ...base });
  assert.deepEqual(res.map((e) => e.kind), ["tool_result"]);
  assert.equal(res[0].result, "[image]");
  const mixed = mapper.map({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t2", content: [{ type: "text", text: "see" }, image] }] }, ...base });
  assert.equal(mixed[0].result, "see\n[image]");
});

test("the fixture holds no scratch paths, home paths or account names, and its tool input deltas add up", () => {
  for (const name of ["stream.jsonl", "transcript.jsonl", "transcript-subagent.jsonl"]) {
    const text = read(name);
    for (const bad of ["/Users/", "claude-501", "@gmail", "516206243367", "/private/"]) assert.equal(text.includes(bad), false, `${name} contains ${bad}`);
  }
  const finals = new Map();
  const parts = new Map();
  for (const m of rows) {
    if (m.type === "assistant") for (const b of m.message.content) if (b.type === "tool_use") finals.set(m.message.id, b.input);
    const d = m.type === "stream_event" && m.event.delta;
    if (d?.type === "input_json_delta") parts.set(m.api_message_id, (parts.get(m.api_message_id) ?? "") + d.partial_json);
  }
  assert.ok(parts.size >= 5);
  for (const [id, json] of parts) assert.deepEqual(JSON.parse(json), finals.get(id), `deltas of ${id} equal the tool input`);
});

function capsQuery({ fail = false } = {}) {
  const calls = { n: 0 };
  const query = () => {
    calls.n++;
    return {
      supportedModels: async () => {
        await new Promise((r) => setTimeout(r, 10));
        if (fail) throw new Error("no login");
        return [{ value: "haiku", displayName: "Haiku", supportedEffortLevels: ["low"] }];
      },
      close() {},
    };
  };
  return { query, calls };
}

test("capabilities share one query, and cache a success", async () => {
  const { query, calls } = capsQuery();
  const adapter = createAdapter({ query, env: {} });
  const [a, b, c] = await Promise.all([adapter.capabilities(), adapter.capabilities(), adapter.capabilities()]);
  assert.equal(calls.n, 1, "three callers at once start one query");
  assert.deepEqual(a, b);
  assert.deepEqual(a, c);
  await adapter.capabilities();
  assert.equal(calls.n, 1, "a success is kept");
  assert.equal(a.models[0].id, "haiku");
});

test("capabilities cache a failure for a short while, then try again", async () => {
  const { query, calls } = capsQuery({ fail: true });
  const adapter = createAdapter({ query, env: {}, capabilitiesRetryMs: 60 });
  const first = await adapter.capabilities();
  assert.deepEqual(first.models, []);
  assert.ok(first.modes.includes("default"));
  await Promise.all([adapter.capabilities(), adapter.capabilities()]);
  assert.equal(calls.n, 1, "no new query while the failure is fresh");
  await new Promise((r) => setTimeout(r, 90));
  await adapter.capabilities();
  assert.equal(calls.n, 2, "tried again after the retry time");
});

// =================================================================================================
// Answers, against test/fixtures/claude-answers/.
// =================================================================================================

const answersFile = (name, file) => fs.readFileSync(new URL(`./fixtures/claude-answers/${name}/${file}`, import.meta.url), "utf8");

/** A session over one answers recording; `edit(requests)` may change what the recorded requests offered. */
function over(t, name, edit = (r) => r, cwd = "/scratch/work") {
  const recRows = parseStream(answersFile(name, "stream.jsonl"));
  const requests = edit(parseRequests(answersFile(name, "requests.jsonl")));
  const query = createReplayQuery({ rows: recRows, requests });
  const session = createAdapter({ query, env: {} }).open({ cwd });
  t.after(() => session.close());
  const prompt = (part) => recRows.find((r) => r.type === "user" && r.isReplay && typeof r.message.content === "string" && r.message.content.includes(part)).message.content;
  return { session, w: watch(session), query, requests, prompt, decisions: () => query.calls.flatMap((c) => c.query.log.canUseTool) };
}

const recordedSuggestions = (requests, toolUseID) => requests.find((r) => r.options.toolUseID === toolUseID).options.suggestions;

test("a request shows its suggestions in plain words and keeps the SDK's objects to itself", async (t) => {
  const { session, w, requests, prompt, decisions } = over(t, "suggestion-echoed");
  session.send(prompt("touch s1.txt"));
  const { event: req } = await w.kind("request");
  assert.equal(req.type, "tool");
  assert.equal(req.tool, "Bash");
  assert.deepEqual(req.suggestions, [
    { kind: "rule", label: 'Always allow the command "touch s1.txt"', destination: "localSettings", where: "this project, only for you (.claude/settings.local.json)" },
    { kind: "directory", label: "Allow access to the folder /scratch/work", destination: "session", where: "this session only" },
    { kind: "mode", label: "Accept file edits without asking", destination: "session", where: "this session only" },
  ]);
  const text = JSON.stringify(req.suggestions);
  for (const leaked of ["ruleContent", "addRules", "toolName", "setMode", "behavior"]) assert.ok(!text.includes(leaked), `the SDK's own field ${leaked} is not shown`);
  // The raw objects are still what is echoed.
  session.answer(req.requestId, { allow: true, choice: 0 });
  await w.kind("turn_end");
  assert.deepEqual(decisions()[0].result.updatedPermissions, recordedSuggestions(requests, req.callId).slice(0, 1));
});

test("a request says where Claude Code found that it leads, and why it asks, apart from its description", async (t) => {
  const told = { blockedPath: "/etc/hosts", decisionReason: "Path is outside allowed working directories", decisionReasonType: "workingDir" };
  const { session, w, prompt } = over(t, "suggestion-echoed", (rs) => rs.map((r) => ({ ...r, options: { ...r.options, ...told, description: undefined } })));
  session.send(prompt("touch s1.txt"));
  const { event: req } = await w.kind("request");
  assert.deepEqual([req.blockedPath, req.decisionReason, req.decisionReasonType], Object.values(told));
  assert.equal(req.description, null, "the reason is not passed off as a description");
  assert.deepEqual([reduce(initialState(), req).requests[0]].map((r) => [r.blockedPath, r.decisionReason, r.decisionReasonType])[0], Object.values(told), "and the state the page draws from keeps them");
});

test("a project opened by a link: a path inside it is said by the name it was opened with, one that leads out by where it leads", async (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "undivided-link-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, "real"));
  const cwd = path.join(root, "by-link");
  fs.symlinkSync(path.join(root, "real"), cwd, "dir");
  for (const [blockedPath, said] of [[path.join(root, "real", "a.txt"), path.join(cwd, "a.txt")], [path.join(root, "real-not"), path.join(root, "real-not")], ["/etc/hosts", "/etc/hosts"]]) {
    const { session, w, prompt } = over(t, "suggestion-echoed", (rs) => rs.map((r) => ({ ...r, options: { ...r.options, blockedPath } })), cwd);
    session.send(prompt("touch s1.txt"));
    assert.equal((await w.kind("request")).event.blockedPath, said);
  }
});

test("a suggestion made inside a subagent belongs to that subagent", async (t) => {
  const { session, w, requests, prompt, decisions } = over(t, "suggestion-from-subagent");
  session.send(prompt("WebFetch"));
  const { event: req } = await w.kind("request");
  const spawn = w.events.find((e) => e.kind === "spawn");
  assert.ok(spawn, "the subagent was started before it asked");
  assert.equal(req.agentId, spawn.agentId);
  assert.equal(req.tool, "WebFetch");
  assert.deepEqual(req.suggestions, [
    { kind: "rule", label: "Always allow fetching from example.org", destination: "localSettings", where: "this project, only for you (.claude/settings.local.json)" },
  ]);
  session.answer(req.requestId, { allow: true, choice: 0 });
  await w.kind("turn_end");
  assert.deepEqual(decisions()[0].result.updatedPermissions, recordedSuggestions(requests, req.callId));
  assert.equal(w.events.find((e) => e.kind === "request_closed").agentId, spawn.agentId);
});

test("only suggestions Undivided can describe are offered; bypass never is; indexes follow what is shown", async (t) => {
  const odd = [
    { type: "setMode", mode: "bypassPermissions", destination: "session" },
    { type: "replaceRules", rules: [{ toolName: "Bash" }], behavior: "allow", destination: "session" },
    { type: "addRules", rules: [{ toolName: "Bash", ruleContent: "touch:*" }], behavior: "allow", destination: "userSettings" },
    { type: "addRules", rules: [{ toolName: "Edit" }], behavior: "allow", destination: "projectSettings" },
    { type: "setMode", mode: "dontAsk", destination: "session" },
    "not even an object",
    null,
  ];
  let original;
  const { session, w, prompt, decisions } = over(t, "suggestion-echoed", (requests) =>
    requests.map((r) => {
      if (r.options.toolUseID !== requests[0].options.toolUseID) return r;
      original = r.options.suggestions;
      return { ...r, options: { ...r.options, suggestions: [original[0], odd[0], odd[1], odd[2], odd[3], odd[4], odd[5], odd[6], original[2]] } };
    }),
  );
  session.send(prompt("touch s1.txt"));
  const { event: req } = await w.kind("request");
  assert.deepEqual(
    req.suggestions.map((s) => [s.kind, s.destination]),
    [["rule", "localSettings"], ["rule", "userSettings"], ["rule", "projectSettings"], ["mode", "session"]],
    "bypass, an unknown mode, a kind of change Undivided cannot describe and junk are left out",
  );
  assert.ok(!JSON.stringify(req).includes("bypass"));
  assert.equal(req.suggestions[1].label, 'Always allow commands starting with "touch"');
  assert.match(req.suggestions[1].where, /all your projects/);
  assert.equal(req.suggestions[2].label, "Always allow Edit");
  assert.match(req.suggestions[2].where, /shared/);
  // Index 1 is the userSettings rule as the SDK gave it; the dropped ones left no gap.
  assert.throws(() => session.answer(req.requestId, { allow: true, choice: req.suggestions.length }), AnswerRefused);
  session.answer(req.requestId, { allow: true, choice: 1 });
  await w.kind("turn_end");
  assert.deepEqual(decisions()[0].result.updatedPermissions, [odd[2]]);
});

test("a multi-select answer given as a list is joined with a comma and a space", async (t) => {
  const { session, w, prompt, decisions } = over(t, "questions");
  session.send(prompt("multiSelect question about which sports"));
  const { event: req } = await w.kind("request");
  assert.equal(req.questions.length, 1);
  assert.equal(req.questions[0].multiSelect, true);
  session.answer(req.requestId, { allow: true, answers: { "Which sports do you like?": ["Tennis", "Golf"] } });
  await w.kind("turn_end");
  assert.deepEqual(decisions()[0].result.updatedInput.answers, { "Which sports do you like?": "Tennis, Golf" });
  assert.deepEqual(decisions()[0].result.updatedInput.questions, req.input.questions, "the questions are returned as they came");
});

test("a plan that is sent back is framed so the model follows it; reject says so in words", async (t) => {
  const { session, w, prompt, decisions } = over(t, "plan-changes-then-approve");
  session.send(prompt("bye.txt"));
  const { event: req } = await w.kind("request");
  assert.equal(req.type, "plan");
  assert.equal(req.plan, req.input.plan);
  session.answer(req.requestId, { allow: false, message: "name the file farewell.txt instead." });
  await new Promise((r) => setImmediate(r)); // the SDK's promise settles a moment later
  assert.equal(decisions()[0].result.message, "The user wants changes to the plan before approving it. Their feedback: name the file farewell.txt instead. Revise the plan and ask for approval again.", "no doubled full stop");
  const second = (await w.until((e) => e.kind === "request" && e.requestId !== req.requestId, { what: "the revised plan" })).event;
  session.answer(second.requestId, { allow: false });
  await new Promise((r) => setImmediate(r));
  const msg = decisions()[1].result.message;
  assert.match(msg, /not approved|does not approve|did not approve|rejected/i);
  assert.ok(!("interrupt" in decisions()[1].result));
  assert.ok(!("interrupt" in decisions()[0].result));
});

test("a question and a tool can be declined with the user's own words", async (t) => {
  const { session, w, prompt, decisions } = over(t, "suggestion-echoed");
  session.send(prompt("touch s1.txt"));
  const { event: req } = await w.kind("request");
  session.answer(req.requestId, { allow: false, message: "not that one" });
  await w.kind("turn_end");
  assert.deepEqual(decisions()[0].result, { behavior: "deny", message: "not that one" });
});

test("a question that arrives without usable questions can only be declined", async (t) => {
  const { session, w, prompt, decisions } = over(t, "questions", (requests) =>
    requests.map((r, i) => (i === 0 ? { ...r, input: { questions: "nonsense" } } : r)),
  );
  session.send(prompt("which fruit do I prefer"));
  const { event: req } = await w.kind("request");
  assert.equal(req.type, "question");
  assert.deepEqual(req.questions, []);
  assert.throws(() => session.answer(req.requestId, { allow: true, answers: {} }), AnswerRefused);
  session.answer(req.requestId, { allow: false });
  await w.kind("turn_end");
  assert.equal(decisions()[0].result.behavior, "deny");
});

test("a stopped turn is marked on its end", async (t) => {
  const mapper = createMapper();
  const ends = [];
  for (const m of rows) for (const e of mapper.map(m)) if (e.kind === "turn_end") ends.push(e);
  assert.deepEqual(ends.map((e) => e.ok), [true, true, true, true, true, false]);
  assert.deepEqual(ends.map((e) => e.stopped === true), [false, false, false, false, false, true], "only the interrupted turn says it was stopped");
});

test("a turn stopped while a tool ran is stopped too, not failed", () => {
  // What Claude Code 2.1.337 sends when it is interrupted in a Bash command (seen with a dummy server).
  const result = { type: "result", subtype: "error_during_execution", is_error: true, terminal_reason: "aborted_tools", errors: ["[ede_diagnostic] result_type=user last_content_type=n/a stop_reason=tool_use"], session_id: "s" };
  const out = createMapper({ sessionId: "s" }).map(result);
  assert.deepEqual(out.map((e) => [e.kind, e.ok, e.stopped]), [["turn_end", false, true]], "and Claude Code's own words about it are not shown as an error");
});

// The rows of a prompt with an image and of slash commands (the rest is in test/composer.test.js).
test("an image alone, a custom command's XML and a local command's output map to a prompt and a reply, not to unknown", () => {
  const m = createMapper({ sessionId: "s" });
  const image = { type: "image", source: { type: "base64", media_type: "image/png", data: "iVBORw0KGgo=" } }; // 8 bytes
  const kinds = (events) => events.map((e) => e.kind);

  const alone = m.map({ type: "user", isReplay: true, parent_tool_use_id: null, session_id: "s", message: { role: "user", content: [image] } });
  assert.deepEqual(kinds(alone), ["prompt"]);
  assert.equal(alone[0].text, "");
  assert.deepEqual(alone[0].images, [{ mediaType: "image/png", bytes: 8 }]);
  assert.ok(!JSON.stringify(alone).includes("iVBORw0KGgo"), "no bytes");

  // The SDK's own XML for a command, in the stream's order and in the transcript's (with indentation).
  const live = m.map({ type: "user", isReplay: true, parent_tool_use_id: null, session_id: "s", message: { role: "user", content: "<command-message>hello</command-message>\n<command-name>/hello</command-name>\n<command-args>red  blue</command-args>" } });
  const past = m.map({ type: "user", isReplay: true, parent_tool_use_id: null, session_id: "s", message: { role: "user", content: "<command-name>/context</command-name>\n            <command-message>context</command-message>\n            <command-args></command-args>" } });
  assert.deepEqual([live[0].kind, live[0].text], ["prompt", "/hello red  blue"]);
  assert.deepEqual([past[0].kind, past[0].text], ["prompt", "/context"]);
  // A user's own text that merely mentions the tag is the user's.
  const typed = m.map({ type: "user", isReplay: true, parent_tool_use_id: null, session_id: "s", message: { role: "user", content: "what does <command-name> do?" } });
  assert.equal(typed[0].text, "what does <command-name> do?");

  // A local command has no user row; its output row says which command ran, and carries the structured data E3 will read.
  const local = m.map({
    type: "assistant",
    parent_tool_use_id: null,
    session_id: "s",
    message: { model: "<synthetic>", role: "assistant", content: [{ type: "text", text: "## Context Usage" }] },
    local_command_run: { command: "context", args: "" },
    context_usage: { total_tokens: 1 },
  });
  assert.deepEqual(kinds(local), ["prompt", "text"]);
  assert.equal(local[0].text, "/context");
  assert.equal(local[0].local, true, "the adapter is told this prompt was not echoed by the SDK");
  assert.equal(local[1].text, "## Context Usage");
  assert.equal(m.state.model, null, "the made-up model is not adopted");
});

// =================================================================================================
// commandsIn(cwd): what `/` offers in a folder before any session exists (the new-session window).
// =================================================================================================

/** A query double that answers supportedCommands() for the folder it was started in, and records how it was started. */
function folderQuery({ fail = false, delayMs = 10 } = {}) {
  const calls = [];
  const query = ({ prompt, options }) => {
    const call = { options, prompt, closed: false, asked: 0 };
    calls.push(call);
    return {
      async supportedCommands() {
        call.asked++;
        await new Promise((r) => setTimeout(r, delayMs));
        if (fail && options.cwd) throw new Error("no login"); // only a folder's query fails; the capabilities' own works
        return [
          { name: "compact", description: "Compact", argumentHint: "", aliases: [] },
          { name: "doctor", description: "Stays in the CLI", argumentHint: "", aliases: ["checkup"] },
          { name: "terminal-only", description: "Terminal only", argumentHint: "", aliases: [] },
          { name: `skill-of-${options.cwd?.split("/").pop() ?? "none"}`, description: "A project skill", argumentHint: "<what>", aliases: [] },
        ];
      },
      async supportedModels() {
        return [{ value: "haiku", displayName: "Haiku", supportedEffortLevels: ["low"] }];
      },
      async initializationResult() {
        return { terminal_slash_commands: ["terminal-only"] };
      },
      close() {
        call.closed = true;
      },
    };
  };
  return { query, calls };
}

test("commandsIn asks a query started as a session in that folder is, without a prompt, and closes it", async () => {
  const { query, calls } = folderQuery();
  const adapter = createAdapter({ query, env: { PATH: "/bin", ANTHROPIC_API_KEY: "sk-test", KEEP_ME: "1" } });
  const list = await adapter.commandsIn("/work/alpha");
  assert.equal(calls.length, 1);
  const { options, prompt } = calls[0];
  assert.equal(options.cwd, "/work/alpha");
  assert.equal(options.persistSession, false, "nothing is saved");
  assert.equal(options.settingSources, undefined, "the default settings sources, as a session start has them: the project's and the user's skills and commands");
  assert.deepEqual(options.systemPrompt, { type: "preset", preset: "claude_code" });
  assert.equal(options.env.ANTHROPIC_API_KEY, undefined);
  assert.equal(options.env.KEEP_ME, "1");
  assert.ok(!options.allowDangerouslySkipPermissions && options.permissionMode !== "bypassPermissions");
  assert.deepEqual(await prompt[Symbol.asyncIterator]().next(), { value: undefined, done: true }, "no prompt was sent: the input was only ended");
  assert.equal(calls[0].closed, true, "the query is closed");
  assert.deepEqual(list.map((c) => c.name), ["compact", "skill-of-alpha", "loop"], "less the commands that stay in the CLI, and what the SDK says is terminal-only; /loop, which was switched off for this question, is still offered");
  assert.deepEqual([options.env.CLAUDE_CODE_DISABLE_CRON, options.settings.env.CLAUDE_CODE_DISABLE_CRON, options.tools], ["1", "1", []], "a prompt that the folder has on a schedule is not sent");
  assert.deepEqual(list[1], { name: "skill-of-alpha", description: "A project skill", argumentHint: "<what>" });
});

test("commandsIn keeps a folder's list, one query per folder in flight, and a few folders at most", async () => {
  const { query, calls } = folderQuery();
  const adapter = createAdapter({ query, env: {}, commandsMax: 2 });
  const [a, b] = await Promise.all([adapter.commandsIn("/work/alpha"), adapter.commandsIn("/work/alpha")]);
  assert.equal(calls.length, 1, "two callers at once start one query");
  assert.deepEqual(a, b);
  await adapter.commandsIn("/work/alpha");
  assert.equal(calls.length, 1, "a success is kept");
  assert.equal((await adapter.commandsIn("/work/beta"))[1].name, "skill-of-beta", "another folder has its own list");
  assert.equal(calls.length, 2);
  await adapter.commandsIn("/work/gamma");
  assert.equal(calls.length, 3);
  await adapter.commandsIn("/work/alpha");
  assert.equal(calls.length, 4, "only two folders are kept: the oldest was dropped, so alpha is asked again");
  await adapter.commandsIn("/work/gamma");
  assert.equal(calls.length, 4, "the newest are still kept");
});

test("commandsIn keeps a success for a few minutes and asks again after", async () => {
  const { query, calls } = folderQuery({ delayMs: 1 });
  let now = 1_000_000;
  const adapter = createAdapter({ query, env: {}, now: () => now });
  await adapter.commandsIn("/work/alpha");
  now += 4 * 60_000;
  await adapter.commandsIn("/work/alpha");
  assert.equal(calls.length, 1, "four minutes on: still kept");
  now += 2 * 60_000;
  await adapter.commandsIn("/work/alpha");
  assert.equal(calls.length, 2, "six minutes on: asked again");
});

test("commandsIn falls back to the capabilities' commands without a folder and on a failure, and a failure is kept only briefly", async () => {
  const { query, calls } = folderQuery({ fail: true, delayMs: 1 });
  let now = 5_000;
  const adapter = createAdapter({ query, env: {}, now: () => now, commandsRetryMs: 100 });
  // No folder: the built-in list, with no query of its own.
  const none = await adapter.commandsIn(undefined);
  assert.deepEqual(none, (await adapter.capabilities()).commands, "no folder: what capabilities() lists");
  assert.ok(none.length > 0);
  assert.equal(calls.filter((c) => c.options.cwd !== undefined).length, 0, "no folder: no folder query");
  const before = calls.length;
  const failed = await adapter.commandsIn("/work/alpha");
  assert.deepEqual(failed, (await adapter.capabilities()).commands, "a failed query: the capabilities' list");
  const asks = calls.length;
  await adapter.commandsIn("/work/alpha");
  assert.equal(calls.length, asks, "a failure is kept for a moment");
  assert.ok(asks > before);
  now += 150;
  await adapter.commandsIn("/work/alpha");
  assert.equal(calls.length, asks + 1, "then tried again");
  assert.ok(calls.at(-1).closed, "a failed query is closed too");
});
