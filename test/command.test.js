// E1: one command. `node cairn-next.js` (the `cairn` bin) starts cairn, or finds the one already on the port.
// Every run here passes --fake and --no-open: no Claude Code is started and no browser is ever opened.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { waitFor } from "./helpers.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BIN = path.join(ROOT, "cairn-next.js");
// Each run serves from its own process (--foreground), as these tests were written for, and notes its process in a folder of its own, not in the real home.
const STATE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "cairn-test-run-"));
process.on("exit", () => fs.rmSync(STATE_DIR, { recursive: true, force: true }));
const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version;

/** Runs the command. `done` resolves with { code, out, err } when it exits; `stop()` ends it. */
function run(t, args) {
  const child = spawn(process.execPath, [BIN, "--fake", "--no-open", "--foreground", ...args], { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, CAIRN_STATE_DIR: STATE_DIR } });
  const r = { out: "", err: "", code: undefined, child };
  child.stdout.setEncoding("utf8").on("data", (d) => (r.out += d));
  child.stderr.setEncoding("utf8").on("data", (d) => (r.err += d));
  r.done = new Promise((resolve) => child.on("close", (code) => { r.code = code; resolve(r); }));
  r.stop = async () => { child.kill("SIGTERM"); await r.done; };
  t.after(() => { if (r.code === undefined) child.kill("SIGKILL"); });
  return r;
}

/** Starts cairn on a free port and waits for its address. */
async function startCairn(t) {
  const r = run(t, ["--port", "0"]);
  await waitFor(() => /http:\/\/127\.0\.0\.1:\d+\//.test(r.out), { timeoutMs: 8000 });
  const origin = /(http:\/\/127\.0\.0\.1:(\d+))\//.exec(r.out);
  t.after(() => r.stop());
  return { r, origin: origin[1], port: Number(origin[2]) };
}

function get(port, p, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: "127.0.0.1", port, path: p, headers }, (res) => {
      let body = "";
      res.setEncoding("utf8").on("data", (d) => (body += d)).on("end", () => resolve({ status: res.statusCode, body, headers: res.headers }));
    });
    req.on("error", reject);
  });
}

function listen(server) {
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
}

test("starts", async (t) => {
  const { r, origin, port } = await startCairn(t);
  assert.match(r.out, new RegExp(`${origin}/`), "it prints the address");
  const page = await get(port, "/");
  assert.equal(page.status, 200);
  assert.match(page.body, /name="cairn-token"/, "the page is served, with its token");
  assert.equal(r.code, undefined, "and it keeps running");
});

test("uses the one already running", async (t) => {
  const first = await startCairn(t);
  const second = run(t, ["--port", String(first.port)]);
  await second.done;
  assert.equal(second.code, 0);
  assert.ok(second.out.includes(`${first.origin}/`), `it prints the running one's address: ${second.out}`);
  assert.match(second.out, /already running/);
  assert.equal(first.r.code, undefined, "the first is untouched");
  assert.equal((await get(first.port, "/api/hello")).status, 200, "and it still answers");
});

test("a port held by something else", async (t) => {
  const other = http.createServer((req, res) => { res.writeHead(200, { "Content-Type": "text/plain" }); res.end("not cairn\n"); });
  const port = await listen(other);
  t.after(() => new Promise((r) => other.close(r)));
  const r = run(t, ["--port", String(port)]);
  await r.done;
  assert.notEqual(r.code, 0);
  assert.match(r.err, /not cairn/i, "it says so in words");
  assert.ok(r.err.includes(String(port)), "and names the port");
  assert.doesNotMatch(r.out, /http:\/\/127/, "it prints no address, since it started nothing");
  assert.equal((await get(port, "/")).body, "not cairn\n", "the other server is untouched");
});

test("a port held by something that is not a web server", async (t) => {
  const raw = net.createServer((s) => s.destroy());
  const port = await listen(raw);
  t.after(() => new Promise((r) => raw.close(r)));
  const r = run(t, ["--port", String(port)]);
  await r.done;
  assert.notEqual(r.code, 0);
  assert.match(r.err, /not cairn/i);
});

test("a look-alike that says more than hello is not taken for cairn", async (t) => {
  const other = http.createServer((req, res) => { res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify({ cairn: true })); });
  const port = await listen(other);
  t.after(() => new Promise((r) => other.close(r)));
  const r = run(t, ["--port", String(port)]);
  await r.done;
  assert.notEqual(r.code, 0, "no version, so not cairn");
});

test("hello: read only, no token, nothing else in it", async (t) => {
  const { port } = await startCairn(t);
  const h = await get(port, "/api/hello");
  assert.equal(h.status, 200);
  assert.deepEqual(JSON.parse(h.body), { cairn: true, version: VERSION, themes: ["mindfulness"] }); // E3: and the names of its themes
  assert.deepEqual(Object.keys(JSON.parse(h.body)).sort(), ["cairn", "themes", "version"]);
  assert.equal((await get(port, "/api/hello", { Host: "evil.example" })).status, 403, "the Host rule of the other routes");
  assert.equal((await get(port, "/api/hello", { Origin: "http://evil.example" })).status, 403, "and the Origin rule");
  assert.equal((await get(port, "/api/hello", { "Sec-Fetch-Site": "cross-site" })).status, 403, "and the cross-site rule");
  const post = await new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path: "/api/hello", method: "POST", headers: { "Content-Type": "application/json", Origin: `http://127.0.0.1:${port}` } }, (res) => { res.resume(); resolve(res.statusCode); });
    req.on("error", reject);
    req.end("{}");
  });
  assert.equal(post, 403, "a POST needs the token like every other POST");
});

test("--no-open and --port are checked", async (t) => {
  const bad = run(t, ["--port", "99999"]);
  await bad.done;
  assert.equal(bad.code, 2);
  assert.match(bad.err, /--port/);
  const help = run(t, ["--help"]);
  await help.done;
  assert.equal(help.code, 0);
  assert.match(help.out, /--no-open/);
});

test("package.json: cairn is this command", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
  assert.equal(pkg.bin.cairn, "cairn-next.js");
  assert.deepEqual(Object.keys(pkg.bin), ["cairn"]);
  assert.match(fs.readFileSync(BIN, "utf8"), /^#!\/usr\/bin\/env node/, "the bin is runnable");
  assert.ok(fs.statSync(BIN).mode & 0o111, "and executable");
});

// A second `cairn --theme X` while cairn runs does not drop the flag.

/** A stand-in that says hello as cairn would, with `themes` (or without the field, as an older cairn does). */
async function fakeCairn(t, hello) {
  const other = http.createServer((req, res) => {
    res.writeHead(req.url === "/api/hello" ? 200 : 404, { "Content-Type": "application/json" });
    res.end(req.url === "/api/hello" ? JSON.stringify(hello) : "{}");
  });
  const port = await listen(other);
  t.after(() => new Promise((r) => other.close(r)));
  return port;
}

test("hello lists the themes the running cairn has, and nothing else new", async (t) => {
  const { port } = await startCairn(t);
  const h = JSON.parse((await get(port, "/api/hello")).body);
  assert.deepEqual(h, { cairn: true, version: VERSION, themes: ["mindfulness"] });
  assert.deepEqual(Object.keys(h).sort(), ["cairn", "themes", "version"]);
});

test("a second cairn with --theme, while one runs: it opens that theme's address, or says why not", async (t) => {
  await t.test("a theme the running cairn has: its address is printed, and nothing is started", async (st) => {
    const first = await startCairn(st);
    const second = run(st, ["--port", String(first.port), "--theme", "mindfulness"]);
    await second.done;
    assert.equal(second.code, 0);
    assert.match(second.out, /already running/);
    assert.ok(second.out.includes(`${first.origin}/t/mindfulness/`), `the theme's own address: ${second.out}`);
    assert.equal(first.r.code, undefined, "the first is untouched");
  });

  await t.test("without --theme it is as before: the running one's address", async (st) => {
    const first = await startCairn(st);
    const second = run(st, ["--port", String(first.port)]);
    await second.done;
    assert.equal(second.code, 0);
    assert.ok(second.out.includes(`${first.origin}/`) && !second.out.includes("/t/"), second.out);
  });

  await t.test("a theme the running cairn does not have is said in words, with a non-zero exit", async (st) => {
    const port = await fakeCairn(st, { cairn: true, version: VERSION, themes: ["calm"] });
    const second = run(st, ["--port", String(port), "--theme", "mindfulness"]);
    await second.done;
    assert.notEqual(second.code, 0);
    assert.match(second.err, /mindfulness/);
    assert.match(second.err, /calm/, "it names the themes that one has");
    assert.match(second.err, /does not have|no theme/i);
    assert.doesNotMatch(second.out, /http:\/\/127/, "and prints no address to open");
  });

  await t.test("an older cairn that does not list its themes: said in words, not guessed", async (st) => {
    const port = await fakeCairn(st, { cairn: true, version: VERSION });
    const second = run(st, ["--port", String(port), "--theme", "mindfulness"]);
    await second.done;
    assert.notEqual(second.code, 0);
    assert.match(second.err, /theme/i);
    assert.doesNotMatch(second.out, /http:\/\/127/);
    // Without the flag an older cairn is still found and used, as before.
    const plain = run(st, ["--port", String(port)]);
    await plain.done;
    assert.equal(plain.code, 0);
    assert.match(plain.out, /already running/);
  });

  await t.test("a look-alike that lists themes but is not cairn is still not cairn", async (st) => {
    const port = await fakeCairn(st, { cairn: true, themes: ["mindfulness"] });
    const second = run(st, ["--port", String(port), "--theme", "mindfulness"]);
    await second.done;
    assert.notEqual(second.code, 0);
    assert.match(second.err, /not cairn/i);
  });

  await t.test("a hello that lists something that is not a theme's name is not trusted", async (st) => {
    const port = await fakeCairn(st, { cairn: true, version: VERSION, themes: ["mindfulness", "../kit", 5] });
    const second = run(st, ["--port", String(port), "--theme", "mindfulness"]);
    await second.done;
    assert.notEqual(second.code, 0);
    assert.doesNotMatch(second.out, /http:\/\/127/);
  });
});

// cairn in the background: `cairn` starts the server as a process of its own and returns; `cairn status` and `cairn stop` find it.

/** Runs the command as a user would (no --foreground), with its notes in a folder of this test's own. */
function runBg(t, dir, args) {
  const child = spawn(process.execPath, [BIN, ...args], { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, CAIRN_STATE_DIR: dir } });
  const r = { out: "", err: "", code: undefined };
  child.stdout.setEncoding("utf8").on("data", (d) => (r.out += d));
  child.stderr.setEncoding("utf8").on("data", (d) => (r.err += d));
  r.done = new Promise((resolve) => child.on("exit", (code) => { r.code = code; resolve(r); }));
  t.after(() => { if (r.code === undefined) child.kill("SIGKILL"); });
  return r;
}

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

/** Starts cairn in the background on a free port; whatever the test does, its server is ended afterwards. */
async function startBackground(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cairn-test-bg-"));
  const started = await runBg(t, dir, ["--fake", "--no-open", "--port", "0"]).done;
  const origin = /(http:\/\/127\.0\.0\.1:(\d+))\//.exec(started.out);
  const port = origin ? Number(origin[2]) : 0;
  const note = () => JSON.parse(fs.readFileSync(path.join(dir, `cairn-${port}.json`), "utf8"));
  let pid;
  try { pid = note().pid; } catch { /* the assertions say what went wrong */ }
  t.after(async () => {
    if (pid && alive(pid)) process.kill(pid, "SIGKILL");
    if (pid) await waitFor(() => !alive(pid), { timeoutMs: 5000 }).catch(() => {});
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { dir, started, origin: origin?.[1], port, pid, note };
}

test("cairn starts in the background: the command returns and the server stays", async (t) => {
  const bg = await startBackground(t);
  assert.equal(bg.started.code, 0, `the command returns: ${bg.started.err}`);
  assert.match(bg.started.out, /in the background/);
  assert.match(bg.started.out, new RegExp(`cairn stop --port ${bg.port}\\b`), "it says how to stop it");
  assert.equal((await get(bg.port, "/api/hello")).status, 200, "the server answers after the command has gone");
  assert.match((await get(bg.port, "/")).body, /name="cairn-token"/, "and serves the page");
  const note = bg.note();
  assert.equal(note.port, bg.port);
  assert.ok(alive(note.pid), "it notes its process");
  assert.match(fs.readFileSync(note.log, "utf8"), new RegExp(`${bg.origin}/`), "what the server writes goes to its log");
  if (process.platform !== "win32") {
    assert.equal(fs.statSync(path.join(bg.dir, `cairn-${bg.port}.json`)).mode & 0o077, 0, "only the user can read the note");
    assert.equal(fs.statSync(note.log).mode & 0o077, 0, "or the log");
  }
});

test("a second cairn finds the one in the background", async (t) => {
  const bg = await startBackground(t);
  const second = await runBg(t, bg.dir, ["--fake", "--no-open", "--port", String(bg.port)]).done;
  assert.equal(second.code, 0);
  assert.match(second.out, /already running/);
  assert.ok(alive(bg.pid) && bg.note().pid === bg.pid, "the first is untouched");
});

test("cairn status says whether cairn is running, and where", async (t) => {
  const bg = await startBackground(t);
  const on = await runBg(t, bg.dir, ["status", "--port", String(bg.port)]).done;
  assert.equal(on.code, 0);
  assert.ok(on.out.includes(`${bg.origin}/`), on.out);
  assert.ok(on.out.includes(`process ${bg.pid}`) && on.out.includes(bg.note().log), `its process and its log: ${on.out}`);

  const free = net.createServer();
  const freePort = await listen(free);
  await new Promise((r) => free.close(r));
  const off = await runBg(t, bg.dir, ["status", "--port", String(freePort)]).done;
  assert.equal(off.code, 1);
  assert.match(off.out, /not running/);
});

test("cairn stop ends the one in the background, cleanly", { skip: process.platform === "win32" }, async (t) => {
  const bg = await startBackground(t);
  const stopped = await runBg(t, bg.dir, ["stop", "--port", String(bg.port)]).done;
  assert.equal(stopped.code, 0, stopped.err);
  assert.match(stopped.out, /cairn stopped/);
  assert.ok(!alive(bg.pid), "its process has gone by the time the command returns, so its sessions are closed");
  await assert.rejects(get(bg.port, "/api/hello"), "nothing answers on the port");
  assert.ok(!fs.existsSync(path.join(bg.dir, `cairn-${bg.port}.json`)), "its note is gone");
  assert.match(fs.readFileSync(path.join(bg.dir, fs.readdirSync(bg.dir).find((f) => f.endsWith(".log"))), "utf8"), /closing sessions/, "it closed its sessions as on Ctrl-C");

  const again = await runBg(t, bg.dir, ["stop", "--port", String(bg.port)]).done;
  assert.equal(again.code, 0, "stopping what is not running is not an error");
  assert.match(again.out, /not running/);
});

test("cairn stop stops nothing that is not cairn, or that it cannot find", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cairn-test-bg-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const other = http.createServer((req, res) => res.end("not cairn\n"));
  const port = await listen(other);
  t.after(() => new Promise((r) => other.close(r)));
  const r = await runBg(t, dir, ["stop", "--port", String(port)]).done;
  assert.notEqual(r.code, 0);
  assert.match(r.err, /not cairn/);
  assert.equal((await get(port, "/")).body, "not cairn\n", "the other server is untouched");

  // A cairn that left no note of its process (an older one) is said to be running, and is not stopped.
  const old = await fakeCairn(t, { cairn: true, version: VERSION });
  const unknown = await runBg(t, dir, ["stop", "--port", String(old)]).done;
  assert.notEqual(unknown.code, 0);
  assert.match(unknown.err, /not stopped/);

  // A note left by another run names a process that is now something else: it is not believed, and that process lives.
  const bystander = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" });
  t.after(() => bystander.kill("SIGKILL"));
  fs.writeFileSync(path.join(dir, `cairn-${old}.json`), JSON.stringify({ pid: bystander.pid, port: old, instance: "another-run", startedAt: null, log: null }));
  const stale = await runBg(t, dir, ["stop", "--port", String(old)]).done;
  assert.notEqual(stale.code, 0);
  assert.match(stale.err, /not stopped/);
  const st = await runBg(t, dir, ["status", "--port", String(old)]).done;
  assert.doesNotMatch(st.out, /process/, "status does not name it either");
  assert.ok(alive(bystander.pid), "the process the stale note named is untouched");

  const noPort = await runBg(t, dir, ["stop", "--port", "0"]).done;
  assert.equal(noPort.code, 2);
});

test("a background start that fails says why", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cairn-test-bg-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "a-file");
  fs.writeFileSync(file, "");
  // The folder for the notes cannot be made (its parent is a file): nothing is started, and a way on is offered.
  const r = await runBg(t, path.join(file, "run"), ["--fake", "--no-open", "--port", "0"]).done;
  assert.equal(r.code, 1);
  assert.match(r.err, /could not start in the background/);
  assert.match(r.err, /--foreground/);
});
