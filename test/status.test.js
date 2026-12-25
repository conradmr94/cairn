// The session's status, through adapter, state and server. T6 to T10, against the
// fake adapter and E1's recordings (test/fixtures/claude-daily/: `tasks-compact-clear` and `background`):
//   T6 the task list follows the agent          T7 a background task is listed and stopped
//   T8 context is reported, compaction marked   T9 cost and plan are carried
//   T10 status survives a reload
// Nothing here starts the SDK or a real Claude Code. Ids are read from the recordings, never written here.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import { createAdapter as createClaude } from "../src/adapter/claude.js";
import { createAdapter as createFake } from "../src/adapter/fake.js";
import { createMapper } from "../src/adapter/claude-map.js";
import { createChannel } from "../src/adapter/channel.js";
import { parseStream } from "../src/adapter/replay-query.js";
import { initialState, reduce, reduceAll } from "../src/session/state.js";
import { createSessionService, UnknownTask, TaskEnded } from "../src/session/service.js";
import { startSessionServer } from "../src/session/server.js";
import { createReplaySessions, readRows } from "./replay-sessions.js";
import { tempRoot, waitFor, sleep } from "./helpers.js";

// ---- the recordings -----------------------------------------------------------------------------

const daily = (name, file) => new URL(`./fixtures/claude-daily/${name}/${file}`, import.meta.url);
const tcc = parseStream(fs.readFileSync(daily("tasks-compact-clear", "stream.jsonl"), "utf8"));
const bg = parseStream(fs.readFileSync(daily("background", "stream.jsonl"), "utf8"));
const contextUsage = JSON.parse(fs.readFileSync(daily("tasks-compact-clear", "context-usage.json"), "utf8"));
const CWD = "/scratch/work";

/** The recording cut into turns: each ends with its `result`. */
function turnsOf(rows) {
  const out = [];
  let cur = [];
  for (const m of rows) {
    cur.push(m);
    if (m.type === "result") {
      out.push(cur);
      cur = [];
    }
  }
  if (cur.length) out.push(cur);
  return out;
}
const [TASKS_A, TASKS_B, COMPACT, AFTER_COMPACT, CLEAR, AFTER_CLEAR] = turnsOf(tcc);
const OLD_ID = tcc.find((m) => m.session_id).session_id;
const NEW_ID = tcc.find((m) => m.type === "system" && m.subtype === "init" && m.session_id !== OLD_ID).session_id;
const typedOf = (turn) => turn.find((m) => m.type === "user" && m.isReplay === true && typeof m.message.content === "string" && !m.message.content.startsWith("<")).message.content;
const BOUNDARY = tcc.find((m) => m.subtype === "compact_boundary").compact_metadata;

/** A mapper over some of the recording; the events it made, and the state they folded to, one by one. */
function run(rows, mapper = createMapper({})) {
  const events = [];
  const states = [];
  let state = initialState();
  for (const m of rows) {
    for (const e of mapper.map(m)) {
      events.push(e);
      state = reduce(state, e);
      states.push([e, state]);
    }
  }
  return { events, states, state, mapper };
}

const fold = (events) => events.reduce(reduce, initialState());
const task = (id, text, status) => ({ id, text, status });
const iso = (ms) => new Date(ms).toISOString();

// ---- a query whose messages the test feeds by hand ---------------------------------------------

const EMAIL = "someone@example.invalid";
const ORG = "Example Organisation Ltd";

/** The adapter's `query`: the test pushes rows; stopTask, getContextUsage and accountInfo are spies. */
function controlled({ context = [], account = { email: EMAIL, organization: ORG, subscriptionType: "max", apiProvider: "firstParty" }, commands = [], stopMs = 0, stopError = null } = {}) {
  const calls = [];
  const query = ({ prompt, options }) => {
    const out = createChannel();
    const call = { options, out, sent: [], stopTask: [], contextUsage: [], accountInfo: 0 };
    (async () => {
      for await (const m of prompt) call.sent.push(m.message.content);
    })();
    const it = out[Symbol.asyncIterator]();
    const q = {
      next: () => it.next(),
      return: () => it.return(),
      [Symbol.asyncIterator]: () => q,
      async interrupt() {},
      async setPermissionMode() {},
      async setModel() {},
      async applyFlagSettings() {},
      async supportedCommands() {
        return commands;
      },
      async stopTask(id) {
        call.stopTask.push(id);
        if (stopMs) await sleep(stopMs);
        if (stopError) throw new Error(stopError);
      },
      async getContextUsage(opts) {
        call.contextUsage.push(opts);
        const next = context[Math.min(call.contextUsage.length - 1, context.length - 1)];
        if (!next) throw new Error("no context numbers");
        return structuredClone(next);
      },
      async accountInfo() {
        call.accountInfo++;
        return structuredClone(account);
      },
      close: () => out.end(),
    };
    calls.push(call);
    return q;
  };
  const tick = () => new Promise((r) => setImmediate(r));
  return {
    query,
    calls,
    last: () => calls.at(-1),
    /** Rows, one event-loop turn apart, as the SDK would deliver them. */
    async play(rows, at = calls.length - 1) {
      for (const m of rows) {
        calls[at].out.push(m);
        await tick();
      }
    },
  };
}

/** Reads a session's events into a list as they arrive. */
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

/** A service over the Claude adapter and a controlled query, with a session that has sent its first prompt. */
async function claudeSession(t, text, opts = {}) {
  const { create = {}, ...controls } = opts;
  const ctl = controlled(controls);
  const adapter = createClaude({ query: ctl.query, env: {} });
  const service = createSessionService({ adapter });
  t.after(() => service.shutdown());
  const live = service.create({ cwd: CWD, ...create });
  live.send(text);
  await waitFor(() => ctl.calls.length === 1);
  return { ctl, service, live, adapter };
}

// ---- T6 -----------------------------------------------------------------------------------------

test("the task list follows the agent", async (t) => {
  // Through the mapper and the reducer: every change of the list is an event, and the state is the list.
  const first = run(TASKS_A);
  const seen = first.states.filter(([e]) => e.kind === "tasks").map(([, s]) => s.tasks);
  assert.deepEqual(seen, [
    [task("1", "say-hi", "pending")],
    [task("1", "say-hi", "pending"), task("2", "say-ho", "pending")],
    [task("1", "say-hi", "pending"), task("2", "say-ho", "pending"), task("3", "say-hum", "pending")],
    [task("1", "say-hi", "in_progress"), task("2", "say-ho", "pending"), task("3", "say-hum", "pending")],
    [task("1", "say-hi", "completed"), task("2", "say-ho", "pending"), task("3", "say-hum", "pending")],
  ], "each create and each update changes the list once, in the order the agent made them");

  // Next turn: one completed, one deleted, one added; TaskList then says what is already known (no change).
  const second = run(TASKS_B, first.mapper);
  const after = second.events.filter((e) => e.kind === "tasks");
  assert.equal(after.length, 3, "the TaskList call changed nothing, so it says nothing");
  const state = reduceAll(first.state, second.events);
  assert.deepEqual(state.tasks, [task("1", "say-hi", "completed"), task("2", "say-ho", "completed"), task("4", "say-hey", "pending")]);
  assert.ok(state.items.some((i) => i.type === "step" && i.tool === "TaskCreate"), "the calls themselves stay in the log");
  for (const r of [first, second]) assert.ok(!r.events.some((e) => e.kind === "unknown"), "nothing in these turns is unrecognised");
});

test("the task list follows the agent: a TaskList result replaces the list; one that says nothing leaves it", () => {
  const mapper = createMapper({});
  const call = (id, name, input) => ({ type: "assistant", session_id: "s", message: { model: "m", content: [{ type: "tool_use", id, name, input }] } });
  const back = (id, content, extra = {}) => ({ type: "user", session_id: "s", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content }] }, ...extra });
  const rows = [
    call("a", "TaskCreate", { subject: "one", description: "d" }),
    back("a", "Task #1 created successfully: one"),
    call("b", "TaskList", {}),
    back("b", "#1 [completed] one\n#7 [in_progress] seven\n#8 [pending] eight"),
  ];
  const { state } = run(rows, mapper);
  assert.deepEqual(state.tasks, [task("1", "one", "completed"), task("7", "seven", "in_progress"), task("8", "eight", "pending")]);
  // A failed call changes nothing; an update of a task the list never had changes nothing either.
  const more = run([call("c", "TaskUpdate", { taskId: "99", status: "completed" }), back("c", "Updated task #99 status"), call("d", "TaskUpdate", { taskId: "7", status: "completed" }), back("d", "nope", { })], mapper);
  assert.equal(more.events.filter((e) => e.kind === "tasks").length, 1, "only the update of a known task");
  const failed = run([call("e", "TaskUpdate", { taskId: "8", status: "completed" }), { ...back("e", "Error: no"), message: { role: "user", content: [{ type: "tool_result", tool_use_id: "e", content: "Error: no", is_error: true }] } }], mapper);
  assert.ok(!failed.events.some((e) => e.kind === "tasks"), "a call that failed did not change the list");
});

test("the task list follows the agent: the adapter asks for the task tools, and for nothing else", async (t) => {
  const { ctl } = await claudeSession(t, typedOf(TASKS_A));
  const o = ctl.last().options;
  assert.deepEqual(o.allowedTools, ["TaskCreate", "TaskGet", "TaskList", "TaskUpdate"], "exactly the Task* tools");
  assert.equal(typeof o.canUseTool, "function", "everything else still asks");
  assert.ok(!("tools" in o) && !("disallowedTools" in o) && o.allowDangerouslySkipPermissions === undefined, "nothing else about the toolset or the permissions is set");
  assert.deepEqual(o.systemPrompt, { type: "preset", preset: "claude_code" }, "no prompt of Undivided's own");
});

// ---- T7 -----------------------------------------------------------------------------------------

const STOPPED_ID = bg.find((m) => m.subtype === "task_started").task_id;
const STOPPED_LABEL = bg.find((m) => m.subtype === "task_started").description;
const STARTED_MS = bg.find((m) => m.subtype === "background_tasks_changed" && m.tasks.length).tasks[0].start_time;
const bgIndex = (pred) => bg.findIndex(pred);
const stoppedAt = bgIndex((m) => m.subtype === "task_notification" && m.task_id === STOPPED_ID);
const startedAt = bgIndex((m) => m.subtype === "task_started" && m.task_id === STOPPED_ID);
const SECOND_ID = bg.filter((m) => m.subtype === "task_started")[1].task_id;

test("a background task is listed and stopped: the recording", () => {
  const upToStart = run(bg.slice(0, startedAt + 3));
  assert.deepEqual(upToStart.state.background, [{ id: STOPPED_ID, kind: "bash", label: STOPPED_LABEL, running: true, startedAt: iso(STARTED_MS) }]);
  assert.deepEqual(upToStart.state.agents, [], "a shell command is not a subagent");
  assert.ok(!upToStart.events.some((e) => e.kind === "spawn" || e.kind === "agent_end"));

  // It was stopped from outside: marked ended, kept in the list, and no subagent appears for it.
  const all = run(bg);
  const mine = (s) => s.background.find((b) => b.id === STOPPED_ID);
  assert.equal(mine(all.state).running, false);
  assert.equal(mine(all.state).label, STOPPED_LABEL);
  assert.equal(all.state.background.find((b) => b.id === SECOND_ID).running, false, "the one that ran to its end is marked ended too");
  assert.ok(!all.events.some((e) => e.kind === "spawn" || e.kind === "agent_end"), "no subagent was ever started");
  const ended = all.states.find(([e]) => e.kind === "background" && e.taskId === STOPPED_ID && e.running === false)[1];
  assert.equal(ended.background.length, 1, "it ended before the second one began");

  // The notice Claude Code gives the model is shown as what it is, not as something the user typed.
  const note = all.state.items.find((i) => i.type === "prompt" && i.source === "task-notification");
  assert.ok(note, "the harness's notification is a prompt marked with its source");
  assert.match(note.text, new RegExp(STOPPED_LABEL));
  assert.ok(!note.text.includes("<task-notification>"), "in words, not the XML");
  assert.ok(!all.state.items.some((i) => i.type === "prompt" && !i.source && /task-notification/.test(i.text)));
  assert.ok(stoppedAt > startedAt);
});

test("a background task is listed and stopped: stopTask reaches the SDK once, for a task the session reported", async (t) => {
  const { ctl, live } = await claudeSession(t, typedOf(turnsOf(bg)[0]));
  const endAt = bgIndex((m) => m.subtype === "task_updated" && m.task_id === STOPPED_ID);
  await ctl.play(bg.slice(0, endAt));
  await waitFor(() => live.state.background.some((b) => b.id === STOPPED_ID && b.running));

  // Refused: an id the session never reported. Nothing reaches the SDK.
  await assert.rejects(live.stopTask("not-a-task"), UnknownTask);
  await assert.rejects(live.stopTask(""), UnknownTask);
  assert.deepEqual(ctl.last().stopTask, []);

  await live.stopTask(STOPPED_ID);
  assert.deepEqual(ctl.last().stopTask, [STOPPED_ID], "once");

  // Claude Code reports it ended; then a second stop is refused and the SDK still has been asked once.
  await ctl.play(bg.slice(endAt, bgIndex((m) => m.subtype === "init" && bg.indexOf(m) > stoppedAt)));
  await waitFor(() => live.state.background.some((b) => b.id === STOPPED_ID && !b.running));
  await assert.rejects(live.stopTask(STOPPED_ID), TaskEnded);
  assert.deepEqual(ctl.last().stopTask, [STOPPED_ID]);
  assert.deepEqual(ctl.last().sent, [typedOf(turnsOf(bg)[0])], "Undivided sent the one prompt it was given and nothing of its own");
});

test("a background task is listed and stopped: the automatic turn after a natural end is mapped, not triggered", async (t) => {
  const natural = bg.slice(bgIndex((m) => m.subtype === "task_started" && m.task_id === SECOND_ID) - 2);
  const { ctl, live } = await claudeSession(t, "run it");
  await ctl.play(natural);
  await waitFor(() => live.state.background.some((b) => b.id === SECOND_ID && !b.running));
  assert.deepEqual(ctl.last().sent, ["run it"], "nothing was sent for the extra turn: Claude Code made it");
  assert.deepEqual(ctl.last().stopTask, []);
});

test("a background task is listed and stopped: over HTTP, with the token, for a known task only", async (t) => {
  const ctx = await serve(t, { backgroundMs: 60_000 });
  assert.equal((await ctx.post(`/api/sessions/${ctx.id}/prompt`, { text: "background" })).status, 200);
  const running = await waitFor(() => ctx.state().background.find((b) => b.running));
  const id = running.value.id;
  const url = `/api/sessions/${ctx.id}/stop-task`;

  // No token, or the wrong origin: nothing is looked at.
  assert.equal((await call(ctx.srv.port, "POST", url, { headers: { Origin: ctx.srv.origin }, json: { taskId: id } })).status, 403);
  assert.equal((await call(ctx.srv.port, "POST", url, { headers: { ...ctx.auth, Origin: "http://evil.example" }, json: { taskId: id } })).status, 403);
  assert.deepEqual(ctx.stops, []);
  assert.equal(ctx.state().background.find((b) => b.id === id).running, true);

  // The body is checked; an unknown id is a 404 and never reaches the session.
  assert.equal((await ctx.post(url, {})).status, 400);
  assert.equal((await ctx.post(url, { taskId: 5 })).status, 400);
  assert.equal((await ctx.post(url, { taskId: "nope" })).status, 404);
  assert.equal((await ctx.post("/api/sessions/nope/stop-task", { taskId: id })).status, 404);
  assert.deepEqual(ctx.stops, []);

  const done = await ctx.post(url, { taskId: id });
  assert.equal(done.status, 200, done.body);
  assert.deepEqual(ctx.stops, [id]);
  await waitFor(() => ctx.state().background.find((b) => b.id === id && !b.running));
  const again = await ctx.post(url, { taskId: id });
  assert.equal(again.status, 409, "already ended");
  assert.deepEqual(ctx.stops, [id], "the session was not asked again");
  // A stop never causes a turn of its own.
  await sleep(60);
  assert.ok(!ctx.state().items.some((i) => i.type === "prompt" && i.source === "task-notification"));
});

test("a background task is listed and stopped: a task that ends by itself is marked ended, and the extra turn shows its source", async (t) => {
  const ctx = await serve(t, { backgroundMs: 80 });
  await ctx.post(`/api/sessions/${ctx.id}/prompt`, { text: "background" });
  await waitFor(() => ctx.state().background.some((b) => b.running));
  await waitFor(() => ctx.state().background.length === 1 && !ctx.state().background[0].running, { timeoutMs: 3000 });
  await waitFor(() => ctx.state().items.some((i) => i.type === "prompt" && i.source === "task-notification") && ctx.state().phase === "finished", { timeoutMs: 3000 });
  assert.equal((await ctx.post(`/api/sessions/${ctx.id}/stop-task`, { taskId: ctx.state().background[0].id })).status, 409);
});

// ---- T8 -----------------------------------------------------------------------------------------

test("context is reported and compaction is marked: the marker, in the order it happened", () => {
  const before = run([...TASKS_A, ...TASKS_B]);
  const r = run(COMPACT, before.mapper);
  const kinds = r.events.map((e) => e.kind).filter((k) => k !== "session");
  assert.deepEqual(kinds, ["prompt", "compacted", "turn_end"], "what was typed, the marker, the end of that turn");
  const [typed] = r.events;
  assert.equal(typed.text, "/compact");
  assert.ok(!r.events.some((e) => e.kind === "unknown"), "the boundary, the summary and the output row are no longer unrecognised");
  const marker = reduceAll(before.state, r.events).items.find((i) => i.type === "compacted");
  assert.equal(marker.trigger, "manual");
  assert.equal(marker.before, BOUNDARY.pre_tokens);
  assert.equal(marker.after, BOUNDARY.post_tokens);
  assert.equal(typeof marker.label, "string");
  assert.ok(!r.events.some((e) => e.sessionId !== OLD_ID), "the session id is the same");
  assert.ok(!JSON.stringify(r.events).includes("This session is being continued"), "the summary text is not a prompt");
});

test("context is reported and compaction is marked: an automatic compaction is marked at once", () => {
  const m = createMapper({});
  const [e] = m.map({ type: "system", subtype: "compact_boundary", session_id: "s", compact_metadata: { trigger: "auto", pre_tokens: 190000, post_tokens: 30000 } });
  assert.deepEqual([e.kind, e.trigger, e.before, e.after], ["compacted", "auto", 190000, 30000]);
});

test("context is reported and compaction is marked: the numbers are the SDK's own, read at the end of each turn", async (t) => {
  const { ctl, live } = await claudeSession(t, typedOf(TASKS_A), { context: [contextUsage.beforeCompact, contextUsage.afterCompact, contextUsage.afterClearAndOneMessage] });
  assert.equal(live.state.context, null, "nothing is known before a turn has ended");
  await ctl.play(TASKS_A);
  await waitFor(() => live.state.context);
  const b = contextUsage.beforeCompact;
  assert.deepEqual(live.state.context, { used: b.totalTokens, max: b.maxTokens, percent: b.percentage }, "as reported: no figure of Undivided's own");
  assert.deepEqual(ctl.last().contextUsage, [{ detail: "summary" }]);

  // A second turn, then the compaction: one reading each.
  live.send(typedOf(TASKS_B));
  await ctl.play(TASKS_B);
  await waitFor(() => ctl.last().contextUsage.length === 2);
  live.send("/compact");
  await ctl.play(COMPACT);
  await waitFor(() => ctl.last().contextUsage.length === 3);
  await waitFor(() => live.state.context.used === contextUsage.afterClearAndOneMessage.totalTokens);
  const marker = live.state.items.find((i) => i.type === "compacted");
  assert.deepEqual([marker.trigger, marker.before, marker.after], ["manual", BOUNDARY.pre_tokens, BOUNDARY.post_tokens]);
  assert.equal(live.state.id, OLD_ID, "a compaction keeps the session id");
  assert.ok(live.state.items.some((i) => i.type === "prompt" && i.text === "/compact"));

  // Not on a timer: with no turn ending, nothing more is asked.
  const n = ctl.last().contextUsage.length;
  await sleep(150);
  assert.equal(ctl.last().contextUsage.length, n);
});

test("context is reported and compaction is marked: numbers that cannot be read leave the last ones, and the session goes on", async (t) => {
  const { ctl, live } = await claudeSession(t, typedOf(TASKS_A), { context: [] });
  await ctl.play(TASKS_A);
  await waitFor(() => live.state.phase === "finished");
  await sleep(30);
  assert.equal(live.state.context, null);
  assert.ok(!live.state.items.some((i) => i.type === "error" || i.type === "unknown"));
});

test("context is reported and compaction is marked: /clear starts a new session id and the service follows it", async (t) => {
  const { ctl, live, service } = await claudeSession(t, typedOf(TASKS_A));
  const handle = live.id;
  await ctl.play(TASKS_A);
  await waitFor(() => live.state.tasks.length === 3);
  live.send("/clear");
  await ctl.play([...CLEAR]);
  await waitFor(() => live.state.id === NEW_ID);

  assert.equal(live.id, handle, "the handle a page holds stays valid");
  assert.equal(service.get(handle), live);
  assert.equal(service.liveOf(NEW_ID), live, "the new session id is the one that is open");
  assert.equal(service.liveOf(OLD_ID), null, "the cleared conversation is a past one now, resumable by itself");
  assert.ok(live.state.items.some((i) => i.type === "cleared"), "the log shows a marker");
  assert.deepEqual(live.state.tasks, [], "a new conversation has no task list");
  assert.deepEqual(live.state.background, []);
  assert.ok(live.state.items.length > 3, "what was said before is still in the log");
  assert.equal(service.list().find((s) => s.id === handle).sessionId, NEW_ID);

  // The next query resumes the new conversation, not the old.
  ctl.last().out.end();
  await sleep(20);
  live.send("again");
  await waitFor(() => ctl.calls.length === 2);
  assert.equal(ctl.calls[1].options.resume, NEW_ID);
});

// ---- T9 -----------------------------------------------------------------------------------------

test("cost and plan are carried", async (t) => {
  const { ctl, live } = await claudeSession(t, typedOf(TASKS_A));
  assert.equal(live.state.usage, null);
  await ctl.play(TASKS_A);
  await waitFor(() => live.state.usage);
  const results = tcc.filter((m) => m.type === "result");
  assert.deepEqual(live.state.usage, { costUsd: results[0].total_cost_usd, turns: 1 });
  assert.deepEqual(live.state.account, { plan: "max" }, "the plan name, from subscriptionType and nothing else");
  await waitFor(() => ctl.last().accountInfo === 2); // when the query started, and after its first turn

  live.send(typedOf(TASKS_B));
  await ctl.play(TASKS_B);
  await waitFor(() => live.state.usage.turns === 2);
  assert.deepEqual(live.state.usage, { costUsd: results[1].total_cost_usd, turns: 2 }, "the SDK's figure is cumulative, so it replaces");
  live.send("/compact");
  await ctl.play(COMPACT);
  await waitFor(() => live.state.usage.costUsd === results[2].total_cost_usd);
  assert.equal(live.state.usage.turns, 2, "a command that is not a model turn is not counted");
  await waitFor(() => ctl.last().accountInfo === 4); // after each turn, because the settings a session runs on may have changed
});

test("cost and plan are carried: the account's email and organisation never enter state, stream or log (N6)", async (t) => {
  const { ctl, live } = await claudeSession(t, typedOf(TASKS_A));
  const events = [];
  live.subscribe({ onEvent: (e) => events.push(e) });
  await ctl.play(TASKS_A);
  await waitFor(() => live.state.account && live.state.usage);
  const everything = JSON.stringify([live.state, events]);
  for (const secret of [EMAIL, ORG, "example.invalid", "Example Organisation"]) assert.ok(!everything.includes(secret), secret);
  assert.deepEqual(Object.keys(live.state.account), ["plan"]);
});

test("cost and plan are carried: without a plan name there is no account, and a failing call changes nothing", async (t) => {
  const none = await claudeSession(t, typedOf(TASKS_A), { account: { apiProvider: "bedrock" } });
  await none.ctl.play(TASKS_A);
  await waitFor(() => none.live.state.usage);
  assert.equal(none.live.state.account, null);
});

test("cost and plan are carried: a rate limit that is not the normal one is carried as plain text, the normal one is noise", () => {
  const info = (extra) => ({ type: "rate_limit_event", session_id: "s", rate_limit_info: { status: "allowed", resetsAt: 1796659200, rateLimitType: "five_hour", utilization: 0.92, ...extra } });
  const m = createMapper({});
  assert.deepEqual(m.map(info({})), [], "allowed is dropped, as it was");
  const [warn] = m.map(info({ status: "allowed_warning" }));
  assert.equal(warn.kind, "limits");
  for (const part of ["five_hour", "allowed_warning", "0.92", iso(1796659200 * 1000)]) assert.ok(warn.text.includes(part), `${part} is in: ${warn.text}`);
  assert.ok(!/(?:^|\W)(slow down|stop|upgrade|buy|wait)(?:\W|$)/i.test(warn.text), "no advice, no interpretation");
  assert.deepEqual(fold([warn]).limits, { text: warn.text });

  const [rejected] = m.map(info({ status: "rejected", rateLimitType: "seven_day", resetsAt: undefined, utilization: undefined }));
  assert.match(rejected.text, /seven_day/);
  assert.match(rejected.text, /rejected/);
  assert.ok(!/undefined|NaN|null/.test(rejected.text), "a field the event lacks is left out, not guessed");

  // Back to normal, one kind of limit at a time: each warning is withdrawn when its own kind is normal again.
  const [mid] = m.map(info({}));
  assert.equal(mid.kind, "limits");
  assert.ok(mid.text.includes("seven_day") && !mid.text.includes("five_hour"), `only the seven_day one is left: ${mid.text}`);
  const [clear] = m.map(info({ rateLimitType: "seven_day" }));
  assert.deepEqual([clear.kind, clear.text], ["limits", null]);
  assert.equal(fold([warn, mid, clear]).limits, null);
  assert.deepEqual(m.map(info({})), [], "and normal again is noise again");

  // The recordings' events are all the normal one, so they add nothing.
  const recorded = run(tcc).events.filter((e) => e.kind === "limits");
  assert.deepEqual(recorded, []);
});

// ---- T10 ----------------------------------------------------------------------------------------

const TRANSCRIPT = readRows(daily("tasks-compact-clear", "transcript.jsonl"));
const AFTER_CLEAR_ROWS = readRows(daily("tasks-compact-clear", "transcript-after-clear.jsonl"));
const SESSION_ID = TRANSCRIPT[0].sessionId;
const historyOf = async (rows, sessionId = SESSION_ID) => {
  const sdk = createReplaySessions({ sessions: [{ sessionId, cwd: CWD, rows }] });
  const adapter = createClaude({ query: () => { throw new Error("no query"); }, sessions: sdk, env: {} });
  return { events: await adapter.history(sessionId), sdk };
};
const boundaryAt = TRANSCRIPT.findIndex((r) => r.subtype === "compact_boundary");

test("status survives a reload", async () => {
  // A session that was not compacted: the list read back is the list the live stream gave.
  const { events } = await historyOf(TRANSCRIPT.slice(0, boundaryAt));
  const read = reduceAll(initialState({ id: SESSION_ID }), events);
  const live = run([...TASKS_A, ...TASKS_B]).state;
  assert.deepEqual(read.tasks, live.tasks);
  assert.deepEqual(read.tasks, [task("1", "say-hi", "completed"), task("2", "say-ho", "completed"), task("4", "say-hey", "pending")]);
  assert.equal(reduceAll(initialState(), events).phase, "finished");
});

test("status survives a reload: after a compaction the reader returns the chain after the boundary, and the marker says so", async () => {
  // What the SDK's reader returns after a compaction: the summary row, the preserved tail,
  // the /compact command row and its output row, then what came after. Everything before is not returned.
  const summary = TRANSCRIPT.findIndex((r) => r.isCompactSummary === true);
  const tail = TRANSCRIPT.findIndex((r) => r.type === "assistant" && r.message.content.some((b) => b.type === "text" && b.text === "2"));
  const chain = [TRANSCRIPT[summary], TRANSCRIPT[tail], ...TRANSCRIPT.slice(summary + 1).filter((r) => (r.type === "user" || r.type === "assistant") && r.isMeta !== true)];
  const { events } = await historyOf(chain);
  const state = reduceAll(initialState({ id: SESSION_ID }), events);
  assert.equal(state.items[0].type, "compacted", "the earlier conversation is gone from the reader, and the log says it was compacted");
  assert.ok(!state.items.some((i) => i.type === "prompt" && /This session is being continued/.test(i.text)), "the summary is not a prompt");
  assert.deepEqual(state.items.filter((i) => i.type === "prompt").map((i) => i.text), ["/compact", typedOf(AFTER_COMPACT)]);
  assert.deepEqual(state.tasks, [], "the calls before the boundary are not returned, so the list cannot be rebuilt");
  assert.equal(state.phase, "finished");
  assert.equal(state.usage, null);
  assert.equal(state.context, null);
});

test("status survives a reload: a cleared session's new id has its own history", async () => {
  const id = AFTER_CLEAR_ROWS[1].sessionId;
  assert.equal(id, NEW_ID);
  const { events } = await historyOf(AFTER_CLEAR_ROWS, id);
  assert.ok(events.every((e) => e.sessionId === id));
  const state = reduceAll(initialState({ id }), events);
  assert.deepEqual(state.items.filter((i) => i.type === "prompt").map((i) => i.text), ["/clear", typedOf(AFTER_CLEAR)]);
  assert.deepEqual(state.tasks, []);
});

test("status survives a reload: a background task's notification is not a prompt, and the running list is not kept", async () => {
  const rows = readRows(daily("background", "transcript.jsonl"));
  const id = rows[0].sessionId;
  const { events } = await historyOf(rows, id);
  const state = reduceAll(initialState({ id }), events);
  assert.ok(!state.items.some((i) => i.type === "prompt" && /task-notification/.test(i.text)));
  assert.ok(state.items.some((i) => i.type === "step" && i.tool === "Bash"), "the command that started it is in the log");
  assert.deepEqual(state.background, [], "what runs is a thing of the process, not of the transcript");
});

test("status survives a reload: a resumed live session starts from the history and keeps the list", async (t) => {
  const { events } = await historyOf(TRANSCRIPT.slice(0, boundaryAt));
  const sdk = createReplaySessions({ sessions: [{ sessionId: SESSION_ID, cwd: tempRoot(t), rows: TRANSCRIPT.slice(0, boundaryAt) }] });
  const ctl = controlled();
  const service = createSessionService({ adapter: createClaude({ query: ctl.query, sessions: sdk, env: {} }) });
  t.after(() => service.shutdown());
  const live = await service.resume(await service.findPast(SESSION_ID));
  assert.deepEqual(live.state.tasks, reduceAll(initialState(), events).tasks);
  assert.equal(live.state.tasks.length, 3);
  assert.equal(ctl.calls.length, 0, "reading and resuming sent nothing");
});

// ---- the fake adapter ---------------------------------------------------------------------------

/** Every call that reaches a fake session's stopTask. */
function spied(adapter) {
  const stops = [];
  const open = adapter.open.bind(adapter);
  adapter.open = (opts) => {
    const s = open(opts);
    const stop = s.stopTask.bind(s);
    s.stopTask = (id) => (stops.push(id), stop(id));
    return s;
  };
  return stops;
}

function call(port, method, urlPath, { headers = {}, json } = {}) {
  return new Promise((resolve, reject) => {
    const data = json !== undefined ? JSON.stringify(json) : undefined;
    const h = { ...(data !== undefined ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(data) } : {}), ...headers };
    const req = http.request({ host: "127.0.0.1", port, method, path: urlPath, headers: h }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (d) => (text += d));
      res.on("end", () => {
        let parsed = null;
        try { parsed = JSON.parse(text); } catch { /* not JSON */ }
        resolve({ status: res.statusCode, body: text, json: parsed });
      });
    });
    req.on("error", reject);
    if (data !== undefined) req.write(data);
    req.end();
  });
}

async function serve(t, fakeOpts = {}, { failStop = null } = {}) {
  const adapter = createFake({ delayMs: 1, ...fakeOpts });
  const stops = spied(adapter);
  if (failStop) {
    const open = adapter.open.bind(adapter);
    adapter.open = (opts) => Object.assign(open(opts), { stopTask: async () => { throw new Error(failStop); } });
  }
  const srv = await startSessionServer({ adapter, port: 0, host: "127.0.0.1" });
  t.after(() => srv.close());
  const page = await call(srv.port, "GET", "/");
  const token = /<meta name="undivided-token" content="([^"]+)">/.exec(page.body)?.[1];
  assert.ok(token);
  const auth = { "X-Undivided-Token": token, Origin: srv.origin };
  const post = (p, json, headers = auth) => call(srv.port, "POST", p, { headers, json });
  const created = await post("/api/sessions", { cwd: tempRoot(t) });
  assert.equal(created.status, 200, created.body);
  const id = created.json.id;
  return { srv, auth, id, post, stops, state: () => srv.service.get(id).state };
}

async function fakeSession(t, opts = {}) {
  const adapter = createFake({ delayMs: 1, ...opts });
  const stops = spied(adapter);
  const service = createSessionService({ adapter });
  t.after(() => service.shutdown());
  const live = service.create({ cwd: tempRoot(t) });
  return { adapter, service, live, stops };
}

test("the fake: `tasks` changes a list the way an agent does", async (t) => {
  const { live } = await fakeSession(t);
  const lists = [];
  live.subscribe({ onEvent: (e) => e.kind === "tasks" && lists.push(e.tasks.map((x) => `${x.id}:${x.status}`).join(" ")) });
  live.send("tasks");
  await waitFor(() => live.state.phase === "finished");
  assert.ok(lists.length >= 4, lists.join(" | "));
  assert.deepEqual(lists[0], "1:pending");
  assert.equal(new Set(lists).size, lists.length, "every change is a change");
  assert.deepEqual(live.state.tasks.map((x) => x.status), ["completed", "in_progress", "pending"]);
  assert.ok(live.state.tasks.every((x) => x.text));
  assert.ok(live.state.items.some((i) => i.type === "step" && i.tool === "TaskCreate"));
});

test("the fake: `background` runs a while and can be stopped; left alone it ends and Claude's extra turn follows", async (t) => {
  const stopped = await fakeSession(t, { backgroundMs: 60_000 });
  stopped.live.send("background");
  await waitFor(() => stopped.live.state.phase === "finished" && stopped.live.state.background.some((b) => b.running));
  const [one] = stopped.live.state.background;
  assert.deepEqual([one.kind, typeof one.label, typeof one.startedAt], ["bash", "string", "string"]);
  await assert.rejects(stopped.live.stopTask("nope"), UnknownTask);
  await stopped.live.stopTask(one.id);
  await waitFor(() => stopped.live.state.background.every((b) => !b.running));
  await assert.rejects(stopped.live.stopTask(one.id), TaskEnded);
  await sleep(40);
  assert.ok(!stopped.live.state.items.some((i) => i.source === "task-notification"), "a stop is not followed by a turn");
  assert.deepEqual(stopped.stops, [one.id]);

  const left = await fakeSession(t, { backgroundMs: 60 });
  left.live.send("background");
  await waitFor(() => left.live.state.items.some((i) => i.type === "prompt" && i.source === "task-notification"), { timeoutMs: 4000 });
  await waitFor(() => left.live.state.phase === "finished" && left.live.state.background.every((b) => !b.running));
  const kinds = left.live.state.items.map((i) => i.type);
  assert.ok(kinds.lastIndexOf("reply") > kinds.findIndex((_, k) => left.live.state.items[k].source === "task-notification"), "the extra turn has a reply");
});

test("the fake: /compact marks a compaction and keeps the id; /clear starts a new id the service follows", async (t) => {
  const { live, service } = await fakeSession(t);
  const handle = live.id;
  const first = live.state.id;
  live.send("status");
  await waitFor(() => live.state.phase === "finished" && live.state.context);
  const before = live.state.context.used;
  live.send("/compact");
  await waitFor(() => live.state.items.some((i) => i.type === "compacted") && live.state.context.used < before);
  const marker = live.state.items.find((i) => i.type === "compacted");
  assert.equal(marker.trigger, "manual");
  assert.ok(marker.after < marker.before);
  assert.equal(live.state.id, first);
  assert.ok(live.state.items.some((i) => i.type === "prompt" && i.text === "/compact"));

  live.send("/clear");
  await waitFor(() => live.state.id !== first && live.state.phase === "finished");
  assert.equal(live.id, handle);
  assert.equal(service.get(handle), live);
  assert.equal(service.liveOf(live.state.id), live);
  assert.equal(service.liveOf(first), null);
  assert.ok(live.state.items.some((i) => i.type === "cleared"));
  assert.deepEqual(live.state.tasks, []);
  assert.equal(live.state.usage?.costUsd ?? 0, 0, "a new conversation starts from nothing");
});

test("the fake: `status` carries a plan, context numbers and a cost; `limit` a warning in words", async (t) => {
  const { live } = await fakeSession(t);
  live.send("status");
  await waitFor(() => live.state.phase === "finished" && live.state.context && live.state.usage && live.state.account);
  assert.equal(typeof live.state.account.plan, "string");
  assert.deepEqual(Object.keys(live.state.account), ["plan"]);
  assert.ok(live.state.context.used > 0 && live.state.context.max > live.state.context.used);
  assert.equal(live.state.usage.turns, 1);
  const cost = live.state.usage.costUsd;
  live.send("status");
  await waitFor(() => live.state.usage.turns === 2);
  assert.ok(live.state.usage.costUsd > cost, "cumulative");
  assert.equal(live.state.limits, null);
  live.send("limit");
  await waitFor(() => live.state.limits);
  assert.equal(typeof live.state.limits.text, "string");
  assert.deepEqual(Object.keys(live.state.limits), ["text"]);
});

test("the fake: words that were keywords before still are, and a plain turn says nothing new", async (t) => {
  const { live } = await fakeSession(t);
  const kinds = [];
  live.subscribe({ onEvent: (e) => kinds.push(e.kind) });
  live.send("hello there");
  await waitFor(() => live.state.phase === "finished");
  assert.deepEqual(kinds.filter((k) => !["text_delta"].includes(k)), ["prompt", "text", "turn_end"]);
  assert.equal(live.state.tasks.length + live.state.background.length, 0);
  assert.deepEqual([live.state.context, live.state.usage, live.state.account, live.state.limits], [null, null, null, null]);
});

// ---- state ---------------------------------------------------------------------------------------

test("the state: the new fields start empty, and events fold into them", () => {
  const s = initialState();
  assert.deepEqual([s.tasks, s.background, s.context, s.usage, s.account, s.limits, s.contextUsed], [[], [], null, null, null, null, null]);
  const ev = (kind, f) => ({ sessionId: "s", agentId: null, parentAgentId: null, ts: "2026-12-07T10:00:00.000Z", kind, ...f });
  let x = reduce(s, ev("background", { taskId: "b1", taskKind: "bash", label: "sleep", running: true, startedAt: "2026-12-07T10:00:00.000Z" }));
  assert.deepEqual(x.background, [{ id: "b1", kind: "bash", label: "sleep", running: true, startedAt: "2026-12-07T10:00:00.000Z" }]);
  x = reduce(x, ev("background", { taskId: "b1", running: false }));
  assert.deepEqual(x.background, [{ id: "b1", kind: "bash", label: "sleep", running: false, startedAt: "2026-12-07T10:00:00.000Z" }], "ending keeps what was known");
  assert.equal(reduce(x, ev("background", { taskId: "b1", running: false })), x, "nothing changes, so the same state");
  x = reduce(x, ev("context", { used: 10, max: 100, percent: 10 }));
  assert.deepEqual(x.context, { used: 10, max: 100, percent: 10 });
  x = reduce(x, ev("context", { used: 10, max: 100 }));
  assert.deepEqual(x.context, { used: 10, max: 100 }, "percent only when the SDK gave one");
  x = reduce(x, ev("turn_end", { ok: true, usage: { costUsd: 0.5, turns: 2 } }));
  x = reduce(x, ev("session", { plan: "pro" }));
  assert.equal(x.phase, "finished");
  x = reduce(x, ev("limits", { text: "five_hour: rejected" }));
  assert.deepEqual([x.usage, x.account, x.limits], [{ costUsd: 0.5, turns: 2 }, { plan: "pro" }, { text: "five_hour: rejected" }]);
  const cleared = reduce(reduce(x, ev("tasks", { tasks: [{ id: "1", text: "a", status: "pending" }] })), ev("cleared", {}));
  assert.deepEqual([cleared.tasks, cleared.background, cleared.context, cleared.usage], [[], [], null, null]);
  assert.deepEqual([cleared.account, cleared.limits], [x.account, x.limits], "who you are and the limits outlive a clear");
  assert.equal(cleared.items.at(-1).type, "cleared");
  // A task list that is not a list, and entries that are not tasks, are not kept.
  assert.deepEqual(reduce(s, ev("tasks", { tasks: [null, { id: 3, text: "t", status: "weird" }, { id: "x" }] })).tasks, [{ id: "3", text: "t", status: "pending" }]);
  assert.equal(reduce(s, ev("tasks", { tasks: "no" })), s);
});

// ---- fix round 1 --------------------------------------------------------------------------------

const toolCall = (id, name, input) => ({ type: "assistant", session_id: OLD_ID, message: { role: "assistant", model: "claude-haiku-5-5", content: [{ type: "tool_use", id, name, input }] } });
const toolBack = (id, content) => ({ type: "user", session_id: OLD_ID, message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content }] } });
const okResult = (extra = {}) => ({ type: "result", subtype: "success", is_error: false, session_id: OLD_ID, total_cost_usd: 0.01, ...extra });

test("fix 1: a resumed session's task list goes on from the history, for creates and updates", async (t) => {
  const sdk = createReplaySessions({ sessions: [{ sessionId: SESSION_ID, cwd: tempRoot(t), rows: TRANSCRIPT.slice(0, boundaryAt) }] });
  const ctl = controlled();
  const service = createSessionService({ adapter: createClaude({ query: ctl.query, sessions: sdk, env: {} }) });
  t.after(() => service.shutdown());
  const live = await service.resume(await service.findPast(SESSION_ID));
  const before = live.state.tasks;
  assert.deepEqual(before, [task("1", "say-hi", "completed"), task("2", "say-ho", "completed"), task("4", "say-hey", "pending")]);
  live.send("more");
  await waitFor(() => ctl.calls.length === 1);
  await ctl.play([toolCall("n1", "TaskCreate", { subject: "say-new" }), toolBack("n1", "Task #5 created successfully: say-new")]);
  await waitFor(() => live.state.tasks.length === 4);
  assert.deepEqual(live.state.tasks, [...before, task("5", "say-new", "pending")], "the new task is added to the list, not the whole list");
  await ctl.play([toolCall("n2", "TaskUpdate", { taskId: "4", status: "completed" }), toolBack("n2", "Updated task #4 status")]);
  await waitFor(() => live.state.tasks.find((x) => x.id === "4").status === "completed");
});

test("fix 1: the list also goes on after the query behind it ended and a new one started", async (t) => {
  const { ctl, live } = await claudeSession(t, "go");
  await ctl.play([toolCall("a", "TaskCreate", { subject: "one" }), toolBack("a", "Task #1 created successfully: one"), okResult()]);
  await waitFor(() => live.state.tasks.length === 1);
  ctl.last().out.end();
  await sleep(20);
  live.send("again");
  await waitFor(() => ctl.calls.length === 2);
  await ctl.play([toolCall("b", "TaskUpdate", { taskId: "1", status: "completed" }), toolBack("b", "Updated task #1 status")], 1);
  await waitFor(() => live.state.tasks[0].status === "completed");
  assert.deepEqual(live.state.tasks.map((x) => x.id), ["1"]);
});

const resetRows = (id) => [
  { type: "conversation_reset", new_conversation_id: id, trigger: "clear", session_id: OLD_ID },
  { type: "system", subtype: "init", cwd: CWD, session_id: id, model: "claude-haiku-5-5", permissionMode: "default" },
  { type: "result", subtype: "success", is_error: false, session_id: id, total_cost_usd: 0, local_command: "clear" },
];
const localContext = (id) => [
  { type: "assistant", session_id: id, message: { role: "assistant", model: "claude-haiku-5-5", content: [{ type: "text", text: "ctx" }] }, local_command_run: { command: "context", args: "" } },
  { type: "result", subtype: "success", is_error: false, session_id: id, total_cost_usd: 0, local_command: "context" },
];

for (const typed of ["/reset", "/new"]) {
  test(`fix 2: ${typed}, an alias of /clear, is spent when the conversation is reset`, async (t) => {
    const { ctl, live } = await claudeSession(t, typed);
    const NEW = "11111111-2222-4333-8444-555555555555";
    await ctl.play(resetRows(NEW));
    await waitFor(() => live.state.id === NEW);
    live.send("/context");
    await ctl.play(localContext(NEW));
    await waitFor(() => live.state.items.some((i) => i.type === "prompt"));
    assert.deepEqual(live.state.items.filter((i) => i.type === "prompt").map((i) => i.text), ["/context"], "the next command is shown as what was typed");
  });
}

test("fix 2: an alias the SDK reports is spent too, not a pair written in Undivided", async (t) => {
  const commands = [{ name: "clear", description: "x", argumentHint: "", aliases: ["reset", "wipe"] }, { name: "context", description: "y", argumentHint: "", aliases: [] }];
  const { ctl, live } = await claudeSession(t, "hello", { commands });
  await live.commands();
  await ctl.play([okResult()]);
  await waitFor(() => live.state.phase === "finished");
  live.send("/wipe");
  const NEW = "11111111-2222-4333-8444-555555555555";
  await ctl.play(resetRows(NEW));
  await waitFor(() => live.state.id === NEW);
  live.send("/context");
  await ctl.play(localContext(NEW));
  await waitFor(() => live.state.items.some((i) => i.type === "prompt" && i.text.startsWith("/")));
  assert.deepEqual(live.state.items.filter((i) => i.type === "prompt" && i.text.startsWith("/")).map((i) => i.text), ["/context"]);
});

test("fix 3: a /clear sent mid-turn does not stay in the queue", async (t) => {
  const { ctl, live } = await claudeSession(t, "first");
  live.send("/clear");
  await waitFor(() => live.state.queue.length === 1);
  await ctl.play(resetRows("11111111-2222-4333-8444-555555555555"));
  await waitFor(() => live.state.items.some((i) => i.type === "cleared"));
  assert.deepEqual([live.state.queue, live.state.queueIds], [[], []], "it ran, so it is not waiting");
  assert.ok(!live.state.items.some((i) => i.type === "error"), "and it is not reported as lost");
});

test("fix 3: the fake keeps no /clear in the queue either", async (t) => {
  const { live } = await fakeSession(t);
  live.send("think");
  live.send("/clear"); // the turn is running, so this is queued
  await waitFor(() => live.state.items.some((i) => i.type === "cleared"), { timeoutMs: 4000 });
  await waitFor(() => live.state.phase === "finished");
  assert.deepEqual([live.state.queue, live.state.queueIds], [[], []]);
  assert.ok(!live.state.items.some((i) => i.type === "error"));
});

const startBackground = (ctl, id = "bgtask1") => ctl.play([
  { type: "system", subtype: "task_started", task_id: id, tool_use_id: "tu1", description: "sleep 60", task_type: "local_bash", session_id: OLD_ID, written_at: iso(1796644725497) },
]);

test("fix 4: when the query ends, background tasks are marked ended in words that say Undivided lost track", async (t) => {
  const { ctl, live } = await claudeSession(t, "go");
  await startBackground(ctl);
  await waitFor(() => live.state.background.some((b) => b.running));
  ctl.last().out.end();
  await waitFor(() => live.state.background.every((b) => !b.running));
  const [b] = live.state.background;
  assert.match(b.note, /lost track/i);
  assert.ok(!/completed|succeeded|finished/i.test(b.note), "it does not say the task succeeded");
  await assert.rejects(live.stopTask(b.id), TaskEnded);
});

test("fix 4: a stop the SDK rejects, or one with nothing running behind it, is a plain refusal and not a failure", async (t) => {
  const { ctl, live } = await claudeSession(t, "go", { stopError: "task not found" });
  await startBackground(ctl);
  await waitFor(() => live.state.background.some((b) => b.running));
  await assert.rejects(live.stopTask("bgtask1"), (e) => e instanceof TaskEnded && /could not stop/i.test(e.message));
  assert.deepEqual(ctl.last().stopTask, ["bgtask1"]);

  const ctx = await serve(t, { backgroundMs: 60_000 }, { failStop: "gone" });
  await ctx.post(`/api/sessions/${ctx.id}/prompt`, { text: "background" });
  const running = await waitFor(() => ctx.state().background.find((b) => b.running));
  const res = await ctx.post(`/api/sessions/${ctx.id}/stop-task`, { taskId: running.value.id });
  assert.equal(res.status, 409, res.body);
  assert.match(res.json.error, /could not stop/i);
});

test("fix 5: two stops at once for one task reach the SDK once", async (t) => {
  const { ctl, live } = await claudeSession(t, "go", { stopMs: 60 });
  await startBackground(ctl);
  await waitFor(() => live.state.background.some((b) => b.running));
  const results = await Promise.allSettled([live.stopTask("bgtask1"), live.stopTask("bgtask1")]);
  assert.deepEqual(results.map((r) => r.status).sort(), ["fulfilled", "rejected"]);
  assert.ok(results.find((r) => r.status === "rejected").reason instanceof TaskEnded);
  assert.deepEqual(ctl.last().stopTask, ["bgtask1"]);
});

const rate = (extra) => ({ type: "rate_limit_event", session_id: "s", rate_limit_info: { status: "allowed", resetsAt: 1796659200, rateLimitType: "five_hour", ...extra } });

test("fix 6: rate limits are tracked per kind; only a plainly normal one of that kind withdraws its text", () => {
  const m = createMapper({});
  const [a] = m.map(rate({ status: "allowed_warning", rateLimitType: "seven_day", utilization: 0.9 }));
  assert.match(a.text, /seven_day/);
  assert.deepEqual(m.map(rate({})), [], "five_hour being normal says nothing about seven_day");
  assert.equal(fold([a]).limits.text, a.text);
  const [b] = m.map(rate({ status: "rejected" }));
  assert.ok(b.text.includes("seven_day") && b.text.includes("five_hour"), `both are shown: ${b.text}`);
  const [c] = m.map(rate({}));
  assert.ok(c.text.includes("seven_day") && !c.text.includes("five_hour"), `only five_hour was withdrawn: ${c.text}`);
  const [d] = m.map(rate({ rateLimitType: "seven_day" }));
  assert.equal(d.text, null);
});

test("fix 6: anything that is not plainly normal is shown as it is, and never withdraws another text", () => {
  const m = createMapper({});
  const [w] = m.map(rate({ status: "allowed_warning" }));
  const noStatus = m.map({ type: "rate_limit_event", session_id: "s", rate_limit_info: { rateLimitType: "seven_day", utilization: 0.5 } });
  assert.equal(noStatus.length, 1, "a limit event with no status is shown, not dropped");
  assert.ok(noStatus[0].text.includes("seven_day") && noStatus[0].text.includes(w.text), noStatus[0].text);
  assert.ok(!/undefined|NaN|null/.test(noStatus[0].text));
  const odd = m.map({ type: "rate_limit_event", session_id: "s", rate_limit_info: { rateLimitType: "x", status: 5 } });
  assert.equal(odd.length, 1);
  assert.ok(odd[0].text.includes(w.text), "the warning is still on screen");
  // Using overage is not normal; the recorded normal event (overage rejected, not in use) is.
  const over = createMapper({}).map(rate({ isUsingOverage: true, overageStatus: "allowed" }));
  assert.equal(over.length, 1);
  assert.match(over[0].text, /overage/);
  assert.deepEqual(createMapper({}).map(rate({ overageStatus: "rejected", overageDisabledReason: "org_level_disabled", isUsingOverage: false })), []);
});

test("fix 6: the text is clipped", () => {
  const [e] = createMapper({}).map(rate({ status: "allowed_warning", rateLimitType: "t".repeat(2000) }));
  assert.ok(e.text.length <= 300, String(e.text.length));
});

test("fix 7: /clear ends a subagent that was running, in words that say it was lost", () => {
  const { state } = run([
    { type: "system", subtype: "init", cwd: CWD, session_id: OLD_ID, model: "claude-haiku-5-5", permissionMode: "default" },
    { type: "system", subtype: "task_started", task_id: "ag1", tool_use_id: "tu9", description: "dig", subagent_type: "general-purpose", is_backgrounded: true, session_id: OLD_ID },
    ...resetRows("11111111-2222-4333-8444-555555555555"),
  ]);
  const agent = state.agents.find((a) => a.id === "ag1");
  assert.notEqual(agent.status, "running");
  assert.equal(agent.ok, false);
  assert.match(agent.result, /lost track|cleared/i);
});

test("fix 8: the new session id is followed after /clear when the first init changed nothing", async (t) => {
  const { ctl, live } = await claudeSession(t, "go", { create: { mode: "default", model: "claude-haiku-5-5" } });
  await ctl.play(TASKS_A);
  await waitFor(() => live.state.phase === "finished");
  assert.equal(live.state.id, OLD_ID, "the id Claude Code named is the one the state holds");
  live.send("/clear");
  await ctl.play(CLEAR);
  await waitFor(() => live.state.id === NEW_ID);
  assert.equal(live.state.id, NEW_ID);
});

test("fix 9: a prompt that only starts with <task-notification> is the user's, and is read as the message that was sent", async (t) => {
  const typed = "<task-notification> is a tag; what does it mean?";
  const m = createMapper({});
  const [mine] = m.map({ type: "user", isReplay: true, session_id: "s", message: { role: "user", content: typed } });
  assert.deepEqual([mine.kind, mine.text, mine.source], ["prompt", typed, undefined]);
  const env = "<task-notification>\n<summary>Build done</summary>\n</task-notification>";
  const [notice] = m.map({ type: "user", isReplay: true, session_id: "s", message: { role: "user", content: env } });
  assert.deepEqual([notice.text, notice.source], ["Build done", "task-notification"], "the exact envelope is still a notice");

  const { ctl, live } = await claudeSession(t, "first");
  live.send(typed);
  await waitFor(() => live.state.queue.length === 1);
  await ctl.play([{ type: "user", isReplay: true, session_id: OLD_ID, message: { role: "user", content: typed } }]);
  await waitFor(() => live.state.queue.length === 0);
  assert.ok(live.state.items.some((i) => i.type === "prompt" && i.text === typed && !i.source));
});

test("fix 9: in history a row that only begins like the compaction summary is a prompt when the reader says it is not one", async () => {
  const text = "This session is being continued from a previous conversation, said the user, so what next?";
  const rows = (flag) => [
    { type: "user", uuid: "u1", timestamp: "2026-12-07T01:00:00.000Z", message: { role: "user", content: text }, ...flag },
    { type: "assistant", uuid: "a1", timestamp: "2026-12-07T01:00:01.000Z", message: { role: "assistant", model: "claude-haiku-5-5", content: [{ type: "text", text: "ok" }] } },
  ];
  const read = async (list) => {
    const sdk = { listSessions: async () => [], getSessionMessages: async () => list, listSubagents: async () => [], getSubagentMessages: async () => [] };
    const adapter = createClaude({ query: () => { throw new Error("no query"); }, sessions: sdk, env: {} });
    return reduceAll(initialState({ id: SESSION_ID }), await adapter.history(SESSION_ID));
  };
  assert.ok((await read(rows({ isCompactSummary: false }))).items.some((i) => i.type === "prompt" && i.text === text));
  assert.equal((await read(rows({}))).items[0].type, "compacted", "a reader that gives no flag cannot be told apart: it stays a marker");
  assert.equal((await read(rows({ isCompactSummary: true }))).items[0].type, "compacted");
});
