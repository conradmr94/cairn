// Mindfulness's page, built as the browser builds it, for the tests of it (mindfulness.test.js, moments.test.js): on the page stand-in (fake-dom.js), over
// the real store, fed by a stand-in server (fetch and EventSource) and a clock that moves only when told. It has no layout, no style and no canvas.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadPage, FakeElement } from "./fake-dom.js";
import { initialState } from "../src/session/state.js";
import { LETTER_AFTER_MS } from "../web/kit/request.js";
import { createAdapter } from "../src/adapter/fake.js";

const THEME = path.join(path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."), "web", "mindfulness");

// The four DOM calls the page stand-in does not have, as test/themes.test.js adds them.
for (const [name, desc] of Object.entries({
  firstElementChild: { get() { return this.children[0] ?? null; } },
  lastElementChild: { get() { return this.children.at(-1) ?? null; } },
  getClientRects: { value() { return this.checkVisibility() && this.isConnected ? [this.getBoundingClientRect()] : []; } },
  replaceWith: { value(node) { const parent = this.parentNode; if (parent && node !== this) { parent.insertBefore(node, this); parent._drop(this); } } },
})) if (!(name in FakeElement.prototype)) Object.defineProperty(FakeElement.prototype, name, { configurable: true, ...desc });

export const T0 = Date.UTC(2026, 10, 30, 12, 0, 0);
export const TOKEN = "mindfulness-test-token";
export const HOUR = 3600_000;
export const settle = async (n = 6) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r));
};
let built = 0;

export const live = (id, cwd, extra = {}) => ({ id, sessionId: null, title: `live in ${cwd.split("/").pop()}`, cwd, phase: "working", mode: "default", model: "haiku", effort: null, waiting: 0, ended: false, waitingFor: null, ...extra });
export const PAST_GAMMA = "eeeeeeee-0000-4000-8000-000000000003";
export const pastRow = (sessionId, cwd, title, hoursAgo) => ({ sessionId, cwd, title, updatedAt: new Date(T0 - hoursAgo * HOUR).toISOString(), startedIn: null, liveId: null, heldElsewhere: false });
export const request = (extra = {}) => ({ requestId: "q1", type: "tool", tool: "Write", input: { file_path: "notes.txt", content: "hello" }, title: null, description: null, suggestions: [], questions: null, plan: null, agentId: null, ts: null, ...extra });
export const item = (id, type, text) => ({ id, type, agentId: null, text, promptId: type === "prompt" ? `p-${id}` : undefined, ts: null });

/**
 * The page and the stand-in server around it. `sessions` and `past` are what the server's lists say, and can be changed;
 * `states` is the state each session's stream sends (by live id or past id). Everything POSTed is recorded.
 * `lines` is what the server has kept of the person's own lines (null: a server with no such route); what is PUT is kept there and recorded in `puts`.
 * `written` stands in for the window's sessionStorage (null: there is none).
 * `connections` is a real store of connections (src/connections.js); the stand-in answers its routes from it as the server does.
 */
export async function mindful(t, { search = "", sessions = [], past = [], states = {}, reduceMotion = false, storage = null, connections = null, canChange = true, fakeAgent = false, narrow = false, lines = { projects: {}, sessions: {} }, linesAfter = null, written = null } = {}) {
  t.mock.timers.reset();
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: T0 });
  const html = fs.readFileSync(path.join(THEME, "index.html"), "utf8");
  const page = loadPage(html);
  const doc = page.document;
  const meta = doc.createElement("meta");
  meta.setAttribute("name", "undivided-token");
  meta.setAttribute("content", TOKEN);
  doc.head.append(meta);
  if (fakeAgent) {
    const mark = doc.createElement("meta");
    mark.setAttribute("name", "undivided-fake");
    doc.head.append(mark);
  }
  page.install();
  page.setNarrow(narrow);
  if (reduceMotion) {
    const plainMedia = globalThis.matchMedia;
    Object.defineProperty(globalThis, "matchMedia", {
      configurable: true, writable: true,
      value: (q) => (/prefers-reduced-motion:\s*reduce/.test(q) ? { matches: true, media: q, addEventListener() {}, removeEventListener() {} } : plainMedia(q)),
    });
  }

  const fake = createAdapter({ connections });
  const caps = await fake.capabilities();
  const posts = [];
  const commandAsks = []; // the folders GET /api/commands was asked about
  const answers = { commands: (cwd) => fake.commandsIn(cwd) }; // what the stand-in says of a folder's commands (a test may slow or change it)
  const sources = [];
  const lists = { sessions, past };
  const puts = [];
  const json = (status, body) => ({ ok: status < 400, status, json: async () => structuredClone(body) });
  const stateFor = (id) => states[id] ?? { ...initialState({ id, cwd: "/work/alpha", mode: "default", model: "haiku" }), phase: "working" };
  const fetchFn = async (url, init = {}) => {
    const u = String(url);
    // Undivided was started again: this page's token is of the launch before.
    if (answers.restarted && init.headers?.["X-Undivided-Token"]) return json(403, { error: "a valid X-Undivided-Token is required" });
    if (answers.dirs && u.startsWith("/api/dirs")) return json(200, await answers.dirs(u));
    if (u === "/api/lines" && lines) {
      if (answers.linesDown) return json(503, { error: "not now" });
      await linesAfter; // a test may make them slow to come
      if (init.method === "PUT") {
        const { cwd, sessionId, ...change } = JSON.parse(init.body);
        puts.push({ cwd, sessionId, ...change });
        const at = cwd !== undefined ? (lines.projects[cwd] ??= {}) : (lines.sessions[sessionId] ??= {});
        if (change.visit) at.lastHere = Date.now();
        for (const k of ["next", "here"]) if (k in change) change[k] === null ? delete at[k] : (at[k] = { text: change[k], at: Date.now() });
      }
      return json(200, lines);
    }
    if (init.method === "POST") {
      const body = init.body === undefined ? null : JSON.parse(init.body);
      posts.push({ url: u, body });
      const act = connections && /^\/api\/connections(?:\/(use|remove))?$/.exec(u);
      if (act) {
        try {
          return json(200, { ...(await (act[1] ? connections[act[1]](body.name) : connections.add(body))), canChange });
        } catch (e) {
          return json(400, { error: e.message, reason: e.code });
        }
      }
      const said = (await answers.post?.(u, body)) ?? {}; // { status, body } for a refusal
      return Number.isInteger(said.status) ? json(said.status, said.body) : json(200, said);
    }
    if (connections && u === "/api/connections") return json(200, { ...connections.list(), canChange });
    const capsOf = /^\/api\/capabilities\?connection=(.*)$/.exec(u);
    if (capsOf) return json(200, await fake.capabilities({ connection: decodeURIComponent(capsOf[1]) }));
    if (u.startsWith("/api/programs?")) return json(200, answers.programs ? answers.programs(u) : { cwd: null, state: "none", list: [], more: 0, mark: "" }); // what a project starts by itself
    if (u.startsWith("/api/ready") && answers.ready) return json(200, answers.ready(u));
    if (u === "/api/sessions") return lists.sessions instanceof Error ? json(500, { error: lists.sessions.message }) : json(200, lists.sessions);
    const pastOne = /^\/api\/past\/([^/?]+)/.exec(u);
    if (pastOne) return json(200, stateFor(decodeURIComponent(pastOne[1])));
    if (u.startsWith("/api/past")) {
      await lists.past.after; // a test may make them slow to come
      return json(200, [...lists.past]);
    }
    if (u === "/api/capabilities") return json(200, caps);
    const folder = /^\/api\/commands\?cwd=(.*)$/.exec(u);
    if (folder) {
      const cwd = decodeURIComponent(folder[1]);
      commandAsks.push(cwd);
      return json(200, { commands: await answers.commands(cwd) });
    }
    if (/^\/api\/sessions\/[^/]+\/claude-ai$/.test(u) && answers.claudeAi) return json(200, await answers.claudeAi(u)); // whether it can be connected
    if (/^\/api\/sessions\/[^/]+\/commands$/.test(u)) return json(200, { commands: caps.commands });
    return json(404, { error: "not here" });
  };
  class Source {
    constructor(url) {
      this.url = url;
      this.on = {};
      this.closed = false;
      this.id = decodeURIComponent(/\/api\/sessions\/([^/]+)\//.exec(url)?.[1] ?? "");
      sources.push(this);
      setImmediate(() => this.emit("state", stateFor(this.id)));
    }
    addEventListener(type, fn) { (this.on[type] ??= []).push(fn); }
    close() { this.closed = true; }
    emit(type, data) {
      for (const fn of this.on[type] ?? []) fn({ data: JSON.stringify(data), lastEventId: "0" });
    }
  }
  const win = { _l: {}, addEventListener(type, fn) { (this._l[type] ??= []).push(fn); }, removeEventListener() {} };
  const loc = { search, pathname: "/" };
  const go = (_s, _t, href) => {
    const u = new URL(href, "http://undivided.test/");
    loc.search = u.search;
    loc.pathname = u.pathname;
  };
  const saved = new Map();
  const put = (k, v) => {
    saved.set(k, Object.getOwnPropertyDescriptor(globalThis, k));
    Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  };
  put("window", win);
  put("addEventListener", win.addEventListener.bind(win));
  put("Event", class { constructor(type, init) { Object.assign(this, { type }, init); } });
  put("HTMLDetailsElement", class { static [Symbol.hasInstance](n) { return n?.tagName === "DETAILS"; } });
  // What the page throws while it draws is caught by the store and only logged: here it fails the test.
  const faults = [];
  const { error } = console;
  console.error = (...a) => (/threw/.test(String(a[0])) ? faults.push(a.map((x) => x?.stack ?? String(x)).join(" ")) : error(...a));
  put("location", loc);
  put("history", { pushState: go, replaceState: go });
  put("fetch", fetchFn);
  put("EventSource", Source);
  // The other windows of this browser, for the bell: what this page says to them, and what one of them says to it.
  const windows = { said: [], hear: () => {} };
  put("BroadcastChannel", class {
    constructor() { windows.hear = (data) => this.onmessage?.({ data }); }
    postMessage(data) { windows.said.push(structuredClone(data)); }
    close() {}
  });
  put("performance", { now: () => Date.now() - T0 + 1000 });
  put("localStorage", storage);
  put("sessionStorage", written);
  t.after(() => {
    for (const [k, d] of saved) {
      if (d) Object.defineProperty(globalThis, k, d);
      else delete globalThis[k];
    }
    page.uninstall();
    console.error = error;
    if (faults.length) throw new Error(faults[0]);
  });

  await import(`${pathToFileURL(path.join(THEME, "main.js")).href}?mindful=${++built}`);
  await settle();
  const w = {
    page, doc, windows, posts, puts, lines, sources, loc, lists, states, win, commandAsks, answers,
    $: (id) => doc.getElementById(id),
    async clock(ms) {
      t.mock.timers.tick(ms);
      await settle();
    },
    async press(key, mods = {}, target = doc.activeElement ?? doc.body) {
      const e = { type: "keydown", bubbles: true, key, code: "", ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, repeat: false, isComposing: false, target, ...mods };
      target.dispatchEvent(e);
      if (!mods.repeat && !mods.down) target.dispatchEvent({ type: "keyup", bubbles: true, key, code: "", target }); // `down: true`: it is not let go
      await settle();
      return e.defaultPrevented === true;
    },
    /** A letter pressed alone, and time enough to know that it was: then it does what it does. */
    async letter(key, mods = {}, target) {
      const taken = await w.press(key, mods, target);
      await w.clock(LETTER_AFTER_MS);
      return taken;
    },
    /** The open stream (the last one opened that is not closed) sends this state. */
    async send(state) {
      sources.filter((s) => !s.closed).at(-1).emit("state", state);
      await settle();
    },
    /** Everything sent to the server that would change a session: every POST. */
    changes: () => posts.map((p) => p.url),
    project: (cwd) => doc.querySelectorAll("li.project").find((li) => li.dataset.cwd === cwd) ?? null,
    screen: () => doc.body.dataset.screen,
    elsewhereOn: () => !w.$("elsewhere").hidden,
    /** The address changes, as the browser's back and forward do: the page follows it. */
    async go(search) {
      loc.search = search;
      for (const fn of win._l.popstate ?? []) fn({});
      await settle();
      await w.clock(200);
    },
    /** Words typed into the message box, as a person types them. */
    type(text) {
      const box = doc.getElementById("prompt");
      box.focus();
      box.value += text;
      box.dispatchEvent({ type: "input", bubbles: true });
    },
    prompts: () => posts.filter((p) => /\/prompt$/.test(p.url)).map((p) => [decodeURIComponent(/\/api\/sessions\/([^/]+)\//.exec(p.url)[1]), p.body.text]),
  };
  return w;
}

export const stateOf = (id, cwd, extra = {}) => ({ ...initialState({ id, cwd, mode: "default", model: "haiku" }), phase: "working", ...extra });
