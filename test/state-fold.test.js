// PLAN-2026-12-06-3, E3 fix round: folding a whole history.
// `reduceAll(state, events)` gives what folding the events one at a time with `reduce` gives, in one pass:
// reading a past session or seeding a resumed one must not cost time that grows with the square of its length.
import test from "node:test";
import assert from "node:assert/strict";
import { initialState, reduce, reduceAll } from "../src/session/state.js";

const ev = (kind, fields = {}, agentId = null) => ({ sessionId: "s", agentId, parentAgentId: null, ts: "2026-12-06T10:00:00.000Z", kind, ...fields });

function sequential(state, events) {
  for (const e of events) {
    try { state = reduce(state, e); } catch { /* skipped, as the service does */ }
  }
  return state;
}

/** A small seeded random number generator, so a failure can be replayed. */
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randomEvents(seed, n) {
  const r = rng(seed);
  const pick = (list) => list[Math.floor(r() * list.length)];
  const calls = ["c1", "c2", "c3", "c4", null];
  const agents = ["a1", "a2", null, null, null];
  const out = [];
  for (let i = 0; i < n; i++) {
    const kind = pick(["session", "prompt", "prompt", "queued", "unqueued", "text_delta", "thinking_delta", "thinking", "text", "tool", "tool", "tool_result", "tool_result", "request", "request_closed", "spawn", "agent_end", "turn_end", "turn_error", "unknown", "odd", "bad", "tasks", "background", "background", "context", "limits", "compacted", "cleared"]);
    const agentId = pick(agents);
    switch (kind) {
      case "session": out.push(ev(kind, { sessionId: pick(["s", "t"]), cwd: "/x", model: pick(["m", "n"]), ...pick([{}, {}, { plan: "max" }, { plan: null }]) })); break;
      case "prompt": out.push(ev(kind, { text: pick(["hi", "a longer prompt here", ""]), queueId: pick([undefined, null, "q1", "q2"]) }, agentId)); break;
      case "queued": out.push(ev(kind, { text: "later", queueId: pick(["q1", "q2", null]) })); break;
      case "unqueued": out.push(ev(kind, { text: "later", queueId: pick(["q1", "q2", null]), reason: "no" })); break;
      case "text_delta": case "thinking_delta": out.push(ev(kind, { text: "ab" }, agentId)); break;
      case "thinking": case "text": out.push(ev(kind, { text: pick(["words", " ", ""]) }, agentId)); break;
      case "tool": out.push(ev(kind, { callId: pick(calls), name: pick(["Read", "Bash"]), input: pick([null, { a: 1 }]), detail: pick(["x", ""]) }, agentId)); break;
      case "tool_result": out.push(ev(kind, { callId: pick(calls), ok: pick([true, false, undefined]), result: "r" }, agentId)); break;
      case "request": out.push(ev(kind, { requestId: pick(["r1", "r2"]), type: "tool", tool: "Bash", title: "t" }, agentId)); break;
      case "request_closed": out.push(ev(kind, { requestId: pick(["r1", "r2"]) })); break;
      case "spawn": out.push(ev(kind, { callId: pick(calls), name: "Agent", detail: "d", prompt: "p", parentAgentId: pick([null, "a1"]) }, pick(["a1", "a2"]))); break;
      case "agent_end": out.push(ev(kind, { ok: pick([true, false, undefined]), result: "done" }, pick(["a1", "a2", "a3"]))); break;
      case "turn_end": out.push(ev(kind, { ok: pick([true, false]), stopped: pick([true, undefined]), ...pick([{}, { usage: { costUsd: r(), turns: 1 + Math.floor(r() * 5) } }, { usage: null }]) })); break;
      case "tasks": out.push(ev(kind, { tasks: pick([[], [{ id: "1", text: "a", status: "pending" }], [{ id: "1", text: "a", status: "completed" }, { id: "2", text: "b", status: "in_progress" }], [null, { id: 3 }], "nope"]) })); break;
      case "background": out.push(ev(kind, pick([{ taskId: "b1", taskKind: "bash", label: "sleep", running: true, startedAt: "2026-12-07T10:00:00.000Z" }, { taskId: "b1", running: false }, { taskId: "b2", taskKind: "agent", label: "x", running: true, startedAt: null }, { running: true }]))); break;
      case "context": out.push(ev(kind, pick([{ used: 10, max: 100, percent: 10 }, { used: 50, max: 100 }, { used: "x" }, {}]))); break;
      case "limits": out.push(ev(kind, { text: pick(["five_hour: rejected", null, ""]) })); break;
      case "compacted": out.push(ev(kind, pick([{ trigger: "manual", before: 9, after: 3 }, { trigger: null, before: null, after: null }, {}]))); break;
      case "cleared": out.push(ev(kind, {})); break;
      case "turn_error": out.push(ev(kind, { message: "boom" })); break;
      case "unknown": out.push(ev(kind, { raw: { x: 1 } })); break;
      case "odd": out.push(ev("something-new", { x: 1 })); break;
      default: out.push(pick([null, undefined, { kind: 5 }, {}])); break;
    }
  }
  return out;
}

test("reduceAll gives what folding the events one at a time gives", () => {
  for (let seed = 1; seed <= 300; seed++) {
    const events = randomEvents(seed, 10 + (seed % 70));
    const start = seed % 3 === 0 ? sequential(initialState({ id: "s", cwd: "/x" }), randomEvents(seed + 1000, 15)) : initialState({ id: "s", cwd: "/x" });
    const before = structuredClone(start);
    const eventsBefore = structuredClone(events);
    const want = sequential(start, events);
    const got = reduceAll(start, events);
    assert.deepEqual(got, want, `seed ${seed}`);
    assert.deepEqual(start, before, `seed ${seed}: the state it was given is not changed`);
    assert.deepEqual(events, eventsBefore, `seed ${seed}: the events are not changed`);
  }
});

test("reduceAll of nothing, or of events that change nothing, is the state it was given", () => {
  const s = initialState({ id: "s" });
  assert.equal(reduceAll(s, []), s);
  assert.equal(reduceAll(s, [null, { kind: 5 }, ev("request_closed", { requestId: "none" })]), s);
});

test("reduceAll leaves `reduce` itself as it was: a state it returned is still never changed by a later one", () => {
  const a = reduce(initialState({ id: "s" }), ev("prompt", { text: "one" }));
  const items = a.items;
  const b = reduceAll(a, [ev("text", { text: "two" }), ev("prompt", { text: "three" })]);
  assert.equal(a.items, items);
  assert.equal(a.items.length, 1);
  assert.equal(b.items.length, 3);
  const c = reduce(a, ev("text", { text: "other" }));
  assert.equal(a.items.length, 1, "reduce still copies");
  assert.equal(c.items.length, 2);
});

test("folding a long history takes time in proportion to its length, not its square", () => {
  const steps = 10_000;
  const events = [ev("session", { sessionId: "s" }), ev("prompt", { text: "go" })];
  for (let i = 0; i < steps; i++) {
    events.push(ev("tool", { callId: `t${i}`, name: "Read", input: { path: `f${i}` }, detail: `f${i}` }));
    events.push(ev("tool_result", { callId: `t${i}`, ok: true, result: "ok" }));
  }
  events.push(ev("text", { text: "done" }), ev("turn_end", { ok: true }));

  let t0 = performance.now();
  const batch = reduceAll(initialState({ id: "s" }), events);
  const batchMs = performance.now() - t0;
  t0 = performance.now();
  const one = sequential(initialState({ id: "s" }), events);
  const oneMs = performance.now() - t0;

  assert.deepEqual(batch, one);
  assert.equal(batch.items.length, 1 + steps + 1);
  // The one-at-a-time fold copies the list for every event; the batch does not. Compared with the
  // slow one on the same machine in the same moment, so a slow or busy machine does not decide it.
  assert.ok(batchMs < 500, `the batch fold took ${Math.round(batchMs)} ms`);
  assert.ok(batchMs * 5 < oneMs, `batch ${Math.round(batchMs)} ms against ${Math.round(oneMs)} ms one at a time`);
});
