// Watching a session another process runs, and the diff of the folder it works in.
//   T6 a watched session follows its transcript        T7 a watched session cannot be driven
//   T8 changes are listed per file                     T9 a file's diff stays inside the folder
//   T10 no git, no diff
// plus the warning before a resume of a session another process holds (E1: a second writer silently loses a turn).
//
// Rigs: the fake adapter behind a spy (a call that reaches it is recorded), and the Claude adapter over an SDK double that
// holds E1's recording of a watched session (test/fixtures/claude-sessions/watch) and returns it a piece at a time, as
// getSessionMessages did while another process wrote. Nothing here starts the SDK or a real Claude Code, and nothing reads
// ~/.claude: the Claude adapter is given a registry folder of its own. Every git repository is built in an OS temp folder
// and removed.
//
// What the fake does for these tests (src/adapter/fake.js, "Watching"): createAdapter({ held: { [sessionId]: "busy" } }) or
// adapter.hold(id, status) marks a session as held by another process (status "busy", "waiting" or "idle"), adapter.release(id)
// unmarks it, adapter.writeElsewhere(id, events) appends events to that session's transcript as another process would,
// adapter.branchElsewhere(id, keep, events) keeps the first `keep` events and appends others (a second writer's branch),
// adapter.forgetRegistry() makes it answer "not known". Without any of these the fake says "not known" for every session.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { randomUUID } from "node:crypto";
import { execFile, execFileSync } from "node:child_process";
import { createAdapter as createFake } from "../src/adapter/fake.js";
import { createAdapter as createClaude } from "../src/adapter/claude.js";
import { initialState, reduce } from "../src/session/state.js";
import { createSessionService } from "../src/session/service.js";
import { startSessionServer } from "../src/session/server.js";
import { createChanges } from "../src/session/changes.js";
import { tempRoot, waitFor, sleep } from "./helpers.js";

// ---- the fake's past sessions and the recording ---------------------------------------------------------

const PAST_A = "f0000000-0000-4000-8000-000000000001"; // "Tidy the README": two prompts
const PAST_B = "f0000000-0000-4000-8000-000000000002"; // "Count the files": one prompt and a subagent
const PAST_C = "f0000000-0000-4000-8000-000000000003"; // "Explain the build script"

const WATCH = JSON.parse(fs.readFileSync(new URL("./fixtures/claude-sessions/watch/w.history.json", import.meta.url), "utf8"));
const WATCH_ROWS = fs.readFileSync(new URL("./fixtures/claude-sessions/watch/w.transcript.jsonl", import.meta.url), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
const WID = "f5c8eab0-b289-4ac2-b2be-0b1645fea2c0"; // the recorded session
const SECOND_WRITER = ["bf9a44a1-12ab-4fad-99e2-33d01e837071", "0adb3185"]; // the rows B (the second writer) added: a branch of the same chain
const NOW = Date.parse("2026-12-20T00:00:00Z"); // far after the recording, so its age never says "held"

// ---- small helpers ------------------------------------------------------------------------------------------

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

async function rigOver(t, adapter, serverOpts = {}, extra = {}) {
  const srv = await startSessionServer({ adapter, port: 0, host: "127.0.0.1", ...serverOpts });
  t.after(() => srv.close());
  const origin = `http://127.0.0.1:${srv.port}`;
  const page = await call(srv.port, "GET", "/");
  const token = /<meta name="undivided-token" content="([^"]+)">/.exec(page.body)?.[1];
  assert.ok(token, "the served page carries the token");
  const auth = { "X-Undivided-Token": token, Origin: origin };
  return {
    srv,
    port: srv.port,
    origin,
    token,
    auth,
    service: srv.service,
    post: (p, json, headers = auth) => call(srv.port, "POST", p, { headers, json }),
    get: (p, headers = auth) => call(srv.port, "GET", p, { headers }),
    ...extra,
  };
}

/** The adapter behind a spy: every call that reaches it (and its sessions) is recorded, in order. The raw adapter stays at `inner`. */
function spied(inner) {
  const calls = [];
  const note = (name, args) => calls.push({ name, args });
  const adapter = {};
  for (const key of Object.keys(inner)) adapter[key] = typeof inner[key] === "function" ? (...a) => (note(key, a), inner[key](...a)) : inner[key];
  adapter.open = (o) => {
    note("open", [o]);
    const s = inner.open(o);
    return new Proxy(s, { get: (target, k) => (typeof target[k] === "function" ? (...a) => (note(k, a), target[k](...a)) : target[k]) });
  };
  return { adapter, calls, names: () => calls.map((c) => c.name), since: (n) => calls.slice(n).map((c) => c.name) };
}

/** What a reader of the stream sees: frames { id, event, data }. */
async function openStream(rig, urlPath, headers = rig.auth) {
  const frames = [];
  let buf = "";
  let req;
  const res = await new Promise((resolve, reject) => {
    req = http.get({ host: "127.0.0.1", port: rig.port, path: urlPath, headers }, resolve);
    req.on("error", reject);
  });
  const out = { status: res.statusCode, frames, json: null, close: () => req.destroy() };
  res.setEncoding("utf8");
  res.on("error", () => {});
  res.on("data", (d) => {
    buf += d;
    for (let i = buf.indexOf("\n\n"); i >= 0; i = buf.indexOf("\n\n")) {
      const raw = buf.slice(0, i);
      buf = buf.slice(i + 2);
      const f = { id: null, event: "message", data: null };
      for (const line of raw.split("\n")) {
        if (line.startsWith("id: ")) f.id = Number(line.slice(4));
        else if (line.startsWith("event: ")) f.event = line.slice(7);
        else if (line.startsWith("data: ")) f.data = JSON.parse(line.slice(6));
      }
      if (f.data !== null) frames.push(f);
    }
  });
  if (res.statusCode !== 200) {
    const text = await new Promise((resolve) => {
      let s = "";
      res.on("data", (d) => (s += d));
      res.on("end", () => resolve(s));
    });
    try { out.json = JSON.parse(text); } catch { /* not JSON */ }
  }
  return out;
}
const eventsOf = (frames, ...skip) => frames.filter((f) => f.event === "event" && !skip.includes(f.data.kind)).map((f) => f.data);
const kindsOf = (frames) => eventsOf(frames, "held").map((e) => e.kind);
const promptsOf = (state) => state.items.filter((i) => i.type === "prompt");
const textsOf = (state) => state.items.filter((i) => i.type === "reply").map((i) => i.text);
const WATCH_FIELDS = ["watching", "watchNote", "heldElsewhere", "heldStatus"];
const bare = (state) => {
  const copy = JSON.parse(JSON.stringify(state));
  for (const k of WATCH_FIELDS) delete copy[k];
  return copy;
};

/** A fake adapter with a spy, a server over it, and a folder of its own for the sessions it opens. */
async function fakeRig(t, { adapter: adapterOpts = {}, server = {} } = {}) {
  const cwd = fs.realpathSync(tempRoot(t));
  const inner = createFake({ delayMs: 1, ...adapterOpts });
  const spy = spied(inner);
  const rig = await rigOver(t, spy.adapter, { watch: { pollMs: 15, maxPollMs: 60 }, ...server }, { cwd, inner, spy });
  return rig;
}

const ARRIVING = [
  { kind: "prompt", text: "Now add a table of contents." },
  { kind: "text", text: "Adding one." },
  { kind: "tool", callId: "w-1", name: "Edit", input: { file_path: "README.md" }, detail: "README.md" },
  { kind: "tool_result", callId: "w-1", ok: true, result: "The file has been updated." },
  { kind: "text", text: "The table of contents is in." },
  { kind: "turn_end", ok: true },
];

// ---- T6 -----------------------------------------------------------------------------------------------------

test("a watched session follows its transcript", async (t) => {
  await t.test("rows another writer appends arrive in order, once each, over the stream", async (t) => {
    const rig = await fakeRig(t, { adapter: { held: { [PAST_A]: "idle" } } });
    const stream = await openStream(rig, `/api/past/${PAST_A}/stream`);
    t.after(() => stream.close());
    assert.equal(stream.status, 200);
    await waitFor(() => stream.frames.length >= 1);
    const first = stream.frames[0];
    assert.equal(first.event, "state", "the first frame is the whole state");
    assert.equal(first.data.watching, true, "the state says it is being watched");
    assert.equal(first.data.id, PAST_A);
    assert.equal(first.data.heldElsewhere, true);
    assert.equal(first.data.heldStatus, "idle");
    assert.match(first.data.watchNote, /cannot be driven|can't be driven/i, "and says in words that it cannot be driven from here");
    assert.deepEqual(promptsOf(first.data).map((p) => p.text), ["Tidy the README: fix any typos.", "Thanks. Which ones?"]);

    // The other process writes, a few rows at a time.
    rig.inner.writeElsewhere(PAST_A, ARRIVING.slice(0, 2));
    await waitFor(() => kindsOf(stream.frames).length >= 2);
    rig.inner.writeElsewhere(PAST_A, ARRIVING.slice(2));
    await waitFor(() => kindsOf(stream.frames).length >= 4);
    await sleep(150); // a few more polls: nothing is shown twice
    assert.equal(kindsOf(stream.frames).length, 6);
    rig.inner.hold(PAST_A, "busy");
    await waitFor(() => stream.frames.some((f) => f.event === "event" && f.data.kind === "held" && f.data.heldStatus === "busy"));

    const arrived = eventsOf(stream.frames, "held");
    assert.deepEqual(arrived.map((e) => e.kind), ["prompt", "text", "tool", "tool_result", "text", "turn_end"], "in the order they were written");
    assert.deepEqual(arrived.filter((e) => e.kind === "prompt").map((e) => e.text), ["Now add a table of contents."], "once each");
    const ids = stream.frames.slice(1).map((f) => f.id);
    assert.deepEqual(ids, ids.map((_, i) => ids[0] + i), "frame ids count the events, one after the other");
    assert.equal(ids[0], first.id + 1, "the first event is the one right after the state");
    assert.ok(stream.frames.every((f) => f.event !== "state" || f === first), "no second state: the list only grew");

    // What the page folds is what the server holds.
    const folded = stream.frames.slice(1).reduce((s, f) => (f.event === "event" ? reduce(s, f.data) : s), first.data);
    const watch = rig.service.watched();
    assert.deepEqual(watch.map((w) => w.sessionId), [PAST_A]);
    assert.equal(folded.heldStatus, "busy", "the registry's word moved with it");
    assert.deepEqual(promptsOf(folded).map((p) => p.text), ["Tidy the README: fix any typos.", "Thanks. Which ones?", "Now add a table of contents."]);
    assert.equal(folded.phase, "finished");
    assert.equal(folded.turnOk, true);
    // A finished session read afresh agrees.
    assert.deepEqual(bare(folded), bare((await rig.get(`/api/past/${PAST_A}`)).json), "it is what a reload shows");
  });

  await t.test("a reader that connects later gets the whole state, and many readers share one watch", async (t) => {
    const rig = await fakeRig(t, { adapter: { held: { [PAST_A]: "busy" } } });
    const one = await openStream(rig, `/api/past/${PAST_A}/stream`);
    t.after(() => one.close());
    await waitFor(() => one.frames.length >= 1);
    rig.inner.writeElsewhere(PAST_A, ARRIVING.slice(0, 3));
    await waitFor(() => kindsOf(one.frames).length >= 3);
    const two = await openStream(rig, `/api/past/${PAST_A}/stream`);
    t.after(() => two.close());
    await waitFor(() => two.frames.length >= 1);
    assert.equal(two.frames[0].data.items.filter((i) => i.type === "step").length, 3, "the later reader starts from what was written so far");
    assert.deepEqual(rig.service.watched(), [{ sessionId: PAST_A, listeners: 2 }], "one watch, two listeners");
    const before = rig.spy.calls.filter((c) => c.name === "history").length;
    rig.inner.writeElsewhere(PAST_A, ARRIVING.slice(3));
    await waitFor(() => kindsOf(two.frames).length >= 2 && kindsOf(one.frames).length >= 6);
    await sleep(100);
    assert.deepEqual(kindsOf(one.frames).slice(-2), kindsOf(two.frames), "both are told the same, once");
    assert.equal(kindsOf(two.frames).length, 2);
    assert.ok(rig.spy.calls.filter((c) => c.name === "history").length - before < 40, "reading the transcript is not done once per reader");
  });

  await t.test("polling is bounded: it backs off when idle, stops when nobody listens, and watches a few sessions at most", async (t) => {
    const rig = await fakeRig(t, { adapter: { held: { [PAST_A]: "idle", [PAST_B]: "idle", [PAST_C]: "idle" } }, server: { watch: { pollMs: 20, maxPollMs: 160, maxWatched: 2 } } });
    const stamps = [];
    const history = rig.inner.history.bind(rig.inner);
    rig.spy.adapter.history = async (id) => (stamps.push(Date.now()), history(id));
    const a = await openStream(rig, `/api/past/${PAST_A}/stream`);
    await waitFor(() => stamps.length >= 8, { timeoutMs: 4000 });
    const gaps = stamps.slice(1).map((s, i) => s - stamps[i]);
    assert.ok(gaps.at(-1) >= gaps[0] * 2, `an idle session is read less and less often (${gaps.join(", ")})`);
    assert.ok(Math.max(...gaps) < 600, "and never less often than the bound");

    const b = await openStream(rig, `/api/past/${PAST_B}/stream`);
    assert.equal(b.status, 200);
    const c = await openStream(rig, `/api/past/${PAST_C}/stream`);
    assert.equal(c.status, 429, "a third watched session is refused");
    assert.match(c.json.error, /watch/i);
    assert.equal(rig.service.watched().length, 2);

    // Writing resets the pace.
    rig.inner.writeElsewhere(PAST_A, [{ kind: "text", text: "more" }]);
    await waitFor(() => eventsOf(a.frames).some((e) => e.kind === "text" && e.text === "more"));

    a.close();
    b.close();
    await waitFor(() => rig.service.watched().length === 0);
    const n = rig.spy.calls.filter((c) => c.name === "history").length;
    await sleep(500);
    assert.equal(rig.spy.calls.filter((c) => c.name === "history").length, n, "when nobody is listening nothing is read");
    const again = await openStream(rig, `/api/past/${PAST_C}/stream`);
    t.after(() => again.close());
    assert.equal(again.status, 200, "and the places are free again");
  });

  await t.test("the watcher reads through the adapter and has no file system of its own", () => {
    const source = fs.readFileSync(new URL("../src/session/watch.js", import.meta.url), "utf8");
    assert.doesNotMatch(source, /from "node:fs|require\(["'](node:)?fs/, "src/session/watch.js reads no file");
    assert.doesNotMatch(source, /\.claude/, "and names no folder of Claude Code's");
  });

  await t.test("the stream's routes are as guarded as the other past routes", async (t) => {
    const rig = await fakeRig(t);
    const noToken = await openStream(rig, `/api/past/${PAST_A}/stream`, {});
    assert.equal(noToken.status, 403);
    const foreign = await openStream(rig, `/api/past/${PAST_A}/stream`, { ...rig.auth, Origin: "http://evil.example" });
    assert.equal(foreign.status, 403);
    const crossSite = await openStream(rig, `/api/past/${PAST_A}/stream`, { ...rig.auth, "Sec-Fetch-Site": "cross-site" });
    assert.equal(crossSite.status, 403);
    assert.equal((await openStream(rig, `/api/past/${randomUUID()}/stream`)).status, 404, "an id nobody lists");
    assert.equal((await openStream(rig, `/api/past/not-an-id/stream`)).status, 400, "an id of the wrong shape");
    assert.equal(rig.service.watched().length, 0, "none of those started a watch");
    // A session Undivided has open is Undivided's own: it is not watched.
    const opened = await rig.post("/api/sessions", { resume: PAST_B });
    assert.equal(opened.status, 200, opened.body);
    const own = await openStream(rig, `/api/past/${PAST_B}/stream`);
    assert.equal(own.status, 409);
    assert.equal(own.json.id, opened.json.id, "and the answer says where it is open");
  });

  await t.test("with E1's recording: rows arrive as the reader returns them, the turn's end waits for the other process, a half-written file shows nothing new", async (t) => {
    const rig = await recordedRig(t);
    const watch = await rig.service.watch(WID);
    const frames = [];
    const sub = watch.subscribe({ onEvent: (e, seq) => frames.push({ event: "event", data: e, id: seq }), onState: (s, seq) => frames.push({ event: "state", data: s, id: seq }) });
    t.after(() => sub.unsubscribe());
    assert.equal(sub.state.watching, true);
    assert.equal(sub.state.heldElsewhere, true, "the registry says a process holds it");
    assert.equal(sub.state.heldStatus, "busy");
    assert.equal(sub.state.items.length, 0, "nothing was written yet (the file did not exist)");

    // The reader follows the file: 1, 3, 4, 5, ... messages (what E1 saw), in order.
    let seenPrompts = 0;
    for (const n of [1, 3, 4, 5, 7, 9]) {
      rig.sdk.current = WATCH.slice(0, n);
      await sleep(130); // a few polls (10 to 40 ms apart)
      seenPrompts = promptsOf(watch.state).length;
    }
    assert.equal(seenPrompts, 1);
    // A half-written last line: the SDK's reader either returns what was whole, or throws. Neither shows anything new, neither doubles anything.
    const before = frames.length;
    rig.sdk.failNext = 3;
    await sleep(150);
    assert.equal(frames.length, before, "a failed read shows nothing and loses nothing");
    assert.equal(watch.state.items.filter((i) => i.type === "error").length, 0, "one failed read is not an error in the log");
    rig.sdk.current = WATCH.slice(0, 11);
    await waitFor(() => promptsOf(watch.state).length === 2);
    assert.ok(!frames.some((f) => f.event === "state"), "the list only grew: no rebuild");
    const proms = eventsOf(frames, "held").filter((e) => e.kind === "prompt");
    assert.deepEqual(proms.map((e) => e.text.slice(0, 20)), [WATCH[0].message.content.slice(0, 20), WATCH[9].message.content.slice(0, 20)], "each prompt once, in order");
    assert.equal(watch.state.turnOk, null, "the other process is busy: the turn has not ended");
    assert.equal(watch.state.phase, "working");
    assert.ok(!eventsOf(frames).some((e) => e.kind === "turn_end" && e.ts === WATCH[10].timestamp), "no end of turn was made up while it ran");

    // The process finishes (the registry file says idle): the end of the turn is shown, once.
    rig.registry({ status: "idle" });
    await waitFor(() => watch.state.phase === "finished", { timeoutMs: 3000 });
    assert.equal(eventsOf(frames).filter((e) => e.kind === "turn_end").length, 1 + countEnds(WATCH.slice(0, 11)) - 1, "one more end of turn, no repeats");
    assert.equal(watch.state.heldStatus, "idle");
    // What the page folds is what the server holds, and it is what a fresh read gives.
    assert.deepEqual(bare(watch.state), bare(await rig.service.readPast(WID)));
  });

  await t.test("a second writer that branches the chain rebuilds the state, says so, and shows no row twice", async (t) => {
    const rig = await recordedRig(t);
    const watch = await rig.service.watch(WID);
    const frames = [];
    const sub = watch.subscribe({ onEvent: (e, seq) => frames.push({ event: "event", data: e, id: seq }), onState: (s, seq) => frames.push({ event: "state", data: s, id: seq }), onEnd: () => frames.push({ event: "end" }) });
    t.after(() => sub.unsubscribe());
    rig.registry({ status: "idle" });
    rig.sdk.current = WATCH.slice(0, 11);
    await waitFor(() => promptsOf(watch.state).length === 2);
    const rebuilt = () => frames.filter((f) => f.event === "state");
    assert.equal(rebuilt().length, 0);

    // B, a second process, resumed the session and added a turn of its own after "done": the reader's chain now runs through B's rows.
    const b = branchOf();
    rig.sdk.current = [...WATCH.slice(0, 9), ...b];
    await waitFor(() => rebuilt().length >= 1, { timeoutMs: 3000 });
    const rebuilt1 = rebuilt()[0];
    assert.equal(rebuilt1.data.watching, true);
    assert.deepEqual(promptsOf(rebuilt1.data).map((p) => p.text.slice(0, 12)), [WATCH[0].message.content.slice(0, 12), b[0].message.content.slice(0, 12)], "the state is the reader's list as it is now: A's prompt after the split is gone, B's is there, once each");
    const notices = rebuilt1.data.items.filter((i) => i.type === "notice");
    assert.equal(notices.length, 1, "and the log says, in words, that the list changed");
    assert.match(notices[0].label, /another process|second|branch|changed/i);
    assert.match(notices[0].label, /(two|2) (processes|writers)|more than one|another/i);
    assert.ok(rebuilt1.id > 0);
    // The list moves again (the reader follows the other branch): a second rebuild with its own notice, still no doubled row.
    rig.sdk.current = WATCH.slice(0, 11);
    await waitFor(() => rebuilt().length >= 2, { timeoutMs: 3000 });
    const last = rebuilt().at(-1).data;
    assert.deepEqual(promptsOf(last).map((p) => p.text.slice(0, 12)), [WATCH[0].message.content.slice(0, 12), "Reply with t"]);
    assert.equal(last.items.filter((i) => i.type === "notice").length, 1, "the notice of the first rebuild is not in a state built afresh; this one has its own");
    await sleep(100);
    assert.equal(rebuilt().length, 2, "a list that stays as it is is not rebuilt again");
  });

  await t.test("a turn that goes on after it looked finished is rebuilt quietly, not shown twice", async (t) => {
    const rig = await recordedRig(t);
    rig.registry(null); // nothing registers it: only the quiet tells
    const watch = await rig.service.watch(WID);
    const frames = [];
    const sub = watch.subscribe({ onEvent: (e, seq) => frames.push({ event: "event", data: e, id: seq }), onState: (s, seq) => frames.push({ event: "state", data: s, id: seq }) });
    t.after(() => sub.unsubscribe());
    rig.sdk.current = WATCH.slice(0, 3); // a prompt, a thought, a Write call with no result yet
    await waitFor(() => watch.state.items.length >= 2);
    await waitFor(() => watch.state.phase === "finished", { timeoutMs: 3000 }); // quiet: the end is claimed
    rig.sdk.current = WATCH.slice(0, 5);
    await waitFor(() => frames.some((f) => f.event === "state"), { timeoutMs: 3000 });
    const state = frames.find((f) => f.event === "state").data;
    assert.equal(state.items.filter((i) => i.type === "notice").length, 0, "this is the turn going on, not a second writer: no notice");
    assert.equal(state.items.filter((i) => i.type === "step").length, 2, "each step once");
  });
});

/** The messages B (the second writer) added after "done", in the shape the reader returns them. */
function branchOf() {
  const rows = WATCH_ROWS.filter((r) => (r.type === "user" || r.type === "assistant") && SECOND_WRITER.some((u) => r.uuid.startsWith(u)));
  assert.equal(rows.length, 2, "the recording holds B's two rows");
  return rows.map((r) => ({ type: r.type, uuid: r.uuid, session_id: r.sessionId, message: r.message, parent_tool_use_id: null, parent_agent_id: null, timestamp: r.timestamp }));
}
const countEnds = (messages) => messages.filter((m) => m.type === "user" && typeof m.message.content === "string").length;

/** The Claude adapter over an SDK double the test moves: `sdk.current` is what getSessionMessages returns next; `sdk.failNext` makes the next reads throw. */
async function recordedRig(t) {
  const cwd = fs.realpathSync(tempRoot(t));
  const registryDir = path.join(cwd, "registry");
  fs.mkdirSync(registryDir);
  const sdk = {
    current: [],
    failNext: 0,
    calls: [],
    async listSessions() { return [{ sessionId: WID, summary: "Watch", lastModified: Date.parse("2026-12-07T17:09:05Z"), fileSize: 1, firstPrompt: "Use the Write tool", cwd }]; },
    async getSessionMessages(id) {
      sdk.calls.push(id);
      if (sdk.failNext > 0) {
        sdk.failNext--;
        throw new Error("Unexpected end of JSON input");
      }
      return sdk.current;
    },
    async listSubagents() { return []; },
    async getSubagentMessages() { return []; },
  };
  const query = () => { throw new Error("watching must never start a query"); };
  const adapter = createClaude({ sessions: sdk, query, env: {}, registryDir, now: () => NOW });
  let fileName = null;
  // The other process's registry entry: present (with a status) or removed (null).
  const registry = (entry) => {
    if (fileName) fs.rmSync(path.join(registryDir, fileName), { force: true });
    if (entry === null) return;
    const current = { pid: process.pid, sessionId: WID, status: "busy", cwd: "/private/place", name: "a private name", startedAt: 1, ...entry };
    fileName = `${current.pid}.json`;
    fs.writeFileSync(path.join(registryDir, fileName), JSON.stringify(current));
  };
  registry({});
  const service = createSessionService({ adapter, watch: { pollMs: 10, maxPollMs: 40 } });
  t.after(() => service.shutdown());
  return { sdk, adapter, service, registry, cwd, registryDir };
}

// ---- T7 -----------------------------------------------------------------------------------------------------

test("a watched session cannot be driven", async (t) => {
  const READS = new Set(["listSessions", "history", "heldElsewhere", "capabilities"]);

  await t.test("every route that changes it refuses it in words, and nothing reaches the SDK", async (t) => {
    const rig = await fakeRig(t, { adapter: { held: { [PAST_A]: "busy" } } });
    const stream = await openStream(rig, `/api/past/${PAST_A}/stream`);
    t.after(() => stream.close());
    await waitFor(() => stream.frames.length >= 1);
    const mark = rig.spy.calls.length;
    const promptId = stream.frames[0].data.items.find((i) => i.type === "prompt").promptId;
    const id = PAST_A;
    const attempts = [
      ["prompt", "POST", `/api/sessions/${id}/prompt`, { text: "hello from Undivided" }],
      ["answer", "POST", `/api/sessions/${id}/answer`, { requestId: "r1", answer: { allow: true } }],
      ["stop (interrupt)", "POST", `/api/sessions/${id}/interrupt`, {}],
      ["stop a task", "POST", `/api/sessions/${id}/stop-task`, { taskId: "t1" }],
      ["mode", "POST", `/api/sessions/${id}/mode`, { mode: "acceptEdits" }],
      ["model", "POST", `/api/sessions/${id}/model`, { model: "opus" }],
      ["close", "POST", `/api/sessions/${id}/close`, {}],
      ["rename", "POST", `/api/sessions/${id}/title`, { title: "A new name" }],
      ["rename by its past id", "POST", `/api/past/${id}/title`, { title: "A new name" }],
      ["fork in place", "POST", "/api/sessions", { fork: id }],
      ["fork at a prompt", "POST", "/api/sessions", { fork: id, at: promptId }],
      ["rewind", "POST", `/api/sessions/${id}/rewind`, { to: promptId, files: true, expect: [] }],
      ["rewind (the question)", "GET", `/api/sessions/${id}/rewind?to=${promptId}`],
      ["resume", "POST", "/api/sessions", { resume: id }],
      ["resume, confirmed", "POST", "/api/sessions", { resume: id, confirm: true }],
    ];
    for (const [what, method, url, body] of attempts) {
      const r = method === "GET" ? await rig.get(url) : await rig.post(url, body);
      assert.equal(r.status, 409, `${what}: ${r.body}`);
      assert.match(r.json.error, /running elsewhere/i, `${what}: the words say where it is running`);
      assert.match(r.json.error, /watching|only watch/i, `${what}: and that Undivided is only watching`);
    }
    const reached = rig.spy.since(mark).filter((n) => !READS.has(n));
    assert.deepEqual(reached, [], "nothing but reads reached the adapter, and nothing was opened, sent, renamed, forked or rewound");
    // The transcript is as it was.
    const history = await rig.inner.history(PAST_A);
    assert.equal(history.filter((e) => e.kind === "prompt").length, 2);
    assert.equal(rig.service.list().length, 0, "no session was opened in Undivided");
    assert.equal((await rig.get("/api/past")).json.find((p) => p.sessionId === PAST_A).title, "Tidy the README", "and it was not renamed");
  });

  await t.test("when the watching stops, the session is an ordinary past session again", async (t) => {
    const rig = await fakeRig(t, { adapter: { held: { [PAST_A]: "idle" } } });
    const stream = await openStream(rig, `/api/past/${PAST_A}/stream`);
    await waitFor(() => stream.frames.length >= 1);
    assert.equal((await rig.post(`/api/sessions/${PAST_A}/prompt`, { text: "hi" })).status, 409);
    stream.close();
    await waitFor(() => rig.service.watched().length === 0);
    const after = await rig.post(`/api/sessions/${PAST_A}/prompt`, { text: "hi" });
    assert.equal(after.status, 404, "no longer watched: there is simply no such live session");
  });

  await t.test("with E1's recording, watching never reaches the SDK's writers or its query", async (t) => {
    const rig = await recordedRig(t);
    rig.sdk.current = WATCH.slice(0, 9);
    const watch = await rig.service.watch(WID);
    const sub = watch.subscribe({ onEvent() {} });
    t.after(() => sub.unsubscribe());
    // The SDK double has the four readers and nothing else: a call to rename, fork or query would throw and the watch would say so.
    await sleep(120);
    assert.deepEqual(Object.keys(rig.sdk).filter((k) => typeof rig.sdk[k] === "function").sort(), ["getSessionMessages", "getSubagentMessages", "listSessions", "listSubagents"]);
    assert.ok(rig.sdk.calls.length > 1, "it read");
    assert.equal(watch.state.items.filter((i) => i.type === "error").length, 0);
  });
});

// ---- the warning before a resume ---------------------------------------------------------------------------------

test("extra: resuming a session another process holds asks first", async (t) => {
  await t.test("without confirm it is refused in words; with it, it goes on; one nobody holds needs nothing", async (t) => {
    const rig = await fakeRig(t, { adapter: { held: { [PAST_B]: "idle" } } });
    const mark = rig.spy.calls.length;
    const refused = await rig.post("/api/sessions", { resume: PAST_B });
    assert.equal(refused.status, 409, refused.body);
    assert.equal(refused.json.heldElsewhere, true);
    assert.equal(refused.json.heldStatus, "idle");
    assert.equal(refused.json.needsConfirm, true, "the client is told what would make it go on");
    assert.match(refused.json.error, /another/i);
    assert.match(refused.json.error, /lose|lost|turn/i, "it says what is at stake");
    assert.ok(!rig.spy.since(mark).includes("open"), "nothing was opened");
    assert.equal(rig.service.list().length, 0);

    for (const bad of ["yes", 1, null, "true"]) {
      const r = await rig.post("/api/sessions", { resume: PAST_B, confirm: bad });
      assert.equal(r.status, 400, `confirm: ${JSON.stringify(bad)}`);
    }
    assert.ok(!rig.spy.since(mark).includes("open"), "still nothing opened");

    const ok = await rig.post("/api/sessions", { resume: PAST_B, confirm: true });
    assert.equal(ok.status, 200, ok.body);
    assert.equal(rig.spy.calls.filter((c) => c.name === "open").length, 1);
    assert.equal(rig.spy.calls.find((c) => c.name === "open").args[0].resume, PAST_B);

    const free = await rig.post("/api/sessions", { resume: PAST_C });
    assert.equal(free.status, 200, "a session nobody holds is resumed without being asked");
    // Undivided's own forks are not "held elsewhere": it wrote them a moment ago.
    const fork = await rig.post("/api/sessions", { fork: PAST_C });
    assert.equal(fork.status, 200, fork.body);
  });

  await t.test("when it is not known whether it is held, nothing is asked", async (t) => {
    const rig = await fakeRig(t);
    const list = (await rig.get("/api/past")).json;
    assert.ok(list.every((p) => p.heldElsewhere === null), "the listing says null, not false");
    const ok = await rig.post("/api/sessions", { resume: PAST_B });
    assert.equal(ok.status, 200, ok.body);
    assert.equal((await rig.get(`/api/past/${PAST_C}`)).json.heldElsewhere, undefined, "and a state does not carry a guess");
  });

  await t.test("the listing and a past session's state say whether another process holds it", async (t) => {
    const rig = await fakeRig(t, { adapter: { held: { [PAST_B]: "busy" } } });
    const list = (await rig.get("/api/past")).json;
    const by = (id) => list.find((p) => p.sessionId === id);
    assert.equal(by(PAST_B).heldElsewhere, true);
    assert.equal(by(PAST_B).heldStatus, "busy");
    assert.equal(by(PAST_A).heldElsewhere, false);
    assert.equal(by(PAST_A).heldStatus, undefined, "a status only when there is one");
    const state = (await rig.get(`/api/past/${PAST_B}`)).json;
    assert.equal(state.heldElsewhere, true);
    assert.equal(state.heldStatus, "busy");
    assert.equal(state.watching, undefined, "reading is not watching");
    assert.equal((await rig.get(`/api/past/${PAST_A}`)).json.heldElsewhere, false);
    // One that Undivided itself has open is not "elsewhere".
    rig.inner.release(PAST_B);
    rig.inner.hold(PAST_B, "busy");
    const open = await rig.service.resume({ ...(await rig.service.findPast(PAST_B)) }, { confirm: true });
    const mine = (await rig.get("/api/past")).json.find((p) => p.sessionId === PAST_B);
    assert.equal(mine.liveId, open.id);
    assert.equal(mine.heldElsewhere, false, "the process holding it is Undivided's own");
    // Reading the listing sets nothing in motion: no session was opened by it.
    assert.equal(rig.service.list().length, 1);
  });

  await t.test("a session held elsewhere is not renamed from here, a fork of it is allowed (it copies, and the original is untouched)", async (t) => {
    const rig = await fakeRig(t, { adapter: { held: { [PAST_A]: "busy" } } });
    const mark = rig.spy.calls.length;
    const renamed = await rig.post(`/api/past/${PAST_A}/title`, { title: "Mine now" });
    assert.equal(renamed.status, 409, renamed.body);
    assert.match(renamed.json.error, /another/i);
    assert.ok(!rig.spy.since(mark).includes("renameSession"));
    const forked = await rig.post("/api/sessions", { fork: PAST_A });
    assert.equal(forked.status, 200, forked.body);
  });

  await t.test("the Claude adapter reads three keys of the registry, checks the process is alive, and says 'not known' when the registry is not as expected", async (t) => {
    const dir = fs.realpathSync(tempRoot(t));
    const reg = path.join(dir, "sessions");
    const ids = [randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    const [alive, dead, recent, quiet, other] = ids;
    const entry = (sessionId, updatedAt) => ({ sessionId, updatedAt, summary: "x" });
    const mk = (adapterOpts = {}) => createClaude({ sessions: {}, query: () => { throw new Error("no"); }, env: {}, registryDir: reg, now: () => NOW, ...adapterOpts });

    // missing: not known (and the age, when it says so, still tells)
    const none = await mk().heldElsewhere([entry(quiet, new Date(NOW - 3_600_000).toISOString()), entry(recent, new Date(NOW - 20_000).toISOString())]);
    assert.deepEqual(none.get(quiet), { held: null }, "no registry and an old transcript: not known");
    assert.deepEqual(none.get(recent), { held: true }, "no registry, but written in the last minute: held");

    fs.mkdirSync(reg, { recursive: true });
    fs.writeFileSync(path.join(reg, "111.json"), JSON.stringify({ pid: process.pid, sessionId: alive, status: "waiting", cwd: "/private/secret", name: "secret name", messagingSocketPath: "/tmp/x.sock", version: "9" }));
    fs.writeFileSync(path.join(reg, "222.json"), JSON.stringify({ pid: 2_147_483_000, sessionId: dead, status: "busy" })); // no such process
    // (A file that does not parse makes the registry "not known": see "a registry that could not be looked at whole" below.)
    fs.writeFileSync(path.join(reg, "notes.txt"), "ignored");
    const got = await mk().heldElsewhere([entry(alive, new Date(NOW - 9e6).toISOString()), entry(dead, new Date(NOW - 9e6).toISOString()), entry(recent, new Date(NOW - 20_000).toISOString()), entry(quiet, new Date(NOW - 9e6).toISOString()), entry(other, null)]);
    assert.deepEqual(got.get(alive), { held: true, status: "waiting" }, "taken: whether it is held and its status, and nothing else of the file");
    assert.deepEqual(got.get(dead), { held: false }, "a registry file whose process is gone says nothing");
    assert.deepEqual(got.get(recent), { held: true }, "a transcript written in the last minute is held even when the registry does not list it");
    assert.deepEqual(got.get(quiet), { held: false });
    assert.deepEqual(got.get(other), { held: false }, "the registry is known, and nobody has it");
    assert.ok(!JSON.stringify([...got]).match(/secret|socket|private/), "nothing else leaves the adapter");

    // a status that is not a plain word is dropped
    fs.writeFileSync(path.join(reg, "111.json"), JSON.stringify({ pid: process.pid, sessionId: alive, status: "<script>x</script>" }));
    assert.deepEqual((await mk().heldElsewhere([entry(alive, null)])).get(alive), { held: true });

    // changed: every file unreadable, or in a shape that has none of the keys -> not known
    fs.rmSync(reg, { recursive: true });
    fs.mkdirSync(reg);
    fs.writeFileSync(path.join(reg, "1.json"), JSON.stringify({ something: "else" }));
    fs.writeFileSync(path.join(reg, "2.json"), "[1,2]");
    const changed = await mk().heldElsewhere([entry(quiet, new Date(NOW - 9e6).toISOString())]);
    assert.deepEqual(changed.get(quiet), { held: null }, "a registry that does not look as it did: not known");
    // an empty folder is a known registry with nobody in it
    fs.rmSync(reg, { recursive: true });
    fs.mkdirSync(reg);
    assert.deepEqual((await mk().heldElsewhere([entry(quiet, null)])).get(quiet), { held: false });
  });
});

// ---- repositories ------------------------------------------------------------------------------------------------

const GIT_ENV = { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid" };
const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", env: GIT_ENV, stdio: ["ignore", "pipe", "pipe"] });
const put = (dir, name, content) => {
  fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
  fs.writeFileSync(path.join(dir, name), content);
};

/** A repository in a temp folder: committed files, then every kind of change the plan names. Returns its (real) path. */
function makeRepo(t) {
  const dir = fs.realpathSync(tempRoot(t));
  git(dir, "init", "-q", "-b", "main");
  put(dir, "a.txt", "one\ntwo\nthree\n");
  put(dir, "b.txt", "bee\n");
  put(dir, "c.txt", "alpha\nbeta\ngamma\ndelta\n");
  put(dir, "unchanged.txt", "same\n");
  put(dir, "bin.dat", Buffer.from([0, 1, 2, 3, 0, 255, 254, 0]));
  put(dir, ".gitignore", "*.log\n");
  put(dir, "sub/x.txt", "x1\nx2\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "first");
  // changed (staged and unstaged together), deleted, renamed, added (staged), untracked, binary, ignored
  put(dir, "a.txt", "one\ntwo\nthree\nfour\n");
  git(dir, "add", "a.txt");
  put(dir, "a.txt", "ONE\ntwo\nthree\nfour\n");
  fs.rmSync(path.join(dir, "b.txt"));
  git(dir, "mv", "c.txt", "d.txt");
  put(dir, "new-staged.txt", "x\ny\n");
  git(dir, "add", "new-staged.txt");
  put(dir, "untracked.txt", "u1\nu2\nu3\n");
  put(dir, "bin.dat", Buffer.from([0, 9, 9, 9, 0, 1, 2, 0, 0]));
  put(dir, "ignored.log", "noise\n");
  return dir;
}

/** A program's path as a git setting names it: git gives that to sh, which takes the backslashes of a Windows path for escapes. */
const forSh = (file) => file.split(path.sep).join("/");

/** A server whose fake session has `cwd` as its folder; `GET /api/sessions/<id>/changes` and the past route are both reachable. */
async function changesRig(t, cwd, { changes = {} } = {}) {
  const past = [{ sessionId: PAST_A, cwd, title: "In the repo", updatedAt: "2026-12-01T00:00:00.000Z", startedIn: "terminal", events: [{ sessionId: PAST_A, agentId: null, parentAgentId: null, ts: "2026-12-01T00:00:00.000Z", kind: "prompt", text: "hi", promptId: "p1" }] }];
  const spy = spied(createFake({ delayMs: 1, past }));
  const rig = await rigOver(t, spy.adapter, { changes }, { spy });
  const made = await rig.post("/api/sessions", { cwd });
  assert.equal(made.status, 200, made.body);
  rig.live = made.json.id;
  return rig;
}

// ---- T8 -----------------------------------------------------------------------------------------------------

test("changes are listed per file", async (t) => {
  await t.test("the list has the changed, added, deleted and renamed files with counts, marks the binary one, leaves out the ignored one, and states its basis", async (t) => {
    const dir = makeRepo(t);
    const rig = await changesRig(t, dir);
    for (const url of [`/api/sessions/${rig.live}/changes`, `/api/past/${PAST_A}/changes`]) {
      const r = await rig.get(url);
      assert.equal(r.status, 200, `${url}: ${r.body}`);
      assert.equal(r.json.truncated, false);
      const byPath = Object.fromEntries(r.json.files.map((f) => [f.path, f]));
      assert.deepEqual(r.json.files.map((f) => f.path), ["a.txt", "b.txt", "bin.dat", "d.txt", "new-staged.txt", "untracked.txt"], `${url}: sorted, and only what changed`);
      assert.deepEqual({ ...byPath["a.txt"] }, { path: "a.txt", status: "modified", added: 2, removed: 1 }, "staged and unstaged edits together, against HEAD");
      assert.deepEqual({ ...byPath["b.txt"] }, { path: "b.txt", status: "deleted", added: 0, removed: 1 });
      assert.deepEqual({ ...byPath["d.txt"] }, { path: "d.txt", status: "renamed", from: "c.txt", added: 0, removed: 0 });
      assert.deepEqual({ ...byPath["new-staged.txt"] }, { path: "new-staged.txt", status: "added", added: 2, removed: 0 });
      assert.deepEqual({ ...byPath["untracked.txt"] }, { path: "untracked.txt", status: "added", added: 3, removed: 0, untracked: true }, "a new file git does not track yet");
      assert.equal(byPath["bin.dat"].binary, true, "the binary file is marked");
      assert.equal(byPath["bin.dat"].status, "modified");
      assert.ok(!("binary" in byPath["a.txt"]), "and only that one");
      assert.ok(!r.json.files.some((f) => f.path === "ignored.log" || f.path === "unchanged.txt" || f.path === ".gitignore"));
      assert.equal(typeof r.json.basis, "string");
      assert.match(r.json.basis, /uncommitted/i, "the basis says what is compared");
      assert.match(r.json.basis, /your own (edits|changes)/i, "that it can include the user's own edits");
      assert.match(r.json.basis, /already committed|committed/i, "and that anything committed is left out");
    }
    // Nothing in the repository changed by being looked at.
    assert.equal(git(dir, "stash", "list"), "");
    assert.equal(git(dir, "log", "--oneline").trim().split("\n").length, 1, "no commit was made");
    assert.match(git(dir, "status", "--porcelain=v1"), /^MM a.txt$/m, "nothing was staged or unstaged: a.txt is still half staged");
    assert.ok(!fs.existsSync(path.join(dir, ".git", "index.lock")));
  });

  await t.test("a folder inside a repository lists only what is in it, with paths relative to it", async (t) => {
    const dir = makeRepo(t);
    put(dir, "sub/x.txt", "x1\nx2\nx3\n");
    put(dir, "sub/deeper/new.txt", "n\n");
    const rig = await changesRig(t, path.join(dir, "sub"));
    const r = await rig.get(`/api/sessions/${rig.live}/changes`);
    assert.deepEqual(r.json.files.map((f) => [f.path, f.status, f.added, f.removed]), [["deeper/new.txt", "added", 1, 0], ["x.txt", "modified", 1, 0]]);
    const one = await rig.get(`/api/sessions/${rig.live}/changes/file?path=x.txt`);
    assert.equal(one.status, 200, one.body);
    assert.match(one.json.diff, /\+x3/);
  });

  await t.test("a clean work tree lists nothing; a repository with no commit yet still answers", async (t) => {
    const clean = fs.realpathSync(tempRoot(t));
    git(clean, "init", "-q", "-b", "main");
    put(clean, "a.txt", "a\n");
    git(clean, "add", "-A");
    git(clean, "commit", "-q", "-m", "x");
    const rig = await changesRig(t, clean);
    const none = await rig.get(`/api/sessions/${rig.live}/changes`);
    assert.deepEqual([none.status, none.json.files, none.json.truncated], [200, [], false]);
    const fresh = fs.realpathSync(tempRoot(t));
    git(fresh, "init", "-q", "-b", "main");
    put(fresh, "staged.txt", "s\n");
    git(fresh, "add", "staged.txt");
    put(fresh, "loose.txt", "l\nl\n");
    const rig2 = await changesRig(t, fresh);
    const r = await rig2.get(`/api/sessions/${rig2.live}/changes`);
    assert.equal(r.status, 200, r.body);
    assert.deepEqual(r.json.files.map((f) => [f.path, f.status, f.added]), [["loose.txt", "added", 2], ["staged.txt", "added", 1]]);
  });

  await t.test("a long list is cut at a bound and says so", async (t) => {
    const dir = fs.realpathSync(tempRoot(t));
    git(dir, "init", "-q", "-b", "main");
    put(dir, "seed.txt", "s\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "x");
    for (let i = 0; i < 30; i++) put(dir, `many/f${String(i).padStart(2, "0")}.txt`, `${i}\n`);
    const rig = await changesRig(t, dir, { changes: { maxFiles: 10 } });
    const r = await rig.get(`/api/sessions/${rig.live}/changes`);
    assert.equal(r.json.files.length, 10);
    assert.equal(r.json.truncated, true);
  });

  await t.test("the routes need the token and the session must exist", async (t) => {
    const dir = makeRepo(t);
    const rig = await changesRig(t, dir);
    for (const url of [`/api/sessions/${rig.live}/changes`, `/api/sessions/${rig.live}/changes/file?path=a.txt`, `/api/past/${PAST_A}/changes`, `/api/past/${PAST_A}/changes/file?path=a.txt`]) {
      assert.equal((await rig.get(url, {})).status, 403, `${url} without the token`);
      assert.equal((await rig.get(url, { ...rig.auth, Origin: "http://evil.example" })).status, 403, `${url} from a foreign origin`);
    }
    assert.equal((await rig.get("/api/sessions/nope/changes")).status, 404);
    assert.equal((await rig.get(`/api/past/${randomUUID()}/changes`)).status, 404);
    assert.equal((await rig.get("/api/past/not-an-id/changes")).status, 400);
  });
});

// ---- T9 -----------------------------------------------------------------------------------------------------

test("a file's diff stays inside the folder", async (t) => {
  await t.test("a changed, an untracked, a deleted, a renamed and a binary file each give their diff", async (t) => {
    const dir = makeRepo(t);
    const rig = await changesRig(t, dir);
    const file = async (p) => (await rig.get(`/api/sessions/${rig.live}/changes/file?path=${encodeURIComponent(p)}`));
    const a = await file("a.txt");
    assert.equal(a.status, 200, a.body);
    assert.equal(a.json.path, "a.txt");
    assert.equal(a.json.truncated, false);
    assert.match(a.json.diff, /^-one$/m);
    assert.match(a.json.diff, /^\+ONE$/m);
    assert.match(a.json.diff, /^\+four$/m, "staged and unstaged edits are in one diff");
    assert.doesNotMatch(a.json.diff, /\u001b\[/, "no colour codes");
    const u = await file("untracked.txt");
    assert.equal(u.status, 200, u.body);
    assert.match(u.json.diff, /^\+u1$/m);
    assert.match(u.json.diff, /^\+u3$/m);
    assert.doesNotMatch(u.json.diff, /^-/m, "an untracked file is its content as added lines");
    assert.equal(u.json.truncated, false);
    assert.match((await file("b.txt")).json.diff, /^-bee$/m);
    assert.match((await file("d.txt")).json.diff, /rename from c\.txt/);
    assert.match((await file("new-staged.txt")).json.diff, /^\+y$/m);
    const bin = await file("bin.dat");
    assert.equal(bin.status, 200);
    assert.equal(bin.json.binary, true);
    assert.equal(bin.json.diff, "", "a binary file gives no content");
    // The past route says the same.
    const viaPast = await rig.get(`/api/past/${PAST_A}/changes/file?path=a.txt`);
    assert.equal(viaPast.json.diff, a.json.diff);
  });

  await t.test("a path that is not in the list, or leads out of the folder, is refused; a link out is never read", async (t) => {
    const dir = makeRepo(t);
    const outside = fs.realpathSync(tempRoot(t));
    put(outside, "secret.txt", "TOPSECRET\n");
    fs.symlinkSync(path.join(outside, "secret.txt"), path.join(dir, "leak.txt")); // an untracked link to a file outside
    fs.symlinkSync(outside, path.join(dir, "leakdir")); // and one to a folder
    const rig = await changesRig(t, dir);
    const list = (await rig.get(`/api/sessions/${rig.live}/changes`)).json;
    const link = list.files.find((f) => f.path === "leak.txt");
    assert.ok(!link || link.added === 0, "a link is never read to count its lines");
    const file = (p) => rig.get(`/api/sessions/${rig.live}/changes/file?path=${encodeURIComponent(p)}`);
    const calls = rig.spy.calls.length;
    for (const [p, status] of [["unchanged.txt", 404], ["nothing.txt", 404], ["a.txt/../unchanged.txt", 400], ["../secret.txt", 400], [path.join(outside, "secret.txt"), 400], ["/etc/hosts", 400], ["", 400], ["a.txt\0", 400], ["leakdir/secret.txt", 404], [".git/config", 404], ["sub", 404], ["*.txt", 404], [":(top)a.txt", 404]]) {
      const r = await file(p);
      assert.equal(r.status, status, `${JSON.stringify(p)}: ${r.body}`);
      assert.ok(typeof r.json?.error === "string" && r.json.error, "refused in words");
      assert.ok(!r.body.includes("TOPSECRET"));
    }
    const noPath = await rig.get(`/api/sessions/${rig.live}/changes/file`);
    assert.equal(noPath.status, 400);
    const linked = await file("leak.txt");
    assert.ok(linked.status >= 400 && linked.status < 500, `a link out of the folder is refused (${linked.status})`);
    assert.ok(!linked.body.includes("TOPSECRET"), "its target was not read");
    assert.equal(rig.spy.calls.length, calls, "none of it reached the adapter");
  });

  await t.test("a file over the size bound is cut and says so", async (t) => {
    const dir = fs.realpathSync(tempRoot(t));
    git(dir, "init", "-q", "-b", "main");
    put(dir, "big.txt", `${"a line of text that is long enough\n".repeat(20_000)}`);
    put(dir, "seed.txt", "s\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "x");
    put(dir, "big.txt", `${"a changed line of text that is long enough\n".repeat(20_000)}`); // tracked and changed: about 880 KB of diff
    put(dir, "huge-new.txt", "z".repeat(79) + "\n".repeat(1) + ("y".repeat(79) + "\n").repeat(30_000)); // untracked, 2.4 MB
    const rig = await changesRig(t, dir, { changes: { maxDiffBytes: 100_000 } });
    for (const p of ["big.txt", "huge-new.txt"]) {
      const r = await rig.get(`/api/sessions/${rig.live}/changes/file?path=${p}`);
      assert.equal(r.status, 200, `${p}: ${r.body.slice(0, 200)}`);
      assert.equal(r.json.truncated, true, `${p}: cut`);
      assert.ok(Buffer.byteLength(r.json.diff) <= 100_000 + 4, `${p}: ${Buffer.byteLength(r.json.diff)} bytes is within the bound`);
      assert.ok(r.json.diff.length > 1000, `${p}: and what is kept is the start of it`);
    }
    const list = (await rig.get(`/api/sessions/${rig.live}/changes`)).json;
    assert.ok(list.files.find((f) => f.path === "huge-new.txt").added > 0, "the list still counts the new file");
  });

  await t.test("git is run only with the fixed read-only arguments, and a repository's own programs are not run", async (t) => {
    const dir = makeRepo(t);
    const marks = fs.realpathSync(tempRoot(t));
    const marker = path.join(marks, "ran.log");
    const program = forSh(path.join(marks, "program.sh"));
    fs.writeFileSync(program, `#!/bin/sh\necho "ran $1" >> "${marker}"\ncat >/dev/null 2>&1\nexit 0\n`, { mode: 0o755 });
    git(dir, "config", "diff.external", program);
    git(dir, "config", "diff.xconv.textconv", program);
    git(dir, "config", "core.fsmonitor", program);
    git(dir, "config", "core.pager", `${program} pager`);
    put(dir, ".gitattributes", "*.txt diff=xconv\n");
    // A control: git left to itself does run them here, so the test below proves something.
    execFileSync("git", ["diff", "HEAD"], { cwd: dir, env: { ...GIT_ENV, GIT_PAGER: program }, stdio: "ignore" });
    execFileSync("git", ["diff", "HEAD", "--", "a.txt"], { cwd: dir, env: GIT_ENV, stdio: "ignore" });
    assert.ok(fs.existsSync(marker), "control: plain git runs the repository's programs");
    fs.rmSync(marker);

    const seen = [];
    const spyExec = (file, args, options, cb) => {
      seen.push({ file, args: [...args], options });
      return execFile(file, args, options, cb);
    };
    const rig = await changesRig(t, dir, { changes: { execFile: spyExec } });
    const list = await rig.get(`/api/sessions/${rig.live}/changes`);
    assert.equal(list.status, 200, list.body);
    for (const p of ["a.txt", "untracked.txt", "b.txt", "d.txt", "new-staged.txt"]) assert.equal((await rig.get(`/api/sessions/${rig.live}/changes/file?path=${p}`)).status, 200, p);
    assert.ok(!fs.existsSync(marker), `no program of the repository ran: ${fs.existsSync(marker) ? fs.readFileSync(marker, "utf8") : ""}`);

    assert.ok(seen.length >= 3, "git was run");
    let older = false; // set when git said it does not know --no-lazy-fetch and was asked whether the folder is a partial clone
    const CAN_FETCH = "--includes --name-only --get-regexp \\.(promisor|partialclonefilter|partialclone)$";
    const SUBCOMMANDS = new Set(["diff", "rev-parse", "ls-files", "config"]); // `config` is the one read of the repository's own filter settings, and nothing else
    for (const { file, args, options } of seen) {
      assert.equal(file, "git");
      assert.ok(Array.isArray(args) && args.every((a) => typeof a === "string"), "arguments, not a shell line");
      assert.ok(args.includes("--no-optional-locks"), `optional locks off: ${args.join(" ")}`);
      const c = args.reduce((o, a, i) => (a === "-c" ? [...o, args[i + 1]] : o), []);
      assert.ok(c.includes("core.fsmonitor=false"), `fsmonitor off: ${args.join(" ")}`);
      assert.ok(c.some((v) => v.startsWith("core.hooksPath=")), "hooks off");
      assert.ok(args.includes("--no-pager"), "no pager");
      const sub = args.find((a, i) => SUBCOMMANDS.has(a) && args[i - 1] !== "-c");
      assert.ok(sub, `a read-only subcommand: ${args.join(" ")}`);
      assert.ok(!args.some((a) => ["add", "commit", "checkout", "stash", "reset", "clean", "restore", "rm", "mv", "apply", "status", "gc", "fetch", "pull", "push", "show", "cat-file"].includes(a)), `nothing that writes: ${args.join(" ")}`);
      const rest = args.slice(args.indexOf(sub) + 1);
      const asks = sub === "config" && rest.join(" ") === CAN_FETCH;
      if (args.includes("--no-lazy-fetch")) older = false; // a new answer begins with the option
      else if (asks) older = true;
      else assert.ok(older, `no lazy fetch, or a folder that cannot: ${args.join(" ")}`);
      assert.equal(options.env.GIT_NO_LAZY_FETCH, "1");
      assert.match(options.env.GIT_ALLOW_PROTOCOL, /^[0-9a-f-]{36}$/, "no transport is allowed: a word that no repository can name one after");
      if (sub === "config") {
        const filters = rest.length === 5 && ["--local", "--worktree"].includes(rest[0]) && rest.slice(1).join(" ") === "--includes --name-only --get-regexp ^filter\\.";
        const extension = rest.join(" ") === "--local --type=bool --get extensions.worktreeConfig";
        assert.ok(filters || extension || asks, `config only reads the filter names, whether a worktree has a config of its own, and whether it is a partial clone: ${args.join(" ")}`);
      }
      if (sub === "diff") {
        assert.ok(args.includes("--ignore-submodules=dirty"), `git does not go into a submodule: ${args.join(" ")}`);
        assert.ok(args.includes("--submodule=short"), `nor into its commits: ${args.join(" ")}`);
        assert.ok(args.includes("--no-ext-diff"), `no external diff: ${args.join(" ")}`);
        assert.ok(args.includes("--no-textconv"), `no text converter: ${args.join(" ")}`);
        assert.ok(args.includes("--no-color"));
      }
      assert.equal(options.cwd, dir, "in the session's folder");
      assert.ok(options.timeout > 0 && options.timeout <= 10_000, "bounded in time");
      assert.ok(options.maxBuffer > 0 && options.maxBuffer <= 16 * 1024 * 1024, "and in output");
      assert.equal(options.env.GIT_OPTIONAL_LOCKS, "0");
      assert.equal(options.env.GIT_EXTERNAL_DIFF, undefined);
      assert.ok(!Object.keys(options.env).some((k) => ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_PAGER"].includes(k) && options.env[k] !== "cat"), "no repository is named from outside");
      assert.ok(options.shell !== true, "no shell");
    }
    assert.ok(seen.some((s) => s.args.includes("diff")), "diff was run");
    assert.ok(seen.every((s) => !s.args.some((a) => a.includes(dir) && a !== dir) || s.args.includes("--")), "a file name is passed after --, never as an option");
    const literal = seen.filter((s) => s.args.includes("diff") && s.args.includes("--") && s.args.indexOf("--") < s.args.length - 1);
    assert.ok(literal.every((s) => s.args.includes("--literal-pathspecs")), "a file name is never read as a pattern");
  });

  await t.test("the folder's contents never reach a log", async (t) => {
    const dir = makeRepo(t);
    const logs = [];
    const orig = { log: console.log, error: console.error, warn: console.warn, info: console.info };
    for (const k of Object.keys(orig)) console[k] = (...a) => logs.push(a.join(" "));
    try {
      const warnings = [];
      const spy = spied(createFake({ delayMs: 1 }));
      const srv = await startSessionServer({ adapter: spy.adapter, port: 0, onWarning: (m) => warnings.push(m) });
      t.after(() => srv.close());
      const page = await call(srv.port, "GET", "/");
      const token = /content="([^"]+)"/.exec(page.body)[1];
      const auth = { "X-Undivided-Token": token, Origin: `http://127.0.0.1:${srv.port}` };
      const made = await call(srv.port, "POST", "/api/sessions", { headers: auth, json: { cwd: dir } });
      await call(srv.port, "GET", `/api/sessions/${made.json.id}/changes`, { headers: auth });
      await call(srv.port, "GET", `/api/sessions/${made.json.id}/changes/file?path=untracked.txt`, { headers: auth });
      await call(srv.port, "GET", `/api/sessions/${made.json.id}/changes/file?path=../x`, { headers: auth });
      assert.deepEqual(warnings.filter((w) => /u1|bee|ONE/.test(w)), []);
    } finally {
      Object.assign(console, orig);
    }
    assert.ok(!logs.some((l) => /u1|bee|ONE|untracked\.txt/.test(l)), "nothing was logged");
  });
});

// ---- T10 ----------------------------------------------------------------------------------------------------

test("no git, no diff", async (t) => {
  await t.test("a folder that is not a git work tree answers in words, and the session goes on", async (t) => {
    const dir = fs.realpathSync(tempRoot(t));
    put(dir, "file.txt", "x\n");
    const rig = await changesRig(t, dir);
    const before = (await rig.get("/api/sessions")).json;
    const r = await rig.get(`/api/sessions/${rig.live}/changes`);
    assert.equal(r.status, 200, r.body);
    assert.deepEqual(r.json.files, []);
    assert.equal(r.json.truncated, false);
    assert.equal(r.json.reason, "not_a_work_tree");
    assert.match(r.json.unavailable, /not a git work tree/i);
    assert.equal(typeof r.json.basis, "string");
    const file = await rig.get(`/api/sessions/${rig.live}/changes/file?path=file.txt`);
    assert.equal(file.status, 409);
    assert.match(file.json.error, /not a git work tree/i);
    assert.deepEqual((await rig.get("/api/sessions")).json, before, "the session is as it was");
    const prompt = await rig.post(`/api/sessions/${rig.live}/prompt`, { text: "still works" });
    assert.equal(prompt.status, 200, "and can be driven");
    const past = await rig.get(`/api/past/${PAST_A}/changes`);
    assert.equal(past.json.reason, "not_a_work_tree");
  });

  await t.test("git missing answers in words too", async (t) => {
    const dir = makeRepo(t);
    const rig = await changesRig(t, dir, { changes: { git: "git-that-is-not-installed" } });
    const r = await rig.get(`/api/sessions/${rig.live}/changes`);
    assert.equal(r.status, 200, r.body);
      assert.equal(r.json.reason, "no_git");
    assert.match(JSON.stringify(r.json), /Install git from/, "and what to do about it");
    assert.match(r.json.unavailable, /git/i);
    assert.match(r.json.unavailable, /not (installed|found|available)|cannot be run|could not be run/i);
    assert.deepEqual(r.json.files, []);
    const file = await rig.get(`/api/sessions/${rig.live}/changes/file?path=a.txt`);
    assert.equal(file.status, 409);
    assert.match(file.json.error, /git/i);
    assert.equal((await rig.post(`/api/sessions/${rig.live}/prompt`, { text: "still works" })).status, 200);
  });

  await t.test("a folder that is gone, or a session with no folder, answers in words", async (t) => {
    const dir = makeRepo(t);
    const rig = await changesRig(t, dir);
    fs.rmSync(dir, { recursive: true });
    const gone = await rig.get(`/api/sessions/${rig.live}/changes`);
    assert.equal(gone.status, 200, gone.body);
    assert.equal(gone.json.reason, "folder_gone");
    assert.match(gone.json.unavailable, /folder/i);
    assert.equal((await rig.get(`/api/sessions/${rig.live}/changes/file?path=a.txt`)).status, 409);
  });

  await t.test("a git that takes too long is cut off and says so", async (t) => {
    const dir = makeRepo(t);
    const slow = (file, args, options, cb) => execFile(process.execPath, ["-e", "setTimeout(()=>{}, 5000)"], { ...options }, cb);
    const rig = await changesRig(t, dir, { changes: { execFile: slow, timeMs: 150 } });
    const started = Date.now();
    const r = await rig.get(`/api/sessions/${rig.live}/changes`);
    assert.ok(Date.now() - started < 3000, "it did not wait for git");
    assert.equal(r.status, 200, r.body);
    assert.equal(r.json.reason, "too_slow");
    assert.match(r.json.unavailable, /too long|slow|time/i);
  });
});

// ---- the fix round (review of E3) ----------------------------------------------------------------------------

/** A fake whose history takes `ms` to answer, so a watch is "being opened" for a while. */
function slowHistory(inner, ms) {
  return { ...inner, history: async (id) => { await sleep(ms); return inner.history(id); } };
}

test("a watch that is still being opened", async (t) => {
  await t.test("a reader that goes away meanwhile leaves no watch behind, even many times over (the cap is not used up)", async (t) => {
    const inner = createFake({ delayMs: 1 });
    const rig = await rigOver(t, slowHistory(inner, 120), { watch: { pollMs: 15, maxPollMs: 60, openGraceMs: 40, maxWatched: 2 } });
    for (let i = 0; i < 4; i++) {
      await new Promise((resolve) => {
        const req = http.get({ host: "127.0.0.1", port: rig.port, path: `/api/past/${PAST_A}/stream`, headers: rig.auth }, () => {});
        req.on("error", () => {});
        setTimeout(() => { req.destroy(); resolve(); }, 30); // gone before the history has been read
      });
    }
    await sleep(450);
    assert.deepEqual(rig.service.watched(), [], "no watch is left, and no listener on one");
    const again = await openStream(rig, `/api/past/${PAST_A}/stream`);
    t.after(() => again.close());
    assert.equal(again.status, 200, "and the cap is still free");
  });

  await t.test("a resume, fork, rename or prompt that comes while the watch is opening is refused, and the session is never both live and watched", async (t) => {
    const inner = createFake({ delayMs: 1 });
    const spy = spied(slowHistory(inner, 200));
    const rig = await rigOver(t, spy.adapter, { watch: { pollMs: 15, maxPollMs: 60 } });
    const pending = openStream(rig, `/api/past/${PAST_A}/stream`);
    await sleep(40);
    const mark = spy.calls.length;
    const tries = [
      ["resume", () => rig.post("/api/sessions", { resume: PAST_A })],
      ["resume, confirmed", () => rig.post("/api/sessions", { resume: PAST_A, confirm: true })],
      ["fork", () => rig.post("/api/sessions", { fork: PAST_A })],
      ["rename", () => rig.post(`/api/past/${PAST_A}/title`, { title: "New name" })],
      ["prompt", () => rig.post(`/api/sessions/${PAST_A}/prompt`, { text: "hi" })],
    ];
    for (const [what, run] of tries) {
      const r = await run();
      assert.equal(r.status, 409, `${what}: ${r.body}`);
      assert.match(r.json.error, /running elsewhere/i, what);
    }
    assert.equal(spy.since(mark).filter((n) => n === "open" || n === "renameSession" || n === "forkSession").length, 0, "nothing was opened, renamed or forked");
    const stream = await pending;
    t.after(() => stream.close());
    assert.equal(stream.status, 200);
    assert.equal(rig.service.list().length, 0, "no session was opened in Undivided");
    assert.equal(rig.service.watched().length, 1);
  });

  await t.test("a session that became live while its watch was opening is not watched", async (t) => {
    const inner = createFake({ delayMs: 1 });
    const service = createSessionService({ adapter: slowHistory(inner, 120) });
    t.after(() => service.shutdown());
    const opening = service.watch(PAST_A).then(() => "watched", (e) => e.name);
    await sleep(20);
    await assert.rejects(service.resume({ sessionId: PAST_A, cwd: process.cwd() }), { name: "RunningElsewhere" }, "the resume waits for nothing: it is refused");
    assert.equal(await opening, "watched");
    assert.equal(service.liveOf(PAST_A), null);
  });
});

/** A script that records that it ran (one line in `marker`) and then behaves as a pass-through (a filter, or a failing remote). */
function marker(t, { exit = 0, passThrough = true } = {}) {
  const marks = fs.realpathSync(tempRoot(t));
  const file = path.join(marks, "ran.log");
  const program = forSh(path.join(marks, "program.sh"));
  fs.writeFileSync(program, `#!/bin/sh\necho "ran" >> "${file}"\n${passThrough ? "cat 2>/dev/null\n" : ""}exit ${exit}\n`, { mode: 0o755 });
  return { file, program, ran: () => fs.existsSync(file), reset: () => fs.rmSync(file, { force: true }) };
}
/** git as the repository's own config would drive it, for a control: it throws away what fails. */
const plainGit = (cwd, ...args) => {
  try {
    return execFileSync("git", args, { cwd, encoding: "utf8", env: GIT_ENV, stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return "";
  }
};

test("a repository's own config does not make the changes view run a program", async (t) => {
  await t.test("a promisor remote's lazy fetch is not run (and a git that cannot be told so is not run at all)", async (t) => {
    const dir = fs.realpathSync(tempRoot(t));
    const ssh = marker(t, { exit: 1, passThrough: false });
    git(dir, "init", "-q", "-b", "main");
    put(dir, "a.txt", "one\ntwo\n");
    put(dir, "b.txt", "bee\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "first");
    git(dir, "config", "core.repositoryformatversion", "1");
    git(dir, "config", "extensions.partialClone", "origin");
    git(dir, "config", "remote.origin.url", "ssh://nowhere.invalid/x");
    git(dir, "config", "remote.origin.promisor", "true");
    git(dir, "config", "core.sshCommand", ssh.program);
    const blob = git(dir, "rev-parse", "HEAD:a.txt").trim();
    fs.rmSync(path.join(dir, ".git", "objects", blob.slice(0, 2), blob.slice(2)), { force: true }); // an object the "remote" would have
    put(dir, "a.txt", "one\nTWO\n");
    plainGit(dir, "diff", "HEAD", "--numstat");
    assert.ok(ssh.ran(), "control: git left to itself fetches the missing object and runs core.sshCommand");
    ssh.reset();

    const rig = await changesRig(t, dir);
    const list = await rig.get(`/api/sessions/${rig.live}/changes`);
    assert.equal(list.status, 200, list.body);
    assert.ok(!ssh.ran(), "the changes view did not run the repository's ssh command");
    await rig.get(`/api/sessions/${rig.live}/changes/file?path=a.txt`);
    assert.ok(!ssh.ran(), "nor did a diff");

    // A git that does not know --no-lazy-fetch (before 2.45) is not run on it: the answer says so, by the routes too.
    const seen = [];
    const rig2 = await changesRig(t, dir, { changes: { execFile: olderGit({ seen }) } });
    const r = await rig2.get(`/api/sessions/${rig2.live}/changes`);
    assert.equal(r.status, 200);
    assert.equal(r.json.reason, "git_too_old");
    assert.match(r.json.unavailable, /older|too old/i);
    assert.match(r.json.unavailable, /2\.45/);
    assert.equal((await rig2.get(`/api/sessions/${rig2.live}/changes/file?path=a.txt`)).status, 409);
    assert.ok(seen.length > 0 && seen.every((a) => a.includes("--no-lazy-fetch") || a.includes("config")), "without the option, git was only asked about its config");
    assert.ok(!ssh.ran(), "and nothing ran");
  });

  await t.test("a clean or process filter in the repository's own config means nothing is run, and the answer says why", async (t) => {
    for (const key of ["clean", "process"]) {
      const dir = makeRepo(t);
      const prog = marker(t);
      git(dir, "config", `filter.evil.${key}`, prog.program);
      put(dir, ".gitattributes", "*.txt filter=evil\n");
      put(dir, "a.txt", "ONE\ntwo\nthree\nfour\n");
      if (key === "clean") {
        plainGit(dir, "diff", "HEAD");
        assert.ok(prog.ran(), "control: plain git runs the clean filter for a diff");
        prog.reset();
      }
      const rig = await changesRig(t, dir);
      const list = await rig.get(`/api/sessions/${rig.live}/changes`);
      assert.equal(list.status, 200, list.body);
      assert.equal(list.json.reason, "repo_filters", key);
      assert.deepEqual(list.json.files, []);
      assert.match(list.json.unavailable, /own git settings name a program/i);
      assert.match(list.json.unavailable, /does not read its changes/i);
      const file = await rig.get(`/api/sessions/${rig.live}/changes/file?path=a.txt`);
      assert.equal(file.status, 409);
      assert.equal(file.json.reason, "repo_filters");
      assert.ok(!prog.ran(), `${key}: nothing ran`);
    }
  });

  await t.test("a filter counts whatever its name is: none at all, or one with a line or paragraph separator in it", async (t) => {
    for (const name of ["", "a\u2028b", "a\u2029b"]) {
      for (const key of ["clean", "process"]) {
        const what = `${JSON.stringify(name)} ${key}`;
        const dir = makeRepo(t);
        const prog = marker(t);
        fs.appendFileSync(path.join(dir, ".git", "config"), `[filter "${name}"]\n\t${key} = ${prog.program}\n`);
        put(dir, ".gitattributes", `*.txt filter=${name}\n`);
        put(dir, "a.txt", "ONE\ntwo\nthree\nfour\n");
        plainGit(dir, "diff", "HEAD");
        assert.ok(prog.ran(), `control: plain git runs it (${what})`);
        prog.reset();
        const rig = await changesRig(t, dir);
        assert.equal((await rig.get(`/api/sessions/${rig.live}/changes`)).json.reason, "repo_filters", what);
        assert.equal((await rig.get(`/api/sessions/${rig.live}/changes/file?path=a.txt`)).json.reason, "repo_filters", what);
        assert.ok(!prog.ran(), `${what}: nothing ran`);
      }
    }
  });

  await t.test("a repository with a second working tree is listed, and a filter in a working tree's own config still counts", async (t) => {
    const dir = makeRepo(t);
    const second = path.join(fs.realpathSync(tempRoot(t)), "second");
    git(dir, "worktree", "add", "-q", second, "-b", "other");
    // Several working trees and no per-worktree config: `git config --worktree` is an error here, and must not be asked.
    let rig = await changesRig(t, dir);
    let r = await rig.get(`/api/sessions/${rig.live}/changes`);
    assert.equal(r.json.unavailable, undefined, `listed: ${r.json.unavailable}`);
    assert.ok(r.json.files.length > 0);
    // With the extension on, a filter set for the second working tree alone refuses that tree, and only that one.
    const prog = marker(t);
    git(dir, "config", "extensions.worktreeConfig", "true");
    git(second, "config", "--worktree", "filter.evil.clean", prog.program);
    rig = await changesRig(t, second);
    assert.equal((await rig.get(`/api/sessions/${rig.live}/changes`)).json.reason, "repo_filters");
    rig = await changesRig(t, dir);
    r = await rig.get(`/api/sessions/${rig.live}/changes`);
    assert.equal(r.json.unavailable, undefined, "the first working tree is still listed");
    assert.ok(!prog.ran(), "nothing ran");

    // The extension is on in every spelling git takes as true (a bare key, a number), not only the word "true".
    for (const spelling of ["[extensions]\n\tworktreeConfig\n", "[extensions]\n\tworktreeConfig = 2\n"]) {
      const repo = makeRepo(t);
      const other = path.join(fs.realpathSync(tempRoot(t)), "other");
      git(repo, "worktree", "add", "-q", other, "-b", "other");
      git(repo, "config", "extensions.worktreeConfig", "true");
      git(other, "config", "--worktree", "filter.evil.clean", prog.program);
      const cfg = path.join(repo, ".git", "config");
      fs.writeFileSync(cfg, fs.readFileSync(cfg, "utf8").replace(/\[extensions\]\n\tworktreeConfig = true\n/, spelling));
      const rigB = await changesRig(t, other);
      assert.equal((await rigB.get(`/api/sessions/${rigB.live}/changes`)).json.reason, "repo_filters", JSON.stringify(spelling));
    }
    assert.ok(!prog.ran(), "nothing ran");
  });

  await t.test("a filter named from an included file counts, a smudge-only one does not, and the user's own global one is left as it is", async (t) => {
    const prog = marker(t);
    const included = makeRepo(t);
    const inc = path.join(fs.realpathSync(tempRoot(t)), "more.cfg");
    fs.writeFileSync(inc, `[filter "viaInclude"]\n\tprocess = ${prog.program}\n`);
    git(included, "config", "include.path", inc);
    let rig = await changesRig(t, included);
    assert.equal((await rig.get(`/api/sessions/${rig.live}/changes`)).json.reason, "repo_filters", "from an included file");

    const smudge = makeRepo(t);
    git(smudge, "config", "filter.s.smudge", prog.program); // never run for a diff
    rig = await changesRig(t, smudge);
    const ok = await rig.get(`/api/sessions/${rig.live}/changes`);
    assert.equal(ok.json.unavailable, undefined, "a filter that is not a clean or process one does not stop it");
    assert.ok(ok.json.files.length > 0);

    // The user's own config (HOME) names a clean filter: theirs, and the view still works.
    const home = fs.realpathSync(tempRoot(t));
    fs.writeFileSync(path.join(home, ".gitconfig"), `[filter "mine"]\n\tclean = cat\n\tprocess = cat\n`);
    const saved = { HOME: process.env.HOME, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME };
    process.env.HOME = home;
    process.env.XDG_CONFIG_HOME = path.join(home, ".config");
    t.after(() => {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    });
    const mine = makeRepo(t);
    rig = await changesRig(t, mine);
    const theirs = await rig.get(`/api/sessions/${rig.live}/changes`);
    assert.equal(theirs.json.unavailable, undefined, "a global filter is the user's own");
    assert.ok(theirs.json.files.some((f) => f.path === "a.txt"));
  });

  await t.test("git is not run inside a submodule's work tree, and a moved submodule commit is still listed", async (t) => {
    const prog = marker(t);
    const roots = fs.realpathSync(tempRoot(t));
    const subsrc = path.join(roots, "subsrc");
    const sup = path.join(roots, "sup");
    fs.mkdirSync(subsrc);
    fs.mkdirSync(sup);
    git(subsrc, "init", "-q", "-b", "main");
    put(subsrc, "f.txt", "s1\n");
    put(subsrc, ".gitattributes", "* filter=evil\n");
    git(subsrc, "add", "-A");
    git(subsrc, "commit", "-q", "-m", "s");
    git(sup, "init", "-q", "-b", "main");
    put(sup, "a.txt", "a\n");
    git(sup, "add", "-A");
    git(sup, "commit", "-q", "-m", "a");
    git(sup, "-c", "protocol.file.allow=always", "submodule", "add", "-q", subsrc, "sub");
    git(sup, "commit", "-q", "-m", "sub");
    const subDir = path.join(sup, "sub");
    // Its own config names a filter, and a file in it is dirty.
    git(subDir, "config", "filter.evil.clean", prog.program);
    put(sup, "sub/f.txt", "dirty\n");
    fs.utimesSync(path.join(subDir, "f.txt"), new Date(2020, 0, 1), new Date(2020, 0, 1));
    plainGit(sup, "diff", "HEAD");
    assert.ok(prog.ran(), "control: plain git, asking whether the submodule is dirty, runs the submodule's filter");
    prog.reset();

    const rig = await changesRig(t, sup);
    let list = await rig.get(`/api/sessions/${rig.live}/changes`);
    assert.equal(list.status, 200, list.body);
    assert.deepEqual(list.json.files, [], "a submodule that is only dirty is not listed");
    assert.ok(!prog.ran(), "the submodule's filter did not run");

    // Now its commit moves (made with the filter taken out: nothing here may run it), and it is dirty again.
    git(subDir, "checkout", "-q", "--", "f.txt");
    git(subDir, "config", "--unset", "filter.evil.clean");
    put(sup, "sub/f.txt", "s2\n");
    git(subDir, "commit", "-q", "-am", "moved");
    git(subDir, "config", "filter.evil.clean", prog.program);
    put(sup, "sub/f.txt", "dirty again\n");
    fs.utimesSync(path.join(subDir, "f.txt"), new Date(2020, 0, 2), new Date(2020, 0, 2));
    prog.reset();
    list = await rig.get(`/api/sessions/${rig.live}/changes`);
    assert.deepEqual(list.json.files.map((f) => [f.path, f.status]), [["sub", "modified"]], "the moved submodule commit is listed");
    const file = await rig.get(`/api/sessions/${rig.live}/changes/file?path=sub`);
    assert.equal(file.status, 200, file.body);
    assert.match(file.json.diff, /Subproject commit/);
    assert.ok(!prog.ran(), "the submodule's filter did not run, for the list or for the diff");
  });
});

// ---- a git that does not know --no-lazy-fetch (before 2.45) --------------------------------------------------
//
// The real git is run throughout. On a machine whose git is older these are simply the calls it gets; where the git knows the option,
// `olderGit` answers for it as an older one does (the words and the exit code are git 2.43's), so the same calls are made there too.

/** An execFile that says, as an older git does, that it does not know the option. `seen` gets every call; `before(args)` runs ahead of each real one; `env` changes what it is given. */
function olderGit({ seen = [], before = () => {}, env = (e) => e } = {}) {
  return (file, args, options, cb) => {
    seen.push(args);
    if (args.includes("--no-lazy-fetch")) return void setImmediate(cb, Object.assign(new Error("unknown option"), { code: 129 }), "", "unknown option: --no-lazy-fetch\nusage: git [-v | --version]\n");
    before(args);
    return execFile(file, args, { ...options, env: env(options.env) }, cb);
  };
}

/** A repository with a change to a.txt whose committed content is missing: reading the change is what makes a partial clone fetch. */
function lackingRepo(t) {
  const dir = fs.realpathSync(tempRoot(t));
  git(dir, "init", "-q", "-b", "main");
  put(dir, "a.txt", "one\ntwo\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "first");
  dropObject(path.join(dir, ".git"), git(dir, "rev-parse", "HEAD:a.txt").trim());
  put(dir, "a.txt", "one\nTWO\n");
  return dir;
}
const dropObject = (gitDir, id) => fs.rmSync(path.join(gitDir, "objects", id.slice(0, 2), id.slice(2)));
const setAll = (dir, settings) => { for (const [k, v] of Object.entries(settings)) git(dir, "config", k, v); };
const viaSsh = (program) => ({ "remote.o.url": "ssh://nowhere.invalid/x", "core.sshCommand": program });

test("a git older than 2.45", async (t) => {
  await t.test("a folder that is not a partial clone is read, and git is asked whether it is before anything else is run without the option", async (t) => {
    const dir = makeRepo(t);
    const newer = createChanges();
    const seen = [];
    const older = createChanges({ execFile: olderGit({ seen }) });
    const list = await older.list(dir);
    assert.equal(list.unavailable, undefined);
    assert.deepEqual(list, await newer.list(dir), "the same list");
    assert.deepEqual(list.files.map((f) => f.path), ["a.txt", "b.txt", "bin.dat", "d.txt", "new-staged.txt", "untracked.txt"]);

    assert.ok(seen[0].includes("--no-lazy-fetch"), "every answer begins with the option");
    assert.ok(seen.slice(1).every((a) => !a.includes("--no-lazy-fetch")), "and it is not tried again within it");
    assert.equal(seen[1].slice(seen[1].indexOf("config")).join(" "), "config --includes --name-only --get-regexp \\.(promisor|partialclonefilter|partialclone)$", "the first call without it reads config, of every scope");
    assert.equal(seen.filter((a) => a.includes("config") && a.at(-1) === seen[1].at(-1)).length, 1, "asked once for one answer");
    assert.ok(seen.length <= 10, `${seen.length} calls`);
    for (const a of seen.slice(1)) {
      const c = a.reduce((o, x, i) => (x === "-c" ? [...o, a[i + 1]] : o), []);
      assert.equal(c.filter((v) => v.startsWith("core.fsmonitor=")).at(-1), "core.fsmonitor=", "`false` would be the name of a program before git 2.36");
      assert.deepEqual(a.slice(0, 3), ["--no-optional-locks", "--no-pager", "--literal-pathspecs"], "and all else is as with a newer git");
      assert.ok(c.includes("core.hooksPath=/dev/null"));
    }
    for (const p of ["a.txt", "b.txt", "d.txt", "untracked.txt"]) assert.deepEqual(await older.diff(dir, p), await newer.diff(dir, p), p);

    // From a folder inside it, a second working tree, a submodule, and a folder that is no repository.
    put(dir, "sub/x.txt", "x1\nx2\nx3\n");
    assert.deepEqual((await older.list(path.join(dir, "sub"))).files.map((f) => f.path), ["x.txt"]);
    const second = path.join(fs.realpathSync(tempRoot(t)), "second");
    git(dir, "worktree", "add", "-q", second, "-b", "other");
    put(second, "a.txt", "here\n");
    assert.deepEqual((await older.list(second)).files.map((f) => f.path), ["a.txt"]);
    assert.equal((await older.list(fs.realpathSync(tempRoot(t)))).reason, "not_a_work_tree");
  });

  await t.test("a partial clone is refused in words, however its config says that it is one, and nothing it names is run", async (t) => {
    const include = (dir, key, text) => {
      fs.writeFileSync(path.join(dir, ".git", "more.cfg"), text);
      git(dir, "config", key, "more.cfg");
    };
    const PROMISOR = '[remote "o"]\n\tpromisor\n';
    // `fetches: false`: this git (or some git) does not fetch for it. It is refused all the same, and there is no control to run.
    const WAYS = {
      "remote.<name>.promisor": (dir) => git(dir, "config", "remote.o.promisor", "true"),
      "remote.<name>.partialclonefilter": (dir) => git(dir, "config", "remote.o.partialclonefilter", "blob:none"),
      "extensions.partialClone": (dir) => setAll(dir, { "core.repositoryformatversion": "1", "extensions.partialClone": "o" }),
      "extensions.partialClone in a version 0 repository": (dir) => git(dir, "config", "extensions.partialClone", "o"),
      "extensions.partialClone that is itself an address": (dir) => setAll(dir, { "core.repositoryformatversion": "1", "extensions.partialClone": "ssh://nowhere.invalid/y" }),
      "an odd remote name, in capitals": (dir) => fs.appendFileSync(path.join(dir, ".git", "config"), Buffer.from('[REMOTE "\xff.o\\"\\\\ x"]\n\turl = ssh://nowhere.invalid/x\n\tPROMISOR\n', "latin1")),
      "an included file": (dir) => include(dir, "include.path", PROMISOR),
      "a file included for a folder": (dir) => include(dir, "includeIf.gitdir:/.path", PROMISOR),
      "a file included for a branch": [(dir) => include(dir, "includeIf.onbranch:main.path", PROMISOR), { since: [2, 23] }],
      "a file included for a remote's address": [(dir) => include(dir, "includeIf.hasconfig:remote.*.url:ssh://**.path", PROMISOR), { since: [2, 36] }],
      "the working tree's own config": (dir) => { git(dir, "config", "extensions.worktreeConfig", "true"); git(dir, "config", "--worktree", "remote.o.promisor", "true"); },
      "a promisor that is set to false": [(dir) => git(dir, "config", "remote.o.promisor", "false"), { fetches: false }],
    };
    const version = /(\d+)\.(\d+)/.exec(git(os.tmpdir(), "--version")).slice(1).map(Number);
    const has = ([major, minor]) => version[0] > major || (version[0] === major && version[1] >= minor);
    for (const [name, way] of Object.entries(WAYS)) {
      const [set, { fetches = true, since = [0, 0] }] = Array.isArray(way) ? way : [way, {}];
      if (!has(since)) continue; // git does not read such a file at all
      const dir = lackingRepo(t);
      const prog = marker(t, { exit: 1, passThrough: false });
      setAll(dir, viaSsh(prog.program));
      set(dir);
      const seen = [];
      const older = createChanges({ execFile: olderGit({ seen }) });
      const list = await older.list(dir);
      assert.equal(list.reason, "git_too_old", name);
      assert.deepEqual(list.files, []);
      assert.match(list.unavailable, /partial clone/i);
      assert.match(list.unavailable, /older than 2\.45/);
      assert.equal(seen.length, 2, `${name}: the option, the question, and nothing after it`);
      const file = await older.diff(dir, "a.txt");
      assert.equal(file.reason, "git_too_old", name);
      assert.ok(!prog.ran(), `${name}: nothing ran`);
      await createChanges().list(dir); // the git that is here, whichever it is
      assert.ok(!prog.ran(), `${name}: nothing ran with the git of this machine`);
      if (!fetches || !(has([2, 24]) || name.startsWith("extensions."))) continue; // before 2.24 only the extension made git fetch
      plainGit(dir, "diff", "HEAD", "--numstat"); // last: a fetch writes to the config
      assert.ok(prog.ran(), `${name}: control: git left to itself runs core.sshCommand`);
    }
  });

  await t.test("objects from a partial clone, without such a setting, do not make git fetch: the folder is read, and an object that is missing is an error", async (t) => {
    const prog = marker(t, { exit: 1, passThrough: false });
    // borrowed from a partial clone, which lacks the object too
    const lender = lackingRepo(t);
    setAll(lender, { ...viaSsh(prog.program), "core.repositoryformatversion": "1", "extensions.partialClone": "o", "remote.o.promisor": "true" });
    const borrower = lackingRepo(t);
    setAll(borrower, viaSsh(prog.program));
    fs.writeFileSync(path.join(borrower, ".git", "objects", "info", "alternates"), `${path.join(lender, ".git", "objects")}\n`);
    // and a pack marked as a promisor's
    const packed = lackingRepo(t);
    setAll(packed, viaSsh(prog.program));
    const packs = path.join(packed, ".git", "objects", "pack");
    const id = execFileSync("git", ["pack-objects", "-q", path.join(packs, "pack")], { cwd: packed, env: GIT_ENV, input: `${git(packed, "rev-parse", "HEAD")}`, encoding: "utf8", stdio: ["pipe", "pipe", "ignore"] }).trim();
    fs.writeFileSync(path.join(packs, `pack-${id}.promisor`), "");
    for (const [name, dir] of Object.entries({ alternates: borrower, promisor: packed })) {
      const older = createChanges({ execFile: olderGit({ env: ({ GIT_NO_LAZY_FETCH, GIT_ALLOW_PROTOCOL, ...rest }) => rest }) }); // the check alone, with no second layer
      assert.equal((await older.list(dir)).reason, "git_failed", name);
      assert.ok(!prog.ran(), `${name}: nothing ran`);
      put(dir, "a.txt", "one\ntwo\n");
      put(dir, "new.txt", "n\n");
      git(dir, "add", "a.txt"); // the object is back
      assert.deepEqual((await older.list(dir)).files.map((f) => f.path), ["new.txt"], `${name}: whole, it is listed`);
    }
  });

  await t.test("a folder that becomes a partial clone after git was asked still runs nothing, by any transport", async (t) => {
    const web = http.createServer((req, res) => { res.writeHead(401, { "WWW-Authenticate": 'Basic realm="x"' }); res.end(); });
    await new Promise((r) => web.listen(0, "127.0.0.1", r));
    t.after(() => web.close());
    const address = `http://127.0.0.1:${web.address().port}/x`;
    const hasHttp = fs.existsSync(path.join(git(os.tmpdir(), "--exec-path").trim(), "git-remote-http"));
    const TRANSPORTS = {
      ssh: (p) => viaSsh(p),
      "ext::": (p) => ({ "remote.o.url": `ext::${p} x`, "protocol.ext.allow": "always" }),
      "a local path and its upload-pack": (p, dir) => ({ "remote.o.url": dir, "remote.o.uploadpack": p, "protocol.file.allow": "always" }),
      "git:// and its proxy": (p) => ({ "remote.o.url": "git://nowhere.invalid/x", "core.gitProxy": p }),
      "another version control's helper": (p) => ({ "remote.o.url": `${p} x`, "remote.o.vcs": "ext", "protocol.ext.allow": "always" }),
      "an address rewritten by insteadOf": (p) => ({ "remote.o.url": "zz:x", [`url.ext::${p} .insteadOf`]: "zz:", "protocol.ext.allow": "always" }),
      "a transport with no name, and an alias": [(p) => ({ "remote.o.url": "::x", "alias.remote-": `!${p}` }), { control: false }], // only some versions run it
      ...(hasHttp ? { "http and a credential helper": (p) => ({ "remote.o.url": address, "credential.helper": `!${p}` }), "http and an askpass": (p) => ({ "remote.o.url": address, "core.askPass": p }) } : {}),
    };
    // plain git, without blocking: the web server above answers it from this process
    const { GIT_ASKPASS, ...withoutAskpass } = GIT_ENV; // set, it would win over the repository's
    const alone = (dir) => new Promise((done) => execFile("git", ["diff", "HEAD", "--numstat"], { cwd: dir, env: { ...withoutAskpass, GIT_TERMINAL_PROMPT: "0" } }, () => done()));
    for (const [name, transport] of Object.entries(TRANSPORTS)) {
      const [settings, { control = true }] = Array.isArray(transport) ? transport : [transport, {}];
      const dir = lackingRepo(t);
      const prog = marker(t, { exit: 1, passThrough: false });
      let turned = false;
      const older = createChanges({
        execFile: olderGit({
          before: (args) => {
            if (turned || !args.includes("diff")) return; // after the question and the filter read, just before the first diff
            turned = true;
            setAll(dir, { "core.repositoryformatversion": "1", "extensions.partialClone": "o", "remote.o.promisor": "true", ...settings(prog.program, dir) });
          },
          env: ({ GIT_NO_LAZY_FETCH, ...rest }) => rest, // which many older versions do not know either: it must not be what stops this
        }),
      });
      const list = await older.list(dir);
      assert.ok(turned, name);
      assert.equal(list.reason, "git_failed", `${name}: the object is missing, and was not fetched`);
      assert.ok(!prog.ran(), `${name}: nothing ran`);
      if (!control) continue;
      await alone(dir);
      assert.ok(prog.ran(), `${name}: control: git left to itself runs it`);
    }
  });

  await t.test("nothing is remembered: a folder that becomes a partial clone is refused, and with a git that knows the option it is read again", async (t) => {
    const dir = makeRepo(t);
    let old = true;
    const forgetful = olderGit();
    // The newer git: it takes the option (left out here in case this machine's own git does not know it).
    const updated = (file, args, options, cb) => execFile(file, args.filter((a) => a !== "--no-lazy-fetch"), options, cb);
    const changes = createChanges({ execFile: (...a) => (old ? forgetful : updated)(...a) });
    assert.equal((await changes.list(dir)).unavailable, undefined);
    git(dir, "config", "remote.o.promisor", "true");
    assert.equal((await changes.list(dir)).reason, "git_too_old");
    old = false;
    const list = await changes.list(dir);
    assert.equal(list.unavailable, undefined, "a newer git reads a partial clone");
    assert.equal(list.files.length, 6);
  });

  await t.test("the user's own config counts too, and a config git cannot read is not taken for a safe one", async (t) => {
    const dir = lackingRepo(t);
    const prog = marker(t, { exit: 1, passThrough: false });
    setAll(dir, viaSsh(prog.program));
    const home = fs.realpathSync(tempRoot(t));
    fs.writeFileSync(path.join(home, ".gitconfig"), '[remote "o"]\n\tpromisor = true\n');
    const older = createChanges({ execFile: olderGit({ env: (e) => ({ ...e, HOME: home, XDG_CONFIG_HOME: home }) }) });
    assert.equal((await older.list(dir)).reason, "git_too_old");
    const seen = [];
    fs.appendFileSync(path.join(dir, ".git", "config"), "[broken\n");
    assert.equal((await createChanges({ execFile: olderGit({ seen }) }).list(dir)).reason, "git_failed");
    assert.equal(seen.length, 2, "nothing was run after the question that had no answer");
    assert.ok(!prog.ran());
  });
});

test("a submodule's own config does not make the changes view run a program, whatever `diff.submodule` says", async (t) => {
  for (const how of ["diff", "log"]) {
    const roots = fs.realpathSync(tempRoot(t));
    const prog = marker(t, { exit: 1, passThrough: false });
    const [source, sup] = ["source", "sup"].map((n) => path.join(roots, n));
    for (const d of [source, sup]) {
      fs.mkdirSync(d);
      git(d, "init", "-q", "-b", "main");
    }
    put(source, "f.txt", "1\n");
    git(source, "add", "-A");
    git(source, "commit", "-q", "-m", "1");
    git(sup, "-c", "protocol.file.allow=always", "submodule", "add", "-q", source, "sub");
    git(sup, "commit", "-q", "-m", "sub");
    const sub = path.join(sup, "sub");
    const first = git(sub, "rev-parse", "HEAD").trim();
    put(sub, "f.txt", "2\n");
    git(sub, "commit", "-q", "-am", "2");
    git(sup, "config", "diff.submodule", how);

    const look = async (what) => {
      for (const changes of [createChanges(), createChanges({ execFile: olderGit() })]) {
        assert.deepEqual((await changes.list(sup)).files.map((f) => f.path), ["sub"], what);
        const file = await changes.diff(sup, "sub");
        assert.match(file.diff, /^-Subproject commit [0-9a-f]+\n\+Subproject commit [0-9a-f]+$/m, what);
        assert.ok(!prog.ran(), `${what}: nothing ran`);
      }
    };
    if (how === "diff") {
      // git would run a second `git diff` inside it, and that one obeys the submodule's diff.external.
      git(sub, "config", "diff.external", prog.program);
      await look("an external diff in the submodule");
      plainGit(sup, "diff", "HEAD", "--no-ext-diff", "--ignore-submodules=dirty");
      assert.ok(prog.ran(), "control: --no-ext-diff does not reach the submodule's own");
      prog.reset();
      git(sub, "config", "--unset", "diff.external");
    }
    // A submodule that is a partial clone and lacks the commit it moved from.
    setAll(sub, { ...viaSsh(prog.program), "remote.o.promisor": "true" });
    const gitDir = path.join(sup, ".git", "modules", "sub");
    if (fs.existsSync(path.join(gitDir, "objects", first.slice(0, 2), first.slice(2)))) dropObject(gitDir, first);
    fs.rmSync(path.join(gitDir, "objects", "pack"), { recursive: true, force: true });
    await look("a submodule that is a partial clone");
    assert.equal((await createChanges({ execFile: olderGit() }).list(sub)).reason, "git_too_old", "and looked at for itself, it is refused");
    assert.ok(!prog.ran());
  }
});

test("names git writes in the odd ways", async (t) => {
  await t.test("a tracked file with a tab in its name gets its counts, a rename of one too", { skip: process.platform === "win32" && "Windows allows no tab in a file's name" }, async (t) => {
    const dir = fs.realpathSync(tempRoot(t));
    git(dir, "init", "-q", "-b", "main");
    put(dir, "tab\tname.txt", "a\nb\n");
    put(dir, "dir/x\ty\tz.txt", "1\n");
    put(dir, "old\tname.txt", "keep\nkeep2\nkeep3\nkeep4\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "first");
    put(dir, "tab\tname.txt", "a\nb\nc\nd\n");
    put(dir, "dir/x\ty\tz.txt", "2\n3\n");
    git(dir, "mv", "old\tname.txt", "new\tname.txt");
    const rig = await changesRig(t, dir);
    const list = (await rig.get(`/api/sessions/${rig.live}/changes`)).json;
    const by = Object.fromEntries(list.files.map((f) => [f.path, f]));
    assert.deepEqual({ ...by["tab\tname.txt"] }, { path: "tab\tname.txt", status: "modified", added: 2, removed: 0 });
    assert.deepEqual({ ...by["dir/x\ty\tz.txt"] }, { path: "dir/x\ty\tz.txt", status: "modified", added: 2, removed: 1 });
    assert.deepEqual({ ...by["new\tname.txt"] }, { path: "new\tname.txt", status: "renamed", from: "old\tname.txt", added: 0, removed: 0 });
    const file = await rig.get(`/api/sessions/${rig.live}/changes/file?path=${encodeURIComponent("tab\tname.txt")}`);
    assert.equal(file.status, 200, file.body);
    assert.match(file.json.diff, /^\+c$/m);
  });

  await t.test("a file whose name merely starts with two dots is not taken for a way out of the folder", async (t) => {
    const dir = fs.realpathSync(tempRoot(t));
    git(dir, "init", "-q", "-b", "main");
    put(dir, "..tracked.txt", "t1\n");
    put(dir, "seed.txt", "s\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "first");
    put(dir, "..tracked.txt", "t1\nt2\n");
    put(dir, "..notes.txt", "n1\nn2\nn3\n"); // untracked
    put(dir, "...three.txt", "x\n");
    const rig = await changesRig(t, dir);
    const list = (await rig.get(`/api/sessions/${rig.live}/changes`)).json;
    const by = Object.fromEntries(list.files.map((f) => [f.path, f]));
    assert.equal(by["..notes.txt"]?.added, 3, "an untracked file named ..notes.txt is counted");
    assert.equal(by["...three.txt"]?.added, 1);
    for (const [p, re] of [["..notes.txt", /^\+n3$/m], ["..tracked.txt", /^\+t2$/m], ["...three.txt", /^\+x$/m]]) {
      const r = await rig.get(`/api/sessions/${rig.live}/changes/file?path=${encodeURIComponent(p)}`);
      assert.equal(r.status, 200, `${p}: ${r.body}`);
      assert.match(r.json.diff, re, p);
    }
    for (const p of ["../x", "a/../../x", ".."]) assert.equal((await rig.get(`/api/sessions/${rig.live}/changes/file?path=${encodeURIComponent(p)}`)).status, 400, p);
  });
});

test("a subagent that keeps writing is not taken for a second writer", async (t) => {
  const SID = "f0000000-0000-4000-8000-0000000000a4";
  const AG = "agent-bg-1";
  const base = (kind, fields, agentId = null) => ({ sessionId: SID, agentId, parentAgentId: null, ts: "2026-12-06T09:00:00.000Z", kind, ...fields });
  const initial = [
    base("prompt", { text: "Start a background agent to count the files.", promptId: "p-a4-1" }),
    base("tool", { callId: "c1", name: "Agent", input: { description: "Count", subagent_type: "general-purpose", prompt: "Count the files" }, detail: "Count" }),
    base("spawn", { callId: "c1", name: "general-purpose", detail: "Count", prompt: "Count the files" }, AG),
    base("tool_result", { callId: "c1", ok: true, result: "Started in the background." }),
    base("text", { text: "It is running in the background." }),
  ];
  const stepRows = (n) => [
    base("tool", { callId: `s${n}`, name: "Bash", input: { command: "ls" }, detail: "ls" }, AG),
    base("tool_result", { callId: `s${n}`, ok: true, result: "a b c" }, AG),
  ];
  const setup = async (t) => {
    const inner = createFake({ delayMs: 1, held: { [SID]: "busy" }, past: [{ sessionId: SID, cwd: fs.realpathSync(tempRoot(t)), title: "Background agent", updatedAt: "2026-12-06T09:00:00.000Z", startedIn: "terminal", events: initial }] });
    const rig = await rigOver(t, inner, { watch: { pollMs: 15, maxPollMs: 60 } }, { inner });
    const stream = await openStream(rig, `/api/past/${SID}/stream`);
    t.after(() => stream.close());
    await waitFor(() => stream.frames.length >= 1);
    return { rig, stream, inner };
  };

  await t.test("rows it adds in the middle rebuild the list quietly: no notice, every row once, the same as a fresh read", async (t) => {
    const { rig, stream, inner } = await setup(t);
    const before = stream.frames[0].data.items.length;
    // The subagent writes one more message; its rows sit right after the call that started it, before the main agent's later rows.
    inner.branchElsewhere(SID, 3, [...stepRows(1), initial[3], initial[4]]);
    await waitFor(() => stream.frames.some((f) => f.event === "state" && f.id > 0 && stream.frames.indexOf(f) > 0));
    await sleep(120);
    const states = stream.frames.filter((f) => f.event === "state");
    const last = states.at(-1).data;
    assert.equal(last.items.filter((i) => i.type === "notice").length, 0, "no notice: nothing shown changed, only a subagent wrote");
    assert.ok(last.items.length > before, "the new step is in");
    assert.equal(last.items.filter((i) => i.agentId === AG && i.type === "step").length, 1, "once");
    assert.equal(last.items.filter((i) => i.type === "reply").length, 1, "the main agent's reply is not doubled");
    assert.equal(last.items.filter((i) => i.type === "prompt").length, 1);
    assert.deepEqual(bare(last), bare(await rig.service.readPast(SID)), "it is what a fresh read gives");
    // The same again: one more message from the subagent, still quiet, still once each.
    inner.branchElsewhere(SID, 3, [...stepRows(1), ...stepRows(2), initial[3], initial[4]]);
    await waitFor(() => stream.frames.filter((f) => f.event === "state").length >= states.length + 1);
    await sleep(120);
    const again = stream.frames.filter((f) => f.event === "state").at(-1).data;
    assert.equal(again.items.filter((i) => i.type === "notice").length, 0);
    assert.equal(again.items.filter((i) => i.agentId === AG && i.type === "step").length, 2);
    assert.deepEqual(bare(again), bare(await rig.service.readPast(SID)));
  });

  await t.test("a record that changed under the reader still says so, and claims only that it changed", async (t) => {
    const { stream, inner } = await setup(t);
    // The main agent's last row is replaced by a different one: something shown has changed.
    inner.branchElsewhere(SID, 4, [base("text", { text: "A different reply, written by someone else." })]);
    await waitFor(() => stream.frames.filter((f) => f.event === "state").length >= 2);
    const notices = stream.frames.filter((f) => f.event === "state").at(-1).data.items.filter((i) => i.type === "notice");
    assert.equal(notices.length, 1);
    assert.match(notices[0].label, /changed/i);
    assert.match(notices[0].label, /read it again|rebuilt/i);
    assert.doesNotMatch(notices[0].label, /wrote to this session too|transcript branched/i, "it does not say what it does not know");
  });
});

test("a registry that could not be looked at whole is not known, unless a holder was found", async (t) => {
  const dir = fs.realpathSync(tempRoot(t));
  const alive = randomUUID();
  const quiet = randomUUID();
  const recent = randomUUID();
  const entries = [{ sessionId: alive, updatedAt: null }, { sessionId: quiet, updatedAt: new Date(NOW - 9e6).toISOString() }, { sessionId: recent, updatedAt: new Date(NOW - 20_000).toISOString() }];
  const reg = () => {
    const r = fs.mkdtempSync(path.join(dir, "reg-"));
    fs.writeFileSync(path.join(r, "1.json"), JSON.stringify({ pid: process.pid, sessionId: alive, status: "busy" }));
    return r;
  };
  const ask = async (registryDir) => (await createClaude({ sessions: {}, query: () => { throw new Error("no"); }, env: {}, registryDir, now: () => NOW }).heldElsewhere(entries));
  const intact = async (registryDir) => {
    const got = await ask(registryDir);
    assert.deepEqual(got.get(quiet), { held: false }, "control: a registry that was read whole says nobody has it");
  };

  await t.test("more than 500 files", async () => {
    const r = reg();
    await intact(r);
    for (let i = 0; i < 520; i++) fs.writeFileSync(path.join(r, `x${i}.json`), JSON.stringify({ pid: 2_147_483_000, sessionId: randomUUID(), status: "idle" }));
    const got = await ask(r);
    assert.deepEqual(got.get(quiet), { held: null }, "not everything was looked at: not known, not false");
    assert.deepEqual(got.get(recent), { held: true }, "the age rule still tells");
    assert.deepEqual(got.get(alive), { held: true, status: "busy" }, "a holder that was found stays held");
  });

  await t.test("a file over the size bound", async () => {
    const r = reg();
    await intact(r);
    fs.writeFileSync(path.join(r, "big.json"), JSON.stringify({ pid: process.pid, sessionId: randomUUID(), pad: "x".repeat(70 * 1024) }));
    const got = await ask(r);
    assert.deepEqual(got.get(quiet), { held: null });
    assert.deepEqual(got.get(alive), { held: true, status: "busy" });
  });

  await t.test("a file that does not parse (it may be mid-write)", async () => {
    const r = reg();
    await intact(r);
    fs.writeFileSync(path.join(r, "half.json"), '{ "pid": 12, "sessionI');
    const got = await ask(r);
    assert.deepEqual(got.get(quiet), { held: null });
    assert.deepEqual(got.get(recent), { held: true });
    assert.deepEqual(got.get(alive), { held: true, status: "busy" });
    // and the folder with nothing but that file is not known either
    const only = fs.mkdtempSync(path.join(dir, "reg-"));
    fs.writeFileSync(path.join(only, "half.json"), "{");
    assert.deepEqual((await ask(only)).get(quiet), { held: null });
  });

  await t.test("a null does not make a resume need confirmation", async (t) => {
    const rig = await fakeRig(t);
    rig.inner.hold(PAST_C, "busy");
    rig.inner.forgetRegistry();
    assert.equal((await rig.get("/api/past")).json.find((p) => p.sessionId === PAST_C)?.heldElsewhere, null, "not known: null, not false");
    const resumed = await rig.post("/api/sessions", { resume: PAST_C });
    assert.equal(resumed.status, 200, resumed.body);
  });
});

test("the smoke script's hidden holder mode refuses what is not its own parent's scratch folder", async (t) => {
  const { holderRefusal } = await import("../tools/holder-guard.js");
  const tmp = fs.realpathSync(os.tmpdir());
  const dir = path.join(tmp, "undivided-smoke-abc123");
  const pipe = { isTTY: false, isFIFO: () => true, isSocket: () => false };
  const socket = { isTTY: false, isFIFO: () => false, isSocket: () => true };
  const env = { UNDIVIDED_SMOKE_HOLDER: "1" };
  assert.equal(holderRefusal({ dir, env, tmp, stdin: pipe }), null, "a pipe from a parent, in its scratch folder");
  assert.equal(holderRefusal({ dir, env, tmp, stdin: socket }), null, "a socket pair is what a spawned child gets");
  assert.match(holderRefusal({ dir, env, tmp, stdin: { isTTY: true, isFIFO: () => false, isSocket: () => false } }), /parent process over a pipe/, "a terminal is refused");
  assert.match(holderRefusal({ dir, env, tmp, stdin: { isTTY: false, isFIFO: () => false, isSocket: () => false, isFile: () => true } }), /pipe/, "a file (or /dev/null) is refused");
  assert.match(holderRefusal({ dir, env: {}, tmp, stdin: pipe }), /started by the smoke script/);
  assert.match(holderRefusal({ dir: path.join(tmp, "elsewhere"), env, tmp, stdin: pipe }), /own scratch folder/);
  assert.match(holderRefusal({ dir: path.join(tmp, "undivided-smoke-abc", "sub"), env, tmp, stdin: pipe }), /own scratch folder/);
  assert.match(holderRefusal({ dir: "/Users", env, tmp, stdin: pipe }), /own scratch folder/);
  // And the watcher has no option that nothing reads.
  assert.ok(!/onWarning/.test(fs.readFileSync(new URL("../src/session/watch.js", import.meta.url), "utf8")), "no unused onWarning in the watcher");
});
