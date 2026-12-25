// The lines a person leaves for themselves (src/session/lines.js), and GET and PUT /api/lines.
import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { createAdapter as createFake } from "../src/adapter/fake.js";
import { createLines, LinesRefused, linesPath, MAX_TEXT, plainLine } from "../src/session/lines.js";
import { startSessionServer } from "../src/session/server.js";
import { tempRoot, waitFor } from "./helpers.js";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const ID = "11111111-1111-4111-8111-111111111111";
const refused = (status, words) => (e) => e instanceof LinesRefused && e.status === status && words.test(e.message);

const rig = (t, now) => {
  const file = linesPath(tempRoot(t));
  return { file, lines: createLines({ file, ...(now ? { now } : {}) }) };
};

test("lines: what is kept, and what is taken away again", async (t) => {
  let at = 1000;
  const { file, lines } = rig(t, () => at);
  assert.deepEqual(lines.read(), { projects: {}, sessions: {} }, "nothing yet, and no file made by looking");
  assert.ok(!fs.existsSync(file));
  await lines.write({ cwd: "/work/a", next: "Try the smaller fix first" });
  at = 2000;
  await lines.write({ cwd: "/work/a", visit: true });
  const all = await lines.write({ sessionId: ID, here: "Making the login page plain" });
  const want = { projects: { "/work/a": { next: { text: "Try the smaller fix first", at: 1000 }, lastHere: 2000 } }, sessions: { [ID]: { here: { text: "Making the login page plain", at: 2000 } } } };
  assert.deepEqual(all, want);
  assert.deepEqual(createLines({ file }).read(), want, "and it is in the file");
  if (process.platform !== "win32") {
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    assert.equal(fs.statSync(path.dirname(file)).mode & 0o777, 0o700);
  }
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ["lines.json"], "nothing is left beside it");
  at = 1500;
  assert.equal((await lines.write({ cwd: "/work/a", visit: true })).projects["/work/a"].lastHere, 2000, "a clock that goes back does not move it back");
  assert.deepEqual(await lines.write({ cwd: "/work/a", next: null }), { ...want, projects: { "/work/a": { lastHere: 2000 } } });
  assert.deepEqual((await lines.write({ sessionId: ID, here: "  " })).sessions, {}, "a line with nothing in it is none");
  assert.deepEqual((await lines.write({ cwd: "/work/b", next: "x", visit: true })).projects["/work/b"], { next: { text: "x", at: 1500 }, lastHere: 1500 });
});

test("lines: a text is one plain line of at most 280 characters", async (t) => {
  assert.equal(plainLine("  one\r\n two\tthree\u2028four "), "one  two three four");
  assert.equal(plainLine("a\u0000b\u001b[31mc\u007f\u009bd\u202ee\u2066f\u200bg\ufeffh"), "ab[31mcdefgh");
  assert.equal(plainLine("caf\u00e9 \u4e2d\u6587 \ud83d\udc69\u200d\ud83d\ude80 \ud83d"), "caf\u00e9 \u4e2d\u6587 \ud83d\udc69\u200d\ud83d\ude80", "people's own letters stay, half a character does not");
  const { lines } = rig(t);
  const put = (next) => lines.write({ cwd: "/a", next });
  assert.equal((await put(`${"x".repeat(MAX_TEXT)}\n`)).projects["/a"].next.text.length, MAX_TEXT);
  await assert.rejects(put("x".repeat(MAX_TEXT + 1)), refused(400, /at most 280 characters long\. This one is 281/));
  assert.equal(lines.read().projects["/a"].next.text.length, MAX_TEXT, "and nothing changed");
});

test("lines: anything else is refused in words, and keeps nothing", async (t) => {
  const { file, lines } = rig(t);
  for (const change of [
    {}, { cwd: "/a" }, { cwd: "/a", here: "x" }, { sessionId: ID }, { sessionId: ID, next: "x" }, { sessionId: ID, cwd: "/a", next: "x" }, { next: "x" }, { sessionId: ID, here: "x", visit: true },
    { cwd: "a/b", next: "x" }, { cwd: "/a\0b", next: "x" }, { cwd: `/${"a".repeat(5000)}`, next: "x" }, { cwd: 4, next: "x" }, { cwd: ["/a"], next: "x" }, { cwd: "/a", next: 4 }, { cwd: "/a", next: { text: "x" } }, { cwd: "/a", visit: "yes" }, { cwd: "/a", visit: false },
    { sessionId: "__proto__", here: "x" }, { sessionId: "../../x", here: "x" }, { sessionId: null, here: "x" },
  ]) await assert.rejects(lines.write(change), refused(400, /./), JSON.stringify(change).slice(0, 80));
  assert.ok(!fs.existsSync(file));
});

test("lines: a file that does not read is said, and never written over; what is odd in one is left out", async (t) => {
  const { file, lines } = rig(t);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  for (const text of ["{", "", "[]", "null", '{"version":2}']) {
    fs.writeFileSync(file, text);
    assert.throws(() => lines.read(), refused(502, /could not be read/), text);
    await assert.rejects(lines.write({ cwd: "/a", next: "x" }), refused(502, /could not be read/));
    assert.equal(fs.readFileSync(file, "utf8"), text);
  }
  fs.writeFileSync(file, `{"version":1,"projects":{"__proto__":{"next":{"text":"x","at":1}},"/a":{"next":{"text":"o\\u202ek","at":1},"extra":1},"/b":{"next":"x"},"/c":null,"d":{"lastHere":1}},"sessions":{"x":{"here":{"text":"x","at":1}}}}`);
  assert.deepEqual(lines.read(), { projects: { "/a": { next: { text: "ok", at: 1 } } }, sessions: {} });
  assert.equal({}.next, undefined);
});

test("lines: there is a bound, and what someone wrote is the last to go", async (t) => {
  const { file, lines } = rig(t, () => 1e6);
  const projects = Object.fromEntries(Array.from({ length: 2000 }, (_, i) => [`/p${i}`, i === 0 ? { next: { text: "keep", at: 1 } } : { lastHere: i }]));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ version: 1, projects, sessions: {} }));
  const after = (await lines.write({ cwd: "/new", visit: true })).projects;
  assert.equal(Object.keys(after).length, 2000);
  assert.ok(after["/p0"] && after["/new"] && !after["/p1"], "the oldest visit went");
});

test("lines: several processes that write at once lose nothing", async (t) => {
  const { file, lines } = rig(t);
  const code = `
    import { createLines } from ${JSON.stringify(pathToFileURL(path.join(ROOT, "src/session/lines.js")).href)};
    const lines = createLines({ file: ${JSON.stringify(file)} });
    await Promise.all(Array.from({ length: 15 }, (_, i) => lines.write({ cwd: "/p" + process.argv[1] + "-" + i, next: "line " + i })));`;
  await Promise.all([1, 2, 3, 4].map((n) => promisify(execFile)(process.execPath, ["--input-type=module", "-e", code, String(n)])));
  assert.equal(Object.keys(lines.read().projects).length, 60);
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ["lines.json"]);
});

test("lines: the made-up agent's are kept in a file of their own, so trying it writes nothing among yours", () => {
  assert.equal(path.basename(linesPath("/h")), "lines.json");
  assert.equal(path.basename(linesPath("/h", true)), "lines-fake.json");
  assert.equal(path.dirname(linesPath("/h", true)), path.dirname(linesPath("/h")));
});

// ---- the routes -----------------------------------------------------------------------------------

async function served(t, options = {}) {
  const home = tempRoot(t);
  const srv = await startSessionServer({ adapter: createFake({ delayMs: 5 }), port: 0, home, noAuth: true, ...options });
  t.after(() => srv.close());
  const ask = (method, url, { body, headers = {}, bare = false } = {}) =>
    new Promise((resolve, reject) => {
      const data = body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body);
      const own = bare ? {} : { "x-undivided-token": srv.token, ...(method === "GET" ? {} : { origin: `http://127.0.0.1:${srv.port}`, "content-type": "application/json" }) };
      const req = http.request({ host: "127.0.0.1", port: srv.port, path: url, method, headers: { ...own, ...headers } }, (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (d) => (text += d));
        res.on("end", () => {
          let json = null;
          try { json = JSON.parse(text); } catch { /* a page */ }
          resolve({ status: res.statusCode, text, json });
        });
      });
      req.on("error", reject);
      req.end(data);
    });
  const stream = (url) => {
    const frames = [];
    const req = http.request({ host: "127.0.0.1", port: srv.port, path: url, headers: { "x-undivided-token": srv.token } }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (d) => {
        text += d;
        for (let i; (i = text.indexOf("\n\n")) >= 0; text = text.slice(i + 2)) {
          const f = Object.fromEntries(text.slice(0, i).split("\n").map((l) => [l.slice(0, l.indexOf(":")), l.slice(l.indexOf(":") + 2)]));
          if (f.event) frames.push({ ...f, data: JSON.parse(f.data) });
        }
      });
      res.on("error", () => {});
    });
    req.on("error", () => {});
    req.end();
    t.after(() => req.destroy());
    return frames;
  };
  return { home, srv, ask, stream };
}

test("the server: lines are read and written with the token, from the page's own origin, and nowhere else", async (t) => {
  const { home, srv, ask } = await served(t);
  assert.deepEqual((await ask("GET", "/api/lines")).json, { projects: {}, sessions: {} });
  const body = { cwd: "/work/a", next: "Read the test first" };
  const origin = `http://127.0.0.1:${srv.port}`;
  const json = { "content-type": "application/json" };
  for (const [what, method, more] of [
    ["no token", "GET", { bare: true }], ["a wrong token", "GET", { headers: { "x-undivided-token": "x" } }],
    ["no token", "PUT", { body, bare: true, headers: { ...json, origin } }], ["no origin", "PUT", { body, bare: true, headers: { ...json, "x-undivided-token": srv.token } }],
    ["another origin", "PUT", { body, headers: { origin: "https://evil.example" } }], ["another host", "PUT", { body, headers: { host: "evil.example" } }],
  ]) assert.equal((await ask(method, "/api/lines", more)).status, 403, `${method}: ${what}`);
  assert.ok(!fs.existsSync(linesPath(home)), "and nothing was kept");

  const put = await ask("PUT", "/api/lines", { body });
  assert.equal(put.status, 200);
  assert.equal(put.json.projects["/work/a"].next.text, "Read the test first");
  assert.ok(Math.abs(put.json.projects["/work/a"].next.at - Date.now()) < 5000);
  assert.deepEqual((await ask("GET", "/api/lines")).json, put.json);
  assert.ok(fs.existsSync(linesPath(home)));

  for (const bad of [{ cwd: "/a", next: "x".repeat(281) }, {}, "[]", "{", "null"]) {
    const r = await ask("PUT", "/api/lines", { body: bad });
    assert.equal(r.status, 400, JSON.stringify(bad).slice(0, 30));
    assert.equal(typeof r.json.error, "string");
  }
  assert.equal((await ask("PUT", "/api/lines", { body: { cwd: "/a", next: "x".repeat(40_000) } })).status, 413);
  assert.equal((await ask("PUT", "/api/sessions", { body: {} })).status, 405, "no other route takes a PUT");
  assert.equal((await ask("DELETE", "/api/lines")).status, 405);
  fs.writeFileSync(linesPath(home), "{");
  assert.equal((await ask("GET", "/api/lines")).status, 502);
});

test("the server: on the network, lines need the sign-in like everything else", async (t) => {
  const root = tempRoot(t);
  const { ask, srv } = await served(t, { noAuth: false, login: true, host: "0.0.0.0", loginOptions: { file: () => path.join(root, "auth.json") } });
  assert.equal((await ask("GET", "/api/lines")).status, 401);
  assert.equal((await ask("PUT", "/api/lines", { body: { cwd: "/a", next: "x" }, headers: { origin: `http://127.0.0.1:${srv.port}` } })).status, 401);
});

test("the server: a line goes to the other open pages, and never to the agent or into the project", async (t) => {
  const { ask, stream, srv } = await served(t);
  const cwd = tempRoot(t);
  const { id } = (await ask("POST", "/api/sessions", { body: { cwd } })).json;
  const live = srv.service.get(id);
  const events = [];
  live.subscribe({ onEvent: (e) => events.push(e) });
  const frames = [stream(`/api/sessions/${id}/stream`), stream(`/api/sessions/${id}/stream`)];
  await waitFor(() => frames.every((f) => f.some((x) => x.event === "state")));
  const before = JSON.stringify(live.state);
  const { json } = await ask("PUT", "/api/lines", { body: { cwd, next: "Only for me" } });
  await waitFor(() => frames.every((f) => f.some((x) => x.event === "lines")));
  for (const f of frames) {
    const got = f.find((x) => x.event === "lines");
    assert.deepEqual(got.data, json);
    assert.equal(got.id, undefined, "it is not one of the session's events, so it has no place in their count");
  }
  assert.equal(JSON.stringify(live.state), before);
  assert.deepEqual(events, []);
  assert.deepEqual(fs.readdirSync(cwd), []);
});

test("GET and PUT /api/lines: with the made-up agent, its own file", async (t) => {
  const home = tempRoot(t);
  const srv = await startSessionServer({ adapter: createFake({ delayMs: 5 }), port: 0, home, noAuth: true, fake: true });
  t.after(() => srv.close());
  const r = await fetch(`http://127.0.0.1:${srv.port}/api/lines`, { method: "PUT", headers: { "x-undivided-token": srv.token, origin: `http://127.0.0.1:${srv.port}`, "content-type": "application/json" }, body: JSON.stringify({ cwd: "/work/a", next: "only trying" }) });
  assert.equal(r.status, 200);
  assert.ok(fs.existsSync(linesPath(home, true)));
  assert.ok(!fs.existsSync(linesPath(home)));
});
