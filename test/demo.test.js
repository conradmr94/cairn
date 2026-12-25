// --demo: made-up projects and sessions under way, to look around in (src/adapter/demo.js). Only when asked for: --fake stays bare. Nothing is sent
// anywhere, and every file is made in a folder of its own.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createAdapter } from "../src/adapter/fake.js";
import { DEMO_LIVE, demoPast, demoTurn } from "../src/adapter/demo.js";
import { standsOf } from "../web/kit/stands.js";
import { tempRoot, waitFor } from "./helpers.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** Starts the command with a home of its own, and gives a way to ask it. */
async function start(t, flag) {
  const home = tempRoot(t);
  const child = spawn(process.execPath, [path.join(ROOT, "undivided.js"), flag, "--no-open", "--foreground", "--port", "0"], { stdio: ["ignore", "pipe", "pipe"], env: { PATH: process.env.PATH, HOME: home, USERPROFILE: home, ANTHROPIC_API_KEY: "made-up" } });
  const closed = new Promise((r) => child.on("close", r));
  t.after(() => (child.kill("SIGTERM"), closed));
  let out = "";
  child.stdout.setEncoding("utf8").on("data", (d) => (out += d));
  child.stderr.setEncoding("utf8").on("data", (d) => (out += d));
  await waitFor(() => /http:\/\/127\.0\.0\.1:\d+\//.test(out), { timeoutMs: 15000 });
  const origin = /http:\/\/127\.0\.0\.1:\d+/.exec(out)[0];
  const page = await (await fetch(origin)).text();
  const token = /name="undivided-token" content="([^"]+)"/.exec(page)[1];
  return { home, page, out: () => out, api: async (p) => (await fetch(origin + p, { headers: { "X-Undivided-Token": token } })).json() };
}

test("--demo: believable projects, with one that waits, one at work, one stopped and one that failed, all in a folder of its own", async (t) => {
  const d = await start(t, "--demo");
  assert.match(d.page, /name="undivided-fake"/, "the page says that a made-up agent answers");
  assert.match(d.out(), /fake agent/);
  const byName = async () => new Map((await d.api("/api/sessions")).map((s) => [path.basename(s.cwd), s]));
  const want = { "harbor-map": "waiting", "tide-journal": "working", "seed-catalog": "stopped", "kiln-log": "failed" };
  let all = new Map();
  const stands = () => Object.fromEntries(Object.keys(want).map((n) => [n, standsOf(all.get(n))]));
  for (let i = 0; i < 200 && JSON.stringify(stands()) !== JSON.stringify(want); i++) {
    await new Promise((r) => setTimeout(r, 100));
    all = await byName();
  }
  assert.deepEqual(stands(), want);
  assert.equal(all.size, DEMO_LIVE.length);
  assert.match(all.get("harbor-map").waitingFor, /slack\.ts/, "it says what for");
  assert.ok(all.get("tide-journal").now, "and what it is doing");
  for (const s of all.values()) assert.ok(s.cwd.startsWith(path.join(d.home, ".undivided", "demo") + path.sep), s.cwd);
  const past = await d.api("/api/past");
  assert.ok(past.length >= 8, "and sessions from before");
  for (const p of past) assert.ok(p.title && p.updatedAt && fs.existsSync(p.cwd), p.title);
});

test("--fake stays bare: no session is open, and no project is made up", async (t) => {
  const d = await start(t, "--fake");
  assert.deepEqual(await d.api("/api/sessions"), []);
  assert.ok(!fs.existsSync(path.join(d.home, ".undivided", "demo")));
  assert.doesNotMatch(JSON.stringify(await d.api("/api/past")), /tide-journal|harbor-map/);
});

test("the demonstration's turns: a failed one ends in an error, a question asked is answered, and a clock only a test can hand in moves them", async (t) => {
  // A clock that is always there already: a turn of minutes is over at once.
  let now = Date.parse("2026-11-30T09:00:00Z");
  const clock = { now: () => now, setTimeout: (fn, ms) => setImmediate(() => ((now += ms), fn())), clearTimeout: (x) => clearImmediate(x) };
  const cwdOf = (name) => path.join(tempRoot(t), name);
  const run = async (name, text) => {
    const adapter = createAdapter({ demo: demoTurn, past: [], clock });
    const events = [];
    const s = adapter.open({ cwd: cwdOf(name), mode: "acceptEdits" });
    s.send(text);
    for await (const e of s.events) {
      events.push(e);
      if (e.kind === "turn_end" || e.kind === "turn_error") break;
    }
    await s.close?.();
    return events;
  };
  const kiln = await run("kiln-log", DEMO_LIVE.find((x) => x.name === "kiln-log").text);
  assert.equal(kiln.at(-1).kind, "turn_error");
  const tide = await run("tide-journal", DEMO_LIVE.find((x) => x.name === "tide-journal").text);
  const took = Date.parse(tide.at(-1).ts) - Date.parse(tide.find((e) => e.kind === "prompt").ts);
  assert.ok(took > 10 * 60_000, `a long turn, in made-up time (${Math.round(took / 60_000)} minutes)`);
  assert.equal(tide.filter((e) => e.kind === "tool").length, tide.filter((e) => e.kind === "tool_result").length, "every step has its end");
  for (const f of ["undivided.js", "src/session/server.js", "src/session/service.js"]) assert.doesNotMatch(fs.readFileSync(path.join(ROOT, f), "utf8"), /createAdapter\([^)]*clock/, `${f} hands in no clock`);
  const past = demoPast("/w", now);
  assert.ok(past.every((p) => Date.parse(p.updatedAt) < now && p.events.at(-1).kind === "turn_end"));
});
