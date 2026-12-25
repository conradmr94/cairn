// The client's seam (E5). T18 and T19 are the plan's; the rest are small extras that guard the
// same seam: the page is served with its token and nothing else is, the interface never renders session
// text as HTML, the store refuses to approve by accident, and it copes with duplicated or missing events.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createAdapter } from "../src/adapter/fake.js";
import { startSessionServer } from "../src/session/server.js";
import { createStore } from "../web/store.js";
import { initialState } from "../src/session/state.js";
import { createAnswerGuard } from "../web/kit/guard.js";
import { selectOptions } from "../web/kit/format.js";
import { tempRoot, waitFor } from "./helpers.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WEB = path.join(ROOT, "web");
const THEME = path.join(WEB, "mindfulness"); // the default theme

// ---- helpers: reading the files under web/ ------------------------------------------------------

function listFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? listFiles(path.join(dir, d.name)) : [path.join(dir, d.name)]));
}

/** Code without comments, so that a comment mentioning fetch is not a call to it. */
function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
}

/** Every module specifier a JS file imports, statically or dynamically. */
function importsOf(src) {
  const code = stripComments(src);
  const out = [];
  for (const re of [/\bimport\s+(?:[\w*{}\s,$]+?\s+from\s+)?["']([^"']+)["']/g, /\bexport\s+(?:\*|\{[^}]*\})\s*(?:as\s+\w+\s*)?from\s+["']([^"']+)["']/g, /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g]) {
    for (const m of code.matchAll(re)) out.push(m[1]);
  }
  // A dynamic import of something that is not a plain string cannot be checked, so it is not allowed.
  if (/\bimport\s*\(\s*[^"'\s)]/.test(code)) out.push("<computed import>");
  return out;
}

// And the kit (web/kit/), which every theme shares; test/kit.test.js holds it to the same rules.
// A theme no longer reaches the store itself: the kit's entry (web/kit/start.js) makes it, and hands the theme the
// store without the command that answers. So a theme's files may import only the theme's own folder and the kit, never web/store.js.
const allowed = (file) => file.startsWith(THEME + path.sep) || file.startsWith(path.join(WEB, "kit") + path.sep);

// ---- T18 ----------------------------------------------------------------------------------------

test("the interface reaches only the store", () => {
  const files = listFiles(THEME);
  assert.ok(files.some((f) => f.endsWith("index.html")), "web/mindfulness/index.html exists");
  assert.ok(files.some((f) => f.endsWith(".js")), "web/mindfulness has scripts");
  assert.ok(fs.existsSync(path.join(WEB, "store.js")), "web/store.js exists");

  for (const file of files) {
    const rel = path.relative(ROOT, file);
    const src = fs.readFileSync(file, "utf8");
    if (file.endsWith(".js")) {
      for (const spec of importsOf(src)) {
        assert.ok(spec.startsWith("./") || spec.startsWith("../"), `${rel} imports "${spec}": only relative imports of the interface or the store are allowed`);
        const target = path.resolve(path.dirname(file), spec);
        assert.ok(allowed(target), `${rel} imports "${spec}", which is outside the theme and the kit`);
      }
      const code = stripComments(src);
      for (const banned of [/\bfetch\b/, /\bEventSource\b/, /\bXMLHttpRequest\b/, /\bWebSocket\b/, /\bsendBeacon\b/, /\bnavigator\s*\.\s*serviceWorker\b/]) {
        assert.ok(!banned.test(code), `${rel} must not use ${banned.source.replace(/\\b/g, "")}: only web/store.js talks to the server`);
      }
    }
    if (file.endsWith(".html")) {
      for (const m of src.matchAll(/\b(?:src|href)\s*=\s*["']([^"']+)["']/g)) {
        const ref = m[1];
        if (ref.startsWith("#") || ref.startsWith("data:image/")) continue; // a picture written in the page is loaded from nowhere
        if (ref === "/" || ref.startsWith("/?") || ref.startsWith("?")) continue; // a link to the page itself
        assert.ok(!/^[a-z][a-z0-9+.-]*:/i.test(ref) && !ref.startsWith("//"), `${rel} references ${ref}: no remote assets`);
        const target = ref.startsWith("/") ? path.join(ROOT, ref.split(/[?#]/)[0]) : path.resolve(path.dirname(file), ref.split(/[?#]/)[0]);
        assert.ok(allowed(target), `${rel} references ${ref}, which is outside the theme and the kit`);
      }
    }
    if (file.endsWith(".css")) {
      assert.ok(!/https?:\/\/|@import|url\(\s*["']?(?!data:)/i.test(src), `${rel} loads nothing remote or imported`);
    }
  }
});

test("session text is never rendered as HTML", () => {
  const files = [path.join(WEB, "store.js"), ...listFiles(THEME).filter((f) => f.endsWith(".js"))];
  assert.ok(files.length > 1);
  for (const file of files) {
    const code = stripComments(fs.readFileSync(file, "utf8"));
    for (const banned of [/\binnerHTML\b/, /\bouterHTML\b/, /\binsertAdjacentHTML\b/, /\bdocument\s*\.\s*write/, /\beval\s*\(/, /\bnew\s+Function\b/, /\bsrcdoc\b/, /\bDOMParser\b/, /\bcreateContextualFragment\b/, /\bsetAttribute\s*\(\s*["']on/i]) {
      assert.ok(!banned.test(code), `${path.relative(ROOT, file)} must not use ${banned.source}`);
    }
  }
});

// ---- helpers: a real server, a Node EventSource, a store ------------------------------------------

/** A small EventSource over node:http. `sources` collects every one made; `drop()` cuts the connection like a network drop. */
function nodeEventSource(origin, sources) {
  return class NodeEventSource {
    constructor(url) {
      this.readyState = 0;
      this.url = url;
      this.listeners = new Map();
      this.lastEventId = "";
      this.dead = false;
      sources.push(this);
      const u = new URL(url, origin);
      this.req = http.get(u, { headers: { Accept: "text/event-stream" } }, (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          return this.#fail();
        }
        this.readyState = 1;
        this.#emit("open", {});
        let buf = "";
        res.setEncoding("utf8");
        res.on("data", (d) => {
          buf += d;
          let i;
          while ((i = buf.indexOf("\n\n")) >= 0) {
            const frame = buf.slice(0, i);
            buf = buf.slice(i + 2);
            let type = "message";
            const data = [];
            for (const line of frame.split("\n")) {
              if (line.startsWith(":")) continue;
              const k = line.slice(0, line.indexOf(":"));
              const v = line.slice(line.indexOf(":") + 1).replace(/^ /, "");
              if (k === "event") type = v;
              else if (k === "data") data.push(v);
              else if (k === "id") this.lastEventId = v;
            }
            if (data.length) this.#emit(type, { data: data.join("\n"), lastEventId: this.lastEventId });
          }
        });
        res.on("close", () => this.#fail());
      });
      this.req.on("error", () => this.#fail());
    }
    addEventListener(type, fn) {
      this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
    }
    #emit(type, e) {
      if (this.readyState === 2) return;
      for (const fn of this.listeners.get(type) ?? []) fn({ type, ...e });
    }
    #fail() {
      if (this.dead || this.readyState === 2) return;
      this.dead = true;
      this.#emit("error", {});
    }
    close() {
      this.readyState = 2;
      this.req.destroy();
    }
    /** The network drops: the socket is destroyed without the page asking. */
    drop() {
      this.req.destroy();
    }
  };
}

async function boot(t, { delayMs = 5, retry = { minMs: 20, maxMs: 80 }, adapter = createAdapter({ delayMs }) } = {}) {
  const srv = await startSessionServer({ adapter, port: 0, host: "127.0.0.1" });
  t.after(() => srv.close());
  const sources = [];
  const Source = nodeEventSource(srv.origin, sources);
  const sentTo = [];
  const requests = []; // every call the page made: { url, method, token }
  const fetchOnPage = (url, init = {}) => {
    sentTo.push(String(url));
    requests.push({ url: String(url), method: init.method ?? "GET", token: init.headers?.["X-Undivided-Token"] ?? null, body: init.body ? JSON.parse(init.body) : null });
    return fetch(new URL(url, srv.origin), { ...init, headers: { ...init.headers, Origin: srv.origin } });
  };
  const store = createStore({ fetch: fetchOnPage, EventSource: Source, token: srv.token, retry });
  t.after(() => store.close());
  const connections = [];
  store.meta.subscribe((m) => {
    if (connections.at(-1) !== m.connection) connections.push(m.connection);
  });
  return { srv, store, sources, connections, sentTo, requests, cwd: tempRoot(t) };
}

const itemIds = (state) => state.items.map((i) => i.id);
const unique = (list) => new Set(list).size === list.length;

// ---- T19 ----------------------------------------------------------------------------------------

test("reconnect does not duplicate", async (t) => {
  // The page waits 150 ms before it reconnects, so the server really moves on while it is away.
  const { srv, store, sources, connections, cwd } = await boot(t, { retry: { minMs: 150, maxMs: 150 } });
  const started = await store.commands.start({ cwd });
  assert.equal(started.ok, true, started.error);
  const live = srv.service.get(started.id);

  assert.equal((await store.commands.prompt("think slow please")).ok, true);
  // Mid-turn, while text is still arriving.
  await waitFor(() => store.getState().live?.text, { timeoutMs: 4000 });
  assert.equal(store.getState().phase, "working");
  const seqAtDrop = live.seq;
  const before = sources.length;
  sources.at(-1).drop();

  await waitFor(() => connections.includes("reconnecting"));
  await waitFor(() => sources.length > before && store.meta.get().connection === "live", { timeoutMs: 4000 });
  assert.ok(live.seq > seqAtDrop, "the server moved on while the page was away");

  await waitFor(() => store.getState().phase === "finished", { timeoutMs: 8000 });
  await waitFor(() => {
    assert.deepEqual(store.getState(), live.state);
    return true;
  });
  const state = store.getState();
  assert.ok(unique(itemIds(state)), `no item twice: ${itemIds(state).join(",")}`);
  assert.equal(state.items.filter((i) => i.type === "prompt").length, 1);
  const replies = state.items.filter((i) => i.type === "reply").map((i) => i.text);
  assert.equal(replies.length, 2, "the streamed text and the closing reply, each once");
  assert.ok(unique(replies));
  assert.equal(state.live, null);
  assert.ok(connections.indexOf("reconnecting") < connections.lastIndexOf("live"));
});

test("a request pending when the page drops is shown again, and can still be answered", async (t) => {
  const { srv, store, sources, cwd } = await boot(t);
  const { id } = await store.commands.start({ cwd });
  await store.commands.prompt("write it");
  await waitFor(() => store.getState().requests.length === 1);
  const requestId = store.getState().requests[0].requestId;

  sources.at(-1).drop();
  const n = sources.length;
  await waitFor(() => sources.length > n && store.meta.get().connection === "live");
  assert.deepEqual(store.getState().requests.map((r) => r.requestId), [requestId]);
  assert.equal(store.getState().phase, "waiting");

  assert.equal((await store.commands.answer(requestId, { allow: true })).ok, true);
  await waitFor(() => store.getState().phase === "finished");
  const state = store.getState();
  assert.equal(state.requests.length, 0);
  assert.ok(unique(itemIds(state)));
  assert.deepEqual(state, srv.service.get(id).state);
});

// ---- the store, driven by a scripted EventSource -------------------------------------------------

/** An EventSource the test drives by hand. */
function scriptedSources() {
  const made = [];
  class Scripted {
    constructor(url) {
      this.url = url;
      this.closed = false;
      this.listeners = new Map();
      made.push(this);
    }
    addEventListener(type, fn) {
      this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
    }
    close() {
      this.closed = true;
    }
    send(type, data, id) {
      if (this.closed) return;
      for (const fn of this.listeners.get(type) ?? []) fn({ type, data: JSON.stringify(data), lastEventId: id === undefined ? "" : String(id) });
    }
    fail() {
      if (!this.closed) for (const fn of this.listeners.get("error") ?? []) fn({ type: "error" });
    }
  }
  return { made, Scripted };
}

const ev = (kind, fields = {}) => ({ sessionId: "s1", agentId: null, parentAgentId: null, ts: "2026-12-06T00:00:00.000Z", kind, ...fields });
const baseState = (items = []) => ({
  id: "s1", title: null, cwd: "/x", phase: "working", mode: "default", model: "haiku", effort: null, items, live: null,
  requests: [], agents: [], queue: [], queueIds: [], now: null, contextUsed: null, turnOk: null,
});

function scriptedStore({ listed = [{ id: "s1" }] } = {}) {
  const { made, Scripted } = scriptedSources();
  const calls = [];
  const fakeFetch = async (url, init) => {
    calls.push([String(url), init]);
    if (String(url) === "/api/sessions" && (!init || !init.method || init.method === "GET")) return { ok: true, status: 200, json: async () => listed };
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  };
  const store = createStore({ fetch: fakeFetch, EventSource: Scripted, token: "tok", retry: { minMs: 1, maxMs: 2 } });
  return { store, made, calls };
}

test("an event seen twice is applied once; a missing event makes the store start over", async (t) => {
  const { store, made } = scriptedStore();
  t.after(() => store.close());
  store.meta.attach("s1");
  assert.equal(made.length, 1);
  made[0].send("state", baseState(), 10);
  made[0].send("event", ev("prompt", { text: "hi", queueId: null }), 11);
  made[0].send("event", ev("prompt", { text: "hi", queueId: null }), 11); // the same frame again
  made[0].send("event", ev("text", { text: "one" }), 12);
  assert.deepEqual(store.getState().items.map((i) => i.type), ["prompt", "reply"]);

  made[0].send("event", ev("text", { text: "three" }), 14); // 13 never arrived
  assert.equal(made[0].closed, true, "the old connection is dropped");
  assert.equal(store.getState().items.length, 2, "the event after the gap is not applied on its own");
  await waitFor(() => made.length === 2);
  made[1].send("state", baseState([{ id: "p0", type: "prompt", agentId: null, text: "hi", ts: null }, { id: "r1", type: "reply", agentId: null, text: "one", ts: null }, { id: "r2", type: "reply", agentId: null, text: "two", ts: null }, { id: "r3", type: "reply", agentId: null, text: "three", ts: null }]), 14);
  assert.deepEqual(store.getState().items.map((i) => i.id), ["p0", "r1", "r2", "r3"]);
  assert.equal(store.meta.get().connection, "live");
});

test("a state frame replaces what the store had", async (t) => {
  const { store, made } = scriptedStore();
  t.after(() => store.close());
  store.meta.attach("s1");
  made[0].send("state", baseState([{ id: "old", type: "reply", agentId: null, text: "x", ts: null }]), 5);
  made[0].fail();
  await waitFor(() => made.length === 2);
  made[1].send("state", baseState([{ id: "new", type: "reply", agentId: null, text: "y", ts: null }]), 9);
  assert.deepEqual(store.getState().items.map((i) => i.id), ["new"]);
  const seen = [];
  store.subscribe((s) => seen.push(s.items.length));
  assert.deepEqual(seen, [1], "a subscriber gets the current state at once");
});

test("a session the server no longer has is reported, not retried for ever", async (t) => {
  const { store, made } = scriptedStore({ listed: [] });
  t.after(() => store.close());
  store.meta.attach("s1");
  made[0].fail();
  await waitFor(() => store.meta.get().connection === "gone");
  const n = made.length;
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(made.length, n, "no more connections are tried");
  assert.match(store.meta.get().note ?? "", /no longer|not running|gone/i);
});

test("the end of a session is not treated as a lost connection", async (t) => {
  const { store, made } = scriptedStore();
  t.after(() => store.close());
  store.meta.attach("s1");
  made[0].send("state", baseState(), 1);
  made[0].send("end", { reason: "ended" });
  made[0].fail();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(store.meta.get().connection, "ended");
  assert.equal(made.length, 1);
});

test("nothing is approved unless the answer says so", async (t) => {
  const { store, made, calls } = scriptedStore();
  t.after(() => store.close());
  store.meta.attach("s1");
  made[0].send("state", baseState(), 1);
  const before = calls.length;
  for (const bad of [undefined, null, {}, { allow: "yes" }, { allow: 1 }, "allow", true]) {
    const r = await store.commands.answer("r1", bad);
    assert.equal(r.ok, false);
  }
  assert.equal(calls.length, before, "nothing was sent");
  assert.equal((await store.commands.answer("r1", { allow: false })).ok, true);
  const [url, init] = calls.at(-1);
  assert.equal(url, "/api/sessions/s1/answer");
  assert.deepEqual(JSON.parse(init.body), { requestId: "r1", answer: { allow: false } });
  assert.equal(init.headers["X-Undivided-Token"], "tok");
});

test("a command the server refuses comes back as a plain message", async (t) => {
  const { srv, store, cwd } = await boot(t);
  const bad = createStore({
    fetch: (url, init = {}) => fetch(new URL(url, srv.origin), { ...init, headers: { ...init.headers, Origin: srv.origin } }),
    EventSource: class { addEventListener() {} close() {} },
    token: "wrong",
  });
  t.after(() => bad.close());
  const r = await bad.commands.start({ cwd });
  assert.equal(r.ok, false);
  assert.equal(r.error, "Undivided was started again. Reload this page to go on.", "a token that is not this launch's: the page is of an earlier one");
  assert.equal(bad.meta.get().restarted, true);
  assert.equal(bad.meta.get().error, null, "said once, by what offers the reload");
  const none = await store.commands.prompt("hello");
  assert.equal(none.ok, false, "no session yet");
  const nofolder = await store.commands.start({ cwd: "/definitely/not/here" });
  assert.equal(nofolder.ok, false);
  assert.match(nofolder.error, /exist/i);
});

test("the store lists live sessions and capabilities", async (t) => {
  const { store, cwd } = await boot(t);
  await store.meta.loadCapabilities();
  assert.ok(store.meta.get().capabilities.modes.includes("default"));
  assert.ok(store.meta.get().capabilities.models.length > 0);
  await store.commands.start({ cwd });
  await store.meta.refreshSessions();
  assert.equal(store.meta.get().sessions.length, 1);
  assert.equal(store.meta.get().sessions[0].cwd, fs.realpathSync(cwd), "the server reports the real path");
});

// ---- serving the page ---------------------------------------------------------------------------

function get(srv, urlPath) {
  return new Promise((resolve, reject) => {
    http.get({ host: "127.0.0.1", port: srv.port, path: urlPath }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (d) => (body += d));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body }));
    }).on("error", reject);
  });
}

test("the server serves the page with its token, the store, the reducer and the interface, and nothing else", async (t) => {
  const srv = await startSessionServer({ adapter: createAdapter(), port: 0 });
  t.after(() => srv.close());

  const page = await get(srv, "/");
  assert.equal(page.status, 200);
  assert.match(page.headers["content-type"], /text\/html/);
  assert.ok(page.body.includes(`<meta name="undivided-token" content="${srv.token}">`));
  assert.match(page.body, /<script[^>]*type="module"[^>]*src="\/web\/mindfulness\/main\.js"/);
  assert.match(page.headers["content-security-policy"], /script-src 'self'/);
  assert.equal((await get(srv, "/?s=anything")).status, 200, "the handle in the URL still gets the page");

  for (const [url, file] of [["/web/store.js", "web/store.js"], ["/src/session/state.js", "src/session/state.js"], ["/web/mindfulness/main.js", "web/mindfulness/main.js"], ["/web/mindfulness/style.css", "web/mindfulness/style.css"]]) {
    const r = await get(srv, url);
    assert.equal(r.status, 200, url);
    assert.equal(r.body, fs.readFileSync(path.join(ROOT, file), "utf8"), `${url} is served unchanged`);
    assert.ok(!r.body.includes(srv.token));
    assert.match(r.headers["content-type"], url.endsWith(".css") ? /text\/css/ : /text\/javascript/);
  }

  for (const url of ["/package.json", "/web/", "/web", "/web/mindfulness/", "/web/nope.js", "/web/../package.json", "/web/%2e%2e/package.json", "/web/mindfulness/%2e%2e/%2e%2e/package.json", "/web/mindfulness/..%2f..%2fpackage.json", "/web/mindfulness%5cmain.js", "/src/session/server.js", "/src/session/service.js", "/src/adapter/fake.js", "/undivided.js", "/test/web-seam.test.js", "/.git/config", "/web/.hidden"]) {
    const r = await get(srv, url);
    assert.notEqual(r.status, 200, `${url} must not be served`);
    assert.ok(!r.body.includes('"name": "undivided"'), url);
  }
});

// ---- answering: one guarded path for the keys and the buttons ----------------------------------------

test("a request cannot be answered until it has been on screen a moment, and only once", () => {
  let t = 1000;
  const guard = createAnswerGuard({ now: () => t, armMs: 500 });
  assert.equal(guard.take("r1"), false, "nothing is showing");

  guard.show("r1");
  assert.equal(guard.take("r1"), false, "a click or key right after it appears does nothing");
  t += 499;
  assert.equal(guard.take("r1"), false);
  t += 1;
  assert.equal(guard.take("r2"), false, "an answer meant for another request does nothing");
  assert.equal(guard.take("r1"), true);
  assert.equal(guard.take("r1"), false, "a double click answers once");
  assert.equal(guard.answering, true);

  // The next request is a new one: its own arming window, and the old click cannot land on it.
  guard.show("r2");
  assert.equal(guard.answering, false);
  assert.equal(guard.take("r1"), false, "a stale click for the old request");
  assert.equal(guard.take("r2"), false, "the next request is armed afresh");
  t += 500;
  assert.equal(guard.take("r2"), true);

  // It comes back into sight from under something: the second click of a double click must not answer it.
  guard.show("r9");
  t += 5000;
  guard.again();
  assert.equal(guard.take("r9"), false, "as if it had just appeared");
  t += 500;
  assert.equal(guard.take("r9"), true);
  guard.again();
  assert.equal(guard.answering, true, "an answer that is on its way stays the one answer");
  guard.show(null);
  guard.again();
  assert.equal(guard.ready(null), false);
});

test("an answer that failed can be tried again; a request that went away cannot be answered", () => {
  let t = 0;
  const guard = createAnswerGuard({ now: () => t, armMs: 10 });
  guard.show("r1");
  t = 10;
  assert.equal(guard.take("r1"), true);
  guard.release("r1");
  assert.equal(guard.take("r1"), true);
  guard.show(null);
  assert.equal(guard.take("r1"), false);
});

test("the Allow and Deny buttons and the y/n keys share one guarded path", () => {
  // The session view is the kit's. Every client file (the kit and the default theme) is read: an answer is handed on in one
  // place only, the kit's session view, behind its guard; and only the kit's session actions (web/kit/actions.js) give it to the store.
  const files = [...listFiles(path.join(WEB, "kit")), ...listFiles(THEME)].filter((f) => f.endsWith(".js"));
  const hits = (re) => files.flatMap((f) => (stripComments(fs.readFileSync(f, "utf8")).match(re) ?? []).map(() => path.relative(WEB, f)));
  assert.deepEqual(hits(/\bactions\s*\.\s*answer\s*\(/g), [path.join("kit", "session.js")], "only one place hands an answer on: the kit's session view");
  assert.deepEqual(hits(/\bcommands\s*\.\s*answer\s*\(|\bcommands\s*\[\s*["'`]answer/g), [path.join("kit", "actions.js")], "only the kit's session actions give an answer to the store");
  const view = fs.readFileSync(path.join(WEB, "kit", "session.js"), "utf8");
  assert.match(stripComments(view), /guard\.take\([^)]*\)[\s\S]{0,120}actions\.answer\(/, "and it is behind the guard");
  const kitActions = stripComments(fs.readFileSync(path.join(WEB, "kit", "actions.js"), "utf8"));
  assert.equal((kitActions.match(/\banswer\s*\(/g) ?? []).length, 2, "actions.js defines answer once and calls the store's once");
  const main = stripComments(fs.readFileSync(path.join(THEME, "main.js"), "utf8"));
  assert.ok(!/store\.commands\.answer/.test(main.replace(/async answer[\s\S]*?\n  },/, "")), "nothing else in main answers");
});

// ---- mode and model before the first message --------------------------------------------------------

test("a mode or model that is not known yet is said so in words, never guessed", () => {
  const opts = selectOptions(["default", "plan"], null, { label: (m) => m, unknown: "not known until your first message" });
  assert.deepEqual(opts[0], { value: "", label: "not known until your first message", disabled: true });
  assert.deepEqual(opts.slice(1).map((o) => o.value), ["default", "plan"]);
  assert.ok(opts.slice(1).every((o) => !o.disabled), "the real choices stay choosable");

  const known = selectOptions(["default", "plan"], "plan", { label: (m) => m, unknown: "x" });
  assert.deepEqual(known.map((o) => o.value), ["default", "plan"]);

  const odd = selectOptions(["default"], "sonnet-5", { label: (m) => m, unknown: "x" });
  assert.deepEqual(odd[0], { value: "sonnet-5", label: "sonnet-5 (current)", disabled: true });

  const none = selectOptions([], null, { label: (m) => m, unknown: "not known" });
  assert.equal(none.length, 1);
  assert.equal(none[0].disabled, true);
});

// ---- answering more than allow or deny (E4) ----------------------------------------------------------

test("an answer carries only what the user chose, and nothing malformed is sent", async (t) => {
  const { store, made, calls } = scriptedStore();
  t.after(() => store.close());
  store.meta.attach("s1");
  made[0].send("state", baseState(), 1);
  const sent = () => JSON.parse(calls.at(-1)[1].body);

  assert.equal((await store.commands.answer("r1", { allow: true })).ok, true);
  assert.deepEqual(sent(), { requestId: "r1", answer: { allow: true } });
  assert.equal((await store.commands.answer("r1", { allow: true, choice: 2 })).ok, true);
  assert.deepEqual(sent().answer, { allow: true, choice: 2 });
  assert.equal((await store.commands.answer("r1", { allow: true, choice: 0 })).ok, true, "index 0 is a choice");
  assert.deepEqual(sent().answer, { allow: true, choice: 0 });
  assert.equal((await store.commands.answer("r1", { allow: true, mode: "acceptEdits" })).ok, true);
  assert.deepEqual(sent().answer, { allow: true, mode: "acceptEdits" });
  const answers = { "Which?": "Pear", "Which toppings?": ["Nuts", "Honey"] };
  assert.equal((await store.commands.answer("r1", { allow: true, answers })).ok, true);
  assert.deepEqual(sent().answer, { allow: true, answers });
  assert.equal((await store.commands.answer("r1", { allow: false, message: "fewer steps" })).ok, true);
  assert.deepEqual(sent().answer, { allow: false, message: "fewer steps" });

  // Fields that do not belong to the answer are not passed on; fields that are malformed refuse it.
  const n = calls.length;
  assert.equal((await store.commands.answer("r1", { allow: true, message: "ignored" })).ok, true);
  assert.deepEqual(sent().answer, { allow: true }, "a message belongs to a refusal");
  for (const bad of [
    { allow: true, choice: "0" }, { allow: true, choice: -1 }, { allow: true, choice: 1.5 }, { allow: true, choice: null },
    { allow: true, mode: "bypassPermissions" }, { allow: true, mode: "plan" },
    { allow: true, answers: "Pear" }, { allow: true, answers: ["Pear"] }, { allow: true, answers: { q: 1 } }, { allow: true, answers: { q: ["a", 2] } },
    { allow: false, choice: 0 }, { allow: false, mode: "acceptEdits" }, { allow: false, answers: { q: "a" } },
    { allow: "true", choice: 0 }, { choice: 0 },
  ]) {
    const r = await store.commands.answer("r1", bad);
    assert.equal(r.ok, false, JSON.stringify(bad));
  }
  assert.equal(calls.length, n + 1, "only the one good answer above reached the server");
});

test("a question, a plan and a suggestion are answered through the store against the fake adapter", async (t) => {
  const adapter = createAdapter({ delayMs: 5 });
  const opened = [];
  const open = adapter.open.bind(adapter);
  adapter.open = (o) => (opened.push(open(o)), opened.at(-1));
  const { store, cwd } = await boot(t, { adapter });
  assert.equal((await store.commands.start({ cwd })).ok, true);
  const decisions = () => opened[0].decisions;
  const wait = (fn) => waitFor(fn, { timeoutMs: 4000 });

  // A question: refused until every question has an answer, then answered.
  await store.commands.prompt("question");
  await wait(() => store.getState().requests[0]?.type === "question");
  let req = store.getState().requests[0];
  assert.equal(req.questions.length, 2);
  const refused = await store.commands.answer(req.requestId, { allow: true, answers: { [req.questions[0].question]: "Pear" } });
  assert.equal(refused.ok, false, "the server refuses an incomplete answer");
  assert.equal(store.getState().requests.length, 1, "and the request stays open");
  const r1 = await store.commands.answer(req.requestId, { allow: true, answers: { [req.questions[0].question]: "Pear", [req.questions[1].question]: ["Cream", "Nuts"] } });
  assert.equal(r1.ok, true, r1.error);
  await wait(() => store.getState().phase === "finished");
  assert.match(store.getState().items.filter((i) => i.type === "reply").at(-1).text, /Pear/);

  // A plan approved with edits accepted: the mode changes.
  await store.commands.prompt("plan");
  await wait(() => store.getState().requests[0]?.type === "plan");
  req = store.getState().requests[0];
  assert.match(req.plan, /Plan/);
  assert.equal((await store.commands.answer(req.requestId, { allow: true, mode: "acceptEdits" })).ok, true);
  await wait(() => store.getState().phase === "finished");
  assert.equal(store.getState().mode, "acceptEdits");

  // A suggestion is echoed only when chosen, and then exactly that one.
  await store.commands.prompt("suggest");
  await wait(() => store.getState().requests[0]?.suggestions.length > 0);
  req = store.getState().requests[0];
  assert.equal(req.suggestions.length, 4);
  assert.equal((await store.commands.answer(req.requestId, { allow: true, choice: 0 })).ok, true);
  await wait(() => store.getState().phase === "finished");
  assert.equal(decisions().at(-1).result.updatedPermissions.length, 1, "exactly the chosen suggestion was echoed");
  assert.equal(decisions().at(-1).result.updatedPermissions[0].destination, "localSettings");

  await store.commands.prompt("suggest");
  await wait(() => store.getState().requests[0]?.suggestions.length > 0);
  assert.equal((await store.commands.answer(store.getState().requests[0].requestId, { allow: true })).ok, true);
  await wait(() => store.getState().phase === "finished" && decisions().length === 4);
  assert.equal(decisions().at(-1).result.updatedPermissions, undefined, "a plain allow echoes nothing");
});

// ---- past sessions, resume and close (E5) --------------------------------------------------------------------

const PAST = { terminal: "f0000000-0000-4000-8000-000000000001", agent: "f0000000-0000-4000-8000-000000000002", thinking: "f0000000-0000-4000-8000-000000000003" };

test("past sessions are listed newest first, and reading one calls only GET routes and opens no stream", async (t) => {
  const { srv, store, sources, requests } = await boot(t);
  assert.equal(store.meta.get().past, null, "not listed until asked");

  await store.meta.refreshPast();
  const list = store.meta.get().past;
  assert.deepEqual(list.map((p) => p.sessionId), [PAST.agent, PAST.terminal, PAST.thinking], "newest first, as the server says");
  assert.ok(list.every((p) => p.liveId === null));
  assert.equal(store.meta.get().pastLoading, false);

  const r = await store.meta.readPast(PAST.agent);
  assert.equal(r.ok, true, r.error);
  const meta = store.meta.get();
  assert.deepEqual([meta.reading, meta.handle, meta.connection], [PAST.agent, null, "past"]);
  assert.match(meta.note, /past session/i);
  const state = store.getState();
  assert.equal(state.phase, "finished");
  assert.equal(state.agents.length, 1, "its subagent is there");
  assert.equal(state.items[0].type, "prompt");
  assert.equal(state.cwd, list[0].cwd);
  assert.deepEqual(state, await (await fetch(new URL(`/api/past/${PAST.agent}`, srv.origin), { headers: { "X-Undivided-Token": srv.token, Origin: srv.origin } })).json(), "the state is exactly what the server read");

  // Nothing is sent from a past session: there is no session to send to.
  for (const result of [await store.commands.prompt("hello"), await store.commands.interrupt(), await store.commands.answer("r1", { allow: true }), await store.commands.setMode("plan")]) assert.equal(result.ok, false);
  assert.ok(requests.every((q) => q.method === "GET"), `only GET: ${requests.filter((q) => q.method !== "GET").map((q) => q.method + q.url)}`);
  assert.equal(sources.length, 0, "no stream was opened");
  assert.equal(srv.service.list().length, 0, "nothing live was made");

  // Both past routes carry the launch token.
  for (const q of requests.filter((q) => q.url.startsWith("/api/past"))) assert.ok(q.token, `${q.url} sends the token`);
});

test("a past session that cannot be read is reported in words and leaves what was shown", async (t) => {
  const { store } = await boot(t);
  assert.equal((await store.meta.readPast("f0000000-0000-4000-8000-0000000000ff")).ok, false, "not listed");
  assert.equal((await store.meta.readPast("not-an-id")).ok, false);
  assert.match(store.meta.get().error, /./);
  assert.equal(store.meta.get().reading, null);
  assert.equal((await store.meta.readPast(PAST.thinking)).ok, true);
  store.meta.detach();
  assert.deepEqual([store.meta.get().reading, store.meta.get().connection, store.getState().items.length], [null, "none", 0], "leaving a past session clears it");
});

test("a slow read of one past session does not replace the one read after it", async (t) => {
  const { store } = await boot(t);
  const first = store.meta.readPast(PAST.terminal);
  const second = store.meta.readPast(PAST.thinking);
  await Promise.all([first, second]);
  assert.equal(store.meta.get().reading, PAST.thinking);
  assert.equal(store.getState().id, PAST.thinking);
});

test("a failed list of past sessions is said, and the old list stays", async (t) => {
  const { store, srv } = await boot(t);
  await store.meta.refreshPast();
  const before = store.meta.get().past;
  const broken = createStore({ fetch: (u, i) => (String(u).startsWith("/api/past") ? Promise.resolve(new Response(JSON.stringify({ error: "Undivided could not read the past sessions" }), { status: 502 })) : fetch(new URL(u, srv.origin), i)), token: srv.token });
  t.after(() => broken.close());
  await broken.meta.refreshPast();
  assert.equal(broken.meta.get().past, null);
  assert.match(broken.meta.get().pastError, /could not read/);
  assert.equal(before.length, 3);
});

test("resume opens a live session whose log starts with the history; a second resume goes to the live one", async (t) => {
  const { srv, store, requests, sources } = await boot(t);
  const history = (await (await fetch(new URL(`/api/past/${PAST.terminal}`, srv.origin), { headers: { "X-Undivided-Token": srv.token, Origin: srv.origin } })).json()).items;
  assert.ok(history.length >= 4);

  const r = await store.commands.resume(PAST.terminal);
  assert.equal(r.ok, true, r.error);
  assert.equal(r.existing, undefined);
  assert.equal(store.meta.get().handle, r.id);
  await waitFor(() => store.meta.get().connection === "live");
  assert.deepEqual(store.getState().items.map((i) => [i.type, i.text ?? i.label]), history.map((i) => [i.type, i.text ?? i.label]), "the history is the start of the log");
  assert.deepEqual(requests.filter((q) => q.url === "/api/sessions" && q.method === "POST").map((q) => q.method), ["POST"], "one POST, to open it");
  assert.ok(!requests.some((q) => /prompt|answer/.test(q.url)), "nothing was sent to it");
  assert.equal(srv.service.get(r.id).state.items.length, history.length, "and nothing was added on the server");

  // Again, while it is live: no second session; the store goes to the one that is open and says so.
  store.meta.detach();
  const again = await store.commands.resume(PAST.terminal);
  assert.deepEqual([again.ok, again.id, again.existing], [true, r.id, true]);
  assert.equal(store.meta.get().handle, r.id);
  assert.match(store.meta.get().notice, /already open/i);
  assert.equal(srv.service.list().length, 1);
  assert.equal(sources.length >= 2, true);
  store.meta.clearNotice();
  assert.equal(store.meta.get().notice, null);
});

test("a resume the server refuses is reported in words and attaches to nothing", async (t) => {
  const none = createAdapter({ delayMs: 5, past: [{ sessionId: "f0000000-0000-4000-8000-0000000000aa", cwd: null, title: "No folder", updatedAt: "2026-12-01T00:00:00.000Z", startedIn: null, events: [{ sessionId: "f0000000-0000-4000-8000-0000000000aa", agentId: null, parentAgentId: null, ts: "2026-12-01T00:00:01.000Z", kind: "prompt", text: "hi" }, { sessionId: "f0000000-0000-4000-8000-0000000000aa", agentId: null, parentAgentId: null, ts: "2026-12-01T00:00:02.000Z", kind: "turn_end", ok: true }] }] });
  const { store, srv } = await boot(t, { adapter: none });
  // It can be read...
  assert.equal((await store.meta.readPast("f0000000-0000-4000-8000-0000000000aa")).ok, true);
  assert.equal(store.getState().cwd, null);
  // ...but not resumed.
  const r = await store.commands.resume("f0000000-0000-4000-8000-0000000000aa");
  assert.equal(r.ok, false);
  assert.match(r.error, /folder/i);
  assert.equal(srv.service.list().length, 0);
  assert.equal((await store.commands.resume("")).ok, false);
  assert.equal((await store.commands.resume("f0000000-0000-4000-8000-0000000000ee")).ok, false, "not listed");
});

test("close ends a live session and takes it off the list; closing needs a session", async (t) => {
  const { srv, store, cwd } = await boot(t);
  assert.equal((await store.commands.close()).ok, false, "nothing is open");
  const a = (await store.commands.start({ cwd })).id;
  const b = (await store.commands.start({ cwd: tempRoot(t) })).id;
  await store.meta.refreshSessions();
  assert.equal(store.meta.get().sessions.length, 2);

  // The one that is open, then the other by its id.
  assert.equal((await store.commands.close()).ok, true);
  await waitFor(() => store.meta.get().connection === "ended");
  assert.equal(srv.service.get(b), undefined);
  assert.deepEqual(store.meta.get().sessions.map((s) => s.id), [a], "the list was refreshed");
  assert.equal((await store.commands.close(a)).ok, true);
  assert.deepEqual(store.meta.get().sessions, []);
  assert.equal((await store.commands.close(a)).ok, false, "already gone: said, not thrown");
});

test("a session that ended on its own stays readable and listed until it is closed", async (t) => {
  const adapter = createAdapter({ delayMs: 5 });
  const opened = [];
  const open = adapter.open.bind(adapter);
  adapter.open = (o) => (opened.push(open(o)), opened.at(-1));
  const { srv, store, cwd } = await boot(t, { adapter });
  const { id } = await store.commands.start({ cwd });
  await store.commands.prompt("hello there");
  await waitFor(() => store.getState().phase === "finished", { timeoutMs: 4000 });
  const items = store.getState().items.length;

  await opened[0].close(); // the adapter stops by itself
  await waitFor(() => store.meta.get().connection === "ended");
  assert.match(store.meta.get().note, /ended/);
  assert.equal(store.getState().items.length, items, "what was said is still there");

  // A page that comes later finds it too.
  store.meta.detach();
  store.meta.attach(id);
  await waitFor(() => store.meta.get().connection === "ended");
  assert.equal(store.getState().items.length, items);
  await store.meta.refreshSessions();
  assert.deepEqual(store.meta.get().sessions.map((s) => [s.id, s.ended]), [[id, true]]);

  assert.equal((await store.commands.close()).ok, true);
  assert.equal(srv.service.get(id), undefined);
  assert.deepEqual(store.meta.get().sessions, []);
});

test("an ended session the server has dropped is reported as gone, as for any session", async (t) => {
  const { store } = await boot(t);
  store.meta.attach("s-dropped");
  await waitFor(() => ["gone", "reconnecting"].includes(store.meta.get().connection));
  await waitFor(() => store.meta.get().connection === "gone", { timeoutMs: 4000 });
  assert.match(store.meta.get().note, /no longer running/);
});

// ---- E4: the composer's calls (images, file names, slash commands) -------------------------------------------

/** A store whose calls are recorded with their bodies, against a session it has only a handle for. */
function recordedStore(t, { reply = { ok: true } } = {}) {
  const calls = [];
  const store = createStore({
    fetch: async (url, init = {}) => {
      calls.push({ url: String(url), method: init.method ?? "GET", token: init.headers?.["X-Undivided-Token"] ?? null, body: init.body ? JSON.parse(init.body) : null });
      return { ok: true, status: 200, json: async () => reply };
    },
    EventSource: class { addEventListener() {} close() {} },
    token: "tok",
  });
  t.after(() => store.close());
  store.meta.attach("s1");
  return { store, calls };
}
const PNG = Buffer.from("not really a picture but enough bytes for a test").toString("base64");

test("a prompt with an image goes with its type and data, and the state's prompt item says one image was attached", async (t) => {
  const { srv, store, cwd } = await boot(t);
  const { id } = await store.commands.start({ cwd });
  const r = await store.commands.prompt("what is this", { images: [{ mediaType: "image/png", base64: PNG }] });
  assert.equal(r.ok, true, r.error);
  await waitFor(() => store.getState().items.some((i) => i.type === "prompt"));
  const item = store.getState().items.find((i) => i.type === "prompt");
  assert.equal(item.text, "what is this");
  assert.deepEqual(item.images, [{ mediaType: "image/png", bytes: Buffer.from(PNG, "base64").length }]);
  assert.ok(!JSON.stringify(store.getState()).includes(PNG), "the state never carries the picture");
  await waitFor(() => store.getState().phase === "finished", { timeoutMs: 8000 });
  assert.deepEqual(store.getState(), srv.service.get(id).state);
});

test("an image alone is a prompt; nothing at all is not", async (t) => {
  const { store, cwd } = await boot(t);
  await store.commands.start({ cwd });
  assert.equal((await store.commands.prompt("", { images: [{ mediaType: "image/png", base64: PNG }] })).ok, true);
  await waitFor(() => store.getState().items.some((i) => i.type === "prompt" && i.images?.length === 1));
  const none = await store.commands.prompt("   ", { images: [] });
  assert.equal(none.ok, false);
  assert.match(none.error, /nothing to send/i);
});

test("only the type and data of an image are sent, and only when there is one", async (t) => {
  const { store, calls } = recordedStore(t);
  await store.commands.prompt("hi");
  assert.deepEqual(calls.at(-1).body, { text: "hi" }, "no images key without images");
  await store.commands.prompt("look", { images: [{ mediaType: "image/gif", base64: "AAAA", name: "cat.gif", file: { big: true } }] });
  assert.deepEqual(calls.at(-1).body, { text: "look", images: [{ mediaType: "image/gif", base64: "AAAA" }] });
  assert.equal(calls.at(-1).token, "tok");
  const bad = await store.commands.prompt("x", { images: "nope" });
  assert.equal(bad.ok, false);
  const bad2 = await store.commands.prompt("x", { images: [{ mediaType: "image/png" }] });
  assert.equal(bad2.ok, false);
  assert.equal(calls.length, 2, "nothing malformed was sent");
});

test("a bad image is refused by the server in words, nothing is sent to the session, and the store says so", async (t) => {
  const { srv, store, cwd } = await boot(t);
  const { id } = await store.commands.start({ cwd });
  const r = await store.commands.prompt("see", { images: [{ mediaType: "image/bmp", base64: PNG }] });
  assert.equal(r.ok, false);
  assert.match(r.error, /image 1/);
  assert.match(r.error, /image\/png/);
  assert.equal(store.meta.get().error, r.error);
  const six = await store.commands.prompt("many", { images: Array.from({ length: 6 }, () => ({ mediaType: "image/png", base64: PNG })) });
  assert.equal(six.ok, false);
  assert.match(six.error, /at most 5/);
  assert.ok(!srv.service.get(id).state.items.some((i) => i.type === "prompt"), "nothing reached the session");
});

test("the file names come with the launch token, for the open session, and are only names", async (t) => {
  const { srv, store, requests, cwd } = await boot(t);
  fs.mkdirSync(path.join(cwd, "src"));
  fs.writeFileSync(path.join(cwd, "src", "app.js"), "secret contents");
  fs.writeFileSync(path.join(cwd, "notes.txt"), "more");
  const { id } = await store.commands.start({ cwd });

  const r = await store.commands.files("app");
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(r.files, ["src/app.js"]);
  assert.equal(r.truncated, false);
  const call = requests.filter((q) => q.url.includes("/files")).at(-1);
  assert.equal(call.url, `/api/sessions/${id}/files?q=app`);
  assert.equal(call.method, "GET");
  assert.equal(call.token, srv.token, "the token goes with it");
  assert.ok(!JSON.stringify(r).includes("secret contents"));
  assert.equal(store.meta.get().error, null, "a lookup that works leaves no error");

  const all = await store.commands.files("");
  assert.deepEqual(all.files.sort(), ["notes.txt", "src/app.js"]);
  await store.commands.files("a b&c/é");
  assert.ok(requests.at(-1).url.endsWith("?q=a%20b%26c%2F%C3%A9"), "the query is encoded");
});

test("a file lookup that fails says why and does not raise the page's error banner", async (t) => {
  const { srv, store, cwd } = await boot(t);
  const noSession = await store.commands.files("x");
  assert.equal(noSession.ok, false);
  assert.match(noSession.error, /no session/i);
  await store.commands.start({ cwd });
  const dotdot = await store.commands.files("../etc");
  assert.equal(dotdot.ok, false);
  assert.match(dotdot.error, /\.\./);
  assert.equal(store.meta.get().error, null, "the picker shows it; the banner does not");

  const noToken = createStore({ fetch: (url, init = {}) => fetch(new URL(url, srv.origin), { ...init, headers: { ...init.headers, Origin: srv.origin } }), EventSource: class { addEventListener() {} close() {} }, token: null });
  t.after(() => noToken.close());
  noToken.meta.attach(store.meta.get().handle);
  const refused = await noToken.commands.files("x");
  assert.equal(refused.ok, false);
  assert.match(refused.error, /token/i);
});

test("a command that stays in the terminal is refused with the command named, nothing is sent, and the words are the caller's to keep", async (t) => {
  const { srv, store, cwd } = await boot(t);
  const { id } = await store.commands.start({ cwd });
  const r = await store.commands.prompt("/doctor");
  assert.equal(r.ok, false);
  assert.match(r.error, /terminal/i);
  assert.match(r.error, /\/doctor/);
  assert.equal(store.meta.get().error, r.error);
  const again = await store.commands.prompt("/checkup now please");
  assert.equal(again.ok, false, "an alias too");
  assert.match(again.error, /terminal/i);
  assert.ok(!srv.service.get(id).state.items.some((i) => i.type === "prompt"), "nothing reached the session");
});

test("a command the SDK reports is sent as typed, and one it does not report is plain text", async (t) => {
  const { store, cwd } = await boot(t);
  await store.commands.start({ cwd });
  assert.equal((await store.commands.prompt("/hello there")).ok, true);
  await waitFor(() => store.getState().items.some((i) => i.type === "reply" && /Hello, there/.test(i.text)), { timeoutMs: 4000 });
  assert.equal(store.getState().items.find((i) => i.type === "prompt").text, "/hello there");
  await waitFor(() => store.getState().phase === "finished");
  assert.equal((await store.commands.prompt("/nosuchthing")).ok, true);
  await waitFor(() => store.getState().items.filter((i) => i.type === "prompt").length === 2);
});

test("the session's commands are read once it is open, with the token, less those that stay in the terminal", async (t) => {
  const { srv, store, requests, cwd } = await boot(t);
  assert.equal(store.meta.get().sessionCommands, null);
  await store.meta.loadCommands();
  assert.equal(store.meta.get().sessionCommands, null, "no session, nothing to ask");

  await store.meta.loadCapabilities();
  const { id } = await store.commands.start({ cwd });
  await store.meta.loadCommands();
  const names = store.meta.get().sessionCommands.map((c) => c.name);
  assert.deepEqual([...names].sort(), ["clear", "compact", "context", "hello", "usage"]);
  assert.ok(!names.includes("doctor"), "a command that stays in the terminal is not offered");
  assert.deepEqual(names.sort(), store.meta.get().capabilities.commands.map((c) => c.name).sort());
  assert.equal(store.meta.get().sessionCommands.find((c) => c.name === "hello").argumentHint, "<word>");
  const call = requests.find((q) => q.url === `/api/sessions/${id}/commands`);
  assert.equal(call.token, srv.token);

  store.meta.attach("another");
  assert.equal(store.meta.get().sessionCommands, null, "another session has its own list");
  store.meta.detach();
  assert.equal(store.meta.get().sessionCommands, null);
});

test("a commands list that cannot be read leaves the adapter's list in use and says nothing", async (t) => {
  const { store } = recordedStore(t, { reply: { error: "no" } });
  await store.meta.loadCommands();
  assert.equal(store.meta.get().sessionCommands, null);
  assert.equal(store.meta.get().error, null);
});

// ---- the status through the store -------------------------------------

test("a background task is stopped through the store: its id goes to the stop route with the token, and nothing else is sent", async (t) => {
  const { store, calls } = recordedStore(t);
  const r = await store.commands.stopTask("bg-1");
  assert.equal(r.ok, true);
  assert.equal(calls.at(-1).url, "/api/sessions/s1/stop-task");
  assert.equal(calls.at(-1).method, "POST");
  assert.equal(calls.at(-1).token, "tok");
  assert.deepEqual(calls.at(-1).body, { taskId: "bg-1" });
  const n = calls.length;
  for (const bad of ["", "   ", undefined, null, 5, {}, ["a"]]) {
    const no = await store.commands.stopTask(bad);
    assert.equal(no.ok, false, JSON.stringify(bad));
    assert.match(no.error, /task/i);
  }
  assert.equal(calls.length, n, "nothing malformed was sent");
  const none = createStore({ fetch: async () => ({ ok: true, status: 200, json: async () => ({}) }), EventSource: class { addEventListener() {} close() {} }, token: "tok" });
  t.after(() => none.close());
  assert.match((await none.commands.stopTask("bg-1")).error, /no session/i);
});

test("a background task is listed, stopped through the store, and an unknown one is refused in words", async (t) => {
  const { srv, store, cwd } = await boot(t, { adapter: createAdapter({ delayMs: 5, backgroundMs: 60_000 }) });
  const { id } = await store.commands.start({ cwd });
  assert.equal((await store.commands.prompt("background")).ok, true);
  await waitFor(() => store.getState().background.some((b) => b.running), { timeoutMs: 4000 });
  const [task] = store.getState().background;
  assert.deepEqual([task.kind, task.running], ["bash", true]);

  const unknown = await store.commands.stopTask("not-a-task");
  assert.equal(unknown.ok, false);
  assert.match(unknown.error, /no such|unknown|not/i);
  assert.equal(store.meta.get().error, unknown.error, "the page's banner says it");
  assert.equal(store.getState().background[0].running, true, "nothing was stopped");

  const stopped = await store.commands.stopTask(task.id);
  assert.equal(stopped.ok, true, stopped.error);
  await waitFor(() => store.getState().background.every((b) => !b.running));
  assert.equal(store.getState().background.length, 1, "it stays listed, marked ended");
  const again = await store.commands.stopTask(task.id);
  assert.equal(again.ok, false, "an ended task cannot be stopped again");
  await waitFor(() => store.getState().phase === "finished");
  assert.deepEqual(store.getState(), srv.service.get(id).state);
});

test("the task list, cost, context, plan and limits reach the client's state through the store, as the server has them", async (t) => {
  const { srv, store, cwd } = await boot(t);
  const { id } = await store.commands.start({ cwd });
  await store.commands.prompt("tasks");
  await waitFor(() => store.getState().phase === "finished" && store.getState().tasks.length === 3, { timeoutMs: 6000 });
  assert.deepEqual(store.getState().tasks.map((x) => x.status), ["completed", "in_progress", "pending"]);

  assert.equal(store.getState().context, null, "not known before a turn reports it");
  assert.equal(store.getState().usage, null);
  assert.equal(store.getState().account, null);
  await store.commands.prompt("status");
  await waitFor(() => store.getState().phase === "finished" && store.getState().context && store.getState().usage && store.getState().account, { timeoutMs: 6000 });
  const s = store.getState();
  assert.ok(s.context.used > 0 && s.context.max > s.context.used);
  assert.equal(s.usage.turns, 1);
  assert.deepEqual(Object.keys(s.account), ["plan"], "the plan name and nothing else about the account");

  await store.commands.prompt("limit");
  await waitFor(() => store.getState().limits, { timeoutMs: 6000 });
  assert.equal(typeof store.getState().limits.text, "string");
  await waitFor(() => store.getState().phase === "finished");
  assert.deepEqual(store.getState(), srv.service.get(id).state);
});

test("compact and clear are ordinary prompts: exactly the command, a marker in the log, and a session that still takes a message", async (t) => {
  const { store, calls } = recordedStore(t);
  await store.commands.prompt("/compact");
  assert.deepEqual(calls.at(-1).body, { text: "/compact" });
  assert.equal(calls.at(-1).url, "/api/sessions/s1/prompt");
  await store.commands.prompt("/clear");
  assert.deepEqual(calls.at(-1).body, { text: "/clear" });

  const { srv, store: live, cwd } = await boot(t);
  const { id } = await live.commands.start({ cwd });
  await live.commands.prompt("status");
  await waitFor(() => live.getState().phase === "finished" && live.getState().context, { timeoutMs: 6000 });
  const before = live.getState().context.used;
  assert.equal((await live.commands.prompt("/compact")).ok, true);
  await waitFor(() => live.getState().items.some((i) => i.type === "compacted") && live.getState().phase === "finished", { timeoutMs: 6000 });
  const marker = live.getState().items.find((i) => i.type === "compacted");
  assert.equal(marker.trigger, "manual");
  assert.ok(marker.before > marker.after && live.getState().context.used < before);

  await live.commands.prompt("tasks");
  await waitFor(() => live.getState().tasks.length === 3 && live.getState().phase === "finished", { timeoutMs: 6000 });
  assert.equal((await live.commands.prompt("/clear")).ok, true);
  await waitFor(() => live.getState().items.some((i) => i.type === "cleared") && live.getState().phase === "finished", { timeoutMs: 6000 });
  assert.deepEqual(live.getState().tasks, [], "a new conversation has no list");
  assert.equal(live.meta.get().handle, id, "the page's address still names the same session");
  assert.equal((await live.commands.prompt("hello again")).ok, true, "and it takes the next message");
  await waitFor(() => live.getState().items.filter((i) => i.type === "prompt").some((i) => i.text === "hello again") && live.getState().phase === "finished");
  assert.deepEqual(live.getState(), srv.service.get(id).state);
});

// ---- the session acts through the store (rename, fork, rewind) -------------------

const promptsOf = (state) => state.items.filter((i) => i.type === "prompt" && i.agentId === null);
const onDisk = (cwd, name) => (fs.existsSync(path.join(cwd, name)) ? fs.readFileSync(path.join(cwd, name), "utf8") : null);

/**
 * A live session on the fake that has had these messages, one turn each; a write that asks is allowed. With `writeFiles` the
 * fake writes (and a rewind restores) real files, in the test's own temp folder only.
 */
async function sessionWith(t, texts, { writeFiles = false, adapter } = {}) {
  const rig = await boot(t, { adapter: adapter ?? createAdapter({ delayMs: 5, writeFiles }) });
  const started = await rig.store.commands.start({ cwd: rig.cwd });
  assert.equal(started.ok, true, started.error);
  for (const text of texts) {
    const had = promptsOf(rig.store.getState()).length;
    assert.equal((await rig.store.commands.prompt(text)).ok, true);
    let answered = null;
    await waitFor(() => {
      const s = rig.store.getState();
      const r = s.requests[0];
      if (r && r.requestId !== answered) {
        answered = r.requestId;
        rig.store.commands.answer(r.requestId, { allow: true });
      }
      return s.phase === "finished" && promptsOf(s).length === had + 1;
    }, { timeoutMs: 6000 });
  }
  return { ...rig, handle: started.id, live: rig.srv.service.get(started.id) };
}

const promptIds = (state) => promptsOf(state).map((p) => p.promptId);

test("rename: the open session is renamed through its own route, with the token, and its title and the list follow", async (t) => {
  const { store, requests, handle } = await sessionWith(t, ["first words"]);
  const r = await store.commands.rename("Fix the build");
  assert.equal(r.ok, true, r.error);
  assert.equal(r.title, "Fix the build");
  const call = requests.filter((c) => c.method === "POST" && c.url.endsWith("/title")).at(-1);
  assert.equal(call.url, `/api/sessions/${handle}/title`);
  assert.ok(call.token, "the launch token went with it");
  await waitFor(() => store.getState().title === "Fix the build");
  await store.meta.refreshSessions();
  assert.equal(store.meta.get().sessions.find((s) => s.id === handle).title, "Fix the build", "the list of live sessions has it");
});

test("rename: the server's refusal comes back in its words, the title is left as it was, and no banner is raised", async (t) => {
  const { store } = await sessionWith(t, ["first words"]);
  const was = store.getState().title;
  const empty = await store.commands.rename("   ");
  assert.equal(empty.ok, false);
  assert.match(empty.error, /empty/i, "Undivided's own check, in its own words");
  const long = await store.commands.rename("x".repeat(201));
  assert.equal(long.ok, false);
  assert.match(long.error, /200/);
  const lines = await store.commands.rename("two\nlines");
  assert.equal(lines.ok, false);
  assert.match(lines.error, /one line/i);
  assert.equal(store.getState().title, was, "nothing was renamed");
  assert.equal(store.meta.get().error, null, "the words belong next to the field, not in the page's banner");
  const notText = await store.commands.rename(undefined);
  assert.equal(notText.ok, false, "never throws");
});

test("rename: a session that has not had its first message cannot be renamed, in the server's words", async (t) => {
  const { store, cwd } = await boot(t);
  assert.equal((await store.commands.start({ cwd })).ok, true);
  const r = await store.commands.rename("Early");
  assert.equal(r.ok, false);
  assert.match(r.error, /first prompt/i);
  assert.equal((await boot(t).then((x) => x.store.commands.rename("No session"))).ok, false, "no session open, nothing sent");
});

test("rename: a past session in the list is renamed by its id, and the list shows the new title", async (t) => {
  const { store, requests } = await boot(t);
  await store.meta.refreshPast();
  const [first] = store.meta.get().past;
  const r = await store.commands.rename("Renamed from the list", { sessionId: first.sessionId });
  assert.equal(r.ok, true, r.error);
  const call = requests.filter((c) => c.url.includes("/title")).at(-1);
  assert.equal(call.url, `/api/past/${first.sessionId}/title`);
  assert.ok(call.token);
  assert.equal(store.meta.get().past.find((p) => p.sessionId === first.sessionId).title, "Renamed from the list", "the list was read again");
  const bad = await store.commands.rename("", { sessionId: first.sessionId });
  assert.equal(bad.ok, false);
  assert.match(bad.error, /empty/i);
  const unknown = await store.commands.rename("Who", { sessionId: "f0000000-0000-4000-8000-0000000000ff" });
  assert.equal(unknown.ok, false);
  assert.ok(unknown.error.length > 5, "an unknown session is refused in words");
  const notAnId = await store.commands.rename("Who", { sessionId: "../etc" });
  assert.equal(notAnId.ok, false);
  assert.equal(requests.filter((c) => c.url.includes("..")).length, 0, "an id of the wrong shape is never put in a path");
});

test("rename: a live session in the list is renamed through its handle, and the session being read through its id", async (t) => {
  const { store, requests, handle } = await sessionWith(t, ["first words"]);
  await store.meta.refreshSessions();
  const row = store.meta.get().sessions.find((s) => s.id === handle);
  const r = await store.commands.rename("From the list", { liveId: handle, sessionId: row.sessionId });
  assert.equal(r.ok, true, r.error);
  assert.equal(requests.filter((c) => c.url.endsWith("/title")).at(-1).url, `/api/sessions/${handle}/title`);

  store.meta.detach();
  const pastId = "f0000000-0000-4000-8000-000000000001";
  assert.equal((await store.meta.readPast(pastId)).ok, true);
  const named = await store.commands.rename("Read and renamed");
  assert.equal(named.ok, true, named.error);
  assert.equal(requests.filter((c) => c.url.endsWith("/title")).at(-1).url, `/api/past/${pastId}/title`);
  assert.equal(store.getState().title, "Read and renamed", "the session being read shows it at once");
  assert.equal(store.meta.get().reading, pastId, "and is still the one being read");
});

test("fork: the open session is forked at its latest point; the page moves to the new one and says the original is kept", async (t) => {
  const { srv, store, handle, live } = await sessionWith(t, ["alpha", "beta"]);
  const originalId = store.getState().id;
  const before = JSON.stringify(live.state.items);
  const r = await store.commands.fork();
  assert.equal(r.ok, true, r.error);
  assert.notEqual(r.id, handle);
  assert.equal(store.meta.get().handle, r.id, "the page follows the new session");
  assert.match(store.meta.get().notice, /original/i);
  assert.match(store.meta.get().notice, /kept/i);
  await waitFor(() => store.getState().forkedFrom);
  assert.deepEqual(store.getState().forkedFrom, { sessionId: originalId, at: null });
  assert.deepEqual(promptsOf(store.getState()).map((p) => p.text), ["alpha", "beta"], "everything, at the latest point");
  assert.equal(JSON.stringify(live.state.items), before, "the original is as it was");
  assert.equal(srv.service.get(handle).ended, false, "and still open");
  await store.meta.refreshSessions();
  assert.ok(store.meta.get().sessions.some((s) => s.id === handle), "listed beside the fork");
});

test("fork: before an earlier prompt it holds what came before it; the first prompt has nothing before it, in the server's words", async (t) => {
  const { store, handle, requests } = await sessionWith(t, ["alpha", "beta", "gamma"]);
  const [p1, p2] = promptIds(store.getState());
  const refused = await store.commands.fork({ at: p1 });
  assert.equal(refused.ok, false);
  assert.match(refused.error, /first prompt/i);
  assert.equal(store.meta.get().handle, handle, "nothing moved");
  assert.equal(store.meta.get().error, null, "said next to the control, not in the banner");
  const r = await store.commands.fork({ at: p2 });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(requests.filter((c) => c.method === "POST" && c.url === "/api/sessions").at(-1).url, "/api/sessions");
  await waitFor(() => store.getState().forkedFrom?.at === p2);
  assert.deepEqual(promptsOf(store.getState()).map((p) => p.text), ["alpha"], "everything before the second prompt");
});

test("fork: a fork is refused mid-turn in the server's words, and a past session is forked by its id, read or listed", async (t) => {
  const { store, handle } = await sessionWith(t, ["alpha"]);
  assert.equal((await store.commands.prompt("think slow please")).ok, true);
  await waitFor(() => store.getState().phase === "working");
  const busy = await store.commands.fork();
  assert.equal(busy.ok, false);
  assert.match(busy.error, /turn/i);
  assert.equal(store.meta.get().handle, handle);
  await waitFor(() => store.getState().phase === "finished", { timeoutMs: 8000 });

  const pastId = "f0000000-0000-4000-8000-000000000001";
  const listed = await store.commands.fork({ sessionId: pastId });
  assert.equal(listed.ok, true, listed.error);
  assert.notEqual(store.meta.get().handle, handle);
  await waitFor(() => store.getState().forkedFrom?.sessionId === pastId);
  assert.equal(promptsOf(store.getState()).length, 2, "all of the past session's prompts");
  assert.match(store.meta.get().notice, /original.*kept|kept.*original/i);

  store.meta.detach();
  assert.equal((await store.meta.readPast(pastId)).ok, true);
  const second = promptsOf(store.getState())[1].promptId;
  const read = await store.commands.fork({ at: second });
  assert.equal(read.ok, true, read.error);
  assert.equal(store.meta.get().reading, null, "the page left the reading for the new live session");
  await waitFor(() => store.getState().forkedFrom?.at === second);
  assert.equal(promptsOf(store.getState()).length, 1);
});

test("fork: with no session, or none that has started, nothing is sent and the words say why", async (t) => {
  const none = recordedStore(t);
  none.store.meta.detach();
  const noSession = await none.store.commands.fork();
  assert.equal(noSession.ok, false);
  assert.match(noSession.error, /no session/i);
  const { store, cwd } = await boot(t);
  await store.commands.start({ cwd });
  const unstarted = await store.commands.fork();
  assert.equal(unstarted.ok, false);
  assert.match(unstarted.error, /message|started/i);
  const bad = await store.commands.fork({ sessionId: 5 });
  assert.equal(bad.ok, false);
});

test("rewind: the dry run names the files and the totals, with the token, and changes nothing", async (t) => {
  const { store, cwd, requests, handle } = await sessionWith(t, ["write file=a.txt text=a1", "write file=b.txt text=b1", "write file=a.txt text=a2"], { writeFiles: true });
  const [, p2] = promptIds(store.getState());
  const itemsBefore = JSON.stringify(store.getState().items);
  const look = await store.commands.rewindPreview(p2);
  assert.equal(look.ok, true, look.error);
  assert.deepEqual({ files: look.files, added: look.added, removed: look.removed, conversation: look.conversation }, { files: ["b.txt", "a.txt"], added: 1, removed: 2, conversation: true });
  const call = requests.filter((c) => c.url.includes("/rewind?")).at(-1);
  assert.equal(call.method, "GET");
  assert.equal(call.url, `/api/sessions/${handle}/rewind?to=${encodeURIComponent(p2)}`);
  assert.ok(call.token, "the file names and the log are the user's: the token goes with it");
  assert.equal(onDisk(cwd, "a.txt"), "a2");
  assert.equal(onDisk(cwd, "b.txt"), "b1");
  assert.equal(JSON.stringify(store.getState().items), itemsBefore);
  assert.equal(store.meta.get().error, null);
});

test("rewind: the first prompt cannot take the conversation back; an unknown prompt and a turn under way are refused in words, with nothing raised in the banner", async (t) => {
  const { store } = await sessionWith(t, ["write file=a.txt text=a1", "second"], { writeFiles: true });
  const [p1] = promptIds(store.getState());
  const first = await store.commands.rewindPreview(p1);
  assert.equal(first.ok, true, first.error);
  assert.equal(first.conversation, false, "nothing is before the first prompt");
  const unknown = await store.commands.rewindPreview("no-such-prompt");
  assert.equal(unknown.ok, false);
  assert.match(unknown.error, /not a prompt/i);
  assert.equal((await store.commands.rewindPreview("")).ok, false);
  assert.equal((await store.commands.rewindPreview(undefined)).ok, false);
  assert.equal(store.meta.get().error, null, "a look is a lookup: the panel says what went wrong");
  assert.equal((await store.commands.prompt("think slow please")).ok, true);
  await waitFor(() => store.getState().phase === "working");
  const busy = await store.commands.rewindPreview(p1);
  assert.equal(busy.ok, false);
  assert.match(busy.error, /turn/i);
  const refused = await store.commands.rewind({ to: p1, files: true, conversation: false, expect: ["a.txt"] });
  assert.equal(refused.ok, false);
  assert.match(refused.error, /turn/i, "the same refusal, in the server's words");
  await waitFor(() => store.getState().phase === "finished", { timeoutMs: 8000 });
});

test("rewind: nothing asked for, or no prompt, is not sent", async (t) => {
  const { store, calls } = recordedStore(t);
  const n = calls.length;
  for (const bad of [{}, { to: "p", files: false, conversation: false }, { files: true }, { to: "", files: true }, { to: "p", files: "yes" }, undefined]) {
    const r = await store.commands.rewind(bad);
    assert.equal(r.ok, false, JSON.stringify(bad));
    assert.ok(r.error.length > 5);
  }
  assert.equal(calls.length, n, "none of it reached the server");
});

test("rewind: the files alone are put back, and the log has the marker; the session stays the one the page follows", async (t) => {
  const { store, cwd, handle, requests, live } = await sessionWith(t, ["write file=a.txt text=a1", "write file=b.txt text=b1", "write file=a.txt text=a2"], { writeFiles: true });
  const [, p2] = promptIds(store.getState());
  const r = await store.commands.rewind({ to: p2, files: true, conversation: false, expect: ["b.txt", "a.txt"] });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.id, handle);
  assert.equal(r.moved, false, "the files only: the same session");
  assert.deepEqual(requests.filter((c) => c.method === "POST" && c.url.endsWith("/rewind")).length, 1);
  assert.equal(onDisk(cwd, "a.txt"), "a1");
  assert.equal(onDisk(cwd, "b.txt"), null);
  assert.equal(store.meta.get().handle, handle);
  await waitFor(() => store.getState().items.some((i) => i.type === "rewound"));
  const marker = store.getState().items.find((i) => i.type === "rewound");
  assert.deepEqual({ to: marker.to, files: marker.files, added: marker.added, removed: marker.removed }, { to: p2, files: ["b.txt", "a.txt"], added: 1, removed: 2 });
  assert.deepEqual(store.getState(), live.state, "the client's state is the server's");
  assert.equal(store.meta.get().error, null);
});

test("rewind: both go back together in a new session; the old one is kept with its marker and the page says so", async (t) => {
  const { store, cwd, handle, srv, live } = await sessionWith(t, ["write file=a.txt text=a1", "write file=b.txt text=b1", "write file=a.txt text=a2"], { writeFiles: true });
  const [, p2] = promptIds(store.getState());
  const r = await store.commands.rewind({ to: p2, files: true, conversation: true, expect: ["b.txt", "a.txt"] });
  assert.equal(r.ok, true, r.error);
  assert.notEqual(r.id, handle);
  assert.equal(r.moved, true);
  assert.equal(store.meta.get().handle, r.id, "the page follows the new session");
  assert.match(store.meta.get().notice, /original.*kept|kept.*original/i);
  assert.match(store.meta.get().notice, /before that prompt/i);
  assert.equal(onDisk(cwd, "a.txt"), "a1");
  assert.equal(onDisk(cwd, "b.txt"), null);
  await waitFor(() => store.getState().forkedFrom?.at === p2);
  assert.deepEqual(promptsOf(store.getState()).map((p) => p.text), ["write file=a.txt text=a1"], "everything before the second prompt");
  assert.equal(store.getState().items.some((i) => i.type === "rewound"), false, "the marker is in the session where the files were put back");
  assert.equal(srv.service.get(handle).ended, false, "the old session is still open");
  assert.ok(live.state.items.some((i) => i.type === "rewound"), "and has the marker");
  assert.equal(promptsOf(live.state).length, 3, "and all its conversation");
});

test("rewind: the conversation alone goes back in a new session and touches no file", async (t) => {
  const { store, cwd, handle } = await sessionWith(t, ["write file=a.txt text=a1", "write file=b.txt text=b1"], { writeFiles: true });
  const [, p2] = promptIds(store.getState());
  const r = await store.commands.rewind({ to: p2, files: false, conversation: true });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.moved, true);
  assert.notEqual(store.meta.get().handle, handle);
  assert.equal(onDisk(cwd, "a.txt"), "a1");
  assert.equal(onDisk(cwd, "b.txt"), "b1", "the files stay as they are");
  assert.match(store.meta.get().notice, /original/i);
});

test("rewind: a prompt a fork inherited has no file checkpoint: the server's words come back, and the conversation can still go back", async (t) => {
  const { store } = await sessionWith(t, ["alpha", "beta", "gamma"]);
  assert.equal((await store.commands.fork()).ok, true);
  await waitFor(() => store.getState().forkedFrom && promptsOf(store.getState()).length === 3);
  await waitFor(() => store.meta.get().connection === "live");
  const inherited = promptIds(store.getState())[1];
  const look = await store.commands.rewindPreview(inherited);
  assert.equal(look.ok, false);
  assert.match(look.error, /No file checkpoint/i);
  assert.equal(look.conversation, true, "the refusal says the conversation may still be taken back");
  const files = await store.commands.rewind({ to: inherited, files: true, conversation: false, expect: [] });
  assert.equal(files.ok, false);
  assert.match(files.error, /No file checkpoint/i);
});

test("rewind: when the files were put back and the fork then failed, the server says so and the page does not move", async (t) => {
  const adapter = createAdapter({ delayMs: 5, writeFiles: true });
  const { store, cwd, handle } = await sessionWith(t, ["write file=a.txt text=a1", "write file=b.txt text=b1"], { adapter });
  const [, p2] = promptIds(store.getState());
  adapter.forkSession = async () => {
    throw new Error("the disk is full");
  };
  const r = await store.commands.rewind({ to: p2, files: true, conversation: true, expect: ["b.txt"] });
  assert.equal(r.ok, false);
  assert.match(r.error, /files were put back/i, "the partial result is said");
  assert.match(r.error, /disk is full/);
  assert.equal(onDisk(cwd, "b.txt"), null, "and it is true");
  assert.equal(store.meta.get().handle, handle, "the page stays where it was");
  assert.equal(store.meta.get().error, null);
  await waitFor(() => store.getState().items.some((i) => i.type === "rewound"), { timeoutMs: 3000 });
});

test("the acts need the launch token: without one nothing is sent and the words say so", async (t) => {
  const calls = [];
  const store = createStore({ fetch: async (url, init = {}) => (calls.push([String(url), init.method ?? "GET"]), { ok: true, status: 200, json: async () => ({}) }), EventSource: class { addEventListener() {} close() {} }, token: null });
  t.after(() => store.close());
  store.meta.attach("s1");
  for (const run of [() => store.commands.rename("x"), () => store.commands.rewind({ to: "p", files: true }), () => store.commands.fork({ sessionId: "f0000000-0000-4000-8000-000000000001" })]) {
    const r = await run();
    assert.equal(r.ok, false);
    assert.match(r.error, /token/i);
  }
  const look = await store.commands.rewindPreview("p");
  assert.equal(look.ok, false);
  assert.equal(calls.length, 0, "nothing was sent without the token");
});

// ---- the rewind's `expect` and `more`, a changed list, `outside`, `skipped`, `left`, `unchecked`, `failed` ----
// The shapes are the server's (src/session/server.js): a dry run is { files: string[], added, removed, conversation, more?, outside?: string[] };
// a rewind takes { to, files?, conversation?, expect?, more? } and answers { id, skipped?, left?, unchecked? }; a changed list is a 409 with
// `changed: true` and the new dry run at the top level. The first group answers from a stand-in; the second runs the real server on the fake.

/** A store whose calls are recorded and whose answers are given per call: reply(call) -> { status, body }. */
function answeringStore(t, reply) {
  const calls = [];
  const store = createStore({
    fetch: async (url, init = {}) => {
      const call = { url: String(url), method: init.method ?? "GET", token: init.headers?.["X-Undivided-Token"] ?? null, body: init.body ? JSON.parse(init.body) : null };
      calls.push(call);
      const { status = 200, body = {} } = reply(call);
      return { ok: status >= 200 && status < 300, status, json: async () => body };
    },
    EventSource: class { addEventListener() {} close() {} },
    token: "tok",
  });
  t.after(() => store.close());
  store.meta.attach("s1");
  return { store, calls };
}

test("rewind: the files go with `expect`, the list exactly as the dry run gave it, and with `more` when the dry run had it", async (t) => {
  const { store, calls } = answeringStore(t, () => ({ body: { id: "s1" } }));
  const names = ["src/b.txt", "a b.txt", "/elsewhere/c.txt"];
  const r = await store.commands.rewind({ to: "p2", files: true, conversation: false, expect: names });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(calls.at(-1).body, { to: "p2", files: true, conversation: false, expect: names }, "no `more` when the dry run had none");
  assert.notEqual(calls.at(-1).body.expect, names, "a copy, so nothing the page does afterwards changes what was sent");
  const cut = await store.commands.rewind({ to: "p2", files: true, conversation: false, expect: names, more: 51 });
  assert.equal(cut.ok, true, cut.error);
  assert.deepEqual(calls.at(-1).body, { to: "p2", files: true, conversation: false, expect: names, more: 51 }, "a cut list is confirmed with the count that was cut");
  await store.commands.rewind({ to: "p2", files: true, conversation: false, expect: names, more: 0 });
  assert.equal("more" in calls.at(-1).body, false, "none cut is none sent");
  const conv = await store.commands.rewind({ to: "p2", files: false, conversation: true, more: 4 });
  assert.equal(conv.ok, true, conv.error);
  assert.equal("expect" in calls.at(-1).body, false, "the conversation alone has no file list to expect");
  assert.equal("more" in calls.at(-1).body, false, "nor a count of them");
  for (const bad of [{ expect: "a.txt" }, { expect: [1] }, { expect: [null] }, { expect: names, more: -1 }, { expect: names, more: 1.5 }, { expect: names, more: "3" }]) {
    const n = calls.length;
    const refused = await store.commands.rewind({ to: "p2", files: true, conversation: false, ...bad });
    assert.equal(refused.ok, false, JSON.stringify(bad));
    assert.equal(calls.length, n, "a list that is not a list of paths, or a count that is not a count, is not sent");
  }
});

test("rewind: a changed list is a 409 with `changed: true` and the new dry run on top: the page gets it, and nothing is sent again", async (t) => {
  const newer = { error: "The files that would change are not the ones you were shown. Nothing was put back.", changed: true, files: ["a.txt", "extra.txt", "/e/o.txt"], outside: ["/e/o.txt"], more: 3, added: 4, removed: 1, conversation: true };
  const { store, calls } = answeringStore(t, () => ({ status: 409, body: newer }));
  const r = await store.commands.rewind({ to: "p2", files: true, conversation: false, expect: ["a.txt"] });
  assert.equal(r.ok, false);
  assert.equal(r.status, 409);
  assert.match(r.error, /Nothing was put back/);
  assert.deepEqual(r.changed, { ok: true, files: ["a.txt", "extra.txt", "/e/o.txt"], outside: ["/e/o.txt"], more: 3, added: 4, removed: 1, conversation: true }, "the new list, to ask again from");
  assert.equal(calls.filter((c) => c.method === "POST").length, 1, "never resent by itself");
  assert.equal(store.meta.get().error, null, "the question shows it, not the banner");
  const noFlag = answeringStore(t, () => ({ status: 409, body: { ...newer, changed: undefined } }));
  const plain = await noFlag.store.commands.rewind({ to: "p2", files: true, conversation: false, expect: ["a.txt"] });
  assert.equal(plain.changed, undefined, "a 409 that does not say `changed` is a refusal in the server's words, not a list");
  const nested = answeringStore(t, () => ({ status: 409, body: { error: "x", preview: { files: ["a"], added: 0, removed: 0, conversation: true } } }));
  assert.equal((await nested.store.commands.rewind({ to: "p2", files: true, conversation: false, expect: [] })).changed, undefined, "a list is not looked for anywhere but the top");
});

test("rewind: a 409 that is not a changed list (a task running, another rewind under way) is the server's words and no list", async (t) => {
  for (const error of ["A background task is still running. Wait for it, or stop it, and try again.", "Another rewind or fork of this session is under way."]) {
    const { store } = answeringStore(t, () => ({ status: 409, body: { error } }));
    const r = await store.commands.rewind({ to: "p2", files: true, conversation: true, expect: ["a.txt"] });
    assert.equal(r.ok, false);
    assert.equal(r.error, error);
    assert.equal(r.changed, undefined, "there is no new list to show");
    const look = await store.commands.rewindPreview("p2");
    assert.equal(look.ok, false);
    assert.equal(look.error, error, "the dry run is refused in the same words");
  }
});

test("rewind: the dry run's `outside` and `more` are read as the server sends them: strings, a list and a count", async (t) => {
  const cut = answeringStore(t, () => ({ body: { files: ["a.txt", "/etc/x.conf"], outside: ["/etc/x.conf"], more: 12, added: 2, removed: 3, conversation: true } }));
  const one = await cut.store.commands.rewindPreview("p2");
  assert.equal(one.ok, true, one.error);
  assert.deepEqual({ files: one.files, outside: one.outside, more: one.more }, { files: ["a.txt", "/etc/x.conf"], outside: ["/etc/x.conf"], more: 12 });
  const plain = answeringStore(t, () => ({ body: { files: ["a.txt"], added: 0, removed: 0, conversation: true } }));
  const two = await plain.store.commands.rewindPreview("p2");
  assert.deepEqual({ outside: two.outside, more: two.more }, { outside: [], more: 0 }, "absent is none");
  const odd = answeringStore(t, () => ({ body: { files: ["a.txt", { path: "b.txt" }, 3], outside: "x", more: "many", added: 0, removed: 0, conversation: true } }));
  const three = await odd.store.commands.rewindPreview("p2");
  assert.deepEqual({ files: three.files, outside: three.outside, more: three.more }, { files: ["a.txt"], outside: [], more: 0 }, "what the server does not send is not made up from other shapes");
});

test("rewind: what was not restored (`skipped`, `left`) and what could not be checked (`unchecked`) come back to the page; absent, none", async (t) => {
  const some = answeringStore(t, () => ({ body: { id: "s1", skipped: 2, left: ["x/y.txt", "z.txt"], unchecked: true } }));
  const r = await some.store.commands.rewind({ to: "p2", files: true, conversation: false, expect: ["z.txt"] });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual({ skipped: r.skipped, left: r.left, unchecked: r.unchecked }, { skipped: 2, left: ["x/y.txt", "z.txt"], unchecked: true });
  const none = answeringStore(t, () => ({ body: { id: "s1" } }));
  const q = await none.store.commands.rewind({ to: "p2", files: true, conversation: false, expect: [] });
  assert.deepEqual({ skipped: q.skipped, left: q.left, unchecked: q.unchecked }, { skipped: 0, left: [], unchecked: false });
  const odd = answeringStore(t, () => ({ body: { id: "s1", skipped: "many", left: "all", unchecked: "yes" } }));
  const o = await odd.store.commands.rewind({ to: "p2", files: true, conversation: false, expect: [] });
  assert.deepEqual({ skipped: o.skipped, left: o.left, unchecked: o.unchecked }, { skipped: 0, left: [], unchecked: false }, "anything that is not a count, a list or true is not believed");
});

test("rewind: a restore that stopped partway is a 502 in the server's words, with nothing raised in the banner", async (t) => {
  const words = "Claude Code failed partway through putting the files back (disk full). Some files may have changed: look at them before going on.";
  const { store } = answeringStore(t, () => ({ status: 502, body: { error: words } }));
  const r = await store.commands.rewind({ to: "p2", files: true, conversation: true, expect: ["a.txt"] });
  assert.equal(r.ok, false);
  assert.equal(r.status, 502);
  assert.equal(r.error, words);
  assert.equal(r.changed, undefined);
  assert.equal(store.meta.get().error, null);
});

/** Runs a session's rewindFiles through `fn(real, promptId, options)`, to say what Claude Code would say. */
function throughRewind(adapter, fn) {
  const open = adapter.open.bind(adapter);
  adapter.open = (opts) => {
    const session = open(opts);
    const wrap = (s) => {
      const real = s.rewindFiles.bind(s);
      s.rewindFiles = (promptId, options = {}) => fn(real, promptId, options);
      return s;
    };
    return typeof session?.then === "function" ? session.then(wrap) : wrap(session);
  };
}

test("rewind on the real server: the fake's dry run has no `more` or `outside`, and a list that changed after the question is refused with the new one", async (t) => {
  const { store, cwd, requests } = await sessionWith(t, ["write file=a.txt text=a1", "write file=b.txt text=b1"], { writeFiles: true });
  const [, p2] = promptIds(store.getState());
  const look = await store.commands.rewindPreview(p2);
  assert.equal(look.ok, true, look.error);
  assert.deepEqual({ files: look.files, outside: look.outside, more: look.more }, { files: ["b.txt"], outside: [], more: 0 });
  assert.equal((await store.commands.prompt("write file=c.txt text=c1")).ok, true);
  let answered = null;
  await waitFor(() => {
    const s = store.getState();
    const req = s.requests[0];
    if (req && req.requestId !== answered) {
      answered = req.requestId;
      store.commands.answer(req.requestId, { allow: true });
    }
    return s.phase === "finished" && promptsOf(s).length === 3;
  }, { timeoutMs: 6000 });
  const r = await store.commands.rewind({ to: p2, files: true, conversation: false, expect: look.files, more: look.more });
  assert.equal(r.ok, false, "the question showed b.txt; c.txt came after");
  assert.equal(r.status, 409);
  assert.deepEqual(r.changed.files, ["b.txt", "c.txt"], "the new list");
  assert.equal(r.changed.ok, true);
  assert.equal(onDisk(cwd, "b.txt"), "b1", "nothing was put back");
  assert.equal(requests.filter((c) => c.method === "POST" && c.url.endsWith("/rewind")).length, 1, "and nothing was sent again");
  const again = await store.commands.rewind({ to: p2, files: true, conversation: false, expect: r.changed.files, more: r.changed.more });
  assert.equal(again.ok, true, again.error);
  assert.equal(onDisk(cwd, "b.txt"), null, "asked again with the new list, it is done");
  assert.equal(onDisk(cwd, "c.txt"), null);
});

test("rewind on the real server: a cut list, a path outside the folder, links skipped, files left: all come back and the marker says so", async (t) => {
  const adapter = createAdapter({ delayMs: 5, writeFiles: true });
  const { store, cwd } = await boot(t, { adapter });
  const many = Array.from({ length: 250 }, (_, i) => `${fs.realpathSync(cwd)}/f${String(i).padStart(3, "0")}.txt`); // as the server knows the folder
  let restored = false;
  throughRewind(adapter, async (real, promptId, options) => {
    if (options.dryRun) return { canRewind: true, files: restored ? ["/elsewhere/left.txt"] : ["/elsewhere/outside.txt", ...many], added: 5, removed: 6, skipped: 0 };
    restored = true;
    return { canRewind: true, files: [], added: 0, removed: 0, skipped: 2 };
  });
  assert.equal((await store.commands.start({ cwd })).ok, true);
  for (const text of ["first words", "second words"]) {
    const n = promptsOf(store.getState()).length + 1;
    assert.equal((await store.commands.prompt(text)).ok, true);
    await waitFor(() => store.getState().phase === "finished" && promptsOf(store.getState()).length === n);
  }
  const to = promptIds(store.getState())[1];
  const look = await store.commands.rewindPreview(to);
  assert.equal(look.ok, true, look.error);
  assert.equal(look.files.length, 200);
  assert.equal(look.more, 51);
  assert.deepEqual(look.outside, ["/elsewhere/outside.txt"]);
  const r = await store.commands.rewind({ to, files: true, conversation: false, expect: look.files, more: look.more });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual({ skipped: r.skipped, left: r.left, unchecked: r.unchecked }, { skipped: 2, left: ["/elsewhere/left.txt"], unchecked: false });
  await waitFor(() => store.getState().items.some((i) => i.type === "rewound"));
  const marker = store.getState().items.find((i) => i.type === "rewound");
  assert.equal(marker.files.length, 200);
  assert.equal(marker.more, 51);
  assert.deepEqual(marker.outside, ["/elsewhere/outside.txt"]);
  assert.equal(marker.skipped, 2);
  assert.deepEqual(marker.left, ["/elsewhere/left.txt"]);
  const noMore = await store.commands.rewind({ to, files: true, conversation: false, expect: look.files });
  assert.equal(noMore.ok, false, "a cut list confirmed without its count is a changed list");
  assert.equal(noMore.status, 409);
});

test("rewind on the real server: when the check afterwards fails the result says `unchecked`; when the restore itself fails it is a 502 and the log has a marker that says `failed`", async (t) => {
  const adapter = createAdapter({ delayMs: 5, writeFiles: true });
  const { store, cwd } = await boot(t, { adapter });
  const state = { mode: "ok" };
  throughRewind(adapter, async (real, promptId, options) => {
    if (options.dryRun) {
      if (state.mode === "unchecked" && state.restored) throw new Error("the second look failed");
      return { canRewind: true, files: ["x.txt"], added: 1, removed: 1, skipped: 0 };
    }
    if (state.mode === "failed") throw new Error("disk full");
    state.restored = true;
    return { canRewind: true, files: [], added: 0, removed: 0, skipped: 0 };
  });
  assert.equal((await store.commands.start({ cwd })).ok, true);
  for (const text of ["one", "two"]) {
    const n = promptsOf(store.getState()).length + 1;
    assert.equal((await store.commands.prompt(text)).ok, true);
    await waitFor(() => store.getState().phase === "finished" && promptsOf(store.getState()).length === n);
  }
  const to = promptIds(store.getState())[1];
  state.mode = "unchecked";
  const a = await store.commands.rewind({ to, files: true, conversation: false, expect: ["x.txt"] });
  assert.equal(a.ok, true, a.error);
  assert.equal(a.unchecked, true, "it could not be confirmed that everything was put back");
  await waitFor(() => store.getState().items.some((i) => i.type === "rewound" && i.unchecked === true));
  state.mode = "failed";
  const b = await store.commands.rewind({ to, files: true, conversation: false, expect: ["x.txt"] });
  assert.equal(b.ok, false);
  assert.equal(b.status, 502);
  assert.match(b.error, /partway/i);
  assert.equal(store.meta.get().error, null);
  await waitFor(() => store.getState().items.some((i) => i.type === "rewound" && i.failed === true));
});

test("fork: the fork starts with the original's model and effort, and never its mode; a fork of another session uses what the list knows of it", async (t) => {
  const { store, cwd, requests, srv } = await boot(t);
  const started = await store.commands.start({ cwd, mode: "acceptEdits", model: "sonnet", effort: "high" });
  assert.equal(started.ok, true, started.error);
  assert.equal((await store.commands.prompt("first words")).ok, true);
  await waitFor(() => store.getState().phase === "finished" && promptsOf(store.getState()).length === 1);
  assert.equal(store.getState().model, "sonnet");
  const original = store.meta.get().handle;
  const f = await store.commands.fork();
  assert.equal(f.ok, true, f.error);
  const sent = requests.filter((c) => c.method === "POST" && c.url === "/api/sessions").at(-1).body;
  assert.equal(sent.model, "sonnet");
  assert.equal(sent.effort, "high");
  assert.equal("mode" in sent, false, "a fork starts in the default mode, whatever the original was in");
  await waitFor(() => store.getState().forkedFrom && store.getState().model === "sonnet");
  assert.equal(store.getState().effort, "high");
  assert.equal(store.getState().mode, "default");
  assert.notEqual(store.meta.get().handle, original);

  // From the list: the session it names is not the open one, so what the page knows of it is the list's.
  await store.meta.refreshSessions();
  const listed = store.meta.get().sessions.find((s) => s.id === original);
  assert.ok(listed, "the original is in the list");
  const g = await store.commands.fork({ sessionId: listed.sessionId });
  assert.equal(g.ok, true, g.error);
  const again = requests.filter((c) => c.method === "POST" && c.url === "/api/sessions").at(-1).body;
  assert.deepEqual({ model: again.model, effort: again.effort, fork: again.fork }, { model: "sonnet", effort: "high", fork: listed.sessionId });
  assert.equal(srv.service.list().length >= 3, true);
});

test("fork: nothing is sent for a model or effort the page does not know", async (t) => {
  const { store, calls } = (() => {
    const calls = [];
    const store = createStore({
      fetch: async (url, init = {}) => (calls.push({ url: String(url), body: init.body ? JSON.parse(init.body) : null }), { ok: true, status: 200, json: async () => ({ id: "s2" }) }),
      EventSource: class { addEventListener() {} close() {} },
      token: "tok",
    });
    t.after(() => store.close());
    return { store, calls };
  })();
  const r = await store.commands.fork({ sessionId: "f0000000-0000-4000-8000-000000000001" });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(calls.find((c) => c.body).body, { fork: "f0000000-0000-4000-8000-000000000001" }, "a past session the list does not know has nothing to carry");
});

// =====================================================================================================
// Watching a session another program runs (F18), resuming one that seems held, and the changes view (F28).
// The store follows GET /api/past/:id/stream with fetch (the route needs the X-Undivided-Token header, which an EventSource cannot send),
// folds what it reads as the live stream is folded, and shows the server's own words for every refusal.
// =====================================================================================================

/** A server over a fake adapter with the registry made known: `held` is { sessionId: status }. */
async function bootHeld(t, held = { [PAST.terminal]: "busy" }, { serverOptions = {}, ...rest } = {}) {
  const adapter = createAdapter({ delayMs: 5, held, ...rest });
  const srv = await startSessionServer({ adapter, port: 0, host: "127.0.0.1", ...serverOptions });
  t.after(() => srv.close());
  const requests = [];
  const makeStore = () => {
    const fetchOnPage = (url, init = {}) => {
      requests.push({ url: String(url), method: init.method ?? "GET", token: init.headers?.["X-Undivided-Token"] ?? null, body: init.body ? JSON.parse(init.body) : null, headers: init.headers ?? {} });
      return fetch(new URL(url, srv.origin), { ...init, headers: { ...init.headers, Origin: srv.origin } });
    };
    const store = createStore({ fetch: fetchOnPage, EventSource: class { addEventListener() {} close() {} }, token: srv.token, retry: { minMs: 20, maxMs: 80 } });
    t.after(() => store.close());
    return store;
  };
  return { srv, adapter, makeStore, store: makeStore(), requests };
}

/** An event the other program writes, in the shape of the fake's `writeElsewhere`. */
const said = (kind, fields = {}) => ({ kind, ...fields });

test("watching: the past list says whether each session is held, and opening a held one follows its stream with the token in a header", async (t) => {
  const { srv, adapter, store, requests } = await bootHeld(t);
  await store.meta.refreshPast();
  const past = store.meta.get().past;
  assert.equal(past.find((p) => p.sessionId === PAST.terminal).heldElsewhere, true);
  assert.equal(past.find((p) => p.sessionId === PAST.terminal).heldStatus, "busy");
  assert.equal(past.find((p) => p.sessionId === PAST.agent).heldElsewhere, false);

  const r = await store.meta.watch(PAST.terminal);
  assert.equal(r.ok, true, r.error);
  const meta = () => store.meta.get();
  await waitFor(() => store.getState().watching === true);
  assert.equal(meta().reading, PAST.terminal);
  assert.equal(meta().handle, null, "there is no live session to send anything to");
  assert.equal(meta().watching, true);
  assert.equal(meta().watchOver, null);
  assert.equal(meta().connection, "watching");
  assert.match(store.getState().watchNote, /cannot be driven from here/);
  assert.equal(store.getState().heldElsewhere, true);
  assert.equal(store.getState().heldStatus, "busy");
  assert.ok(store.getState().items.some((i) => i.type === "prompt" && /Tidy the README/.test(i.text)), "the history is there");

  const opened = requests.find((q) => q.url === `/api/past/${PAST.terminal}/stream`);
  assert.ok(opened, "the stream route was called");
  assert.equal(opened.method, "GET");
  assert.equal(opened.token, srv.token, "the token is a header");
  assert.ok(!opened.url.includes(srv.token), "and never in the address");
  assert.ok(requests.every((q) => !q.url.includes(srv.token)));

  // What the other program writes arrives in order, once each.
  const before = store.getState().items.length;
  adapter.writeElsewhere(PAST.terminal, [said("prompt", { text: "from the terminal" }), said("text", { text: "a reply" })]);
  await waitFor(() => store.getState().items.length >= before + 2, { timeoutMs: 6000 });
  const added = store.getState().items.slice(before);
  assert.deepEqual(added.map((i) => i.type), ["prompt", "reply"]);
  assert.deepEqual(added.map((i) => i.text), ["from the terminal", "a reply"]);

  // It lets go: a held event changes the state, and the stream goes on.
  adapter.release(PAST.terminal);
  await waitFor(() => store.getState().heldElsewhere === false, { timeoutMs: 6000 });
  assert.equal(store.getState().heldStatus, undefined);
  assert.equal(meta().watching, true, "still following until told otherwise");

  // Stopping: another session opened, or the list, ends the request.
  store.meta.detach();
  assert.equal(meta().watching, false);
  assert.equal(meta().reading, null);
});

test("watching: a second writer that branched the transcript replaces the state, with a notice in the log", async (t) => {
  const { adapter, store } = await bootHeld(t);
  assert.equal((await store.meta.watch(PAST.terminal)).ok, true);
  await waitFor(() => store.getState().watching === true);
  const n = store.getState().items.length;
  adapter.branchElsewhere(PAST.terminal, 3, [said("prompt", { text: "a different turn" }), said("text", { text: "other words" })]);
  await waitFor(() => store.getState().items.some((i) => i.type === "notice"), { timeoutMs: 8000 });
  const items = store.getState().items;
  assert.ok(items.length !== n || items.some((i) => i.text === "a different turn"));
  const notice = items.find((i) => i.type === "notice");
  assert.match(notice.label, /record changed somewhere before its end/i, "the server's sentence is a line of the log");
  assert.ok(items.some((i) => i.text === "a different turn"), "the rebuilt list is what is shown");
  assert.ok(!items.some((i) => /Thanks\. Which ones\?/.test(i.text ?? "")), "and what the branch left out is gone");
  assert.equal(store.getState().watching, true);
});

/** A stream the test writes by hand, and a fetch that answers the watch route with it. */
function scripted(t, { status = 200, error = null, token = "tok", post = null } = {}) {
  const enc = new TextEncoder();
  let controller;
  const streams = [];
  const requests = [];
  const posts = [];
  const mk = () => {
    let c;
    const body = new ReadableStream({ start(x) { c = x; }, cancel() { streams.at(-1).cancelled = true; } });
    const s = { push: (text) => c.enqueue(enc.encode(text)), end: () => c.close(), fail: (e) => c.error(e), cancelled: false, body };
    streams.push(s);
    return s;
  };
  const fakeFetch = async (url, init = {}) => {
    requests.push({ url: String(url), headers: init.headers ?? {}, signal: init.signal });
    if (/\/stream$/.test(String(url))) {
      if (status !== 200) return new Response(JSON.stringify(error ?? { error: "no" }), { status, headers: { "Content-Type": "application/json" } });
      const s = mk();
      init.signal?.addEventListener("abort", () => { s.cancelled = true; try { s.end(); } catch { /* closed */ } });
      return new Response(s.body, { status: 200, headers: { "Content-Type": "text/event-stream" } });
    }
    if (String(url) === "/api/sessions" && init.method === "POST") {
      const body = JSON.parse(init.body);
      posts.push(body);
      const r = post ? post(body, posts.length) : { status: 404, body: { error: "not scripted" } };
      return new Response(JSON.stringify(r.body), { status: r.status, headers: { "Content-Type": "application/json" } });
    }
    if (String(url) === "/api/sessions") return new Response(JSON.stringify([]), { status: 200 });
    return new Response(JSON.stringify({ error: "not scripted" }), { status: 404 });
  };
  const store = createStore({ fetch: fakeFetch, EventSource: class { addEventListener() {} close() {} }, token, retry: { minMs: 5, maxMs: 10 } });
  t.after(() => store.close());
  void controller;
  return { store, streams, requests, posts };
}
const frame = (id, event, data) => `${id === null ? "" : `id: ${id}\n`}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
const WATCH_STATE = (extra = {}) => initialState({ id: PAST.terminal, title: "T", cwd: "/p", watching: true, watchNote: "WATCH NOTE", heldElsewhere: true, heldStatus: "busy", ...extra });
const promptEvent = (text, extra = {}) => ({ sessionId: PAST.terminal, agentId: null, parentAgentId: null, ts: "2026-12-07T00:00:00.000Z", kind: "prompt", text, promptId: `p-${text}`, ...extra });

test("watching: frames are read whole, split across chunks, with comments, a replaced state, a held event, a notice and an end", async (t) => {
  const { store, streams } = scripted(t);
  const watching = store.meta.watch(PAST.terminal);
  await waitFor(() => streams.length === 1);
  const s = streams[0];
  // The first frame, cut in two pieces in the middle of a line; a ping comment before it.
  const first = frame(0, "state", WATCH_STATE());
  s.push(": ping\n\n");
  s.push(first.slice(0, 25));
  await new Promise((r) => setTimeout(r, 30));
  assert.ok(!store.getState().watching, "half a frame shows nothing");
  s.push(first.slice(25));
  assert.equal((await watching).ok, true);
  await waitFor(() => store.getState().watching === true);
  assert.equal(store.getState().watchNote, "WATCH NOTE");
  assert.equal(store.meta.get().connection, "watching");

  s.push(frame(1, "event", promptEvent("one")));
  s.push(frame(1, "event", promptEvent("one"))); // seen already
  s.push(frame(2, "event", { kind: "held", heldElsewhere: true, heldStatus: "waiting" }));
  s.push(frame(3, "event", { kind: "notice", message: "A sentence of Undivided's." }));
  await waitFor(() => store.getState().items.some((i) => i.type === "notice"));
  assert.equal(store.getState().items.filter((i) => i.text === "one").length, 1, "once each");
  assert.equal(store.getState().heldStatus, "waiting", "a held event updates the held state");
  assert.equal(store.getState().items.find((i) => i.type === "notice").label, "A sentence of Undivided's.");

  // A later state frame replaces everything.
  s.push(frame(4, "state", WATCH_STATE({ heldElsewhere: false })));
  await waitFor(() => store.getState().heldElsewhere === false);
  assert.equal(store.getState().items.length, 0, "the old items are gone: the state was replaced, not merged");
  s.push(frame(5, "event", promptEvent("two")));
  await waitFor(() => store.getState().items.some((i) => i.text === "two"));

  // The end.
  s.push(frame(null, "end", { reason: "ended" }));
  await waitFor(() => store.meta.get().watching === false);
  const m = store.meta.get();
  assert.equal(m.reading, PAST.terminal, "what was last read stays on screen");
  assert.match(m.watchOver, /ended|stopped|no longer/i);
  assert.equal(m.connection, "past");
  assert.equal(store.getState().items.some((i) => i.text === "two"), true);
  assert.equal(streams.length, 1, "an end is not reconnected");
});

test("watching: the stream's frames are applied exactly as the live stream's: a gap starts over from a fresh state, and a bad frame never half-applies", async (t) => {
  const { store, streams } = scripted(t);
  void store.meta.watch(PAST.terminal);
  await waitFor(() => streams.length === 1);
  streams[0].push(frame(0, "state", WATCH_STATE()));
  await waitFor(() => store.getState().watching === true);
  streams[0].push(frame(1, "event", promptEvent("a")));
  // 2 is missing; the frame after the gap arrives in the same chunk, and must not be applied either.
  streams[0].push(frame(3, "event", promptEvent("c")) + frame(4, "event", promptEvent("c2")));
  await waitFor(() => streams.length === 2, { timeoutMs: 3000 });
  assert.ok(!store.getState().items.some((i) => /^c/.test(i.text ?? "")), "nothing after the gap was shown");
  assert.equal(streams[0].cancelled, true, "and the broken stream was let go");
  streams[1].push(frame(5, "state", WATCH_STATE()));
  await waitFor(() => store.getState().watching === true);
  // A bad frame, with good frames behind it in the same chunk and in later chunks: none of them is applied, the stream is dropped.
  streams[1].push("event: event\nid: 6\ndata: {not json\n\n" + frame(7, "event", promptEvent("after-bad")));
  await waitFor(() => streams.length === 3, { timeoutMs: 3000 });
  try { streams[1].push(frame(8, "event", promptEvent("later-on-the-broken-stream"))); } catch { /* the stream is already closed */ }
  assert.equal(streams[1].cancelled, true, "the broken stream was cancelled");
  await new Promise((r) => setTimeout(r, 40));
  const texts = store.getState().items.map((i) => i.text);
  assert.ok(!texts.includes("after-bad") && !texts.includes("later-on-the-broken-stream"), `nothing from the broken stream was applied: ${texts}`);
  streams[2].push(frame(9, "state", WATCH_STATE()));
  await waitFor(() => store.getState().watching === true);
  assert.equal(store.getState().items.length, 0, "what is shown is the fresh state");
});

test("watching: a dropped stream is followed again by itself; the new state replaces what was shown", async (t) => {
  const { store, streams, requests } = scripted(t);
  void store.meta.watch(PAST.terminal);
  await waitFor(() => streams.length === 1);
  streams[0].push(frame(0, "state", WATCH_STATE()));
  streams[0].push(frame(1, "event", promptEvent("x")));
  await waitFor(() => store.getState().items.length === 1);
  streams[0].fail(new Error("socket hang up"));
  await waitFor(() => store.meta.get().connection === "reconnecting");
  assert.match(store.meta.get().note, /lost|Trying again/i);
  assert.equal(store.meta.get().watching, true, "it is still being watched");
  await waitFor(() => streams.length === 2, { timeoutMs: 3000 });
  streams[1].push(frame(7, "state", WATCH_STATE()));
  await waitFor(() => store.meta.get().connection === "watching");
  assert.equal(store.getState().items.length, 0);
  assert.equal(store.meta.get().note, null);
  assert.ok(requests.filter((q) => /stream$/.test(q.url)).every((q) => q.headers["X-Undivided-Token"] === "tok"));
});

test("watching: a stream that ends by itself with no end frame is a drop, not an end", async (t) => {
  const { store, streams } = scripted(t);
  void store.meta.watch(PAST.terminal);
  await waitFor(() => streams.length === 1);
  streams[0].push(frame(0, "state", WATCH_STATE()));
  await waitFor(() => store.getState().watching === true);
  streams[0].end();
  await waitFor(() => streams.length === 2, { timeoutMs: 3000 });
});

test("watching: a refusal is shown in the server's words and nothing is shown as watched", async (t) => {
  for (const [status, error, check] of [
    [429, { error: "Undivided is already watching 8 sessions; stop watching one first" }, /already watching 8 sessions/],
    [409, { error: "This session is running elsewhere and Undivided is only watching it.", watching: true }, /only watching it/],
    [404, { error: "no such past session" }, /no such past session/],
  ]) {
    const { store } = scripted(t, { status, error });
    const r = await store.meta.watch(PAST.terminal);
    assert.equal(r.ok, false);
    assert.match(r.error, check, String(status));
    assert.equal(r.status, status);
    assert.equal(store.meta.get().watching, false);
    assert.equal(store.meta.get().reading, null, "the screen did not move");
    assert.match(store.meta.get().error, check, "and the banner says it in the same words");
  }
  const { store } = scripted(t);
  assert.equal((await store.meta.watch("not-an-id")).ok, false);
  const nothing = createStore({ fetch: async () => { throw new Error("must not be called"); }, EventSource: class { addEventListener() {} close() {} }, token: null });
  t.after(() => nothing.close());
  assert.match((await nothing.meta.watch(PAST.terminal)).error, /token/i);
});

test("watching: when Undivided has the session open itself, the page goes to that one, and nothing is watched", async (t) => {
  const { srv, makeStore, requests } = await bootHeld(t, { [PAST.terminal]: "busy" });
  // Undivided resumes a past session: it is now open in Undivided (a live session), and has a past record.
  const owner = makeStore();
  const resumed = await owner.commands.resume(PAST.agent);
  assert.equal(resumed.ok, true, resumed.error);
  const liveId = resumed.id;
  assert.ok(srv.service.get(liveId), "the session is open on the server");

  // Another page asks to watch it by its past id: the server answers 409 with the live id, and that is where the page goes.
  const page = makeStore();
  assert.equal(page.meta.get().handle, null);
  const r = await page.meta.watch(PAST.agent);
  assert.equal(r.ok, true, r.error);
  assert.equal(r.existing, true);
  assert.equal(r.id, liveId);
  const m = page.meta.get();
  assert.equal(m.handle, liveId, "the page is on Undivided's own session");
  assert.equal(m.reading, null);
  assert.equal(m.watching, false);
  assert.equal(m.watchOpening, null, "and no watch is waiting to open");
  assert.match(m.notice, /already open in Undivided/i, "and says so");
  const asked = requests.filter((q) => q.url === `/api/past/${PAST.agent}/stream`);
  assert.equal(asked.length, 1, "one try, which was refused");
  await waitFor(() => page.getState().id === liveId || page.getState().items !== undefined);
});

test("watching: nothing is sent while a session is watched, and the server's words are shown when something is tried", async (t) => {
  const { srv, store, makeStore, requests } = await bootHeld(t);
  assert.equal((await store.meta.watch(PAST.terminal)).ok, true);
  await waitFor(() => store.getState().watching === true);
  for (const send of [() => store.commands.prompt("hello"), () => store.commands.interrupt(), () => store.commands.answer("r", { allow: true }), () => store.commands.setMode("plan"), () => store.commands.close(), () => store.commands.stopTask("t")]) {
    const r = await send();
    assert.equal(r.ok, false);
    assert.match(r.error, /no session/i, "there is no session to send to: nothing leaves the page");
  }
  assert.ok(!requests.some((q) => q.method === "POST"), "no POST was made");
  // The server refuses a resume of a session that is being watched, in words.
  const other = makeStore();
  const r = await other.commands.resume(PAST.terminal);
  assert.equal(r.ok, false);
  assert.match(r.error, /watching/i, "the server's words");
  assert.match(other.meta.get().error, /watching/i, "shown in the banner too");
  void srv;
});

test("watching: the cap on watched sessions is shown in the server's words", async (t) => {
  const { store, makeStore } = await bootHeld(t, { [PAST.terminal]: "busy", [PAST.agent]: "idle" }, { serverOptions: { watch: { maxWatched: 1 } } });
  assert.equal((await store.meta.watch(PAST.terminal)).ok, true);
  await waitFor(() => store.getState().watching === true);
  const second = makeStore();
  const r = await second.meta.watch(PAST.agent);
  assert.equal(r.ok, false);
  assert.equal(r.status, 429);
  assert.match(r.error, /already watching 1 session/i);
  assert.match(second.meta.get().error, /already watching/i);
  assert.equal(second.meta.get().reading, null);
});

test("resume: a held session is asked about, with nothing sent that confirms it, and only an explicit confirm goes", async (t) => {
  const { store, requests } = await bootHeld(t);
  const refused = await store.commands.resume(PAST.terminal);
  assert.equal(refused.ok, false);
  assert.equal(refused.needsConfirm, true);
  assert.equal(refused.heldStatus, "busy");
  assert.match(refused.error, /another program|another process|open elsewhere|two/i, "the server's words");
  assert.equal(store.meta.get().error, null, "a question is not an error banner");
  assert.equal(store.meta.get().handle, null, "nothing was resumed");
  const first = requests.filter((q) => q.method === "POST" && q.url === "/api/sessions");
  assert.equal(first.length, 1);
  assert.ok(!("confirm" in first[0].body), "the first try carries no confirm");
  assert.deepEqual(Object.keys(first[0].body), ["resume"]);

  // Things that are not an explicit true never confirm.
  for (const nope of [{ confirm: "true" }, { confirm: 1 }, { confirm: undefined }, { confirm: false }, {}]) {
    const r = await store.commands.resume(PAST.terminal, nope);
    assert.equal(r.needsConfirm, true, JSON.stringify(nope));
  }
  assert.ok(requests.filter((q) => q.url === "/api/sessions" && q.method === "POST").every((q) => !("confirm" in q.body)), "no body carried confirm until it was true");

  const go = await store.commands.resume(PAST.terminal, { confirm: true });
  assert.equal(go.ok, true, go.error);
  assert.equal(requests.filter((q) => q.url === "/api/sessions" && q.method === "POST").at(-1).body.confirm, true);
  assert.ok(store.meta.get().handle, "the session is open in Undivided now");
});

test("resume: a session that is not held, or not known to be, is resumed with no question and no confirm", async (t) => {
  // Held elsewhere known to be false.
  const known = await bootHeld(t, { [PAST.terminal]: "busy" });
  const free = await known.store.commands.resume(PAST.agent);
  assert.equal(free.ok, true, free.error);
  assert.ok(!("confirm" in known.requests.filter((q) => q.method === "POST").at(-1).body));
  // Not known (the fake's registry out of the box): no question either.
  const adapter = createAdapter({ delayMs: 5 });
  const { store, requests } = await boot(t, { adapter });
  const r = await store.commands.resume(PAST.terminal);
  assert.equal(r.ok, true, r.error);
  assert.ok(!r.needsConfirm);
  assert.ok(!("confirm" in requests.filter((q) => q.method === "POST").at(-1).body));
});

test("resume: from the watch of that same session the watch is stopped first, since the server refuses to resume what it is watching", async (t) => {
  // Released by the other program: the resume goes through, and the page is on the live session.
  const a = await bootHeld(t);
  assert.equal((await a.store.meta.watch(PAST.terminal)).ok, true);
  await waitFor(() => a.store.getState().watching === true);
  a.adapter.release(PAST.terminal);
  await waitFor(() => a.store.getState().heldElsewhere === false, { timeoutMs: 6000 });
  const r = await a.store.commands.resume(PAST.terminal);
  assert.equal(r.ok, true, r.error);
  assert.ok(a.store.meta.get().handle, "the session is open in Undivided now");
  assert.equal(a.store.meta.get().watching, false);

  // Still held: the server's question comes back (not "only watching it"), and the page says the watch has ended.
  const b = await bootHeld(t);
  assert.equal((await b.store.meta.watch(PAST.terminal)).ok, true);
  await waitFor(() => b.store.getState().watching === true);
  const asked = await b.store.commands.resume(PAST.terminal);
  assert.equal(asked.ok, false);
  assert.equal(asked.needsConfirm, true, `the held question, not a refusal of the watch: ${asked.error}`);
  const m = b.store.meta.get();
  assert.equal(m.watching, false, "the stream was stopped");
  assert.equal(m.reading, PAST.terminal, "what was last read stays");
  assert.ok(m.watchOver, "and the page says why it is not following now");
  assert.ok(!b.requests.some((q) => q.method === "POST" && q.body?.confirm !== undefined), "nothing was confirmed by asking");
  const go = await b.store.commands.resume(PAST.terminal, { confirm: true });
  assert.equal(go.ok, true, go.error);

  // Watching one session, resuming another: the watch goes on.
  const c = await bootHeld(t, { [PAST.terminal]: "busy" });
  assert.equal((await c.store.meta.watch(PAST.terminal)).ok, true);
  await waitFor(() => c.store.getState().watching === true);
  const other = await c.store.commands.resume(PAST.agent);
  assert.equal(other.ok, true, other.error);
});

test("resume from the watch of that session: when the server's close of the watch lags, only a 409 that says watching is asked again, at most 5 times, and never with a confirm of its own", async (t) => {
  const watchingRefusal = { status: 409, body: { error: "This session is running elsewhere, and Undivided is only watching it.", watching: true } };
  const start = async (post) => {
    const h = scripted(t, { post });
    void h.store.meta.watch(PAST.terminal);
    await waitFor(() => h.streams.length === 1);
    h.streams[0].push(frame(0, "state", WATCH_STATE()));
    await waitFor(() => h.store.getState().watching === true);
    return h;
  };

  // The close reaches the server after the first two tries: the third goes through. Every try is the same body, with no confirm.
  const lag = await start((body, n) => (n <= 2 ? watchingRefusal : { status: 200, body: { id: "live-1" } }));
  const ok = await lag.store.commands.resume(PAST.terminal);
  assert.equal(ok.ok, true, ok.error);
  assert.equal(lag.posts.length, 3);
  assert.ok(lag.posts.every((b) => JSON.stringify(b) === JSON.stringify({ resume: PAST.terminal })), "the same request each time");
  assert.ok(lag.posts.every((b) => !("confirm" in b)), "never a confirm that nobody pressed");
  assert.equal(lag.streams[0].cancelled, true, "the watch was let go before the first try");
  assert.equal(lag.store.meta.get().handle, "live-1");

  // It never lets go: 1 try and 5 more, then the server's words, and still no confirm.
  const stuck = await start(() => watchingRefusal);
  const refused = await stuck.store.commands.resume(PAST.terminal);
  assert.equal(refused.ok, false);
  assert.match(refused.error, /only watching it/);
  assert.equal(stuck.posts.length, 6, "one try and five more");
  assert.ok(stuck.posts.every((b) => !("confirm" in b)));

  // A refusal that is not "watching" is not asked again: the held question comes back as it is.
  const held = await start(() => ({ status: 409, body: { error: "Another process seems to have this session open.", heldElsewhere: true, needsConfirm: true } }));
  const asked = await held.store.commands.resume(PAST.terminal);
  assert.equal(asked.needsConfirm, true);
  assert.equal(held.posts.length, 1);
  assert.ok(!("confirm" in held.posts[0]));
  const other = await start(() => ({ status: 500, body: { error: "It broke." } }));
  assert.equal((await other.store.commands.resume(PAST.terminal)).ok, false);
  assert.equal(other.posts.length, 1);

  // A "watching" refusal of a session this page was not watching is not asked again either: there is nothing of the page's own to let go of.
  const h2 = scripted(t, { post: () => watchingRefusal });
  const notMine = await h2.store.commands.resume(PAST.agent);
  assert.equal(notMine.ok, false);
  assert.equal(h2.posts.length, 1);
});

test("watching: while a watch is opening, the screen before it is gone, so nothing of it can be acted on", async (t) => {
  const { srv, store, requests } = await bootHeld(t, { [PAST.terminal]: "busy" });
  // A live session is on screen.
  const live = await store.commands.start({ cwd: tempRoot(t) });
  assert.equal(live.ok, true);
  assert.ok(store.meta.get().handle);
  // The watch is asked for; before its first state frame has arrived (the call has not been awaited) the page has no session screen.
  const opening = store.meta.watch(PAST.terminal);
  const m = store.meta.get();
  assert.equal(m.watchOpening, PAST.terminal, "the page says a watch is opening");
  assert.equal(m.handle, null, "no live session can be reached from it");
  assert.equal(m.reading, null);
  assert.equal(m.watching, false);
  const before = requests.length;
  const acted = [
    await store.commands.prompt("hello"),
    await store.commands.rename("a name"),
    await store.commands.fork({}),
    await store.commands.rewind({ promptId: "p1", choice: "both" }),
    await store.commands.close(),
  ];
  assert.ok(acted.every((r) => r.ok === false), JSON.stringify(acted));
  assert.equal(requests.slice(before).filter((q) => q.method === "POST").length, 0, "nothing was sent to the session that was on screen");
  const { mayDrive } = await import("../web/kit/watch.js");
  assert.equal(mayDrive(store.meta.get()).ok, false, "and the page's own gate says so");
  assert.equal((await opening).ok, true);
  await waitFor(() => store.getState().watching === true);
  assert.equal(store.meta.get().watchOpening, null, "it is over once the first state is in");
  assert.equal(mayDrive(store.meta.get()).ok, false, "and a watched session is still not driven");
  void srv;

  // A watch that is refused leaves nothing "opening" behind.
  const h = scripted(t, { status: 429, error: { error: "Too many sessions are being watched." } });
  const refused = await h.store.meta.watch(PAST.terminal);
  assert.equal(refused.ok, false);
  assert.equal(h.store.meta.get().watchOpening, null);
  assert.equal(mayDrive(h.store.meta.get()).ok, true);
});

test("resume: a held session that Undivided already has open is gone to, as before", async (t) => {
  const { store, requests } = await bootHeld(t, { [PAST.agent]: "idle" });
  const a = await store.commands.resume(PAST.terminal);
  assert.equal(a.ok, true, a.error);
  const again = await store.commands.resume(PAST.terminal);
  assert.equal(again.ok, true);
  assert.equal(again.existing, true);
  void requests;
});

// ---- the changes view's lookups ---------------------------------------------------------------------------------------------------

const GIT_ENV = { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid" };
const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", env: GIT_ENV, stdio: ["ignore", "pipe", "pipe"] });
const putFile = (dir, name, content) => {
  fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
  fs.writeFileSync(path.join(dir, name), content);
};
function makeRepo(t) {
  const dir = fs.realpathSync(tempRoot(t));
  git(dir, "init", "-q", "-b", "main");
  putFile(dir, "a.txt", "one\ntwo\nthree\n");
  putFile(dir, "gone.txt", "bye\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "first");
  putFile(dir, "a.txt", "ONE\ntwo\nthree\nfour\n");
  fs.rmSync(path.join(dir, "gone.txt"));
  putFile(dir, "new file & more.txt", "n1\nn2\n");
  return dir;
}
const pastIn = (sessionId, cwd) => ({ sessionId, cwd, title: "In the repo", updatedAt: "2026-12-01T00:00:00.000Z", startedIn: "terminal", events: [{ sessionId, agentId: null, parentAgentId: null, ts: "2026-12-01T00:00:00.000Z", kind: "prompt", text: "hi", promptId: "p1" }] });

test("changes: a live session's list and a file's diff are read with the token, and a past session being read has them too", async (t) => {
  const dir = makeRepo(t);
  const adapter = createAdapter({ delayMs: 5, past: [pastIn(PAST.terminal, dir)] });
  const { srv, store, requests } = await boot(t, { adapter });

  // Nothing open: nothing to look at.
  const none = await store.commands.changes();
  assert.equal(none.ok, false);
  assert.match(none.error, /no session/i);

  const started = await store.commands.start({ cwd: dir });
  assert.equal(started.ok, true, started.error);
  const list = await store.commands.changes();
  assert.equal(list.ok, true, list.error);
  assert.match(list.basis, /uncommitted/i);
  assert.equal(list.truncated, false);
  assert.deepEqual(list.files.map((f) => [f.path, f.status, f.added, f.removed]), [["a.txt", "modified", 2, 1], ["gone.txt", "deleted", 0, 1], ["new file & more.txt", "added", 2, 0]]);
  assert.ok(!("unavailable" in list));
  const call = requests.find((q) => q.url === `/api/sessions/${started.id}/changes`);
  assert.ok(call, "the live route");
  assert.equal(call.token, srv.token);
  assert.equal(store.meta.get().error, null, "a lookup never raises the banner");

  const file = await store.commands.changeFile("a.txt");
  assert.equal(file.ok, true, file.error);
  assert.equal(file.path, "a.txt");
  assert.match(file.diff, /^-one$/m);
  assert.match(file.diff, /^\+ONE$/m);
  assert.equal(file.truncated, false);
  // A name with spaces and an ampersand goes through the query intact.
  const odd = await store.commands.changeFile("new file & more.txt");
  assert.equal(odd.ok, true, odd.error);
  assert.match(odd.diff, /^\+n1$/m);
  assert.ok(requests.some((q) => q.url === `/api/sessions/${started.id}/changes/file?path=${encodeURIComponent("new file & more.txt")}`));
  assert.ok(requests.filter((q) => /changes/.test(q.url)).every((q) => q.token === srv.token && !q.url.includes(srv.token)));

  // A past session being read.
  const read = await store.meta.readPast(PAST.terminal);
  assert.equal(read.ok, true);
  const plist = await store.commands.changes();
  assert.equal(plist.ok, true, plist.error);
  assert.equal(plist.files.length, 3);
  assert.ok(requests.some((q) => q.url === `/api/past/${PAST.terminal}/changes`), "the past route");
  const pfile = await store.commands.changeFile("a.txt");
  assert.equal(pfile.ok, true);
  assert.ok(requests.some((q) => q.url === `/api/past/${PAST.terminal}/changes/file?path=a.txt`));
});

test("changes: what the server refuses is returned in its words, and never shown as a banner", async (t) => {
  const dir = makeRepo(t);
  const plain = tempRoot(t); // a folder that is not a work tree
  const adapter = createAdapter({ delayMs: 5, past: [pastIn(PAST.terminal, dir), pastIn(PAST.agent, plain)] });
  const { store } = await boot(t, { adapter });
  assert.equal((await store.commands.start({ cwd: dir })).ok, true);

  const absent = await store.commands.changeFile("not-in-the-list.txt");
  assert.equal(absent.ok, false);
  assert.equal(absent.status, 404);
  assert.ok(absent.error.length > 5, "the server's own sentence");
  for (const bad of ["../x", "/etc/passwd", "a/../../b"]) {
    const r = await store.commands.changeFile(bad);
    assert.equal(r.ok, false, bad);
    assert.equal(r.status, 400, bad);
    assert.ok(r.error);
  }
  assert.equal((await store.commands.changeFile("")).ok, false, "nothing is asked for an empty name");
  assert.equal((await store.commands.changeFile(undefined)).ok, false);
  assert.equal(store.meta.get().error, null);

  // A folder git cannot give a list for: an answer with the words, not an error; and its file route says why too.
  assert.equal((await store.meta.readPast(PAST.agent)).ok, true);
  const nogit = await store.commands.changes();
  assert.equal(nogit.ok, true);
  assert.deepEqual(nogit.files, []);
  assert.equal(typeof nogit.unavailable, "string");
  assert.ok(nogit.unavailable.length > 10, "in words");
  assert.ok(["not_a_work_tree", "no_git", "git_refused", "git_failed"].includes(nogit.reason));
  assert.match(nogit.basis, /uncommitted/i);
  const nofile = await store.commands.changeFile("a.txt");
  assert.equal(nofile.ok, false);
  assert.equal(nofile.status, 409);
  assert.equal(nofile.reason, nogit.reason);
  assert.ok(nofile.error.length > 10);
  assert.equal(store.meta.get().error, null);
});

test("changes: a list or a diff that is cut says so, and a shape that is not one is refused rather than guessed at", async (t) => {
  const dir = fs.realpathSync(tempRoot(t));
  git(dir, "init", "-q", "-b", "main");
  putFile(dir, "seed.txt", "s\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "x");
  for (let i = 0; i < 12; i++) putFile(dir, `many/f${String(i).padStart(2, "0")}.txt`, `${i}\n`);
  putFile(dir, "big.txt", `${"x".repeat(100)}\n`.repeat(30));
  const adapter = createAdapter({ delayMs: 5, past: [pastIn(PAST.terminal, dir)] });
  const { store } = await boot(t, { adapter, delayMs: 5 });
  assert.equal((await store.meta.readPast(PAST.terminal)).ok, true);
  const list = await store.commands.changes();
  assert.equal(list.ok, true);
  assert.ok(list.files.length >= 13);
  assert.equal(list.truncated, false);

  const scriptedStore = (body, status = 200) => {
    const s = createStore({ fetch: async () => new Response(JSON.stringify(body), { status }), EventSource: class { addEventListener() {} close() {} }, token: "tok" });
    t.after(() => s.close());
    s.meta.attach("sess-1");
    return s;
  };
  const cut = await scriptedStore({ basis: "b", files: [{ path: "a", status: "added", added: 1, removed: 0 }], truncated: true }).commands.changes();
  assert.equal(cut.ok, true);
  assert.equal(cut.truncated, true);
  assert.equal((await scriptedStore({ basis: "b", files: "no" }).commands.changes()).ok, false, "files that are not a list");
  assert.equal((await scriptedStore(["x"]).commands.changes()).ok, false);
  assert.equal((await scriptedStore({ basis: 4, files: [], truncated: false }).commands.changes()).ok, false, "a basis that is not words");
  const cutDiff = await scriptedStore({ path: "a", diff: "+x\n", truncated: true }).commands.changeFile("a");
  assert.deepEqual([cutDiff.ok, cutDiff.truncated, cutDiff.binary], [true, true, false]);
  const binary = await scriptedStore({ path: "a", truncated: false, binary: true }).commands.changeFile("a");
  assert.deepEqual([binary.ok, binary.binary, binary.diff], [true, true, ""]);
  assert.equal((await scriptedStore({ path: "a", diff: 4, truncated: false }).commands.changeFile("a")).ok, false);
  const down = await scriptedStore({ nonsense: true }, 500).commands.changes();
  assert.equal(down.ok, false);
  assert.match(down.error, /500/, "when the server said nothing in words, what it was");
});

test("the store source: the watch stream is the only place a stream is read by fetch, with a header for the token", () => {
  const src = fs.readFileSync(path.join(WEB, "store.js"), "utf8");
  const code = stripComments(src);
  assert.match(code, /\/api\/past\/\$\{enc\(\w+\)\}\/stream/);
  assert.match(code, /getReader\(\)/);
  assert.match(code, /"X-Undivided-Token"/);
  assert.doesNotMatch(code, /stream\?[^`"']*token|token=/i, "no token in a URL");
});

// ---- all projects in one window ----------------------------------------------------------------

test("switching leaves the other session running", async (t) => {
  // T5. Session A is working; session B, in another folder, is chosen. A is not stopped or closed, B is shown, and choosing A
  // again shows it with what happened meanwhile.
  const { srv, store, requests, cwd } = await boot(t);
  const cwdB = tempRoot(t);
  const a = (await store.commands.start({ cwd })).id;
  await waitFor(() => store.meta.get().connection === "live");
  assert.equal((await store.commands.prompt("slow")).ok, true);
  await waitFor(() => store.getState().phase === "working");
  const seenInA = store.getState().items.length;

  // Choose B (here a new session in the other folder; choosing a listed one is the same attach).
  const b = (await store.commands.start({ cwd: cwdB })).id;
  assert.notEqual(a, b);
  await waitFor(() => store.meta.get().connection === "live" && store.getState().cwd === fs.realpathSync(cwdB));
  assert.equal(store.meta.get().handle, b, "the second is shown");
  assert.equal(srv.service.get(a).ended, false, "the first is still open on the server");
  await store.meta.refreshSessions();
  const listedA = store.meta.get().sessions.find((s) => s.id === a);
  assert.deepEqual([listedA.ended, listedA.phase], [false, "working"], "and still working, as the list says");

  // While B is shown, A finishes its turn on its own.
  await waitFor(() => srv.service.get(a).state.phase === "finished", { timeoutMs: 8000 });
  assert.ok(!requests.some((q) => q.url.startsWith(`/api/sessions/${a}/`) && /close|interrupt|answer/.test(q.url)), "nothing was sent to A to stop or close it");

  // Back to A: what happened meanwhile is there.
  store.meta.attach(a);
  await waitFor(() => store.meta.get().connection === "live" && store.getState().phase === "finished", { timeoutMs: 4000 });
  assert.equal(store.meta.get().handle, a);
  assert.ok(store.getState().items.length > seenInA, "the steps and the reply that came while B was shown");
  assert.ok(store.getState().items.some((i) => i.type === "reply"), "including the reply");
  assert.equal(store.getState().cwd, fs.realpathSync(cwd));
  assert.equal(srv.service.get(b).ended, false, "and B, left in turn, is still open");
});

test("the list of live sessions is kept current while a session is open, quietly, and a list that did not change is the same list", async (t) => {
  let live = [{ id: "s1", phase: "working", waiting: 0, ended: false }];
  let down = false;
  const timers = [];
  const store = createStore({
    fetch: async (url) => {
      if (down) throw new Error("connection refused");
      return { ok: true, status: 200, json: async () => (String(url).startsWith("/api/sessions") ? structuredClone(live) : []) };
    },
    EventSource: class { addEventListener() {} close() {} },
    token: "tok",
    setTimeout: (fn, ms) => (timers.push({ fn, ms }), timers.length),
    clearTimeout: (i) => { if (timers[i - 1]) timers[i - 1].fn = null; },
  });
  t.after(() => store.close());
  const changes = [];
  store.meta.subscribe((m) => changes.push(m.sessions));
  const stop = store.meta.keepSessionsCurrent(1500);
  const tick = async () => {
    const due = timers.filter((x) => x.fn);
    assert.equal(due.length, 1, "one refresh at a time");
    assert.equal(due[0].ms, 1500);
    const fn = due[0].fn;
    due[0].fn = null;
    fn();
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
  };
  await tick();
  const first = store.meta.get().sessions;
  assert.deepEqual(first, live);
  await tick();
  assert.equal(store.meta.get().sessions, first, "the same list, so nothing is drawn again for nothing");
  live = [{ ...live[0], phase: "waiting", waiting: 1 }];
  await tick();
  assert.equal(store.meta.get().sessions[0].phase, "waiting");
  down = true;
  await tick();
  assert.equal(store.meta.get().error, null, "a refresh that fails says nothing in the banner (the session's own connection says when Undivided is gone)");
  assert.equal(store.meta.get().sessions[0].phase, "waiting", "and the last list stays");
  stop();
  assert.equal(timers.filter((x) => x.fn).length, 0);
  store.close();
});

test("the list of live sessions: a slow read cannot overwrite a newer one, and a read that hangs does not stop the refreshing", async (t) => {
  const pending = [];
  const timers = [];
  const store = createStore({
    fetch: (url) => new Promise((resolve) => pending.push((list) => resolve({ ok: true, status: 200, json: async () => list }))),
    EventSource: class { addEventListener() {} close() {} },
    token: "tok",
    setTimeout: (fn, ms) => (timers.push({ fn, ms }), timers.length),
    clearTimeout: (i) => { if (timers[i - 1]) timers[i - 1].fn = null; },
  });
  t.after(() => store.close());
  const older = store.meta.refreshSessions();
  const newer = store.meta.refreshSessions();
  pending[1]([{ id: "new" }]);
  await newer;
  pending[0]([{ id: "old" }]);
  await older;
  assert.deepEqual(store.meta.get().sessions, [{ id: "new" }], "the newer list stays");

  // A poll whose read never answers: after its time limit the next refresh is still due.
  const stop = store.meta.keepSessionsCurrent(1000);
  const run = async () => {
    const due = timers.filter((x) => x.fn);
    for (const x of due) {
      const fn = x.fn;
      x.fn = null;
      fn();
    }
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
  };
  await run(); // the poll's read starts and hangs
  await run(); // its time limit passes
  assert.ok(timers.some((x) => x.fn && x.ms === 1000), "the next refresh is due");
  stop();
});

test("store.commands.commandsIn: a lookup of a folder's commands, with the token, that never sets the page's error banner", async (t) => {
  const { srv, store, requests, cwd } = await boot(t);
  const ok = await store.commands.commandsIn(cwd);
  assert.equal(ok.ok, true, ok.error);
  const names = ok.commands.map((c) => c.name);
  assert.ok(names.includes("hello") && names.some((n) => n.startsWith("project-")), "the folder's own list");
  assert.ok(!names.includes("doctor"));
  const call = requests.find((q) => q.url.startsWith("/api/commands?"));
  assert.equal(call.token, srv.token);
  assert.equal(new URL(call.url, "http://x").searchParams.get("cwd"), cwd);

  assert.deepEqual(await store.commands.commandsIn(""), { ok: true, commands: [] }, "no folder: nothing to ask");
  assert.equal(requests.filter((q) => q.url.startsWith("/api/commands?")).length, 1, "and nothing asked");
  const bad = await store.commands.commandsIn("relative/path");
  assert.equal(bad.ok, false);
  assert.match(bad.error, /absolute/);
  assert.equal(store.meta.get().error, null, "a lookup never sets the banner");
});
