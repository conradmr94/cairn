// --demo: made-up projects and sessions under way, to look around in (src/adapter/demo.js). Only when asked for: --fake stays bare. Nothing is sent
// anywhere, and every file is made in a folder of its own.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createAdapter } from "../src/adapter/fake.js";
import { DEMO_LIVE, demoFolders, demoLines, demoPast, demoTurn } from "../src/adapter/demo.js";
import { createLines } from "../src/session/lines.js";
import { AWAY_MS } from "../web/mindfulness/arrive.js";
import { standsOf } from "../web/kit/stands.js";
import { tempRoot, waitFor } from "./helpers.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** Starts the command with a home of its own, and gives a way to ask it. */
async function start(t, flag, home = tempRoot(t)) {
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
  const post = async (p, body) => (await fetch(origin + p, { method: "POST", headers: { "X-Undivided-Token": token, Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(body) })).status;
  /** The state that a stream begins with. */
  const first = async (p) => {
    const stop = new AbortController();
    let text = "";
    try {
      for await (const part of (await fetch(origin + p, { headers: { "X-Undivided-Token": token }, signal: stop.signal })).body) {
        text += Buffer.from(part).toString("utf8");
        const data = /^data: (.*)\n\n/m.exec(text)?.[1];
        if (data) return JSON.parse(data);
      }
    } finally {
      stop.abort();
    }
  };
  return { home, page, out: () => out, post, first, stop: () => (child.kill("SIGTERM"), closed), api: async (p) => (await fetch(origin + p, { headers: { "X-Undivided-Token": token } })).json() };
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

const HAS_GIT = (() => {
  try {
    execFileSync("git", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

test("the changes are what the conversation says: a file the agent changed is changed, one that waits for you is not until you allow it", { skip: !HAS_GIT && "needs git", timeout: 60_000 }, async (t) => {
  const home = tempRoot(t);
  const changed = async (d, name) => {
    const s = (await d.api("/api/sessions")).find((x) => path.basename(x.cwd) === name);
    return s ? { ...s, files: (await d.api(`/api/sessions/${s.id}/changes`)).files.map((f) => `${f.status} ${f.path}`) } : { files: [] };
  };
  const until = async (d, name, want) => {
    let last;
    for (let i = 0; i < 100; i++) {
      last = await changed(d, name);
      if (want(last)) return last;
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.fail(`${name}: ${JSON.stringify(last)}`);
  };
  const slack = path.join(home, ".undivided/demo/harbor-map/src/tide/slack.ts");
  const first = await start(t, "--demo", home);
  assert.deepEqual((await until(first, "kiln-log", (s) => s.turnEnd === "failed")).files, ["modified src/plot.js"]);
  await until(first, "tide-journal", (s) => s.files.includes("modified data/2023-12.csv"));
  const waits = await until(first, "harbor-map", (s) => s.phase === "waiting");
  assert.deepEqual(waits.files, [], "nothing yet: it has only asked");
  const before = fs.readFileSync(slack, "utf8");
  const request = await firstRequest(first, waits.id);
  assert.equal(await first.post(`/api/sessions/${waits.id}/answer`, { requestId: request, answer: { allow: true } }), 200);
  assert.deepEqual((await until(first, "harbor-map", (s) => s.files.length)).files, ["modified src/tide/slack.ts"]);
  assert.match(fs.readFileSync(slack, "utf8"), /station\.zone/);
  await first.stop();
  // The next start begins as the first did; what a person changed in there themselves is theirs.
  const axis = path.join(home, ".undivided/demo/harbor-map/src/chart/axis.ts");
  fs.writeFileSync(axis, "mine\n");
  const second = await start(t, "--demo", home);
  assert.deepEqual((await until(second, "harbor-map", (s) => s.phase === "waiting")).files, ["modified src/chart/axis.ts"]);
  assert.equal(fs.readFileSync(slack, "utf8"), before);
  assert.equal(fs.readFileSync(axis, "utf8"), "mine\n");
});

/** The id of the request an open session waits with, from its stream. */
async function firstRequest(d, id) {
  const state = await d.first(`/api/sessions/${id}/stream`);
  return state.requests[0].requestId;
}

test("the demo writes only in folders of its own, and leaves a file that is not as it left it", async (t) => {
  const root = tempRoot(t);
  const put = (file, text) => (fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true }), fs.writeFileSync(path.join(root, file), text));
  put("tide-journal/README.md", "# my own journal\n");
  put("tide-journal/data/2023-12.csv", "my own readings\n");
  const all = () => fs.readdirSync(path.join(root, "tide-journal"), { recursive: true }).map(String).sort();
  const own = all();
  demoFolders(root);
  let n = 0;
  const turn = (cwd, text, allowed) => demoTurn({ cwd, text, say: async () => {}, sleep: async () => {}, tool: async (name, input, o) => {
    n++;
    if (allowed) o.onAllow?.();
    return { ran: allowed };
  } });
  await turn(path.join(root, "tide-journal"), "the winter scans", true);
  assert.ok(n > 9);
  assert.deepEqual(all(), own);
  assert.equal(fs.readFileSync(path.join(root, "tide-journal/data/2023-12.csv"), "utf8"), "my own readings\n");
  // Not allowed: not changed. Nor anywhere the demo did not make a folder, whatever it is called.
  const slack = path.join(root, "harbor-map/src/tide/slack.ts");
  const before = fs.readFileSync(slack, "utf8");
  await turn(path.join(root, "harbor-map"), "slack water", false);
  assert.equal(fs.readFileSync(slack, "utf8"), before);
  const elsewhere = path.join(tempRoot(t), "harbor-map");
  fs.cpSync(path.join(root, "harbor-map"), elsewhere, { recursive: true });
  await turn(elsewhere, "slack water", true);
  assert.equal(fs.readFileSync(path.join(elsewhere, "src/tide/slack.ts"), "utf8"), before);
  await turn(path.join(root, "harbor-map"), "slack water", true);
  assert.notEqual(fs.readFileSync(slack, "utf8"), before);
  fs.appendFileSync(slack, "// mine\n");
  demoFolders(root);
  assert.match(fs.readFileSync(slack, "utf8"), /station\.zone[\s\S]*mine/, "changed by a person since: left alone");
});

test("the demo's repositories are made in their own folders, whatever git was told in the environment", { skip: !HAS_GIT && "needs git" }, (t) => {
  const root = tempRoot(t);
  const git = (cwd, ...a) => execFileSync("git", a, { cwd, encoding: "utf8", env: { PATH: process.env.PATH, HOME: root, GIT_CONFIG_NOSYSTEM: "1" } }).trim();
  const theirs = path.join(root, "theirs");
  fs.mkdirSync(theirs);
  git(theirs, "init", "-q");
  fs.writeFileSync(path.join(root, ".gitconfig"), `[core]\n\texcludesFile = ${path.join(root, "ignored").replaceAll("\\", "/")}\n[commit]\n\tgpgsign = true\n`);
  fs.writeFileSync(path.join(root, "ignored"), "*.csv\n");
  const child = `import { demoFolders } from ${JSON.stringify(new URL("../src/adapter/demo.js", import.meta.url).href)}; demoFolders(process.argv[1]);`;
  const own = path.join(theirs, ".git");
  execFileSync(process.execPath, ["--input-type=module", "-e", child, path.join(root, "demo")], { env: { PATH: process.env.PATH, HOME: root, USERPROFILE: root, GIT_DIR: own, GIT_WORK_TREE: theirs, GIT_INDEX_FILE: path.join(own, "index") } });
  assert.throws(() => execFileSync("git", ["rev-parse", "--verify", "HEAD"], { cwd: theirs, stdio: "ignore" }), "nothing was committed in the other repository");
  assert.ok(!fs.existsSync(path.join(own, "index")));
  const journal = path.join(root, "demo", "tide-journal");
  assert.equal(git(journal, "log", "--format=%s"), "First notes");
  assert.match(git(journal, "ls-files"), /data\/2023-12\.csv/, "also what the person's own git leaves out");
  assert.equal(git(journal, "status", "--porcelain"), "");
});

test("one project is due to be arrived in, with a line left for it; a line of yours is not replaced", async (t) => {
  const root = tempRoot(t);
  const file = path.join(root, "lines-fake.json");
  const notes = path.join(root, "trail-notes");
  for (const now of [Date.parse("2026-11-30T00:20:00"), Date.parse("2026-11-30T09:00:00"), Date.parse("2026-11-30T23:50:00")]) {
    fs.rmSync(file, { force: true });
    await demoLines(root, file, now);
    const { next, lastHere } = createLines({ file }).read().projects[notes];
    const asked = Math.max(...demoPast(root, now).filter((p) => p.cwd === notes).map((p) => Date.parse(p.updatedAt)));
    assert.match(next.text, /Glen Affric and Loch Ossian/);
    assert.ok(next.at === lastHere && lastHere > asked && now - lastHere > AWAY_MS, "left when that session was over, more than four hours ago");
  }
  await createLines({ file }).write({ cwd: notes, next: "My own line." });
  await demoLines(root, file);
  assert.equal(createLines({ file }).read().projects[notes].next.text, "My own line.");
  fs.writeFileSync(file, "not json");
  await demoLines(root, file);
  assert.equal(fs.readFileSync(file, "utf8"), "not json", "a file that does not read is left, and does not stop the demo");
  const d = await start(t, "--demo");
  assert.match((await d.api("/api/lines")).projects[path.join(d.home, ".undivided/demo/trail-notes")].next.text, /Glen Affric/, "and the page is given it");
  assert.ok(!fs.existsSync(path.join(d.home, ".undivided/lines.json")), "never among a person's own lines");
});
