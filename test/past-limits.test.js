// PLAN-2026-12-06-3, E3 fix round: limits and guards around past sessions.
//  1. ended sessions are kept, but only a few                      (service)
//  2. a state frame of any size streams whole; a reader that never drains is still cut off   (server)
//  4. a past session is found by its id however many sessions there are; /api/past can be paged
//  6. GET /api/past and /api/past/:id need the token
// (The fold's speed, finding 3, is in test/state-fold.test.js.)
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import { createAdapter } from "../src/adapter/claude.js";
import { createChannel } from "../src/adapter/channel.js";
import { createSessionService } from "../src/session/service.js";
import { startSessionServer } from "../src/session/server.js";
import { createReplaySessions, makeRows } from "./replay-sessions.js";
import { tempRoot, waitFor } from "./helpers.js";

const ev = (id, kind, fields = {}) => ({ sessionId: id, agentId: null, parentAgentId: null, ts: "2026-12-06T10:00:00.000Z", kind, ...fields });

/** An adapter whose sessions are driven by hand: one channel per open(). */
function driven({ past = null } = {}) {
  const out = { sessions: [], opened: 0 };
  out.adapter = {
    capabilities: async () => ({ modes: ["default"], models: [] }),
    ...(past ? { listSessions: async () => past.list, history: async (id) => past.history(id) } : {}),
    open: (opts = {}) => {
      const channel = createChannel();
      const n = ++out.opened;
      const sessionId = opts.resume ?? `driven-${n}`;
      const s = {
        n,
        channel,
        closed: 0,
        push: (kind, fields = {}) => channel.push(ev(sessionId, kind, fields)),
      };
      out.sessions.push(s);
      return { events: channel, sessionId, send() {}, interrupt: async () => {}, answer() {}, setMode: async () => {}, setModel: async () => {}, close: async () => { s.closed++; channel.end(); } };
    },
  };
  return out;
}

function call(port, method, urlPath, { headers = {}, json } = {}) {
  return new Promise((resolve, reject) => {
    const data = json === undefined ? undefined : JSON.stringify(json);
    const h = { ...(data === undefined ? {} : { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(data) }), ...headers };
    const req = http.request({ host: "127.0.0.1", port, method, path: urlPath, headers: h }, (res) => {
      const chunks = [];
      res.on("data", (d) => chunks.push(d));
      res.on("end", () => {
        const body = Buffer.concat(chunks).toString("utf8");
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
  const token = /<meta name="cairn-token" content="([^"]+)">/.exec(page.body)?.[1];
  assert.ok(token);
  const auth = { "X-Cairn-Token": token, Origin: srv.origin };
  return {
    srv,
    port: srv.port,
    token,
    auth,
    get: (p, headers = {}) => call(srv.port, "GET", p, { headers }),
    getWithToken: (p, headers = {}) => call(srv.port, "GET", p, { headers: { "X-Cairn-Token": token, ...headers } }),
    post: (p, json, headers = auth) => call(srv.port, "POST", p, { headers, json }),
  };
}

// ---- 1. ended sessions are kept, but only a few ---------------------------------------------------

test("ended sessions are kept only up to a small number, the oldest dropped first", async () => {
  const d = driven();
  const service = createSessionService({ adapter: d.adapter, maxSessions: 4 });
  const made = [];
  for (let i = 0; i < 60; i++) {
    const live = service.create({ cwd: "/x" });
    made.push(live);
    // Half of them end on their own at once, half because their stream fails: a start that keeps failing.
    if (i % 2) d.sessions[i].channel.end();
    else d.sessions[i].channel.fail(new Error("it would not start"));
    await waitFor(() => live.ended);
  }
  const kept = service.list();
  assert.ok(kept.length <= 16, `${kept.length} kept`);
  assert.equal(kept.length, 16, "a few are kept, so a failure can still be read");
  assert.deepEqual(kept.map((s) => s.id), made.slice(-16).map((s) => s.id), "the newest ones");
  assert.ok(kept.every((s) => s.ended));
  assert.equal(service.get(made[0].id), undefined, "the oldest is gone");
  assert.equal(service.get(made[59].id), made[59]);

  // A running session is never dropped for them, and does not count among them.
  const running = service.create({ cwd: "/x" });
  assert.equal(service.list().length, 17);
  for (let i = 0; i < 20; i++) {
    const live = service.create({ cwd: "/x" });
    d.sessions[d.opened - 1].channel.end();
    await waitFor(() => live.ended);
  }
  assert.equal(service.list().filter((s) => s.ended).length, 16);
  assert.equal(service.get(running.id), running);
  assert.equal(running.ended, false);

  // One the user closed does not take a place among the kept ones.
  const first = service.list().find((s) => s.ended);
  await service.get(first.id).close();
  assert.equal(service.get(first.id), undefined);
  assert.equal(service.list().filter((s) => s.ended).length, 15);
  const more = service.create({ cwd: "/x" });
  d.sessions[d.opened - 1].channel.end();
  await waitFor(() => more.ended);
  assert.equal(service.list().filter((s) => s.ended).length, 16, "the closed one left room");
  await service.shutdown();
  assert.deepEqual(service.list(), []);
});

// ---- 2. a large state frame --------------------------------------------------------------------

const PAST_ID = "11111111-1111-4111-8111-111111111111";

/** A raw GET of a session's stream by a reader that does not read for `pauseMs`; resolves when the connection closes. */
function pausedReader(port, id, { pauseMs }) {
  return new Promise((resolve) => {
    const socket = net.connect(port, "127.0.0.1");
    const chunks = [];
    let bytes = 0;
    socket.on("connect", () => {
      socket.write(`GET /api/sessions/${id}/stream HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n\r\n`);
      socket.pause();
      setTimeout(() => socket.resume(), pauseMs);
    });
    socket.on("data", (c) => {
      bytes += c.length;
      if (bytes < 4096) chunks.push(c);
    });
    socket.on("close", () => resolve({ bytes, head: Buffer.concat(chunks).toString("utf8") }));
    socket.on("error", () => {});
    setTimeout(() => socket.destroy(), 25_000).unref();
  });
}

function bigPast(cwd, textBytes) {
  const text = "x".repeat(textBytes);
  return {
    list: [{ sessionId: PAST_ID, cwd, title: "big", updatedAt: "2026-12-01T00:00:00.000Z", startedIn: null }],
    history: async (id) => [ev(id, "session", { cwd }), ev(id, "prompt", { text: "go" }), ev(id, "text", { text }), ev(id, "turn_end", { ok: true })],
  };
}

test("a resumed session whose state is over 8 MB streams whole", async (t) => {
  const size = 12 * 1024 * 1024;
  const d = driven({ past: bigPast(fs.realpathSync(tempRoot(t)), size) });
  const ctx = await serve(t, d.adapter);
  const r = await ctx.post("/api/sessions", { resume: PAST_ID });
  assert.equal(r.status, 200, r.body);

  const got = await new Promise((resolve, reject) => {
    const req = http.get({ host: "127.0.0.1", port: ctx.port, path: `/api/sessions/${r.json.id}/stream` }, (res) => {
      const chunks = [];
      let bytes = 0;
      res.on("data", (c) => {
        chunks.push(c);
        bytes += c.length;
        if (bytes > size && c.includes("\n\n")) {
          req.destroy();
          resolve(Buffer.concat(chunks).toString("utf8"));
        }
      });
      res.on("close", () => resolve(Buffer.concat(chunks).toString("utf8")));
      res.on("error", () => {});
    });
    req.on("error", () => resolve("")); // the server dropped the connection before a byte came
  });
  const m = /^id: \d+\nevent: state\ndata: (.*)\n\n/.exec(got);
  assert.ok(m, `no whole state frame in ${got.length} bytes`);
  const state = JSON.parse(m[1]);
  assert.equal(state.items.find((i) => i.type === "reply").text.length, size, "the text is not cut");
  assert.equal(r.status, 200);
  assert.equal(ctx.srv.service.get(r.json.id).ended, false, "the session itself is untouched");
});

test("a reader that never drains is still cut off", async (t) => {
  // The reader stops reading while events keep coming. Past the cap the connection is dropped, so what the
  // reader gets is cut short. (The ping interval is left long, so it is the cap that does it.)
  const d = driven();
  const ctx = await serve(t, d.adapter);
  const id = (await ctx.post("/api/sessions", { cwd: fs.realpathSync(tempRoot(t)) })).json.id;
  const reading = pausedReader(ctx.port, id, { pauseMs: 2500 });
  await new Promise((r) => setTimeout(r, 200));
  const chunk = "y".repeat(1024 * 1024);
  const total = 60;
  for (let i = 0; i < total; i++) {
    d.sessions[0].push("text", { text: chunk });
    await new Promise((r) => setImmediate(r));
  }
  const res = await reading;
  assert.ok(res.head.startsWith("HTTP/1.1 200"), res.head.slice(0, 40));
  assert.ok(res.bytes < total * chunk.length, `the reader got ${res.bytes} of ${total * chunk.length} bytes`);
  assert.equal(ctx.srv.service.get(id).ended, false, "the session goes on");
});

test("a reader that stops draining a large state frame is cut off by the ping check; a slow one is not", async (t) => {
  const size = 16 * 1024 * 1024;
  const cwd = fs.realpathSync(tempRoot(t));
  const stalled = await serve(t, driven({ past: bigPast(cwd, size) }).adapter, { pingMs: 20 });
  const idA = (await stalled.post("/api/sessions", { resume: PAST_ID })).json.id;
  const a = await pausedReader(stalled.port, idA, { pauseMs: 1500 });
  assert.ok(a.bytes < size, `cut short: ${a.bytes} of ${size}`);

  const slow = await serve(t, driven({ past: bigPast(cwd, size) }).adapter); // the default ping interval
  const idB = (await slow.post("/api/sessions", { resume: PAST_ID })).json.id;
  const b = await new Promise((resolve) => {
    const socket = net.connect(slow.port, "127.0.0.1", () => {
      socket.write(`GET /api/sessions/${idB}/stream HTTP/1.1\r\nHost: 127.0.0.1:${slow.port}\r\n\r\n`);
      socket.pause();
      setTimeout(() => socket.resume(), 400);
    });
    let bytes = 0;
    socket.on("data", (c) => {
      bytes += c.length;
      if (bytes > size) {
        socket.destroy();
        resolve(bytes);
      }
    });
    socket.on("close", () => resolve(bytes));
    socket.on("error", () => {});
  });
  assert.ok(b > size, `the slow reader got all of it: ${b}`);
});

// ---- 4. finding a past session by its id, and paging ------------------------------------------------

const idOf = (i) => `cccccccc-0000-4000-8000-${String(i).padStart(12, "0")}`;

function manySessions(n, cwd) {
  const out = [];
  for (let i = 1; i <= n; i++) {
    const sessionId = idOf(i);
    out.push({ sessionId, cwd, rows: makeRows({ sessionId, cwd, turns: [{ prompt: `question ${i}`, reply: `answer ${i}` }] }), lastModified: Date.parse("2026-11-01T00:00:00Z") + i * 60_000 });
  }
  return out;
}

const never = () => {
  throw new Error("this test must not start Claude Code");
};

test("a past session is found by its id even when it is not among the first 300", async (t) => {
  const cwd = fs.realpathSync(tempRoot(t));
  const sessions = manySessions(350, cwd);
  const oldest = idOf(1);
  const newest = idOf(350);

  {
    const sdk = createReplaySessions({ sessions }); // returns 300 unless it is given a limit, like the real one
    const adapter = createAdapter({ query: never, sessions: sdk, env: {} });
    const ctx = await serve(t, adapter);
    const label = "by its id";

    const all = (await ctx.getWithToken("/api/past")).json;
    assert.equal(all.length, 350, `${label}: every session is listed, not the first 300`);
    assert.equal(all[0].sessionId, newest);
    assert.equal(all.at(-1).sessionId, oldest);

    const read = await ctx.getWithToken(`/api/past/${oldest}`);
    assert.equal(read.status, 200, `${label}: ${read.body.slice(0, 120)}`);
    assert.equal(read.json.items.find((i) => i.type === "reply").text, "answer 1");

    assert.equal((await ctx.getWithToken(`/api/past/${idOf(999)}`)).status, 404, `${label}: an id nothing has`);

    const resumed = await ctx.post("/api/sessions", { resume: oldest });
    assert.equal(resumed.status, 200, `${label}: ${resumed.body}`);
    assert.equal((await ctx.post("/api/sessions", { resume: oldest })).status, 409);
    await ctx.srv.close();
  }
});

test("GET /api/past can be paged, and a bad page is refused", async (t) => {
  const cwd = fs.realpathSync(tempRoot(t));
  const sdk = createReplaySessions({ sessions: manySessions(350, cwd) });
  const ctx = await serve(t, createAdapter({ query: never, sessions: sdk, env: {} }));
  const ids = (r) => r.json.map((p) => p.sessionId);

  const page = await ctx.getWithToken("/api/past?limit=10&offset=5");
  assert.equal(page.status, 200);
  assert.deepEqual(ids(page), Array.from({ length: 10 }, (_, k) => idOf(350 - 5 - k)));
  assert.ok(page.json.every((p) => p.liveId === null));
  assert.equal((await ctx.getWithToken("/api/past?limit=5")).json.length, 5);
  assert.deepEqual(ids(await ctx.getWithToken("/api/past?limit=5&offset=348")), [idOf(2), idOf(1)]);
  assert.deepEqual((await ctx.getWithToken("/api/past?offset=400")).json, []);
  for (const bad of ["limit=0", "limit=-1", "limit=abc", "limit=1.5", "limit=100000", "offset=-1", "offset=x", "limit=5&offset=1e9"]) {
    assert.equal((await ctx.getWithToken(`/api/past?${bad}`)).status, 400, bad);
  }
});

// ---- 6. the token for the past routes ---------------------------------------------------------------

test("GET /api/past and /api/past/:id need the token; the other GET routes do not", async (t) => {
  const cwd = fs.realpathSync(tempRoot(t));
  const sdk = createReplaySessions({ sessions: manySessions(2, cwd) });
  const ctx = await serve(t, createAdapter({ query: never, sessions: sdk, env: {} }));
  const id = idOf(1);

  for (const p of ["/api/past", `/api/past/${id}`]) {
    const none = await ctx.get(p);
    assert.equal(none.status, 403, `${p} without a token`);
    assert.ok(none.json?.error);
    assert.equal((await ctx.get(p, { "X-Cairn-Token": "not-the-token" })).status, 403, `${p} with a wrong token`);
    assert.equal((await ctx.get(p, { "X-Cairn-Token": "" })).status, 403, `${p} with an empty token`);
    assert.equal((await ctx.get(p, { "X-Cairn-Token": ctx.token, Origin: "http://evil.example" })).status, 403, `${p} token but another origin`);
    assert.equal((await ctx.get(p, { "X-Cairn-Token": ctx.token, "Sec-Fetch-Site": "cross-site" })).status, 403, `${p} token but cross-site`);
    assert.equal((await ctx.getWithToken(p)).status, 200, `${p} with the token`);
  }
  // A refused request asks the SDK nothing.
  const asked = sdk.calls.length;
  await ctx.get("/api/past");
  await ctx.get(`/api/past/${id}`);
  await ctx.get("/api/past", { "X-Cairn-Token": "nope" });
  assert.equal(sdk.calls.length, asked);

  assert.equal((await ctx.get("/api/capabilities")).status, 200, "the other reads keep to the rules they had");
  assert.equal((await ctx.get("/api/sessions")).status, 200);
});
