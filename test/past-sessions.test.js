// Past sessions. Listing, reading and resuming, through the Claude adapter
// (with the SDK's readers replaced by test/replay-sessions.js, which holds the recorded transcripts
// in memory: no SDK, no ~/.claude), the fake adapter, the session service and the HTTP routes.
//
// T7  history matches the live session
// T8  sessions are listed by project
// T9  resume opens once
// T10 a past subagent is read
// (T11, an ended session can still be read, is in test/session-service.test.js.)
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import { createAdapter } from "../src/adapter/claude.js";
import { createAdapter as createFake } from "../src/adapter/fake.js";
import { createMapper } from "../src/adapter/claude-map.js";
import { createChannel } from "../src/adapter/channel.js";
import { createReplayQuery, parseStream } from "../src/adapter/replay-query.js";
import { isSessionId } from "../src/adapter/session-id.js";
import { createSessionService, AlreadyLive } from "../src/session/service.js";
import { startSessionServer } from "../src/session/server.js";
import { initialState, reduce } from "../src/session/state.js";
import { createReplaySessions, makeRows, readRows } from "./replay-sessions.js";
import { tempRoot, waitFor } from "./helpers.js";

const fixture = (...parts) => new URL(`./fixtures/${parts.join("/")}`, import.meta.url);
const stream = (...parts) => parseStream(fs.readFileSync(fixture(...parts), "utf8"));

const MAIN = "fe8fed9b-5a09-4cab-8d18-144c01667546";
const MAIN_AGENT = "ac717f5e0ea122135";
const mainRows = readRows(fixture("claude-session", "transcript.jsonl"));
const mainSub = readRows(fixture("claude-session", "transcript-subagent.jsonl"));
const mainSession = (extra = {}) => ({ sessionId: MAIN, cwd: "/scratch/work", rows: mainRows, subagents: { [MAIN_AGENT]: mainSub }, ...extra });

const RESUME = "1ac65c5c-2989-45ec-a0ba-ec4e3ca4289a";
const resumeFirstTurn = readRows(fixture("claude-answers", "resume", "transcript.jsonl")).slice(0, 3); // the terminal-style turn, before the resume

const FETCH = "bf0ba1d3-b794-463c-bfdb-7340a59bfe1c";
const FETCH_AGENT = "abc8cab7cbab1ad61";
const fetchRows = readRows(fixture("claude-answers", "suggestion-from-subagent", "transcript.jsonl"));
const fetchSub = readRows(fixture("claude-answers", "suggestion-from-subagent", "transcript-subagent.jsonl"));

const READERS = ["listSessions", "getSessionMessages", "listSubagents", "getSubagentMessages"];
const never = () => {
  throw new Error("this test must not start Claude Code");
};

/** The Claude adapter over in-memory transcripts. */
function claudeOver(sessions, { query = never, scramble = false } = {}) {
  const sdk = createReplaySessions({ sessions, scramble });
  return { sdk, adapter: createAdapter({ query, sessions: sdk, env: {} }) };
}

async function fold(events, info = {}) {
  let state = initialState(info);
  for (const e of events) state = reduce(state, e);
  return state;
}

/** The state a recorded live stream reduces to. */
function liveState(rows) {
  const mapper = createMapper({});
  let state = initialState({});
  for (const m of rows) for (const e of mapper.map(m)) state = reduce(state, e);
  return state;
}

/** Items as the tests compare them: no ids (they count items) for anything but steps, and no times. */
const shape = (i) => (i.type === "step" ? { type: i.type, id: i.id, agentId: i.agentId, tool: i.tool, label: i.label, input: i.input, result: i.result, ok: i.ok } : { type: i.type, agentId: i.agentId, text: i.text, label: i.label });

// ---- T7 -----------------------------------------------------------------------------------------

test("history matches the live session", async () => {
  const { sdk, adapter } = claudeOver([mainSession()]);
  const events = await adapter.history(MAIN);

  for (const e of events) {
    assert.equal(e.sessionId, MAIN);
    assert.ok("agentId" in e && "parentAgentId" in e && typeof e.kind === "string" && "ts" in e, `${e.kind} has the SessionEvent fields`);
  }
  assert.ok(!events.some((e) => e.kind === "unknown"), "nothing the mapping does not know");

  const history = await fold(events);
  const live = liveState(stream("claude-session", "stream.jsonl"));

  // The stream shows a message sent mid-turn being read; the transcript has no row for it.
  const MID_TURN = "After that, also say the word PINECONE.";
  assert.equal(live.items.filter((i) => i.type === "prompt" && i.text === MID_TURN).length, 1);
  const liveItems = live.items.filter((i) => !(i.type === "prompt" && i.text === MID_TURN));

  assert.ok(history.items.length >= 15, "the whole session is there");
  assert.deepEqual(history.items.map(shape), liveItems.map(shape));
  assert.deepEqual(history.agents, live.agents);
  assert.equal(history.id, live.id);
  assert.equal(history.title, live.title);
  assert.equal(history.model, live.model);

  // It is a finished session, not one that is running: the last turn was stopped, as in the stream.
  assert.deepEqual([history.phase, history.turnOk, history.queue, history.requests, history.live, history.now], ["finished", false, [], [], null, null]);
  assert.equal(history.items.at(-1).type, "stopped");

  // Only the SDK's readers were used.
  assert.ok(sdk.calls.every((c) => READERS.includes(c.name)), sdk.calls.map((c) => c.name).join(","));
});

test("history of an ordinary session ends finished and ok", async () => {
  const { adapter } = claudeOver([{ sessionId: RESUME, cwd: "/scratch/work", rows: resumeFirstTurn }]);
  const state = await fold(await adapter.history(RESUME));
  assert.deepEqual(state.items.map((i) => [i.type, i.text]), [["prompt", "Remember the word PEBBLE-7. Reply with just the word ok."], ["reply", "ok"]]);
  assert.deepEqual([state.id, state.phase, state.turnOk, state.now], [RESUME, "finished", true, null]);
});

test("history keeps every character of long text, input and results", async () => {
  const long = (n, c) => c.repeat(n);
  const id = "11111111-2222-4333-8444-555555555555";
  const rows = makeRows({
    sessionId: id,
    turns: [
      { prompt: long(15_000, "p"), steps: [{ id: "toolu_long", name: "Write", input: { file_path: "/scratch/work/a.txt", content: long(14_000, "i") }, result: long(110_000, "r") }], reply: long(20_500, "x") },
      { prompt: "and again", reply: "short" },
    ],
  });
  const { adapter } = claudeOver([{ sessionId: id, cwd: "/scratch/work", rows }]);
  const state = await fold(await adapter.history(id));
  const [prompt, step, reply] = state.items;
  assert.equal(prompt.text.length, 15_000);
  assert.equal(step.input.content.length, 14_000);
  assert.equal(step.result.length, 110_000);
  assert.equal(step.ok, true);
  assert.equal(reply.text, long(20_500, "x"));
  assert.equal(state.items.length, 5);
  assert.equal(state.phase, "finished");
});

test("a session cut off in the middle of a step ends the turn as not ok", async () => {
  const id = "22222222-3333-4444-8555-666666666666";
  const rows = makeRows({ sessionId: id, turns: [{ prompt: "do it", steps: [], reply: "starting" }] });
  rows.push({ ...rows[1], type: "assistant", uuid: "x", message: { role: "assistant", model: "claude-haiku-5-5", content: [{ type: "tool_use", id: "toolu_cut", name: "Bash", input: { command: "sleep 99" } }] } });
  const { adapter } = claudeOver([{ sessionId: id, cwd: "/scratch/work", rows }]);
  const state = await fold(await adapter.history(id));
  assert.deepEqual([state.phase, state.turnOk], ["finished", false]);
});

test("a harness-written <task-notification> row is not read back as the user's prompt", async () => {
  const id = "33333333-4444-4555-8666-777777777777";
  const rows = makeRows({ sessionId: id, turns: [{ prompt: "run it in the background", steps: [], reply: "started" }] });
  const envelope = "<task-notification>\n<task-id>abc</task-id>\n<status>completed</status>\n</task-notification>";
  const note = { ...rows[0], uuid: "n1", message: { role: "user", content: envelope } };
  const noteBlocks = { ...rows[0], uuid: "n2", message: { role: "user", content: [{ type: "text", text: `  ${envelope}\n` }] } };
  const typed = { ...rows[0], uuid: "n3", message: { role: "user", content: "what is a <task-notification> tag?" } };
  const after = { ...rows.at(-1), uuid: "n4", message: { role: "assistant", model: "claude-haiku-5-5", content: [{ type: "text", text: "The task finished." }] } };
  const { adapter } = claudeOver([{ sessionId: id, cwd: "/scratch/work", rows: [...rows, note, noteBlocks, after, typed] }]);
  const state = await fold(await adapter.history(id));
  assert.deepEqual(
    state.items.map((i) => [i.type, i.text]),
    [["prompt", "run it in the background"], ["reply", "started"], ["reply", "The task finished."], ["prompt", "what is a <task-notification> tag?"]],
    "the envelope is gone; a prompt that only mentions the tag is the user's",
  );
});

// ---- T8 -----------------------------------------------------------------------------------------

test("sessions are listed by project", async (t) => {
  const dirA = "/scratch/project-a";
  const dirB = "/scratch/project-b";
  const sessions = [
    { sessionId: "aaaaaaaa-0000-4000-8000-000000000001", cwd: dirA, rows: resumeFirstTurn, lastModified: Date.parse("2026-12-01T10:00:00Z"), customTitle: "Granite notes" },
    { sessionId: "aaaaaaaa-0000-4000-8000-000000000002", cwd: dirB, rows: fetchRows, subagents: { [FETCH_AGENT]: fetchSub }, lastModified: Date.parse("2026-12-03T10:00:00Z"), summary: "Fetching a page" },
    { sessionId: "aaaaaaaa-0000-4000-8000-000000000003", cwd: dirA, rows: mainRows, lastModified: Date.parse("2026-12-02T10:00:00Z") },
  ];
  // The SDK is made to answer oldest first, so only the adapter's own sorting can pass.
  const { sdk, adapter } = claudeOver(sessions, { scramble: true });
  const list = await adapter.listSessions();

  assert.deepEqual(list.map((s) => s.sessionId), ["aaaaaaaa-0000-4000-8000-000000000002", "aaaaaaaa-0000-4000-8000-000000000003", "aaaaaaaa-0000-4000-8000-000000000001"], "newest first");
  assert.deepEqual(list.map((s) => s.cwd), [dirB, dirA, dirA], "each with its folder, from both projects");
  assert.deepEqual(Object.keys(list[0]).sort(), ["cwd", "sessionId", "startedIn", "title", "updatedAt"]);
  assert.deepEqual(list.map((s) => s.updatedAt), ["2026-12-03T10:00:00.000Z", "2026-12-02T10:00:00.000Z", "2026-12-01T10:00:00.000Z"]);

  // The title is the one the user gave, else the SDK's summary, else the first prompt: one line, short.
  assert.equal(list[2].title, "Granite notes");
  assert.equal(list[0].title, "Fetching a page");
  assert.equal(list[1].title, "Reply with one short sentence about granite.");
  // Where it was started is said only when the listing says it. The SDK's listing has no such field, so it is null.
  assert.deepEqual(list.map((s) => s.startedIn), [null, null, null]);

  const longPrompt = `${"word ".repeat(80)}\nsecond line`;
  const rows = makeRows({ sessionId: "bbbbbbbb-0000-4000-8000-000000000001", turns: [{ prompt: longPrompt, reply: "ok" }] });
  const { adapter: other } = claudeOver([{ sessionId: "bbbbbbbb-0000-4000-8000-000000000001", cwd: dirA, rows }]);
  const [one] = await other.listSessions();
  assert.ok(one.title.length <= 100 && !/\n/.test(one.title), `title: ${one.title}`);

  // Listing reads only. Nothing was asked of one session's messages.
  assert.ok(sdk.calls.length >= 1 && sdk.calls.every((c) => c.name === "listSessions"), sdk.calls.map((c) => c.name).join(","));
  t.diagnostic(`listed ${list.length} sessions in ${new Set(list.map((s) => s.cwd)).size} folders`);
});

test("an empty list is an empty list", async () => {
  const { adapter } = claudeOver([]);
  assert.deepEqual(await adapter.listSessions(), []);
});

// ---- T9 -----------------------------------------------------------------------------------------

function wrapOpen(adapter) {
  const opens = [];
  return {
    opens,
    adapter: {
      capabilities: () => adapter.capabilities(),
      listSessions: (...a) => adapter.listSessions(...a),
      history: (...a) => adapter.history(...a),
      open(opts) {
        opens.push(opts);
        return adapter.open(opts);
      },
    },
  };
}

function call(port, method, urlPath, { headers = {}, json } = {}) {
  return new Promise((resolve, reject) => {
    const data = json === undefined ? undefined : JSON.stringify(json);
    const h = { ...(data === undefined ? {} : { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(data) }), ...headers };
    const req = http.request({ host: "127.0.0.1", port, method, path: urlPath, headers: h }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (d) => (body += d));
      res.on("end", () => {
        let parsed = null;
        try { parsed = JSON.parse(body); } catch { /* not JSON */ }
        resolve({ status: res.statusCode, body, json: parsed });
      });
    });
    req.on("error", reject);
    if (data !== undefined) req.write(data);
    req.end();
  });
}

async function serve(t, adapter, opts = {}) {
  const srv = await startSessionServer({ adapter, port: 0, host: "127.0.0.1", ...opts });
  t.after(() => srv.close());
  const page = await call(srv.port, "GET", "/");
  const token = /<meta name="undivided-token" content="([^"]+)">/.exec(page.body)?.[1];
  assert.ok(token);
  const auth = { "X-Undivided-Token": token, Origin: srv.origin };
  return {
    srv,
    port: srv.port,
    auth,
    get: (p, headers = {}) => call(srv.port, "GET", p, { headers: { "X-Undivided-Token": token, ...headers } }), // the past routes need the token
    post: (p, json, headers = auth) => call(srv.port, "POST", p, { headers, json }),
  };
}

/** A session's stream: the first frame's state, then every event after it. */
function watch(ctx, id) {
  return new Promise((resolve, reject) => {
    const frames = [];
    let buf = "";
    const req = http.get({ host: "127.0.0.1", port: ctx.port, path: `/api/sessions/${id}/stream` }, (res) => {
      const w = {
        status: res.statusCode,
        frames,
        close: () => req.destroy(),
        get state() {
          return frames.find((f) => f.event === "state")?.data;
        },
        get events() {
          return frames.filter((f) => f.event === "event").map((f) => f.data);
        },
        get ended() {
          return frames.some((f) => f.event === "end");
        },
        until: (pred) => waitFor(() => pred(w), { timeoutMs: 4000 }),
        /** The state with the events so far folded in. */
        get reduced() {
          return w.events.reduce(reduce, w.state);
        },
      };
      res.setEncoding("utf8");
      res.on("data", (d) => {
        buf += d;
        let i;
        while ((i = buf.indexOf("\n\n")) >= 0) {
          const block = buf.slice(0, i);
          buf = buf.slice(i + 2);
          const f = { event: "message", data: null };
          for (const line of block.split("\n")) {
            if (line.startsWith("event: ")) f.event = line.slice(7);
            else if (line.startsWith("data: ")) f.data = JSON.parse(line.slice(6));
          }
          frames.push(f);
        }
      });
      resolve(w);
    });
    req.on("error", (e) => (e.code === "ECONNRESET" ? undefined : reject(e)));
  });
}

test("resume opens once", async (t) => {
  const cwd = fs.realpathSync(tempRoot(t));
  const elsewhere = fs.realpathSync(tempRoot(t));
  const query = createReplayQuery({ rows: stream("claude-answers", "resume", "stream.jsonl") });
  const { sdk, adapter: inner } = claudeOver([{ sessionId: RESUME, cwd, rows: resumeFirstTurn }], { query });
  const { opens, adapter } = wrapOpen(inner);
  const ctx = await serve(t, adapter);

  // The list names the session and its folder; "continue the latest" is the newest of a folder, resumed by its id.
  const past = (await ctx.get("/api/past")).json;
  assert.equal(past.length, 1);
  assert.equal(past[0].sessionId, RESUME);
  assert.equal(past[0].cwd, cwd);
  assert.equal(past[0].liveId ?? null, null, "not open in Undivided yet");

  // Not live: it opens. The folder is the past session's, whatever the client says.
  const first = await ctx.post("/api/sessions", { resume: RESUME, cwd: elsewhere });
  assert.equal(first.status, 200, first.body);
  const id = first.json.id;
  assert.equal(opens.length, 1);
  assert.deepEqual([opens[0].cwd, opens[0].resume], [cwd, RESUME]);

  // Its state starts with the history; nothing was sent, and Claude Code was not even started.
  const w = await watch(ctx, id);
  t.after(() => w.close());
  await w.until((x) => x.state);
  const s0 = w.state;
  assert.deepEqual(s0.items.map((i) => [i.type, i.text]), [["prompt", "Remember the word PEBBLE-7. Reply with just the word ok."], ["reply", "ok"]]);
  assert.deepEqual([s0.id, s0.cwd, s0.phase, s0.title], [RESUME, cwd, "finished", "Remember the word PEBBLE-7. Reply with just the word ok."]);
  assert.equal(query.calls.length, 0, "no prompt was sent and no query was started");

  // It is already live in Undivided: refused, in words, naming the one that is open, and nothing else is asked.
  const readsBefore = sdk.calls.length;
  const again = await ctx.post("/api/sessions", { resume: RESUME });
  assert.equal(again.status, 409);
  assert.match(again.json.error, /already open/i);
  assert.equal(again.json.id, id);
  assert.equal(opens.length, 1);
  assert.equal(query.calls.length, 0);
  assert.equal(sdk.calls.length, readsBefore, "refused before anything was read");
  const listed = (await ctx.get("/api/past")).json;
  assert.equal(listed[0].liveId, id, "the list says which Undivided session has it");

  // The session goes on from the history: the new prompt and its reply follow it.
  const prompt = "What was the word I asked you to remember? One short sentence.";
  assert.equal((await ctx.post(`/api/sessions/${id}/prompt`, { text: prompt })).status, 200);
  await w.until((x) => x.events.some((e) => e.kind === "turn_end"));
  const s1 = w.reduced;
  assert.deepEqual(s1.items.map((i) => i.type), ["prompt", "reply", "prompt", "reply"]);
  assert.equal(s1.items[2].text, prompt);
  assert.equal(s1.items.filter((i) => i.type === "prompt").length, 2, "the history is not replayed a second time");
  assert.equal(query.calls.length, 1);
  assert.equal(query.calls[0].options.resume, RESUME);
  assert.equal(query.calls[0].options.cwd, cwd);
  assert.ok(sdk.calls.every((c) => READERS.includes(c.name)));
});

test("resume refuses what it cannot find or use, and asks nothing of the adapter first", async (t) => {
  const cwd = fs.realpathSync(tempRoot(t));
  const gone = `${cwd}/was-here`;
  const sessions = [
    { sessionId: RESUME, cwd, rows: resumeFirstTurn },
    { sessionId: MAIN, cwd: gone, rows: mainRows },
    { sessionId: FETCH, cwd: null, rows: fetchRows },
  ];
  const { adapter: inner } = claudeOver(sessions);
  const { opens, adapter } = wrapOpen(inner);
  const ctx = await serve(t, adapter);

  const unknown = await ctx.post("/api/sessions", { resume: "99999999-9999-4999-8999-999999999999" });
  assert.equal(unknown.status, 404);
  const missingDir = await ctx.post("/api/sessions", { resume: MAIN });
  assert.equal(missingDir.status, 400, "the folder is gone");
  assert.match(missingDir.json.error, /folder|cwd|exist/i);
  const noDir = await ctx.post("/api/sessions", { resume: FETCH });
  assert.equal(noDir.status, 400, "the session names no folder");
  assert.equal(opens.length, 0);
});

test("concurrent resumes of one session open it once, and the cap and failures are honest", async () => {
  const past = { sessionId: RESUME, cwd: "/x", title: "t", updatedAt: "2026-12-01T00:00:00.000Z", startedIn: null };
  const opened = [];
  const adapter = {
    capabilities: async () => ({ modes: [], models: [] }),
    listSessions: async () => [past],
    history: async () => {
      await new Promise((r) => setTimeout(r, 20));
      return [ev(RESUME, "prompt", { text: "hi" }), ev(RESUME, "text", { text: "hello" }), ev(RESUME, "turn_end", { ok: true })];
    },
    open(opts) {
      opened.push(opts);
      const events = createChannel();
      const s = { events, sessionId: opts.resume ?? `fresh-${opened.length}`, send() {}, interrupt: async () => {}, answer() {}, setMode: async () => {}, setModel: async () => {}, close: async () => events.end() };
      return s;
    },
  };
  const service = createSessionService({ adapter, maxSessions: 1 });
  const results = await Promise.allSettled([service.resume(past), service.resume(past)]);
  assert.deepEqual(results.map((r) => r.status).sort(), ["fulfilled", "rejected"]);
  const refused = results.find((r) => r.status === "rejected").reason;
  assert.ok(refused instanceof AlreadyLive);
  assert.equal(opened.length, 1);

  // The cap counts it.
  const other = { ...past, sessionId: "33333333-3333-4333-8333-333333333333" };
  await assert.rejects(() => service.resume(other), /already has 1 live/);
  assert.equal(opened.length, 1);
  await service.shutdown();

  // A history that cannot be read opens nothing, and the session can be tried again.
  let fail = true;
  const flaky = createSessionService({ adapter: { ...adapter, history: async (id) => (fail ? Promise.reject(new Error("unreadable")) : adapter.history(id)) } });
  await assert.rejects(() => flaky.resume(past), /unreadable/);
  assert.equal(opened.length, 1, "nothing was opened");
  fail = false;
  const ok = await flaky.resume(past);
  assert.equal(opened.length, 2);
  assert.equal(ok.state.items.length, 2);
  await flaky.shutdown();
});

test("a session is live by the id Claude Code gave it, and an ended one is not live", async () => {
  const mk = (sessionId, n) => ({ sessionId, cwd: "/x", title: `t${n}`, updatedAt: "2026-12-01T00:00:00.000Z", startedIn: null });
  const X = "44444444-4444-4444-8444-444444444444";
  const Y = "55555555-5555-4555-8555-555555555555";
  const channels = [];
  const adapter = {
    capabilities: async () => ({ modes: [], models: [] }),
    listSessions: async () => [mk(X, 1), mk(Y, 2)],
    history: async (id) => [ev(id, "prompt", { text: "earlier" }), ev(id, "turn_end", { ok: true })],
    open(opts) {
      const events = createChannel();
      channels.push(events);
      return { events, sessionId: opts.resume ?? "tmp-id", send() {}, interrupt: async () => {}, answer() {}, setMode: async () => {}, setModel: async () => {}, close: async () => events.end() };
    },
  };
  const service = createSessionService({ adapter });

  // A new session that Claude Code then names Y is live as Y.
  const fresh = service.create({ cwd: "/x" });
  channels[0].push(ev(Y, "session", { cwd: "/x", model: "m" }));
  await waitFor(() => fresh.state.id === Y);
  await assert.rejects(() => service.resume(mk(Y, 2)), (e) => e instanceof AlreadyLive && e.liveId === fresh.id);

  // One resumed as X is live as X.
  const a = await service.resume(mk(X, 1));
  assert.equal(a.state.id, X);
  await assert.rejects(() => service.resume(mk(X, 1)), AlreadyLive);

  // When X ended on its own it stays listed (T11) but is not running, so it can be resumed again.
  channels[1].end();
  await waitFor(() => a.ended);
  assert.equal(service.get(a.id), a);
  const b = await service.resume(mk(X, 1));
  assert.notEqual(b.id, a.id);
  assert.equal(b.state.id, X);
  assert.equal(channels.length, 3);
  await service.shutdown();
});

function ev(sessionId, kind, fields = {}) {
  return { sessionId, agentId: null, parentAgentId: null, ts: "2026-12-01T00:00:00.000Z", kind, ...fields };
}

// ---- reading a past session over HTTP ----------------------------------------------------------

test("GET /api/past/:id is a full state, built by the same reduce", async (t) => {
  const cwd = fs.realpathSync(tempRoot(t));
  const { sdk, adapter } = claudeOver([mainSession({ cwd })]);
  const ctx = await serve(t, adapter);

  const r = await ctx.get(`/api/past/${MAIN}`);
  assert.equal(r.status, 200, r.body);
  const direct = await fold(await adapter.history(MAIN), { id: MAIN, cwd });
  assert.deepEqual(r.json, direct, "the state the route serves is the events folded by reduce");
  assert.equal(r.json.cwd, cwd);
  assert.equal(r.json.agents.length, 1);
  assert.equal((await ctx.get(`/api/past/99999999-9999-4999-8999-999999999999`)).status, 404);
  assert.ok(sdk.calls.every((c) => READERS.includes(c.name)));
});

// ---- T10 ----------------------------------------------------------------------------------------

test("a past subagent is read", async () => {
  const { sdk, adapter } = claudeOver([mainSession()]);
  const events = await adapter.history(MAIN);

  const agentCall = mainRows.flatMap((r) => (r.message?.content ?? []).filter?.((b) => b.type === "tool_use" && b.name === "Agent") ?? [])[0];
  const finalText = mainSub.filter((r) => r.type === "assistant").at(-1).message.content.at(-1).text;
  assert.ok(agentCall && finalText);

  const spawn = events.find((e) => e.kind === "spawn");
  assert.equal(spawn.agentId, MAIN_AGENT);
  assert.equal(spawn.parentAgentId, null);
  assert.equal(spawn.callId, agentCall.id);
  assert.equal(spawn.name, "general-purpose");
  assert.equal(spawn.prompt, agentCall.input.prompt);

  // The subagent's steps carry its agent id, and sit between its start and its end, inside the Agent call.
  const at = (pred) => events.findIndex(pred);
  const call = at((e) => e.kind === "tool" && e.callId === agentCall.id);
  const start = at((e) => e.kind === "spawn");
  const inner = events.map((e, i) => [e, i]).filter(([e]) => e.agentId === MAIN_AGENT && (e.kind === "tool" || e.kind === "tool_result"));
  const end = at((e) => e.kind === "agent_end");
  const back = at((e) => e.kind === "tool_result" && e.callId === agentCall.id);
  assert.deepEqual(inner.map(([e]) => e.kind), ["tool", "tool_result"]);
  assert.ok(call < start && start < inner[0][1] && inner[1][1] < end && end < back, "tool, spawn, steps, agent_end, tool_result");
  assert.equal(inner[0][0].name, "Bash");
  assert.deepEqual(events[end].agentId, MAIN_AGENT);
  assert.equal(events[end].ok, true);
  assert.equal(events[end].result, finalText);

  const state = await fold(events);
  assert.equal(state.agents.length, 1);
  assert.deepEqual(state.agents[0], {
    id: MAIN_AGENT,
    parentAgentId: null,
    callId: agentCall.id,
    name: "general-purpose",
    task: agentCall.input.description,
    prompt: agentCall.input.prompt,
    status: "done",
    ok: true,
    result: finalText,
  });
  const steps = state.items.filter((i) => i.type === "step" && i.agentId === MAIN_AGENT);
  assert.equal(steps.length, 1);
  assert.equal(steps[0].tool, "Bash");
  assert.equal(steps[0].ok, true);
  assert.match(steps[0].result, /^--- ls ---/);
  // Its own opening message is its prompt, carried by the agent, not shown again as a prompt of the log.
  assert.equal(state.items.some((i) => i.type === "prompt" && i.agentId !== null), false);
  assert.ok(sdk.calls.some((c) => c.name === "getSubagentMessages" && c.args[0] === MAIN && c.args[1] === MAIN_AGENT));

  // The live stream of the same session keeps the same agent (its prompt too).
  const live = liveState(stream("claude-session", "stream.jsonl"));
  assert.deepEqual(state.agents, live.agents);
  assert.equal(live.agents[0].prompt, agentCall.input.prompt, "the reducer keeps the agent's prompt from spawn");

  // Another agent type, from another recording: the isMeta reminder row is not shown, the failed step is.
  const { adapter: second } = claudeOver([{ sessionId: FETCH, cwd: "/scratch/work", rows: fetchRows, subagents: { [FETCH_AGENT]: fetchSub } }]);
  const fetched = await fold(await second.history(FETCH));
  assert.equal(fetched.items.some((i) => i.type === "unknown"), false);
  assert.equal(fetched.agents.length, 1);
  assert.equal(fetched.agents[0].id, FETCH_AGENT);
  assert.equal(fetched.agents[0].name, "web-fetch");
  assert.equal(fetched.agents[0].status, "done");
  assert.match(fetched.agents[0].prompt, /^Fetch https:\/\/example\.org/);
  assert.match(fetched.agents[0].result, /^I could not get the title/);
  const fetchStep = fetched.items.find((i) => i.agentId === FETCH_AGENT && i.type === "step");
  assert.deepEqual([fetchStep.tool, fetchStep.ok], ["WebFetch", false]);
});

test("a subagent is read only when the session lists it, and only by an id of the right shape", async () => {
  const id = "66666666-6666-4666-8666-666666666666";
  const rows = (agentLine) =>
    makeRows({
      sessionId: id,
      turns: [{ prompt: "go", steps: [{ id: "toolu_agent", name: "Agent", input: { description: "d", subagent_type: "general-purpose", prompt: "p" }, result: `report\n${agentLine}\n<usage>x</usage>` }], reply: "done" }],
    });
  for (const [what, line, listed] of [
    ["an id the session does not list", "agentId: deadbeefdeadbeef0 (use SendMessage)", {}],
    ["an id with path characters", "agentId: ../../../etc/passwd (use SendMessage)", { "../../../etc/passwd": mainSub }],
    ["an id inside the agent's own indented text", "  agentId: deadbeefdeadbeef0", { deadbeefdeadbeef0: mainSub }],
  ]) {
    const { sdk, adapter } = claudeOver([{ sessionId: id, cwd: "/x", rows: rows(line), subagents: listed }]);
    const events = await adapter.history(id);
    assert.equal(events.some((e) => e.kind === "spawn"), false, what);
    assert.equal(sdk.calls.some((c) => c.name === "getSubagentMessages"), false, `${what}: nothing was read`);
    const step = (await fold(events)).items.find((i) => i.type === "step");
    assert.equal(step.ok, true, "the Agent call itself is still there, with its result");
  }
});

test("a subagent's own subagent is read under its parent", async () => {
  const id = "77777777-7777-4777-8777-777777777777";
  const result = (agent) => `report\nagentId: ${agent} (use SendMessage)\n<usage>x</usage>`;
  const main = makeRows({ sessionId: id, turns: [{ prompt: "go", steps: [{ id: "toolu_outer", name: "Agent", input: { description: "outer", subagent_type: "general-purpose", prompt: "outer prompt" }, result: result("aaaa1111") }], reply: "done" }] });
  const outer = makeRows({ sessionId: id, turns: [{ prompt: "outer prompt", steps: [{ id: "toolu_inner", name: "Agent", input: { description: "inner", subagent_type: "general-purpose", prompt: "inner prompt" }, result: result("bbbb2222") }], reply: "outer done" }] });
  const inner = makeRows({ sessionId: id, turns: [{ prompt: "inner prompt", steps: [{ id: "toolu_ls", name: "Bash", input: { command: "ls" }, result: "a" }], reply: "inner done" }] });
  const { adapter } = claudeOver([{ sessionId: id, cwd: "/x", rows: main, subagents: { aaaa1111: outer, bbbb2222: inner } }]);
  const state = await fold(await adapter.history(id));
  assert.deepEqual(state.agents.map((a) => [a.id, a.parentAgentId, a.status, a.result, a.prompt]), [
    ["aaaa1111", null, "done", "outer done", "outer prompt"],
    ["bbbb2222", "aaaa1111", "done", "inner done", "inner prompt"],
  ]);
  assert.deepEqual(state.items.filter((i) => i.type === "step").map((i) => [i.tool, i.agentId]), [["Agent", null], ["Agent", "aaaa1111"], ["Bash", "bbbb2222"]]);
});

// ---- a session id is checked before it reaches the SDK or a path ---------------------------------

test("a session id is checked for its shape before it reaches the SDK", async (t) => {
  assert.equal(isSessionId(MAIN), true);
  assert.equal(isSessionId(RESUME), true);
  for (const bad of ["", "x", "..", "../x", "../../etc/passwd", "..%2f..%2fetc", `${MAIN}/../x`, `${MAIN}\n`, `${MAIN} `, "a".repeat(200), "ZZZZZZZZ-ZZZZ-ZZZZ-ZZZZ-ZZZZZZZZZZZZ", "'; DROP", 123, null, undefined, {}, [MAIN]]) {
    assert.equal(isSessionId(bad), false, JSON.stringify(bad));
  }

  const { sdk, adapter } = claudeOver([mainSession()]);
  await assert.rejects(() => adapter.history("../../etc/passwd"), /session id/i);
  await assert.rejects(() => adapter.history(undefined), /session id/i);
  assert.throws(() => adapter.open({ cwd: "/x", resume: "../x" }), /session id/i);
  assert.equal(sdk.calls.length, 0, "the SDK was not reached");

  const cwd = fs.realpathSync(tempRoot(t));
  const { sdk: sdk2, adapter: inner } = claudeOver([{ sessionId: MAIN, cwd, rows: mainRows }]);
  const { opens, adapter: wrapped } = wrapOpen(inner);
  const ctx = await serve(t, wrapped);
  for (const bad of ["x", "..%2F..%2Fetc%2Fpasswd", `${MAIN}%2F..%2Fx`, "a".repeat(200)]) {
    const r = await ctx.get(`/api/past/${bad}`);
    assert.equal(r.status, 400, `GET ${bad}`);
  }
  for (const bad of ["x", "../../etc/passwd", 123, ["x"], {}, true, ""]) {
    const r = await ctx.post("/api/sessions", { resume: bad, cwd });
    assert.equal(r.status, 400, `POST ${JSON.stringify(bad)}`);
  }
  assert.equal(sdk2.calls.length, 0, "no bad id reached the SDK's readers");
  assert.equal(opens.length, 0);
});

// ---- the same guards as every other route -------------------------------------------------------

test("the past routes keep the Host, Origin, token and cross-site rules", async (t) => {
  const cwd = fs.realpathSync(tempRoot(t));
  const { sdk, adapter: inner } = claudeOver([{ sessionId: RESUME, cwd, rows: resumeFirstTurn }]);
  const { opens, adapter } = wrapOpen(inner);
  const ctx = await serve(t, adapter);
  const quiet = () => {
    assert.equal(sdk.calls.length, 0, "nothing was read");
    assert.equal(opens.length, 0, "nothing was opened");
  };

  for (const p of ["/api/past", `/api/past/${RESUME}`]) {
    assert.equal((await ctx.get(p, { "Sec-Fetch-Site": "cross-site" })).status, 403, `${p} cross-site`);
    assert.equal((await ctx.get(p, { "Sec-Fetch-Site": "same-site" })).status, 403, `${p} same-site`);
    assert.equal((await ctx.get(p, { Origin: "http://evil.example" })).status, 403, `${p} other origin`);
    assert.equal((await ctx.get(p, { Host: "evil.example" })).status, 403, `${p} other host`);
  }
  quiet();

  const body = { resume: RESUME };
  assert.equal((await ctx.post("/api/sessions", body, {})).status, 403, "no token, no origin");
  assert.equal((await ctx.post("/api/sessions", body, { Origin: ctx.srv.origin })).status, 403, "no token");
  assert.equal((await ctx.post("/api/sessions", body, { "X-Undivided-Token": ctx.auth["X-Undivided-Token"] })).status, 403, "no origin");
  assert.equal((await ctx.post("/api/sessions", body, { ...ctx.auth, Origin: "http://evil.example" })).status, 403, "other origin");
  assert.equal((await ctx.post("/api/sessions", body, { ...ctx.auth, "X-Undivided-Token": "nope" })).status, 403, "wrong token");
  assert.equal((await ctx.post("/api/sessions", body, { ...ctx.auth, Host: "evil.example" })).status, 403, "other host");
  assert.equal((await call(ctx.port, "PUT", `/api/past/${RESUME}`, { headers: ctx.auth })).status, 405);
  assert.equal((await call(ctx.port, "POST", `/api/past/${RESUME}`, { headers: ctx.auth, json: {} })).status, 404, "past is read only");
  quiet();

  assert.equal((await ctx.get("/api/past", { "Sec-Fetch-Site": "same-origin" })).status, 200);
  assert.equal((await ctx.get(`/api/past/${RESUME}`, { "Sec-Fetch-Site": "none" })).status, 200);
  assert.equal((await ctx.get("/api/past", { Origin: ctx.srv.origin })).status, 200);
});

test("an adapter that cannot list past sessions says so", async (t) => {
  const bare = {
    capabilities: async () => ({ modes: [], models: [] }),
    open: () => ({ events: createChannel(), sessionId: "x", send() {}, interrupt: async () => {}, answer() {}, setMode: async () => {}, setModel: async () => {}, close: async () => {} }),
  };
  const ctx = await serve(t, bare);
  assert.equal((await ctx.get("/api/past")).status, 501);
  assert.equal((await ctx.get(`/api/past/${MAIN}`)).status, 501);
  assert.equal((await ctx.post("/api/sessions", { resume: MAIN })).status, 501);
});

// ---- the fake adapter ---------------------------------------------------------------------------

test("the fake offers the same three over in-memory data", async (t) => {
  const fake = createFake({ delayMs: 5 });
  const list = await fake.listSessions();
  assert.ok(list.length >= 3);
  assert.deepEqual(Object.keys(list[0]).sort(), ["cwd", "sessionId", "startedIn", "title", "updatedAt"]);
  assert.ok(list.every((s) => isSessionId(s.sessionId) && typeof s.cwd === "string" && s.title && Number.isFinite(Date.parse(s.updatedAt))));
  assert.deepEqual(list.map((s) => s.updatedAt), [...list.map((s) => s.updatedAt)].sort().reverse(), "newest first");
  assert.ok(new Set(list.map((s) => s.cwd)).size >= 2, "two or more folders");
  assert.ok(list.some((s) => s.startedIn === "terminal") && list.some((s) => s.startedIn === "undivided"));

  // Every history reduces to a finished session of its own id; one has a subagent with its steps.
  let withAgent = 0;
  for (const s of list) {
    const events = await fake.history(s.sessionId);
    assert.ok(events.length > 0 && events.every((e) => e.sessionId === s.sessionId && "agentId" in e && "parentAgentId" in e && e.ts && e.kind));
    const state = await fold(events);
    assert.deepEqual([state.id, state.phase, state.turnOk, state.requests.length], [s.sessionId, "finished", true, 0], s.title);
    assert.ok(state.items.some((i) => i.type === "prompt") && state.items.some((i) => i.type === "reply"));
    if (state.agents.length) {
      withAgent++;
      const a = state.agents[0];
      assert.ok(a.prompt && a.task && a.status === "done" && a.result);
      assert.ok(state.items.some((i) => i.type === "step" && i.agentId === a.id));
    }
  }
  assert.ok(withAgent >= 1);
  await assert.rejects(() => fake.history("99999999-9999-4999-8999-999999999999"), /no such|not found/i);
  await assert.rejects(() => fake.history("../x"), /session id/i);
  assert.throws(() => fake.open({ cwd: "/x", resume: "../x" }), /session id/i);

  // Resumed, it keeps its id and says nothing until it is sent something.
  const s = fake.open({ cwd: list[0].cwd, resume: list[0].sessionId });
  assert.equal(s.sessionId, list[0].sessionId);
  const seen = [];
  (async () => { for await (const e of s.events) seen.push(e); })();
  await new Promise((r) => setTimeout(r, 40));
  assert.deepEqual(seen.map((e) => e.kind), ["session"]);
  await s.close();

  // And through the server, as the client will use it.
  const ctx = await serve(t, createFake({ delayMs: 5 }));
  const past = (await ctx.get("/api/past")).json;
  assert.deepEqual(past.map((p) => p.sessionId), list.map((p) => p.sessionId));
  const r = await ctx.post("/api/sessions", { resume: past[0].sessionId });
  assert.equal(r.status, 200, r.body);
  const w = await watch(ctx, r.json.id);
  t.after(() => w.close());
  await w.until((x) => x.state);
  assert.equal(w.state.id, past[0].sessionId);
  assert.ok(w.state.items.length >= 2, "it starts with the history");
  assert.equal((await ctx.post("/api/sessions", { resume: past[0].sessionId })).status, 409);
});
