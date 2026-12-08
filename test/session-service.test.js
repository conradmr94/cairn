// The session service and its server (E4), against the fake adapter over real HTTP on an ephemeral port.
// T13 to T17 are the plan's; the rest are small extras (host check, bad cwd, unknown id, no gap or
// duplicate between `state` and the events after it, the token's route to the page, shutdown).
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { createAdapter } from "../src/adapter/fake.js";
import { createChannel } from "../src/adapter/channel.js";
import { createSessionService } from "../src/session/service.js";
import { reduce } from "../src/session/state.js";
import { startSessionServer } from "../src/session/server.js";
import { tempRoot, waitFor, sleep } from "./helpers.js";

// ---- helpers ----------------------------------------------------------------------------------

/** Wraps an adapter and records every call that reaches it (and its sessions). */
function spyAdapter(inner) {
  const calls = [];
  const note = (name, ...args) => calls.push([name, ...args]);
  return {
    calls,
    names: () => calls.map((c) => c[0]),
    async capabilities() {
      note("capabilities");
      return inner.capabilities();
    },
    open(opts) {
      note("open", opts);
      const s = inner.open(opts);
      return {
        events: s.events,
        get sessionId() {
          return s.sessionId;
        },
        send: (...a) => (note("send", ...a), s.send(...a)),
        interrupt: (...a) => (note("interrupt", ...a), s.interrupt(...a)),
        answer: (...a) => (note("answer", ...a), s.answer(...a)),
        setMode: (...a) => (note("setMode", ...a), s.setMode(...a)),
        setModel: (...a) => (note("setModel", ...a), s.setModel(...a)),
        close: (...a) => (note("close", ...a), s.close(...a)),
      };
    },
  };
}

async function start(t, opts = {}) {
  const adapter = spyAdapter(createAdapter({ delayMs: 5 }));
  const srv = await startSessionServer({ adapter, port: 0, host: "127.0.0.1", ...opts });
  t.after(() => srv.close());
  const origin = `http://127.0.0.1:${srv.port}`;
  // The page gets the token from the served HTML, as the real page does.
  const page = await call(srv.port, "GET", "/");
  const token = /<meta name="cairn-token" content="([^"]+)">/.exec(page.body)?.[1];
  assert.ok(token, "the served page carries the token");
  const auth = { "X-Cairn-Token": token, Origin: origin };
  return { srv, adapter, port: srv.port, origin, token, auth, cwd: tempRoot(t) };
}

/** One HTTP request with full control of the headers. */
function call(port, method, urlPath, { headers = {}, body, json } = {}) {
  return new Promise((resolve, reject) => {
    const data = json !== undefined ? JSON.stringify(json) : body;
    const h = { ...(json !== undefined ? { "Content-Type": "application/json" } : {}), ...headers };
    if (data !== undefined) h["Content-Length"] = Buffer.byteLength(data);
    const req = http.request({ host: "127.0.0.1", port, method, path: urlPath, headers: h }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (d) => (text += d));
      res.on("end", () => {
        let parsed = null;
        try { parsed = JSON.parse(text); } catch { /* not JSON */ }
        resolve({ status: res.statusCode, headers: res.headers, body: text, json: parsed });
      });
    });
    req.on("error", reject);
    if (data !== undefined) req.write(data);
    req.end();
  });
}

const post = (ctx, urlPath, json, headers = ctx.auth) => call(ctx.port, "POST", urlPath, { headers, json });

async function createSession(ctx, extra = {}) {
  const r = await post(ctx, "/api/sessions", { cwd: ctx.cwd, ...extra });
  assert.equal(r.status, 200, r.body);
  assert.ok(r.json.id);
  return r.json.id;
}

/** Opens a session's SSE stream and keeps every frame. */
function openStream(ctx, id, { headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const frames = [];
    let buf = "";
    let ended = false;
    const req = http.get({ host: "127.0.0.1", port: ctx.port, path: `/api/sessions/${id}/stream`, headers }, (res) => {
      const stream = {
        status: res.statusCode,
        headers: res.headers,
        frames,
        get events() {
          return frames.filter((f) => f.event === "event").map((f) => f.data);
        },
        get ended() {
          return ended;
        },
        close: () => req.destroy(),
        until: (pred, timeoutMs = 3000) => waitFor(() => pred(stream), { timeoutMs }),
      };
      res.setEncoding("utf8");
      res.on("data", (d) => {
        buf += d;
        let i;
        while ((i = buf.indexOf("\n\n")) >= 0) {
          const block = buf.slice(0, i);
          buf = buf.slice(i + 2);
          const f = { event: "message", id: null, data: null };
          for (const line of block.split("\n")) {
            if (line.startsWith(":")) continue;
            if (line.startsWith("event: ")) f.event = line.slice(7);
            else if (line.startsWith("id: ")) f.id = Number(line.slice(4));
            else if (line.startsWith("data: ")) f.data = JSON.parse(line.slice(6));
          }
          frames.push(f);
        }
      });
      res.on("end", () => (ended = true));
      res.on("close", () => (ended = true));
      resolve(stream);
    });
    req.on("error", (e) => (e.code === "ECONNRESET" ? undefined : reject(e)));
  });
}

const stateOf = (stream) => stream.frames[0]?.data;
const hasKind = (kind, pred = () => true) => (s) => s.events.some((e) => e.kind === kind && pred(e));

// ---- T13 to T17 -------------------------------------------------------------------------------

test("a pending request survives reconnect", async (t) => {
  const ctx = await start(t);
  const id = await createSession(ctx);
  const a = await openStream(ctx, id);
  t.after(() => a.close());
  assert.equal((await post(ctx, `/api/sessions/${id}/prompt`, { text: "please write a file" })).status, 200);
  await a.until(hasKind("request"));
  const req = a.events.find((e) => e.kind === "request");

  const b = await openStream(ctx, id);
  t.after(() => b.close());
  await b.until((s) => s.frames.length >= 1);
  assert.equal(b.frames[0].event, "state", "the first event is the state");
  assert.equal(stateOf(b).requests.length, 1);
  assert.equal(stateOf(b).requests[0].requestId, req.requestId);
  assert.equal(stateOf(b).phase, "waiting");

  // The request was never lost or timed out: it can still be answered, from the second client.
  const r = await post(ctx, `/api/sessions/${id}/answer`, { requestId: req.requestId, answer: { allow: true } });
  assert.equal(r.status, 200);
  await b.until(hasKind("turn_end"));
  assert.ok(ctx.adapter.calls.some((c) => c[0] === "answer" && c[1] === req.requestId));
});

test("closing the page does not stop the session", async (t) => {
  const ctx = await start(t);
  const id = await createSession(ctx);
  const a = await openStream(ctx, id);
  await post(ctx, `/api/sessions/${id}/prompt`, { text: "hello there" });
  await a.until(hasKind("text_delta"));
  a.close(); // the page goes away in the middle of the turn
  await a.until((s) => s.ended);

  await pollUntil(async () => (await call(ctx.port, "GET", "/api/sessions")).json.find((s) => s.id === id)?.phase === "finished");

  assert.ok(!ctx.adapter.names().includes("close"), "the session was not closed");
  assert.ok(!ctx.adapter.names().includes("interrupt"), "the session was not interrupted");
  const b = await openStream(ctx, id);
  t.after(() => b.close());
  await b.until((s) => s.frames.length >= 1);
  const state = stateOf(b);
  assert.equal(state.phase, "finished");
  assert.ok(state.items.some((i) => i.type === "reply" && /hello there/.test(i.text)), "the reply is in the state");
});

test("writes need the token and origin", async (t) => {
  const ctx = await start(t);
  const id = await createSession(ctx);
  const before = ctx.adapter.calls.length;
  const routes = [
    ["/api/sessions", { cwd: ctx.cwd }],
    [`/api/sessions/${id}/prompt`, { text: "hi" }],
    [`/api/sessions/${id}/interrupt`, {}],
    [`/api/sessions/${id}/answer`, { requestId: "r1", answer: { allow: true } }],
    [`/api/sessions/${id}/mode`, { mode: "plan" }],
    [`/api/sessions/${id}/model`, { model: "opus" }],
    ["/api/sessions/no-such-session/prompt", { text: "hi" }],
  ];
  const bad = {
    "no token": { Origin: ctx.origin },
    "wrong token": { "X-Cairn-Token": "x".repeat(ctx.token.length), Origin: ctx.origin },
    "no origin": { "X-Cairn-Token": ctx.token },
    "other origin": { "X-Cairn-Token": ctx.token, Origin: "http://evil.example" },
    "other port": { "X-Cairn-Token": ctx.token, Origin: `http://127.0.0.1:${ctx.port + 1}` },
    "null origin": { "X-Cairn-Token": ctx.token, Origin: "null" },
    "nothing": {},
  };
  for (const [what, headers] of Object.entries(bad)) {
    for (const [route, body] of routes) {
      const r = await post(ctx, route, body, headers);
      assert.equal(r.status, 403, `${what}: ${route}`);
    }
  }
  assert.equal(ctx.adapter.calls.length, before, "the adapter was not called");
  // The right headers work.
  assert.equal((await post(ctx, `/api/sessions/${id}/prompt`, { text: "hi" })).status, 200);
  assert.ok(ctx.adapter.names().includes("send"));
});

test("a turn error is survivable", async (t) => {
  const ctx = await start(t);
  const id = await createSession(ctx);
  const s = await openStream(ctx, id);
  t.after(() => s.close());
  await post(ctx, `/api/sessions/${id}/prompt`, { text: "please error" });
  await s.until(hasKind("turn_error"));
  assert.match(s.events.find((e) => e.kind === "turn_error").message, /fake adapter/);
  assert.ok(!s.events.some((e) => e.kind === "turn_end"), "no turn_end after a turn_error");

  assert.equal((await post(ctx, `/api/sessions/${id}/prompt`, { text: "all better now" })).status, 200);
  await s.until(hasKind("turn_end", (e) => e.ok === true));
  assert.ok(s.events.some((e) => e.kind === "text" && /all better now/.test(e.text)));
});

test("sessions do not leak into each other", async (t) => {
  const ctx = await start(t);
  const id1 = await createSession(ctx);
  const id2 = await createSession(ctx);
  assert.notEqual(id1, id2);
  const s1 = await openStream(ctx, id1);
  const s2 = await openStream(ctx, id2);
  t.after(() => (s1.close(), s2.close()));
  await Promise.all([
    post(ctx, `/api/sessions/${id1}/prompt`, { text: "alpha alpha" }),
    post(ctx, `/api/sessions/${id2}/prompt`, { text: "bravo bravo" }),
  ]);
  await s1.until(hasKind("turn_end"));
  await s2.until(hasKind("turn_end"));
  for (const [s, id, mine, other] of [[s1, id1, "alpha", "bravo"], [s2, id2, "bravo", "alpha"]]) {
    assert.ok(s.events.length > 3);
    for (const e of s.events) assert.equal(e.sessionId, id);
    assert.equal(stateOf(s).id, id);
    const text = JSON.stringify([stateOf(s), ...s.events]);
    assert.ok(text.includes(mine));
    assert.ok(!text.includes(other), `${id} saw the other session's text`);
  }
  const list = (await call(ctx.port, "GET", "/api/sessions")).json;
  assert.deepEqual(list.map((x) => x.id).sort(), [id1, id2].sort());
});

// ---- extras -----------------------------------------------------------------------------------

async function pollUntil(check, timeoutMs = 3000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await check()) return;
    await sleep(15);
  }
  throw new Error("timed out");
}

test("capabilities come from the adapter", async (t) => {
  const ctx = await start(t);
  const r = await call(ctx.port, "GET", "/api/capabilities");
  assert.equal(r.status, 200);
  assert.ok(r.json.modes.includes("default"));
  assert.ok(r.json.models.length > 0);
  assert.ok(!r.json.modes.some((m) => /bypass/i.test(m)));
});

test("a request with the wrong Host is refused", async (t) => {
  const ctx = await start(t);
  const id = await createSession(ctx);
  const before = ctx.adapter.calls.length;
  for (const host of ["evil.example", `evil.example:${ctx.port}`, `127.0.0.1:${ctx.port + 1}`, "127.0.0.1"]) {
    for (const [method, route, json, headers] of [
      ["GET", "/", undefined, {}],
      ["GET", "/api/sessions", undefined, {}],
      ["GET", "/api/capabilities", undefined, {}],
      ["GET", `/api/sessions/${id}/stream`, undefined, {}],
      ["POST", `/api/sessions/${id}/prompt`, { text: "hi" }, ctx.auth],
    ]) {
      const r = await call(ctx.port, method, route, { json, headers: { ...headers, Host: host } });
      assert.equal(r.status, 403, `${method} ${route} with Host ${host}`);
      assert.ok(!r.body.includes(ctx.token), "the token is not given to a refused host");
    }
  }
  assert.equal(ctx.adapter.calls.length, before);
  // localhost is the same machine and is allowed.
  const ok = await call(ctx.port, "GET", "/api/sessions", { headers: { Host: `localhost:${ctx.port}` } });
  assert.equal(ok.status, 200);
});

test("the token goes only to the page and to no other origin", async (t) => {
  const ctx = await start(t);
  const page = await call(ctx.port, "GET", "/");
  assert.equal(page.status, 200);
  assert.match(page.headers["content-type"], /text\/html/);
  assert.match(page.headers["cache-control"], /no-store/);
  assert.equal(page.headers["access-control-allow-origin"], undefined, "no CORS: other origins cannot read the page");
  assert.equal(page.headers["cross-origin-resource-policy"], "same-origin");
  // Nothing else hands it out, and a page that sends another Origin does not get a body at all.
  for (const route of ["/api/capabilities", "/api/sessions"]) {
    const r = await call(ctx.port, "GET", route);
    assert.ok(!r.body.includes(ctx.token));
    assert.equal(r.headers["access-control-allow-origin"], undefined);
  }
  for (const route of ["/", "/api/sessions", "/api/capabilities"]) {
    const r = await call(ctx.port, "GET", route, { headers: { Origin: "http://evil.example" } });
    assert.equal(r.status, 403, route);
    assert.ok(!r.body.includes(ctx.token));
  }
  // A cross-origin preflight is not answered with permission.
  const pre = await call(ctx.port, "OPTIONS", "/api/sessions", { headers: { Origin: "http://evil.example", "Access-Control-Request-Method": "POST" } });
  assert.notEqual(pre.status, 200);
  assert.equal(pre.headers["access-control-allow-origin"], undefined);
});

test("a bad cwd is refused and the adapter is not asked", async (t) => {
  const ctx = await start(t);
  const file = path.join(ctx.cwd, "afile.txt");
  fs.writeFileSync(file, "x");
  const before = ctx.adapter.calls.length;
  for (const cwd of [path.join(ctx.cwd, "nope"), file, "relative/dir", "", 42, null, undefined]) {
    const r = await post(ctx, "/api/sessions", { cwd });
    assert.equal(r.status, 400, JSON.stringify(cwd));
    assert.ok(r.json.error);
  }
  assert.equal(ctx.adapter.calls.length, before);
  assert.equal((await call(ctx.port, "GET", "/api/sessions")).json.length, 0);
});

test("a bypass mode is refused", async (t) => {
  const ctx = await start(t);
  const r = await post(ctx, "/api/sessions", { cwd: ctx.cwd, mode: "bypassPermissions" });
  assert.equal(r.status, 400);
  const id = await createSession(ctx);
  const m = await post(ctx, `/api/sessions/${id}/mode`, { mode: "bypassPermissions" });
  assert.equal(m.status, 400);
  const ok = await post(ctx, `/api/sessions/${id}/mode`, { mode: "plan" });
  assert.equal(ok.status, 200);
  const s = await openStream(ctx, id);
  t.after(() => s.close());
  await s.until((x) => x.frames.length >= 1);
  await pollUntil(async () => (await call(ctx.port, "GET", "/api/sessions")).json[0].mode === "plan");
});

test("an unknown session id is a 404", async (t) => {
  const ctx = await start(t);
  const g = await call(ctx.port, "GET", "/api/sessions/nope/stream");
  assert.equal(g.status, 404);
  for (const [route, body] of [
    ["prompt", { text: "hi" }],
    ["interrupt", {}],
    ["answer", { requestId: "r", answer: { allow: true } }],
    ["mode", { mode: "plan" }],
    ["model", { model: "opus" }],
  ]) {
    const r = await post(ctx, `/api/sessions/nope/${route}`, body);
    assert.equal(r.status, 404, route);
  }
  assert.ok(!ctx.adapter.names().some((n) => n !== "capabilities"));
  assert.equal((await call(ctx.port, "GET", "/nothing/here")).status, 404);
});

test("bad bodies are refused", async (t) => {
  const ctx = await start(t, { maxBodyBytes: 2048 });
  const id = await createSession(ctx);
  const before = ctx.adapter.calls.length;
  const h = ctx.auth;
  const p = `/api/sessions/${id}/prompt`;
  assert.equal((await call(ctx.port, "POST", p, { headers: h, json: { text: "x".repeat(5000) } })).status, 413);
  assert.equal((await call(ctx.port, "POST", p, { headers: { ...h, "Content-Type": "application/json" }, body: "{not json" })).status, 400);
  assert.equal((await call(ctx.port, "POST", p, { headers: { ...h, "Content-Type": "text/plain" }, body: '{"text":"hi"}' })).status, 415);
  assert.equal((await post(ctx, p, { text: "" })).status, 400);
  assert.equal((await post(ctx, p, { text: 5 })).status, 400);
  assert.equal((await post(ctx, p, [])).status, 400);
  assert.equal((await post(ctx, `/api/sessions/${id}/answer`, { requestId: "r" })).status, 400);
  assert.equal((await post(ctx, `/api/sessions/${id}/mode`, {})).status, 400);
  assert.equal((await post(ctx, `/api/sessions/${id}/model`, { model: 3 })).status, 400);
  assert.equal(ctx.adapter.calls.length, before);
});

test("the first state and the events after it leave no gap and no duplicate", async (t) => {
  const ctx = await start(t);
  const id = await createSession(ctx);
  const a = await openStream(ctx, id);
  t.after(() => a.close());
  await post(ctx, `/api/sessions/${id}/prompt`, { text: "one two three four five six seven eight nine ten eleven twelve" });
  await a.until((s) => s.events.filter((e) => e.kind === "text_delta").length >= 4);

  const b = await openStream(ctx, id); // joins in the middle of the streamed reply
  t.after(() => b.close());
  await b.until(hasKind("turn_end"));
  assert.equal(b.frames[0].event, "state");
  assert.ok(stateOf(b).live?.text, "joined mid-stream: the state holds the text so far");

  const final = b.events.find((e) => e.kind === "text").text;
  const streamed = stateOf(b).live.text + b.events.filter((e) => e.kind === "text_delta").map((e) => e.text).join("");
  assert.equal(streamed, final, "state plus later deltas make the whole text, once");

  // The stream ids count events: the state carries the count so far, then each event is the next.
  const ids = b.frames.map((f) => f.id);
  for (let i = 1; i < ids.length; i++) assert.equal(ids[i], ids[i - 1] + 1, `id ${i}`);
  // And client A, which saw everything, agrees on the same event at the same id.
  const byId = (s) => new Map(s.frames.filter((f) => f.event === "event").map((f) => [f.id, f.data]));
  const am = byId(a);
  for (const [k, v] of byId(b)) assert.deepEqual(am.get(k), v);
});

test("GET /api/sessions lists live sessions", async (t) => {
  const ctx = await start(t);
  assert.deepEqual((await call(ctx.port, "GET", "/api/sessions")).json, []);
  const id = await createSession(ctx, { mode: "acceptEdits", model: "sonnet" });
  const s = await openStream(ctx, id);
  t.after(() => s.close());
  await post(ctx, `/api/sessions/${id}/prompt`, { text: "hello" });
  await s.until(hasKind("turn_end"));
  const list = (await call(ctx.port, "GET", "/api/sessions")).json;
  assert.equal(list.length, 1);
  assert.equal(list[0].id, id);
  assert.equal(list[0].cwd, fs.realpathSync(ctx.cwd));
  assert.equal(list[0].mode, "acceptEdits");
  assert.equal(list[0].model, "sonnet");
  assert.equal(list[0].phase, "finished");
  assert.equal(list[0].title, "hello");
});

test("interrupt, model and queued prompts reach the session", async (t) => {
  const ctx = await start(t);
  const id = await createSession(ctx);
  const s = await openStream(ctx, id);
  t.after(() => s.close());
  await post(ctx, `/api/sessions/${id}/prompt`, { text: "go slow" });
  await s.until(hasKind("text_delta"));
  assert.equal((await post(ctx, `/api/sessions/${id}/prompt`, { text: "and another" })).status, 200);
  await s.until(hasKind("queued"));
  assert.equal((await post(ctx, `/api/sessions/${id}/model`, { model: "opus", effort: "high" })).status, 200);
  await s.until(hasKind("session", (e) => e.model === "opus" && e.effort === "high"));
  assert.equal((await post(ctx, `/api/sessions/${id}/interrupt`, {})).status, 200);
  await s.until(hasKind("turn_end", (e) => e.ok === false));
});

test("shutdown closes sessions and ends the streams", async (t) => {
  const ctx = await start(t);
  const id1 = await createSession(ctx);
  const id2 = await createSession(ctx);
  const s = await openStream(ctx, id1);
  await post(ctx, `/api/sessions/${id1}/prompt`, { text: "please write a file" });
  await s.until(hasKind("request"));

  await ctx.srv.close();
  assert.equal(ctx.adapter.calls.filter((c) => c[0] === "close").length, 2, "both sessions were closed");
  await s.until((x) => x.ended);
  assert.ok(id2);
  await assert.rejects(call(ctx.port, "GET", "/api/sessions"), "the port is closed");
  await ctx.srv.close(); // closing twice is harmless
});

test("only a loopback address is accepted", async () => {
  for (const host of ["0.0.0.0", "::", "192.168.1.5", "example.com"]) {
    await assert.rejects(startSessionServer({ adapter: createAdapter(), port: 0, host }), /loopback/);
  }
});

// ---- cleanup, caps, and the review's fixes ------------------------------------------------------

test("a session can be closed; it then leaves the list and its stream ends", async (t) => {
  const ctx = await start(t);
  const id = await createSession(ctx);
  const other = await createSession(ctx);
  const s = await openStream(ctx, id);
  t.after(() => s.close());
  await s.until((x) => x.frames.length >= 1);

  // Closing needs the token and origin like every other write.
  const before = ctx.adapter.calls.length;
  assert.equal((await post(ctx, `/api/sessions/${id}/close`, {}, { Origin: ctx.origin })).status, 403);
  assert.equal((await post(ctx, `/api/sessions/${id}/close`, {}, { "X-Cairn-Token": ctx.token })).status, 403);
  assert.equal(ctx.adapter.calls.length, before);

  assert.equal((await post(ctx, `/api/sessions/${id}/close`, {})).status, 200);
  assert.equal(ctx.adapter.calls.filter((c) => c[0] === "close").length, 1, "only that session was closed");
  await s.until((x) => x.frames.some((f) => f.event === "end") && x.ended);
  const list = (await call(ctx.port, "GET", "/api/sessions")).json;
  assert.deepEqual(list.map((x) => x.id), [other]);
  assert.equal((await call(ctx.port, "GET", `/api/sessions/${id}/stream`)).status, 404);
  assert.equal((await post(ctx, `/api/sessions/${id}/prompt`, { text: "hi" })).status, 404);
  assert.equal((await post(ctx, `/api/sessions/${id}/close`, {})).status, 404);
});

test("live sessions are capped", async (t) => {
  const ctx = await start(t, { maxSessions: 2 });
  const a = await createSession(ctx);
  await createSession(ctx);
  const opens = ctx.adapter.calls.filter((c) => c[0] === "open").length;
  const r = await post(ctx, "/api/sessions", { cwd: ctx.cwd });
  assert.equal(r.status, 429);
  assert.match(r.json.error, /2/);
  assert.equal(ctx.adapter.calls.filter((c) => c[0] === "open").length, opens, "the adapter was not asked");
  await post(ctx, `/api/sessions/${a}/close`, {});
  assert.equal((await post(ctx, "/api/sessions", { cwd: ctx.cwd })).status, 200, "a closed session frees its place");
});

test("a session that ends on its own is kept, ended, until it is closed", async () => {
  // PLAN-2026-12-06-3, E3 (T11): this used to say it was dropped once its subscribers were told.
  const sc = scripted();
  const service = createSessionService({ adapter: sc.adapter });
  const live = service.create({ cwd: "/x" });
  const log = [];
  live.subscribe({ onEvent: (e) => log.push(e.kind), onEnd: () => log.push(`end:${service.get(live.id) ? "listed" : "gone"}`) });
  sc.push("session", { cwd: "/x" });
  sc.channel.end();
  await waitFor(() => live.ended);
  assert.deepEqual(log, ["session", "end:listed"], "told while listed");
  assert.equal(service.get(live.id), live, "and still there");
  assert.deepEqual(service.list().map((s) => [s.id, s.ended]), [[live.id, true]]);
  await live.close();
  assert.equal(service.get(live.id), undefined, "gone once the user closes it");
  assert.deepEqual(service.list(), []);
});

test("API reads from another site are refused by Sec-Fetch-Site", async (t) => {
  const ctx = await start(t);
  const id = await createSession(ctx);
  const caps = () => ctx.adapter.calls.filter((c) => c[0] === "capabilities").length;
  const before = caps();
  for (const route of ["/api/capabilities", "/api/sessions", `/api/sessions/${id}/stream`]) {
    for (const site of ["cross-site", "same-site", "bogus"]) {
      const r = await call(ctx.port, "GET", route, { headers: { "Sec-Fetch-Site": site } });
      assert.equal(r.status, 403, `${route} ${site}`);
    }
  }
  assert.equal(caps(), before, "the adapter was not asked");
  for (const site of ["same-origin", "none"]) {
    assert.equal((await call(ctx.port, "GET", "/api/capabilities", { headers: { "Sec-Fetch-Site": site } })).status, 200);
  }
  assert.equal((await call(ctx.port, "GET", "/api/capabilities")).status, 200, "no header (not a browser): allowed");
});

test("the cwd is normalised and the session gets the real path", async (t) => {
  const ctx = await start(t);
  const real = fs.realpathSync(ctx.cwd);
  fs.mkdirSync(path.join(real, "proj"));
  fs.symlinkSync(path.join(real, "proj"), path.join(real, "link"));
  for (const given of [`${real}/proj/`, `${real}/proj/../proj`, `${real}/link`]) {
    const id = await createSession(ctx, { cwd: given });
    const opened = ctx.adapter.calls.filter((c) => c[0] === "open").at(-1)[1];
    assert.equal(opened.cwd, path.join(real, "proj"), given);
    const list = (await call(ctx.port, "GET", "/api/sessions")).json;
    assert.equal(list.find((x) => x.id === id).cwd, path.join(real, "proj"));
  }
});

test("a close that takes too long is reported, and the session is dropped anyway", async () => {
  const sc = scripted({ hang: true });
  const warnings = [];
  const service = createSessionService({ adapter: sc.adapter, closeTimeoutMs: 30, onWarning: (m) => warnings.push(m) });
  const live = service.create({ cwd: "/x" });
  await service.shutdown();
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], new RegExp(live.id));
  assert.match(warnings[0], /did not close/);
  assert.ok(live.ended);
});

test("a reducer that throws does not end the session; the error stays visible", async () => {
  const sc = scripted();
  const service = createSessionService({ adapter: sc.adapter, reduce: (s, e) => { if (e.kind === "text") throw new Error("boom"); return reduce(s, e); } });
  const live = service.create({ cwd: "/x" });
  const seen = [];
  live.subscribe({ onEvent: (e) => seen.push(e) });
  sc.push("session", { cwd: "/x" });
  sc.push("prompt", { text: "hi" });
  sc.push("text", { text: "hello" });
  sc.push("turn_end", { ok: true });
  await waitFor(() => live.seq >= 4);
  assert.equal(live.ended, false);
  assert.equal(sc.closed, 0, "the adapter session was not closed");
  assert.equal(live.state.phase, "finished", "later events still fold");
  const note = live.state.items.find((i) => i.type === "unknown");
  assert.ok(note, "a visible notice");
  assert.match(JSON.stringify(note.raw), /boom/);
  assert.deepEqual(seen.map((e) => e.kind), ["session", "prompt", "unknown", "turn_end"], "subscribers get the notice, not the event that broke the reducer");
  await service.shutdown();
});

test("if the event stream fails, nothing is left queued or pending and the adapter session is closed", async () => {
  const sc = scripted();
  const service = createSessionService({ adapter: sc.adapter });
  const live = service.create({ cwd: "/x" });
  const log = [];
  live.subscribe({ onEvent: (e) => log.push(e.kind), onEnd: () => log.push("end") });
  sc.push("session", { cwd: "/x" });
  sc.push("prompt", { text: "A" });
  sc.push("queued", { text: "B", queueId: "q1" });
  sc.push("request", { requestId: "r1", type: "tool", tool: "Write", input: {}, title: "t", description: null, suggestions: [] });
  await waitFor(() => live.seq >= 4);
  assert.equal(live.state.queue.length, 1);
  assert.equal(live.state.requests.length, 1);
  sc.channel.fail(new Error("pipe broke"));
  await waitFor(() => live.ended); // it stays listed, ended, with the error visible (T11)
  assert.equal(live.state.queue.length, 0, "queue not stale");
  assert.equal(live.state.requests.length, 0, "no request left waiting on a dead session");
  assert.ok(live.state.items.some((i) => i.type === "error" && /pipe broke/.test(i.message)));
  assert.equal(sc.closed, 1, "Claude Code is not left running with no feed");
  assert.equal(log.at(-1), "end");
});

/** An adapter whose one session is driven by hand. */
function scripted({ hang = false } = {}) {
  const channel = createChannel();
  const out = { channel, closed: 0 };
  const sessionId = "scripted-1";
  out.push = (kind, fields = {}) => channel.push({ sessionId, agentId: null, parentAgentId: null, ts: new Date().toISOString(), kind, ...fields });
  out.adapter = {
    capabilities: async () => ({ modes: ["default"], models: [] }),
    open: () => ({
      events: channel,
      sessionId,
      send() {},
      interrupt: async () => {},
      answer() {},
      setMode: async () => {},
      setModel: async () => {},
      close: async () => {
        out.closed++;
        if (hang) return new Promise(() => {});
        channel.end();
      },
    }),
  };
  return out;
}

// ---- PLAN-2026-12-06-3, E2: the answer route and questions, plans and suggestions -----------------

/** A session whose first prompt makes the fake ask something; resolves with the request as the page saw it. */
async function ask(t, ctx, text, extra = {}) {
  const id = await createSession(ctx, extra);
  const s = await openStream(ctx, id);
  t.after(() => s.close());
  assert.equal((await post(ctx, `/api/sessions/${id}/prompt`, { text })).status, 200);
  await s.until(hasKind("request"));
  const req = s.events.find((e) => e.kind === "request");
  return { id, s, req, answer: (answer, headers) => post(ctx, `/api/sessions/${id}/answer`, { requestId: req.requestId, answer }, headers) };
}

const answered = (ctx) => ctx.adapter.calls.filter((c) => c[0] === "answer");

test("a question is answered through the server, and an incomplete answer is refused in words", async (t) => {
  const ctx = await start(t);
  const { id, s, req, answer } = await ask(t, ctx, "ask me a question (question)");
  assert.equal(req.type, "question");
  assert.ok(req.questions.length >= 2);

  for (const [body, mentions] of [
    [{ allow: true }, /answer/i],
    [{ allow: true, answers: {} }, new RegExp(req.questions[0].question.replace(/[?]/g, "\\?"))],
    [{ allow: true, answers: { [req.questions[0].question]: req.questions[0].options[0].label } }, new RegExp(req.questions[1].question.replace(/[?]/g, "\\?"))],
    [{ allow: true, answers: "Apple" }, /answers/i],
    [{ allow: true, answers: { [req.questions[0].question]: 5 } }, /answer/i],
    [{ allow: true, choice: 0, answers: Object.fromEntries(req.questions.map((q) => [q.question, q.options[0].label])) }, /choice|suggestion/i],
  ]) {
    const r = await answer(body);
    assert.equal(r.status, 400, JSON.stringify(body));
    assert.match(r.json.error, mentions, r.body);
  }
  assert.equal(answered(ctx).length, 0, "nothing was passed to the adapter");
  assert.equal(s.events.some((e) => e.kind === "request_closed"), false, "the request is still open");
  assert.equal((await call(ctx.port, "GET", "/api/sessions")).json.find((x) => x.id === id).waiting, 1);

  const answers = Object.fromEntries(req.questions.map((q) => [q.question, q.multiSelect ? [q.options[0].label, q.options[1].label] : q.options[0].label]));
  const ok = await answer({ allow: true, answers });
  assert.equal(ok.status, 200, ok.body);
  await s.until(hasKind("turn_end"));
  assert.equal(answered(ctx).length, 1);
  assert.deepEqual(answered(ctx)[0][2], { allow: true, answers }, "the adapter gets the answers and nothing else");
  const closed = s.events.find((e) => e.kind === "request_closed");
  assert.equal(closed.allowed, true);
  const result = s.events.find((e) => e.kind === "tool_result" && e.callId === req.callId);
  for (const q of req.questions) assert.ok(result.result.includes(`"${q.question}"=`));
});

test("a question can be declined with allow: false", async (t) => {
  const ctx = await start(t);
  const { s, answer } = await ask(t, ctx, "ask me a question (question)");
  assert.equal((await answer({ allow: false, message: "not now" })).status, 200);
  await s.until(hasKind("turn_end"));
  assert.deepEqual(answered(ctx)[0][2], { allow: false, message: "not now" });
});

test("a plan is approved, approved with accept edits, or sent back through the server", async (t) => {
  const ctx = await start(t);
  // Approved with accept edits: the mode the stream reports is the mode the state has.
  {
    const { id, s, req, answer } = await ask(t, ctx, "make a plan and ask me to approve it (plan)", { mode: "plan" });
    assert.equal(req.type, "plan");
    assert.match(req.plan, /\S/);
    assert.equal((await answer({ allow: true, mode: "bypassPermissions" })).status, 400);
    assert.equal((await answer({ allow: true, mode: "default" })).status, 400);
    assert.equal(answered(ctx).length, 0);
    assert.equal((await answer({ allow: true, mode: "acceptEdits" })).status, 200);
    await s.until(hasKind("turn_end"));
    assert.deepEqual(answered(ctx)[0][2], { allow: true, mode: "acceptEdits" });
    const listed = (await call(ctx.port, "GET", "/api/sessions")).json.find((x) => x.id === id);
    assert.equal(listed.mode, "acceptEdits");
  }
  // Sent back: the message reaches the model (as the plan tool's result), the session stays in plan mode.
  {
    const { id, s, req, answer } = await ask(t, ctx, "make a plan and ask me to approve it (plan)", { mode: "plan" });
    assert.equal((await answer({ allow: false, message: "use a different name", interrupt: true })).status, 200);
    await s.until(hasKind("turn_end"));
    const last = answered(ctx).at(-1)[2];
    assert.deepEqual(last, { allow: false, message: "use a different name" }, "interrupt is not passed on");
    const res = s.events.find((e) => e.kind === "tool_result" && e.callId === req.callId);
    assert.equal(res.ok, false);
    assert.match(res.result, /use a different name/);
    assert.equal((await call(ctx.port, "GET", "/api/sessions")).json.find((x) => x.id === id).mode, "plan");
  }
});

test("a suggestion is passed on only when it was chosen by index, and anything odd is refused", async (t) => {
  const ctx = await start(t);
  const { s, req, answer } = await ask(t, ctx, "run a command nobody has a rule for (suggest)");
  assert.ok(req.suggestions.length >= 3);
  for (const s of req.suggestions) assert.deepEqual(Object.keys(s).sort(), ["destination", "kind", "label", "where"]);
  assert.ok(!JSON.stringify(req.suggestions).includes("ruleContent"), "the SDK's own objects are not sent to the page");

  for (const choice of [req.suggestions.length, -1, 1.5, "0", true]) {
    const r = await answer({ allow: true, choice });
    assert.equal(r.status, 400, `choice ${JSON.stringify(choice)}`);
    assert.match(r.json.error, /choice|suggestion/i);
  }
  assert.equal((await answer({ allow: false, choice: 0 })).status, 400, "a refusal cannot echo a suggestion");
  assert.equal((await answer({ allow: true, mode: "acceptEdits" })).status, 400, "a mode is for plans");
  assert.equal((await answer({ allow: true, answers: { "x?": "y" } })).status, 400, "answers are for questions");
  assert.equal(answered(ctx).length, 0, "nothing reached the adapter");

  assert.equal((await answer({ allow: true, choice: 1 })).status, 200);
  await s.until(hasKind("turn_end"));
  assert.deepEqual(answered(ctx)[0][2], { allow: true, choice: 1 });
});

test("a plain allow and deny still answer a tool request, as the existing client sends them", async (t) => {
  const ctx = await start(t);
  const a = await ask(t, ctx, "please write a file");
  assert.equal((await a.answer({ allow: true })).status, 200);
  await a.s.until(hasKind("turn_end"));
  assert.deepEqual(answered(ctx)[0][2], { allow: true });
  const b = await ask(t, ctx, "please write a file");
  assert.equal((await b.answer({ allow: false })).status, 200);
  await b.s.until(hasKind("turn_end"));
  assert.deepEqual(answered(ctx)[1][2], { allow: false });
  // Allow must be true or false in so many words (N4), also with the new fields around it.
  const c = await ask(t, ctx, "please write a file");
  for (const body of [{ allow: "true" }, { allow: 1 }, { choice: 0 }, { answers: {} }, {}, null, "yes"]) {
    assert.equal((await c.answer(body)).status, 400, JSON.stringify(body));
  }
  assert.equal(answered(ctx).length, 2);
});

test("the new answer fields do not get past the token and origin checks", async (t) => {
  const ctx = await start(t);
  const { id, req } = await ask(t, ctx, "run a command nobody has a rule for (suggest)");
  const before = ctx.adapter.calls.length;
  for (const headers of [{ Origin: ctx.origin }, { "X-Cairn-Token": ctx.token }, { "X-Cairn-Token": ctx.token, Origin: "http://evil.example" }, {}]) {
    const r = await post(ctx, `/api/sessions/${id}/answer`, { requestId: req.requestId, answer: { allow: true, choice: 0 } }, headers);
    assert.equal(r.status, 403);
  }
  assert.equal(ctx.adapter.calls.length, before, "nothing reached the adapter");
});

test("an unknown request is a 404 and an ended request cannot be answered twice", async (t) => {
  const ctx = await start(t);
  const { id, s, answer } = await ask(t, ctx, "run a command nobody has a rule for (suggest)");
  assert.equal((await post(ctx, `/api/sessions/${id}/answer`, { requestId: "nope", answer: { allow: true } })).status, 404);
  assert.equal((await answer({ allow: true })).status, 200);
  await s.until(hasKind("turn_end"));
  const again = await answer({ allow: true, choice: 0 });
  assert.equal(again.status, 404);
  assert.equal(answered(ctx).length, 1);
});

// ---- PLAN-2026-12-06-3, E3: an ended session can still be read ------------------------------------

/** An adapter whose sessions are driven by hand: one channel per open(). */
function driven() {
  const out = { sessions: [], opened: 0 };
  out.adapter = {
    capabilities: async () => ({ modes: ["default"], models: [] }),
    open: () => {
      const channel = createChannel();
      const n = ++out.opened;
      const sessionId = `driven-${n}`;
      const s = {
        n,
        channel,
        closed: 0,
        push: (kind, fields = {}) => channel.push({ sessionId, agentId: null, parentAgentId: null, ts: new Date().toISOString(), kind, ...fields }),
      };
      out.sessions.push(s);
      return { events: channel, sessionId, send() {}, interrupt: async () => {}, answer() {}, setMode: async () => {}, setModel: async () => {}, close: async () => { s.closed++; channel.end(); } };
    },
  };
  return out;
}

test("an ended session can still be read", async (t) => {
  const d = driven();
  const srv = await startSessionServer({ adapter: d.adapter, port: 0, host: "127.0.0.1", maxSessions: 2 });
  t.after(() => srv.close());
  const page = await call(srv.port, "GET", "/");
  const token = /<meta name="cairn-token" content="([^"]+)">/.exec(page.body)[1];
  const c = { port: srv.port, cwd: tempRoot(t), auth: { "X-Cairn-Token": token, Origin: `http://127.0.0.1:${srv.port}` } };

  const a = await createSession(c);
  const b = await createSession(c);
  const [sa, sb] = d.sessions;

  // A finishes a turn and then its adapter ends on its own (Claude Code went away).
  sa.push("session", { cwd: "/x", mode: "default", model: "m" });
  sa.push("prompt", { text: "hello", queueId: null });
  sa.push("text", { text: "the whole of the last reply" });
  sa.push("turn_end", { ok: true });
  await waitFor(() => srv.service.get(a).seq >= 4);
  sa.channel.end();
  await waitFor(() => srv.service.get(a)?.ended);

  // Still listed, ended; its final state is served over the existing routes.
  const list = (await call(c.port, "GET", "/api/sessions")).json;
  assert.deepEqual(list.map((x) => [x.id, x.ended]), [[a, true], [b, false]]);
  const read = await openStream(c, a);
  t.after(() => read.close());
  await read.until((x) => x.ended);
  assert.equal(read.status, 200);
  const state = stateOf(read);
  assert.deepEqual(state.items.map((i) => [i.type, i.text]), [["prompt", "hello"], ["reply", "the whole of the last reply"]]);
  assert.deepEqual([state.phase, state.turnOk], ["finished", true]);
  assert.ok(read.frames.some((f) => f.event === "end"), "told that nothing more will come");

  // Commands to it are refused as ended, not as unknown.
  assert.equal((await post(c, `/api/sessions/${a}/prompt`, { text: "hi" })).status, 409);

  // It does not count toward the cap: B is live, so one more fits; then the cap holds for the live ones.
  const third = await post(c, "/api/sessions", { cwd: c.cwd });
  assert.equal(third.status, 200, third.body);
  assert.equal((await post(c, "/api/sessions", { cwd: c.cwd })).status, 429, "two live sessions are the cap");
  assert.equal(d.opened, 3);

  // It stays until the user closes it; closing touches no other session.
  assert.equal((await post(c, `/api/sessions/${a}/close`, {})).status, 200);
  assert.equal(sb.closed, 0);
  assert.deepEqual((await call(c.port, "GET", "/api/sessions")).json.map((x) => x.id).sort(), [b, third.json.id].sort());
  assert.equal((await call(c.port, "GET", `/api/sessions/${a}/stream`)).status, 404);
  assert.equal((await post(c, `/api/sessions/${a}/close`, {})).status, 404);
});

test("a session whose stream failed stays readable, with its error, until it is closed", async () => {
  const d = driven();
  const service = createSessionService({ adapter: d.adapter, maxSessions: 1 });
  const live = service.create({ cwd: "/x" });
  d.sessions[0].push("prompt", { text: "go", queueId: null });
  await waitFor(() => live.seq >= 1);
  d.sessions[0].channel.fail(new Error("pipe broke"));
  await waitFor(() => live.ended);
  assert.equal(service.get(live.id), live);
  assert.ok(live.state.items.some((i) => i.type === "error" && /pipe broke/.test(i.message)));
  assert.doesNotThrow(() => service.create({ cwd: "/y" }), "the failed one does not take the only place");
  await service.shutdown();
  assert.deepEqual(service.list(), [], "shutdown closes ended sessions too");
});

// PLAN-2026-12-07, E2: the service passes images on, and only when there are some (T1, T2; test/composer.test.js has the rest).
test("send passes images to the adapter only when there are some, and refuses a bad one first", async () => {
  const sent = [];
  const d = driven();
  const inner = d.adapter.open;
  d.adapter.open = (opts) => {
    const s = inner(opts);
    return { ...s, send: (...a) => sent.push(a) };
  };
  const service = createSessionService({ adapter: d.adapter });
  const live = service.create({ cwd: "/x" });
  live.send("hi");
  const image = { mediaType: "image/png", base64: "iVBORw0KGgo=" };
  live.send("look", { images: [image] });
  live.send("again", { images: [] });
  assert.deepEqual(sent, [["hi"], ["look", { images: [image] }], ["again"]]);
  assert.throws(() => live.send("bad", { images: [{ mediaType: "text/html", base64: "AAAA" }] }), { name: "ImageRefused" });
  assert.throws(() => live.send("/login"), { name: "CliOnlyCommand" });
  assert.equal(sent.length, 3, "a refused prompt never reached the session");
  await service.shutdown();
});

// ---- folders, for choosing where a session starts ----------------------------------------------------------------------------

test("GET /api/dirs lists a folder's folders by name, needs the token, and refuses what is not a folder", async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "cairn-dirs-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  for (const d of ["beta", "Alpha", ".hidden"]) fs.mkdirSync(path.join(home, d));
  fs.writeFileSync(path.join(home, "a-file.txt"), "not listed");
  fs.symlinkSync(path.join(home, "beta"), path.join(home, "link-to-beta"));
  const ctx = await start(t, { home });
  const real = fs.realpathSync(home);
  const get = (q, headers = ctx.auth) => call(ctx.port, "GET", `/api/dirs${q}`, { headers });

  assert.equal((await get("", {})).status, 403, "no token: nothing is read");
  const atHome = await get("");
  assert.equal(atHome.status, 200);
  assert.deepEqual(atHome.json.dirs, ["Alpha", "beta", "link-to-beta"], "folders and links to folders, sorted, no files, no hidden ones");
  assert.equal(atHome.json.home, home);
  assert.equal(atHome.json.parent, path.dirname(path.resolve(home)));
  assert.deepEqual((await get("?hidden=1")).json.dirs, [".hidden", "Alpha", "beta", "link-to-beta"]);
  assert.equal((await get(`?path=${encodeURIComponent("~/beta")}`)).json.path, path.join(home, "beta"), "~ is the home folder");
  assert.equal((await get(`?path=${encodeURIComponent(path.join(real, "beta", "..", "Alpha"))}`)).json.path, path.join(real, "Alpha"), "the path is resolved");
  assert.equal((await get("?path=relative/x")).status, 400);
  assert.equal((await get(`?path=${encodeURIComponent(path.join(home, "nope"))}`)).status, 404);
  assert.equal((await get(`?path=${encodeURIComponent(path.join(home, "a-file.txt"))}`)).status, 404);
  assert.equal((await call(ctx.port, "GET", "/api/dirs", { headers: ctx.auth })).json.truncated, false);
});

test("POST /api/scratch makes a new empty folder under the home folder's .cairn/scratch and starts nothing", async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "cairn-scratch-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const ctx = await start(t, { home });
  assert.equal((await call(ctx.port, "POST", "/api/scratch", { headers: { Origin: ctx.origin }, json: {} })).status, 403, "needs the token");
  const a = await call(ctx.port, "POST", "/api/scratch", { headers: ctx.auth, json: {} });
  const b = await call(ctx.port, "POST", "/api/scratch", { headers: ctx.auth, json: {} });
  assert.equal(a.status, 200);
  assert.match(a.json.cwd, /\/\.cairn\/scratch\/scratch-\d{4}-\d{2}-\d{2}-[0-9a-f]{6}$/);
  assert.ok(a.json.cwd.startsWith(home));
  assert.notEqual(a.json.cwd, b.json.cwd, "each one is new");
  assert.deepEqual(fs.readdirSync(a.json.cwd), [], "and empty");
  assert.deepEqual((await call(ctx.port, "GET", "/api/sessions")).json, [], "no session was started");
});
