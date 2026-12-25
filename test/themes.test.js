// The page at /, and the rules it is held to. (In the tests, as in web/kit/, "a theme" is a page built on the kit: web/mindfulness/.)
//
//   T6  the server serves one page, at /, with the token and under its rules; nothing is served anywhere else as a page of its own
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
import { fileURLToPath, pathToFileURL } from "node:url";
import { inspect } from "node:util";
import { loadPage, FakeElement } from "./fake-dom.js";
import { initialState } from "../src/session/state.js";
import { createAdapter } from "../src/adapter/fake.js";
import { startSessionServer } from "../src/session/server.js";
import { LETTER_AFTER_MS, LETTER_BEFORE_MS } from "../web/kit/request.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WEB = path.join(ROOT, "web");
const KIT = path.join(WEB, "kit");
const themeFolders = () => fs.readdirSync(WEB, { withFileTypes: true }).filter((d) => d.isDirectory() && d.name !== "kit").map((d) => d.name).sort();
const THEMES = themeFolders();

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
const tokenOf = (html) => /<meta name="undivided-token" content="([^"]+)">/.exec(html)?.[1];

async function serve(t, extra = {}) {
  const srv = await startSessionServer({ adapter: createAdapter({ delayMs: 5 }), port: 0, host: "127.0.0.1", ...extra });
  t.after(() => srv.close());
  return srv;
}

/** A web folder of its own with a page in each folder of `names`, each saying which it is. */
function webFolder(t, names) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "undivided-web-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const name of names) {
    fs.mkdirSync(path.join(dir, name));
    fs.writeFileSync(path.join(dir, name, "index.html"), `<!doctype html>\n<html><head><meta charset="utf-8"><title>${name}</title></head><body><p>the ${name} page</p></body></html>\n`);
  }
  return dir;
}

test("the server serves one page, at /", async (t) => {
  // T6.
  await t.test("the page is Mindfulness, the one folder beside the kit", () => {
    assert.deepEqual(THEMES, ["mindfulness"]);
    assert.ok(fs.statSync(path.join(WEB, "mindfulness", "index.html")).isFile());
  });

  await t.test("/ serves it with the token, under the page's rules", async (st) => {
    const srv = await serve(st);
    const home = await call(srv.port, "/");
    assert.equal(home.status, 200);
    assert.match(home.headers["content-type"], /^text\/html/);
    assert.equal(tokenOf(home.body), srv.token, "it carries the launch token");
    assert.equal(home.body, fs.readFileSync(path.join(WEB, "mindfulness", "index.html"), "utf8").replace(/<head[^>]*>/i, (m) => `${m}<meta name="undivided-token" content="${srv.token}">`), "web/mindfulness/index.html, with the token put in");
    const csp = home.headers["content-security-policy"];
    for (const rule of ["default-src 'self'", "script-src 'self'", "style-src 'self'", "connect-src 'self'", "object-src 'none'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'"]) assert.ok(csp.split("; ").includes(rule), `the CSP has ${rule}: ${csp}`);
    assert.doesNotMatch(csp, /unsafe/);
    assert.equal(home.headers["x-frame-options"], "DENY");
    assert.equal(home.headers["cache-control"], "no-store");
    assert.equal(home.headers["cross-origin-resource-policy"], "same-origin");
    assert.equal(home.headers["x-content-type-options"], "nosniff");
    assert.doesNotMatch(home.body, /\?token|token=/, "the token is in the page, never in a URL");

    // The Host, the Origin, the method.
    const as = (headers) => call(srv.port, "/", { headers });
    assert.equal((await as({ Host: "evil.example" })).status, 403, "another Host");
    assert.equal((await as({ Host: `127.0.0.1:${srv.port + 1}` })).status, 403, "another port");
    assert.equal((await as({ Origin: "http://evil.example" })).status, 403, "another Origin");
    assert.equal((await as({ Origin: `http://127.0.0.1:${srv.port}` })).status, 200, "its own Origin");
    assert.equal((await as({ Host: `localhost:${srv.port}` })).status, 200, "localhost is its own host too");
    assert.equal((await call(srv.port, "/", { method: "POST" })).status, 403, "a POST needs the token, as everywhere");
    assert.equal((await call(srv.port, "/", { method: "DELETE" })).status, 405);
    for (const q of ["?s=abc", "?p=abc", "?w=abc", "?s=abc&x=1"]) {
      const r = await call(srv.port, `/${q}`);
      assert.equal(r.status, 200, q);
      assert.equal(r.body, home.body, `${q}: the same page; the address is for the page's script`);
    }
  });

  await t.test("nothing else is a page's address, and no path is built from what was asked", async (st) => {
    const srv = await serve(st);
    const odd = ["/mindfulness", "/mindfulness/", "/kit/", "/index.html", "/x/../", "/%2e%2e/", "/%2e/", "/%2E%2E/web/mindfulness/", "/..%2fweb/", "/web/%2e%2e/", "/web/../", "/.hidden/", "/%00/", "/constructor/", "/__proto__/", "/toString/", "/mindfulness%5c/"];
    // The addresses a page had when there were several to choose from: gone, with and without the slash, and sent nowhere.
    for (const name of ["", "mindfulness", "Mindfulness", "nope", "kit", "../web/mindfulness", "%2e%2e", "mindfulness/%2e%2e", "mindfulness%2F..%2Fkit", "mindfulness/x", "mindfulness/index.html", "mindfulness%00", "constructor", "__proto__", "mindfulness%5c"]) odd.push(`/t/${name}`, `/t/${name}/`, `/t/${name}/?s=1`);
    for (const p of ["/t", ...odd]) {
      const r = await call(srv.port, p);
      assert.equal(r.status, 404, p);
      assert.equal(r.headers.location, undefined, `${p} is sent nowhere`);
      assert.doesNotMatch(r.body, /undivided-token/, `${p} gives no page and so no token`);
    }
    const bad = await call(srv.port, "//");
    assert.equal(bad.status, 400, "no address at all");
    assert.doesNotMatch(bad.body, /undivided-token/);
    // No directory listing.
    for (const p of ["/web/", "/web", "/web/mindfulness/", "/web/kit/"]) assert.equal((await call(srv.port, p)).status, 404, p);
  });

  await t.test("/ is the page in mindfulness/, whatever else is in the folder; a folder without it gives a plain page", async (st) => {
    const srv = await serve(st, { webDir: webFolder(st, ["calm", "mindfulness"]) });
    const home = await call(srv.port, "/");
    assert.match(home.body, /the mindfulness page/);
    assert.equal(tokenOf(home.body), srv.token);
    const file = await call(srv.port, "/web/calm/index.html");
    assert.equal(file.status, 200, "files are served as files");
    assert.equal(file.headers["content-security-policy"], home.headers["content-security-policy"], "an HTML one under the page's rules");
    const bare = await serve(st, { webDir: webFolder(st, ["calm"]) });
    const plain = await call(bare.port, "/");
    assert.equal(plain.status, 200);
    assert.doesNotMatch(plain.body, /the calm page/, "another folder is never taken for it");
    assert.equal(plain.headers["content-security-policy"], home.headers["content-security-policy"]);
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
  assert.ok(themes.includes("mindfulness"));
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
        assert.doesNotMatch(code, /\bcommands\s*\.\s*answer\b|\bcommands\s*\[\s*["'`]answer|X-Undivided-Token|undivided-token/, `${rel} reaches for the answer or the token`);
        assert.doesNotMatch(code, /\bcreateStore\b|\bsessionActions\b/, `${rel} makes its own store or its own session actions: the kit's entry does`);
      }
      if (file.endsWith(".html")) {
        for (const m of strip(src).matchAll(/\b(?:src|href)\s*=\s*["']([^"']+)["']/g)) {
          const ref = m[1];
          if (ref.startsWith("#") || ref.startsWith("?") || ref === "/" || ref.startsWith("/?")) continue; // a link to a page of Undivided's
          if (ref.startsWith("data:image/")) continue; // a picture written in the page is loaded from nowhere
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
 * the globals are in place (a theme: import its main.js; the small page: call the kit's entry). Everything the page asks of the server is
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
  meta.setAttribute("name", "undivided-token");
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
  const go = (_s, _t, href) => { loc.search = new URL(href, "http://undivided.test/").search; };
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
  put("addEventListener", win.addEventListener.bind(win));
  put("Event", class { constructor(type, init) { Object.assign(this, { type }, init); } });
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
      if (!mods.repeat && !mods.down) target.dispatchEvent({ type: "keyup", bubbles: true, key, code: "", target }); // `down: true`: it is not let go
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
const smallPage = {
  name: "a small page built from the kit's entry, with a textarea of its own",
  theme: null, // no folder of its own: it is the kit's entry used alone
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
    /** One of the page's own controls among the session's tucked-away ones, which are opened first (they are one step away). */
    const inTray = (find) => () => {
      if (w.$("tray").hidden) w.$("tray-toggle").click();
      const control = find();
      assert.ok(control, "the control is there");
      return control;
    };
    return {
      ...w,
      places: [["the filter", () => w.$("filter")], ["the folder box", () => w.$("cwd")], ["a project in the overview", () => w.$("projects").querySelector("a.go")], ["New session among the session's controls", inTray(() => w.$("new-here"))], ["the typeface among the session's controls", inTray(() => w.$("tray-face").querySelector("select"))], ["your own line, in the head", () => w.$("here-one")]],
      boxes: [["the filter", () => w.$("filter")], ["the folder box", () => w.$("cwd")], ["your own line, in the head", () => w.$("here-one")]],
      controls: () => [...w.$("overview").querySelectorAll("a, button"), ...w.$("elsewhere-zone").querySelectorAll("button")],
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
const PAGES = [smallPage, mindfulnessPage];

/** The whole answer-safety set against one page: every case of test/kit.test.js T2, and the one with no typing option. */
async function answerRules(t, page) {
  await t.test("y allows and n denies a plain tool request, once it has been on screen for half a second", async (st) => {
    for (const [key, allow] of [["y", true], ["n", false], ["Y", true]]) {
      for (const early of [0, 499]) {
        const q = await page.build(st);
        await q.show([request()]);
        q.$("log").focus();
        await q.clock(early);
        await q.press(key);
        await q.clock(1000);
        assert.deepEqual(q.answers(), [], `${key} ${early} ms after the request came answers nothing, then or later`);
      }
      const p = await page.build(st);
      await p.show([request()]);
      p.$("log").focus();
      await p.clock(501);
      assert.equal(await p.press(key), true, "the page takes the key");
      await p.clock(LETTER_AFTER_MS - 1);
      assert.deepEqual(p.answers(), [], "it is held until it is known to be a letter alone");
      await p.clock(1);
      assert.deepEqual(p.answers(), [["q1", { allow }]], `${key} answers`);
      await p.clock(LETTER_BEFORE_MS);
      await p.press(key);
      await p.clock(LETTER_BEFORE_MS);
      await p.press(key === "y" ? "n" : "y");
      await p.clock(LETTER_BEFORE_MS);
      assert.equal(p.answers().length, 1, "one answer only, whatever is pressed after");
      assert.ok(p.posts.every((x) => x.headers["X-Undivided-Token"] === TOKEN || !/\/answer$/.test(x.url)), "the answer goes with the store's token");
    }
  });

  await t.test("typing never answers: a letter answers only with no other key shortly before it or shortly after it, whatever kind of request waits", async (st) => {
    const kinds = [["a command", request()], ["an edit", request({ tool: "Edit", input: { file_path: "/work/alpha/a.js", old_string: "a", new_string: "b" } })], ["a tool nobody knows", request({ tool: "mcp__x__do", input: { a: 1 } })], ["one with rules to save", request({ suggestions: [{ label: "Bash(ls:*)", where: "saved for this project", destination: "localSettings" }] })], ["a subagent's", request({ agentId: "agent-1" })], ["a question", QUESTION], ["a plan", PLAN], ["a kind nobody knows", OTHER]];
    for (const [name, r] of kinds) {
      let p;
      // A new page for each text: a letter of it may be one of the page's own keys (s leaves the project), and then the request is not there to be answered.
      const fresh = async () => {
        p = await page.build(st);
        await p.show([r]);
        p.$("log").focus();
        await p.clock(LETTER_BEFORE_MS * 3);
      };
      const type = async (text, gap) => {
        for (const c of text) {
          await p.press(c);
          await p.clock(gap);
        }
      };
      for (const at of ["log", "request"]) {
        for (const [text, gap] of [["hello y", 120], ["hello n", 120], ["yes", 120], ["no, not that one", 120], ["y", 40], ["my name", 200], ["any", 330], ["try", 340], ["yes please", 30], ["yes please", 450], ["yes please", 650], ["no thanks", 650], ["hello y", 1500]]) {
          await fresh();
          p.$(at).focus();
          if (text === "y") {
            await p.press("y");
            await p.clock(LETTER_AFTER_MS - 1);
            await p.press("e"); // the last moment another letter can come
          } else await type(text, gap);
          await p.clock(LETTER_BEFORE_MS * 3);
          assert.deepEqual(p.answers(), [], `${name}, the cursor on the ${at}: ${JSON.stringify(text)} answers nothing`);
          assert.equal(p.posts.filter((x) => /\/(answer|prompt|mode)$/.test(x.url)).length, 0);
        }
      }
      // A letter pressed on its own does what it did: it answers a tool request, and nothing else.
      await fresh();
      await p.press("n");
      await p.clock(LETTER_AFTER_MS);
      assert.deepEqual(p.answers(), r.type === "tool" ? [["q1", { allow: false }]] : [], `${name}: n alone`);
    }
  });

  await t.test("a key held down never answers: not while it is down, not when it is let go after it repeated", async (st) => {
    for (const r of [request(), request({ tool: "mcp__x__do", input: { a: 1 } })]) for (const key of ["y", "n"]) {
      const p = await page.build(st);
      await p.show([r]);
      p.$("log").focus();
      await p.clock(3000);
      const up = () => p.doc.activeElement.dispatchEvent({ type: "keyup", bubbles: true, key, target: p.doc.activeElement });
      await p.press(key, { down: true });
      for (let i = 0; i < 60; i++) {
        await p.clock(i ? 33 : 500);
        await p.press(key, { repeat: true });
      }
      up();
      await p.clock(3000);
      assert.deepEqual(p.answers(), [], `${key}: it repeated, so it was held down`);
      // A keyboard that sends no repeats: it waits for the key to come up, and then it was one press.
      await p.press(key, { down: true });
      await p.clock(5000);
      assert.deepEqual(p.answers(), [], `${key} is still down`);
      up();
      assert.deepEqual(p.answers(), [["q1", { allow: key === "y" }]], `${key} was let go`);
    }
  });

  await t.test("an input method and a paste are typing: a letter beside them answers nothing", async (st) => {
    const p = await page.build(st);
    await p.show([request()]);
    p.$("log").focus();
    const fire = (type) => p.$("log").dispatchEvent({ type, bubbles: true, target: p.$("log") });
    const quiet = async (what) => {
      await p.clock(LETTER_BEFORE_MS * 3);
      assert.deepEqual(p.answers(), [], what);
    };
    await quiet("nothing yet");
    for (const key of [{ key: "Process", keyCode: 229 }, { key: "y", keyCode: 229 }, { key: "Unidentified" }, { key: "Dead" }, { key: "y", isComposing: true }]) {
      await p.press(key.key, key);
      await p.press("y");
      await quiet(`y after ${JSON.stringify(key)}`);
      await p.press("y");
      await p.clock(300);
      await p.press(key.key, key);
      await quiet(`y before ${JSON.stringify(key)}`);
    }
    for (const type of ["paste", "drop", "compositionstart", "compositionend"]) {
      fire(type);
      await p.press("y");
      await quiet(`y after ${type}`);
      await p.press("n");
      await p.clock(300);
      fire(type);
      await quiet(`n before ${type}`);
    }
    // Esc takes back a letter that is held, and does nothing else; so does the pointer on another of the answers.
    const no = p.$("request").querySelectorAll("button").find((b) => b.textContent.startsWith("Deny"));
    for (const takeBack of [() => p.press("Escape"), () => no.dispatchEvent({ type: "pointerdown", bubbles: true, target: no })]) {
      await p.press("y");
      await p.clock(300);
      await takeBack();
      p.$("log").focus();
      await quiet("taken back");
    }
    assert.equal(p.posts.filter((x) => /\/interrupt|\/stop/.test(x.url)).length, 0, "and that Esc stops nothing");
    // Keys that write nothing do not make the letter after them wait.
    await p.press("PageDown");
    await p.press("y");
    await p.clock(LETTER_AFTER_MS);
    assert.deepEqual(p.answers(), [["q1", { allow: true }]]);
  });

  await t.test("an answer that was given is sent at once when you go on to something that is no letter; a letter still takes it back", async (st) => {
    for (const [what, goOn] of [
      ["a press beside it", (p) => p.$("log").dispatchEvent({ type: "pointerdown", bubbles: true, target: p.$("log") })],
      ["Tab", (p) => p.press("Tab")], ["an arrow", (p) => p.press("ArrowDown")], ["a shortcut", (p) => p.press("c", { ctrlKey: true })],
      ["another window", (p) => (p.win._l.blur ?? []).forEach((fn) => fn({}))],
    ]) for (const key of ["y", "n"]) {
      const p = await page.build(st);
      await p.show([request()]);
      p.$("log").focus();
      await p.clock(3000);
      await p.press(key);
      await p.clock(200);
      await goOn(p);
      assert.deepEqual(p.answers(), [["q1", { allow: key === "y" }]], `${key}, then ${what}`);
      await p.clock(3000);
      assert.equal(p.answers().length, 1, "once");
    }
    // A key that is still down when the window is left may be held: it is not an answer.
    const p = await page.build(st);
    await p.show([request()]);
    p.$("log").focus();
    await p.clock(3000);
    await p.press("y", { down: true });
    for (const fn of p.win._l.blur ?? []) fn({});
    await p.clock(3000);
    assert.deepEqual(p.answers(), []);
  });

  await t.test("Space and Enter on a button that answers: not in the middle of typing, not held down; pressed on their own they do", async (st) => {
    for (const [r, label] of [[request(), "Allow"], [request(), "Deny"], [PLAN, "Approve"], [PLAN, "Approve and accept edits"], [OTHER, "Allow"], [QUESTION, "Decline to answer"]]) for (const key of [" ", "Enter"]) {
      const p = await page.build(st);
      await p.show([r]);
      await p.clock(3000);
      const b = p.$("request").querySelectorAll("button").find((x) => x.textContent.startsWith(label));
      b.focus();
      // As a browser does: the key presses the button unless the page took it.
      const press = async (mods) => void ((await p.press(key, mods, b)) || b.click());
      for (const c of "I") await p.press(c, {}, b);
      await p.clock(120);
      assert.equal(await p.press(key, {}, b), true, `${label}: the page takes the key`);
      b.click(); // a browser that presses all the same
      await p.clock(LETTER_BEFORE_MS * 2);
      assert.deepEqual(p.answers(), [], `${label}, ${JSON.stringify(key)}: part of a sentence`);
      await press({ repeat: true });
      assert.deepEqual(p.answers(), [], `${label}, ${JSON.stringify(key)}: a key held down since before the cursor came here`);
      await p.clock(LETTER_BEFORE_MS);
      await press();
      assert.equal(p.answers().length, 1, `${label}, ${JSON.stringify(key)}: pressed on its own`);
    }
  });

  await t.test("a letter that was held answers only the request it was pressed for", async (st) => {
    const p = await page.build(st);
    await p.show([request()]);
    p.$("log").focus();
    await p.clock(3000);
    await p.press("y");
    await p.clock(100);
    await p.show([request({ requestId: "q-next" })]);
    await p.clock(3000);
    assert.deepEqual(p.answers(), [], "another request came in its place before the letter was sent");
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
      for (const k of ["y", "n", "Enter"]) {
        await p.press(k);
        await p.clock(LETTER_BEFORE_MS);
      }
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
      await p.clock(LETTER_BEFORE_MS);
      await p.press("n", mods);
      await p.clock(LETTER_BEFORE_MS);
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
      await p.clock(3000);
      await p.press("n");
      await p.clock(3000);
    }
    await p.show([]);
    p.$("rename").click();
    const field = p.doc.activeElement;
    assert.ok(p.$("acts").contains(field) && field.localName === "input", "the rename field has the cursor");
    await p.show([request({ requestId: "q9" })]);
    await p.clock(3000);
    await p.press("y");
    await p.clock(3000);
    await p.press("n");
    await p.clock(3000);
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
    await p.clock(1998);
    await p.press("n");
    assert.deepEqual(p.answers(), [], "within 2 s of the key in the box");
    await p.clock(LETTER_BEFORE_MS);
    await p.press("y");
    await p.clock(LETTER_AFTER_MS);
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
      await p.clock(3000);
      await p.press("n", {}, target);
      await p.clock(3000);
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
      await p.clock(LETTER_BEFORE_MS);
      await p.press("n");
      await p.clock(LETTER_BEFORE_MS);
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
      await p.clock(LETTER_BEFORE_MS);
      p.$("request").focus();
      await p.press("y");
      await p.clock(LETTER_AFTER_MS);
      await p.press("y");
      await p.clock(LETTER_AFTER_MS);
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
    await p.clock(LETTER_AFTER_MS);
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
    await p.clock(3000);
    await p.press("n");
    await p.clock(3000);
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

  // The kit's other question that asks twice: a rewind (a list's resume and close questions are a theme's own).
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
  assert.ok(PAGES.length >= 2, "a theme and a page built from the kit's entry alone");
  // Every folder beside the kit has a page here, so none can go without these checks.
  for (const name of THEMES) assert.ok(PAGES.some((x) => x.theme === name), `web/${name}/ is a theme, but PAGES has no page for it: add one line there`);
  for (const x of PAGES) assert.ok(x.theme === null || THEMES.includes(x.theme), `${x.name} says it is the theme "${x.theme}", which has no folder`);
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

// ---- Each theme wires the kit's keys, once, and has none of its own ---------------------------------------------------------

test("each theme's page wires the kit's keys once through the kit, and holds no key handler for the session", () => {
  const strip = (src) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
  assert.match(strip(fs.readFileSync(path.join(KIT, "start.js"), "utf8")), /wireKeys\(\s*document\s*,/, "the kit's entry is where the keys are wired");
  for (const name of THEMES) {
    const main = strip(fs.readFileSync(path.join(WEB, name, "main.js"), "utf8"));
    assert.equal((main.match(/\bkit\s*\.\s*wire\s*\(/g) ?? []).length, 1, `${name}'s main script calls kit.wire( exactly once`);
    assert.doesNotMatch(main, /\bwireKeys\b/, "and does not wire them another way");
    assert.doesNotMatch(main, /addEventListener\(\s*["']key(down|up|press)["']/, "it has no key handler of its own");
    for (const f of fs.readdirSync(path.join(WEB, name)).filter((x) => x.endsWith(".js") && x !== "main.js")) {
      assert.doesNotMatch(strip(fs.readFileSync(path.join(WEB, name, f), "utf8")), /document\s*\.\s*addEventListener\(\s*["']key(down|up|press)["']/, `web/${name}/${f} puts no key handler on the page`);
    }
  }
});
