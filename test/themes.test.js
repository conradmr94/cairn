// PLAN-2026-12-08-2, E3: more than one theme.
//
//   T6  the server serves the themes it knows (GET /t/<name>/, and which theme `/` shows)
//   T7  a theme reaches only the store and the kit: what it imports, and no network call of its own
//   T8  every theme: the answer rules hold. The whole set of answer-safety cases, run against each page in PAGES below.
//       A theme joins by one line there.
//
// T8 builds each page as the browser does, on the page stand-in (test/fake-dom.js), over the real store, fed by a stand-in server
// (fetch and EventSource) and a clock that moves only when told. An answer is what the stand-in server is POSTed.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { inspect } from "node:util";
import { loadPage, FakeElement } from "./fake-dom.js";
import { initialState } from "../src/session/state.js";
import { createAdapter } from "../src/adapter/fake.js";
import { startSessionServer, THEMES } from "../src/session/server.js";
import { waitFor } from "./helpers.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WEB = path.join(ROOT, "web");
const KIT = path.join(WEB, "kit");
const BIN = path.join(ROOT, "cairn-next.js");
// Each run serves from its own process (--foreground), as these tests were written for, and notes its process in a folder of its own, not in the real home.
const STATE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "cairn-test-run-"));
process.on("exit", () => fs.rmSync(STATE_DIR, { recursive: true, force: true }));
const themeFolders = () => fs.readdirSync(WEB, { withFileTypes: true }).filter((d) => d.isDirectory() && d.name !== "kit").map((d) => d.name).sort();

// ---- T6 ---------------------------------------------------------------------------------------------------------------------

function call(port, urlPath, { headers = {}, method = "GET" } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, method, path: urlPath, headers }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (d) => (body += d));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on("error", reject);
    req.end();
  });
}
const tokenOf = (html) => /<meta name="cairn-token" content="([^"]+)">/.exec(html)?.[1];

async function serve(t, extra = {}) {
  const srv = await startSessionServer({ adapter: createAdapter({ delayMs: 5 }), port: 0, host: "127.0.0.1", ...extra });
  t.after(() => srv.close());
  return srv;
}

/** A web folder of its own with a page for each of `names`, each saying which theme it is. */
function webFolder(t, names) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cairn-themes-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const name of names) {
    fs.mkdirSync(path.join(dir, name));
    fs.writeFileSync(path.join(dir, name, "index.html"), `<!doctype html>\n<html><head><meta charset="utf-8"><title>${name}</title></head><body><p>the ${name} theme</p></body></html>\n`);
  }
  return dir;
}

/** Runs the command (fake adapter, no browser). `done` resolves with the exit code. */
function run(t, args) {
  const child = spawn(process.execPath, [BIN, "--fake", "--no-open", "--foreground", ...args], { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, CAIRN_STATE_DIR: STATE_DIR } });
  const r = { out: "", err: "", code: undefined };
  child.stdout.setEncoding("utf8").on("data", (d) => (r.out += d));
  child.stderr.setEncoding("utf8").on("data", (d) => (r.err += d));
  r.done = new Promise((resolve) => child.on("close", (code) => { r.code = code; resolve(r); }));
  r.stop = async () => { child.kill("SIGTERM"); await r.done; };
  t.after(() => { if (r.code === undefined) child.kill("SIGKILL"); });
  return r;
}

test("the server serves the themes it knows", async (t) => {
  // T6.
  await t.test("the list is one list in the server, and each name on it is a folder with a page", () => {
    assert.ok(Array.isArray(THEMES) && THEMES.includes("plain"), "Plain is on the list");
    assert.deepEqual([...THEMES].sort(), themeFolders(), "every theme folder is on the list, and every name on it is a folder");
    for (const name of THEMES) {
      assert.match(name, /^[a-z][a-z0-9-]*$/, "a name is plain letters");
      assert.ok(fs.statSync(path.join(WEB, name, "index.html")).isFile(), `web/${name}/index.html`);
    }
  });

  await t.test("/t/<name>/ serves the theme's page with the token, as / does, under the same rules", async (st) => {
    const srv = await serve(st);
    const home = await call(srv.port, "/");
    for (const name of THEMES) {
      const page = await call(srv.port, `/t/${name}/`);
      assert.equal(page.status, 200, name);
      assert.match(page.headers["content-type"], /^text\/html/);
      assert.equal(tokenOf(page.body), srv.token, "it carries the launch token");
      assert.equal(page.body, fs.readFileSync(path.join(WEB, name, "index.html"), "utf8").replace(/<head[^>]*>/i, (m) => `${m}<meta name="cairn-token" content="${srv.token}">`), "web/<name>/index.html, with the token put in");
      assert.equal(page.headers["content-security-policy"], home.headers["content-security-policy"], "the same CSP as /");
      assert.equal(page.headers["x-frame-options"], "DENY");
      assert.equal(page.headers["cache-control"], "no-store");
      assert.equal(page.headers["cross-origin-resource-policy"], "same-origin");
      assert.equal(page.headers["x-content-type-options"], "nosniff");
    }
    assert.equal((await call(srv.port, "/t/plain/")).body, home.body, "with Plain the default, / and /t/plain/ are the same page");
    assert.doesNotMatch((await call(srv.port, "/t/plain/")).body, /\?token|token=/, "the token is in the page, never in a URL");

    // The rules of /: the Host, the Origin.
    const bad = (headers) => call(srv.port, "/t/plain/", { headers });
    assert.equal((await bad({ Host: "evil.example" })).status, 403, "another Host");
    assert.equal((await bad({ Host: `127.0.0.1:${srv.port + 1}` })).status, 403, "another port");
    assert.equal((await bad({ Origin: "http://evil.example" })).status, 403, "another Origin");
    assert.equal((await bad({ Origin: `http://127.0.0.1:${srv.port}` })).status, 200, "its own Origin");
    assert.equal((await bad({ Host: `localhost:${srv.port}` })).status, 200, "localhost is its own host too");
    assert.equal((await call(srv.port, "/t/plain/", { method: "POST" })).status, 403, "a POST needs the token, as everywhere");
    assert.equal((await call(srv.port, "/t/plain/", { method: "DELETE" })).status, 405);
    for (const q of ["?s=abc", "?p=abc", "?w=abc", "?s=abc&x=1"]) {
      const r = await call(srv.port, `/t/plain/${q}`);
      assert.equal(r.status, 200, q);
      assert.equal(r.body, home.body, `${q}: the same page; the address is for the page's script`);
    }
  });

  await t.test("a name not on the list is 404, and no path is built from what was asked", async (st) => {
    const srv = await serve(st);
    for (const p of ["/t/nope/", "/t/kit/", "/t/atmosphere/", "/t/Plain/", "/t/PLAIN/", "/t/plain/x", "/t/plain/index.html", "/t/plain//", "/t//", "/t/", "/t/../web/plain/", "/t/%2e%2e/", "/t/plain/%2e%2e/", "/t/plain%2f/", "/t/plain%2F..%2Fkit/", "/t/pla%69n/", "/t/.hidden/", "/t/plain%00/", "/t/constructor/", "/t/__proto__/", "/t/toString/", "/t/plain%5c/", "/t/nope/?s=1"]) {
      const r = await call(srv.port, p);
      assert.equal(r.status, 404, `${p}`);
      assert.doesNotMatch(r.body, /cairn-token/, `${p} gives no page and so no token`);
    }
    assert.equal((await call(srv.port, "/t")).status, 404);
    // No directory listing, and the pages are not served any other way as a theme.
    for (const p of ["/web/", "/web", "/web/plain/", "/web/kit/"]) assert.equal((await call(srv.port, p)).status, 404, p);
  });

  await t.test("a theme's address without its slash goes to the one with it, keeping the session's address", async (st) => {
    const srv = await serve(st);
    for (const [from, to] of [["/t/plain", "/t/plain/"], ["/t/plain?s=abc", "/t/plain/?s=abc"], ["/t/plain?p=a%20b", "/t/plain/?p=a%20b"]]) {
      const r = await call(srv.port, from);
      assert.equal(r.status, 308, from);
      assert.equal(r.headers.location, to);
      assert.doesNotMatch(r.body, /cairn-token/);
    }
    assert.equal((await call(srv.port, "/t/nope")).status, 404, "a name that is not on the list is not sent anywhere");
    assert.equal((await call(srv.port, "/t/plain", { headers: { Host: "evil.example" } })).status, 403);
  });

  await t.test("/ shows the theme the server was started with, and that one only", async (st) => {
    const dir = webFolder(st, ["plain", "calm", "hidden"]);
    const srv = await serve(st, { theme: "calm", themes: ["plain", "calm"], webDir: dir });
    const home = await call(srv.port, "/");
    assert.equal(home.status, 200);
    assert.match(home.body, /the calm theme/, "/ is the theme that was named");
    assert.equal(tokenOf(home.body), srv.token);
    assert.equal(home.body, (await call(srv.port, "/t/calm/")).body);
    assert.match((await call(srv.port, "/t/plain/")).body, /the plain theme/, "the others are one address away");
    assert.equal((await call(srv.port, "/t/hidden/")).status, 404, "a folder that is not on the list is not a theme");
    assert.equal((await call(srv.port, "/web/calm/index.html")).status, 200, "files are served as before");
    // Without a theme: Plain.
    const plain = await serve(st, { themes: ["plain", "calm"], webDir: dir });
    assert.match((await call(plain.port, "/")).body, /the plain theme/);
  });

  await t.test("a theme that is not on the list cannot be the server's own", async () => {
    for (const [theme, why] of [["nope", /nope[\s\S]*plain/], ["../kit", /not a theme/], ["constructor", /not a theme/]]) {
      let srv = null;
      try {
        srv = await startSessionServer({ adapter: createAdapter(), port: 0, host: "127.0.0.1", theme });
      } catch (e) {
        assert.match(e.message, why, theme);
        continue;
      }
      await srv.close();
      assert.fail(`the server started with the theme ${theme}`);
    }
  });

  await t.test("cairn --theme <name> starts with that theme; a name not on the list is refused in words, before anything starts", async (st) => {
    for (const name of THEMES) {
      const r = run(st, ["--port", "0", "--theme", name]);
      await waitFor(() => /http:\/\/127\.0\.0\.1:\d+\//.test(r.out), { timeoutMs: 8000 });
      const port = Number(/http:\/\/127\.0\.0\.1:(\d+)\//.exec(r.out)[1]);
      const home = await call(port, "/");
      assert.equal(home.status, 200);
      assert.equal(home.body, (await call(port, `/t/${name}/`)).body, `/ is ${name}`);
      assert.equal((await call(port, "/t/nope/")).status, 404);
      await r.stop();
    }
    const eq = run(st, ["--port", "0", `--theme=${THEMES[0]}`]);
    await waitFor(() => /http:\/\/127\.0\.0\.1:\d+\//.test(eq.out), { timeoutMs: 8000 });
    await eq.stop();

    for (const args of [["--theme", "nope"], ["--theme=nope"], ["--theme"], ["--theme", ""], ["--theme", "../kit"], ["--theme", "Plain"]]) {
      const r = run(st, ["--port", "0", ...args]);
      await r.done;
      assert.notEqual(r.code, 0, `${args.join(" ")} is refused`);
      assert.equal(r.out, "", "nothing was started");
      assert.match(r.err, /theme/i, "and it says why in words");
      if (args.join(" ").includes("nope")) assert.ok(THEMES.every((n) => r.err.includes(n)), `it lists the themes there are: ${r.err}`);
    }
    const help = run(st, ["--help"]);
    await help.done;
    assert.match(help.out, /--theme/, "the usage line has the flag");
  });
});

// ---- T7 ---------------------------------------------------------------------------------------------------------------------

const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/<!--[\s\S]*?-->/g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");

function filesOf(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? filesOf(path.join(dir, d.name)) : [path.join(dir, d.name)]));
}

/** Every module a JS file names, in any way: import, export-from, import(). */
function specifiersOf(code) {
  const out = [];
  for (const re of [/\bimport\s+(?:[\w*{}\s,$]+?\s+from\s+)?["']([^"']+)["']/g, /\bexport\s+(?:\*|\{[^}]*\})\s*(?:as\s+\w+\s*)?from\s+["']([^"']+)["']/g, /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g]) {
    for (const m of code.matchAll(re)) out.push(m[1]);
  }
  if (/\bimport\s*\(\s*[^"'\s)]/.test(code)) out.push("<computed import>");
  return out;
}

test("a theme reaches only the store and the kit", () => {
  // T7. For each theme folder: every import is the kit or the folder itself (the store reaches a theme only through the kit's entry),
  // and no file makes a network call of its own.
  const themes = themeFolders();
  assert.ok(themes.includes("plain"));
  for (const name of themes) {
    const dir = path.join(WEB, name);
    const mine = (target) => target.startsWith(dir + path.sep) || target.startsWith(KIT + path.sep);
    const files = filesOf(dir);
    assert.ok(files.some((f) => f.endsWith("index.html")), `web/${name}/index.html`);
    assert.ok(files.some((f) => f.endsWith(".js")), `web/${name} has a script`);
    for (const file of files) {
      const rel = path.relative(ROOT, file);
      const src = fs.readFileSync(file, "utf8");
      if (file.endsWith(".js")) {
        const code = strip(src);
        for (const spec of specifiersOf(code)) {
          assert.ok(spec.startsWith("./") || spec.startsWith("../"), `${rel} imports "${spec}": only the kit's files and the theme's own`);
          const target = path.resolve(path.dirname(file), spec);
          assert.ok(mine(target), `${rel} imports "${spec}", which is outside web/${name}/ and web/kit/`);
          assert.notEqual(target, path.join(WEB, "store.js"), `${rel} imports the store itself: a theme is handed the store by the kit's entry`);
        }
        for (const banned of [/\bfetch\b/, /\bEventSource\b/, /\bXMLHttpRequest\b/, /\bWebSocket\b/, /\bsendBeacon\b/, /\bnavigator\s*\.\s*serviceWorker\b/, /\bimport\s*\(\s*[^"'\s)]/, /\bimport\s*\(\s*["'](?![.]{1,2}\/)/]) {
          assert.doesNotMatch(code, banned, `${rel} must not use ${banned.source}: only the store talks to the server`);
        }
        // The answer is the kit's: a theme names neither the command nor the token.
        assert.doesNotMatch(code, /\bcommands\s*\.\s*answer\b|\bcommands\s*\[\s*["'`]answer|X-Cairn-Token|cairn-token/, `${rel} reaches for the answer or the token`);
        assert.doesNotMatch(code, /\bcreateStore\b|\bsessionActions\b/, `${rel} makes its own store or its own session actions: the kit's entry does`);
      }
      if (file.endsWith(".html")) {
        for (const m of strip(src).matchAll(/\b(?:src|href)\s*=\s*["']([^"']+)["']/g)) {
          const ref = m[1];
          if (ref.startsWith("#") || ref.startsWith("?") || ref === "/" || ref.startsWith("/?") || ref.startsWith("/t/")) continue; // a link to a page of cairn's
          assert.ok(!/^[a-z][a-z0-9+.-]*:/i.test(ref) && !ref.startsWith("//"), `${rel} references ${ref}: no remote assets`);
          const target = ref.startsWith("/") ? path.join(ROOT, ref.split(/[?#]/)[0]) : path.resolve(path.dirname(file), ref.split(/[?#]/)[0]);
          assert.ok(mine(target), `${rel} references ${ref}, which is outside web/${name}/ and web/kit/`);
        }
        assert.doesNotMatch(strip(src), /<script(?![^>]*\bsrc=)[^>]*>\s*\S/i, `${rel} has an inline script`);
      }
      if (file.endsWith(".css")) assert.ok(!/https?:\/\/|@import|url\(\s*["']?(?!data:)/i.test(src), `${rel} loads nothing remote or imported`);
    }
  }
  // The kit's entry is the one place a theme gets the store from, and it hands on the theme's store: never the store.
  const start = strip(fs.readFileSync(path.join(KIT, "start.js"), "utf8"));
  assert.match(start, /from\s+["']\.\.\/store\.js["']/, "web/kit/start.js makes the store");
  assert.match(start, /forTheme\(/, "and hands on forTheme(store)");
  assert.doesNotMatch(start, /\bcommands\s*\.\s*answer\b/, "and does not answer by itself");
  // Only the kit's session actions give an answer to the store, whoever the theme is.
  const hits = [];
  for (const file of [...filesOf(KIT), ...themes.flatMap((n) => filesOf(path.join(WEB, n)))].filter((f) => f.endsWith(".js"))) {
    if (/\bcommands\s*\.\s*answer\s*\(|\bcommands\s*\[\s*["'`]answer/.test(strip(fs.readFileSync(file, "utf8")))) hits.push(path.relative(WEB, file));
  }
  assert.deepEqual(hits, [path.join("kit", "actions.js")], "one path to the store's answer, in the kit");
});

// ---- T8 ---------------------------------------------------------------------------------------------------------------------

// The conversation's steps and the acts use four DOM calls the page stand-in does not have; they are added here, for this file only,
// as a browser has them (as test/plain-snapshot.test.js does).
for (const [name, desc] of Object.entries({
  firstElementChild: { get() { return this.children[0] ?? null; } },
  lastElementChild: { get() { return this.children.at(-1) ?? null; } },
  getClientRects: { value() { return this.checkVisibility() && this.isConnected ? [this.getBoundingClientRect()] : []; } },
  replaceWith: { value(node) { const parent = this.parentNode; if (parent && node !== this) { parent.insertBefore(node, this); parent._drop(this); } } },
})) if (!(name in FakeElement.prototype)) Object.defineProperty(FakeElement.prototype, name, { configurable: true, ...desc });

const T0 = Date.UTC(2026, 10, 30, 12, 0, 0);
const TOKEN = "themes-test-token";
const LIVE_ID = "LA";
const PAST_ID = "dddddddd-0000-4000-8000-000000000001";
const settle = async (n = 6) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r));
};
const same = (a, b, msg = "") => assert.ok(a === b, `${msg} (got ${inspect(a)}, wanted ${inspect(b)})`);
let built = 0;

const request = (extra = {}) => ({ requestId: "q1", type: "tool", tool: "Bash", input: { command: "ls" }, title: null, description: null, suggestions: [], questions: null, plan: null, agentId: null, ts: null, ...extra });
const QUESTION = request({ requestId: "q2", type: "question", tool: null, input: null, questions: [{ question: "Which?", header: "Pick", multiSelect: false, options: [{ label: "A", description: "" }, { label: "B", description: "" }] }] });
const PLAN = request({ requestId: "q3", type: "plan", tool: null, input: null, plan: "1. do it" });
const OTHER = request({ requestId: "q4", type: "elicitation" });
const liveRow = (id, cwd) => ({ id, sessionId: null, title: `live in ${cwd.split("/").pop()}`, cwd, phase: "working", mode: "default", model: "haiku", effort: null, waiting: 0, ended: false });
const SESSIONS = [liveRow(LIVE_ID, "/work/alpha"), liveRow("LB", "/work/beta")];
const PAST = [{ sessionId: PAST_ID, cwd: "/work/alpha", title: "an old one", updatedAt: new Date(T0 - 3600_000).toISOString(), startedIn: null, liveId: null, heldElsewhere: false }];
const stateOf = (requests, extra = {}) => ({ ...initialState({ id: "scripted-1", cwd: "/work/alpha", mode: "default", model: "haiku" }), phase: requests.length ? "waiting" : "working", requests, ...extra });

/**
 * The page and the stand-in server around it. `html` is the theme's page; `script(world)` is what the theme's own script does once
 * the globals are in place (Plain: import main.js; the small page: call the kit's entry). Everything the page asks of the server is
 * answered here; what it POSTs is recorded.
 */
let worldNow = null; // one page is installed at a time: a second one in a test takes the first one's place
async function world(t, { html, script }) {
  worldNow?.();
  t.mock.timers.reset();
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: T0 });
  const page = loadPage(html);
  const doc = page.document;
  const meta = doc.createElement("meta");
  meta.setAttribute("name", "cairn-token");
  meta.setAttribute("content", TOKEN);
  doc.head.append(meta);
  page.install();
  page.setNarrow(false);

  const caps = await createAdapter().capabilities();
  const posts = [];
  const sources = [];
  const json = (status, body) => ({ ok: status < 400, status, json: async () => structuredClone(body) });
  let past = stateOf([]);
  let preview = { files: [], added: 0, removed: 0, conversation: true };
  const looks = []; // the dry runs of a rewind the page has asked for
  const fetchFn = async (url, init = {}) => {
    const u = String(url);
    if (init.method === "POST") {
      posts.push({ url: u, body: init.body === undefined ? null : JSON.parse(init.body), headers: init.headers ?? {} });
      return json(200, {});
    }
    if (/^\/api\/sessions\/[^/]+\/rewind\?to=/.test(u)) { looks.push(u); return json(200, preview); }
    if (u === "/api/sessions") return json(200, SESSIONS);
    if (u.startsWith("/api/past/")) return json(200, past);
    if (u.startsWith("/api/past")) return json(200, PAST);
    if (u === "/api/capabilities") return json(200, caps);
    if (/^\/api\/sessions\/[^/]+\/commands$/.test(u)) return json(200, { commands: caps.commands });
    return json(404, { error: "not here" });
  };
  class Source {
    constructor(url) {
      this.url = url;
      this.on = {};
      sources.push(this);
      setImmediate(() => this.emit("state", stateOf([])));
    }
    addEventListener(type, fn) { (this.on[type] ??= []).push(fn); }
    close() {}
    emit(type, data) {
      for (const fn of this.on[type] ?? []) fn({ data: JSON.stringify(data), lastEventId: "0" });
    }
  }
  const win = { _l: {}, addEventListener(type, fn) { (this._l[type] ??= []).push(fn); }, removeEventListener() {} };
  const loc = { search: "", pathname: "/" };
  const go = (_s, _t, href) => { loc.search = new URL(href, "http://cairn.test/").search; };
  const saved = new Map();
  const put = (k, v) => {
    saved.set(k, Object.getOwnPropertyDescriptor(globalThis, k));
    Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  };
  put("window", win);
  put("location", loc);
  put("history", { pushState: go, replaceState: go });
  put("fetch", fetchFn);
  put("EventSource", Source);
  put("performance", { now: () => Date.now() - T0 + 1000 });
  const done = () => {
    if (worldNow !== done) return;
    worldNow = null;
    for (const [k, d] of saved) {
      if (d) Object.defineProperty(globalThis, k, d);
      else delete globalThis[k];
    }
    page.uninstall();
  };
  worldNow = done;
  t.after(done);

  const w = {
    page, doc, posts, sources, loc, win, looks,
    setPreview: (next) => { preview = next; },
    $: (id) => doc.getElementById(id),
    setPast: (state) => { past = state; },
    async clock(ms) {
      t.mock.timers.tick(ms);
      await settle();
    },
    /** A key where the cursor is (or on `target`), as a browser sends it. Returns whether the page took it (preventDefault). */
    async press(key, mods = {}, target = doc.activeElement ?? doc.body) {
      const e = { type: "keydown", bubbles: true, key, code: "", ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, repeat: false, isComposing: false, target, ...mods };
      target.dispatchEvent(e);
      await settle();
      return e.defaultPrevented === true;
    },
    /** What the page has sent as answers: [[requestId, answer]]. */
    answers: () => posts.filter((p) => /\/answer$/.test(p.url)).map((p) => [p.body.requestId, p.body.answer]),
    /** The open live session's state is replaced: these requests wait (none: it is working). */
    async show(requests, extra = {}) {
      sources.at(-1).emit("state", stateOf(requests, extra));
      await settle();
    },
  };
  await script(w);
  await settle();
  return w;
}

/** The page's own boxes: the list of places a person types in beside the kit's message box, for each page. */
const plainPage = {
  name: "Plain (web/plain/)",
  theme: "plain", // the name on the server's list of themes (THEMES) this page is
  async build(t) {
    const html = fs.readFileSync(path.join(WEB, "plain", "index.html"), "utf8");
    const w = await world(t, {
      html,
      script: async (x) => {
        x.loc.search = `?s=${LIVE_ID}`;
        await import(`${pathToFileURL(path.join(WEB, "plain", "main.js")).href}?themes=${++built}`);
      },
    });
    // The page's own first focus moves (into the list, then the message box) have been made: move the clock past their 2 seconds.
    await w.show([]);
    await w.clock(2500);
    return {
      ...w,
      /** [name, find]: places a person types in or works in that are the theme's own, not the kit's. */
      places: [["the filter", () => w.$("filter")], ["the folder box", () => w.$("cwd")], ["the list's refresh", () => w.$("refresh")], ["a row", () => w.$("sidebar").querySelector("a.open")]],
      /** The page's own boxes (a text box or area): each is a typing place without being named to the kit. */
      boxes: [["the filter", () => w.$("filter")], ["the folder box", () => w.$("cwd")]],
      /** The page's own controls to press with the cursor in them. */
      controls: () => [...w.$("sidebar").querySelectorAll("a, button")],
      async showPast(requests) {
        w.setPast(stateOf(requests, { id: PAST_ID }));
        w.loc.search = `?p=${PAST_ID}`;
        for (const fn of w.win._l.popstate ?? []) fn({});
        await settle();
        await w.clock(100);
      },
    };
  },
};

const smallPage = {
  name: "a small page built from the kit's entry, with a textarea of its own",
  theme: null, // not one of cairn's themes: it is the kit's entry used alone
  async build(t) {
    const html = '<!doctype html><html><head><title>small</title></head><body><main id="theme"></main><label>Notes <textarea id="notes"></textarea></label></body></html>';
    let kit = null;
    const w = await world(t, {
      html,
      script: async (x) => {
        const { startKit } = await import(pathToFileURL(path.join(KIT, "start.js")).href);
        kit = startKit(x.doc, { place: (parts) => x.$("theme").append(...Object.values(parts)) });
        const store = kit.store;
        const view = kit.sessionView({ files: async () => ({ ok: true, files: [] }), loadCommands: () => store.meta.loadCommands(), refreshSessions: () => store.meta.refreshSessions(), dismissError: () => store.meta.clearError(), dismissNotice: () => store.meta.clearNotice(), navigate: () => {}, rewindPreview: (id) => store.commands.rewindPreview(id), rewind: (o) => store.commands.rewind(o) });
        store.subscribe((state) => view.update(state, store.meta.get()));
        store.meta.subscribe((m) => view.update(store.getState(), m));
        kit.wire(view);
        store.meta.refreshSessions();
        store.meta.loadCapabilities();
        store.meta.attach(LIVE_ID);
      },
    });
    await w.show([]);
    await w.clock(2500);
    return {
      ...w,
      places: [["the notes box", () => w.$("notes")]],
      boxes: [["the notes box", () => w.$("notes")]],
      controls: () => [],
      async showPast(requests) {
        w.setPast(stateOf(requests, { id: PAST_ID }));
        kit.store.meta.readPast(PAST_ID);
        await settle();
        await w.clock(100);
      },
    };
  },
};

const mindfulnessPage = {
  name: "Mindfulness (web/mindfulness/)",
  theme: "mindfulness",
  async build(t) {
    const html = fs.readFileSync(path.join(WEB, "mindfulness", "index.html"), "utf8");
    const w = await world(t, {
      html,
      script: async (x) => {
        x.loc.search = `?s=${LIVE_ID}`;
        await import(`${pathToFileURL(path.join(WEB, "mindfulness", "main.js")).href}?themes=${++built}`);
      },
    });
    await w.show([]);
    await w.clock(2500);
    /** The session's tucked-away controls, opened (they are one step away), and the first of the theme's own in them. */
    const inTray = () => {
      if (w.$("tray").hidden) w.$("tray-toggle").click();
      return w.$("tray-theme").querySelector("a");
    };
    return {
      ...w,
      places: [["the filter", () => w.$("filter")], ["the folder box", () => w.$("cwd")], ["a project in the overview", () => w.$("projects").querySelector("a.go")], ["the theme control among the session's controls", inTray]],
      boxes: [["the filter", () => w.$("filter")], ["the folder box", () => w.$("cwd")]],
      controls: () => [...w.$("overview").querySelectorAll("a, button"), ...w.$("orb-zone").querySelectorAll("button")],
      async showPast(requests) {
        w.setPast(stateOf(requests, { id: PAST_ID }));
        w.loc.search = `?p=${PAST_ID}`;
        for (const fn of w.win._l.popstate ?? []) fn({});
        await settle();
        await w.clock(100);
      },
    };
  },
};

// A theme joins the list by one line.
const PAGES = [plainPage, smallPage, mindfulnessPage];

/** The whole answer-safety set against one page: every case of test/kit.test.js T2, and the one with no typing option. */
async function answerRules(t, page) {
  await t.test("y allows and n denies a plain tool request, once it has been on screen for half a second", async (st) => {
    for (const [key, allow] of [["y", true], ["n", false], ["Y", true]]) {
      const p = await page.build(st);
      await p.show([request()]);
      p.$("log").focus();
      await p.press(key);
      assert.deepEqual(p.answers(), [], `${key} at once answers nothing: the request has only just appeared`);
      await p.clock(499);
      await p.press(key);
      assert.deepEqual(p.answers(), [], `${key} at 499 ms answers nothing`);
      await p.clock(2);
      assert.equal(await p.press(key), true, "the page takes the key");
      assert.deepEqual(p.answers(), [["q1", { allow }]], `${key} answers`);
      await p.press(key);
      await p.press(key === "y" ? "n" : "y");
      assert.equal(p.answers().length, 1, "one answer only, whatever is pressed after");
      assert.ok(p.posts.every((x) => x.headers["X-Cairn-Token"] === TOKEN || !/\/answer$/.test(x.url)), "the answer goes with the store's token");
    }
  });

  await t.test("the Allow and Deny buttons answer, through the kit, after half a second and once", async (st) => {
    for (const [label, allow] of [["Allow", true], ["Deny", false]]) {
      const p = await page.build(st);
      await p.show([request()]);
      const button = () => p.$("request").querySelectorAll("button").find((b) => b.textContent.startsWith(label));
      assert.ok(button(), `${label} is on the request`);
      assert.ok(button().disabled, `${label} cannot be pressed at once`);
      button().click();
      assert.deepEqual(p.answers(), [], "a press at once answers nothing");
      await p.clock(600);
      assert.ok(!button().disabled, `${label} can be pressed now`);
      button().click();
      await settle();
      assert.deepEqual(p.answers(), [["q1", { allow }]], `${label} answers`);
      button().click();
      await settle();
      assert.equal(p.answers().length, 1, "once");
    }
  });

  await t.test("y and n never answer a question, a plan, or a request of a kind the client does not know", async (st) => {
    for (const r of [QUESTION, PLAN, OTHER]) {
      const p = await page.build(st);
      await p.show([r]);
      p.$("log").focus();
      await p.clock(3000);
      for (const k of ["y", "n", "Enter"]) await p.press(k);
      assert.deepEqual(p.answers(), [], `${r.type}: nothing answered`);
    }
  });

  await t.test("y and n answer nothing with a modifier, held down, or mid-composition", async (st) => {
    const p = await page.build(st);
    await p.show([request()]);
    p.$("log").focus();
    await p.clock(3000);
    for (const mods of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }, { shiftKey: true }, { repeat: true }, { isComposing: true }]) {
      await p.press("y", mods);
      await p.press("n", mods);
    }
    assert.deepEqual(p.answers(), []);
  });

  await t.test("Enter never answers, wherever the cursor is", async (st) => {
    const p = await page.build(st);
    await p.show([request()]);
    await p.clock(3000);
    for (const target of [p.doc.body, p.$("log"), p.$("request"), p.$("prompt")]) {
      target.focus();
      await p.press("Enter");
    }
    assert.deepEqual(p.answers(), []);
  });

  await t.test("never while typing in a field: the message box, the page's own boxes, the rename form", async (st) => {
    const p = await page.build(st);
    await p.show([request()]);
    await p.clock(3000);
    for (const find of [() => p.$("prompt"), ...p.boxes.map(([, f]) => f)]) {
      find().focus();
      await p.press("y");
      await p.press("n");
    }
    await p.show([]);
    p.$("rename").click();
    const field = p.doc.activeElement;
    assert.ok(p.$("acts").contains(field) && field.localName === "input", "the rename field has the cursor");
    await p.show([request({ requestId: "q9" })]);
    await p.clock(3000);
    await p.press("y");
    await p.press("n");
    assert.deepEqual(p.answers(), []);
  });

  await t.test("never within 2 seconds of a key in the message form; after that, y answers", async (st) => {
    const p = await page.build(st);
    await p.show([request()]);
    await p.clock(600);
    p.$("prompt").focus();
    await p.press("a");
    p.$("log").focus();
    await p.press("y");
    await p.clock(1000);
    await p.press("y");
    await p.clock(998);
    await p.press("n");
    assert.deepEqual(p.answers(), [], "within 2 s of the key in the box");
    await p.clock(2);
    await p.press("y");
    assert.deepEqual(p.answers(), [["q1", { allow: true }]]);
  });

  await t.test("never with the cursor anywhere in the message form, nor anywhere in the page's own typing places", async (st) => {
    const p = await page.build(st);
    await p.show([request()]);
    await p.clock(3000);
    const formButtons = p.$("promptform").querySelectorAll("button");
    assert.ok(formButtons.length > 0);
    for (const target of [...formButtons, ...p.controls(), ...p.places.map(([, f]) => f()).filter(Boolean)]) {
      target.focus();
      await p.press("y", {}, target);
      await p.press("n", {}, target);
    }
    assert.deepEqual(p.answers(), []);
  });

  await t.test("a request never takes the cursor from a typing place: the message form, the rename form, the page's own places", async (st) => {
    const p = await page.build(st);
    let n = 0;
    for (const [name, find] of [["the message box", () => p.$("prompt")], ...p.places]) {
      await p.show([]);
      assert.ok(find(), `${name} is on the page`);
      find().focus();
      same(p.doc.activeElement, find(), `${name} has the cursor`);
      await p.show([request({ requestId: `r${++n}` })]);
      same(p.doc.activeElement, find(), `${name} keeps it when a request arrives`);
    }
    await p.show([]);
    p.$("rename").click();
    const field = p.doc.activeElement;
    await p.show([request({ requestId: "r-acts" })]);
    same(p.doc.activeElement, field, "the rename form keeps it");
    // Elsewhere (the conversation), the request takes it.
    await p.show([]);
    p.$("log").focus();
    await p.show([request({ requestId: "r-log" })]);
    same(p.doc.activeElement, p.$("request"), "from the conversation, the request takes the cursor");
    assert.deepEqual(p.answers(), []);
  });

  await t.test("with no typing option, any box the page has is a typing place: y and n never answer from it or soon after it", async (st) => {
    const p = await page.build(st);
    for (const [name, find] of p.boxes) {
      await p.show([]);
      const box = find();
      box.focus();
      await p.show([request({ requestId: `box-${name}` })]);
      same(p.doc.activeElement, box, `${name}: the request arrived with the cursor in the box, and it stayed there`);
      await p.clock(600);
      await p.press("y");
      await p.press("n");
      assert.deepEqual(p.answers(), [], `${name}: y and n typed in the box answer nothing`);
      // A key in the box, then the cursor leaves it: y within 2 seconds answers nothing.
      await p.press("a");
      box.blur();
      same(p.doc.activeElement, p.doc.body, "the cursor left the box");
      await p.press("y");
      await p.clock(1500);
      await p.press("y");
      assert.deepEqual(p.answers(), [], `${name}: within 2 seconds of a key in the box`);
      // After 2 seconds, with the cursor on the request, y answers it, once.
      await p.clock(600);
      p.$("request").focus();
      await p.press("y");
      await p.press("y");
      assert.deepEqual(p.answers(), [[`box-${name}`, { allow: true }]], `${name}: y answers once`);
      p.posts.length = 0;
    }
  });

  await t.test("Ctrl+. goes to the request from anywhere, the message box too, and answers nothing; r does from outside a box", async (st) => {
    const p = await page.build(st);
    await p.show([request()]);
    p.$("prompt").focus();
    assert.equal(await p.press(".", { ctrlKey: true }), true);
    same(p.doc.activeElement, p.$("request"), "Ctrl+. from the message box");
    p.$("log").focus();
    await p.press("r");
    same(p.doc.activeElement, p.$("request"), "r from the conversation");
    p.$("prompt").focus();
    await p.press("r");
    same(p.doc.activeElement, p.$("prompt"), "r in the box is a letter");
    assert.deepEqual(p.answers(), []);
  });

  await t.test("a past session's request is never answered by key", async (st) => {
    const p = await page.build(st);
    await p.showPast([request()]);
    p.$("log").focus();
    await p.clock(3000);
    await p.press("y");
    await p.press("n");
    assert.deepEqual(p.answers(), []);
  });

  await t.test("the other keys the session has are still there: Esc stops a turn, Enter sends from the box", async (st) => {
    const p = await page.build(st);
    await p.show([]);
    p.$("log").focus();
    await p.press("Escape");
    await settle();
    assert.equal(p.posts.filter((x) => /\/interrupt$/.test(x.url)).length, 1, "Esc stops the turn");
    p.$("prompt").focus();
    p.$("prompt").value = "hello";
    await p.press("Enter", {}, p.$("prompt"));
    await settle();
    const sent = p.posts.filter((x) => /\/prompt$/.test(x.url));
    assert.equal(sent.length, 1, "Enter sends");
    assert.equal(sent[0].body.text, "hello");
  });

  // The kit's other question that asks twice: a rewind (the sidebar's resume and close questions are Plain's own, and stay in its tests).
  await t.test("the rewind question: its safe answer has the cursor, Yes is ignored for 400 ms, and what it would do is looked at again at the press", async (st) => {
    const p = await page.build(st);
    const prompt = (id, promptId, text) => ({ id, type: "prompt", agentId: null, text, promptId, ts: null });
    await p.show([], { phase: "idle", items: [prompt("i1", "pid-1", "first thing"), prompt("i2", "pid-2", "second thing")] });
    await p.clock(2500);
    const opens = [...p.$("log").querySelectorAll(".rewind-act")];
    assert.equal(opens.length, 2, "a rewind is offered under each prompt");
    opens[1].click();
    await p.clock(50);
    assert.equal(p.looks.length, 1, "the dry run is looked at before anything is asked");
    const box = p.$("rewind-q");
    const cancel = box.querySelector(".rewind-cancel");
    const confirm = () => box.querySelector(".rewind-confirm");
    assert.ok(cancel && confirm(), "the question is asked");
    assert.equal(p.doc.activeElement, cancel, "the cursor is on the safe answer");
    assert.equal(confirm().disabled, true, "nothing is chosen for you, so Yes is not there to press yet");
    const choose = () => {
      const radio = [...box.querySelectorAll("input")].find((i) => i.value === "conversation");
      radio.checked = true;
      radio.dispatchEvent({ type: "change", target: radio });
    };
    const rewinds = () => p.posts.filter((x) => /\/rewind$/.test(x.url));

    // Yes within 400 ms of the question is ignored.
    choose();
    assert.equal(confirm().disabled, false);
    confirm().click();
    await p.clock(50);
    assert.equal(rewinds().length, 0, "pressed at once: nothing is rewound");
    assert.equal(p.looks.length, 1, "and nothing is looked at again either");

    // After 400 ms it is looked at again, and what it would now do is not what was asked about: nothing is rewound, and it is asked again.
    await p.clock(500);
    p.setPreview({ files: ["a.txt"], added: 3, removed: 1, conversation: true });
    confirm().click();
    await p.clock(50);
    assert.equal(p.looks.length, 2, "looked at again at the press");
    assert.equal(rewinds().length, 0, "it is not what the question showed: nothing is rewound");
    assert.ok(box.querySelector("#rewind-recheck"), "and the question says that it changed");
    assert.equal(p.doc.activeElement, box.querySelector(".rewind-cancel"), "with the cursor still on the safe answer");

    // Asked again from nothing chosen; once chosen and 400 ms on, and the same as asked about, the press goes through, once.
    assert.equal(confirm().disabled, true, "nothing is chosen for you the second time either");
    choose();
    confirm().click();
    await p.clock(50);
    assert.equal(rewinds().length, 0, "the second question's Yes is ignored for 400 ms too");
    await p.clock(500);
    confirm().click();
    await p.clock(50);
    assert.equal(p.looks.length, 3, "looked at again once more");
    assert.deepEqual(rewinds().map((x) => x.body), [{ to: "pid-2", files: false, conversation: true }], "one rewind, of what was chosen");
  });
}

test("every theme: the answer rules hold", async (t) => {
  // T8. A theme joins by one line in PAGES.
  assert.ok(PAGES.length >= 2, "Plain and a page built from the kit's entry alone");
  // Every theme the server serves has a page here, so a theme added to THEMES cannot go without these checks.
  for (const name of THEMES) assert.ok(PAGES.some((x) => x.theme === name), `the server serves the theme "${name}", but PAGES has no page for it: add one line there`);
  for (const x of PAGES) assert.ok(x.theme === null || THEMES.includes(x.theme), `${x.name} says it is the theme "${x.theme}", which the server does not serve`);
  assert.equal(new Set(PAGES.map((x) => x.theme).filter((n) => n !== null)).size, PAGES.filter((x) => x.theme !== null).length, "each theme once");
  for (const page of PAGES) await t.test(page.name, (st) => answerRules(st, page));
});

// ---- waitingFor, as the kit passes it on -------------------------------------------------------------------------------------

test("waitingElsewhere carries what each session waits for, and is as it was when the list does not say", async () => {
  const P = await import("../web/kit/portfolio.js");
  const row = (id, extra) => ({ id, title: id, cwd: `/work/${id}`, phase: "waiting", waiting: 1, ended: false, ...extra });
  const meta = (sessions) => ({ handle: null, sessions, past: [] });
  const said = P.waitingElsewhere(meta([row("A", { waitingFor: "Write notes.txt" }), row("B", { waitingFor: null }), row("C", { waitingFor: 7 })]), null);
  assert.deepEqual(said.map((w) => w.waitingFor), ["Write notes.txt", null, null], "a string as it is, anything else null");
  assert.equal(Object.hasOwn(P.waitingElsewhere(meta([row("D")]), null)[0], "waitingFor"), false, "a list without the field gives rows without it");
});

// ---- themeSwitch, and staying in a theme -------------------------------------------------------------------------------------

test("themeSwitch is a plain control: a link to each theme, the current one marked, nothing else kept", async (t) => {
  const { themeSwitch, inThisTheme } = await import("../web/kit/themes.js");
  const page = loadPage("<!doctype html><html><head></head><body></body></html>");
  const doc = page.document;
  const nav = themeSwitch(doc, ["plain", "mindfulness"], "plain");
  assert.equal(nav.tagName.toLowerCase(), "nav");
  assert.equal(nav.getAttribute("aria-label"), "Theme");
  const links = nav.children;
  assert.deepEqual(links.map((a) => a.tagName.toLowerCase()), ["a", "a"]);
  assert.deepEqual(links.map((a) => a.getAttribute("href")), ["/t/plain/", "/t/mindfulness/"], "each to its page, in the order given");
  assert.deepEqual(links.map((a) => a.textContent), ["plain", "mindfulness"], "the name, as text");
  assert.deepEqual(links.map((a) => a.getAttribute("aria-current")), ["page", null], "the current one is marked");
  for (const n of [nav, ...links]) {
    assert.equal(n.getAttribute("style"), null, "no look of its own");
    assert.equal(n.getAttribute("class"), null);
    assert.equal(n.getAttribute("target"), null);
  }
  assert.ok(links.every((a) => !/[?#]/.test(a.getAttribute("href"))), "no session address, query or hash is carried over");

  // The current theme need not be on the list; no names make an empty control.
  assert.deepEqual(themeSwitch(doc, ["plain"], "elsewhere").children.map((a) => a.getAttribute("aria-current")), [null]);
  assert.equal(themeSwitch(doc, [], "plain").children.length, 0);

  // A name that is not a folder name is refused, so no link can lead anywhere but to a theme's page.
  for (const bad of ["../kit", "Plain", "a b", "", "plain/", "plain?s=1", 'x" onclick="y', "javascript:1", null, 5, "-plain"]) {
    assert.throws(() => themeSwitch(doc, ["plain", bad], "plain"), TypeError, JSON.stringify(bad));
  }
  assert.throws(() => themeSwitch(doc, "plain", "plain"), TypeError);

  // It draws with createElement and textContent only.
  const src = fs.readFileSync(path.join(KIT, "themes.js"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
  assert.doesNotMatch(src, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|\.style\b|sticky|fetch|import\s/, "no HTML from text, no look, no server, no imports");

  // A link written for "/" stays in the theme the page is.
  assert.equal(inThisTheme("/t/plain/", "/"), "/t/plain/");
  assert.equal(inThisTheme("/t/plain/", "/?s=LB"), "/t/plain/?s=LB");
  assert.equal(inThisTheme("/t/plain/", "/?p=a%20b"), "/t/plain/?p=a%20b");
  assert.equal(inThisTheme("/", "/"), "/");
  assert.equal(inThisTheme("/", "/?s=LB"), "/?s=LB");
  assert.equal(inThisTheme("/t/plain/", "?s=LB"), "?s=LB", "a query alone already stays");
  assert.equal(inThisTheme("/t/plain/", "/web/plain/main.js"), "/web/plain/main.js", "nothing else is rewritten");
  assert.equal(inThisTheme("/elsewhere/", "/?s=LB"), "/?s=LB");
});

/** Plain's page at `pathname`: the address of every row link in its list, and what the page does when a row is clicked. */
async function plainAt(t, pathname) {
  const hrefs = [];
  const html = fs.readFileSync(path.join(WEB, "plain", "index.html"), "utf8");
  const w = await world(t, {
    html,
    script: async (x) => {
      x.loc.pathname = pathname;
      x.loc.search = `?s=${LIVE_ID}`;
      const go = globalThis.history.pushState;
      const record = (s, t2, href) => { hrefs.push(href); go(s, t2, href); };
      globalThis.history = { pushState: record, replaceState: record };
      await import(`${pathToFileURL(path.join(WEB, "plain", "main.js")).href}?themes=${++built}`);
    },
  });
  await w.show([]);
  await w.clock(500);
  const rows = () => [...w.$("sidebar").querySelectorAll("a.open")];
  const hrefOf = (a) => a.href ?? a.getAttribute("href");
  const click = async (a, extra = {}) => {
    a.dispatchEvent({ type: "click", button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, preventDefault() {}, target: a, ...extra });
    await w.clock(100);
  };
  return { w, hrefs, rows, hrefOf, click };
}

test("Plain at /t/plain/ keeps to that address as sessions are opened", async (t) => {
  const { hrefs, rows, hrefOf, click } = await plainAt(t, "/t/plain/");
  const link = rows().find((a) => hrefOf(a) === "/t/plain/?s=LB");
  assert.ok(link, "a row for the other session");
  await click(link);
  assert.deepEqual(hrefs, ["/t/plain/?s=LB"], "the session opens under the theme's own address");
});

test("the list's row links point inside the theme the page is served from, so a new tab stays in it", async (t) => {
  const kinds = (rows, hrefOf) => rows().map(hrefOf).map((h) => /^(.*?\?)([spw])=/.exec(h)?.[1]);
  const inTheme = await plainAt(t, "/t/plain/");
  assert.ok(inTheme.rows().length >= 3, "a live row for each session, and the past one");
  assert.ok(inTheme.rows().every((a) => /^\/t\/plain\/\?[spw]=/.test(inTheme.hrefOf(a))), `at /t/plain/ every row is at /t/plain/?...: ${inTheme.rows().map(inTheme.hrefOf)}`);
  assert.deepEqual(new Set(kinds(inTheme.rows, inTheme.hrefOf)), new Set(["/t/plain/?"]));
  const root = await plainAt(t, "/");
  assert.ok(root.rows().length >= 3);
  assert.ok(root.rows().every((a) => /^\/\?[spw]=/.test(root.hrefOf(a))), `at / every row is at /?...: ${root.rows().map(root.hrefOf)}`);
  const past = root.rows().find((a) => root.hrefOf(a) === `/?p=${PAST_ID}`);
  assert.ok(past, "and the past one is /?p=...");
  await root.click(past);
  assert.deepEqual(root.hrefs, [`/?p=${PAST_ID}`], "a click at / goes where it always has");
  // A click with a modifier is the browser's own (a new tab), and Plain does not take it.
  const before = inTheme.hrefs.length;
  await inTheme.click(inTheme.rows()[0], { metaKey: true });
  assert.equal(inTheme.hrefs.length, before, "a middle or modified click is left to the browser, which opens the row's own address");
});

// ---- Plain wires the kit's keys, once, and has none of its own --------------------------------------------------------------

test("Plain's page wires the kit's keys once through the kit, and holds no key handler for the session", () => {
  const strip = (src) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
  assert.match(strip(fs.readFileSync(path.join(KIT, "start.js"), "utf8")), /wireKeys\(\s*document\s*,/, "the kit's entry is where the keys are wired");
  const main = strip(fs.readFileSync(path.join(WEB, "plain", "main.js"), "utf8"));
  assert.equal((main.match(/\bkit\s*\.\s*wire\s*\(/g) ?? []).length, 1, "Plain's main script calls kit.wire( exactly once");
  assert.doesNotMatch(main, /\bwireKeys\b/, "and does not wire them another way");
  assert.doesNotMatch(main, /addEventListener\(\s*["']key(down|up|press)["']/, "it has no key handler of its own");
  for (const f of fs.readdirSync(path.join(WEB, "plain")).filter((x) => x.endsWith(".js") && x !== "main.js")) {
    assert.doesNotMatch(strip(fs.readFileSync(path.join(WEB, "plain", f), "utf8")), /document\s*\.\s*addEventListener\(\s*["']key(down|up|press)["']/, `web/plain/${f} puts no key handler on the page`);
  }
});
