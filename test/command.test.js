// E1: one command. `node undivided.js` (the `undivided` bin) starts Undivided, or finds the one already on the port.
// What it does about an older version, from before the name, is in test/migrate.test.js.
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
const BIN = path.join(ROOT, "undivided.js");
// Each run serves from its own process (--foreground), as these tests were written for, and notes its process in a folder of its own, not in the real home.
const STATE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "undivided-test-run-"));
process.on("exit", () => fs.rmSync(STATE_DIR, { recursive: true, force: true }));
const HOME = { HOME: STATE_DIR, USERPROFILE: STATE_DIR }; // a start may move an older login password (src/migrate.js): never the real one
const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version;

/** Runs the command. `done` resolves with { code, out, err } when it exits; `stop()` ends it. */
function run(t, args) {
  const child = spawn(process.execPath, [BIN, "--fake", "--no-open", "--foreground", ...args], { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, ...HOME, UNDIVIDED_STATE_DIR: STATE_DIR } });
  const r = { out: "", err: "", code: undefined, child };
  child.stdout.setEncoding("utf8").on("data", (d) => (r.out += d));
  child.stderr.setEncoding("utf8").on("data", (d) => (r.err += d));
  r.done = new Promise((resolve) => child.on("close", (code) => { r.code = code; resolve(r); }));
  r.stop = async () => { child.kill("SIGTERM"); await r.done; };
  t.after(() => { if (r.code === undefined) child.kill("SIGKILL"); });
  return r;
}

/** Starts Undivided on a free port and waits for its address. */
async function startUndivided(t) {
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
  const { r, origin, port } = await startUndivided(t);
  assert.match(r.out, new RegExp(`${origin}/`), "it prints the address");
  const page = await get(port, "/");
  assert.equal(page.status, 200);
  assert.match(page.body, /name="undivided-token"/, "the page is served, with its token");
  assert.equal(r.code, undefined, "and it keeps running");
});

test("uses the one already running", async (t) => {
  const first = await startUndivided(t);
  const second = run(t, ["--port", String(first.port)]);
  await second.done;
  assert.equal(second.code, 0);
  assert.ok(second.out.includes(`${first.origin}/`), `it prints the running one's address: ${second.out}`);
  assert.match(second.out, /already running/);
  assert.equal(first.r.code, undefined, "the first is untouched");
  assert.equal((await get(first.port, "/api/hello")).status, 200, "and it still answers");
});

test("a port held by something else", async (t) => {
  const other = http.createServer((req, res) => { res.writeHead(200, { "Content-Type": "text/plain" }); res.end("hello\n"); });
  const port = await listen(other);
  t.after(() => new Promise((r) => other.close(r)));
  const r = run(t, ["--port", String(port)]);
  await r.done;
  assert.notEqual(r.code, 0);
  assert.match(r.err, /another program is using port/i, "it says so in words");
  assert.ok(r.err.includes(String(port)), "and names the port");
  assert.doesNotMatch(r.out, /http:\/\/127/, "it prints no address, since it started nothing");
  assert.equal((await get(port, "/")).body, "hello\n", "the other server is untouched");
});

test("a port held by something that is not a web server", async (t) => {
  const raw = net.createServer((s) => s.destroy());
  const port = await listen(raw);
  t.after(() => new Promise((r) => raw.close(r)));
  const r = run(t, ["--port", String(port)]);
  await r.done;
  assert.notEqual(r.code, 0);
  assert.match(r.err, /another program is using port/i);
});

test("a look-alike is not taken for Undivided", async (t) => {
  for (const [hello, why] of [
    [{ undivided: true }, "no version"],
    [{ undivided: "true", version: VERSION }, "not said as Undivided says it"],
    [{ undivided: true, version: 1 }, "a version that is not one"],
    [{ undivided: true, version: VERSION, extra: 1 }, "it says more than hello"],
    [null, "nothing in it"],
    [[], "a list"],
  ]) {
    const port = await fakeUndivided(t, hello);
    const r = run(t, ["--port", String(port)]);
    await r.done;
    assert.notEqual(r.code, 0, `${why}, so not Undivided`);
    assert.match(r.err, /another program is using port/i, why);
    assert.doesNotMatch(r.out, /http:\/\/127/, "and no address is printed");
  }
});

test("hello: read only, no token, nothing else in it", async (t) => {
  const { port } = await startUndivided(t);
  const h = await get(port, "/api/hello");
  assert.equal(h.status, 200);
  assert.deepEqual(JSON.parse(h.body), { undivided: true, version: VERSION });
  assert.match(h.headers["x-undivided-instance"], /^[0-9a-f-]{36}$/, "which run it is, in a header");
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

test("the arguments are checked", async (t) => {
  const bad = run(t, ["--port", "99999"]);
  await bad.done;
  assert.equal(bad.code, 2);
  assert.match(bad.err, /--port/);
  for (const args of [["--theme", "mindfulness"], ["--theme=mindfulness"], ["--nope"]]) {
    const r = run(t, ["--port", "0", ...args]);
    await r.done;
    assert.equal(r.code, 2, args.join(" "));
    assert.match(r.err, /unknown argument: --/, "an option there is not is said, never dropped without a word");
    assert.equal(r.out, "", "and nothing is started");
  }
  const help = run(t, ["--help"]);
  await help.done;
  assert.equal(help.code, 0);
  assert.match(help.out, /^usage: undivided /);
  assert.match(help.out, /--no-open/);
  assert.doesNotMatch(help.out, /theme/i, "how it looks is not a choice");
});

test("package.json: Undivided is this command", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
  assert.equal(pkg.name, "undivided");
  assert.equal(pkg.bin.undivided, "undivided.js");
  assert.equal(pkg.scripts.start, "node undivided.js");
  assert.deepEqual(Object.keys(pkg.bin), ["undivided"]);
  assert.match(fs.readFileSync(BIN, "utf8"), /^#!\/usr\/bin\/env node/, "the bin is runnable");
  if (process.platform !== "win32") assert.ok(fs.statSync(BIN).mode & 0o111, "and executable"); // Windows has no such bit
});

/** A stand-in that says this hello. */
async function fakeUndivided(t, hello) {
  const other = http.createServer((req, res) => {
    res.writeHead(req.url === "/api/hello" ? 200 : 404, { "Content-Type": "application/json" });
    res.end(req.url === "/api/hello" ? JSON.stringify(hello) : "{}");
  });
  const port = await listen(other);
  t.after(() => new Promise((r) => other.close(r)));
  return port;
}

// Undivided in the background: `undivided` starts the server as a process of its own and returns; `undivided status` and `undivided stop` find it.

/** Runs the command as a user would (no --foreground), with its notes in a folder of this test's own. */
function runBg(t, dir, args) {
  const child = spawn(process.execPath, [BIN, ...args], { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, ...HOME, UNDIVIDED_STATE_DIR: dir } });
  const r = { out: "", err: "", code: undefined };
  child.stdout.setEncoding("utf8").on("data", (d) => (r.out += d));
  child.stderr.setEncoding("utf8").on("data", (d) => (r.err += d));
  r.done = new Promise((resolve) => child.on("exit", (code) => { r.code = code; resolve(r); }));
  t.after(() => { if (r.code === undefined) child.kill("SIGKILL"); });
  return r;
}

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

/** Starts Undivided in the background on a free port; whatever the test does, its server is ended afterwards. */
async function startBackground(t, flag = "--fake") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "undivided-test-bg-"));
  const started = await runBg(t, dir, [flag, "--no-open", "--port", "0"]).done;
  const origin = /(http:\/\/127\.0\.0\.1:(\d+))\//.exec(started.out);
  const port = origin ? Number(origin[2]) : 0;
  const note = () => JSON.parse(fs.readFileSync(path.join(dir, `undivided-${port}.json`), "utf8"));
  let pid;
  try { pid = note().pid; } catch { /* the assertions say what went wrong */ }
  t.after(async () => {
    if (pid && alive(pid)) process.kill(pid, "SIGKILL");
    if (pid) await waitFor(() => !alive(pid), { timeoutMs: 5000 }).catch(() => {});
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { dir, started, origin: origin?.[1], port, pid, note };
}

test("Undivided starts in the background: the command returns and the server stays", async (t) => {
  const bg = await startBackground(t);
  assert.equal(bg.started.code, 0, `the command returns: ${bg.started.err}`);
  assert.match(bg.started.out, /in the background/);
  assert.match(bg.started.out, new RegExp(`undivided stop --port ${bg.port}\\b`), "it says how to stop it");
  assert.equal((await get(bg.port, "/api/hello")).status, 200, "the server answers after the command has gone");
  assert.match((await get(bg.port, "/")).body, /name="undivided-token"/, "and serves the page");
  const note = bg.note();
  assert.equal(note.port, bg.port);
  assert.ok(alive(note.pid), "it notes its process");
  assert.match(fs.readFileSync(note.log, "utf8"), new RegExp(`${bg.origin}/`), "what the server writes goes to its log");
  if (process.platform !== "win32") {
    assert.equal(fs.statSync(path.join(bg.dir, `undivided-${bg.port}.json`)).mode & 0o077, 0, "only the user can read the note");
    assert.equal(fs.statSync(note.log).mode & 0o077, 0, "or the log");
  }
});

test("a second Undivided finds the one in the background", async (t) => {
  const bg = await startBackground(t);
  const second = await runBg(t, bg.dir, ["--fake", "--no-open", "--port", String(bg.port)]).done;
  assert.equal(second.code, 0);
  assert.match(second.out, /already running/);
  assert.ok(alive(bg.pid) && bg.note().pid === bg.pid, "the first is untouched");
});

test("the fake agent and the real one are not taken for each other", async (t) => {
  const bg = await startBackground(t);
  assert.match(bg.started.out, /with the fake agent/);
  assert.match((await get(bg.port, "/")).body, /name="undivided-fake"/, "the page is told too");
  const at = ["--port", String(bg.port)];
  assert.match((await runBg(t, bg.dir, ["status", ...at]).done).out, /with the fake agent \(--fake\): nothing in it reaches Claude Code/);
  const real = await runBg(t, bg.dir, ["--no-open", ...at]).done;
  assert.equal(real.code, 1, "a real start does not settle for the fake one");
  assert.equal(real.out, "");
  assert.match(real.err, new RegExp(`with the fake agent.*has to be stopped first: undivided stop --port ${bg.port}\\n`));
  // The other way round: a note that says the one there is real (a real one is never started here).
  const file = path.join(bg.dir, `undivided-${bg.port}.json`);
  fs.writeFileSync(file, JSON.stringify({ ...bg.note(), fake: false }));
  const fake = await runBg(t, bg.dir, ["--fake", "--no-open", ...at]).done;
  assert.equal(fake.code, 1, "and --fake does not open the real one");
  assert.match(fake.err, /The real Undivided is running/);
  assert.ok(alive(bg.pid));
});

test("the demo is called the demo, and is not taken for the bare fake agent", async (t) => {
  const bg = await startBackground(t, "--demo");
  const at = ["--port", String(bg.port)];
  const demo = /with made-up projects and a fake agent \(--demo\): nothing in it reaches Claude Code/;
  assert.match(bg.started.out, demo);
  assert.match((await runBg(t, bg.dir, ["status", ...at]).done).out, demo);
  const again = await runBg(t, bg.dir, ["--demo", "--no-open", ...at]).done;
  assert.equal(again.code, 0);
  assert.match(again.out, demo);
  const bare = await runBg(t, bg.dir, ["--fake", "--no-open", ...at]).done;
  assert.equal(bare.code, 1);
  assert.match(bare.err, /\(--demo\).*has to be stopped first.*\nOr use another port: undivided --fake --port/);
});

test("--help says what every command and option is for", async (t) => {
  const { out } = await runBg(t, folder(t), ["--help"]).done;
  const [usage, ...rest] = out.split("\n\n");
  const said = rest.join("\n\n");
  const options = new Set(usage.match(/--[a-z][a-z-]*/g).filter((o) => !["--list", "--use", "--remove"].includes(o))); // those are of `connect`, which says them itself
  for (const o of [...options, "--help"]) assert.match(said, new RegExp(`^  ${o}( [A-Z]+)?  +\\S`, "m"), o);
  for (const c of ["status", "stop", "password", "connect"]) assert.match(said, new RegExp(`^  undivided ${c}  +\\S`, "m"), c);
  const lone = await runBg(t, folder(t), ["demo"]).done;
  assert.equal(lone.code, 2);
  assert.match(lone.err, /^unknown argument: demo\. Did you mean --demo\?\n/);
});

test("what is saved with the fake agent stays out of the real connections", async (t) => {
  const home = folder(t);
  const real = path.join(home, ".undivided", "connections.json");
  fs.mkdirSync(path.dirname(real));
  const before = JSON.stringify({ version: 1, inUse: null, saved: [{ name: "Real", kind: "anthropic", key: "made-up-real-key-1" }] });
  fs.writeFileSync(real, before);
  const child = spawn(process.execPath, [BIN, "--fake", "--no-open", "--foreground", "--port", "0"], { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, HOME: home, USERPROFILE: home, UNDIVIDED_STATE_DIR: path.join(home, "run") } });
  t.after(() => child.kill("SIGKILL"));
  const port = await new Promise((resolve) => child.stdout.on("data", (d) => /127\.0\.0\.1:(\d+)/.test(String(d)) && resolve(Number(RegExp.$1))));
  const token = /name="undivided-token" content="([^"]+)"/.exec((await get(port, "/")).body)[1];
  const added = await fetch(`http://127.0.0.1:${port}/api/connections`, { method: "POST", headers: { "content-type": "application/json", origin: `http://127.0.0.1:${port}`, "x-undivided-token": token }, body: JSON.stringify({ kind: "openrouter", key: "made-up-pretend-key", use: true }) });
  const { connections } = await added.json();
  assert.deepEqual(connections.map((c) => c.name), ["Claude login", "OpenRouter"], "it does not list the real ones");
  assert.equal(fs.readFileSync(real, "utf8"), before, "nor change them");
});

test("undivided --version and undivided help answer", async (t) => {
  const { version } = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
  assert.deepEqual(await plain(t, [BIN, "--version"]), { out: `undivided ${version}\n`, err: "", code: 0 });
  const help = await plain(t, [BIN, "help"]);
  assert.equal(help.code, 0);
  assert.match(help.out, /^usage: undivided/);
});

test("undivided status says whether Undivided is running, and where", async (t) => {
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

test("undivided stop ends the one in the background, cleanly", { skip: process.platform === "win32" }, async (t) => {
  const bg = await startBackground(t);
  const stopped = await runBg(t, bg.dir, ["stop", "--port", String(bg.port)]).done;
  assert.equal(stopped.code, 0, stopped.err);
  assert.match(stopped.out, /Undivided stopped/);
  assert.ok(!alive(bg.pid), "its process has gone by the time the command returns, so its sessions are closed");
  await assert.rejects(get(bg.port, "/api/hello"), "nothing answers on the port");
  assert.ok(!fs.existsSync(path.join(bg.dir, `undivided-${bg.port}.json`)), "its note is gone");
  assert.match(fs.readFileSync(path.join(bg.dir, fs.readdirSync(bg.dir).find((f) => f.endsWith(".log"))), "utf8"), /closing sessions/, "it closed its sessions as on Ctrl-C");

  const again = await runBg(t, bg.dir, ["stop", "--port", String(bg.port)]).done;
  assert.equal(again.code, 0, "stopping what is not running is not an error");
  assert.match(again.out, /not running/);
});

test("undivided stop stops nothing that is not Undivided, or that it cannot find", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "undivided-test-bg-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const other = http.createServer((req, res) => res.end("hello\n"));
  const port = await listen(other);
  t.after(() => new Promise((r) => other.close(r)));
  const r = await runBg(t, dir, ["stop", "--port", String(port)]).done;
  assert.notEqual(r.code, 0);
  assert.match(r.err, /another program, not Undivided/i);
  assert.equal((await get(port, "/")).body, "hello\n", "the other server is untouched");

  // One that left no note of its process is said to be running, and is not stopped.
  const old = await fakeUndivided(t, { undivided: true, version: VERSION });
  const unknown = await runBg(t, dir, ["stop", "--port", String(old)]).done;
  assert.notEqual(unknown.code, 0);
  assert.match(unknown.err, /not stopped/);

  // A note left by another run names a process that is now something else: it is not believed, and that process lives.
  const bystander = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" });
  t.after(() => bystander.kill("SIGKILL"));
  fs.writeFileSync(path.join(dir, `undivided-${old}.json`), JSON.stringify({ pid: bystander.pid, port: old, instance: "another-run", startedAt: null, log: null }));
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "undivided-test-bg-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "a-file");
  fs.writeFileSync(file, "");
  // The folder for the notes cannot be made (its parent is a file): nothing is started, and a way on is offered.
  const r = await runBg(t, path.join(file, "run"), ["--fake", "--no-open", "--port", "0"]).done;
  assert.equal(r.code, 1);
  assert.match(r.err, /could not start in the background/);
  assert.match(r.err, /--foreground/);
});

// ---- what a first start can trip over ------------------------------------------------------------------------------------------------

/** Runs `node ...argv` with a home of its own, in `cwd`. Resolves with { code, out, err }. */
function plain(t, argv, { cwd = ROOT, env = {} } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, argv, { cwd, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, ...HOME, UNDIVIDED_STATE_DIR: STATE_DIR, ...env } });
    const r = { out: "", err: "" };
    child.stdout.setEncoding("utf8").on("data", (d) => (r.out += d));
    child.stderr.setEncoding("utf8").on("data", (d) => (r.err += d));
    child.on("close", (code) => resolve({ ...r, code }));
    t.after(() => child.exitCode === null && child.kill("SIGKILL"));
  });
}
const folder = (t) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "undivided-test-first-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

test("first start: a Node that is too old is told so in one sentence, before any module is loaded", async (t) => {
  const dir = folder(t);
  // The check has to come before Undivided's own modules, which an old Node cannot read: here they are not even there.
  fs.copyFileSync(BIN, path.join(dir, "undivided.mjs"));
  fs.writeFileSync(path.join(dir, "old.cjs"), 'Object.defineProperty(process, "versions", { value: { ...process.versions, node: "18.20.8" } });');
  const r = await plain(t, ["--require", path.join(dir, "old.cjs"), path.join(dir, "undivided.mjs")]);
  assert.equal(r.code, 1);
  assert.equal(r.err, "Undivided needs Node 20 or newer, and this is Node 18.20.8. Install a newer one from https://nodejs.org, then run undivided again.\n");
  const { engines } = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
  assert.match(engines.node, /^>=20\b/, "what is asked for is what package.json asks for");
});

test("first start: a folder given as an argument is answered with where to choose it", async (t) => {
  for (const arg of [".", "/some/where", "src"]) {
    const r = await plain(t, [BIN, arg]);
    assert.equal(r.code, 2);
    assert.match(r.err, /takes no folder here.*choose the folder there\.\n$/, arg);
  }
  assert.match((await plain(t, [BIN, "strat"])).err, /unknown argument: strat\nusage:/, "another word is still an unknown one");
});

test("first start: parts that were not installed are named, and nothing is started", async (t) => {
  const dir = folder(t);
  fs.cpSync(path.join(ROOT, "src"), path.join(dir, "src"), { recursive: true });
  for (const f of ["undivided.js", "package.json"]) fs.copyFileSync(path.join(ROOT, f), path.join(dir, f));
  const start = () => plain(t, [path.join(dir, "undivided.js"), "--no-open", "--port", "0"]);
  const no = await start();
  assert.equal(no.code, 1);
  assert.match(no.err, /the Claude Agent SDK is missing\. Run npm install in /);
  const sdk = path.join(dir, "node_modules", "@anthropic-ai", "claude-agent-sdk");
  fs.mkdirSync(sdk, { recursive: true });
  fs.writeFileSync(path.join(sdk, "package.json"), "{}");
  const half = await start();
  assert.equal(half.code, 1);
  assert.match(half.err, /Claude Code for this computer \(.+\) is missing\. Run npm install in /);
  assert.equal(no.out + half.out, "");
});

test("first start: from a folder that has been deleted it starts all the same", { skip: process.platform === "win32" }, async (t) => {
  const dir = folder(t);
  const gone = path.join(dir, "gone");
  fs.mkdirSync(gone);
  const sh = await new Promise((resolve) => {
    const child = spawn("sh", ["-c", `rmdir "${gone}" && exec "${process.execPath}" "${BIN}" status --port 1`], { cwd: gone, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, ...HOME, UNDIVIDED_STATE_DIR: STATE_DIR } });
    let all = "";
    for (const s of [child.stdout, child.stderr]) s.on("data", (d) => (all += d));
    child.on("close", () => resolve(all));
  });
  assert.equal(sh, "Undivided is not running on port 1\n");
});

test("first start: a taken port names another to try, and a home that cannot be written to is named", async (t) => {
  const server = net.createServer((s) => s.destroy());
  const port = await listen(server);
  t.after(() => server.close());
  const busy = await plain(t, [BIN, "--fake", "--no-open", "--port", String(port)]);
  assert.equal(busy.code, 1);
  assert.match(busy.err, new RegExp(`using port ${port}, .*undivided --fake --port ${port < 65535 ? port + 1 : 4379}\\n$`));
  const file = path.join(folder(t), "a-file");
  fs.writeFileSync(file, "");
  const r = await plain(t, [BIN, "--fake", "--no-open", "--port", "0"], { env: { UNDIVIDED_STATE_DIR: path.join(file, "run") } });
  assert.match(r.err, /keeps its notes in .*a-file.*folders you can write to/);
});
