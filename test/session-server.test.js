// The list of live sessions (GET /api/sessions) says what a waiting session waits for.
//
//   T9  the list says what a session waits for: `waitingFor`, in words, and nothing else of the request
//
// Over real HTTP on an ephemeral port, against the fake adapter (a Write that waits for the user) and a scripted adapter
// (a request whose words and input are chosen by the test).
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createAdapter } from "../src/adapter/fake.js";
import { createChannel } from "../src/adapter/channel.js";
import { startSessionServer } from "../src/session/server.js";
import { tempRoot, waitFor } from "./helpers.js";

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

async function start(t, adapter) {
  const srv = await startSessionServer({ adapter, port: 0, host: "127.0.0.1" });
  t.after(() => srv.close());
  const page = await call(srv.port, "GET", "/");
  const token = /<meta name="undivided-token" content="([^"]+)">/.exec(page.body)?.[1];
  assert.ok(token, "the page carries the token");
  const auth = { "X-Undivided-Token": token, Origin: `http://127.0.0.1:${srv.port}` };
  const rows = async () => (await call(srv.port, "GET", "/api/sessions", { headers: auth })).json;
  return { srv, auth, rows, cwd: tempRoot(t), post: (p, json) => call(srv.port, "POST", p, { headers: auth, json }) };
}

/** An adapter whose one session is driven by the test: `push(kind, fields)` is an event of the session. */
function scripted() {
  const channel = createChannel();
  const out = { channel };
  const sessionId = "scripted-1";
  out.push = (kind, fields = {}) => channel.push({ sessionId, agentId: null, parentAgentId: null, ts: new Date().toISOString(), kind, ...fields });
  out.adapter = {
    capabilities: async () => ({ modes: ["default"], models: [] }),
    open: () => ({ events: channel, sessionId, send() {}, interrupt: async () => {}, answer() {}, setMode: async () => {}, setModel: async () => {}, close: async () => channel.end() }),
  };
  return out;
}

const ROW_KEYS = ["background", "cwd", "effort", "ended", "id", "mode", "model", "now", "phase", "sessionId", "title", "turnEnd", "turnEndedAt", "turnMs", "turnOk", "turnStartedAt", "waiting", "waitingFor"];
const SECRET = "sk-live-0123456789-do-not-show";

test("the list says what a session waits for", async (t) => {
  // T9.
  await t.test("a tool request waiting: the tool and its subject in words, and nothing else of the request", async (st) => {
    const ctx = await start(st, createAdapter({ delayMs: 5 }));
    const made = await ctx.post("/api/sessions", { cwd: ctx.cwd });
    assert.equal(made.status, 200, made.body);
    const id = made.json.id;
    assert.equal((await ctx.rows()).find((r) => r.id === id).waitingFor, null, "nothing waits: null");
    assert.equal((await ctx.post(`/api/sessions/${id}/prompt`, { text: `write a file file=notes.txt text=${SECRET}` })).status, 200);
    await waitFor(() => ctx.srv.service.get(id)?.state.requests.length === 1);
    const raw = await call(ctx.srv.port, "GET", "/api/sessions", { headers: ctx.auth });
    const row = raw.json.find((r) => r.id === id);
    assert.equal(row.waiting, 1);
    assert.equal(row.waitingFor, "Write notes.txt", "the tool and what it is for, as the request card says them");
    assert.deepEqual(Object.keys(row).sort(), ROW_KEYS, "these fields and no other");
    assert.ok(!raw.body.includes(SECRET), "the content of the file is nowhere in the list");
    assert.ok(!raw.body.includes("file_path"), "nor is the request's input");

    // Answered: nothing waits again.
    const req = ctx.srv.service.get(id).state.requests[0];
    assert.equal((await ctx.post(`/api/sessions/${id}/answer`, { requestId: req.requestId, answer: { allow: true } })).status, 200);
    await waitFor(() => ctx.srv.service.get(id).state.requests.length === 0);
    assert.equal((await ctx.rows()).find((r) => r.id === id).waitingFor, null, "answered: null again");
  });

  await t.test("background tasks that still run are counted, and nothing else is said of them", async (st) => {
    const s = scripted();
    const ctx = await start(st, s.adapter);
    const id = (await ctx.post("/api/sessions", { cwd: ctx.cwd })).json.id;
    const row = async () => (await ctx.rows()).find((r) => r.id === id);
    assert.equal((await row()).background, 0);
    for (const taskId of ["b1", "b2"]) s.push("background", { taskId, taskKind: "bash", label: SECRET, running: true });
    await waitFor(() => ctx.srv.service.get(id).state.background.length === 2);
    s.push("background", { taskId: "b1", running: false });
    await waitFor(() => ctx.srv.service.get(id).state.background.some((b) => !b.running));
    assert.equal((await row()).background, 1, "one is over, one still runs");
    assert.ok(!JSON.stringify(await row()).includes(SECRET));
  });

  await t.test("a working session says what it does and since when; one that has ended its turn, how", async (st) => {
    const s = scripted();
    const ctx = await start(st, s.adapter);
    const id = (await ctx.post("/api/sessions", { cwd: ctx.cwd })).json.id;
    const row = async () => (await ctx.rows()).find((r) => r.id === id);
    const turn = ({ now, turnStartedAt, turnEndedAt, turnMs, turnEnd }) => ({ now, turnStartedAt, turnEndedAt, turnMs, turnEnd });
    assert.deepEqual(turn(await row()), { now: null, turnStartedAt: null, turnEndedAt: null, turnMs: null, turnEnd: null }, "no turn yet");
    const at = (ms) => new Date(Date.now() - ms).toISOString();
    const began = at(90_000);
    s.push("prompt", { text: "fix it", ts: began });
    await waitFor(() => ctx.srv.service.get(id).state.phase === "working");
    let r = await row();
    assert.deepEqual([r.now, r.turnStartedAt, r.turnEndedAt, r.turnEnd], ["Working", began, null, null]);
    assert.ok(r.turnMs >= 90_000 && r.turnMs < 100_000, String(r.turnMs));
    s.push("tool", { callId: "a", name: "Read", input: { file_path: SECRET }, detail: "token\u202E.ts\nx" });
    s.push("prompt", { text: "and this", ts: at(5000) });
    s.push("tool", { callId: "b", name: "Read", input: { file_path: SECRET }, detail: "token\u202E.ts\nx" });
    await waitFor(() => /^Read/.test(ctx.srv.service.get(id).state.now));
    r = await row();
    assert.equal(r.now, "Read token.ts x", "the step it is at, as one plain line");
    assert.equal(r.turnStartedAt, began, "a message read while it works does not begin another turn");
    assert.ok(!JSON.stringify(r).includes(SECRET));
    s.push("request", { requestId: "q", type: "tool", tool: "Read", input: {}, title: null, description: null, suggestions: [] });
    await waitFor(() => ctx.srv.service.get(id).state.requests.length === 1);
    r = await row();
    assert.deepEqual([r.now, r.phase, r.turnStartedAt], [null, "waiting", began], "one that waits does nothing: waitingFor says for what");
    s.push("request_closed", { requestId: "q", allowed: true });
    for (const [kind, fields, end] of [["turn_end", { ok: true }, "ok"], ["turn_end", { ok: false, stopped: true }, "stopped"], ["turn_end", { ok: false }, "failed"], ["turn_error", { message: "x" }, "failed"]]) {
      const ended = at(1000);
      s.push(kind, { ...fields, ts: ended });
      await waitFor(() => ctx.srv.service.get(id).state.turnEnd === end);
      r = await row();
      assert.deepEqual([r.now, r.turnEnd, r.turnEndedAt], [null, end, ended]);
      assert.equal(r.turnMs, Date.parse(ended) - Date.parse(r.turnStartedAt));
      const next = at(2000);
      s.push("prompt", { text: "again", ts: next });
      await waitFor(() => ctx.srv.service.get(id).state.turnEnd === null);
      assert.deepEqual([(await row()).turnStartedAt, (await row()).turnEndedAt], [next, null], "the next message begins another");
    }
  });

  await t.test("a question is its first line; a plan is 'a plan to approve'", async (st) => {
    const ctx = await start(st, createAdapter({ delayMs: 5 }));
    const id = (await ctx.post("/api/sessions", { cwd: ctx.cwd })).json.id;
    await ctx.post(`/api/sessions/${id}/prompt`, { text: "ask me a question (question)" });
    await waitFor(() => ctx.srv.service.get(id).state.requests.length === 1);
    const row = (await ctx.rows()).find((r) => r.id === id);
    assert.equal(row.waitingFor, "Which fruit do you prefer?", "the question's first line");
    assert.ok(!/Apple|Pear|Fruit\b/.test(row.waitingFor), "none of its options");
    const q = ctx.srv.service.get(id).state.requests[0];
    await ctx.post(`/api/sessions/${id}/answer`, { requestId: q.requestId, answer: { allow: false } });
    await waitFor(() => ctx.srv.service.get(id).state.requests.length === 0);

    await ctx.post(`/api/sessions/${id}/prompt`, { text: "make a plan" });
    await waitFor(() => ctx.srv.service.get(id).state.requests.length === 1);
    const plan = (await ctx.rows()).find((r) => r.id === id);
    assert.equal(ctx.srv.service.get(id).state.requests[0].type, "plan");
    assert.equal(plan.waitingFor, "a plan to approve");
    assert.ok(!JSON.stringify(plan).includes(ctx.srv.service.get(id).state.requests[0].plan.slice(0, 20)), "the plan's text is not in the list");
  });

  await t.test("a secret in the request's input never reaches the list, whatever the request says", async (st) => {
    const s = scripted();
    const ctx = await start(st, s.adapter);
    const id = (await ctx.post("/api/sessions", { cwd: ctx.cwd })).json.id;
    const input = { file_path: "/work/notes.txt", content: SECRET, command: `echo ${SECRET}`, new_string: SECRET };
    s.push("tool", { callId: "c1", name: "Write", input, detail: "notes.txt" });
    s.push("request", { requestId: "r1", type: "tool", tool: "Write", input, title: "Claude wants to use Write", description: "notes.txt", suggestions: [{ label: `Always allow ${SECRET}`, destination: "userSettings" }], callId: "c1" });
    await waitFor(() => ctx.srv.service.get(id).state.requests.length === 1);
    const raw = await call(ctx.srv.port, "GET", "/api/sessions", { headers: ctx.auth });
    assert.equal(raw.json.find((r) => r.id === id).waitingFor, "Write notes.txt");
    assert.ok(!raw.body.includes(SECRET), "no part of the input or the choices is in the list");
    assert.ok(!/echo|new_string|suggest|Always allow/i.test(raw.body), "nor are their names");
  });

  await t.test("one line, at most 120 characters, whatever the request is like", async (st) => {
    const s = scripted();
    const ctx = await start(st, s.adapter);
    const id = (await ctx.post("/api/sessions", { cwd: ctx.cwd })).json.id;
    const long = `${"Which of these many things would you like me to do first? ".repeat(6)}\nsecond line ${SECRET}`;
    s.push("request", { requestId: "r1", type: "question", tool: "AskUserQuestion", input: { questions: [] }, questions: [{ question: `\n\n  ${long}`, header: "H", multiSelect: false, options: [{ label: "A", description: "" }] }], title: "Claude has a question for you", description: null, suggestions: [] });
    await waitFor(() => ctx.srv.service.get(id).state.requests.length === 1);
    const w = (await ctx.rows()).find((r) => r.id === id).waitingFor;
    assert.ok(w.length <= 120, `${w.length} characters`);
    assert.ok(w.startsWith("Which of these many things"), w);
    assert.ok(!/[\r\n\t]/.test(w) && !w.includes(SECRET) && !w.includes("second line"), "a single line: only the first");

    s.push("request_closed", { requestId: "r1", allowed: false });
    await waitFor(() => ctx.srv.service.get(id).state.requests.length === 0);
    s.push("tool", { callId: "c2", name: "Bash", input: { command: "x" }, detail: "x".repeat(300) });
    s.push("request", { requestId: "r2", type: "tool", tool: "Bash", input: { command: "x" }, title: null, description: "d".repeat(300), suggestions: [] });
    await waitFor(() => ctx.srv.service.get(id).state.requests.length === 1);
    const w2 = (await ctx.rows()).find((r) => r.id === id).waitingFor;
    assert.ok(w2.length <= 120 && w2.startsWith("Bash x"), w2);

    // A request with nothing to say for itself is still said in words, never empty.
    s.push("request_closed", { requestId: "r2", allowed: false });
    await waitFor(() => ctx.srv.service.get(id).state.requests.length === 0);
    s.push("request", { requestId: "r3", type: "elicitation", tool: null, input: null, title: null, description: null, suggestions: [] });
    await waitFor(() => ctx.srv.service.get(id).state.requests.length === 1);
    const w3 = (await ctx.rows()).find((r) => r.id === id).waitingFor;
    assert.ok(typeof w3 === "string" && w3.trim().length > 0, `words: ${JSON.stringify(w3)}`);
  });

  await t.test("two open steps of one tool: the request carries no call id, so only the tool is said; an ended or working session says null", async (st) => {
    const s = scripted();
    const ctx = await start(st, s.adapter);
    const id = (await ctx.post("/api/sessions", { cwd: ctx.cwd })).json.id;
    s.push("prompt", { text: "go" });
    await waitFor(async () => (await ctx.rows()).find((r) => r.id === id).phase === "working");
    assert.equal((await ctx.rows()).find((r) => r.id === id).waitingFor, null, "working, not waiting: null");
    s.push("tool", { callId: "a", name: "Write", input: {}, detail: "first.txt" });
    s.push("request", { requestId: "ra", type: "tool", tool: "Write", input: {}, title: null, description: "first.txt", suggestions: [] });
    s.push("tool", { callId: "b", name: "Write", input: {}, detail: "second.txt" });
    s.push("request", { requestId: "rb", type: "tool", tool: "Write", input: {}, title: null, description: "second.txt", suggestions: [] });
    await waitFor(() => ctx.srv.service.get(id).state.requests.length === 2);
    const row = (await ctx.rows()).find((r) => r.id === id);
    assert.equal(row.waiting, 2);
    assert.equal(row.waitingFor, "Write", "two steps of the tool are open and the request cannot say which: the tool alone, never a guess");
    s.channel.end();
    await waitFor(async () => (await ctx.rows()).find((r) => r.id === id).ended === true);
    assert.equal((await ctx.rows()).find((r) => r.id === id).waitingFor, null, "ended: nothing waits");
  });
});

test("waitingFor says a tool and a step's own label, and nothing a person did not already see as a step", async (t) => {
  await t.test("no step to name it: the tool alone, never the request's description or reason", async (st) => {
    const s = scripted();
    const ctx = await start(st, s.adapter);
    const id = (await ctx.post("/api/sessions", { cwd: ctx.cwd })).json.id;
    const bearer = "curl -H 'Authorization: Bearer sk-live-0123456789-do-not-show' https://example.test";
    s.push("request", { requestId: "r1", type: "tool", tool: "Bash", input: { command: bearer }, title: "Claude wants to use Bash", description: bearer, decisionReason: bearer, suggestions: [] });
    await waitFor(() => ctx.srv.service.get(id).state.requests.length === 1);
    const raw = await call(ctx.srv.port, "GET", "/api/sessions", { headers: ctx.auth });
    assert.equal(raw.json.find((r) => r.id === id).waitingFor, "Bash");
    assert.ok(!raw.body.includes("Bearer") && !raw.body.includes(SECRET) && !raw.body.includes("curl"), "none of the description is in the list");
  });

  await t.test("two open steps of the same tool and agent: the tool alone, not the wrong file", async (st) => {
    const s = scripted();
    const ctx = await start(st, s.adapter);
    const id = (await ctx.post("/api/sessions", { cwd: ctx.cwd })).json.id;
    s.push("tool", { callId: "a", name: "Write", input: {}, detail: "allowed-and-running.txt" }); // allowed already, still open
    s.push("tool", { callId: "b", name: "Write", input: {}, detail: "asking.txt" });
    s.push("request", { requestId: "rb", type: "tool", tool: "Write", input: {}, title: null, description: "asking.txt", suggestions: [] });
    await waitFor(() => ctx.srv.service.get(id).state.requests.length === 1);
    assert.equal((await ctx.rows()).find((r) => r.id === id).waitingFor, "Write", "it could be either file, so it names neither");
    // One of them finished: one open step is left, and it is the one that asks.
    s.push("tool_result", { callId: "a", ok: true, result: "done" });
    await waitFor(() => ctx.srv.service.get(id).state.items.some((i) => i.id === "a" && i.ok === true));
    assert.equal((await ctx.rows()).find((r) => r.id === id).waitingFor, "Write asking.txt", "a single open step is named");
  });

  await t.test("a subagent's step is not the main session's: the agent is told apart", async (st) => {
    const s = scripted();
    const ctx = await start(st, s.adapter);
    const id = (await ctx.post("/api/sessions", { cwd: ctx.cwd })).json.id;
    s.push("tool", { callId: "a", name: "Write", input: {}, detail: "sub.txt", agentId: "sub-1" });
    s.push("tool", { callId: "b", name: "Write", input: {}, detail: "main.txt" });
    s.push("request", { requestId: "rb", type: "tool", tool: "Write", input: {}, title: null, description: null, suggestions: [] });
    await waitFor(() => ctx.srv.service.get(id).state.requests.length === 1);
    assert.equal((await ctx.rows()).find((r) => r.id === id).waitingFor, "Write main.txt");
  });

  await t.test("bidi and invisible characters are taken out; a surrogate pair is never cut", async (st) => {
    const s = scripted();
    const ctx = await start(st, s.adapter);
    const id = (await ctx.post("/api/sessions", { cwd: ctx.cwd })).json.id;
    const tricky = "inv\u202Etxt.exe\u200B\u2066x";
    s.push("tool", { callId: "a", name: "Write", input: {}, detail: tricky });
    s.push("request", { requestId: "ra", type: "tool", tool: "Write", input: {}, title: null, description: null, suggestions: [] });
    await waitFor(() => ctx.srv.service.get(id).state.requests.length === 1);
    const w = (await ctx.rows()).find((r) => r.id === id).waitingFor;
    assert.equal(w, "Write invtxt.exex", "the characters are gone, the words around them are left");
    assert.doesNotMatch(w, /[\u202A-\u202E\u2066-\u2069\u200B-\u200F\u2060\uFEFF]/);
    s.push("request_closed", { requestId: "ra", allowed: false });
    s.push("tool_result", { callId: "a", ok: true, result: "" });
    await waitFor(() => ctx.srv.service.get(id).state.requests.length === 0);
    for (const c of ["\u202A", "\u202B", "\u202C", "\u202D", "\u2067", "\u2068", "\u2069", "\u200C", "\u200D", "\u200E", "\u200F", "\u2060", "\uFEFF"]) {
      const callId = `c${c.codePointAt(0).toString(16)}`;
      s.push("tool", { callId, name: "Write", input: {}, detail: `a${c}b` });
      s.push("request", { requestId: callId, type: "tool", tool: "Write", input: {}, title: null, description: null, suggestions: [] });
      await waitFor(() => ctx.srv.service.get(id).state.requests.length === 1);
      assert.equal((await ctx.rows()).find((r) => r.id === id).waitingFor, "Write ab", `U+${c.codePointAt(0).toString(16)} is taken out`);
      s.push("request_closed", { requestId: callId, allowed: false });
      s.push("tool_result", { callId, ok: true, result: "" });
      await waitFor(() => ctx.srv.service.get(id).state.requests.length === 0);
    }
  });

  await t.test("shortened to 120 without cutting a surrogate pair", async (st) => {
    const s = scripted();
    const ctx = await start(st, s.adapter);
    const id = (await ctx.post("/api/sessions", { cwd: ctx.cwd })).json.id;
    // "Write " and 112 letters make 118 code units; the pair is the 119th and 120th, and more follows.
    s.push("tool", { callId: "a", name: "Write", input: {}, detail: `${"a".repeat(112)}\u{1F600}${"b".repeat(20)}` });
    s.push("request", { requestId: "ra", type: "tool", tool: "Write", input: {}, title: null, description: null, suggestions: [] });
    await waitFor(() => ctx.srv.service.get(id).state.requests.length === 1);
    const raw = await call(ctx.srv.port, "GET", "/api/sessions", { headers: ctx.auth });
    const w = raw.json.find((r) => r.id === id).waitingFor;
    assert.ok(w.length <= 120, `${w.length} units`);
    assert.doesNotMatch(w, /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/, "no half of a pair");
    assert.ok(w.startsWith("Write aaaa") && w.endsWith("\u2026"), w);
    assert.equal(Buffer.from(w, "utf8").toString("utf8"), w, "it survives being written as UTF-8");
    assert.ok(!w.includes("bbb"), "what was cut stays cut");
  });
});
