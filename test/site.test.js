// "Try it in the browser" (tools/build-site.js and site/): the folder it writes, and the made-up server that runs in the page.
//
//   W1  web/ and src/ are the repository's own files, byte for byte, but for the differences tools/build-site.js names
//   W2  the page asks for nothing outside its folder, and its rules (CSP) let it connect to nothing
//   W3  every address of /api/ that web/store.js calls is answered in the page
//   W4  the demo does what it says: an answer changes the files, a command and a key are refused in words, nothing else can be asked for
//   W5  what stands in for Node's modules gives what Node's own give
//   W6  the command line: a folder with something else in it is left alone
//
// W3 and W4 run the built folder in a thread that has none of Node's globals the browser lacks, with timers that are numbers, as there. How it
// looks, and that a browser holds it to its rules, is tried by hand: serve the folder and open it.
import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import { tempRoot } from "./helpers.js";
import { CHANGES, CSP, build, repository } from "../tools/build-site.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const own = (name) => fs.readFileSync(path.join(ROOT, name));
const under = (dir) => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.relative(dir, path.join(e.parentPath ?? e.path, e.name)).split(path.sep).join("/")).sort();

function built(t) {
  const dir = path.join(tempRoot(t), "some", "folder");
  build(dir);
  return { dir, names: under(dir), text: (name) => fs.readFileSync(path.join(dir, name), "utf8") };
}

/** Runs `body` (the text of an async function of `demo`, `say`) on the built server, in a thread that is as bare as a browser. */
function inPage(t, dir, body) {
  const driver = path.join(tempRoot(t), "driver.mjs");
  fs.writeFileSync(driver, `
import { parentPort } from "node:worker_threads";
const { setTimeout: begin, clearTimeout: end, setInterval: repeat, clearInterval: cease } = globalThis;
const timers = new Map();
let last = 0;
const numbered = (make) => (fn, ms, ...args) => (timers.set(++last, make(fn, ms, ...args)), last);
globalThis.setTimeout = numbered(begin);
globalThis.setInterval = numbered(repeat);
globalThis.clearTimeout = (n) => end(timers.get(n));
globalThis.clearInterval = (n) => cease(timers.get(n));
new Response(new Headers().get("x")); // Node reads these from its own files at the first use, and needs its globals for that
for (const name of ["Buffer", "process", "setImmediate", "clearImmediate", "global"]) delete globalThis[name];
const { startDemoServer } = await import(${JSON.stringify(pathToFileURL(path.join(dir, "site/server.js")).href)});
const demo = startDemoServer();
const post = (path, body, method = "POST") => demo.fetch(path, { method, headers: { "Content-Type": "application/json", "X-Undivided-Token": "demo" }, body: JSON.stringify(body) });
const get = (path) => demo.fetch(path, { headers: { "X-Undivided-Token": "demo" } });
const until = async (what, ask) => {
  for (let i = 0; i < 400; i++) {
    const got = await ask();
    if (got) return got;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("it never came: " + what);
};
const live = (name) => until(name, async () => (await (await get("/api/sessions")).json()).find((s) => s.cwd.endsWith("/" + name)));
/** The first state an open session's stream gives, as the page's EventSource hands it on. */
const stateOf = (id) => new Promise((resolve) => {
  const source = new demo.EventSource("/api/sessions/" + id + "/stream");
  source.addEventListener("state", (e) => (source.close(), resolve(JSON.parse(e.data))));
});
try {
  parentPort.postMessage({ ok: await (async () => { ${body} })() });
} catch (e) {
  parentPort.postMessage({ error: String(e?.stack ?? e) });
}
`);
  return new Promise((resolve, reject) => {
    const worker = new Worker(driver);
    t.after(() => worker.terminate());
    worker.once("error", reject);
    worker.once("exit", () => reject(new Error("the thread ended without an answer")));
    worker.once("message", (m) => (m.error ? reject(new Error(m.error)) : resolve(m.ok)));
  });
}

test("W1 web/ is the repository's own, byte for byte, but for the addresses named in CHANGES", (t) => {
  const site = built(t);
  const web = under(path.join(ROOT, "web")).filter((n) => !n.split("/").some((p) => p.startsWith(".")));
  assert.deepEqual(site.names.filter((n) => n.startsWith("web/")), web.map((n) => `web/${n}`).filter((n) => n !== "web/mindfulness/index.html"));
  let differ = 0;
  for (const name of site.names.filter((n) => n.startsWith("web/"))) {
    const is = fs.readFileSync(path.join(site.dir, name));
    if (is.equals(own(name))) continue;
    differ++;
    assert.match(name, /\.(js|css)$/, `${name} is copied as it is`);
    const [before, after] = [own(name).toString("utf8").split("\n"), is.toString("utf8").split("\n")];
    assert.equal(after.length, before.length, name);
    // Every line that differs is an address made to begin where the page is: with that taken away the two are the same.
    const plain = (l) => l.replace(/(["'`(])(?:\.\/|\/)(?=\?|["'`])/g, "$1").replace(/(["'`(])\/?web\//g, "$1web/");
    before.forEach((line, i) => assert.equal(plain(after[i]), plain(line), `${name}:${i + 1}`));
  }
  assert.ok(differ > 0 && differ < 20, `${differ} files differ`);
  assert.equal(CHANGES.length, 3);
});

test("W1 src/ is the repository's own, but for the names of Node's modules, and nothing of Node is left", (t) => {
  const site = built(t);
  const src = site.names.filter((n) => n.startsWith("src/"));
  assert.ok(src.includes("src/session/server.js") && src.includes("src/adapter/demo.js") && src.includes("src/session/state.js"));
  for (const name of src) {
    const back = site.text(name).replace(/"(?:\.\.?\/)+site\/node\/([a-z_-]+)\.js"/g, (_, m) => `"node:${m.replace("fs-promises", "fs/promises")}"`);
    assert.equal(back, own(name).toString("utf8"), name);
  }
  for (const name of site.names.filter((n) => n.startsWith("site/"))) assert.ok(fs.readFileSync(path.join(site.dir, name)).equals(own(name)), name);
  // Every module a module names is there.
  for (const name of site.names.filter((n) => n.endsWith(".js"))) {
    for (const [, to] of site.text(name).matchAll(/^(?:import\s+|(?:import|export)\b[^"'`;=(]*?\bfrom\s+)"([^"]+)"/gm)) {
      assert.match(to, /^\.\.?\//, `${name} imports ${to}`);
      assert.ok(site.names.includes(path.posix.join(path.posix.dirname(name), to)), `${name} imports ${to}`);
    }
  }
});

test("W2 the page asks for nothing outside its folder", (t) => {
  const site = built(t);
  const whole = site.text("index.html");
  const [mark, ...more] = whole.match(/<link rel="icon"[^>]*>/g);
  assert.deepEqual(more, [], "one mark, the app's own");
  assert.match(mark, /href="data:image\/svg\+xml,%3Csvg xmlns='http:\/\/www\.w3\.org\/2000\/svg'/, "it is in the page, and is fetched from nowhere");
  assert.doesNotMatch(mark.replace("http://www.w3.org/2000/svg", ""), /https?:|script|href='(?!#)|\son\w+=/);
  const html = whole.replace(mark, "");
  const loaded = [...html.matchAll(/<(?:script|link|img)\b[^>]*?\b(?:src|href)="([^"]*)"/g)].map((m) => m[1]);
  assert.ok(loaded.length > 5);
  for (const address of loaded) assert.ok(site.names.includes(address), `${address} is in the folder`);
  assert.ok(html.indexOf('src="site/start.js"') > 0 && html.indexOf('src="site/start.js"') < html.indexOf('src="web/mindfulness/main.js"'), "the stand-in is in place first");
  assert.ok(html.indexOf("Content-Security-Policy") < html.indexOf("<link") && html.indexOf("Content-Security-Policy") < html.indexOf("<script"), "the rules come before what they are for");
  assert.ok(html.includes(`content="${CSP}"`));
  assert.match(CSP, /default-src 'none'/);
  assert.match(CSP, /connect-src 'none'/);
  assert.doesNotMatch(CSP, /unsafe|https?:|\*/);
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)|\son\w+="|\sstyle="|undivided-fake/);
  assert.equal(repository(), "https://github.com/conradmr94/undivided");
  assert.deepEqual([...html.matchAll(/https?:\/\/[^"\s<]+/g)].map((m) => m[0]), [repository()]);
  for (const name of site.names.filter((n) => n.endsWith(".css"))) {
    const css = site.text(name).replace(/\/\*[\s\S]*?\*\//g, "");
    assert.doesNotMatch(css, /https?:|@import/, name);
    for (const [, to] of css.matchAll(/url\(\s*["']?([^"')]+)/g)) if (!to.startsWith("data:") && !to.startsWith("#")) assert.ok(site.names.includes(path.posix.join(path.posix.dirname(name), to)), `${name}: ${to}`);
  }
  assert.ok(site.names.includes("LICENSE") && site.names.includes(".nojekyll"));
});

test("W3 every address the page calls is answered in the page", async (t) => {
  const site = built(t);
  const store = own("web/store.js").toString("utf8").replace(/^\s*(\/\/|\*).*$/gm, "");
  const templates = new Set([...store.matchAll(/["'`](\/api\/(?:\$\{[^}]*\}|[^"'`?$])*)/g)].map((m) => m[1]));
  for (const [, act] of store.matchAll(/onSession\("([a-z-]+)"/g)) templates.add(`/api/sessions/\${enc(meta.handle)}/${act}`);
  // the panels' addresses begin with the open session's or the past one's own (changesBase() in store.js), which is no address by itself for an open session
  for (const [, act] of store.matchAll(/`\$\{\w+(?:\(\))?\}\/((?:tree|file|changes)[a-z/]*)/g)) for (const of of ["sessions/${enc(meta.handle)}", "past/${enc(meta.reading)}"]) templates.add(`/api/${of}/${act}`);
  assert.ok(templates.size > 25, `${templates.size} addresses`);
  const list = [...templates].filter((x) => !x.includes("${action}") && x !== "/api/sessions/${enc(meta.handle)}").map((x) => x.replace(/\$\{act\}/, "").replace(/\$\{connection \?.*$/, ""));
  const answers = await inPage(t, site.dir, `
    const id = (await live("harbor-map")).id;
    const past = (await (await get("/api/past")).json());
    const pastId = (past.sessions ?? past)[0].sessionId;
    const out = {};
    // what closes the session comes last
    for (const template of ${JSON.stringify(list)}.sort((a, b) => a.endsWith("/close") - b.endsWith("/close"))) {
      const path = template.replace(/^(\\/api\\/sessions\\/)\\$\\{[^}]*\\}/, "$1" + id).replace(/^(\\/api\\/past\\/)\\$\\{[^}]*\\}/, "$1" + pastId).replace(/\\/shell\\/\\$\\{[^}]*\\}/, "/shell/none");
      const said = [];
      for (const ask of [() => get(path), () => post(path, {}), () => post(path, {}, "PUT")]) {
        const res = await ask();
        const stream = (res.headers.get("content-type") ?? "").startsWith("text/event-stream");
        said.push([res.status, stream ? "" : (await res.json()).error ?? ""]);
        if (stream) await res.body.cancel();
      }
      out[path] = said;
    }
    return out;
  `);
  assert.ok(Object.keys(answers).length > 25);
  for (const [address, said] of Object.entries(answers)) {
    assert.doesNotMatch(address, /\$/, `${address}: this test does not know what to put in it`);
    assert.ok(said.some(([status, error]) => status < 500 && status !== 405 && error !== "not found"), `${address} is answered: ${JSON.stringify(said)}`);
    assert.ok(said.every(([status]) => status !== 500), `${address}: ${JSON.stringify(said)}`);
  }
});

test("W4 allowing an edit changes the file, and the changes show it", async (t) => {
  const site = built(t);
  const r = await inPage(t, site.dir, `
    const { id } = await live("harbor-map");
    const request = await until("the question", async () => { const s = await stateOf(id); return (s.state ?? s).request ?? (s.state ?? s).requests?.[0]; });
    const changes = async () => (await get("/api/sessions/" + id + "/changes")).json();
    const before = await changes();
    const answered = await post("/api/sessions/" + id + "/answer", { requestId: request.requestId ?? request.id, answer: { allow: true } });
    const after = await until("the change", async () => { const c = await changes(); return c.files.length ? c : null; });
    const file = await (await get("/api/sessions/" + id + "/changes/file?path=" + encodeURIComponent(after.files[0].path))).json();
    const none = await get("/api/sessions/" + id + "/changes/file?path=../../x");
    const read = await (await get("/api/sessions/" + id + "/file?path=" + encodeURIComponent(after.files[0].path))).json();
    return { before, answered: answered.status, after, file, none: none.status, read };
  `);
  assert.deepEqual(r.before.files, []);
  assert.equal(r.answered, 200);
  assert.deepEqual(r.after.files, [{ path: "src/tide/slack.ts", status: "modified", added: 6, removed: 5 }]);
  assert.match(r.file.diff, /^@@ -\d+,\d+ \+\d+,\d+ @@/);
  assert.match(r.file.diff, /^\+.*station\.zone/m);
  assert.match(r.read.text, /station\.zone/, "the Files panel reads the same file");
  assert.equal(r.none, 404);
});

test("W4 a command, a key and another address are refused, and a new session answers", async (t) => {
  const site = built(t);
  const r = await inPage(t, site.dir, `
    const { id } = await live("harbor-map");
    const run = await (await post("/api/sessions/" + id + "/shell", { command: "ls" })).json();
    const out = await get("/api/sessions/" + id + "/shell/" + run.runId + "/stream");
    const connections = await (await get("/api/connections")).json();
    const key = await post("/api/connections", { name: "made-up", kind: "anthropic", key: "made-up-key" });
    const foreign = [];
    for (const address of ["https://example.com/api/sessions", "/web/store.js", "//example.com/api/"]) foreign.push(await demo.fetch(address).then(() => "answered", (e) => e.message));
    const wrong = await demo.fetch("/api/past", { headers: { "X-Undivided-Token": "another" } });
    const folder = (await live("trail-notes").catch(() => null))?.cwd ?? "/home/you/projects/trail-notes";
    const made = await (await post("/api/sessions", { cwd: folder, prompt: "Look at the path" })).json();
    const known = [demo.knows(made.id), demo.knows("another")];
    return { runId: run.runId, out: [out.status, (await out.json()).error], canChange: connections.canChange, key: [key.status, (await key.json()).error], foreign, wrong: wrong.status, made, known };
  `);
  assert.equal(typeof r.runId, "string");
  assert.equal(r.out[0], 409);
  assert.match(r.out[1], /No command can run here/);
  assert.equal(r.canChange, false);
  assert.equal(r.key[0], 403);
  assert.match(r.key[1], /do not type a key/);
  assert.deepEqual(r.foreign, Array(3).fill("The demo sends nothing anywhere."));
  assert.equal(r.wrong, 403);
  assert.equal(typeof r.made.id, "string");
  assert.deepEqual(r.known, [true, false]);
});

test("W5 the stand-ins give what Node's own give", async () => {
  const [{ default: standIn }, { default: paths }, { Bytes }, { unified }] = await Promise.all(["node/crypto.js", "node/path.js", "node/globals.js", "made-up.js"].map((n) => import(pathToFileURL(path.join(ROOT, "site", n)).href)));
  for (const algorithm of ["sha1", "sha256"]) {
    for (const size of [0, 1, 55, 56, 63, 64, 65, 1000]) {
      const text = "å".repeat(size);
      assert.equal(standIn.createHash(algorithm).update(text).digest("hex"), crypto.createHash(algorithm).update(text).digest("hex"), `${algorithm} of ${size}`);
    }
  }
  assert.match(standIn.randomUUID(), /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  for (const p of ["/a/b.txt", "/a/../b//c/", "a/./b", "/", ".", "", "/a/.env", "x.tar.gz", "../a"]) {
    for (const f of ["dirname", "basename", "extname", "normalize", "isAbsolute", "parse"]) assert.deepEqual(paths[f](p), path.posix[f](p), `${f}(${JSON.stringify(p)})`);
    assert.equal(paths.relative("/a/c", paths.resolve("/a", p)), path.posix.relative("/a/c", path.posix.resolve("/a", p)), p);
    assert.equal(paths.join("/x", p, "y"), path.posix.join("/x", p, "y"), p);
  }
  for (const encoding of ["utf8", "hex", "base64", "base64url", "latin1"]) {
    const text = Buffer.from("tide é ≈ 潮?>").toString(encoding);
    assert.equal(Bytes.from(text, encoding).toString("hex"), Buffer.from(text, encoding).toString("hex"), encoding);
    assert.equal(Bytes.from(Buffer.from("tide é?>")).toString(encoding), Buffer.from("tide é?>").toString(encoding), encoding);
  }
  assert.equal(unified("a\nb\nc\n", "a\nB\nc\nd\n"), "@@ -1,3 +1,4 @@\n a\n-b\n+B\n c\n+d\n");
  assert.equal(unified("", "a\n"), "@@ -0,0 +1,1 @@\n+a\n");
});

test("W6 the command line writes the folder, and again, and leaves another folder alone", (t) => {
  const root = tempRoot(t);
  const run = (...args) => spawnSync(process.execPath, [path.join(ROOT, "tools/build-site.js"), ...args], { encoding: "utf8", cwd: root });
  assert.equal(run("out").status, 0);
  fs.writeFileSync(path.join(root, "out", "web", "old.js"), "");
  assert.equal(run("out").status, 0);
  assert.ok(!fs.existsSync(path.join(root, "out", "web", "old.js")), "what is no longer part of it is gone");
  fs.mkdirSync(path.join(root, "mine"));
  fs.writeFileSync(path.join(root, "mine", "letter.txt"), "mine");
  const refused = run("mine");
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /something else in it/);
  assert.deepEqual(fs.readdirSync(path.join(root, "mine")), ["letter.txt"]);
  assert.equal(run().status, 1);
});
