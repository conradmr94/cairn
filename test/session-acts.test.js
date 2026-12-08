// PLAN-2026-12-07-2, E2: the session acts (rename, fork, rewind) through adapter, state and server.
//   T1 a session is renamed                          T2 a fork leaves the original alone
//   T3 a rewind says what it will change, then does it   T4 the routes refuse what they should
//   T5 session acts survive a reload
// Two rigs. The fake adapter (a spy around it records every call that reaches it) and the Claude adapter over E1's
// recordings (test/fixtures/claude-sessions/rename-fork and rewind): the replayed query plays the recorded stream, and
// an SDK double holds the recorded transcripts and answers rename and fork the way the SDK was seen to (docs/sdk-findings.md,
// fifth spike). Nothing here starts the SDK or a real Claude Code.
//
// A fork "at" a prompt holds everything before that prompt (the SDK's cut is inclusive, so cairn cuts at the message before it).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import { randomUUID } from "node:crypto";
import { createAdapter as createClaude } from "../src/adapter/claude.js";
import { createAdapter as createFake } from "../src/adapter/fake.js";
import { createMapper } from "../src/adapter/claude-map.js";
import { createReplayQuery, parseStream } from "../src/adapter/replay-query.js";
import { createChannel } from "../src/adapter/channel.js";
import { initialState, reduce } from "../src/session/state.js";
import { startSessionServer } from "../src/session/server.js";
import { createReplaySessions, readRows, makeRows } from "./replay-sessions.js";
import { tempRoot, waitFor } from "./helpers.js";

// ---- the recordings -----------------------------------------------------------------------------

const fixture = (dir, file) => new URL(`./fixtures/claude-sessions/${dir}/${file}`, import.meta.url);
const S1 = { id: "4a455426-b316-47b3-8ef2-c7da52193c52", rows: readRows(fixture("rename-fork", "s1.transcript.jsonl")), stream: parseStream(fs.readFileSync(fixture("rename-fork", "s1.stream.jsonl"), "utf8")) };
const S2 = { id: "803f95df-ac8b-47f2-a0dd-22a3efeb4c49", rows: readRows(fixture("rewind", "s2.transcript.jsonl")), stream: parseStream(fs.readFileSync(fixture("rewind", "s2.stream.jsonl"), "utf8")) };
const REWIND_CALLS = JSON.parse(fs.readFileSync(fixture("rewind", "calls.json"), "utf8")).p2a;
const FIXTURE_CWD = "/scratch/work";

// S1 has four prompts, S2 three that wrote files. The id of the message just before a prompt is what the SDK's cut takes.
const S1_PROMPTS = ["fc0de7cc-7351-4497-83b5-cc9e964546dd", "0cd820f2-4b03-4a5b-b4a7-0cc86207d21c", "13ecdef1-6a5c-4d54-a9b7-35cc3dd6aaa2", "8767603f-b296-4654-88a4-d543d0b4cda3"];
const S1_BEFORE_3 = "10597f55-a9dd-4fa1-bf42-57ac3963d0cc";
const S2_PROMPTS = ["a88138b1-ddb4-4c2b-8fcc-04e66db3ef2b", "64669f7c-745e-4f8e-8392-92dfa8636cb6", "8532615a-2701-4c78-9bec-23fe2e09b984"];
const S2_BEFORE_2 = "f19c7fb6-192a-46b7-aad4-bf2a73ef01d6";
const FORK_OF_S1_BEFORE_3 = JSON.parse(fs.readFileSync(fixture("rename-fork", "fork-end-of-turn-2.history.json"), "utf8"));

const textOfMessage = (m) => (typeof m.message?.content === "string" ? m.message.content : (m.message?.content ?? []).map((b) => b.text ?? b.name ?? b.type).join("|"));
const shapeOf = (messages) => messages.map((m) => `${m.type}:${textOfMessage(m)}`);

// ---- an SDK double ---------------------------------------------------------------------------------

/**
 * The SDK's session functions over transcripts in memory: the readers (test/replay-sessions.js), and the three that write,
 * which keep what the SDK was seen to do: a rename sets the title (a title is trimmed, an empty one is refused), a fork
 * copies the rows up to and including the message, with new uuids, as a new session titled "<title> (fork)".
 * `calls` lists every call, in order; `order` (shared with the replayed query) lists the acts only.
 */
function sdkDouble({ sessions, cwd, order = [] }) {
  const store = sessions.map((s) => ({ sessionId: s.id, cwd, rows: s.rows }));
  const calls = [];
  const note = (name, args) => calls.push({ name, args });
  const readers = () => createReplaySessions({ sessions: store });
  const find = (id) => store.find((s) => s.sessionId === id);
  const titleOf = (s) => s.customTitle ?? (readers().listSessions().then((l) => l.find((x) => x.sessionId === s.sessionId)?.summary));
  const double = {
    calls,
    order,
    acts: () => calls.filter((c) => c.name === "renameSession" || c.name === "forkSession"),
    forks: [],
    setTitle(id, title) {
      const s = find(id);
      if (!s) throw new Error(`Session ${id} not found in project directory for ${cwd}`);
      s.customTitle = title.trim();
    },
    async listSessions(...a) { note("listSessions", a); return readers().listSessions(...a); },
    async getSessionMessages(...a) { note("getSessionMessages", a); return readers().getSessionMessages(...a); },
    async listSubagents(...a) { note("listSubagents", a); return readers().listSubagents(...a); },
    async getSubagentMessages(...a) { note("getSubagentMessages", a); return readers().getSubagentMessages(...a); },
    async getSessionInfo(id, ...a) {
      note("getSessionInfo", [id, ...a]);
      return (await readers().listSessions()).find((x) => x.sessionId === id);
    },
    async renameSession(id, title, ...a) {
      note("renameSession", [id, title, ...a]);
      order.push("renameSession:static");
      if (typeof title !== "string" || !title.trim()) throw new Error("title must be non-empty");
      double.setTitle(id, title);
    },
    async forkSession(id, options = {}) {
      note("forkSession", [id, options]);
      order.push("forkSession");
      const s = find(id);
      if (!s) throw new Error(`Session ${id} not found in project directory for ${cwd}`);
      let rows = s.rows.filter((r) => r.uuid);
      if (options.upToMessageId !== undefined) {
        const at = rows.findIndex((r) => r.uuid === options.upToMessageId);
        if (at < 0) throw new Error(`Message ${options.upToMessageId} not found in session ${id}`);
        rows = rows.slice(0, at + 1);
      }
      const sessionId = randomUUID();
      const title = options.title ?? `${await titleOf(s)} (fork)`;
      const copy = rows.filter((r) => (r.type === "user" || r.type === "assistant") && r.isMeta !== true).map((r) => ({ ...r, uuid: randomUUID(), sessionId }));
      store.push({ sessionId, cwd: s.cwd, rows: copy, customTitle: title });
      double.forks.push({ from: id, to: sessionId, upToMessageId: options.upToMessageId ?? null });
      return { sessionId };
    },
  };
  return double;
}

/** What the replayed Claude Code answers a dry run with, per prompt id: the recorded results, with the recording's folder swapped for this run's. */
function recordedRewinds(cwd) {
  const swap = (r) => ({ ...r, filesChanged: r.filesChanged.map((f) => f.replace(FIXTURE_CWD, cwd)) });
  return { [S2_PROMPTS[0]]: swap(REWIND_CALLS.dryUa.r), [S2_PROMPTS[1]]: swap(REWIND_CALLS.dryUb.r), [S2_PROMPTS[2]]: swap(REWIND_CALLS.dryUc.r) };
}

// ---- a server over either adapter -------------------------------------------------------------------

function call(port, method, urlPath, { headers = {}, json } = {}) {
  return new Promise((resolve, reject) => {
    const data = json !== undefined ? JSON.stringify(json) : undefined;
    const h = { ...(json !== undefined ? { "Content-Type": "application/json" } : {}), ...headers };
    if (data !== undefined) h["Content-Length"] = Buffer.byteLength(data);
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

async function rigOver(t, adapter, extra) {
  const srv = await startSessionServer({ adapter, port: 0, host: "127.0.0.1" });
  t.after(() => srv.close());
  const origin = `http://127.0.0.1:${srv.port}`;
  const page = await call(srv.port, "GET", "/");
  const token = /<meta name="cairn-token" content="([^"]+)">/.exec(page.body)?.[1];
  assert.ok(token, "the served page carries the token");
  const auth = { "X-Cairn-Token": token, Origin: origin };
  const rig = {
    srv,
    port: srv.port,
    origin,
    token,
    auth,
    service: srv.service,
    post: (p, json, headers = auth) => call(srv.port, "POST", p, { headers, json }),
    get: (p, headers = auth) => call(srv.port, "GET", p, { headers }),
    live: (id) => srv.service.get(id),
    ...extra,
  };
  return rig;
}

/** The fake adapter behind a spy: every call that reaches it (and its sessions) is kept, in order. */
function spyFake(opts) {
  const inner = createFake({ delayMs: 1, ...opts });
  const calls = [];
  const sessions = [];
  const note = (name, args) => calls.push({ name, args });
  const adapter = {};
  for (const key of Object.keys(inner)) {
    adapter[key] = typeof inner[key] === "function" ? (...a) => (note(key, a), inner[key](...a)) : inner[key];
  }
  adapter.open = (o) => {
    note("open", [o]);
    const s = inner.open(o);
    sessions.push(s);
    return new Proxy(s, { get: (target, k) => (typeof target[k] === "function" ? (...a) => (note(k, a), target[k](...a)) : target[k]) });
  };
  const ACTS = new Set(["renameSession", "forkSession", "rename", "rewindFiles"]);
  return { adapter, calls, sessions, names: () => calls.map((c) => c.name), acts: () => calls.filter((c) => ACTS.has(c.name)) };
}

async function fakeRig(t, adapterOpts = {}) {
  const cwd = fs.realpathSync(tempRoot(t));
  const spy = spyFake(adapterOpts);
  const rig = await rigOver(t, spy.adapter, { cwd, spy });
  return rig;
}

/** The Claude adapter over the replayed query and the SDK double, in a folder that exists. */
async function recordedRig(t, { stream, sessions = [S1, S2], rewinds = true, queryOptions = {} } = {}) {
  const cwd = fs.realpathSync(tempRoot(t));
  const order = [];
  const double = sdkDouble({ sessions, cwd, order });
  const query = createReplayQuery({
    rows: stream ?? S1.stream,
    rewinds: rewinds ? recordedRewinds(cwd) : undefined,
    onRename: (title, id) => double.setTitle(id, title),
    trace: (entry) => order.push(entry),
    ...queryOptions,
  });
  const adapter = createClaude({ query, sessions: double, env: {} });
  const rig = await rigOver(t, adapter, { cwd, double, query, order });
  rig.queryLog = () => query.calls.map((c) => c.query.log);
  return rig;
}

/** Opens a recorded session in cairn (a resume of it: its state is the history's) and returns its id. */
async function openRecorded(rig, sessionId) {
  const r = await rig.post("/api/sessions", { resume: sessionId });
  assert.equal(r.status, 200, r.body);
  return r.json.id;
}

// ---- small helpers ----------------------------------------------------------------------------------

/** Sends a prompt through the session and waits for its turn to end, allowing whatever the fake asks to do. */
function turn(live, text) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no end of turn for ${JSON.stringify(text)}`)), 8000);
    let sub = null;
    sub = live.subscribe({
      onEvent: (e) => {
        if (e.kind === "request") live.answer(e.requestId, { allow: true });
        else if (e.kind === "turn_end" || e.kind === "turn_error") {
          clearTimeout(timer);
          sub?.unsubscribe();
          resolve(e);
        }
      },
    });
    live.send(text);
  });
}

const promptsOf = (state) => state.items.filter((i) => i.type === "prompt");
const idsOf = (state) => promptsOf(state).map((p) => p.promptId);
const kinds = (state, type) => state.items.filter((i) => i.type === type);

async function newFakeSession(rig, texts) {
  const r = await rig.post("/api/sessions", { cwd: rig.cwd });
  assert.equal(r.status, 200, r.body);
  const live = rig.live(r.json.id);
  for (const text of texts) await turn(live, text);
  return live;
}

/**
 * A state as a client compares it: what reading the history again cannot give is taken out, each named by the caller.
 * Never compared: model, mode, effort and account. A session that is opened (a resume included) announces its own settings and
 * learns its plan, and that is not what a reload reads, so they differ for a reason that has nothing to do with the acts.
 */
function without(state, { forkedFrom = false, rewound = false } = {}) {
  const copy = JSON.parse(JSON.stringify(state));
  for (const k of ["model", "mode", "effort", "account"]) delete copy[k];
  if (forkedFrom) delete copy.forkedFrom;
  if (rewound) copy.items = copy.items.filter((i) => i.type !== "rewound");
  return copy;
}

// ---- T1 -----------------------------------------------------------------------------------------

test("a session is renamed", async (t) => {
  await t.test("the title is cleaned and refused by cairn before the SDK is asked", async (t) => {
    const rig = await fakeRig(t);
    const live = await newFakeSession(rig, ["hello there"]);
    assert.equal(live.state.title, "hello there", "until it is renamed, the title is the first prompt");
    const before = rig.spy.calls.length;
    const events = [];
    const sub = live.subscribe({ onEvent: (e) => events.push(e) });
    t.after(() => sub.unsubscribe());

    const ok = await rig.post(`/api/sessions/${live.id}/title`, { title: "  My new title  " });
    assert.equal(ok.status, 200, ok.body);
    assert.deepEqual(ok.json, { title: "My new title" }, "trimmed, and the answer is the title as stored");
    assert.equal(live.state.title, "My new title");
    assert.ok(events.some((e) => e.kind === "title" && e.title === "My new title"), "subscribers are told");
    const list = await rig.get("/api/sessions");
    assert.equal(list.json.find((s) => s.id === live.id).title, "My new title", "the sessions list shows it");
    assert.deepEqual(rig.spy.calls.slice(before).filter((c) => c.name === "rename").map((c) => c.args), [["My new title"]], "a live session is renamed through its own session, once");
    assert.ok(!rig.spy.names().includes("renameSession"), "the static call is for sessions that are not live");

    // One character and 200 characters are the edges.
    assert.equal((await rig.post(`/api/sessions/${live.id}/title`, { title: "x" })).status, 200);
    assert.equal((await rig.post(`/api/sessions/${live.id}/title`, { title: "y".repeat(200) })).status, 200);

    const calls = rig.spy.calls.length;
    for (const title of ["", "   ", "\t \n", "z".repeat(201), "one line\nand another", "one line\r\nand another", "line separator", 42, null, undefined, ["a"]]) {
      const bad = await rig.post(`/api/sessions/${live.id}/title`, title === undefined ? {} : { title });
      assert.equal(bad.status, 400, `${JSON.stringify(title)} is refused`);
      assert.match(bad.json.error, /title/i, "in words");
    }
    assert.equal(rig.spy.calls.length, calls, "nothing reached the adapter for any of them");
    assert.equal(live.state.title, "y".repeat(200), "and the title did not change");
  });

  await t.test("a session that is not live is renamed by id, and the listing and its state show it", async (t) => {
    const rig = await fakeRig(t);
    const past = (await rig.get("/api/past")).json.find((p) => p.title === "Tidy the README");
    const r = await rig.post(`/api/past/${past.sessionId}/title`, { title: "Typos, tidied" });
    assert.equal(r.status, 200, r.body);
    assert.deepEqual(r.json, { title: "Typos, tidied" });
    assert.deepEqual(rig.spy.calls.filter((c) => c.name === "renameSession").map((c) => c.args), [[past.sessionId, "Typos, tidied"]]);
    assert.equal((await rig.get("/api/past")).json.find((p) => p.sessionId === past.sessionId).title, "Typos, tidied");
    assert.equal((await rig.get(`/api/past/${past.sessionId}`)).json.title, "Typos, tidied", "the state of the reloaded session says it too");

    assert.equal((await rig.post(`/api/past/${past.sessionId}/title`, { title: "" })).status, 400);
    assert.equal((await rig.post(`/api/past/${past.sessionId}/title`, { title: "a\nb" })).status, 400);
    assert.equal((await rig.post(`/api/past/${randomUUID()}/title`, { title: "x" })).status, 404, "an id nobody lists");
    assert.equal((await rig.post("/api/past/not-an-id/title", { title: "x" })).status, 400, "an id of the wrong shape");
    assert.equal(rig.spy.calls.filter((c) => c.name === "renameSession").length, 1, "only the good one reached the adapter");

    // A past session that cairn has open is renamed through the session cairn holds: another writer would lose it.
    const open = await rig.post("/api/sessions", { resume: past.sessionId });
    assert.equal(open.status, 200, open.body);
    const before = rig.spy.calls.length;
    const again = await rig.post(`/api/past/${past.sessionId}/title`, { title: "Open and renamed" });
    assert.equal(again.status, 200, again.body);
    assert.equal(rig.live(open.json.id).state.title, "Open and renamed");
    const used = rig.spy.calls.slice(before).map((c) => c.name);
    assert.ok(used.includes("rename") && !used.includes("renameSession"), `a live session is renamed through its own session (${used.join(", ")})`);
  });

  await t.test("with the Claude adapter: the query renames a live session, and the SDK's own words become the title", async (t) => {
    const rig = await recordedRig(t);
    const first = S1.stream.find((m) => m.type === "user" && m.isReplay === true).message.content;
    const id = (await rig.post("/api/sessions", { cwd: rig.cwd })).json.id;
    const live = rig.live(id);
    await turn(live, first);
    assert.equal(live.state.id, S1.id, "Claude Code named the session");

    const r = await rig.post(`/api/sessions/${id}/title`, { title: "Renamed through the query" });
    assert.equal(r.status, 200, r.body);
    assert.deepEqual(r.json, { title: "Renamed through the query" });
    await waitFor(() => live.state.title === "Renamed through the query");
    assert.deepEqual(rig.queryLog()[0].renameSession, [["Renamed through the query", S1.id]], "Query.renameSession(title, sessionId)");
    assert.deepEqual(rig.double.acts(), [], "the static function was not used for a live session");
    assert.equal((await rig.get("/api/sessions")).json.find((s) => s.id === id).title, "Renamed through the query");
    assert.equal((await rig.get(`/api/past/${S1.id}`)).json.title, "Renamed through the query", "stored: the listing has it as customTitle");

    // Refused before the SDK: no query call, no static call.
    for (const title of ["", "a\nb", "q".repeat(201)]) assert.equal((await rig.post(`/api/sessions/${id}/title`, { title })).status, 400);
    assert.equal(rig.queryLog()[0].renameSession.length, 1);
  });

  await t.test("the SDK can throw after the title was written: cairn reads the stored title and reports that", async (t) => {
    const rig = await recordedRig(t, { queryOptions: { renameThrows: true } });
    const id = (await rig.post("/api/sessions", { cwd: rig.cwd })).json.id;
    const live = rig.live(id);
    await turn(live, S1.stream.find((m) => m.type === "user" && m.isReplay === true).message.content);
    const r = await rig.post(`/api/sessions/${id}/title`, { title: "Stored although it threw" });
    assert.equal(r.status, 200, r.body);
    assert.deepEqual(r.json, { title: "Stored although it threw" });
    assert.equal(live.state.title, "Stored although it threw");
    assert.ok(rig.double.calls.some((c) => c.name === "getSessionInfo" && c.args[0] === S1.id), "the stored title was read back");
  });

  await t.test("a refusal by the SDK leaves the title as it was and says why", async (t) => {
    const rig = await recordedRig(t, { queryOptions: { renameRefuses: true } });
    const id = (await rig.post("/api/sessions", { cwd: rig.cwd })).json.id;
    const live = rig.live(id);
    await turn(live, S1.stream.find((m) => m.type === "user" && m.isReplay === true).message.content);
    const was = live.state.title;
    const r = await rig.post(`/api/sessions/${id}/title`, { title: "Never stored" });
    assert.equal(r.status, 502, r.body);
    assert.match(r.json.error, /could not rename/i);
    assert.equal(live.state.title, was);
  });

  await t.test("a past session is renamed by the static function, and the title survives the next listing", async (t) => {
    const rig = await recordedRig(t);
    const r = await rig.post(`/api/past/${S2.id}/title`, { title: "Files and rewinds" });
    assert.equal(r.status, 200, r.body);
    assert.deepEqual(r.json, { title: "Files and rewinds" });
    assert.deepEqual(rig.double.acts().map((c) => [c.name, c.args[0], c.args[1]]), [["renameSession", S2.id, "Files and rewinds"]]);
    assert.equal((await rig.get("/api/past")).json.find((p) => p.sessionId === S2.id).title, "Files and rewinds");
    assert.equal((await rig.get(`/api/past/${S2.id}`)).json.title, "Files and rewinds");
  });

  await t.test("the SDK's session_title_changed message is a title event, and a title event sets the title", () => {
    const rows = parseStream(fs.readFileSync(fixture("rename-fork", "rename-resumed-queryrename-typeerror.stream.jsonl"), "utf8"));
    const mapper = createMapper({ sessionId: S1.id });
    const events = rows.flatMap((m) => mapper.map(m));
    assert.deepEqual(events.filter((e) => e.kind === "title").map((e) => e.title), rows.filter((m) => m.subtype === "session_title_changed").map((m) => m.title));
    assert.ok(!events.some((e) => e.kind === "unknown"), "nothing in the recording is unrecognised any more");
    const state = events.reduce(reduce, initialState({ title: "first prompt" }));
    assert.equal(state.title, "Spike fork B via query", "the last one wins");
    assert.equal(reduce(initialState({ title: "kept" }), { kind: "title", title: "" }).title, "kept", "an empty title changes nothing");
  });
});

// ---- T2 -----------------------------------------------------------------------------------------

test("a fork leaves the original alone", async (t) => {
  await t.test("with the fake: a fork at the second prompt holds what came before it, the original is untouched", async (t) => {
    const rig = await fakeRig(t);
    const live = await newFakeSession(rig, ["first words", "second words", "third words"]);
    const [p1, p2, p3] = idsOf(live.state);
    assert.ok(p1 && p2 && p3 && new Set([p1, p2, p3]).size === 3, "each prompt item carries the id a fork or rewind needs");
    const sessionId = live.state.id;
    const historyBefore = await rig.spy.adapter.history(sessionId);
    const itemsBefore = JSON.stringify(live.state.items);
    const sends = rig.spy.names().filter((n) => n === "send").length;

    const r = await rig.post("/api/sessions", { fork: sessionId, at: p2 });
    assert.equal(r.status, 200, r.body);
    assert.notEqual(r.json.id, live.id);
    const fork = rig.live(r.json.id);
    assert.ok(fork, "a new live session opened");
    assert.notEqual(fork.state.id, sessionId);
    assert.deepEqual(promptsOf(fork.state).map((p) => p.text), ["first words"], "everything before the second prompt, and nothing of it after");
    assert.ok(kinds(fork.state, "reply").length >= 1, "with its reply");
    assert.ok(!idsOf(fork.state).includes(p1), "a fork's prompts have ids of their own");
    assert.deepEqual(fork.state.forkedFrom, { sessionId, at: p2 }, "live, the fork knows what it is a fork of");
    assert.match(fork.state.title, /fork/i);
    assert.equal(rig.spy.acts().filter((c) => c.name === "forkSession").length, 1);

    assert.deepEqual(await rig.spy.adapter.history(sessionId), historyBefore, "the original's history is as it was");
    assert.equal(JSON.stringify(live.state.items), itemsBefore, "and so is its state");
    assert.equal(live.ended, false, "it is still open");
    assert.equal(rig.spy.names().filter((n) => n === "send").length, sends, "cairn sent no prompt of its own, to either");
    assert.ok(!rig.spy.names().includes("answer"), "and answered nothing");

    // The original can go on, and the fork is not part of it.
    await turn(live, "fourth words");
    assert.deepEqual(promptsOf(fork.state).map((p) => p.text), ["first words"]);

    // No `at`: everything.
    const whole = await rig.post("/api/sessions", { fork: sessionId });
    assert.equal(whole.status, 200, whole.body);
    assert.deepEqual(promptsOf(rig.live(whole.json.id).state).map((p) => p.text), ["first words", "second words", "third words", "fourth words"]);
    assert.equal(rig.live(whole.json.id).state.forkedFrom.at, null);
  });

  await t.test("with the fake: what cannot be forked is refused in words, and nothing is forked", async (t) => {
    const rig = await fakeRig(t);
    const live = await newFakeSession(rig, ["one", "two"]);
    const [p1] = idsOf(live.state);
    const forks = () => rig.spy.calls.filter((c) => c.name === "forkSession").length;
    const first = await rig.post("/api/sessions", { fork: live.state.id, at: p1 });
    assert.equal(first.status, 400, first.body);
    assert.match(first.json.error, /first prompt/i, "there is nothing before the first prompt to fork at");
    assert.equal((await rig.post("/api/sessions", { fork: live.state.id, at: "no-such-prompt" })).status, 404);
    assert.equal((await rig.post("/api/sessions", { fork: live.state.id, at: 7 })).status, 400);
    assert.equal((await rig.post("/api/sessions", { fork: "not-an-id" })).status, 400);
    assert.equal((await rig.post("/api/sessions", { fork: randomUUID() })).status, 404);
    assert.equal(forks(), 0);
  });

  await t.test("with E1's recording: a fork at the third prompt is cut at the message before it, and the original is as it was", async (t) => {
    const rig = await recordedRig(t);
    const id = await openRecorded(rig, S1.id);
    const live = rig.live(id);
    assert.deepEqual(idsOf(live.state), S1_PROMPTS, "after a reload the prompt ids are the transcript's own uuids");
    const originalBefore = JSON.stringify(await rig.double.getSessionMessages(S1.id));
    rig.double.calls.length = 0;

    const r = await rig.post("/api/sessions", { fork: S1.id, at: S1_PROMPTS[2] });
    assert.equal(r.status, 200, r.body);
    assert.deepEqual(rig.double.acts().map((c) => [c.name, c.args[0], c.args[1]]), [["forkSession", S1.id, { upToMessageId: S1_BEFORE_3 }]], "the SDK's cut is inclusive: the last message of the second turn");
    const fork = rig.live(r.json.id);
    assert.equal(rig.double.forks[0].to, fork.state.id);
    assert.deepEqual(promptsOf(fork.state).map((p) => p.promptId).length, 2, "the first two prompts");
    assert.deepEqual(promptsOf(fork.state).map((p) => p.text), promptsOf(live.state).slice(0, 2).map((p) => p.text));
    const forkMessages = await rig.double.getSessionMessages(fork.state.id);
    // E1's fork of this session was continued with one more prompt afterwards: what the fork held when it was made is the start of it.
    assert.equal(forkMessages.length, 7, "the messages up to and including the one before prompt 3");
    assert.deepEqual(shapeOf(forkMessages), shapeOf(FORK_OF_S1_BEFORE_3).slice(0, 7), "the same messages as the fork E1 recorded at that point");
    assert.deepEqual(fork.state.forkedFrom, { sessionId: S1.id, at: S1_PROMPTS[2] });
    assert.equal(JSON.stringify(await rig.double.getSessionMessages(S1.id)), originalBefore, "the original's messages are as they were");
    assert.equal(live.ended, false, "and it is still open");
  });

  await t.test("with E1's recording: a session that is not open is forked by its id, and the first prompt is refused", async (t) => {
    const rig = await recordedRig(t);
    const r = await rig.post("/api/sessions", { fork: S2.id, at: S2_PROMPTS[1] });
    assert.equal(r.status, 200, r.body);
    assert.deepEqual(rig.double.acts().map((c) => [c.name, c.args[0], c.args[1]]), [["forkSession", S2.id, { upToMessageId: S2_BEFORE_2 }]]);
    assert.equal(promptsOf(rig.live(r.json.id).state).length, 1);

    const acts = rig.double.acts().length;
    const first = await rig.post("/api/sessions", { fork: S2.id, at: S2_PROMPTS[0] });
    assert.equal(first.status, 400, first.body);
    assert.match(first.json.error, /first prompt/i);
    const unknown = await rig.post("/api/sessions", { fork: S2.id, at: randomUUID() });
    assert.equal(unknown.status, 404, unknown.body);
    const notAPrompt = await rig.post("/api/sessions", { fork: S2.id, at: "7317d993-e6a6-4794-971e-e032fe00944b" });
    assert.equal(notAPrompt.status, 404, "an assistant message is not a prompt");
    assert.equal(rig.double.acts().length, acts, "none of them forked anything");
  });

  await t.test("the plan's own count: three prompts, a fork at the second, holds the first (everything before the second)", async (t) => {
    // The plan's draft said "the first two"; the cut is before the prompt, so the second prompt itself is not in the fork.
    const rig = await fakeRig(t);
    const live = await newFakeSession(rig, ["alpha", "beta", "gamma"]);
    const r = await rig.post("/api/sessions", { fork: live.state.id, at: idsOf(live.state)[1] });
    assert.deepEqual(promptsOf(rig.live(r.json.id).state).map((p) => p.text), ["alpha"]);
  });
});

// ---- T3 -----------------------------------------------------------------------------------------

/** The fake writes real files in the session's folder when it is made with { writeFiles: true } (scratch folders only). */
const onDisk = (cwd, name) => (fs.existsSync(`${cwd}/${name}`) ? fs.readFileSync(`${cwd}/${name}`, "utf8") : null);

async function threeWrites(rig) {
  // Three prompts, two files: a.txt written in the first and overwritten in the third, b.txt created in the second.
  const live = await newFakeSession(rig, ["write file=a.txt text=a1", "write file=b.txt text=b1", "write file=a.txt text=a2"]);
  assert.equal(onDisk(rig.cwd, "a.txt"), "a2");
  assert.equal(onDisk(rig.cwd, "b.txt"), "b1");
  return live;
}

test("a rewind says what it will change, then does it", async (t) => {
  await t.test("with the fake: the dry run names the files and changes nothing; the rewind restores them and marks the log", async (t) => {
    const rig = await fakeRig(t, { writeFiles: true });
    const live = await threeWrites(rig);
    const [, p2] = idsOf(live.state);
    const sends = rig.spy.names().filter((n) => n === "send").length;
    const itemsBefore = JSON.stringify(live.state.items);

    const dry = await rig.get(`/api/sessions/${live.id}/rewind?to=${p2}`);
    assert.equal(dry.status, 200, dry.body);
    assert.deepEqual(dry.json, { files: ["b.txt", "a.txt"], added: 1, removed: 2, conversation: true }, "paths relative to the folder; totals as the SDK counts them");
    assert.equal(onDisk(rig.cwd, "a.txt"), "a2", "the dry run changed no file");
    assert.equal(onDisk(rig.cwd, "b.txt"), "b1");
    assert.equal(JSON.stringify(live.state.items), itemsBefore, "or the log");
    assert.deepEqual(rig.spy.calls.filter((c) => c.name === "rewindFiles").map((c) => c.args), [[p2, { dryRun: true }]]);

    const events = [];
    const sub = live.subscribe({ onEvent: (e) => events.push(e) });
    t.after(() => sub.unsubscribe());
    const done = await rig.post(`/api/sessions/${live.id}/rewind`, { to: p2, files: true, conversation: false, expect: dry.json.files });
    assert.equal(done.status, 200, done.body);
    assert.deepEqual(done.json, { id: live.id }, "files only: the session to go on in is this one");
    assert.equal(onDisk(rig.cwd, "a.txt"), "a1", "as they were before the second prompt");
    assert.equal(onDisk(rig.cwd, "b.txt"), null);
    const marker = kinds(live.state, "rewound");
    assert.equal(marker.length, 1, "the log has the marker");
    assert.deepEqual({ to: marker[0].to, files: marker[0].files, added: marker[0].added, removed: marker[0].removed }, { to: p2, files: ["b.txt", "a.txt"], added: 1, removed: 2 });
    assert.ok(events.some((e) => e.kind === "rewound"), "subscribers are told");
    assert.deepEqual(idsOf(live.state).length, 3, "the conversation is as it was");

    const again = await rig.get(`/api/sessions/${live.id}/rewind?to=${p2}`);
    assert.deepEqual(again.json.files, [], "nothing is left to change");
    assert.equal(rig.spy.names().filter((n) => n === "send").length, sends, "cairn sent no prompt of its own");
  });

  await t.test("with the fake: files and conversation together restore first, then fork before the prompt; the original stays open", async (t) => {
    const rig = await fakeRig(t, { writeFiles: true });
    const live = await threeWrites(rig);
    const [, p2] = idsOf(live.state);
    const start = rig.spy.calls.length;
    const done = await rig.post(`/api/sessions/${live.id}/rewind`, { to: p2, files: true, conversation: true, expect: ["b.txt", "a.txt"] });
    assert.equal(done.status, 200, done.body);
    assert.notEqual(done.json.id, live.id, "conversation: the session to go on in is the new one");
    const fork = rig.live(done.json.id);
    assert.deepEqual(promptsOf(fork.state).map((p) => p.text), ["write file=a.txt text=a1"], "everything before the second prompt");
    assert.equal(fork.state.forkedFrom.at, p2);
    assert.equal(onDisk(rig.cwd, "a.txt"), "a1");
    assert.equal(onDisk(rig.cwd, "b.txt"), null);
    assert.equal(kinds(live.state, "rewound").length, 1, "the marker is in the original, where the files were restored");
    assert.equal(kinds(fork.state, "rewound").length, 0);
    assert.equal(live.ended, false);
    assert.equal(idsOf(live.state).length, 3, "and the original conversation is whole");
    const order = rig.spy.calls.slice(start).map((c) => (c.name === "rewindFiles" ? `rewindFiles:${c.args[1]?.dryRun ? "dry" : "real"}` : c.name)).filter((n) => /^(rewindFiles|forkSession|forkPoint)/.test(n));
    assert.deepEqual(order, ["forkPoint", "rewindFiles:dry", "rewindFiles:real", "rewindFiles:dry", "forkSession"], "checked it can fork, looked, restored, looked again at what is left, then forked");
  });

  await t.test("with the fake: a conversation-only rewind restores no file, and the first prompt cannot be rewound as a conversation", async (t) => {
    const rig = await fakeRig(t, { writeFiles: true });
    const live = await threeWrites(rig);
    const [p1, p2] = idsOf(live.state);
    const only = await rig.post(`/api/sessions/${live.id}/rewind`, { to: p2, files: false, conversation: true });
    assert.equal(only.status, 200, only.body);
    assert.notEqual(only.json.id, live.id);
    assert.equal(onDisk(rig.cwd, "a.txt"), "a2", "no file was touched");
    assert.equal(onDisk(rig.cwd, "b.txt"), "b1");
    assert.ok(!rig.spy.calls.some((c) => c.name === "rewindFiles"), "not even looked at");

    const probe = await rig.get(`/api/sessions/${live.id}/rewind?to=${p1}`);
    assert.equal(probe.status, 200, probe.body);
    assert.equal(probe.json.conversation, false, "the first prompt has nothing before it to go back to");
    const refused = await rig.post(`/api/sessions/${live.id}/rewind`, { to: p1, files: true, conversation: true, expect: ["a.txt", "b.txt"] });
    assert.equal(refused.status, 400, refused.body);
    assert.match(refused.json.error, /first prompt/i);
    assert.equal(onDisk(rig.cwd, "a.txt"), "a2", "the refusal came before any file was restored");
    assert.ok(!rig.spy.calls.some((c) => c.name === "rewindFiles" && !c.args[1]?.dryRun), "no real restore was made");
    const wholeFiles = await rig.post(`/api/sessions/${live.id}/rewind`, { to: p1, files: true, conversation: false, expect: ["a.txt", "b.txt"] });
    assert.equal(wholeFiles.status, 200, "the files can still go back to before the first prompt");
    assert.equal(onDisk(rig.cwd, "a.txt"), null);
  });

  await t.test("with the fake: a rewind the SDK says it cannot do is refused with the SDK's reason", async (t) => {
    const rig = await fakeRig(t, { writeFiles: true });
    const live = await threeWrites(rig);
    const [, p2] = idsOf(live.state);
    const made = await rig.post("/api/sessions", { fork: live.state.id, at: idsOf(live.state)[2] });
    const fork = rig.live(made.json.id);
    const inherited = idsOf(fork.state)[1];
    const dry = await rig.get(`/api/sessions/${fork.id}/rewind?to=${inherited}`);
    assert.equal(dry.status, 409, dry.body);
    assert.equal(dry.json.error, "No file checkpoint found for this message.", "a fork has no checkpoints of the prompts it inherited");
    const real = await rig.post(`/api/sessions/${fork.id}/rewind`, { to: inherited, files: true, conversation: false, expect: [] });
    assert.equal(real.status, 409, real.body);
    assert.equal(real.json.error, "No file checkpoint found for this message.");
    assert.equal(onDisk(rig.cwd, "b.txt"), "b1");
    void p2;
  });

  await t.test("with E1's recording: the dry run names the files as recorded, then the restore follows the recorded order", async (t) => {
    const rig = await recordedRig(t);
    const id = await openRecorded(rig, S2.id);
    const live = rig.live(id);
    const itemsBefore = JSON.stringify(live.state.items);

    const dry = await rig.get(`/api/sessions/${id}/rewind?to=${S2_PROMPTS[1]}`);
    assert.equal(dry.status, 200, dry.body);
    assert.deepEqual(dry.json, { files: ["a.txt", "b.txt", "notes.txt", "c.txt"], added: 2, removed: 4, conversation: true }, "the recorded dry run to the second prompt");
    assert.equal(JSON.stringify(live.state.items), itemsBefore);
    assert.equal(rig.queryLog().length, 1, "one query, made for the rewind (a resumed session has none until it is needed)");
    assert.equal(rig.queryLog()[0].rewindFiles.length, 1);
    assert.deepEqual(rig.queryLog()[0].rewindFiles[0], { id: S2_PROMPTS[1], options: { dryRun: true } });
    assert.equal(rig.queryLog()[0].sent.length, 0, "no prompt was sent");
    const options = rig.query.calls[0].options;
    assert.equal(options.enableFileCheckpointing, true, "every query cairn starts or resumes has file checkpointing on (decision D2a)");
    assert.equal(options.resume, S2.id);

    const done = await rig.post(`/api/sessions/${id}/rewind`, { to: S2_PROMPTS[1], files: true, conversation: false, expect: ["a.txt", "b.txt", "notes.txt", "c.txt"] });
    assert.equal(done.status, 200, done.body);
    assert.deepEqual(rig.queryLog()[0].rewindFiles.map((c) => c.options), [{ dryRun: true }, { dryRun: true }, {}, { dryRun: true }], "a fresh dry run, the real call, and one more dry run to see what is left");
    const marker = kinds(live.state, "rewound")[0];
    assert.deepEqual({ to: marker.to, files: marker.files, added: marker.added, removed: marker.removed }, { to: S2_PROMPTS[1], files: ["a.txt", "b.txt", "notes.txt", "c.txt"], added: 2, removed: 4 }, "what is shown is what the dry run said");
    assert.equal(rig.queryLog()[0].sent.length, 0, "still no prompt");
  });

  await t.test("with E1's recording: both, in the order restore, then fork at the message before the prompt", async (t) => {
    const rig = await recordedRig(t);
    const id = await openRecorded(rig, S2.id);
    const done = await rig.post(`/api/sessions/${id}/rewind`, { to: S2_PROMPTS[1], files: true, conversation: true, expect: ["a.txt", "b.txt", "notes.txt", "c.txt"] });
    assert.equal(done.status, 200, done.body);
    assert.deepEqual(rig.order, ["rewindFiles:dry", "rewindFiles:real", "rewindFiles:dry", "forkSession"]);
    assert.deepEqual(rig.double.acts().map((c) => c.args[1]), [{ upToMessageId: S2_BEFORE_2 }]);
    assert.notEqual(done.json.id, id);
    assert.equal(promptsOf(rig.live(done.json.id).state).length, 1);
    assert.equal(kinds(rig.live(id).state, "rewound").length, 1);
  });

  await t.test("with E1's recording: the first prompt cannot be rewound as a conversation, and nothing is restored first", async (t) => {
    const rig = await recordedRig(t);
    const id = await openRecorded(rig, S2.id);
    const probe = await rig.get(`/api/sessions/${id}/rewind?to=${S2_PROMPTS[0]}`);
    assert.equal(probe.status, 200, probe.body);
    assert.equal(probe.json.conversation, false);
    rig.order.length = 0;
    const refused = await rig.post(`/api/sessions/${id}/rewind`, { to: S2_PROMPTS[0], files: true, conversation: true, expect: [] });
    assert.equal(refused.status, 400, refused.body);
    assert.match(refused.json.error, /first prompt/i);
    assert.deepEqual(rig.order, [], "no restore, no fork");
  });

  await t.test("with E1's recording: an id the SDK has no checkpoint for is refused with its reason", async (t) => {
    // The fourth prompt of the transcript is one the recording has no dry run for: Claude Code answers canRewind: false.
    const rig = await recordedRig(t);
    const id = await openRecorded(rig, S2.id);
    const fourth = idsOf(rig.live(id).state)[3];
    assert.ok(fourth, "the transcript has more prompts than the recorded dry runs");
    const dry = await rig.get(`/api/sessions/${id}/rewind?to=${fourth}`);
    assert.equal(dry.status, 409, dry.body);
    assert.equal(dry.json.error, "No file checkpoint found for this message.");
    rig.order.length = 0;
    const real = await rig.post(`/api/sessions/${id}/rewind`, { to: fourth, files: true, conversation: true, expect: [] });
    assert.equal(real.status, 409, real.body);
    assert.deepEqual(rig.order.filter((n) => n !== "rewindFiles:dry"), [], "nothing was restored or forked");
  });
});

// ---- T4 -----------------------------------------------------------------------------------------

test("the routes refuse what they should", async (t) => {
  const rig = await fakeRig(t, { writeFiles: true });
  const live = await newFakeSession(rig, ["write file=a.txt text=a1", "write file=b.txt text=b1"]);
  const [, p2] = idsOf(live.state);
  const past = (await rig.get("/api/past")).json[0];
  const routes = (id = live.id, prompt = p2, pastId = past.sessionId) => [
    ["POST", `/api/sessions/${id}/title`, { title: "x" }],
    ["POST", `/api/past/${pastId}/title`, { title: "x" }],
    ["POST", "/api/sessions", { fork: live.state.id, at: prompt }],
    ["GET", `/api/sessions/${id}/rewind?to=${prompt}`],
    ["POST", `/api/sessions/${id}/rewind`, { to: prompt, files: true, conversation: true }],
  ];
  const send = (rig2, [method, path, json], headers) => call(rig2.port, method, path, { headers, json });
  const quiet = async (fn) => {
    const before = rig.spy.calls.length;
    await fn();
    assert.deepEqual(rig.spy.calls.slice(before), [], "nothing reached the adapter");
  };

  await t.test("the token, Origin and Host rules of every other route", async () => {
    for (const route of routes()) {
      await quiet(async () => {
        const label = `${route[0]} ${route[1]}`;
        const noToken = await send(rig, route, { Origin: rig.origin });
        assert.equal(noToken.status, 403, `${label}: no token`);
        const wrongToken = await send(rig, route, { Origin: rig.origin, "X-Cairn-Token": "x".repeat(43) });
        assert.equal(wrongToken.status, 403, `${label}: wrong token`);
        const foreign = await send(rig, route, { Origin: "http://evil.example", "X-Cairn-Token": rig.token });
        assert.equal(foreign.status, 403, `${label}: foreign Origin`);
        const badHost = await send(rig, route, { Origin: rig.origin, "X-Cairn-Token": rig.token, Host: "evil.example" });
        assert.equal(badHost.status, 403, `${label}: foreign Host`);
        if (route[0] === "POST") assert.equal((await send(rig, route, { "X-Cairn-Token": rig.token })).status, 403, `${label}: POST without an Origin`);
        else assert.equal((await send(rig, route, { ...rig.auth, "Sec-Fetch-Site": "cross-site" })).status, 403, `${label}: a cross-site GET`);
      });
    }
  });

  await t.test("an unknown session, an unknown prompt, a malformed body", async () => {
    await quiet(async () => {
      assert.equal((await rig.post("/api/sessions/no-such-session/title", { title: "x" })).status, 404);
      assert.equal((await rig.get(`/api/sessions/no-such-session/rewind?to=${p2}`)).status, 404);
      assert.equal((await rig.post("/api/sessions/no-such-session/rewind", { to: p2, files: true })).status, 404);
      assert.equal((await rig.get(`/api/sessions/${live.id}/rewind?to=not-a-prompt`)).status, 404, "an id that is not a prompt of this session");
      assert.equal((await rig.get(`/api/sessions/${live.id}/rewind`)).status, 400, "no prompt id");
      assert.equal((await rig.post(`/api/sessions/${live.id}/rewind`, { to: "not-a-prompt", files: true })).status, 404);
      assert.equal((await rig.post(`/api/sessions/${live.id}/rewind`, { files: true })).status, 400, "no prompt id");
      assert.equal((await rig.post(`/api/sessions/${live.id}/rewind`, { to: p2 })).status, 400, "neither files nor conversation");
      assert.equal((await rig.post(`/api/sessions/${live.id}/rewind`, { to: p2, files: false, conversation: false })).status, 400);
      assert.equal((await rig.post(`/api/sessions/${live.id}/rewind`, { to: p2, files: "yes" })).status, 400, "a flag must be true or false");
      assert.equal((await rig.post(`/api/sessions/${live.id}/rewind`, { to: p2, conversation: 1 })).status, 400);
      assert.equal((await rig.post(`/api/sessions/${live.id}/rewind`, { to: 5, files: true })).status, 400);
    });
    // The id of a prompt of a different session is not a prompt of this one.
    const other = await newFakeSession(rig, ["another session", "and more"]);
    const foreign = idsOf(other.state)[1];
    await quiet(async () => {
      assert.equal((await rig.get(`/api/sessions/${live.id}/rewind?to=${foreign}`)).status, 404);
      assert.equal((await rig.post("/api/sessions", { fork: live.state.id, at: foreign })).status, 404);
    });
    assert.equal(onDisk(rig.cwd, "b.txt"), "b1");
  });

  await t.test("a session in the middle of a turn is not rewound or forked; and the refusal sends it nothing", async () => {
    const busy = await newFakeSession(rig, ["one", "two"]);
    const ids = idsOf(busy.state);
    busy.send("a slow one, go slow");
    await waitFor(() => busy.state.phase === "working" && busy.state.items.at(-1)?.type === "prompt", { timeoutMs: 3000 });
    await quiet(async () => {
      for (const r of [
        await rig.get(`/api/sessions/${busy.id}/rewind?to=${ids[1]}`),
        await rig.post(`/api/sessions/${busy.id}/rewind`, { to: ids[1], files: true, conversation: false }),
        await rig.post(`/api/sessions/${busy.id}/rewind`, { to: ids[1], files: false, conversation: true }),
        await rig.post("/api/sessions", { fork: busy.state.id, at: ids[1] }),
      ]) {
        assert.equal(r.status, 409, r.body);
        assert.match(r.json.error, /turn|working|running/i, "in words");
      }
    });
    await waitFor(() => busy.state.phase === "finished", { timeoutMs: 8000 });
  });

  await t.test("a closed session is gone, and an ended one says so", async () => {
    const gone = await newFakeSession(rig, ["one", "two"]);
    const ids = idsOf(gone.state);
    const ended = await newFakeSession(rig, ["one", "two"]);
    const endedIds = idsOf(ended.state);
    await rig.post(`/api/sessions/${gone.id}/close`, {});
    await quiet(async () => {
      assert.equal((await rig.post(`/api/sessions/${gone.id}/title`, { title: "x" })).status, 404);
      assert.equal((await rig.get(`/api/sessions/${gone.id}/rewind?to=${ids[1]}`)).status, 404);
      assert.equal((await rig.post(`/api/sessions/${gone.id}/rewind`, { to: ids[1], files: true })).status, 404);
    });
    // The adapter ends a session's stream by itself: the session stays listed, and every act on it is refused.
    await rig.spy.sessions.at(-1).close();
    await waitFor(() => ended.ended);
    await quiet(async () => {
      for (const r of [
        await rig.post(`/api/sessions/${ended.id}/title`, { title: "x" }),
        await rig.get(`/api/sessions/${ended.id}/rewind?to=${endedIds[1]}`),
        await rig.post(`/api/sessions/${ended.id}/rewind`, { to: endedIds[1], files: true }),
      ]) {
        assert.equal(r.status, 409, r.body);
        assert.match(r.json.error, /ended/);
      }
    });
  });

  await t.test("at the cap, a fork is refused before anything is written", async (t) => {
    const tight = await (async () => {
      const cwd = fs.realpathSync(tempRoot(t));
      const spy = spyFake();
      const srv = await startSessionServer({ adapter: spy.adapter, port: 0, maxSessions: 1 });
      t.after(() => srv.close());
      const origin = `http://127.0.0.1:${srv.port}`;
      const page = await call(srv.port, "GET", "/");
      const token = /<meta name="cairn-token" content="([^"]+)">/.exec(page.body)[1];
      const auth = { "X-Cairn-Token": token, Origin: origin };
      return { spy, cwd, srv, post: (p, json) => call(srv.port, "POST", p, { headers: auth, json }) };
    })();
    const id = (await tight.post("/api/sessions", { cwd: tight.cwd })).json.id;
    const one = tight.srv.service.get(id);
    await turn(one, "first");
    await turn(one, "second");
    const r = await tight.post("/api/sessions", { fork: one.state.id, at: idsOf(one.state)[1] });
    assert.equal(r.status, 429, r.body);
    assert.ok(!tight.spy.calls.some((c) => c.name === "forkSession"), "no fork file was made that could not be opened");
  });

  await t.test("with E1's recording: the same refusals reach neither the query nor the SDK's writers", async (t) => {
    const rec = await recordedRig(t);
    const id = await openRecorded(rec, S2.id);
    const calls = rec.double.calls.length;
    const bad = [
      await rec.post(`/api/sessions/${id}/title`, { title: "" }),
      await rec.post(`/api/sessions/${id}/rewind`, { to: "7317d993-e6a6-4794-971e-e032fe00944b", files: true, conversation: true }),
      await rec.get(`/api/sessions/${id}/rewind?to=${randomUUID()}`),
      await rec.post("/api/sessions", { fork: S2.id, at: randomUUID() }),
      await call(rec.port, "POST", `/api/sessions/${id}/rewind`, { headers: { Origin: rec.origin }, json: { to: S2_PROMPTS[1], files: true } }),
      await call(rec.port, "GET", `/api/sessions/${id}/rewind?to=${S2_PROMPTS[1]}`, { headers: { Origin: rec.origin } }),
    ];
    assert.deepEqual(bad.map((r) => r.status), [400, 404, 404, 404, 403, 403]);
    assert.equal(rec.query.calls.length, 0, "no query was started");
    assert.deepEqual(rec.double.acts(), []);
    assert.equal(rec.double.calls.slice(calls).filter((c) => c.name !== "getSessionMessages" && c.name !== "listSessions").length, 0);
  });
});

// ---- T5 -----------------------------------------------------------------------------------------

test("session acts survive a reload", async (t) => {
  // What a reload from history does not hold (docs/sdk-findings.md, fifth spike, "What a reload shows"):
  //   1. a rewind of files leaves no trace in the transcript, so the `rewound` marker is gone;
  //   2. a fork's transcript does not say it is a fork, so `forkedFrom` is gone;
  //   3. a fork's prompts have new ids, so a prompt id held for the original names nothing in the fork.
  // Everything else is the same: a rename is stored (customTitle), a fork is a session with its earlier messages.
  await t.test("with E1's recording", async (t) => {
    const rig = await recordedRig(t);
    const id = await openRecorded(rig, S2.id);
    const live = rig.live(id);
    const reloaded = async (sessionId) => (await rig.get(`/api/past/${sessionId}`)).json;
    assert.deepEqual(without(live.state), without(await reloaded(S2.id)), "to start with, what is live is what history gives");

    // rename
    assert.equal((await rig.post(`/api/sessions/${id}/title`, { title: "Renamed, then reloaded" })).status, 200);
    await waitFor(() => live.state.title === "Renamed, then reloaded");
    assert.deepEqual(without(live.state), without(await reloaded(S2.id)), "a rename is the same live and after a reload");
    assert.equal((await reloaded(S2.id)).title, "Renamed, then reloaded");

    // rewind (files)
    const done = await rig.post(`/api/sessions/${id}/rewind`, { to: S2_PROMPTS[1], files: true, conversation: false, expect: ["a.txt", "b.txt", "notes.txt", "c.txt"] });
    assert.equal(done.status, 200, done.body);
    assert.equal(kinds(live.state, "rewound").length, 1);
    const afterReload = await reloaded(S2.id);
    assert.equal(kinds(afterReload, "rewound").length, 0, "1. the marker does not survive a reload");
    assert.deepEqual(without(live.state, { rewound: true }), without(afterReload), "and that is the only difference");

    // fork
    const forked = await rig.post("/api/sessions", { fork: S2.id, at: S2_PROMPTS[2] });
    assert.equal(forked.status, 200, forked.body);
    const fork = rig.live(forked.json.id);
    assert.deepEqual(fork.state.forkedFrom, { sessionId: S2.id, at: S2_PROMPTS[2] });
    const forkReloaded = await reloaded(fork.state.id);
    assert.equal(forkReloaded.forkedFrom, undefined, "2. a reload does not know the session is a fork");
    assert.deepEqual(without(fork.state, { forkedFrom: true }), without(forkReloaded), "and that is the only difference");
    assert.ok(idsOf(forkReloaded).length === 2 && idsOf(forkReloaded).every((p) => !S2_PROMPTS.includes(p)), "3. the fork's prompts have ids of their own");
    assert.deepEqual(idsOf(forkReloaded), idsOf(fork.state), "the ones the live fork gave out are the ones a reload gives");
    assert.match(forkReloaded.title, /\(fork\)$/, "the SDK titled it; the reload says so too");
    assert.equal(fork.state.title, forkReloaded.title);

    // the original, after the fork and the rewind: history is what it was
    assert.deepEqual(without(live.state, { rewound: true }), without(await reloaded(S2.id)));
  });

  await t.test("with the fake", async (t) => {
    const rig = await fakeRig(t, { writeFiles: true });
    const live = await threeWrites(rig);
    const sessionId = live.state.id;
    const reloaded = async (id) => (await rig.get(`/api/past/${id}`)).json;
    const [, p2] = idsOf(live.state);
    await rig.post(`/api/sessions/${live.id}/title`, { title: "Three writes" });
    await rig.post(`/api/sessions/${live.id}/rewind`, { to: p2, files: true, conversation: false, expect: ["b.txt", "a.txt"] });
    const forked = await rig.post("/api/sessions", { fork: sessionId, at: p2 });
    const fork = rig.live(forked.json.id);

    const original = await reloaded(sessionId);
    assert.equal(original.title, "Three writes", "a rename is stored");
    assert.deepEqual(idsOf(original), idsOf(live.state), "the prompt ids are the same after a reload");
    assert.equal(kinds(original, "rewound").length, 0, "1. the marker is gone");
    assert.equal(kinds(live.state, "rewound").length, 1);
    assert.deepEqual(original.items.map((i) => i.type), live.state.items.filter((i) => i.type !== "rewound").map((i) => i.type), "and the log is otherwise the same");
    const forkAfter = await reloaded(fork.state.id);
    assert.equal(forkAfter.forkedFrom, undefined, "2. a reload does not know it is a fork");
    assert.deepEqual(idsOf(forkAfter), idsOf(fork.state), "the ids the live fork gave are the ones a reload gives");
    assert.ok(!idsOf(forkAfter).some((p) => idsOf(live.state).includes(p)), "3. none of them is an id of the original");
  });
});

// ---- fix round 1 (PLAN-2026-12-07-2, E2) --------------------------------------------------------------
// What the review of the merged work found. A rewind restores what the user was shown; its answer is checked and reported;
// nothing is rewound while a background task or a subagent runs, or while another act is in flight; a fork is refused before
// anything is written; titles are plain text; and the smaller items.

/**
 * An adapter whose session says only what the test pushes, and whose rewindFiles is the test's: for what the fake cannot be made to do.
 * `stub.dry()` and `stub.real()` answer the two kinds of call (in the shape the Claude adapter's session gives); `stub.calls` lists them.
 */
function stubAdapter() {
  const stub = { sid: randomUUID(), channel: null, calls: [], forks: [], forked: new Map() };
  stub.dry = () => ({ canRewind: true, files: [], added: 0, removed: 0, skipped: 0 });
  stub.real = () => ({ canRewind: true, files: [], added: 0, removed: 0, skipped: 0 });
  stub.push = (kind, fields = {}) => stub.channel.push({ kind, sessionId: stub.sid, agentId: null, parentAgentId: null, ts: new Date().toISOString(), ...fields });
  stub.adapter = {
    capabilities: async () => ({ modes: ["default"], models: [], commands: [] }),
    listSessions: async () => [...stub.forked.values()].map((f) => ({ sessionId: f.sessionId, cwd: f.cwd, title: "a fork", updatedAt: new Date().toISOString(), startedIn: null })),
    history: async (id) => stub.forked.get(id)?.events ?? [],
    async forkPoint() { return { messageId: "m-before" }; },
    async forkSession(sessionId, options) {
      stub.forks.push([sessionId, options]);
      const made = { sessionId: randomUUID(), cwd: stub.cwd, events: [] };
      stub.forked.set(made.sessionId, made);
      return { sessionId: made.sessionId };
    },
    open() {
      const ch = createChannel();
      stub.channel = ch;
      return {
        events: ch,
        send() {},
        async interrupt() {},
        answer() {},
        async setMode() {},
        async setModel() {},
        async close() { ch.end(); },
        async rewindFiles(id, options = {}) {
          const dryRun = options.dryRun === true;
          stub.calls.push({ id, dryRun });
          return dryRun ? stub.dry(id) : stub.real(id);
        },
      };
    },
  };
  return stub;
}

/** A session over the stub, with three finished prompts p1, p2, p3 (ids as named). */
async function stubRig(t) {
  const cwd = fs.realpathSync(tempRoot(t));
  const stub = stubAdapter();
  stub.cwd = cwd;
  const rig = await rigOver(t, stub.adapter, { cwd, stub });
  const made = await rig.post("/api/sessions", { cwd });
  assert.equal(made.status, 200, made.body);
  const live = rig.live(made.json.id);
  stub.push("session", { cwd, mode: "default", model: "haiku" });
  for (const [i, text] of ["one", "two", "three"].entries()) {
    stub.push("prompt", { text, promptId: `p${i + 1}` });
    stub.push("turn_end", { ok: true });
  }
  await waitFor(() => live.state.phase === "finished" && live.state.items.filter((i) => i.type === "prompt").length === 3);
  rig.live1 = live;
  rig.rewindUrl = (to = "p2") => `/api/sessions/${live.id}/rewind?to=${to}`;
  rig.rewind = (body) => rig.post(`/api/sessions/${live.id}/rewind`, { to: "p2", files: true, conversation: false, ...body });
  return rig;
}

test("a rewind restores what the user was shown, and nothing else", async (t) => {
  await t.test("a file written after the preview is not restored: the client is told, with the new list, and asks again", async (t) => {
    const rig = await fakeRig(t, { writeFiles: true });
    const live = await threeWrites(rig);
    const [, p2] = idsOf(live.state);
    const shown = await rig.get(`/api/sessions/${live.id}/rewind?to=${p2}`);
    assert.deepEqual(shown.json.files, ["b.txt", "a.txt"]);
    await turn(live, "write file=c.txt text=c1"); // another turn writes a third file while the user reads the preview
    assert.equal(onDisk(rig.cwd, "c.txt"), "c1");

    const start = rig.spy.calls.length;
    const r = await rig.post(`/api/sessions/${live.id}/rewind`, { to: p2, files: true, conversation: false, expect: shown.json.files });
    assert.equal(r.status, 409, r.body);
    assert.match(r.json.error, /changed/i, "in words");
    assert.equal(r.json.changed, true);
    assert.deepEqual([...r.json.files].sort(), ["a.txt", "b.txt", "c.txt"], "the new list, for the client to ask again with");
    assert.equal(r.json.conversation, true);
    assert.equal(typeof r.json.added, "number");
    assert.equal(typeof r.json.removed, "number");
    assert.equal(onDisk(rig.cwd, "c.txt"), "c1", "nothing was restored");
    assert.equal(onDisk(rig.cwd, "a.txt"), "a2");
    assert.equal(onDisk(rig.cwd, "b.txt"), "b1");
    assert.ok(!rig.spy.calls.slice(start).some((c) => c.name === "rewindFiles" && !c.args[1]?.dryRun), "no real restore was made");
    assert.equal(kinds(live.state, "rewound").length, 0);

    const again = await rig.post(`/api/sessions/${live.id}/rewind`, { to: p2, files: true, conversation: false, expect: [...r.json.files].reverse() });
    assert.equal(again.status, 200, `the order of the list does not matter: ${again.body}`);
    assert.equal(onDisk(rig.cwd, "c.txt"), null);
    assert.equal(onDisk(rig.cwd, "a.txt"), "a1");
    assert.equal(onDisk(rig.cwd, "b.txt"), null);
  });

  await t.test("a list that names a file too few or too many is not what was shown", async (t) => {
    const rig = await fakeRig(t, { writeFiles: true });
    const live = await threeWrites(rig);
    const [, p2] = idsOf(live.state);
    for (const expect of [["b.txt"], ["b.txt", "a.txt", "c.txt"], [], ["b.txt", "a.txt", "a.txt"], ["/b.txt", "/a.txt"]]) {
      const r = await rig.post(`/api/sessions/${live.id}/rewind`, { to: p2, files: true, conversation: false, expect });
      assert.equal(r.status, 409, `${JSON.stringify(expect)}: ${r.body}`);
      assert.deepEqual([...r.json.files].sort(), ["a.txt", "b.txt"]);
    }
    assert.equal(onDisk(rig.cwd, "a.txt"), "a2");
    assert.equal(onDisk(rig.cwd, "b.txt"), "b1");
  });

  await t.test("files: true without a list of what was shown is a 400, and nothing reaches the adapter", async (t) => {
    const rig = await fakeRig(t, { writeFiles: true });
    const live = await threeWrites(rig);
    const [, p2] = idsOf(live.state);
    const start = rig.spy.calls.length;
    for (const body of [{}, { expect: null }, { expect: "b.txt" }, { expect: [1] }, { expect: [null] }, { expect: { 0: "b.txt" } }]) {
      const r = await rig.post(`/api/sessions/${live.id}/rewind`, { to: p2, files: true, conversation: false, ...body });
      assert.equal(r.status, 400, `${JSON.stringify(body)}: ${r.body}`);
      assert.match(r.json.error, /expect|shown|list/i);
    }
    assert.deepEqual(rig.spy.calls.slice(start), [], "nothing reached the adapter");
    assert.equal(onDisk(rig.cwd, "a.txt"), "a2");
    // The conversation alone has no files to confirm.
    const conv = await rig.post(`/api/sessions/${live.id}/rewind`, { to: p2, files: false, conversation: true });
    assert.equal(conv.status, 200, conv.body);
  });
});

test("the restore's answer is checked and reported", async (t) => {
  const SHOWN = ["a.txt", "b.txt"];
  const withFiles = (stub, cwd, names) => {
    stub.pending = names.map((n) => `${cwd}/${n}`);
    stub.dry = () => ({ canRewind: true, files: [...stub.pending], added: 1, removed: 2, skipped: 0 });
  };

  await t.test("a restore that skipped links says how many, in the answer and the marker", async (t) => {
    const rig = await stubRig(t);
    withFiles(rig.stub, rig.cwd, SHOWN);
    rig.stub.real = () => ((rig.stub.pending = []), { canRewind: true, files: [], added: 0, removed: 0, skipped: 2 });
    const r = await rig.rewind({ expect: SHOWN });
    assert.equal(r.status, 200, r.body);
    assert.equal(r.json.skipped, 2);
    assert.equal(r.json.left, undefined, "nothing is left");
    const marker = kinds(rig.live1.state, "rewound")[0];
    assert.equal(marker.skipped, 2);
    assert.match(marker.label, /2 links were skipped/);
    assert.deepEqual(marker.files, SHOWN);
  });

  await t.test("a restore that left files differing says so, and does not claim they were put back", async (t) => {
    const rig = await stubRig(t);
    withFiles(rig.stub, rig.cwd, SHOWN);
    rig.stub.real = () => ((rig.stub.pending = [`${rig.cwd}/b.txt`]), { canRewind: true, files: [], added: 0, removed: 0, skipped: 0 }); // a.txt went back, b.txt did not
    const r = await rig.rewind({ expect: SHOWN });
    assert.equal(r.status, 200, r.body);
    assert.deepEqual(r.json.left, ["b.txt"]);
    const marker = kinds(rig.live1.state, "rewound")[0];
    assert.deepEqual(marker.left, ["b.txt"]);
    assert.match(marker.label, /could not be put back/i);
    assert.deepEqual(rig.stub.calls.map((c) => c.dryRun), [true, false, true], "a dry run, the restore, and one more dry run to see");
  });

  await t.test("a clean restore says nothing extra", async (t) => {
    const rig = await stubRig(t);
    withFiles(rig.stub, rig.cwd, SHOWN);
    rig.stub.real = () => ((rig.stub.pending = []), { canRewind: true, files: [], added: 0, removed: 0, skipped: 0 });
    const r = await rig.rewind({ expect: SHOWN });
    assert.equal(r.status, 200, r.body);
    assert.equal(r.json.skipped, undefined);
    assert.equal(r.json.left, undefined);
    const marker = kinds(rig.live1.state, "rewound")[0];
    assert.equal(marker.skipped, undefined);
    assert.equal(marker.left, undefined);
    assert.equal(marker.failed, undefined);
    assert.match(marker.label, /put back/i);
  });

  await t.test("an SDK that throws partway leaves a marker saying so, and the error says the files may have changed", async (t) => {
    const rig = await stubRig(t);
    withFiles(rig.stub, rig.cwd, SHOWN);
    rig.stub.real = () => {
      throw new Error("disk full");
    };
    const r = await rig.rewind({ expect: SHOWN });
    assert.equal(r.status, 502, r.body);
    assert.match(r.json.error, /partway/i);
    assert.match(r.json.error, /may have changed/i);
    assert.match(r.json.error, /disk full/);
    const marker = kinds(rig.live1.state, "rewound");
    assert.equal(marker.length, 1, "the log says it, whatever else happens");
    assert.equal(marker[0].failed, true);
    assert.match(marker[0].label, /partway/i);
    assert.equal(rig.live1.ended, false);
  });
});

test("a rewind waits for a background task or a subagent, and for any other act", async (t) => {
  await t.test("a running background task is refused, for the preview and the restore, in the same words", async (t) => {
    const rig = await stubRig(t);
    rig.stub.push("background", { taskId: "bg-1", taskKind: "bash", label: "sleep 60", running: true, startedAt: new Date().toISOString() });
    await waitFor(() => rig.live1.state.background.some((b) => b.running));
    const preview = await rig.get(rig.rewindUrl());
    const restore = await rig.rewind({ expect: [] });
    for (const r of [preview, restore]) {
      assert.equal(r.status, 409, r.body);
      assert.match(r.json.error, /background task/i);
      assert.match(r.json.error, /sleep 60/, "naming what is running");
    }
    assert.equal(preview.json.error, restore.json.error, "the same words");
    assert.deepEqual(rig.stub.calls, [], "the SDK was not asked");
    rig.stub.push("background", { taskId: "bg-1", running: false });
    await waitFor(() => rig.live1.state.background.every((b) => !b.running));
    assert.equal((await rig.get(rig.rewindUrl())).status, 200, "once it has ended");
  });

  await t.test("a running subagent is refused, for the preview and the restore", async (t) => {
    const rig = await stubRig(t);
    rig.stub.push("spawn", { agentId: "ag-1", callId: "call-1", name: "Agent", detail: "look around" });
    await waitFor(() => rig.live1.state.agents.some((a) => a.status === "running"));
    const preview = await rig.get(rig.rewindUrl());
    const restore = await rig.rewind({ expect: [] });
    for (const r of [preview, restore]) {
      assert.equal(r.status, 409, r.body);
      assert.match(r.json.error, /subagent/i);
    }
    assert.equal(preview.json.error, restore.json.error);
    assert.deepEqual(rig.stub.calls, []);
    rig.stub.push("agent_end", { agentId: "ag-1", ok: true, result: "done" });
    await waitFor(() => rig.live1.state.agents.every((a) => a.status !== "running"));
    assert.equal((await rig.get(rig.rewindUrl())).status, 200);
  });

  await t.test("a preview is refused while a restore is in flight, and a restore while a preview is", async (t) => {
    const rig = await stubRig(t);
    rig.stub.pending = [`${rig.cwd}/a.txt`];
    let finish;
    rig.stub.dry = () => ({ canRewind: true, files: [...rig.stub.pending], added: 0, removed: 0, skipped: 0 });
    rig.stub.real = () => new Promise((resolve) => (finish = () => ((rig.stub.pending = []), resolve({ canRewind: true, files: [], added: 0, removed: 0, skipped: 0 }))));
    const restoring = rig.rewind({ expect: ["a.txt"] });
    await waitFor(() => rig.stub.calls.some((c) => !c.dryRun));
    const dryBefore = rig.stub.calls.filter((c) => c.dryRun).length;
    const preview = await rig.get(rig.rewindUrl());
    assert.equal(preview.status, 409, preview.body);
    assert.match(preview.json.error, /under way|already/i);
    assert.equal(rig.stub.calls.filter((c) => c.dryRun).length, dryBefore, "no dry run ran beside the restore");
    finish();
    assert.equal((await restoring).status, 200);

    // and the other way round
    rig.stub.pending = [`${rig.cwd}/a.txt`];
    let release;
    const slowDry = new Promise((resolve) => (release = resolve));
    rig.stub.dry = async () => (await slowDry, { canRewind: true, files: [...rig.stub.pending], added: 0, removed: 0, skipped: 0 });
    const calls = rig.stub.calls.length;
    const previewing = rig.get(rig.rewindUrl());
    await waitFor(() => rig.stub.calls.length > calls);
    const realBefore = rig.stub.calls.filter((c) => !c.dryRun).length;
    const blocked = await rig.rewind({ expect: ["a.txt"] });
    assert.equal(blocked.status, 409, blocked.body);
    assert.equal(rig.stub.calls.filter((c) => !c.dryRun).length, realBefore, "no restore ran beside the preview");
    release();
    assert.equal((await previewing).status, 200);
  });
});

test("a fork is refused before anything is written", async (t) => {
  await t.test("a mode cairn would not open is refused, for a live session and a past one", async (t) => {
    const rig = await fakeRig(t);
    const live = await newFakeSession(rig, ["one", "two"]);
    const past = (await rig.get("/api/past")).json.find((p) => p.liveId === null);
    const before = (await rig.get("/api/past")).json.length;
    const start = rig.spy.calls.length;
    for (const body of [
      { fork: live.state.id, at: idsOf(live.state)[1], mode: "bypassPermissions" },
      { fork: live.state.id, mode: "no-such-mode" },
      { fork: past.sessionId, mode: "bypassPermissions" },
      { fork: past.sessionId, mode: "no-such-mode" },
    ]) {
      const r = await rig.post("/api/sessions", body);
      assert.equal(r.status, 400, `${JSON.stringify(body)}: ${r.body}`);
      assert.match(r.json.error, /mode/i);
    }
    assert.ok(!rig.spy.calls.slice(start).some((c) => c.name === "forkSession"), "no fork file was written");
    assert.equal((await rig.get("/api/past")).json.length, before, "and none is listed");
  });

  await t.test("two forks for the last slot: the loser is refused before it writes", async (t) => {
    const cwd = fs.realpathSync(tempRoot(t));
    const spy = spyFake();
    const srv = await startSessionServer({ adapter: spy.adapter, port: 0, maxSessions: 1 });
    t.after(() => srv.close());
    const list = await spy.adapter.listSessions();
    assert.ok(list.length >= 2, "the fake has past sessions");
    // Both are asked in the same tick, so both see the one free slot unless the first has claimed it.
    const [a, b] = await Promise.allSettled(list.slice(0, 2).map((p) => srv.service.fork(p.sessionId, { cwd })));
    assert.deepEqual([a.status, b.status].sort(), ["fulfilled", "rejected"], `${a.reason} ${b.reason}`);
    assert.equal([a, b].find((r) => r.status === "rejected").reason.name, "TooManySessions");
    assert.equal(spy.calls.filter((c) => c.name === "forkSession").length, 1, "the loser wrote nothing");
  });
});

test("a title is plain text", async (t) => {
  const BAD = [
    ["an escape", "a\u001bb"],
    ["a delete", "a\u007fb"],
    ["a C1 control", "a\u0085b"],
    ["a control sequence introducer", "a\u009bb"],
    ["a tab", "a\tb"],
    ["a bell", "a\u0007b"],
    ["a right-to-left override", "a‮b"],
    ["a left-to-right embedding", "a‪b"],
    ["an isolate", "a⁦b"],
    ["a pop isolate", "a⁩b"],
    ["a lone high surrogate", "a\ud800b"],
    ["a lone low surrogate", "a\udc00b"],
    ["only a zero-width space", "​"],
    ["only zero-width and format characters", " ​‍﻿⁠ "],
    ["only a soft hyphen", "­"],
  ];
  const GOOD = ["naive cafe, 日本語", "a title with an emoji 🙂", "family 👩‍👩‍👧 outing", "dashes — are fine"];

  await t.test("what is not plain text is refused over the route, and nothing reaches the adapter", async (t) => {
    const rig = await fakeRig(t);
    const live = await newFakeSession(rig, ["hello there"]);
    const pastId = (await rig.get("/api/past")).json.find((p) => p.liveId === null).sessionId;
    const start = rig.spy.calls.length;
    for (const [what, title] of BAD) {
      const r = await rig.post(`/api/sessions/${live.id}/title`, { title });
      assert.equal(r.status, 400, `${what}: ${r.body}`);
      const p = await rig.post(`/api/past/${pastId}/title`, { title });
      assert.equal(p.status, 400, `${what} (past): ${p.body}`);
    }
    assert.ok(!rig.spy.calls.slice(start).some((c) => c.name === "rename" || c.name === "renameSession"), "the SDK was not asked");
    assert.equal(live.state.title, "hello there");
    for (const title of GOOD) {
      const r = await rig.post(`/api/sessions/${live.id}/title`, { title });
      assert.equal(r.status, 200, `${JSON.stringify(title)}: ${r.body}`);
      assert.equal(r.json.title, title);
    }
  });

  await t.test("a title given to a fork is checked the same way, by both adapters", async (t) => {
    const rig = await fakeRig(t);
    const live = await newFakeSession(rig, ["hello", "again"]);
    const pastBefore = (await rig.spy.adapter.listSessions()).length;
    for (const [what, title] of BAD) {
      await assert.rejects(rig.spy.adapter.forkSession(live.state.id, { title }), { name: "BadTitle" }, `the fake: ${what}`);
    }
    assert.equal((await rig.spy.adapter.listSessions()).length, pastBefore, "no fork was made");

    const double = sdkDouble({ sessions: [S1], cwd: "/scratch/work" });
    const adapter = createClaude({ query: createReplayQuery({ rows: S1.stream }), sessions: double, env: {} });
    for (const [what, title] of BAD) {
      await assert.rejects(adapter.forkSession(S1.id, { title }), { name: "BadTitle" }, `Claude: ${what}`);
    }
    assert.deepEqual(double.acts(), [], "the SDK was not asked");
    await adapter.forkSession(S1.id, { title: "  A good title  " });
    assert.deepEqual(double.acts().map((c) => c.args[1].title), ["A good title"], "trimmed, as a rename is");
  });
});

test("the smaller things the review found", async (t) => {
  await t.test("prompts from before a /clear are not offered to a fork or a rewind", async (t) => {
    const rig = await fakeRig(t, { writeFiles: true });
    const live = await newFakeSession(rig, ["write file=a.txt text=a1", "write file=b.txt text=b1"]);
    const old = idsOf(live.state);
    await turn(live, "/clear");
    await turn(live, "write file=c.txt text=c1");
    const fresh = promptsOf(live.state).filter((p) => p.promptId && !old.includes(p.promptId) && p.text !== "/clear");
    assert.equal(fresh.length, 1, "one prompt of the new conversation");
    const start = rig.spy.calls.length;
    for (const to of old) {
      assert.equal((await rig.get(`/api/sessions/${live.id}/rewind?to=${to}`)).status, 404, "a rewind");
      assert.equal((await rig.post(`/api/sessions/${live.id}/rewind`, { to, files: false, conversation: true })).status, 404, "a rewind of the conversation");
      assert.equal((await rig.post("/api/sessions", { fork: live.state.id, at: to })).status, 404, "a fork");
    }
    assert.deepEqual(rig.spy.calls.slice(start), [], "nothing reached the adapter");
    const ok = await rig.get(`/api/sessions/${live.id}/rewind?to=${fresh[0].promptId}`);
    assert.equal(ok.status, 200, ok.body);
    assert.equal(ok.json.conversation, false, "and the first prompt of the new conversation is its first");
  });

  await t.test("a fork of a past session at a row that is not a prompt the user typed is refused", async (t) => {
    const sid = randomUUID();
    const rows = makeRows({ sessionId: sid, turns: [{ prompt: "one", reply: "r1" }, { prompt: "two", reply: "r2" }, { prompt: "three", reply: "r3" }] });
    const user = (uuid, content) => ({ parentUuid: null, isSidechain: false, type: "user", message: { role: "user", content }, uuid, timestamp: "2026-12-07T02:00:00.000Z", cwd: "/scratch/work", sessionId: sid });
    rows.splice(5, 0, user("row-interrupted", [{ type: "text", text: "[Request interrupted by user]" }]));
    rows.splice(6, 0, user("row-notice", "<task-notification>\n<task-id>t1</task-id>\n</task-notification>"));
    const real = rows.filter((r) => r.type === "user" && typeof r.message.content === "string" && !r.uuid.startsWith("row-")).map((r) => r.uuid);
    assert.equal(real.length, 3);
    const double = sdkDouble({ sessions: [{ id: sid, rows }], cwd: "/scratch/work" });
    const adapter = createClaude({ query: createReplayQuery({ rows: S1.stream }), sessions: double, env: {} });
    for (const uuid of ["row-interrupted", "row-notice"]) {
      await assert.rejects(adapter.forkPoint(sid, uuid), { code: "no_such_prompt" }, uuid);
    }
    assert.ok((await adapter.forkPoint(sid, real[1])).messageId, "a prompt the user typed is fine");
    assert.deepEqual(double.acts(), []);
  });

  await t.test("a preview and a marker carry at most 200 files, say how many more, and mark the ones outside the folder", async (t) => {
    const rig = await stubRig(t);
    const names = Array.from({ length: 250 }, (_, i) => `${rig.cwd}/f${String(i).padStart(3, "0")}.txt`);
    rig.stub.pending = ["/elsewhere/outside.txt", ...names];
    rig.stub.dry = () => ({ canRewind: true, files: [...rig.stub.pending], added: 5, removed: 6, skipped: 0 });
    rig.stub.real = () => ((rig.stub.pending = []), { canRewind: true, files: [], added: 0, removed: 0, skipped: 0 });
    const shown = await rig.get(rig.rewindUrl());
    assert.equal(shown.status, 200, shown.body);
    assert.equal(shown.json.files.length, 200);
    assert.equal(shown.json.more, 51, "251 files in all");
    assert.deepEqual(shown.json.outside, ["/elsewhere/outside.txt"], "the ones that are not in the session's folder");
    assert.ok(shown.json.files.includes("/elsewhere/outside.txt") && shown.json.files.includes("f000.txt"), "inside the folder, relative; outside, as given");
    assert.equal(shown.json.added, 5, "the totals are Claude Code's, not ours");

    const r = await rig.rewind({ expect: shown.json.files, more: shown.json.more });
    assert.equal(r.status, 200, r.body);
    const marker = kinds(rig.live1.state, "rewound")[0];
    assert.equal(marker.files.length, 200);
    assert.equal(marker.more, 51);
    assert.deepEqual(marker.outside, ["/elsewhere/outside.txt"]);
  });

  await t.test("a list that was cut is not confirmed by a list that forgets it was", async (t) => {
    const rig = await stubRig(t);
    rig.stub.pending = Array.from({ length: 250 }, (_, i) => `${rig.cwd}/f${String(i).padStart(3, "0")}.txt`);
    rig.stub.dry = () => ({ canRewind: true, files: [...rig.stub.pending], added: 0, removed: 0, skipped: 0 });
    const shown = await rig.get(rig.rewindUrl());
    const r = await rig.rewind({ expect: shown.json.files }); // `more` left out
    assert.equal(r.status, 409, r.body);
    assert.equal(r.json.more, 50);
    assert.ok(!rig.stub.calls.some((c) => !c.dryRun), "nothing was restored");
  });
});
