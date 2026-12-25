// The kit (web/kit/), what every theme shares and nothing of how it looks.
//
//   T2  the answer rules are the kit's: decided in web/kit/, and every theme wires the kit's keys
//   T3  a theme cannot answer: what a theme is handed has no `answer` command and no way to the launch token
//   T4  portfolio: who waits, and where each stands
//
// T2's answer-safety cases are pressed on every theme's real page in test/themes.test.js (T8); here, that the rules live in the kit.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { inspect } from "node:util";
import { LETTER_AFTER_MS, LETTER_BEFORE_MS } from "../web/kit/request.js";
import { loadPage } from "./fake-dom.js";
import { initialState, reduce } from "../src/session/state.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WEB = path.join(ROOT, "web");
const KIT = path.join(WEB, "kit");
const kit = (name) => import(pathToFileURL(path.join(KIT, name)).href);

const T0 = Date.UTC(2026, 10, 30, 12, 0, 0);
const settle = async (n = 4) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r));
};
const same = (a, b, msg = "") => assert.ok(a === b, `${msg} (got ${inspect(a)}, wanted ${inspect(b)})`);

// ---- states and lists for the tests below -------------------------------------------------------------------------------

const live = (id, cwd, extra = {}) => ({ id, sessionId: null, title: `live in ${cwd.split("/").pop()}`, cwd, phase: "working", mode: "default", model: "haiku", effort: null, waiting: 0, ended: false, ...extra });
const metaOf = (extra = {}) => ({ handle: null, reading: null, watching: false, watchOpening: null, watchOver: null, connection: "none", note: null, attempt: 0, capabilities: { modes: ["default"], models: [{ id: "haiku", label: "Haiku" }] }, sessionCommands: null, sessions: [], past: [], pastLoading: false, pastError: null, notice: null, error: null, ...extra });
const stateOf = (extra = {}) => ({ ...initialState({}), cwd: "/work/alpha", ...extra });

test("the answer rules are the kit's", async (t) => {
  // T2. The answer-safety cases themselves run against every theme's page in test/themes.test.js (T8).
  await t.test("the rules are decided in the kit, and each theme's page wires the kit's keys", () => {
    const src = (f) => fs.readFileSync(f, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
    const keys = src(path.join(KIT, "keys.js"));
    assert.match(keys, /view\.key\(/, "the page's keys go through the view's key, which asks the kit's typing and request rules");
    assert.doesNotMatch(keys, /key\s*===\s*["'][yn]["']/i, "keys.js does not decide on y or n itself");
    assert.doesNotMatch(keys, /keydown[\s\S]{0,600}actions\s*\.\s*(resume|close|answer)/, "no key handler resumes, closes or answers");
    assert.match(src(path.join(KIT, "typing.js")), /from\s+["']\.\/request\.js["']/, "the typing guard asks the kit's own request rules");
    const themes = fs.readdirSync(WEB, { withFileTypes: true }).filter((d) => d.isDirectory() && d.name !== "kit").map((d) => d.name);
    assert.ok(themes.includes("mindfulness"));
    assert.match(src(path.join(KIT, "start.js")), /wireKeys\(\s*document\s*,/, "a theme's page wires the kit's keys"); // E3: through the kit's entry (kit.wire), which holds the call
    for (const name of themes) assert.doesNotMatch(src(path.join(WEB, name, "main.js")), /addEventListener\(\s*["']keydown["']/, `${name} has no key handler of its own`);
    // The session view is the kit's (web/kit/session.js). It takes the rules from its siblings, the kit's own
    // request, typing and guard modules; nothing it loads is a theme's; and it does not decide them itself.
    const view = src(path.join(KIT, "session.js"));
    const graph = importGraph(path.join(KIT, "session.js"));
    for (const mod of ["request", "typing", "guard"]) {
      assert.match(view, new RegExp(`from\\s+["']\\./${mod}\\.js["']`), `the view takes ${mod}.js from the kit`);
      assert.ok(graph.has(path.join(KIT, `${mod}.js`)), `web/kit/${mod}.js is what it loads`);
    }
    for (const f of graph) assert.ok(f.startsWith(KIT + path.sep) || f === path.join(WEB, "store.js"), `the view loads ${path.relative(ROOT, f)}, which is not the kit's`);
    assert.doesNotMatch(view, /function\s+(keyCommand|mayTakeFocus|pageKey|createTyping|createAnswerGuard)\b|\bkey\s*===\s*["'][yn]["']/i, "the view decides none of the rules itself");
  });
});

// ---- T3 --------------------------------------------------------------------------------------------------------------------

test("a theme cannot answer", async () => {
  // T3. What a theme is handed is the store without `answer`, and nothing in it leads to the launch token.
  const { forTheme } = await kit("store.js");
  const { createStore } = await import("../web/store.js");
  const TOKEN = "kit-test-token-7f3a";
  const posts = [];
  const fetchFn = async (url, init = {}) => {
    posts.push([String(url), init]);
    return { ok: true, status: 200, json: async () => ({}) };
  };
  const store = createStore({ fetch: fetchFn, EventSource: class { addEventListener() {} close() {} }, token: TOKEN });
  const themed = forTheme(store);

  assert.equal(typeof store.commands.answer, "function", "the store itself still has it, for the kit");
  assert.ok(!("answer" in themed.commands), "the theme's commands have no answer");
  assert.equal(themed.commands.answer, undefined);
  assert.ok(Object.isFrozen(themed) && Object.isFrozen(themed.commands), "and it cannot be put back");
  assert.throws(() => {
    themed.commands.answer = store.commands.answer;
  }, TypeError);
  assert.ok(!("answer" in themed.commands));
  for (const name of Object.keys(store.commands).filter((k) => k !== "answer")) assert.equal(typeof themed.commands[name], "function", `${name} is there`);
  for (const name of ["subscribe", "getState", "close"]) assert.equal(typeof themed[name], "function", `${name} is there`);
  assert.equal(typeof themed.meta.get, "function");
  assert.equal(themed.getState(), store.getState(), "the same state");
  assert.equal(themed.meta.get(), store.meta.get(), "the same meta");

  // Nothing reachable from what the theme holds is the token, or the full commands.
  const seen = new Set();
  const walk = (x, where) => {
    if (x === null || (typeof x !== "object" && typeof x !== "function")) {
      assert.notEqual(x, TOKEN, `the token is reachable at ${where}`);
      return;
    }
    if (seen.has(x)) return;
    seen.add(x);
    assert.notEqual(x, store.commands, `the store's own commands are reachable at ${where}`);
    assert.notEqual(x, store.commands.answer, `answer is reachable at ${where}`);
    if (typeof x === "function" && (x === Function.prototype || x === Object)) return;
    for (const k of Reflect.ownKeys(x)) {
      if (typeof x === "function" && (k === "caller" || k === "arguments")) continue;
      const d = Object.getOwnPropertyDescriptor(x, k);
      if ("value" in d) walk(d.value, `${where}.${String(k)}`);
    }
    const proto = Object.getPrototypeOf(x);
    if (proto && proto !== Object.prototype && proto !== Function.prototype) walk(proto, `${where}.__proto__`);
  };
  walk(themed, "theme");
  const words = JSON.stringify(themed.meta.get()) + JSON.stringify(themed.getState());
  assert.ok(!words.includes(TOKEN), "nor in the state or meta");

  // The theme's commands still work, through the store.
  const r = await themed.commands.interrupt();
  assert.equal(r.ok, false, "no session is open, so the store says so in words");
  assert.equal(posts.length, 0);
  store.close();
});

// ---- T4 --------------------------------------------------------------------------------------------------------------------

test("portfolio: who waits, and where each stands", async () => {
  // T4. Sessions in three projects, some waiting on the user.
  const P = await kit("portfolio.js");
  const { phaseWords } = await import("../web/kit/format.js");
  const sid = (n) => `eeeeeeee-0000-4000-8000-${String(n).padStart(12, "0")}`;
  const iso = (h) => new Date(Date.UTC(2026, 10, 30, 12) - h * 3600_000).toISOString();
  const liveList = [
    live("LA", "/work/alpha", { title: "shown here", phase: "waiting", waiting: 1, sessionId: sid(1) }),
    live("LB", "/work/beta", { title: "beta waits", phase: "waiting", waiting: 2 }),
    live("LC", "/work/beta", { title: "beta works", phase: "working" }),
    live("LD", "/work/gamma", { title: "gamma ended but had asked", phase: "waiting", waiting: 1, ended: true }),
    live("LE", "/work/gamma", { title: "gamma finished", phase: "finished" }),
    live("LF", "/work/gamma", { title: "gamma failed", phase: "failed" }),
    live("LG", "/work/delta", { title: null, phase: "waiting", waiting: 1, sessionId: sid(7) }),
  ];
  const past = [
    { sessionId: sid(1), cwd: "/work/alpha", title: "alpha, as the record says", updatedAt: iso(1), liveId: "LA" },
    { sessionId: sid(7), cwd: "/work/delta", title: "delta from its record", updatedAt: iso(2), liveId: "LG" },
    { sessionId: sid(8), cwd: "/work/alpha", title: "an old one", updatedAt: iso(30), liveId: null },
  ];
  const meta = metaOf({ handle: "LA", connection: "live", sessions: liveList, past });

  // waitingElsewhere: only those waiting on the user, not the one shown, not ended, not working, finished or failed.
  const waiting = P.waitingElsewhere(meta, "LA");
  assert.deepEqual(waiting.map((w) => w.id), ["LB", "LG"]);
  assert.deepEqual(waiting[0], { id: "LB", cwd: "/work/beta", title: "beta waits", words: "Waiting on you (2 requests waiting)" });
  assert.deepEqual(waiting[1], { id: "LG", cwd: "/work/delta", title: "delta from its record", words: "Waiting on you (1 request waiting)" }, "the title the list shows");
  assert.deepEqual(P.waitingElsewhere(meta, null).map((w) => w.id), ["LA", "LB", "LG"], "with none shown, every one waiting");
  assert.deepEqual(P.waitingElsewhere(metaOf({ sessions: null }), null), [], "no list yet: none");
  assert.deepEqual(P.waitingElsewhere(null, null), []);

  // projects: every project with its sessions, as the list groups them.
  const projects = P.projects({ live: liveList, past });
  assert.deepEqual(projects.map((g) => g.name), ["alpha", "beta", "delta", "gamma"], "every project, each once");
  const alpha = projects.find((g) => g.cwd === "/work/alpha");
  assert.deepEqual(alpha.sessions.map((s) => s.title), ["alpha, as the record says", "an old one"], "live first, then newest");
  assert.equal(alpha.sessions[0].liveId, "LA");
  assert.equal(projects[0].cwd !== null, true);
  assert.deepEqual(P.projects({ live: [], past: [] }), []);
  assert.deepEqual(projects, P.groupRows(P.sessionRows({ live: liveList, past })).map(({ cwd, name, rows }) => ({ cwd, name, sessions: rows })), "the same grouping the list uses");

  // standing: the bar's phase words, what was last asked and last said.
  const fold = (events, init = {}) => events.reduce((s, e) => reduce(s, { ts: null, ...e }), { ...initialState({}), ...init });
  const s1 = fold([
    { kind: "prompt", text: "first question" },
    { kind: "text", text: "first answer" },
    { kind: "turn_end", ok: true },
    { kind: "prompt", text: "second question" },
    { kind: "tool", callId: "c1", name: "Bash", detail: "ls", input: { command: "ls" } },
    { kind: "text", text: "a subagent says this", agentId: "ag1" },
    { kind: "prompt", text: "a subagent was asked this", agentId: "ag1" },
  ]);
  const st = P.standing(s1);
  assert.deepEqual(st, { phaseWords: phaseWords(s1), lastAsked: "second question", lastSaid: "first answer", saidSince: false, saying: false }, "the session's own words, not a subagent's");
  assert.equal(st.phaseWords.word, "Working");
  const s2 = fold([{ kind: "request", requestId: "x", type: "tool", tool: "Bash", input: {} }], { phase: "working" });
  assert.equal(P.standing(s2).phaseWords.word, "Waiting on you");
  const s3 = fold([{ kind: "prompt", text: "go" }, { kind: "turn_end", ok: false }]);
  assert.deepEqual(P.standing(s3), { phaseWords: phaseWords(s3), lastAsked: "go", lastSaid: null, saidSince: false, saying: false });
  assert.equal(P.standing(s3).phaseWords.word, "Stopped");
  const s4 = P.standing({ ...fold([{ kind: "prompt", text: "go" }, { kind: "text", text: "old" }, { kind: "turn_end", ok: true }, { kind: "prompt", text: "", images: [{ mediaType: "image/png" }] }, { kind: "prompt", text: "a report", source: "task-notification" }]), live: { text: "writing no", thinking: "" } });
  assert.deepEqual([s4.lastAsked, s4.lastSaid, s4.saidSince, s4.saying], ["(image)", "writing no", true, true], "what you asked, not what nobody typed; and what it is saying now");
  const { summaryWords } = await kit("phase.js");
  assert.equal(summaryWords({ phase: "failed", turnOk: false, waiting: 0 }), "Stopped by an error", "the list tells a turn that ended from one step that failed");
  assert.equal(summaryWords({ phase: "failed", turnOk: null, waiting: 0 }), "Failed step");
  assert.deepEqual(P.standing(initialState({})), { phaseWords: { word: "Ready", detail: "No message has been sent yet." }, lastAsked: null, lastSaid: null, saidSince: false, saying: false });

});

// ---- T5 --------------------------------------------------------------------------------------------------------------------

/** Every module `file` imports, and theirs, as absolute paths (static imports and exports only: the kit has no other kind). */
function importGraph(file, seen = new Set()) {
  if (seen.has(file)) return seen;
  seen.add(file);
  const code = fs.readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
  for (const m of code.matchAll(/\b(?:import|export)\s+(?:[\w*{}\s,$]+?\s+from\s+)?["']([^"']+)["']/g)) importGraph(path.resolve(path.dirname(file), m[1]), seen);
  return seen;
}

test("the kit builds a session on a bare page", async (t) => {
  // T5. A page with no session markup at all: a body and one container. The kit builds the session's parts, the page puts them
  // in its container in an order of its own, and states arrive. Nothing from a theme's folder is loaded.
  for (const entry of ["session.js", "keys.js"]) {
    for (const f of importGraph(path.join(KIT, entry))) assert.ok(f.startsWith(KIT + path.sep) || f === path.join(WEB, "store.js"), `web/kit/${entry} loads ${path.relative(ROOT, f)}`);
  }
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: T0 });
  const savedPerf = Object.getOwnPropertyDescriptor(globalThis, "performance");
  Object.defineProperty(globalThis, "performance", { value: { now: () => Date.now() - T0 + 1000 }, configurable: true, writable: true });
  const page = loadPage('<!doctype html><html><head><title>bare</title></head><body><div id="theme"></div></body></html>').install();
  // The acts under a prompt use four DOM calls the page stand-in does not have; they are added for this test, as a browser has them
  // and taken away after.
  const proto = Object.getPrototypeOf(page.document.createElement("div"));
  const added = [];
  for (const [name, desc] of Object.entries({
    firstElementChild: { get() { return this.children[0] ?? null; } },
    lastElementChild: { get() { return this.children.at(-1) ?? null; } },
    getClientRects: { value() { return this.checkVisibility() && this.isConnected ? [this.getBoundingClientRect()] : []; } },
    replaceWith: { value(node) { const parent = this.parentNode; if (parent && node !== this) { parent.insertBefore(node, this); parent._drop(this); } } },
  })) if (!(name in proto)) (Object.defineProperty(proto, name, { configurable: true, ...desc }), added.push(name));
  t.after(() => {
    for (const name of added) delete proto[name];
    page.uninstall();
    Object.defineProperty(globalThis, "performance", savedPerf);
  });
  const doc = page.document;
  assert.equal(doc.getElementById("prompt"), null, "no session markup on the page");

  const { buildSession, createSessionView, sessionActions } = await kit("session.js");
  const { wireKeys } = await kit("keys.js");
  const parts = buildSession(doc);
  for (const [name, part] of Object.entries(parts)) {
    assert.ok(part && part.nodeType === 1, `${name} is an element`);
    assert.equal(part.parentNode, null, `${name} is not placed by the kit`);
  }
  const box = doc.getElementById("theme");
  // The theme's own order: the conversation, the request and the message box first, the rest after.
  box.append(parts.log, parts.request, parts.composer);
  for (const part of Object.values(parts)) if (!part.parentNode) box.append(part);

  // A stand-in store: what was sent to it is recorded.
  const sent = [];
  let state = stateOf({ title: "a bare session" });
  let meta = metaOf({ handle: "L1", connection: "live", sessions: [live("L1", "/work/alpha")] });
  const store = {
    getState: () => state,
    meta: { get: () => meta },
    commands: new Proxy({}, { get: (_, name) => async (...args) => (sent.push([name, ...args]), { ok: true }) }),
  };
  let view = null;
  const actions = { ...sessionActions(store, () => view), files: async () => ({ ok: true, files: [] }), loadCommands: () => {} };
  view = createSessionView(parts, actions);
  wireKeys(doc, { view, actions });
  const settle = async () => {
    for (let i = 0; i < 4; i++) await new Promise((r) => setImmediate(r));
  };
  const clock = async (ms) => {
    t.mock.timers.tick(ms);
    await settle();
  };
  const press = async (key, mods = {}, target = doc.activeElement ?? doc.body) => {
    target.dispatchEvent({ type: "keydown", bubbles: true, key, code: "", ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, repeat: false, isComposing: false, target, ...mods });
    if (!mods.repeat && !mods.down) target.dispatchEvent({ type: "keyup", bubbles: true, key, code: "", target }); // `down: true`: it is not let go
    await settle();
  };
  const show = (events) => {
    for (const e of events) state = reduce(state, { ts: null, ...e });
    view.update(state, meta);
  };
  const $ = (id) => doc.getElementById(id);

  // The conversation.
  show([{ kind: "prompt", text: "look at the logs", promptId: "p-1" }, { kind: "text", text: "There are two logs." }, { kind: "turn_end", ok: true }]);
  const log = page.text(parts.log);
  assert.match(log, /look at the logs/, "what was asked is in the conversation");
  assert.match(log, /There are two logs\./, "and what was said");
  assert.equal($("phase").textContent, "Finished", "the bar says where the session stands");

  // A request, while the cursor is in the conversation: it is shown and takes the cursor; y answers it only after its half second.
  $("log").focus();
  show([{ kind: "prompt", text: "tidy up", promptId: "p-2" }, { kind: "request", requestId: "q1", type: "tool", tool: "Bash", input: { command: "rm a.log" }, title: null, description: "Remove a log", suggestions: [] }]);
  assert.ok(parts.request.checkVisibility(), "the request is shown");
  assert.match(page.text(parts.request), /The agent wants to run a command\./, "what it wants, in a sentence");
  assert.match(page.text(parts.request), /It has not run yet\./, "and what has not happened");
  assert.match(page.text(parts.request), /rm a\.log/);
  same(doc.activeElement, parts.request, "from the conversation, the request takes the cursor");
  await press("y");
  assert.deepEqual(sent.filter((c) => c[0] === "answer"), [], "y at once answers nothing");
  await clock(600);
  await press("Enter");
  assert.deepEqual(sent.filter((c) => c[0] === "answer"), [], "Enter never answers");
  // In the message box: neither y nor anything typed answers it; Ctrl+. goes to it and answers nothing.
  $("prompt").focus();
  await press("y");
  await press("n");
  await press(".", { ctrlKey: true });
  same(doc.activeElement, parts.request, "Ctrl+. from the message box goes to the request");
  assert.deepEqual(sent.filter((c) => c[0] === "answer"), [], "nothing typed in the box answered");
  await clock(2100);
  await press("y");
  await clock(LETTER_AFTER_MS);
  assert.deepEqual(sent.filter((c) => c[0] === "answer"), [["answer", "q1", { allow: true }]], "y allows it, through the kit");
  await press("y");
  assert.equal(sent.filter((c) => c[0] === "answer").length, 1, "once");
  show([{ kind: "request_closed", requestId: "q1" }]);
  assert.ok(!parts.request.checkVisibility(), "answered, it goes");

  // The message box: Enter sends what is in it.
  $("prompt").focus();
  $("prompt").value = "and now the readme";
  await press("Enter", {}, $("prompt"));
  assert.deepEqual(sent.filter((c) => c[0] === "prompt"), [["prompt", "and now the readme", { images: [] }]], "Enter sent the message");
  assert.equal($("prompt").value, "", "and the box is empty for the next");
});

// ---- the kit's session, with what a theme might forget -------------------------------------------------------------------------

const PART_NAMES = ["bar", "pastBar", "watchBar", "agents", "status", "statusSay", "limits", "acts", "changes", "log", "queue", "request", "composer", "error", "notice", "heldq"];

/**
 * A bare page (`body` is the theme's own markup) with the kit's session on it, built with `options` and no others. `place` names the
 * parts the theme puts on the page (all, by default); the rest are passed and never placed. Nothing from a theme's folder is loaded.
 */
async function bareSession(t, { body = '<div id="theme"></div>', place = PART_NAMES, options, build = true } = {}) {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: T0 });
  const savedPerf = Object.getOwnPropertyDescriptor(globalThis, "performance");
  Object.defineProperty(globalThis, "performance", { value: { now: () => Date.now() - T0 + 1000 }, configurable: true, writable: true });
  const page = loadPage(`<!doctype html><html><head><title>bare</title></head><body>${body}</body></html>`).install();
  const proto = Object.getPrototypeOf(page.document.createElement("div"));
  const added = [];
  for (const [name, desc] of Object.entries({
    firstElementChild: { get() { return this.children[0] ?? null; } },
    lastElementChild: { get() { return this.children.at(-1) ?? null; } },
    getClientRects: { value() { return this.checkVisibility() && this.isConnected ? [this.getBoundingClientRect()] : []; } },
    replaceWith: { value(node) { const parent = this.parentNode; if (parent && node !== this) { parent.insertBefore(node, this); parent._drop(this); } } },
  })) if (!(name in proto)) (Object.defineProperty(proto, name, { configurable: true, ...desc }), added.push(name));
  t.after(() => {
    for (const name of added) delete proto[name];
    page.uninstall();
    Object.defineProperty(globalThis, "performance", savedPerf);
  });
  const doc = page.document;
  const K = await kit("session.js");
  const { wireKeys } = await kit("keys.js");
  const parts = K.buildSession(doc);
  for (const name of place) doc.getElementById("theme").append(parts[name]);
  const sent = [];
  let state = stateOf({ title: "a bare session" });
  const meta = metaOf({ handle: "L1", connection: "live", sessions: [live("L1", "/work/alpha")] });
  const store = { getState: () => state, meta: { get: () => meta }, commands: new Proxy({}, { get: (_, name) => async (...args) => (sent.push([name, ...args]), { ok: true }) }) };
  let view = null;
  const actions = { ...K.sessionActions(store, () => view), files: async () => ({ ok: true, files: [] }), loadCommands: () => {} };
  const make = () => K.createSessionView(parts, actions, options);
  if (!build) return { doc, parts, make, K };
  view = make();
  wireKeys(doc, { view, actions });
  const settle = async () => {
    for (let i = 0; i < 4; i++) await new Promise((r) => setImmediate(r));
  };
  return {
    doc, parts, view, sent,
    answers: () => sent.filter((c) => c[0] === "answer"),
    $: (id) => doc.getElementById(id),
    show(events) {
      for (const e of events) state = reduce(state, { ts: null, ...e });
      view.update(state, meta);
    },
    async clock(ms) {
      t.mock.timers.tick(ms);
      await settle();
    },
    async press(key, mods = {}, target = doc.activeElement ?? doc.body) {
      target.dispatchEvent({ type: "keydown", bubbles: true, key, code: "", ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, repeat: false, isComposing: false, target, ...mods });
      if (!mods.repeat && !mods.down) target.dispatchEvent({ type: "keyup", bubbles: true, key, code: "", target }); // `down: true`: it is not let go
      await settle();
    },
  };
}
const TOOL_REQUEST = { kind: "request", requestId: "q1", type: "tool", tool: "Bash", input: { command: "rm a.log" }, title: null, description: "Remove a log", suggestions: [] };

test("with no typing option, any box the theme has is a typing place: a request never takes it, and y and n never answer from it or soon after it", async (t) => {
  const p = await bareSession(t, { body: '<div id="theme"></div><textarea id="notes"></textarea>' });
  p.show([{ kind: "prompt", text: "look", promptId: "p-1" }, { kind: "text", text: "Looked." }, { kind: "turn_end", ok: true }]);
  const notes = p.$("notes");
  notes.focus();
  p.show([{ kind: "prompt", text: "tidy", promptId: "p-2" }, TOOL_REQUEST]);
  same(p.doc.activeElement, notes, "the request arrived with the cursor in the theme's own box: it stayed there");
  await p.clock(600);
  await p.press("y");
  await p.press("n");
  assert.deepEqual(p.answers(), [], "y and n typed in the box answer nothing");
  // A key in the box, then the cursor leaves it: y within 2 seconds answers nothing.
  await p.press("a");
  notes.blur();
  same(p.doc.activeElement, p.doc.body, "the cursor left the box");
  await p.press("y");
  await p.clock(1500);
  await p.press("y");
  assert.deepEqual(p.answers(), [], "within 2 seconds of a key in the box");
  // After 2 seconds, with the cursor on the request, y answers it, once.
  await p.clock(LETTER_BEFORE_MS);
  p.parts.request.focus();
  await p.press("y");
  await p.clock(LETTER_AFTER_MS);
  await p.press("y");
  await p.clock(LETTER_AFTER_MS);
  assert.deepEqual(p.answers(), [["answer", "q1", { allow: true }]], "y answers once");
});

test("a malformed typing place fails when the session view is made, saying what is wrong", async (t) => {
  const p = await bareSession(t, { build: false });
  const { createSessionView } = p.K;
  const throwsWith = (options, re) => assert.throws(() => createSessionView(p.parts, {}, options), (e) => e instanceof TypeError && re.test(e.message), `throws ${re}`);
  throwsWith({ typing: "the list" }, /^createSessionView: options\.typing must be a list/);
  throwsWith({ typing: [null] }, /^createSessionView: options\.typing\[0\]/);
  throwsWith({ typing: [{ node: p.doc.body, words: "here" }] }, /^createSessionView: options\.typing\[0\]\.typing/);
  throwsWith({ typing: [{ typing: { inside() {}, hasFocus() {}, sinceKey() {}, reset() {} }, node: null, words: "here" }] }, /^createSessionView: options\.typing\[0\]\.node/);
  throwsWith({ typing: [{ typing: { inside() {}, hasFocus() {}, sinceKey() {}, reset() {} }, node: p.doc.body, words: "" }] }, /^createSessionView: options\.typing\[0\]\.words/);
});

test("every part must be passed to the session view, and the error names the missing ones", async (t) => {
  const p = await bareSession(t, { build: false });
  const { agents, changes, ...rest } = p.parts;
  assert.ok(agents && changes);
  assert.throws(() => p.K.createSessionView(rest, {}), (e) => e instanceof TypeError && e.message === "createSessionView: missing parts: agents, changes. Every part must be passed; a part a theme does not show may stay unplaced or hidden.");
  assert.throws(() => p.K.createSessionView({ ...rest, agents, changes: null }, {}), /missing parts: changes\./);
});

test("a part passed but never placed on the page breaks nothing: a request is answered and a message sent", async (t) => {
  const p = await bareSession(t, { place: ["bar", "log", "request", "composer"] });
  for (const name of PART_NAMES.filter((n) => !["bar", "log", "request", "composer"].includes(n))) assert.equal(p.parts[name].isConnected, false, `${name} is not on the page`);
  p.show([{ kind: "prompt", text: "look", promptId: "p-1" }, { kind: "text", text: "Looked." }, { kind: "turn_end", ok: true }]);
  p.$("log").focus();
  p.show([{ kind: "prompt", text: "tidy", promptId: "p-2" }, TOOL_REQUEST]);
  same(p.doc.activeElement, p.parts.request, "the request took the cursor from the conversation");
  await p.clock(2100); // the page's first focus went into the message box: its 2 seconds are over
  await p.press("y");
  await p.clock(LETTER_AFTER_MS);
  assert.deepEqual(p.answers(), [["answer", "q1", { allow: true }]]);
  p.show([{ kind: "request_closed", requestId: "q1" }, { kind: "turn_end", ok: true }]);
  p.$("prompt").focus();
  p.$("prompt").value = "next";
  await p.press("Enter", {}, p.$("prompt"));
  assert.deepEqual(p.sent.filter((c) => c[0] === "prompt"), [["prompt", "next", { images: [] }]]);
  p.show([{ kind: "prompt", text: "next", promptId: "p-3" }, { kind: "tasks", tasks: [] }, { kind: "turn_end", ok: true }]);
});

// ---- the kit itself, held to the client's rules -------------------------------------------------------------------------

test("the kit reaches only the store and itself, talks to no server, and draws no HTML", () => {
  const files = fs.readdirSync(KIT).filter((f) => f.endsWith(".js")).map((f) => path.join(KIT, f));
  assert.ok(files.length >= 6, "the kit's modules are there");
  const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
  for (const file of files) {
    const rel = path.relative(ROOT, file);
    const code = strip(fs.readFileSync(file, "utf8"));
    for (const m of code.matchAll(/\b(?:import|export)\s+(?:[\w*{}\s,$]+?\s+from\s+)?["']([^"']+)["']|\bimport\s*\(\s*["']([^"']+)["']\s*\)/g)) {
      const spec = m[1] ?? m[2];
      const target = path.resolve(path.dirname(file), spec);
      assert.ok(target === path.join(WEB, "store.js") || target.startsWith(KIT + path.sep), `${rel} imports ${spec}: the kit reaches only the store and itself, never a theme`);
    }
    assert.doesNotMatch(code, /\bimport\s*\(\s*[^"'\s)]/, `${rel}: no computed import`);
    for (const banned of [/\bfetch\b/, /\bEventSource\b/, /\bXMLHttpRequest\b/, /\bWebSocket\b/, /\bsendBeacon\b/, /\binnerHTML\b/, /\bouterHTML\b/, /\binsertAdjacentHTML\b/, /\bdocument\s*\.\s*write/, /\beval\s*\(/, /\bnew\s+Function\b/, /X-Undivided-Token/, /undivided-token/, /\bemail\b|organi[sz]ation|accountUuid/i, /position:\s*sticky/, /\.style\b/]) {
      assert.doesNotMatch(code, banned, `${rel} must not use ${banned.source}`);
    }
  }
});

test("the kit's files parse", async () => {
  for (const f of fs.readdirSync(KIT).filter((x) => x.endsWith(".js"))) {
    try {
      await kit(f);
    } catch (err) {
      assert.ok(!(err instanceof SyntaxError), `web/kit/${f}: ${err.message}`);
    }
  }
});

test("cutWords: cut between two words, and never inside a character", async () => {
  const { cutWords } = await kit("format.js");
  assert.equal(cutWords("short  and\nsweet", 40), "short and sweet");
  assert.equal(cutWords("one two three four", 12), "one two…");
  assert.equal(cutWords("one two, three", 10), "one two…", "no comma before the dots");
  assert.equal(cutWords("half a wor", 40, { more: true }), "half a…", "what goes on ends on a whole word");
  assert.equal(cutWords("x".repeat(50), 10), `${"x".repeat(9)}…`);
  assert.equal(cutWords(`${"x".repeat(8)}\u{1F600}${"x".repeat(20)}`, 10), `${"x".repeat(8)}…`);
  assert.equal(cutWords(null), "");
});
