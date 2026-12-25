// The adapter contract, run against the fake adapter and against the Claude adapter
// fed the recorded session (test/fixtures/claude-session/stream.jsonl) through a replay `query`.
//
// Below them: answering questions, plans and suggestions, against
// the fake and against the recordings in test/fixtures/claude-answers/ (the second block of tests).
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createAdapter as createFake, fakeSuggestions } from "../src/adapter/fake.js";
import { createAdapter as createClaude } from "../src/adapter/claude.js";
import { createReplayQuery, parseStream, parseRequests } from "../src/adapter/replay-query.js";
import { AnswerRefused } from "../src/adapter/answers.js";
import { ImageRefused } from "../src/adapter/images.js";
import { CliOnlyCommand } from "../src/adapter/commands.js";
import { initialState, reduce } from "../src/session/state.js";
import { sleep } from "./helpers.js";

const rows = parseStream(fs.readFileSync(new URL("./fixtures/claude-session/stream.jsonl", import.meta.url), "utf8"));

/** The text of a recorded prompt that contains `part`. */
function recorded(part) {
  const m = rows.find((r) => r.type === "user" && r.isReplay && typeof r.message.content === "string" && r.message.content.includes(part));
  assert.ok(m, `no recorded prompt containing ${part}`);
  return m.message.content;
}

const UNKNOWN = { type: "future_message_kind", detail: "a message type this adapter has never seen" };

const harnesses = [
  {
    name: "fake",
    make: () => createFake({ delayMs: 2 }),
    prompts: {
      plain: "Reply with one short sentence about granite.",
      allow: "Use the Write tool to create allow.txt containing the letter a (write).",
      deny: "Use the Write tool to create deny.txt containing the letter d (write).",
      slow: "Run a slow job with a few steps (slow).",
      queued: "After that, also say the word PINECONE.",
      unknown: "Send something unknown (unknown).",
    },
    checkUnknown: (raw) => assert.equal(typeof raw, "object"),
  },
  {
    name: "claude",
    make: ({ unknown = false } = {}) =>
      createClaude({
        env: {},
        query: createReplayQuery({
          rows,
          extra: unknown ? [{ afterPrompt: recorded("one short sentence about granite"), message: UNKNOWN }] : [],
        }),
      }),
    prompts: {
      plain: recorded("one short sentence about granite"),
      allow: recorded("allow.txt"),
      deny: recorded("deny.txt"),
      slow: recorded("numbers 1 to 600"),
      steps: recorded("three separate Bash calls"),
      queued: recorded("PINECONE"),
      unknown: recorded("one short sentence about granite"),
    },
    checkUnknown: (raw) => assert.deepEqual(raw, UNKNOWN),
  },
];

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
    /** Resolves with the first event at or after `from` for which `pred(event, index)` is true. */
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

const CWD = "/scratch/work";

for (const h of harnesses) describe(h.name, () => {
  const start = (t, opts) => {
    const adapter = h.make(opts);
    const session = adapter.open({ cwd: CWD });
    t.after(() => session.close());
    return { adapter, session, w: watch(session) };
  };

  // What a prompt may carry, the same for both adapters (T1, T2, T5 in test/composer.test.js).
  test("a prompt with an image or a CLI-only command is checked before anything is sent", async (t) => {
    const { session, w } = start(t);
    assert.throws(() => session.send(h.prompts.plain, { images: [{ mediaType: "image/svg+xml", base64: "AAAA" }] }), ImageRefused);
    assert.throws(() => session.send(h.prompts.plain, { images: [{ mediaType: "image/png", base64: "not base64!" }] }), ImageRefused);
    assert.throws(() => session.send("/doctor"), CliOnlyCommand);
    assert.ok(!w.events.some((e) => ["prompt", "queued", "turn_end"].includes(e.kind)), "nothing was sent");
    session.send(h.prompts.plain, { images: [{ mediaType: "image/png", base64: "iVBORw0KGgo=" }] });
    assert.equal((await w.kind("turn_end")).event.ok, true, "the session still works, and takes an image");
    assert.ok(Array.isArray(await session.commands()), "a session lists its commands");
  });

  test("a prompt streams and ends the turn", async (t) => {
    const { session, w } = start(t);
    session.send(h.prompts.plain);
    const end = await w.kind("turn_end");
    const kinds = w.events.map((e) => e.kind);
    const at = (k) => kinds.indexOf(k);
    assert.ok(at("session") >= 0, `a session event: ${kinds}`);
    assert.ok(at("session") < at("prompt"), "session before prompt");
    assert.ok(at("prompt") < at("text_delta"), "prompt before text_delta");
    assert.ok(at("text_delta") < at("text"), "text_delta before text");
    assert.ok(at("text") < kinds.indexOf("turn_end"), "text before turn_end");
    assert.equal(w.events[at("prompt")].text, h.prompts.plain);
    assert.equal(end.event.ok, true);
    const deltas = w.events.filter((e) => e.kind === "text_delta").map((e) => e.text).join("");
    assert.equal(w.events.find((e) => e.kind === "text").text, deltas, "the whole text equals the deltas");
    assert.equal(w.events[at("session")].cwd, CWD);
    for (const e of w.events) {
      assert.equal(typeof e.sessionId, "string", `${e.kind} has a sessionId`);
      assert.ok(e.agentId === null, `${e.kind} is the main agent's`);
      assert.ok("parentAgentId" in e && typeof e.ts === "string" && !Number.isNaN(Date.parse(e.ts)));
    }
  });

  test("a tool request waits for its answer", async (t) => {
    const { session, w } = start(t);
    session.send(h.prompts.allow);
    const { event: req, index } = await w.kind("request");
    assert.equal(req.type, "tool");
    assert.equal(req.tool, "Write");
    assert.equal(typeof req.requestId, "string");
    assert.ok(req.input && typeof req.input === "object");
    assert.ok(Array.isArray(req.suggestions));
    await sleep(80);
    assert.equal(w.events.some((e) => e.kind === "tool_result"), false, "no result before the answer");
    assert.equal(w.events.some((e) => e.kind === "turn_end"), false, "the turn has not ended");
    session.answer(req.requestId, { allow: true });
    await w.kind("turn_end");
    const kinds = w.events.slice(index).map((e) => e.kind);
    assert.ok(kinds.indexOf("request_closed") < kinds.indexOf("tool_result"));
    assert.ok(kinds.indexOf("tool_result") < kinds.indexOf("turn_end"));
    const closed = w.events.find((e) => e.kind === "request_closed");
    assert.equal(closed.requestId, req.requestId);
    assert.equal(closed.allowed, true);
    assert.equal(w.events.find((e) => e.kind === "tool_result").ok, true);
  });

  test("a denied tool does not run", async (t) => {
    const { session, w } = start(t);
    session.send(h.prompts.deny);
    const { event: req } = await w.kind("request");
    session.answer(req.requestId, { allow: false });
    await w.kind("turn_end");
    const closed = w.events.find((e) => e.kind === "request_closed");
    assert.equal(closed.allowed, false);
    const result = w.events.find((e) => e.kind === "tool_result");
    assert.equal(result.ok, false);
    assert.match(String(result.result), /denied/i);
    assert.equal(w.events.find((e) => e.kind === "turn_end").ok, true, "the turn itself ends normally");
  });

  test("interrupt ends the turn and the session lives", async (t) => {
    const { session, w } = start(t);
    session.send(h.prompts.slow);
    await w.kind("text_delta");
    await session.interrupt();
    const end = await w.kind("turn_end");
    assert.equal(end.event.ok, false);
    const before = w.events.length;
    session.send(h.prompts.plain);
    const second = await w.until((e, i) => e.kind === "turn_end" && i >= before, { what: "second turn_end" });
    assert.equal(second.event.ok, true);
    assert.ok(w.events.slice(before).some((e) => e.kind === "text"), "the second prompt got a reply");
  });

  test("a turn the user stopped says so, and one that ends by itself does not", async (t) => {
    const { session, w } = start(t);
    session.send(h.prompts.slow);
    await w.kind("text_delta");
    await session.interrupt();
    const stopped = await w.kind("turn_end");
    assert.equal(stopped.event.ok, false);
    assert.equal(stopped.event.stopped, true);
    session.send(h.prompts.plain);
    const next = await w.until((e, i) => e.kind === "turn_end" && i > stopped.index, { what: "the next turn_end" });
    assert.equal(next.event.ok, true);
    assert.ok(!next.event.stopped, "a turn that finished is not marked");
  });

  test("a prompt sent mid-turn is queued", async (t) => {
    const { session, w } = start(t);
    session.send(h.prompts.steps ?? h.prompts.slow);
    const { index: toolAt } = await w.kind("tool");
    session.send(h.prompts.queued);
    const { event: queued, index: queuedAt } = await w.kind("queued", { from: toolAt });
    assert.equal(queued.text, h.prompts.queued);
    const { index: promptAt } = await w.until((e, i) => e.kind === "prompt" && e.text === h.prompts.queued && i > queuedAt, { what: "the queued prompt running" });
    const { index: endAt } = await w.until((e, i) => e.kind === "turn_end" && i > promptAt, { what: "turn_end" });
    const between = w.events.slice(queuedAt, promptAt).map((e) => e.kind);
    assert.ok(!between.includes("turn_end"), "the queued message runs inside the same turn");
    await sleep(60);
    assert.equal(w.events.filter((e) => e.kind === "turn_end").length, 1, "one turn_end covers both messages");
    assert.equal(w.events.filter((e) => e.kind === "queued").length, 1);
    assert.ok(endAt > promptAt);
  });

  test("unknown messages pass through", async (t) => {
    const { session, w } = start(t, { unknown: true });
    session.send(h.prompts.unknown);
    const { event: unk, index } = await w.kind("unknown");
    assert.ok("raw" in unk);
    h.checkUnknown(unk.raw);
    const end = await w.until((e, i) => e.kind === "turn_end" && i > index, { what: "turn_end after the unknown message" });
    assert.equal(end.event.ok, true);
    assert.ok(w.events.slice(index).some((e) => e.kind === "text"), "the stream carried on");
  });
});

// A queued message the session never gets to read is reported, not left queued forever.
for (const h of harnesses) {
  test(`a queued message that is never read is reported as unqueued [${h.name}]`, async () => {
    const adapter = h.make();
    const session = adapter.open({ cwd: CWD });
    const w = watch(session);
    session.send(h.prompts.steps ?? h.prompts.slow);
    const { index } = await w.kind("tool");
    session.send(h.prompts.queued);
    const { event: queued } = await w.kind("queued", { from: index });
    await session.close();
    // The fake is told to stop before it reads the message; the replay may have read it first.
    const read = w.events.some((e) => e.kind === "prompt" && e.text === h.prompts.queued);
    if (read) {
      const prompt = w.events.find((e) => e.kind === "prompt" && e.text === h.prompts.queued);
      assert.equal(prompt.queueId, queued.queueId, "a queued message that is read carries its queue id");
    } else {
      const { event } = await w.kind("unqueued");
      assert.equal(event.queueId, queued.queueId);
      assert.equal(event.text, h.prompts.queued);
      assert.equal(typeof event.reason, "string");
    }
  });
}

// =================================================================================================
// Answers. T1 to T5.
//
// Each scenario is one session, started on the prompt that makes the model ask something:
//   question     a call to AskUserQuestion (several questions, one of them multi-select)
//   plan         a plan to approve (the session is in plan mode)
//   planChanges  a plan that is sent back, and, where the recording has it, asked for again
//   suggest      a Bash command that no rule covers, offered with "always allow" choices
// For the Claude adapter the SDK is the replay of the recordings; `decisions()` is what the SDK's
// canUseTool was given back. The fake keeps the same list on `session.decisions`.
// =================================================================================================

const readAnswers = (name, file) => fs.readFileSync(new URL(`./fixtures/claude-answers/${name}/${file}`, import.meta.url), "utf8");
const recording = (name) => {
  const recRows = parseStream(readAnswers(name, "stream.jsonl"));
  const requests = parseRequests(readAnswers(name, "requests.jsonl"));
  const prompt = (part) => {
    const m = recRows.find((r) => r.type === "user" && r.isReplay && typeof r.message.content === "string" && r.message.content.includes(part));
    assert.ok(m, `no recorded prompt containing ${part}`);
    return m.message.content;
  };
  return { rows: recRows, requests, prompt };
};
const RECORDED = {
  question: { rec: "questions", part: "four questions" },
  plan: { rec: "plan-approve-and-reject", part: "hello.txt" },
  planChanges: { rec: "plan-changes-then-approve", part: "bye.txt" },
  suggest: { rec: "suggestion-echoed", part: "touch s1.txt" },
};

const FAKE_PROMPTS = {
  question: "Ask me a question before you go on (question).",
  plan: "Make a plan for the work and ask me to approve it (plan).",
  planChanges: "Make a plan for the work and ask me to approve it (plan).",
  suggest: "Run a command that no rule covers (suggest).",
};

const answerHarnesses = [
  {
    name: "fake",
    planReasks: false,
    scenario(t, name) {
      const adapter = createFake({ delayMs: 2 });
      const session = adapter.open({ cwd: CWD, ...(name.startsWith("plan") ? { mode: "plan" } : {}) });
      t.after(() => session.close());
      return {
        session,
        w: watch(session),
        prompt: FAKE_PROMPTS[name],
        decisions: () => session.decisions,
        raw: () => fakeSuggestions(CWD),
      };
    },
  },
  {
    name: "claude",
    planReasks: true,
    scenario(t, name) {
      const { rec, part } = RECORDED[name];
      const r = recording(rec);
      const query = createReplayQuery({ rows: r.rows, requests: r.requests });
      const adapter = createClaude({ query, env: {} });
      const session = adapter.open({ cwd: CWD });
      t.after(() => session.close());
      return {
        session,
        w: watch(session),
        prompt: r.prompt(part),
        decisions: () => query.calls.flatMap((c) => c.query.log.canUseTool),
        raw: (request) => r.requests.find((x) => x.options.toolUseID === request.callId).options.suggestions,
      };
    },
  },
];

const FRAMED = "The user wants changes to the plan before approving it. Their feedback: name the file farewell.txt instead. Revise the plan and ask for approval again.";

/** The state the events reduce to. */
const fold = (events) => events.reduce(reduce, initialState({}));
const lastMode = (events) => [...events].reverse().find((e) => e.kind === "session")?.mode;

/** Deny every request except `keep` (the one under test, already answered) until the turn ends. */
async function settle(session, w, from, ms = 4000) {
  const answered = new Set();
  const end = Date.now() + ms;
  for (;;) {
    for (const e of w.events.slice(from)) {
      if (e.kind !== "request" || answered.has(e.requestId)) continue;
      if (w.events.some((x) => x.kind === "request_closed" && x.requestId === e.requestId)) continue;
      answered.add(e.requestId);
      session.answer(e.requestId, { allow: false });
    }
    const done = w.events.slice(from).find((e) => e.kind === "turn_end");
    if (done) return done;
    if (Date.now() > end) throw new Error(`the turn did not end; saw: ${w.events.slice(from).map((e) => e.kind).join(", ")}`);
    await sleep(15);
  }
}

const resultOf = (w, callId) => w.events.find((e) => e.kind === "tool_result" && e.callId === callId);

/** One answer per question: the first label, or the first two for a multi-select. */
const pick = (questions) => Object.fromEntries(questions.map((q) => [q.question, q.multiSelect ? [q.options[0].label, q.options[1].label] : q.options[0].label]));
const joined = (answers) => Object.fromEntries(Object.entries(answers).map(([q, a]) => [q, Array.isArray(a) ? a.join(", ") : a]));

for (const h of answerHarnesses) describe(`${h.name}: answers`, () => {
  test("a question is answered", async (t) => {
    const { session, w, prompt, decisions } = h.scenario(t, "question");
    session.send(prompt);
    const { event: req } = await w.kind("request");
    assert.equal(req.type, "question");
    assert.ok(Array.isArray(req.questions) && req.questions.length >= 2, "the questions are on the request");
    for (const q of req.questions) {
      assert.equal(typeof q.question, "string");
      assert.equal(typeof q.header, "string");
      assert.equal(typeof q.multiSelect, "boolean");
      assert.ok(q.options.length >= 2);
      for (const o of q.options) assert.deepEqual(Object.keys(o).sort(), ["description", "label"]);
    }
    assert.ok(req.questions.some((q) => q.multiSelect), "one of them is a multi-select");
    assert.ok(Array.isArray(req.suggestions) && req.suggestions.length === 0, "a question offers no suggestions");

    const answers = pick(req.questions);
    session.answer(req.requestId, { allow: true, answers });
    const closed = await w.kind("request_closed");
    assert.equal(closed.event.requestId, req.requestId);
    assert.equal(closed.event.allowed, true);
    await settle(session, w, 0);

    // The adapter gave back the input with the answers set; a multi-select array is joined with ", ".
    const [d] = decisions();
    assert.equal(decisions().length, 1);
    assert.equal(d.result.behavior, "allow");
    assert.deepEqual(d.result.updatedInput, { ...req.input, answers: joined(answers) });
    assert.ok(!("updatedPermissions" in d.result));
    const toolResult = resultOf(w, req.callId);
    assert.equal(toolResult.ok, true);
    for (const [q, a] of Object.entries(joined(answers))) assert.ok(toolResult.result.includes(`"${q}"="${a}"`), `the model was told ${q} = ${a}`);
  });

  test("a question takes free text as well as a label", async (t) => {
    const { session, w, prompt, decisions } = h.scenario(t, "question");
    session.send(prompt);
    const { event: req } = await w.kind("request");
    const answers = pick(req.questions);
    const single = req.questions.find((q) => !q.multiSelect).question;
    answers[single] = "purple elephants";
    session.answer(req.requestId, { allow: true, answers });
    await settle(session, w, 0);
    assert.equal(decisions()[0].result.updatedInput.answers[single], "purple elephants");
  });

  test("a question needs its answers", async (t) => {
    const { session, w, prompt, decisions } = h.scenario(t, "question");
    session.send(prompt);
    const { event: req } = await w.kind("request");
    const full = pick(req.questions);
    const [first, ...rest] = req.questions;
    const refused = (answer, mentions) =>
      assert.throws(
        () => session.answer(req.requestId, answer),
        (e) => {
          assert.ok(e instanceof AnswerRefused, `refused with AnswerRefused, got ${e?.name}: ${e?.message}`);
          if (mentions) assert.ok(e.message.includes(mentions), `the refusal names ${mentions}: ${e.message}`);
          return true;
        },
      );
    refused({ allow: true }, undefined);
    refused({ allow: true, answers: {} }, first.question);
    refused({ allow: true, answers: { [first.question]: full[first.question] } }, rest[0].question); // the others are missing
    refused({ allow: true, answers: { ...full, [rest[0].question]: "" } }, rest[0].question); // empty
    refused({ allow: true, answers: { ...full, [rest[0].question]: "   " } }, rest[0].question); // blank
    refused({ allow: true, answers: { ...full, [rest[0].question]: [] } }, rest[0].question); // an empty selection
    refused({ allow: true, answers: { ...full, [rest[0].question]: 3 } }, rest[0].question); // not text
    refused({ allow: true, answers: { ...full, "A question nobody asked?": "x" } }, "A question nobody asked?"); // not one of the questions
    refused({ allow: true, answers: "Apple" }, undefined);
    const single = req.questions.find((q) => !q.multiSelect);
    refused({ allow: true, answers: { ...full, [single.question]: [single.options[0].label, single.options[1].label] } }, single.question); // two picks for a single choice

    // Nothing happened: the request is open and nothing reached the SDK.
    await sleep(60);
    assert.equal(w.events.some((e) => e.kind === "request_closed"), false, "the request is still open");
    assert.equal(w.events.some((e) => e.kind === "tool_result" || e.kind === "turn_end"), false, "the turn is still waiting");
    assert.equal(decisions().length, 0, "the SDK was not answered");

    // And it can still be answered properly.
    session.answer(req.requestId, { allow: true, answers: full });
    const closed = await w.kind("request_closed");
    assert.equal(closed.event.allowed, true);
    await settle(session, w, 0);
    assert.equal(decisions().length, 1);
  });

  test("a question can be declined", async (t) => {
    const { session, w, prompt, decisions } = h.scenario(t, "question");
    session.send(prompt);
    const { event: req } = await w.kind("request");
    session.answer(req.requestId, { allow: false });
    const closed = await w.kind("request_closed");
    assert.equal(closed.event.allowed, false);
    await settle(session, w, 0);
    const [d] = decisions();
    assert.equal(d.result.behavior, "deny");
    assert.equal(typeof d.result.message, "string");
    assert.ok(d.result.message.length > 0);
    assert.equal(resultOf(w, req.callId).ok, false);
  });

  test("a plan is approved or sent back", async (t) => {
    // Approved: the session leaves plan mode, the stream says so, and the turn goes on to its end.
    {
      const { session, w, prompt, decisions } = h.scenario(t, "plan");
      session.send(prompt);
      const { event: req, index } = await w.kind("request");
      assert.equal(req.type, "plan");
      assert.equal(typeof req.plan, "string");
      assert.match(req.plan, /\S/);
      assert.equal(fold(w.events).mode, "plan");
      assert.ok(Array.isArray(req.suggestions) && req.suggestions.length === 0, "a plan offers no suggestions to echo");
      session.answer(req.requestId, { allow: true });
      const closed = await w.kind("request_closed");
      assert.equal(closed.event.requestId, req.requestId);
      assert.equal(closed.event.allowed, true);
      const end = await settle(session, w, index + 1);
      assert.equal(end.ok, true, "the turn goes on and ends well");
      const state = fold(w.events);
      assert.equal(lastMode(w.events), "default", "the stream reports the mode the session went back to");
      assert.equal(state.mode, lastMode(w.events), "the state's mode is what the stream reports");
      assert.equal(state.phase, "finished");
      // The mode that asks, said: left out, Claude Code goes back to the mode from before the plan, which may be one that writes without asking.
      assert.deepEqual(decisions()[0].result, { behavior: "allow", updatedInput: req.input, updatedPermissions: [{ type: "setMode", mode: "default", destination: "session" }] });
    }

    // Approved, and edits accepted from now on: the session is in acceptEdits, as the stream says.
    {
      const { session, w, prompt, decisions } = h.scenario(t, "plan");
      session.send(prompt);
      const { event: req, index } = await w.kind("request");
      session.answer(req.requestId, { allow: true, mode: "acceptEdits" });
      await settle(session, w, index + 1);
      assert.equal(lastMode(w.events), "acceptEdits");
      assert.equal(fold(w.events).mode, "acceptEdits");
      assert.deepEqual(decisions()[0].result, {
        behavior: "allow",
        updatedInput: req.input,
        updatedPermissions: [{ type: "setMode", mode: "acceptEdits", destination: "session" }],
      });
    }

    // Sent back with a message: the message reaches the model, framed; the session stays in plan mode.
    {
      const { session, w, prompt, decisions } = h.scenario(t, "planChanges");
      session.send(prompt);
      const { event: req, index } = await w.kind("request");
      session.answer(req.requestId, { allow: false, message: "name the file farewell.txt instead" });
      const closed = await w.kind("request_closed");
      assert.equal(closed.event.allowed, false);
      const res = (await w.until((e) => e.kind === "tool_result" && e.callId === req.callId, { what: "the plan's result" })).event;
      assert.equal(res.ok, false);
      assert.equal(res.result, FRAMED, "the model is told what the user asked for");
      assert.deepEqual(decisions()[0].result, { behavior: "deny", message: FRAMED }, "a plain deny: no interrupt");
      assert.equal(fold(w.events).mode, "plan", "still in plan mode");
      if (h.planReasks) {
        // The model revised the plan and asks again; this time it is approved.
        const second = (await w.until((e, i) => e.kind === "request" && e.type === "plan" && i > index && e.requestId !== req.requestId, { what: "the revised plan" })).event;
        session.answer(second.requestId, { allow: true });
        const end = await settle(session, w, index + 1);
        assert.equal(end.ok, true);
        assert.equal(lastMode(w.events), "default");
      } else {
        const end = await settle(session, w, index + 1);
        assert.equal(end.ok, true);
      }
    }
  });

  test("a plan rejected without a message still tells the model", async (t) => {
    const { session, w, prompt, decisions } = h.scenario(t, "plan");
    session.send(prompt);
    const { event: req, index } = await w.kind("request");
    session.answer(req.requestId, { allow: false });
    await settle(session, w, index + 1);
    const [d] = decisions();
    assert.equal(d.result.behavior, "deny");
    assert.ok(d.result.message.length > 20, "a sentence the model can act on");
    assert.ok(!("interrupt" in d.result), "no interrupt: that would drop the message");
    assert.equal(fold(w.events).mode, "plan");
  });

  test("a suggestion is echoed only when chosen", async (t) => {
    const probe = h.scenario(t, "suggest");
    probe.session.send(probe.prompt);
    const { event: shown } = await probe.w.kind("request");
    const raw = probe.raw(shown);
    assert.ok(raw.length >= 3);
    assert.equal(shown.suggestions.length, raw.length, "one shown choice per suggestion");

    // choice 0, and the last one: exactly that suggestion, as the SDK gave it, and only it.
    for (const i of [0, raw.length - 1]) {
      const { session, w, prompt, decisions } = h.scenario(t, "suggest");
      session.send(prompt);
      const { event: req } = await w.kind("request");
      session.answer(req.requestId, { allow: true, choice: i });
      await settle(session, w, 0);
      assert.deepEqual(decisions()[0].result, { behavior: "allow", updatedInput: req.input, updatedPermissions: [raw[i]] }, `choice ${i}`);
    }

    // Out of range, or not an index at all: refused, the request stays open, nothing reaches the SDK.
    const { session, w, prompt, decisions } = h.scenario(t, "suggest");
    session.send(prompt);
    const { event: req } = await w.kind("request");
    for (const bad of [raw.length, raw.length + 5, -1, 0.5, "0", true, Number.POSITIVE_INFINITY, {}, [0]]) {
      assert.throws(() => session.answer(req.requestId, { allow: true, choice: bad }), AnswerRefused, `choice ${JSON.stringify(bad)}`);
    }
    // A refusal cannot carry a choice either.
    assert.throws(() => session.answer(req.requestId, { allow: false, choice: 0 }), AnswerRefused);
    await sleep(40);
    assert.equal(w.events.some((e) => e.kind === "request_closed"), false);
    assert.equal(decisions().length, 0);
    session.answer(req.requestId, { allow: true, choice: 1 });
    await settle(session, w, 0);
    assert.deepEqual(decisions()[0].result.updatedPermissions, [raw[1]]);
  });

  if (h.name === "fake") test("a plan approved in a session that accepted edits before it goes on in the mode that asks", async (t) => {
    const { session, w, prompt } = h.scenario(t, "plan");
    await session.setMode("acceptEdits");
    await session.setMode("plan");
    session.send(prompt);
    const { event: req, index } = await w.kind("request");
    session.answer(req.requestId, { allow: true });
    await settle(session, w, index + 1);
    assert.equal(lastMode(w.events), "default");
  });

  test("nothing is echoed unasked", async (t) => {
    // A tool request that offered suggestions, allowed and denied without a choice.
    for (const answer of [{ allow: true }, { allow: false }, { allow: true, choice: null }, { allow: true, suggestions: [{ type: "setMode", mode: "acceptEdits", destination: "session" }], updatedPermissions: [{ type: "setMode", mode: "acceptEdits", destination: "session" }] }]) {
      const { session, w, prompt, decisions } = h.scenario(t, "suggest");
      session.send(prompt);
      const { event: req } = await w.kind("request");
      assert.ok(req.suggestions.length > 0, "it did offer suggestions");
      session.answer(req.requestId, answer);
      await settle(session, w, 0);
      const [d] = decisions();
      assert.equal(d.result.behavior, answer.allow ? "allow" : "deny");
      assert.ok(!("updatedPermissions" in d.result), `no suggestion echoed for ${JSON.stringify(answer)}`);
    }
    // A question and a plan.
    {
      const { session, w, prompt, decisions } = h.scenario(t, "question");
      session.send(prompt);
      const { event: req } = await w.kind("request");
      session.answer(req.requestId, { allow: true, answers: pick(req.questions) });
      await settle(session, w, 0);
      assert.ok(!("updatedPermissions" in decisions()[0].result));
    }
    {
      const { session, w, prompt, decisions } = h.scenario(t, "plan");
      session.send(prompt);
      const { event: req } = await w.kind("request");
      session.answer(req.requestId, { allow: true });
      await settle(session, w, 0);
      assert.deepEqual(decisions()[0].result.updatedPermissions, [{ type: "setMode", mode: "default", destination: "session" }], "a plain approval only sees to it that it asks from here on");
    }
  });

  test("an answer carries only what its request can take", async (t) => {
    const tool = h.scenario(t, "suggest");
    tool.session.send(tool.prompt);
    const { event: toolReq } = await tool.w.kind("request");
    for (const answer of [
      { allow: true, mode: "acceptEdits" }, // a mode is for plans
      { allow: true, answers: { "x?": "y" } }, // answers are for questions
      { allow: false, answers: { "x?": "y" } },
      { allow: false, mode: "acceptEdits" },
      { allow: "yes" },
      {},
      null,
      { allow: false, message: 5 },
    ]) assert.throws(() => tool.session.answer(toolReq.requestId, answer), AnswerRefused, JSON.stringify(answer));
    assert.equal(tool.decisions().length, 0);

    const plan = h.scenario(t, "plan");
    plan.session.send(plan.prompt);
    const { event: planReq } = await plan.w.kind("request");
    for (const answer of [
      { allow: true, mode: "bypassPermissions" }, // never (N4)
      { allow: true, mode: "plan" },
      { allow: true, mode: "default" },
      { allow: true, mode: "acceptEdit" },
      { allow: true, choice: 0 }, // a plan offers nothing to choose
      { allow: true, answers: { "x?": "y" } },
      { allow: false, mode: "acceptEdits" }, // a refusal changes no mode
    ]) assert.throws(() => plan.session.answer(planReq.requestId, answer), AnswerRefused, JSON.stringify(answer));
    assert.equal(plan.decisions().length, 0);
    assert.equal(plan.w.events.some((e) => e.kind === "request_closed"), false);

    const q = h.scenario(t, "question");
    q.session.send(q.prompt);
    const { event: qReq } = await q.w.kind("request");
    for (const answer of [
      { allow: true, answers: pick(qReq.questions), mode: "acceptEdits" },
      { allow: true, answers: pick(qReq.questions), choice: 0 },
      { allow: false, answers: pick(qReq.questions) },
    ]) assert.throws(() => q.session.answer(qReq.requestId, answer), AnswerRefused, JSON.stringify(answer));
    assert.equal(q.decisions().length, 0);
  });

  test("a request that is not there is ignored", async (t) => {
    const { session, w, prompt } = h.scenario(t, "suggest");
    session.send(prompt);
    const { event: req } = await w.kind("request");
    session.answer("no-such-request", { allow: true });
    await sleep(30);
    assert.equal(w.events.some((e) => e.kind === "request_closed"), false);
    session.answer(req.requestId, { allow: false });
    await w.kind("request_closed");
  });
});
