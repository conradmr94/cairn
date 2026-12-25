// The terminal panel. One command at a time in a live session's folder, its output streamed, with stop.
//   T6 a command runs in the session folder and its output and exit code arrive
//   T7 stopping a run ends it and what it started          T8 one run at a time per session
//   T9 the shell routes are guarded and bounded            T10 output is bounded           T10a output is text, never HTML
//
// Rig: the fake adapter, a server over it, a folder of the test's own (in the OS temp folder, removed after) that is the folder of one
// live session, and /bin/sh as the shell (so what the person's own profile prints cannot get into an answer). Nothing here starts the SDK
// or a real Claude Code. Every test ends the processes it started: a run is stopped, or the server is closed, which ends every run.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { pathToFileURL, fileURLToPath } from "node:url";
import { createAdapter as createFake } from "../src/adapter/fake.js";
import { startSessionServer } from "../src/session/server.js";
import { loadPage } from "./fake-dom.js";
import { tempRoot, waitFor, sleep } from "./helpers.js";

const PAST = "f1000000-0000-4000-8000-000000000001";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// Undivided runs a command with a shell given as a / path, else /bin/sh (src/session/shell.js). Windows has neither, so there the panel's
// own tests run and those that need a real command do not.
const NEEDS_SH = { skip: process.platform === "win32" && "the terminal panel needs /bin/sh, which Windows does not have" };

// ---- small helpers ------------------------------------------------------------------------------------------

function call(port, method, urlPath, { headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : typeof body === "string" ? body : JSON.stringify(body);
    const h = { ...headers };
    if (data !== null) {
      h["Content-Type"] = "application/json";
      h["Content-Length"] = Buffer.byteLength(data);
    }
    const req = http.request({ host: "127.0.0.1", port, method, path: urlPath, headers: h }, (res) => {
      const chunks = [];
      res.on("data", (d) => chunks.push(d));
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        let json = null;
        try { json = JSON.parse(text); } catch { /* not JSON */ }
        resolve({ status: res.statusCode, headers: res.headers, body: text, json });
      });
    });
    req.on("error", reject);
    req.end(data ?? undefined);
  });
}

/** Reads a server-sent events stream: the frames so far, and a way to wait for one. */
function sse(port, urlPath, headers, t) {
  const frames = [];
  let status = null;
  let ended = false;
  const waiters = [];
  const notify = () => { for (const w of [...waiters]) w(); };
  const req = http.request({ host: "127.0.0.1", port, method: "GET", path: urlPath, headers }, (res) => {
    status = res.statusCode;
    let buffer = "";
    res.setEncoding("utf8");
    res.on("data", (d) => {
      buffer += d;
      let cut;
      while ((cut = buffer.indexOf("\n\n")) >= 0) {
        const raw = buffer.slice(0, cut);
        buffer = buffer.slice(cut + 2);
        let event = "message";
        const data = [];
        for (const line of raw.split("\n")) {
          if (line.startsWith("event:")) event = line.slice(6).trim();
          else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
        }
        if (data.length) frames.push({ event, data: JSON.parse(data.join("\n")) });
      }
      notify();
    });
    res.on("end", () => { ended = true; notify(); });
    res.on("error", () => { ended = true; notify(); });
  });
  req.on("error", () => { ended = true; notify(); });
  req.end();
  t?.after(() => req.destroy());
  const api = {
    frames,
    get status() { return status; },
    get ended() { return ended; },
    close: () => req.destroy(),
    /** Resolves with the first frame of `event` that has not been looked at, or rejects after `ms`. */
    async exit(ms = 8000) {
      const start = Date.now();
      while (!frames.some((f) => f.event === "exit")) {
        if (ended) break;
        if (Date.now() - start > ms) throw new Error(`no exit frame after ${ms} ms; got ${JSON.stringify(frames).slice(0, 500)}`);
        await new Promise((r) => { waiters.push(r); setTimeout(r, 50); });
      }
      return frames.find((f) => f.event === "exit")?.data;
    },
    text: (kind) => frames.filter((f) => f.event === kind).map((f) => f.data.text).join(""),
  };
  return api;
}

const alive = (pid) => {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; }
};
const goneWithin = async (pid, ms = 5000) => {
  const start = Date.now();
  while (alive(pid)) {
    if (Date.now() - start > ms) return false;
    await sleep(25);
  }
  return true;
};

/** A server with one live session in `cwd`, a shell that is /bin/sh, and the token. */
async function rigIn(t, cwd, { shell = {}, serverOptions = {}, adapter = null, held = undefined } = {}) {
  const past = [{ sessionId: PAST, cwd, title: "In the folder", updatedAt: "2026-12-01T00:00:00.000Z", startedIn: "terminal", events: [{ sessionId: PAST, agentId: null, parentAgentId: null, ts: "2026-12-01T00:00:00.000Z", kind: "prompt", text: "hi", promptId: "p1" }] }];
  const srv = await startSessionServer({ adapter: adapter ?? createFake({ delayMs: 1, past, ...(held ? { held } : {}) }), port: 0, host: "127.0.0.1", shell: { shell: "/bin/sh", login: false, ...shell }, ...serverOptions });
  let closed = false;
  const shutdown = () => (closed ? Promise.resolve() : ((closed = true), srv.close()));
  t.after(shutdown);
  const origin = `http://127.0.0.1:${srv.port}`;
  const page = await call(srv.port, "GET", "/");
  const token = /<meta name="undivided-token" content="([^"]+)">/.exec(page.body)?.[1];
  assert.ok(token, "the served page carries the token");
  const auth = { "X-Undivided-Token": token, Origin: origin };
  const made = await call(srv.port, "POST", "/api/sessions", { headers: auth, body: { cwd } });
  assert.equal(made.status, 200, made.body);
  const live = made.json.id;
  const base = `/api/sessions/${live}/shell`;
  return {
    srv,
    port: srv.port,
    origin,
    token,
    auth,
    live,
    base,
    shutdown,
    get: (p, headers = auth) => call(srv.port, "GET", p, { headers }),
    post: (p, body, headers = auth) => call(srv.port, "POST", p, { headers, body }),
    run: (command) => call(srv.port, "POST", base, { headers: auth, body: { command } }),
    stop: (runId) => call(srv.port, "POST", `${base}/${runId}/stop`, { headers: auth, body: {} }),
    stream: (runId) => sse(srv.port, `${base}/${runId}/stream`, auth, t),
    /** Starts a command, ends it with the test whatever happens. */
    async start(command) {
      const r = await call(srv.port, "POST", base, { headers: auth, body: { command } });
      assert.equal(r.status, 200, r.body);
      t.after(() => call(srv.port, "POST", `${base}/${r.json.runId}/stop`, { headers: auth, body: {} }).catch(() => {}));
      return r.json.runId;
    },
  };
}

const folder = (t) => fs.realpathSync(tempRoot(t));

/** An adapter whose sessions say nothing and can each be ended from the test (Claude Code going away): `end(n)` ends the n-th opened. */
function endable() {
  const ends = [];
  const adapter = {
    capabilities: async () => ({ modes: ["default"], models: [] }),
    open: () => {
      let done = false;
      let wake = null;
      const finish = () => { done = true; wake?.(); };
      ends.push(finish);
      const events = { [Symbol.asyncIterator]: () => ({ next: async () => { while (!done) await new Promise((r) => (wake = r)); return { value: undefined, done: true }; }, return: async () => ({ value: undefined, done: true }) }) };
      return { events, sessionId: `endable-${ends.length}`, send() {}, interrupt: async () => {}, answer() {}, setMode: async () => {}, setModel: async () => {}, close: async () => finish() };
    },
  };
  return { adapter, end: (n) => ends[n - 1]() };
}

/** Pids a test started (found in the output), killed when the test is over whatever happened. */
const reap = (t, pids) => t.after(() => { for (const p of pids) try { process.kill(p, "SIGKILL"); } catch { /* gone */ } });
const pidIn = (text, name) => Number(new RegExp(`${name}=(\\d+)`).exec(text)?.[1]);

// ---- T6 -----------------------------------------------------------------------------------------------------

test("a command runs in the session folder and its output and exit code arrive", NEEDS_SH, async (t) => {
  await t.test("the folder, both streams and the exit code", async (t) => {
    const dir = folder(t);
    const rig = await rigIn(t, dir);
    const runId = await rig.start("pwd; echo hi; echo no >&2; exit 3");
    assert.match(runId, /^[A-Za-z0-9_-]{8,}$/);
    const s = rig.stream(runId);
    const exit = await s.exit();
    assert.equal(s.status, 200);
    assert.deepEqual(exit, { code: 3, signal: null, truncated: false });
    assert.equal(s.text("out"), `${dir}\nhi\n`, "the folder's path, then hi, as out");
    assert.equal(s.text("err"), "no\n", "and the other stream as err");
    assert.deepEqual(s.frames.map((f) => f.event).filter((e) => e !== "out" && e !== "err"), ["exit"]);
  });

  await t.test("a reload reads the kept output again, and the session says which run it is", async (t) => {
    const dir = folder(t);
    const rig = await rigIn(t, dir);
    assert.deepEqual((await rig.get(rig.base)).json, { runId: null }, "nothing has run yet");
    const runId = await rig.start("echo first; echo second >&2");
    await rig.stream(runId).exit();
    const now = await rig.get(rig.base);
    assert.equal(now.status, 200);
    assert.deepEqual(now.json, { runId, command: "echo first; echo second >&2", running: false });
    const again = rig.stream(runId);
    assert.deepEqual(await again.exit(), { code: 0, signal: null, truncated: false });
    assert.equal(again.text("out"), "first\n");
    assert.equal(again.text("err"), "second\n");
    // A second command replaces the first: the first run's address is gone.
    const next = await rig.start("echo third");
    assert.equal((await rig.get(`${rig.base}/${runId}/stream`)).status, 404, "the earlier run is no longer kept");
    assert.equal((await rig.get(rig.base)).json.runId, next);
  });

  await t.test("Undivided's environment, less the API key variables", async (t) => {
    const dir = folder(t);
    const rig = await rigIn(t, dir, { shell: { env: { PATH: process.env.PATH, ANTHROPIC_API_KEY: "sk-secret", ANTHROPIC_AUTH_TOKEN: "tok-secret", KEPT: "yes" } } });
    const runId = await rig.start('echo "key=[$ANTHROPIC_API_KEY] tok=[$ANTHROPIC_AUTH_TOKEN] kept=[$KEPT]"');
    const s = rig.stream(runId);
    await s.exit();
    assert.equal(s.text("out"), "key=[] tok=[] kept=[yes]\n");
  });

  await t.test("no terminal is attached, and nothing is read from the keyboard", async (t) => {
    const rig = await rigIn(t, folder(t));
    const runId = await rig.start('if [ -t 0 ] || [ -t 1 ]; then echo tty; else echo notty; fi; cat; echo after-cat');
    const s = rig.stream(runId);
    assert.equal((await s.exit()).code, 0, "cat reads end of input at once instead of waiting");
    assert.equal(s.text("out"), "notty\nafter-cat\n");
  });

  await t.test("output that a background process writes shortly after the shell has gone is not cut off", async (t) => {
    const rig = await rigIn(t, folder(t));
    const runId = await rig.start("(sleep 0.6; echo late-tail) & echo head; exit 0");
    const s = rig.stream(runId);
    const exit = await s.exit(8000);
    assert.equal(exit.code, 0);
    assert.equal(s.text("out"), "head\nlate-tail\n", "the run is over when its output is, not a fixed moment after the shell");
  });

  await t.test("a command that does not exist is an exit code, not a failure of the route", async (t) => {
    const rig = await rigIn(t, folder(t));
    const runId = await rig.start("no-such-command-here-9");
    const s = rig.stream(runId);
    assert.equal((await s.exit()).code, 127);
    assert.match(s.text("err"), /not found/);
  });
});

// ---- T7 -----------------------------------------------------------------------------------------------------

test("stopping a run ends it and what it started", NEEDS_SH, async (t) => {
  await t.test("the shell and the sleep it started are both gone within 5 s", async (t) => {
    const rig = await rigIn(t, folder(t));
    const runId = await rig.start("echo shell=$$; sleep 60 & echo child=$!; wait");
    const s = rig.stream(runId);
    await waitFor(() => /child=\d+/.test(s.text("out")), { timeoutMs: 4000 });
    const shellPid = Number(/shell=(\d+)/.exec(s.text("out"))[1]);
    const childPid = Number(/child=(\d+)/.exec(s.text("out"))[1]);
    t.after(() => { for (const p of [shellPid, childPid]) try { process.kill(p, "SIGKILL"); } catch { /* gone */ } });
    assert.ok(alive(shellPid) && alive(childPid), "both are running before the stop");
    assert.equal((await rig.get(rig.base)).json.running, true);
    const stopped = await rig.stop(runId);
    assert.equal(stopped.status, 200);
    assert.deepEqual(stopped.json, { ok: true });
    const exit = await s.exit(5000);
    assert.ok(exit.signal === "SIGTERM" || exit.code !== 0, `it did not end well: ${JSON.stringify(exit)}`);
    assert.ok(await goneWithin(shellPid), "the shell is gone");
    assert.ok(await goneWithin(childPid), "and so is what it started");
    assert.equal((await rig.get(rig.base)).json.running, false);
    // The terminal is free again.
    assert.equal((await rig.run("echo again")).status, 200);
  });

  await t.test("a program that ignores the first signal is killed after the wait", async (t) => {
    const rig = await rigIn(t, folder(t), { shell: { killAfterMs: 1500 } }); // far longer than the pause below, so the order is the same on a slow machine
    const runId = await rig.start("trap '' TERM; echo shell=$$; sleep 60 & echo child=$!; wait");
    const s = rig.stream(runId);
    await waitFor(() => /child=\d+/.test(s.text("out")), { timeoutMs: 4000 });
    const pids = [/shell=(\d+)/, /child=(\d+)/].map((re) => Number(re.exec(s.text("out"))[1]));
    t.after(() => { for (const p of pids) try { process.kill(p, "SIGKILL"); } catch { /* gone */ } });
    await rig.stop(runId);
    await sleep(100);
    assert.ok(pids.some(alive), "it ignored the first signal, so something is still alive just after it");
    const exit = await s.exit(5000);
    assert.equal(exit.signal, "SIGKILL");
    for (const pid of pids) assert.ok(await goneWithin(pid), `process ${pid} is gone after the kill`);
  });

  await t.test("a member of the group that ignores the signal does not survive the shell's own exit", async (t) => {
    const rig = await rigIn(t, folder(t), { shell: { killAfterMs: 400 } });
    // The shell becomes `sleep 7124`, which ends on the first signal; the one in the background ignores it and holds the output open.
    const runId = await rig.start("echo bg_unused=1; (trap '' TERM; exec sleep 7123) & echo bg=$!; exec sleep 7124");
    const s = rig.stream(runId);
    await waitFor(() => /bg=\d+/.test(s.text("out")), { timeoutMs: 4000 });
    const bg = pidIn(s.text("out"), "bg");
    reap(t, [bg]);
    assert.ok(alive(bg));
    await rig.stop(runId);
    await s.exit(5000);
    assert.ok(await goneWithin(bg, 3000), "what ignored SIGTERM is killed, not left behind");
  });

  await t.test("every run ends when the server closes, and so does one whose session is closed", async (t) => {
    const rig = await rigIn(t, folder(t), { shell: { killAfterMs: 300 } });
    const a = rig.stream(await rig.start("echo p=$$; sleep 60 & echo c=$!; wait"));
    await waitFor(() => /c=\d+/.test(a.text("out")), { timeoutMs: 4000 });
    const pids = [/p=(\d+)/, /c=(\d+)/].map((re) => Number(re.exec(a.text("out"))[1]));
    t.after(() => { for (const p of pids) try { process.kill(p, "SIGKILL"); } catch { /* gone */ } });
    await rig.shutdown();
    for (const pid of pids) assert.ok(await goneWithin(pid), `process ${pid} is gone once the server has closed`);

    const rig2 = await rigIn(t, folder(t));
    const b = rig2.stream(await rig2.start("echo p=$$; sleep 60 & echo c=$!; wait"));
    await waitFor(() => /c=\d+/.test(b.text("out")), { timeoutMs: 4000 });
    const pids2 = [/p=(\d+)/, /c=(\d+)/].map((re) => Number(re.exec(b.text("out"))[1]));
    t.after(() => { for (const p of pids2) try { process.kill(p, "SIGKILL"); } catch { /* gone */ } });
    assert.equal((await rig2.post(`/api/sessions/${rig2.live}/close`, {})).status, 200);
    for (const pid of pids2) assert.ok(await goneWithin(pid), `process ${pid} is gone once its session is closed`);
  });
});

// ---- a command that leaves a process behind -----------------------------------------------------------------

test("what a command leaves running is ended with its session and with the server", NEEDS_SH, async (t) => {
  await t.test("closing the session kills it", async (t) => {
    const rig = await rigIn(t, folder(t), { shell: { idleMs: 150 } });
    const s = rig.stream(await rig.start("sleep 8123 & echo bg=$!"));
    const exit = await s.exit(5000);
    assert.equal(exit.code, 0, "the run is over while the sleep goes on");
    const bg = pidIn(s.text("out"), "bg");
    reap(t, [bg]);
    assert.ok(alive(bg), "it was left running by the command");
    assert.equal((await rig.post(`/api/sessions/${rig.live}/close`, {})).status, 200);
    assert.ok(await goneWithin(bg), "and goes with the session");
  });

  await t.test("closing the server kills it", async (t) => {
    const rig = await rigIn(t, folder(t), { shell: { idleMs: 150 } });
    const s = rig.stream(await rig.start("sleep 8124 & echo bg=$!"));
    await s.exit(5000);
    const bg = pidIn(s.text("out"), "bg");
    reap(t, [bg]);
    assert.ok(alive(bg));
    await rig.shutdown();
    assert.ok(await goneWithin(bg), "and goes with the server");
  });

  await t.test("the handler that ends them when the process exits is there while runs may exist, and gone after the server closes", async (t) => {
    const before = process.listenerCount("exit");
    const rig = await rigIn(t, folder(t));
    await rig.start("echo x");
    assert.equal(process.listenerCount("exit"), before + 1);
    await rig.shutdown();
    assert.equal(process.listenerCount("exit"), before, "no handler is left for the next server");
  });

  await t.test("a process that exits without closing anything takes them with it", async (t) => {
    const script = `
      import { createShells } from ${JSON.stringify(pathToFileURL(path.join(ROOT, "src/session/shell.js")).href)};
      const shells = createShells({ shell: "/bin/sh", login: false, idleMs: 100 });
      const seen = [];
      shells.start("s", process.cwd(), "echo live=$$; sleep 8125 & echo bg=$!; sleep 8126 & echo bg2=$!; wait");
      const sub = shells.subscribe("s", shells.current("s").runId, { onOut: (k, text) => { seen.push(text); if (/bg2=\\d+/.test(seen.join(""))) { console.log(seen.join("")); process.exit(0); } }, onExit() {} });
    `;
    const child = await new Promise((resolve, reject) => {
      const p = spawn(process.execPath, ["--input-type=module", "-e", script], { cwd: folder(t) });
      let out = "";
      p.stdout.on("data", (d) => (out += d));
      p.stderr.on("data", (d) => (out += d));
      p.on("error", reject);
      p.on("close", () => resolve(out));
    });
    const pids = [pidIn(child, "live"), pidIn(child, "bg"), pidIn(child, "bg2")];
    reap(t, pids);
    assert.ok(pids.every(Number.isInteger), child);
    for (const pid of pids) assert.ok(await goneWithin(pid), `process ${pid} died with its parent`);
  });
});

// ---- T8 -----------------------------------------------------------------------------------------------------

test("one run at a time per session", NEEDS_SH, async (t) => {
  const rig = await rigIn(t, folder(t));
  const first = await rig.start("echo one; sleep 30");
  const s = rig.stream(first);
  await waitFor(() => s.text("out").includes("one"), { timeoutMs: 4000 });
  const second = await rig.run("echo two");
  assert.equal(second.status, 409);
  assert.match(second.json.error, /already|one at a time|running/i, "in words");
  assert.deepEqual((await rig.get(rig.base)).json, { runId: first, command: "echo one; sleep 30", running: true }, "the first goes on");
  assert.equal(s.ended, false);
  assert.equal(s.frames.some((f) => f.event === "exit"), false);
  assert.equal(s.text("out").includes("two"), false);
  await rig.stop(first);
  await s.exit(5000);
  assert.equal((await rig.run("echo two")).status, 200, "free once the first has ended");
});

// ---- T9 -----------------------------------------------------------------------------------------------------

test("the shell routes are guarded and bounded", NEEDS_SH, async (t) => {
  const dir = folder(t);
  const rig = await rigIn(t, dir);
  const marker = path.join(dir, "ran.txt");
  const command = `touch ${marker}`;
  const noRun = async (what) => {
    await sleep(150);
    assert.equal(fs.existsSync(marker), false, `${what}: nothing ran`);
    assert.equal((await rig.get(rig.base)).json.runId, null, `${what}: no run is kept`);
  };

  const bad = [
    ["without the token", { Origin: rig.origin }],
    ["with a wrong token", { "X-Undivided-Token": "wrong", Origin: rig.origin }],
    ["without an Origin", { "X-Undivided-Token": rig.token }],
    ["from a foreign origin", { ...rig.auth, Origin: "http://evil.example" }],
    ["under a foreign host", { ...rig.auth, Host: "evil.example" }],
    ["under a rebound host", { ...rig.auth, Host: `evil.example:${rig.port}` }],
  ];
  for (const [what, headers] of bad) {
    const r = await rig.post(rig.base, { command }, headers);
    assert.equal(r.status, 403, `a command ${what}`);
    await noRun(what);
  }
  // Nothing is looked up before the token is: an unknown session is 403 without it, 404 with it.
  assert.equal((await rig.post("/api/sessions/nope/shell", { command }, { Origin: rig.origin })).status, 403);
  assert.equal((await rig.post("/api/sessions/nope/shell", { command })).status, 404);
  assert.equal((await rig.post(`/api/sessions/${PAST}/shell`, { command })).status, 404, "a past session's id is not a live session's: no terminal");
  assert.equal((await rig.get(`/api/sessions/${PAST}/shell`)).status, 404);
  assert.equal((await rig.post(`/api/past/${PAST}/shell`, { command })).status, 404, "and there is no route on /api/past");

  // The reading routes are guarded as the file routes are.
  const runId = await rig.start("echo secret-output");
  await rig.stream(runId).exit();
  for (const url of [rig.base, `${rig.base}/${runId}/stream`]) {
    assert.equal((await rig.get(url)).status, 200, `${url} works with the token`);
    const without = await rig.get(url, { Origin: rig.origin });
    assert.equal(without.status, 403, `${url} without the token`);
    assert.doesNotMatch(without.body, /secret-output/);
    assert.equal((await rig.get(url, { "X-Undivided-Token": "wrong", Origin: rig.origin })).status, 403);
    assert.equal((await rig.get(url, { ...rig.auth, Origin: "http://evil.example" })).status, 403);
    assert.equal((await rig.get(url, { ...rig.auth, Host: "evil.example" })).status, 403);
    assert.equal((await rig.get(url, { ...rig.auth, "Sec-Fetch-Site": "cross-site" })).status, 403);
  }
  for (const [what, headers] of bad) assert.equal((await rig.post(`${rig.base}/${runId}/stop`, {}, headers)).status, 403, `stop ${what}`);
  assert.equal((await rig.get(`/api/sessions/nope/shell/${runId}/stream`)).status, 404);
  assert.equal((await rig.get(`${rig.base}/not-a-run/stream`)).status, 404);
  assert.equal((await rig.stop("not-a-run")).status, 404);

  // The command is bounded: at most 8 KiB, no NUL, a string with something in it.
  const pad = (n) => `echo ok #${"x".repeat(n - "echo ok #".length)}`;
  assert.equal(Buffer.byteLength(pad(8192)), 8192);
  for (const body of [{ command: `${pad(8192)}y` }, { command: "echo é".padEnd(9000, "é") }, { command: "echo a\u0000b" }, { command: "" }, { command: "   " }, { command: 5 }, { command: ["ls"] }, {}, { cmd: "ls" }]) {
    const r = await rig.post(rig.base, body);
    assert.equal(r.status, 400, JSON.stringify(body).slice(0, 60));
    assert.ok(typeof r.json?.error === "string" && r.json.error, "in words");
  }
  assert.equal((await rig.post(rig.base, "not json{")).status, 400);
  const exactly = await rig.run(pad(8192));
  assert.equal(exactly.status, 200, "8 KiB exactly is allowed");
  const s = rig.stream(exactly.json.runId);
  await s.exit();
  assert.equal(s.text("out"), "ok\n");
  assert.equal(fs.existsSync(marker), false, "nothing that was refused ran");
});

test("a session that has ended, or is only watched, has no terminal; one dropped from the list takes its run with it", NEEDS_SH, async (t) => {
  await t.test("an ended session is 409 in words", async (t) => {
    const e = endable();
    const rig = await rigIn(t, folder(t), { adapter: e.adapter });
    e.end(1);
    await waitFor(() => rig.srv.service.get(rig.live)?.ended, { timeoutMs: 4000 });
    const r = await rig.run("touch ran.txt");
    assert.equal(r.status, 409);
    assert.match(r.json.error, /ended/i);
    assert.equal((await rig.get(rig.base)).json.runId, null, "nothing ran");
  });

  await t.test("a session that another program runs and Undivided only watches is 409; a past one is 404", async (t) => {
    const rig = await rigIn(t, folder(t), { held: { [PAST]: "busy" } });
    const watch = sse(rig.port, `/api/past/${PAST}/stream`, rig.auth, t);
    await waitFor(() => watch.frames.length > 0, { timeoutMs: 4000 });
    assert.equal(watch.status, 200, "the watch is open");
    const r = await rig.post(`/api/sessions/${PAST}/shell`, { command: "echo no" });
    assert.equal(r.status, 409);
    assert.match(r.json.error, /watching|elsewhere/i);
    assert.equal((await rig.post(`/api/sessions/${randomUUID()}/shell`, { command: "echo no" })).status, 404, "an id nothing has is 404");
  });

  await t.test("when the list drops the oldest ended session, its run ends", async (t) => {
    const e = endable();
    const rig = await rigIn(t, folder(t), { adapter: e.adapter, serverOptions: { maxEnded: 1 } });
    const s = rig.stream(await rig.start("echo p=$$; sleep 8127 & echo bg=$!; wait"));
    await waitFor(() => /bg=\d+/.test(s.text("out")), { timeoutMs: 4000 });
    const pids = [pidIn(s.text("out"), "p"), pidIn(s.text("out"), "bg")];
    reap(t, pids);
    e.end(1); // the session with the run ends (the run goes on: it is still the person's)
    await waitFor(() => rig.srv.service.get(rig.live)?.ended, { timeoutMs: 4000 });
    assert.ok(pids.every(alive));
    const made = await rig.post("/api/sessions", { cwd: folder(t) });
    assert.equal(made.status, 200, made.body);
    e.end(2);
    await waitFor(() => rig.srv.service.get(made.json.id)?.ended, { timeoutMs: 4000 });
    assert.equal(rig.srv.service.get(rig.live), undefined, "the first ended session was dropped");
    for (const pid of pids) assert.ok(await goneWithin(pid), `process ${pid} went with it`);
  });
});

// ---- T10 ----------------------------------------------------------------------------------------------------

const THREE_MIB = "head -c 3145728 /dev/zero | tr '\\000' x";

test("output is bounded", NEEDS_SH, async (t) => {
  await t.test("the kept output, the stream and the exit say so", async (t) => {
    const rig = await rigIn(t, folder(t));
    const runId = await rig.start(THREE_MIB);
    await waitFor(() => rig.srv.shells.stats(rig.live)?.running === false, { timeoutMs: 15000, everyMs: 50 });
    const stats = rig.srv.shells.stats(rig.live);
    assert.ok(stats.keptBytes <= 1024 * 1024, `kept ${stats.keptBytes} bytes: at most 1 MiB`);
    assert.ok(stats.keptBytes < 2 * 1024 * 1024, "far under the 2 MiB the plan allows");
    assert.ok(stats.keptBytes > 512 * 1024, "and it did keep the end of the output");
    // A reader that comes late gets what is kept, and the exit says that older output was dropped.
    const late = rig.stream(runId);
    const exit = await late.exit(15000);
    assert.equal(exit.truncated, true);
    assert.equal(exit.code, 0);
    const got = Buffer.byteLength(late.text("out"));
    assert.ok(got <= 1024 * 1024 && got > 512 * 1024, `the late reader was sent ${got} bytes`);
    // A reader that was there from the start is sent all of it as it comes, and ends with the same exit.
    const rig2 = await rigIn(t, folder(t));
    const live = rig2.stream(await rig2.start(THREE_MIB));
    const exit2 = await live.exit(15000);
    assert.equal(exit2.truncated, true);
    assert.equal(Buffer.byteLength(live.text("out")), 3 * 1024 * 1024, "streamed whole to a reader that kept up");
    assert.ok(rig2.srv.shells.stats(rig2.live).keptBytes <= 1024 * 1024, "while the server kept the last MiB");
  });

  await t.test("many tiny writes are kept as few blocks", async (t) => {
    const rig = await rigIn(t, folder(t));
    // 400,000 writes of 2 bytes each: 800 KB, under what is kept, so nothing is dropped
    const runId = await rig.start("awk 'BEGIN { for (i = 0; i < 400000; i++) { printf \"ab\"; fflush() } }'");
    await waitFor(() => rig.srv.shells.stats(rig.live)?.running === false, { timeoutMs: 30000, everyMs: 50 });
    const stats = rig.srv.shells.stats(rig.live);
    assert.equal(stats.keptBytes, 800000, "all of it is kept");
    assert.ok(stats.blocks <= 800000 / 4096 + 4, `${stats.blocks} blocks hold it, not one for each write`);
    const late = rig.stream(runId);
    const exit = await late.exit(10000);
    assert.equal(exit.truncated, false);
    assert.equal(late.text("out"), "ab".repeat(400000), "and in order, whole");
  });

  await t.test("a small run is not truncated", async (t) => {
    const rig = await rigIn(t, folder(t));
    const s = rig.stream(await rig.start("echo small"));
    assert.equal((await s.exit()).truncated, false);
  });

  await t.test("the page's copy stays bounded too (the store)", async (t) => {
    const rig = await rigIn(t, folder(t));
    const store = await storeFor(t, rig);
    assert.equal((await store.commands.shellRun(THREE_MIB)).ok, true);
    await waitFor(() => store.meta.get().shell?.exit, { timeoutMs: 20000, everyMs: 50 });
    const shell = store.meta.get().shell;
    assert.equal(shell.running, false);
    assert.equal(shell.exit.truncated, true);
    assert.equal(shell.exit.code, 0);
    const chars = shell.output.reduce((n, o) => n + o.text.length, 0);
    assert.ok(chars <= 1024 * 1024 + 65536, `the page holds ${chars} characters`);
    assert.ok(chars > 512 * 1024);
  });
});

// ---- the store, over a real server --------------------------------------------------------------------------

/** A store that talks to the rig's server with the page's relative addresses, and one session attached. */
async function storeFor(t, rig) {
  const { createStore } = await import(pathToFileURL(path.join(ROOT, "web/store.js")).href);
  const withOrigin = (url, opts = {}) => fetch(`${rig.origin}${url}`, { ...opts, headers: { ...(opts.headers ?? {}), Origin: rig.origin } });
  const store = createStore({ fetch: withOrigin, token: rig.token, EventSource: function Quiet() { this.addEventListener = () => {}; this.close = () => {}; } });
  t.after(() => store.close());
  store.meta.attach(rig.live);
  assert.equal(store.meta.get().handle, rig.live);
  return store;
}

test("the store runs a command, shows its output as it comes, stops it, and finds it again after a reload", NEEDS_SH, async (t) => {
  const rig = await rigIn(t, folder(t));
  const store = await storeFor(t, rig);
  assert.equal(store.meta.get().shell, null, "nothing has run");
  assert.equal((await store.commands.shellRun("")).ok, false, "an empty command is refused in words");
  assert.equal((await store.commands.shellStop()).ok, false, "and so is a stop with nothing running");

  const r = await store.commands.shellRun("echo one; echo two >&2; sleep 30");
  assert.equal(r.ok, true);
  await waitFor(() => (store.meta.get().shell?.output ?? []).some((o) => o.kind === "err" && o.text.includes("two")), { timeoutMs: 5000 });
  let shell = store.meta.get().shell;
  assert.equal(shell.running, true);
  assert.equal(shell.command, "echo one; echo two >&2; sleep 30");
  assert.equal(shell.exit, null);
  assert.ok(shell.output.some((o) => o.kind === "out" && o.text.includes("one")));
  assert.equal(store.meta.get().error, null, "nothing goes to the page's banner");

  const second = await store.commands.shellRun("echo nope");
  assert.equal(second.ok, false);
  assert.match(second.error, /already|running|one at a time/i);
  assert.equal(store.meta.get().shell.running, true, "the first goes on");

  // A reload: a new store on the same session finds the run and its output.
  const again = await storeFor(t, rig);
  assert.equal(again.meta.get().shell, null);
  assert.equal((await again.commands.shellLoad()).ok, true);
  await waitFor(() => (again.meta.get().shell?.output ?? []).some((o) => o.text.includes("one")), { timeoutMs: 5000 });
  assert.equal(again.meta.get().shell.running, true);
  assert.equal(again.meta.get().shell.command, "echo one; echo two >&2; sleep 30");

  assert.equal((await store.commands.shellStop()).ok, true);
  await waitFor(() => store.meta.get().shell?.exit, { timeoutMs: 6000 });
  shell = store.meta.get().shell;
  assert.equal(shell.running, false);
  assert.equal(shell.exit.signal, "SIGTERM");
  await waitFor(() => again.meta.get().shell?.exit, { timeoutMs: 6000 });

  // Another session's page does not show it: the shell belongs to the session shown.
  store.meta.detach();
  assert.equal(store.meta.get().shell, null);
  assert.deepEqual(await store.commands.shellRun("echo x"), { ok: false, error: "There is no session open." });
});

// ---- T10a ---------------------------------------------------------------------------------------------------

const settle = async (n = 6) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r));
};

const NASTY = "<script>alert(1)</script><img src=x onerror=alert(2)>";

test("output is text, never HTML", async (t) => {
  const { createTerminalPart } = await import(pathToFileURL(path.join(ROOT, "web/kit/terminal.js")).href);

  await t.test("the part puts a command and its output on the page as text, with colour codes taken out", async () => {
    const page = loadPage("<html><body></body></html>");
    const doc = page.document;
    const ran = [];
    const part = createTerminalPart(doc, { run: async (c) => (ran.push(c), { ok: true }), stop: async () => ({ ok: true }) });
    doc.body.append(part.node);
    assert.equal(part.node.getAttribute("id"), "terminal");
    assert.equal(part.node.hidden, true, "closed until it is opened");
    await part.open();
    assert.equal(part.node.hidden, false);
    assert.equal(doc.activeElement, part.node.querySelector("#terminal-input"), "the cursor is in the input line");
    assert.match(part.node.querySelector("#terminal-note").textContent, /Claude does not see/i, "one line says Claude does not see these");

    part.update({
      running: false,
      command: `echo '${NASTY}'`,
      output: [
        { kind: "out", text: `${NASTY}\n\u001b[31mred\u001b[0m \u001b[1;32mgreen\u001b[m\n` },
        { kind: "err", text: `<img src=x onerror=1>\n\u001b]0;title\u0007plain \u001b[2K\u001b[1Gdone\n` },
      ],
      exit: { code: 1, signal: null, truncated: false },
    });
    const out = part.node.querySelector("#terminal-output");
    assert.equal(part.node.querySelectorAll("script").length, 0, "no script element was made");
    assert.equal(part.node.querySelectorAll("img").length, 0, "and no img element");
    assert.equal(part.node.querySelectorAll("b").length, 0);
    assert.ok(out.textContent.includes(NASTY), "the text of the output is on the page, as text");
    assert.ok(out.textContent.includes("<img src=x onerror=1>"));
    assert.ok(part.node.querySelector("#terminal-title").textContent.length > 0);
    assert.ok(part.node.textContent.includes(`echo '${NASTY}'`), "the command is shown as text too");
    assert.ok(out.textContent.includes("red green"), "colour codes are not shown");
    assert.ok(out.textContent.includes("plain done"), "nor are other escape sequences");
    assert.doesNotMatch(out.textContent, /\u001b|\[31m|\[0m|\[2K/);
    assert.equal(out.querySelectorAll(".terminal-err").length > 0, true, "what came on the error stream is marked so a theme can style it");
    assert.match(part.node.querySelector("#terminal-status").textContent, /1/, "the exit code is said");
  });

  await t.test("a command whose own text is markup is sent as text and shown as text", async () => {
    const page = loadPage("<html><body></body></html>");
    const doc = page.document;
    const ran = [];
    const part = createTerminalPart(doc, { run: async (c) => (ran.push(c), { ok: true }), stop: async () => ({ ok: true }) });
    doc.body.append(part.node);
    await part.open();
    const input = part.node.querySelector("#terminal-input");
    input.value = `echo ${NASTY}`;
    part.node.querySelector("form").dispatchEvent({ type: "submit", bubbles: true });
    await settle();
    assert.deepEqual(ran, [`echo ${NASTY}`]);
    assert.equal(input.value, "", "the line is cleared once sent");
    part.update({ running: true, command: `echo ${NASTY}`, output: [], exit: null });
    assert.equal(part.node.querySelectorAll("script").length + part.node.querySelectorAll("img").length, 0);
    assert.ok(part.node.textContent.includes(NASTY));
  });

  await t.test("end to end: a real run whose output is markup arrives in the store raw and reaches the page as text", NEEDS_SH, async (t) => {
    const rig = await rigIn(t, folder(t));
    const store = await storeFor(t, rig);
    const page = loadPage("<html><body></body></html>");
    const doc = page.document;
    const part = createTerminalPart(doc, { run: store.commands.shellRun, stop: store.commands.shellStop });
    doc.body.append(part.node);
    store.meta.subscribe((meta) => part.update(meta.shell));
    await part.open();
    const input = part.node.querySelector("#terminal-input");
    input.value = `printf '%s\\n' '${NASTY}'; printf '\\033[31mred\\033[0m\\n'`;
    part.node.querySelector("form").dispatchEvent({ type: "submit", bubbles: true });
    await waitFor(() => store.meta.get().shell?.exit, { timeoutMs: 6000 });
    await settle();
    const out = part.node.querySelector("#terminal-output");
    assert.ok(out.textContent.includes(NASTY));
    assert.ok(out.textContent.includes("red"));
    assert.doesNotMatch(out.textContent, /\u001b/);
    assert.equal(part.node.querySelectorAll("script").length + part.node.querySelectorAll("img").length, 0, "no element was made from output");
  });

  await t.test("Up and Down go through earlier commands, Ctrl+C stops a run, the line is off while one runs", async () => {
    const page = loadPage("<html><body></body></html>");
    const doc = page.document;
    const ran = [];
    let stops = 0;
    const part = createTerminalPart(doc, { run: async (c) => (ran.push(c), { ok: true }), stop: async () => (stops++, { ok: true }) });
    doc.body.append(part.node);
    await part.open();
    const input = part.node.querySelector("#terminal-input");
    const form = part.node.querySelector("form");
    const key = (target, k, extra = {}) => {
      const e = { type: "keydown", key: k, bubbles: true, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...extra };
      target.dispatchEvent(e);
      return e;
    };
    for (const c of ["git status", "npm test"]) {
      input.value = c;
      form.dispatchEvent({ type: "submit", bubbles: true });
      await settle();
    }
    assert.deepEqual(ran, ["git status", "npm test"]);
    key(input, "ArrowUp");
    assert.equal(input.value, "npm test");
    key(input, "ArrowUp");
    assert.equal(input.value, "git status");
    key(input, "ArrowUp");
    assert.equal(input.value, "git status", "the oldest stays");
    key(input, "ArrowDown");
    assert.equal(input.value, "npm test");
    key(input, "ArrowDown");
    assert.equal(input.value, "", "past the newest is an empty line again");
    input.value = "half typed";
    key(input, "ArrowUp");
    key(input, "ArrowDown");
    assert.equal(input.value, "half typed", "what was being typed comes back");

    assert.equal(part.node.querySelector("#terminal-stop").disabled, true, "nothing to stop");
    part.update({ running: true, command: "npm test", output: [], exit: null });
    assert.equal(input.readOnly, true, "one at a time: the line waits");
    assert.equal(input.disabled, false, "and keeps the cursor, so that Esc is the panel's and not the turn's");
    assert.equal(part.node.querySelector("#terminal-stop").disabled, false);
    const e = key(part.node, "c", { ctrlKey: true });
    assert.equal(stops, 1, "Ctrl+C stops the run");
    assert.equal(e.defaultPrevented, true);
    part.node.querySelector("#terminal-stop").click();
    assert.equal(stops, 2, "so does the Stop button");
    part.update({ running: false, command: "npm test", output: [], exit: { code: null, signal: "SIGTERM", truncated: false } });
    assert.equal(input.readOnly, false);
    assert.match(part.node.querySelector("#terminal-status").textContent, /stopped|SIGTERM/i);
    key(part.node, "c", { ctrlKey: true });
    assert.equal(stops, 2, "Ctrl+C with nothing running does nothing");
    part.close();
    assert.equal(part.node.hidden, true);
  });

  await t.test("history belongs to the session, and a change of session reads the kept run again", async () => {
    const page = loadPage("<html><body></body></html>");
    const doc = page.document;
    const ran = [];
    let loads = 0;
    const part = createTerminalPart(doc, { run: async (c) => (ran.push(c), { ok: true }), stop: async () => ({ ok: true }), load: async () => void loads++ });
    doc.body.append(part.node);
    const input = part.node.querySelector("#terminal-input");
    const form = part.node.querySelector("form");
    const up = () => input.dispatchEvent({ type: "keydown", key: "ArrowUp", bubbles: true, ctrlKey: false, metaKey: false, altKey: false });
    const type = async (c) => { input.value = c; form.dispatchEvent({ type: "submit", bubbles: true }); await settle(); };
    part.session("a");
    assert.equal(loads, 0, "closed: nothing is read for a session nobody looks at");
    await part.open();
    assert.equal(loads, 1);
    await type("git status");
    await type("npm test");
    part.session("a");
    assert.equal(loads, 1, "the same session again changes nothing");
    part.session("b");
    assert.equal(loads, 2, "another session while open: the run it kept is read again");
    up();
    assert.equal(input.value, "", "session b has no earlier commands");
    await type("ls");
    part.session("a");
    assert.equal(loads, 3);
    up();
    assert.equal(input.value, "npm test", "back in a: a's commands, not b's");
    up();
    up();
    assert.equal(input.value, "git status");
    part.close();
    part.session("b");
    assert.equal(loads, 3, "closed: nothing is read until it is opened");
    await part.open();
    assert.equal(loads, 4);
  });

  await t.test("an escape sequence that is never closed hides a little, not the rest", async () => {
    const { cleanOutput } = await import(pathToFileURL(path.join(ROOT, "web/kit/terminal.js")).href);
    assert.equal(cleanOutput("a\x1b]0;a title\x07b"), "ab", "a closed one goes");
    assert.equal(cleanOutput("a\x1b]0;never closed\nnext line"), "a\nnext line", "never past a line feed");
    const long = "x".repeat(3000);
    const out = cleanOutput(`a\x1b]0;${long}`);
    assert.ok(out.startsWith("a") && out.length > 1500, `only a bounded part went (${out.length} characters stay)`);
    assert.equal(cleanOutput("\x1b]8;;http://example.com\x07link\x1b]8;;\x07"), "link");
  });

  await t.test("a refusal from the store is words on the page", async () => {
    const page = loadPage("<html><body></body></html>");
    const doc = page.document;
    const part = createTerminalPart(doc, { run: async () => ({ ok: false, error: "A command is already running." }), stop: async () => ({ ok: true }) });
    doc.body.append(part.node);
    await part.open();
    part.node.querySelector("#terminal-input").value = "ls";
    part.node.querySelector("form").dispatchEvent({ type: "submit", bubbles: true });
    await settle();
    assert.match(part.node.querySelector("#terminal-status").textContent, /A command is already running\./);
  });

  await t.test("a run that is not stopped when that was asked is said to go on, until it is over or asked again", async () => {
    const page = loadPage("<html><body></body></html>");
    const doc = page.document;
    let answer = async () => ({ ok: false, error: "no such run" });
    const part = createTerminalPart(doc, { run: async () => ({ ok: true }), stop: () => answer() });
    doc.body.append(part.node);
    const said = () => part.node.querySelector("#terminal-status").textContent;
    const stop = async () => {
      part.node.querySelector("#terminal-stop").click();
      await settle();
    };
    const going = { running: true, command: "sleep 60", output: [], exit: null };
    part.session("one");
    await part.open();
    part.update(going);
    await stop();
    assert.equal(said(), "The command was not stopped. no such run");
    part.update({ ...going, output: [{ kind: "out", text: "more" }] });
    assert.equal(said(), "The command was not stopped. no such run", "what it goes on to print does not take it away");
    answer = async () => ({ ok: true });
    await stop();
    assert.equal(said(), "Running...", "asked again: the old answer goes");
    answer = async () => {
      throw new Error("the network is down");
    };
    part.node.dispatchEvent({ type: "keydown", key: "c", bubbles: true, ctrlKey: true, metaKey: false, altKey: false });
    await settle();
    assert.equal(said(), "The command was not stopped. the network is down", "by Ctrl+C too");
    part.update({ ...going, running: false, exit: { code: 0 } });
    assert.equal(said(), "Finished.");

    // An answer that comes late is about the run it was asked of.
    let come;
    answer = () => new Promise((r) => (come = () => r({ ok: false, error: "Nothing is running." })));
    part.update(going);
    await stop();
    part.update({ ...going, running: false, exit: { code: 0 } });
    come();
    await settle();
    assert.equal(said(), "Finished.", "it was over by itself");
    part.update(going);
    await stop();
    part.update({ ...going, running: false, exit: { code: 0 } });
    part.update({ ...going, command: "sleep 61" });
    come();
    await settle();
    assert.equal(said(), "Running...", "nor of the next one");
    await stop();
    part.session("two");
    part.update({ ...going, command: "make" });
    come();
    await settle();
    assert.equal(said(), "Running...", "nor of another session's");
  });

  await t.test("the words of a refusal stay while the page is drawn again, until the next command", async () => {
    const page = loadPage("<html><body></body></html>");
    const doc = page.document;
    let answer = { ok: false, error: "That folder is gone." };
    let waits = null; // when set, the store's answer comes later
    const part = createTerminalPart(doc, { run: async () => (await waits, answer), stop: async () => ({ ok: true }) });
    doc.body.append(part.node);
    const said = () => part.node.querySelector("#terminal-status").textContent;
    const line = part.node.querySelector("#terminal-input");
    const submit = async (text) => {
      line.value = text;
      part.node.querySelector("form").dispatchEvent({ type: "submit", bubbles: true });
      await settle();
    };
    part.session("one");
    await part.open();
    part.update(null);
    await submit("ls");
    part.update(null);
    assert.equal(said(), "That folder is gone.", "nothing has run: a redraw does not wipe it");
    assert.equal(line.value, "ls", "and the command is there to try again");
    const ended = { running: false, command: "pwd", output: [], exit: { code: 0 } };
    part.update(ended);
    assert.equal(said(), "That folder is gone.", "nor does the end of the run before it");
    part.close();
    await part.open();
    part.update(ended);
    assert.equal(said(), "That folder is gone.", "nor closing the panel");
    await submit(" ");
    part.update(ended);
    assert.equal(said(), "Type a command first.", "the newest refusal is the one that stands");

    answer = { ok: true };
    await submit("ls");
    part.update({ running: true, command: "ls", output: [], exit: null });
    assert.equal(said(), "Running...", "the next command takes it away");
    part.update({ ...ended, command: "ls" });
    assert.equal(said(), "Finished.", "and it does not come back");

    // A refusal is of the session it was asked in, also when it comes after another one is shown.
    answer = { ok: false, error: "That folder is gone." };
    await submit("ls");
    part.session("two");
    part.update(null);
    assert.equal(said(), "");
    let come;
    waits = new Promise((r) => (come = r));
    await submit("make");
    part.session("one");
    part.update(null);
    line.value = "half a comm";
    come();
    await settle();
    part.update(null);
    assert.deepEqual([said(), line.value], ["", "half a comm"]);
  });
});

test("on Windows, where there is no shell to ask yet, a command is refused in words and nothing is started", async (t) => {
  const { createShells } = await import("../src/session/shell.js");
  const shells = createShells({ platform: "win32" });
  t.after(() => shells.closeAll());
  assert.throws(() => shells.start("s", process.cwd(), "echo hello"), (e) => e.status === 409 && /does not work on Windows yet/.test(e.message));
  assert.equal(shells.current("s"), null);
});
