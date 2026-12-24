// Coming from cairn, the name Undivided had before (src/migrate.js, and the page's part in web/mindfulness/face-early.js and words.js).
//
//   M1  the login password moves once, only for the user, never over a newer one, and a failure never means "no login"; an older version
//       that still runs keeps its own; a file that is no password is not brought; no old password comes back after a new one
//   M2  an older version still running on the port is named, is not taken for another program, and `undivided stop` stops it
//   M3  the page's settings are read once from their old names, before the first paint
//   M4  old scratch folders and dropped files stay where they are, and are still known
//
// Every run here has a home folder of its own and passes --fake and --no-open.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { hashPassword, verifyPassword } from "../src/auth.js";
import { dropOldPassword, isOldHello, movePassword, oldNotes } from "../src/migrate.js";
import { makeScratch } from "../src/session/dirs.js";
import { placeDrop } from "../src/session/drops.js";
import { FACES, FACE_KEY } from "../web/mindfulness/typeface.js";
import { SETTINGS } from "../web/mindfulness/size.js";
import { savedSide, SIDE_KEY, SIDE_MIN } from "../web/mindfulness/grip.js";
import { isAside } from "../web/mindfulness/words.js";
import { tempRoot, waitFor } from "./helpers.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BIN = path.join(ROOT, "undivided.js");
const POSIX = process.platform !== "win32";
const PASSWORD = "an old password";

/** A home folder with the older version's folder in it: a password record, a scratch folder, a dropped file. */
async function oldHome(t, { password = PASSWORD } = {}) {
  const dir = tempRoot(t);
  const old = path.join(dir, ".cairn");
  const h = { dir, old, from: path.join(old, "auth.json"), to: path.join(dir, ".undivided", "auth.json"), scratch: path.join(old, "scratch", "scratch-2026-12-01-a1b2c3", "notes.txt"), drop: path.join(old, "drops", "2026-01-01-a1b2c3", "report.pdf") };
  for (const f of [h.scratch, h.drop]) {
    fs.mkdirSync(path.dirname(f), { recursive: true, mode: 0o700 });
    fs.writeFileSync(f, "kept");
  }
  if (password !== null) fs.writeFileSync(h.from, `${JSON.stringify(await hashPassword(password))}\n`, { mode: 0o600 });
  return h;
}
const modeOf = (f) => fs.statSync(f).mode & 0o777;
const listOf = (dir) => fs.readdirSync(dir, { recursive: true }).map(String).sort();
const recordIn = (f) => JSON.parse(fs.readFileSync(f, "utf8"));

/** Runs the command in that home. `done` resolves when it exits; `out` and `err` grow meanwhile. */
function run(t, h, args, input = "") {
  const env = { ...process.env, HOME: h.dir, USERPROFILE: h.dir };
  delete env.UNDIVIDED_STATE_DIR;
  const child = spawn(process.execPath, [BIN, ...args], { stdio: ["pipe", "pipe", "pipe"], env });
  const r = { out: "", err: "", code: undefined, child };
  child.stdout.setEncoding("utf8").on("data", (d) => (r.out += d));
  child.stderr.setEncoding("utf8").on("data", (d) => (r.err += d));
  r.done = new Promise((resolve) => child.on("close", (code) => { r.code = code; resolve(r); }));
  child.stdin.on("error", () => {}).end(input);
  t.after(async () => {
    if (r.code === undefined) child.kill("SIGKILL");
    await r.done;
  });
  return r;
}

function call(port, method, p, { headers = {}, body, host = "127.0.0.1" } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host, port, method, path: p, headers }, (res) => {
      let text = "";
      res.setEncoding("utf8").on("data", (d) => (text += d)).on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: text }));
    });
    req.on("error", reject);
    req.end(body);
  });
}
const signIn = (port, password) => call(port, "POST", "/login", { headers: { Origin: `http://127.0.0.1:${port}`, "Content-Type": "application/x-www-form-urlencoded" }, body: `password=${encodeURIComponent(password)}` });

async function freePort() {
  const s = net.createServer();
  const port = await new Promise((r) => s.listen(0, "127.0.0.1", () => r(s.address().port)));
  await new Promise((r) => s.close(r));
  return port;
}

// ---- M1 ---------------------------------------------------------------------------------------------------------------------

test("the password record moves whole, only for the user, and nothing else in the old folder is touched", async (t) => {
  const h = await oldHome(t);
  const record = fs.readFileSync(h.from);
  if (POSIX) fs.chmodSync(h.from, 0o644); // however it was left
  assert.deepEqual(movePassword({ from: h.from, to: h.to }), { moved: true, problem: null });
  assert.deepEqual(fs.readFileSync(h.to), record, "byte for byte");
  assert.ok(!fs.existsSync(h.from), "it is not in the old place any more");
  assert.deepEqual(listOf(path.dirname(h.to)), ["auth.json"], "and nothing is left beside it");
  if (POSIX) {
    assert.equal(modeOf(h.to), 0o600);
    assert.equal(modeOf(path.dirname(h.to)), 0o700);
  }
  assert.equal(await verifyPassword(PASSWORD, recordIn(h.to)), true, "the same password");
  assert.equal(fs.readFileSync(h.scratch, "utf8") + fs.readFileSync(h.drop, "utf8"), "keptkept");
  assert.deepEqual(movePassword({ from: h.from, to: h.to }), { moved: false, problem: null }, "a second start finds nothing to do");
});

test("a newer record is never overwritten, and the old one is then left alone", async (t) => {
  const h = await oldHome(t);
  fs.mkdirSync(path.dirname(h.to));
  const before = fs.readFileSync(h.from, "utf8");
  for (const newer of ["the newer one\n", ""]) { // even one that is no record: it is the user's, and it means "no password", so closed
    fs.writeFileSync(h.to, newer);
    assert.deepEqual(movePassword({ from: h.from, to: h.to }), { moved: false, problem: null });
    assert.equal(fs.readFileSync(h.to, "utf8"), newer);
    assert.equal(fs.readFileSync(h.from, "utf8"), before);
  }
});

test("a home with no older version is left as it is", (t) => {
  const dir = tempRoot(t);
  assert.deepEqual(movePassword({ from: path.join(dir, ".cairn", "auth.json"), to: path.join(dir, ".undivided", "auth.json") }), { moved: false, problem: null });
  assert.deepEqual(fs.readdirSync(dir), [], "no folder is made for nothing");
  fs.writeFileSync(path.join(dir, ".undivided"), ""); // not a folder: it cannot be used, but no password was there to be moved
  assert.deepEqual(movePassword({ from: path.join(dir, ".cairn", "auth.json"), to: path.join(dir, ".undivided", "auth.json") }), { moved: false, problem: null });
  assert.deepEqual(fs.readdirSync(dir), [".undivided"], "and it is not said that one could not be moved");
});

test("starts at the same moment: one moves the record, the others find it, and nobody sees half of one", async (t) => {
  for (let round = 0; round < 3; round++) {
    const h = await oldHome(t);
    const record = fs.readFileSync(h.from, "utf8");
    const go = Date.now() + 700;
    const code = `import { movePassword } from ${JSON.stringify(pathToFileURL(path.join(ROOT, "src", "migrate.js")).href)};
      import fs from "node:fs";
      while (Date.now() < ${go});
      const r = movePassword();
      process.stdout.write(JSON.stringify({ ...r, text: fs.readFileSync(${JSON.stringify(h.to)}, "utf8") }));`;
    const said = await Promise.all(Array.from({ length: 8 }, () => new Promise((resolve) => {
      const child = spawn(process.execPath, ["--input-type=module", "-e", code], { stdio: ["ignore", "pipe", "inherit"], env: { ...process.env, HOME: h.dir, USERPROFILE: h.dir } });
      let out = "";
      child.stdout.on("data", (d) => (out += d));
      child.on("close", () => resolve(JSON.parse(out)));
    })));
    assert.equal(said.filter((r) => r.moved).length, 1, "exactly one moved it");
    for (const r of said) {
      assert.equal(r.problem, null, "and it is no problem to the others");
      assert.equal(r.text, record, "each finds the whole record in place when it goes on");
    }
    assert.deepEqual(listOf(path.dirname(h.to)), ["auth.json"]);
    assert.ok(!fs.existsSync(h.from));
  }
});

test("a move that fails is said in words, and the old record is kept", async (t) => {
  await t.test("the new folder cannot be made", async (st) => {
    const h = await oldHome(st);
    fs.writeFileSync(path.dirname(h.to), "a file where the folder should be");
    const r = movePassword({ from: h.from, to: h.to });
    assert.equal(r.moved, false);
    assert.match(r.problem, /could not be moved/);
    assert.ok(r.problem.includes(h.from) && r.problem.includes(h.to), r.problem);
    assert.equal(await verifyPassword(PASSWORD, recordIn(h.from)), true);
  });
  await t.test("what is there is not a file", async (st) => {
    const h = await oldHome(st, { password: null });
    fs.mkdirSync(h.from);
    const r = movePassword({ from: h.from, to: h.to });
    assert.equal(r.moved, false);
    assert.match(r.problem, /not a file/);
    assert.ok(!fs.existsSync(h.to));
  });
});

test("an old file that does not hold a password is not brought over, and that is said", async (t) => {
  for (const bad of ["", "{\"broken", "null", JSON.stringify({ ...(await hashPassword(PASSWORD)), version: 2 })]) {
    const h = await oldHome(t, { password: null });
    fs.writeFileSync(h.from, bad);
    const r = movePassword({ from: h.from, to: h.to });
    assert.equal(r.moved, false, bad);
    assert.match(r.problem, /does not hold a password/, bad);
    assert.ok(r.problem.includes(h.from), r.problem);
    assert.ok(!fs.existsSync(h.to), "nothing in the new place looks like a password that is set");
    assert.equal(fs.readFileSync(h.from, "utf8"), bad, "and the old file is left as it is");
  }
  const h = await oldHome(t, { password: null });
  fs.writeFileSync(h.from, "{\"broken");
  const r = await run(t, h, ["--fake", "--no-open", "--host", "0.0.0.0", "--port", "0"]).done;
  assert.equal(r.code, 1);
  assert.match(r.err, /does not hold a password[^]*Set a password with: undivided password/);
  assert.doesNotMatch(r.err, /works as before/);
});

test("a file system without links: the record is written into the new place, and still never over one that is there", async (t) => {
  const noLinks = () => { throw Object.assign(new Error("operation not permitted, link"), { code: "EPERM" }); };
  const h = await oldHome(t);
  const record = fs.readFileSync(h.from);
  const link = t.mock.method(fs, "linkSync", noLinks);
  assert.deepEqual(movePassword({ from: h.from, to: h.to }), { moved: true, problem: null });
  assert.deepEqual(fs.readFileSync(h.to), record);
  if (POSIX) assert.equal(modeOf(h.to), 0o600);
  assert.deepEqual(listOf(path.dirname(h.to)), ["auth.json"]);
  assert.ok(!fs.existsSync(h.from));

  // Another start puts its record there between the look and the write.
  const late = await oldHome(t);
  link.mock.mockImplementation(() => {
    fs.writeFileSync(late.to, "the other start's");
    noLinks();
  });
  assert.deepEqual(movePassword({ from: late.from, to: late.to }), { moved: false, problem: null });
  assert.equal(fs.readFileSync(late.to, "utf8"), "the other start's");
  assert.ok(fs.existsSync(late.from));

  // The write fails half way (a full disk): half a record must not stay, or no later start would try again.
  const full = await oldHome(t);
  const write = fs.writeFileSync;
  link.mock.mockImplementation(noLinks);
  const writes = t.mock.method(fs, "writeFileSync", (f, ...rest) => {
    if (typeof f !== "number") return write(f, ...rest);
    write(f, "{\"vers");
    throw Object.assign(new Error("no space left on device"), { code: "ENOSPC" });
  });
  assert.match(movePassword({ from: full.from, to: full.to }).problem, /no space left/);
  writes.mock.restore();
  assert.deepEqual(listOf(path.dirname(full.to)), []);
  assert.deepEqual(movePassword({ from: full.from, to: full.to }), { moved: true, problem: null }, "the next start moves it");
});

test("an old file that stayed behind is removed by a later start, and so is what a killed start left", async (t) => {
  const h = await oldHome(t);
  const rm = fs.rmSync;
  const refused = t.mock.method(fs, "rmSync", (f, ...rest) => {
    if (f === h.from) throw Object.assign(new Error("permission denied"), { code: "EACCES" });
    return rm(f, ...rest);
  });
  const first = movePassword({ from: h.from, to: h.to });
  assert.equal(first.moved, true);
  assert.match(first.problem, /could not be removed/);
  assert.match(movePassword({ from: h.from, to: h.to }).problem, /could not be removed/, "it is said until it is gone");
  refused.mock.restore();
  const gone = spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
  await new Promise((r) => gone.on("close", r));
  const dir = path.dirname(h.to);
  for (const pid of [gone.pid, process.pid, process.ppid]) fs.writeFileSync(path.join(dir, `auth.json.${pid}.moving`), "x");
  assert.deepEqual(movePassword({ from: h.from, to: h.to }), { moved: false, problem: null });
  assert.ok(!fs.existsSync(h.from));
  assert.deepEqual(listOf(dir), ["auth.json", `auth.json.${process.ppid}.moving`], "the copy of a process that lives may be in use");
});

test("the old record goes only when Undivided has the same one, or one set later", async (t) => {
  const h = await oldHome(t);
  assert.equal(dropOldPassword({ from: h.from, to: h.to }), null);
  assert.ok(fs.existsSync(h.from), "there is no new one");
  fs.mkdirSync(path.dirname(h.to));
  fs.writeFileSync(h.to, JSON.stringify(await hashPassword("another password")));
  fs.utimesSync(h.from, new Date(2000), new Date(2000));
  fs.utimesSync(h.to, new Date(1000), new Date(1000));
  dropOldPassword({ from: h.from, to: h.to });
  assert.ok(fs.existsSync(h.from), "the old one was set later, with the older version");
  fs.utimesSync(h.to, new Date(3000), new Date(3000));
  dropOldPassword({ from: h.from, to: h.to });
  assert.ok(!fs.existsSync(h.from), "the new one was set later: the old one cannot come back");
});

test("undivided --host: the old password signs in, and is said to have moved, once", async (t) => {
  const h = await oldHome(t);
  const start = async () => {
    const r = run(t, h, ["--fake", "--no-open", "--foreground", "--host", "0.0.0.0", "--port", "0"]);
    await waitFor(() => /http:\/\/127\.0\.0\.1:\d+\//.test(r.out) || r.code !== undefined, { timeoutMs: 8000 });
    assert.equal(r.code, undefined, r.err);
    return { r, port: Number(/http:\/\/127\.0\.0\.1:(\d+)\//.exec(r.out)[1]) };
  };
  const first = await start();
  assert.match(first.r.err, /login password .* was moved/);
  assert.match(first.r.out, /A login is required/);
  assert.equal((await call(first.port, "GET", "/")).status, 303, "nobody is let in without it");
  assert.equal((await signIn(first.port, "not the password")).status, 401);
  assert.equal((await signIn(first.port, PASSWORD)).status, 303);
  first.r.child.kill("SIGTERM");
  await first.r.done;
  const second = await start();
  assert.doesNotMatch(second.r.err, /moved/);
  assert.equal((await signIn(second.port, PASSWORD)).status, 303);
});

test("a password that could not be moved never opens the door: a start for the network is refused", async (t) => {
  const h = await oldHome(t);
  fs.writeFileSync(path.join(h.dir, ".undivided"), "a file where the folder should be");
  for (const extra of [["--foreground"], []]) {
    const r = await run(t, h, ["--fake", "--no-open", "--host", "0.0.0.0", "--port", "0", ...extra]).done;
    assert.equal(r.code, 1);
    assert.match(r.err, /login password could not be moved/, "it says why");
    assert.match(r.err, /undivided password/, "and what to do");
    assert.equal(r.out, "", "nothing is started");
  }
  // On this computer only there is no login to lose: it starts, and says it.
  const local = run(t, h, ["--fake", "--no-open", "--foreground", "--port", "0"]);
  await waitFor(() => /http:\/\/127\.0\.0\.1:\d+\//.test(local.out), { timeoutMs: 8000 });
  assert.match(local.err, /login password could not be moved/);
});

test("undivided password: refused or cancelled it changes nothing; a new password is then the only one", async (t) => {
  const h = await oldHome(t);
  const before = listOf(h.dir);
  for (const input of ["", "short\n"]) {
    const none = await run(t, h, ["password"], input).done;
    assert.equal(none.code, 1);
    assert.match(none.err, /nothing changed/);
    assert.doesNotMatch(none.err, /moved/);
    assert.deepEqual(listOf(h.dir), before, "and nothing did");
  }
  const set = await run(t, h, ["password"], "a new password\n").done;
  assert.equal(set.code, 0, set.err);
  assert.equal(set.err, "", "nothing about the old password, which is replaced");
  assert.equal(await verifyPassword("a new password", recordIn(h.to)), true);
  assert.equal(await verifyPassword(PASSWORD, recordIn(h.to)), false);
  assert.ok(!fs.existsSync(h.from), "and the old one is nowhere to come back from");
});

// ---- M2 ---------------------------------------------------------------------------------------------------------------------

test("an older version's hello is told from Undivided's and from anything else's", () => {
  for (const h of [{ cairn: true, version: "0.1.0", themes: ["mindfulness"] }, { cairn: true, version: "0.1.0" }]) assert.equal(isOldHello(h), true, JSON.stringify(h));
  for (const h of [{ undivided: true, version: "0.1.0" }, { cairn: true }, { cairn: 1, version: "0.1.0" }, { cairn: true, version: 1 }, { cairn: true, version: "0.1.0", more: 1 }, {}, [], null, "cairn"]) assert.equal(isOldHello(h), false, JSON.stringify(h));
});

/**
 * A stand-in for the older version, as a process of its own: it says the old hello (which run it is in the old header), notes its process
 * under ~/.cairn/run, and on SIGTERM removes the note and ends. `note` changes what the note says; `instance: null` leaves the header out.
 */
async function olderRunning(t, h, { listen = "127.0.0.1", instance = "run-1", note = {} } = {}) {
  const port = await freePort();
  const file = path.join(h.old, "run", `cairn-${port}.json`);
  const code = `const http = require("node:http"), fs = require("node:fs"), path = require("node:path");
    const file = ${JSON.stringify(file)}, instance = ${JSON.stringify(instance)};
    http.createServer((req, res) => {
      if (req.url !== "/api/hello") return res.writeHead(404).end();
      res.writeHead(200, { "Content-Type": "application/json", ...(instance ? { "X-Cairn-Instance": instance } : {}) });
      res.end(JSON.stringify({ cairn: true, version: "0.1.0", themes: ["mindfulness"] }));
    }).listen(${port}, ${JSON.stringify(listen)}, () => {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify({ pid: process.pid, port: ${port}, instance, startedAt: "2026-12-01T00:00:00.000Z", log: "/old/log", host: ${JSON.stringify(listen === "127.0.0.1" ? null : listen)}, noAuth: false, ...${JSON.stringify(note)} }));
      console.log("up");
    });
    process.on("SIGTERM", () => { fs.rmSync(file, { force: true }); process.exit(0); });`;
  const child = spawn(process.execPath, ["-e", code], { stdio: ["ignore", "pipe", "inherit"] });
  t.after(() => child.kill("SIGKILL"));
  await new Promise((r) => child.stdout.once("data", r));
  return { port, file, child, alive: () => child.exitCode === null && child.signalCode === null };
}

test("an older version on the port: a start says so and how to stop it, status names it, stop stops it", { skip: !POSIX }, async (t) => {
  const h = await oldHome(t);
  const old = await olderRunning(t, h);
  const on = ["--port", String(old.port)];
  for (const extra of [[], ["--foreground"], ["--host", "0.0.0.0", "--no-auth"], ["--host", "0.0.0.0"]]) {
    const r = await run(t, h, ["--fake", "--no-open", ...on, ...extra]).done;
    assert.equal(r.code, 1);
    assert.match(r.err, /older version/);
    assert.match(r.err, new RegExp(`Stop it first: undivided stop --port ${old.port}\\b`));
    assert.doesNotMatch(r.err, /another program/i, "it is not taken for a stranger");
    assert.equal(r.out, "", "nothing is started, and no address is offered as Undivided's");
  }
  assert.ok(fs.existsSync(h.from), "its password is left with it while it runs");

  const status = await run(t, h, ["status", ...on]).done;
  assert.equal(status.code, 1, "Undivided is not what runs");
  assert.match(status.out, new RegExp(`older version.*http://127\\.0\\.0\\.1:${old.port}/`));
  assert.ok(status.out.includes(`process ${old.child.pid}`) && status.out.includes("log: /old/log") && status.out.includes(`undivided stop --port ${old.port}`), status.out);

  const stop = await run(t, h, ["stop", ...on]).done;
  assert.equal(stop.code, 0, stop.err);
  assert.match(stop.out, /older version stopped/);
  await waitFor(() => !old.alive());
  assert.match((await run(t, h, ["status", ...on]).done).out, /not running/);
});

test("an older version on another port keeps its password while it runs", { skip: !POSIX }, async (t) => {
  const h = await oldHome(t);
  const old = await olderRunning(t, h);
  const start = async () => {
    const r = run(t, h, ["--fake", "--no-open", "--foreground", "--host", "0.0.0.0", "--port", "0"]);
    await waitFor(() => /http:\/\/127\.0\.0\.1:\d+\//.test(r.out) || r.code !== undefined, { timeoutMs: 8000 });
    assert.equal(r.code, undefined, r.err);
    assert.equal((await signIn(Number(/http:\/\/127\.0\.0\.1:(\d+)\//.exec(r.out)[1]), PASSWORD)).status, 303);
    r.child.kill("SIGTERM");
    return (await r.done).err;
  };
  assert.match(await start(), /password .* was copied/);
  assert.equal(await verifyPassword(PASSWORD, recordIn(h.from)), true, "the older version can still sign people in");
  assert.equal(await start(), "", "the second start has nothing to do or say");
  assert.ok(fs.existsSync(h.from));

  const set = await run(t, h, ["password"], "a new password\n").done;
  assert.equal(set.code, 0, set.err);
  assert.match(set.err, new RegExp(`older version.*http://127\\.0\\.0\\.1:${old.port}/, and keeps its own password.*undivided stop --port ${old.port}\\b`));
  assert.equal(await verifyPassword(PASSWORD, recordIn(h.from)), true);

  assert.equal((await run(t, h, ["stop", "--port", String(old.port)]).done).code, 0);
  const last = run(t, h, ["--fake", "--no-open", "--foreground", "--port", "0"]);
  await waitFor(() => /http:/.test(last.out), { timeoutMs: 8000 });
  assert.ok(!fs.existsSync(h.from), "once it has stopped, the next start clears its password away");
  assert.equal(await verifyPassword("a new password", recordIn(h.to)), true);
});

test("a note an older version left behind does not hold the password back", { skip: !POSIX }, async (t) => {
  const h = await oldHome(t);
  const dir = path.join(h.old, "run");
  const port = await freePort();
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, `cairn-${port}.json`), JSON.stringify({ pid: process.pid, port, instance: "x", host: null })); // its process id is another program's now
  fs.writeFileSync(path.join(dir, "cairn-99999.json"), JSON.stringify({ pid: process.pid, port: 99999, instance: "x", host: null })); // no such port
  fs.writeFileSync(path.join(dir, "cairn-1.json"), JSON.stringify({ pid: 2147483000, port: 1, instance: "x", host: null }));
  fs.writeFileSync(path.join(dir, "cairn-2.json"), "broken");
  fs.writeFileSync(path.join(dir, `cairn-${port}.log`), "");
  assert.deepEqual(oldNotes(dir).map((n) => n.port).sort(), [port, 99999].sort());
  const r = run(t, h, ["--fake", "--no-open", "--foreground", "--port", "0"]);
  await waitFor(() => /http:/.test(r.out) || r.code !== undefined, { timeoutMs: 8000 });
  assert.match(r.err, /was moved/);
  assert.ok(!fs.existsSync(h.from) && fs.existsSync(h.to));
});

test("an older version's note is believed only when it is this run's and its process lives", { skip: !POSIX }, async (t) => {
  const bystander = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" });
  t.after(() => bystander.kill("SIGKILL"));
  for (const [why, opts] of [
    ["another run's note", { note: { instance: "another-run", pid: bystander.pid } }],
    ["a process that has gone", { note: { pid: 2147483000 } }],
    ["a version that does not say which run it is", { instance: null, note: { pid: bystander.pid } }],
    ["a note for another port", { note: { port: 1, pid: bystander.pid } }],
  ]) {
    const h = await oldHome(t);
    const old = await olderRunning(t, h, opts);
    const stop = await run(t, h, ["stop", "--port", String(old.port)]).done;
    assert.equal(stop.code, 1, why);
    assert.match(stop.err, /older version.*not stopped/, why);
    assert.ok(old.alive(), `${why}: it still runs`);
    assert.equal(bystander.exitCode ?? bystander.signalCode, null, `${why}: the process the note names is untouched`);
    assert.doesNotMatch((await run(t, h, ["status", "--port", String(old.port)]).done).out, /process/, `${why}: status does not name it either`);
  }
});

const LAN = Object.values(os.networkInterfaces()).flat().find((i) => i && !i.internal && i.family === "IPv4")?.address;
test("an older version that listens on another address only is found by its note", { skip: !POSIX || !LAN }, async (t) => {
  const h = await oldHome(t);
  const old = await olderRunning(t, h, { listen: LAN });
  for (const args of [[], ["--host", "127.0.0.1"], ["--host", "0.0.0.0", "--no-auth"]]) {
    const r = await run(t, h, ["--fake", "--no-open", "--port", String(old.port), ...args]).done;
    assert.equal(r.code, 1, args.join(" "));
    assert.ok(r.err.includes(`http://${LAN}:${old.port}/`) && r.err.includes("undivided stop"), r.err);
  }
  assert.equal((await run(t, h, ["stop", "--port", String(old.port)]).done).code, 0);
});

// ---- M3 ---------------------------------------------------------------------------------------------------------------------

const EARLY = fs.readFileSync(path.join(ROOT, "web", "mindfulness", "face-early.js"), "utf8");
const KEYS = [["typeface", FACE_KEY, "dyslexia"], ...SETTINGS.map((s) => [s.name, s.key, s.choices.find((c) => c.id !== s.fallback).id]), ["side", SIDE_KEY, "640"]];
const oldKey = (name) => `cairn.mindfulness.${name}`;

/** Runs the script that comes before the first paint, over this storage; returns what it set on the root. */
function early(storage) {
  const attrs = {};
  const window = {};
  Object.defineProperty(window, "localStorage", typeof storage === "function" ? { get: storage } : { value: storage });
  vm.runInNewContext(EARLY, { window, document: { documentElement: { setAttribute: (k, v) => (attrs[k] = v) } } });
  return attrs;
}
const storageOf = (kept, over = {}) => ({ getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => void kept.set(k, String(v)), removeItem: (k) => void kept.delete(k), ...over });
const LOOK = { "data-face": "dyslexia", ...Object.fromEntries(SETTINGS.map((s, i) => [`data-${s.name}`, KEYS[i + 1][2]])) };

test("the look kept under the old names is there at the first paint, and kept under the new ones", () => {
  const kept = new Map(KEYS.map(([name, , value]) => [oldKey(name), value]));
  assert.deepEqual(early(storageOf(kept)), LOOK);
  assert.deepEqual([...kept].sort(), KEYS.map(([, key, value]) => [key, value]).sort(), "each under its new name, none under the old");
  assert.equal(savedSide(storageOf(kept)), 640, "the panel's width too, which is read later");
  assert.deepEqual(early(storageOf(kept)), LOOK, "and the same the next time");
});

test("the look: what is kept under a new name wins, and a setting put back to its default stays so", () => {
  const kept = new Map([[oldKey("typeface"), "dyslexia"], [FACE_KEY, "system"], [oldKey("side"), "640"]]);
  assert.equal(early(storageOf(kept))["data-face"], "system");
  assert.equal(kept.get(FACE_KEY), "system");
  kept.delete(SIDE_KEY); // the panel's handle, double-clicked: back to the usual width
  early(storageOf(kept));
  assert.equal(savedSide(storageOf(kept)), null, "the old width does not come back");
  assert.ok(SIDE_MIN < 640);
});

test("the look: a value that is not a choice is the default, as it always was", () => {
  const kept = new Map(KEYS.map(([name]) => [oldKey(name), "nonsense"]));
  assert.deepEqual(early(storageOf(kept)), { "data-face": FACES[0].id });
  assert.equal(savedSide(storageOf(kept)), null);
});

test("the look: storage refused is harmless", () => {
  const refuse = () => { throw new Error("refused"); };
  const plain = { "data-face": "reading" };
  assert.deepEqual(early(refuse), plain, "no storage to be had at all");
  assert.deepEqual(early(null), plain);
  assert.deepEqual(early(undefined), plain);
  assert.deepEqual(early(storageOf(new Map(), { getItem: refuse })), plain, "reading refused");
  // Writing refused (full): the old look holds for this page, and stays under the old name for the next.
  const kept = new Map(KEYS.map(([name, , value]) => [oldKey(name), value]));
  assert.deepEqual(early(storageOf(kept, { setItem: refuse })), LOOK);
  assert.equal(kept.size, KEYS.length);
  assert.ok([...kept.keys()].every((k) => k.startsWith("cairn.")), "nothing is lost");
  // Removing refused: the new name is written, and is what counts.
  assert.deepEqual(early(storageOf(kept, { removeItem: refuse })), LOOK);
  assert.equal(kept.get(FACE_KEY), "dyslexia");
});

// ---- M4 ---------------------------------------------------------------------------------------------------------------------

test("old scratch folders and dropped files stay; new ones are made in the new folder", async (t) => {
  const h = await oldHome(t);
  const before = listOf(h.old);
  fs.utimesSync(path.dirname(h.drop), new Date(0), new Date(0)); // old enough to be cleared, were it in the new folder
  const scratch = await makeScratch({ home: h.dir });
  const drop = await placeDrop(null, "report.pdf", Buffer.from("new"), { home: h.dir });
  assert.ok(scratch.startsWith(path.join(h.dir, ".undivided", "scratch") + path.sep), scratch);
  assert.ok(drop.path.startsWith(path.join(h.dir, ".undivided", "drops") + path.sep), drop.path);
  assert.deepEqual(listOf(h.old), before, "nothing in the old folder is moved or cleared");

  assert.ok(isAside("/Users/someone/.cairn/scratch/scratch-2026-12-01-a1b2c3") && isAside("/home/someone/.undivided/scratch/scratch-2026-12-24-a1b2c3"), "both are set aside on the page of projects");
  for (const cwd of ["/Users/someone/.cairn", "/Users/someone/.cairn/scratches", "/Users/someone/cairn/scratch"]) assert.equal(isAside(cwd), false, cwd);
});
