// PLAN-2026-12-08-2, T1: a snapshot of Plain's built page, state by state.
//
// The whole page is built as the browser builds it: index.html on the page stand-in (test/fake-dom.js), then main.js with
// the real store and the real view, fed by a stand-in server (fetch and EventSource) and a clock that moves only when told.
// For each state the page's element tree (tags, ids, classes, the attributes that matter, and the text) and the log of every
// focus() is written out and compared with test/fixtures/plain-snapshot.txt. A difference fails with the lines that differ.
//
// The fixture was made from the code as it was before the kit (PLAN-2026-12-08-2, E1 step 2) and is not to be changed by the
// work that moves Plain onto the kit: the point is that Plain looks and behaves the same. To write it again on purpose:
//   CAIRN_WRITE_SNAPSHOT=1 node --test test/plain-snapshot.test.js
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadPage, FakeElement } from "./fake-dom.js";
import { initialState, reduce } from "../src/session/state.js";
import { createAdapter } from "../src/adapter/fake.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PLAIN = path.join(ROOT, "web", "plain");
const FIXTURE = path.join(ROOT, "test", "fixtures", "plain-snapshot.txt");
const NOW = Date.UTC(2026, 10, 30, 12, 0, 0); // the fixed clock
const HOUR = 60 * 60 * 1000;
const TOKEN = "snapshot-token";

// The conversation's steps and the acts use four DOM calls the page stand-in does not have; they are added here, for this file only,
// as a browser has them (test/fake-dom.js itself is left as the other tests know it).
for (const [name, desc] of Object.entries({
  firstElementChild: { get() { return this.children[0] ?? null; } },
  lastElementChild: { get() { return this.children.at(-1) ?? null; } },
  // No layout here: an element has a box when neither it nor anything it is in is hidden, as `display: none` would give.
  getClientRects: { value() { return this.checkVisibility() && this.isConnected ? [this.getBoundingClientRect()] : []; } },
  replaceWith: { value(node) { const parent = this.parentNode; if (parent && node !== this) { parent.insertBefore(node, this); parent._drop(this); } } },
})) if (!(name in FakeElement.prototype)) Object.defineProperty(FakeElement.prototype, name, { configurable: true, ...desc });

// ---- the sessions the stand-in server knows ---------------------------------------------------------------------------

const sid = (n) => `cccccccc-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ago = (h) => new Date(NOW - h * HOUR).toISOString();
const PAST = [
  { sessionId: sid(1), cwd: "/work/alpha", title: "tidy the readme", updatedAt: ago(1), startedIn: null, liveId: null, heldElsewhere: false },
  { sessionId: sid(2), cwd: "/work/alpha", title: "add a test for the parser", updatedAt: ago(26), startedIn: null, liveId: null, heldElsewhere: false },
  { sessionId: sid(3), cwd: "/work/beta", title: "the build is slow", updatedAt: ago(3), startedIn: null, liveId: "live-b", heldElsewhere: null },
  { sessionId: sid(4), cwd: "/work/gamma", title: "rename the settings", updatedAt: ago(24 * 9), startedIn: null, liveId: null, heldElsewhere: true, heldStatus: "busy" },
];
const liveRow = (id, cwd, title, extra = {}) => ({ id, sessionId: null, title, cwd, phase: "idle", mode: "default", model: "haiku", effort: null, waiting: 0, ended: false, ...extra });
const LIVE = (phaseA) => [
  liveRow("live-a", "/work/alpha", "look at the logs", { sessionId: sid(9), ...phaseA }),
  liveRow("live-b", "/work/beta", "the build is slow", { sessionId: sid(3), phase: "working" }),
];

/** The open session's state, folded from events as the server would send it. */
function stateOf(events) {
  let s = initialState({ id: sid(9), cwd: "/work/alpha", mode: "default", model: "haiku" });
  for (const e of events) s = reduce(s, { ts: null, ...e });
  return s;
}
const IDLE = [
  { kind: "prompt", text: "look at the logs", promptId: "p-1" },
  { kind: "tool", callId: "c1", name: "Bash", detail: "ls logs", input: { command: "ls logs" } },
  { kind: "tool_result", callId: "c1", ok: true, result: "a.log\nb.log" },
  { kind: "text", text: "There are two logs, a.log and b.log." },
  { kind: "turn_end", ok: true },
];
const WORKING = [...IDLE, { kind: "prompt", text: "read a.log", promptId: "p-2" }, { kind: "tool", callId: "c2", name: "Read", detail: "logs/a.log", input: { file_path: "logs/a.log" } }];
const REQUEST = { kind: "request", requestId: "req-1", type: "tool", tool: "Bash", input: { command: "rm logs/b.log" }, title: null, description: "Remove the old log", suggestions: [{ kind: "rule", label: 'Always allow the command "rm"', destination: "localSettings", where: "this project, only for you (.claude/settings.local.json)" }] };

// ---- the page, built for real -----------------------------------------------------------------------------------------

const settle = async (n = 6) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r));
};
let built = 0;

/**
 * Builds Plain's page at `search` (the address's ?s=...), with the stand-in server answering from `live`, `past` and `state`.
 * Returns the page, a way to send the stream's events, the log of what was sent to the server, and the clock.
 */
async function buildPlain(t, { search = "", narrow = false, live = LIVE({}), state = stateOf(IDLE) } = {}) {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: NOW });
  const page = loadPage(fs.readFileSync(path.join(PLAIN, "index.html"), "utf8"));
  const doc = page.document;
  const meta = doc.createElement("meta");
  meta.setAttribute("name", "cairn-token");
  meta.setAttribute("content", TOKEN);
  doc.head.append(meta);
  page.install();
  page.setNarrow(narrow);

  const caps = await createAdapter().capabilities();
  const sent = [];
  const sources = [];
  const json = (status, body) => ({ ok: status < 400, status, json: async () => structuredClone(body) });
  const fetchFn = async (url, init = {}) => {
    const u = String(url);
    if (init.method === "POST") {
      sent.push(`POST ${u} ${init.body}`);
      return json(200, {});
    }
    if (u === "/api/sessions") return json(200, live);
    if (u.startsWith("/api/past")) return json(200, PAST);
    if (u === "/api/capabilities") return json(200, caps);
    if (/^\/api\/sessions\/[^/]+\/commands$/.test(u)) return json(200, { commands: caps.commands });
    return json(404, { error: "not here" });
  };
  class Source {
    constructor(url) {
      this.url = url;
      this.on = {};
      this.seq = 0;
      sources.push(this);
      setImmediate(() => this.emit("state", state));
    }
    addEventListener(type, fn) { (this.on[type] ??= []).push(fn); }
    close() {}
    emit(type, data) {
      for (const fn of this.on[type] ?? []) fn({ data: JSON.stringify(data), lastEventId: String(type === "event" ? ++this.seq : this.seq) });
    }
  }
  const win = {
    _l: {},
    addEventListener(type, fn) { (this._l[type] ??= []).push(fn); },
    removeEventListener() {},
  };
  const loc = { search, pathname: "/" };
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
  put("performance", { now: () => Date.now() - NOW + 1000 });
  t.after(() => {
    for (const [k, d] of saved) {
      if (d) Object.defineProperty(globalThis, k, d);
      else delete globalThis[k];
    }
    page.uninstall();
  });

  await import(`${pathToFileURL(path.join(PLAIN, "main.js")).href}?build=${++built}`);
  await settle();
  const clock = async (ms) => {
    t.mock.timers.tick(ms);
    await settle();
  };
  const events = async (...evs) => {
    for (const e of evs) sources.at(-1).emit("event", { ts: null, ...e });
    await settle();
  };
  /** A key pressed where the cursor is, as the browser sends it: keydown on the focused element, bubbling to the document. */
  const press = async (key, mods = {}) => {
    const target = doc.activeElement ?? doc.body;
    target.dispatchEvent({ type: "keydown", bubbles: true, key, code: mods.code ?? "", ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, repeat: false, isComposing: false, target, ...mods });
    await settle();
  };
  return { page, doc, sent, clock, events, press };
}

// ---- writing the page out -------------------------------------------------------------------------------------------

const PROPS = ["type", "name", "href", "title", "placeholder", "value", "htmlFor"];
const DEFAULT_TAB = (n) => (["a", "button", "input", "textarea", "select", "summary"].includes(n.localName) ? 0 : -1);
const SKIP_ATTRS = new Set(["id", "class", "hidden", "disabled", "tabindex", "for", "style", ...PROPS]);
const q = (s) => JSON.stringify(String(s).replace(/\s+/g, " "));

/** One element's opening line: tag#id.classes, then its attributes in a fixed order. */
function head(n) {
  const cls = n.className.trim() ? `.${n.className.trim().split(/\s+/).join(".")}` : "";
  const out = [`${n.localName}${n.id ? `#${n.id}` : ""}${cls}`];
  if (n.hidden) out.push("hidden");
  if (n.disabled) out.push("disabled");
  if (n.checked) out.push("checked");
  if (n.open) out.push("open");
  if (n.tabIndex !== DEFAULT_TAB(n)) out.push(`tabindex=${n.tabIndex}`);
  for (const k of PROPS) if (n[k]) out.push(`${k}=${q(n[k])}`);
  const rest = [...new Set(n.attributeNames)].filter((k) => !SKIP_ATTRS.has(k)).sort();
  for (const k of rest) out.push(`${k}=${q(n.getAttribute(k) ?? "")}`);
  return out.join(" ");
}

/** The tree under `root`, one line per element or run of text, indented by depth. */
function tree(root) {
  const lines = [];
  const walk = (n, depth) => {
    const pad = "  ".repeat(depth);
    for (const c of n.childNodes) {
      if (c.nodeType === 3) {
        const text = c.data.replace(/\s+/g, " ").trim();
        if (text) lines.push(`${pad}${q(text)}`);
      } else if (c.nodeType === 1) {
        lines.push(`${pad}${head(c)}`);
        walk(c, depth + 1);
      }
    }
  };
  walk(root, 0);
  return lines;
}

/** An element in a word or two: where the cursor is, or was put. */
function where(n) {
  if (!n || !(n instanceof FakeElement)) return String(n);
  if (n === n.ownerDocument.body) return "body";
  const cls = n.className.trim() ? `.${n.className.trim().split(/\s+/).join(".")}` : "";
  const label = n.getAttribute("aria-label") ?? n.textContent.replace(/\s+/g, " ").trim().slice(0, 40);
  return `${n.localName}${n.id ? `#${n.id}` : ""}${cls}${label ? ` ${q(label)}` : ""}${n.isConnected ? "" : " (not in the page)"}`;
}

/** The record of one state: every focus() since the last record, where the cursor is, what was sent, whether the list is shown, and the tree. */
function record(name, p, notes = []) {
  const focus = p.doc.focusLog.splice(0).map(where);
  return [
    `=== ${name}`,
    ...notes.map((x) => `# ${x}`),
    `--- focus() calls: ${focus.length ? focus.join(" | ") : "none"}`,
    `--- cursor: ${where(p.doc.activeElement)}`,
    `--- sent: ${p.sent.length ? p.sent.splice(0).join(" | ") : "nothing"}`,
    `--- list of sessions: ${p.doc.getElementById("sidebar").checkVisibility() ? "shown" : "folded"}`,
    "--- page",
    ...tree(p.doc.body),
    "",
  ];
}

/** What one key did: the focus() calls, where the cursor is, what was sent, and whether the list is shown. */
const step = (name, p) => record(name, p).slice(0, 5);

// ---- comparing ------------------------------------------------------------------------------------------------------

/** Where two lists of lines differ, as hunks in the usual - and + form with two lines around each (a longest common subsequence). */
function diff(want, got) {
  const n = want.length;
  const m = got.length;
  const w = m + 1;
  const len = new Uint16Array((n + 1) * w); // len[i][j]: the longest common run of want[i..] and got[j..]
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) len[i * w + j] = want[i] === got[j] ? len[(i + 1) * w + j + 1] + 1 : Math.max(len[(i + 1) * w + j], len[i * w + j + 1]);
  }
  const ops = []; // [" " | "-" | "+", line, fixture line number]
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && want[i] === got[j]) ops.push([" ", want[i++], i, j++]);
    else if (i < n && (j === m || len[(i + 1) * w + j] >= len[i * w + j + 1])) ops.push(["-", want[i++], i]);
    else ops.push(["+", got[j++], i + 1]);
  }
  const keep = new Set();
  ops.forEach((o, k) => {
    if (o[0] !== " ") for (let x = k - 2; x <= k + 2; x++) keep.add(x);
  });
  const out = [`the fixture has ${n} lines, the page now ${m}; what changed:`];
  let last = -2;
  let shown = 0;
  for (let k = 0; k < ops.length && shown < 80; k++) {
    if (!keep.has(k)) continue;
    if (k !== last + 1) out.push(`@@ near line ${ops[k][2]} of the fixture`);
    out.push(`${ops[k][0]} ${ops[k][1]}`);
    last = k;
    shown++;
  }
  if (shown >= 80) out.push("... and more");
  return out.join("\n");
}

// ---- the states ----------------------------------------------------------------------------------------------------

/** The six states, each on a page of its own. */
const STATES = [
  ["no session", async (t) => {
    const p = await buildPlain(t);
    return record("no session", p);
  }],
  ["a session idle", async (t) => {
    const p = await buildPlain(t, { search: "?s=live-a", live: LIVE({ phase: "finished" }), state: stateOf(IDLE) });
    return record("a session idle", p);
  }],
  ["working", async (t) => {
    const p = await buildPlain(t, { search: "?s=live-a", live: LIVE({ phase: "working" }), state: stateOf(WORKING) });
    return record("working", p);
  }],
  ["a plain tool request waiting", async (t) => {
    // The request arrives while the cursor is in the message box: it takes nothing. Then the keys: y and Enter in the box answer
    // nothing; a key in the box, then the cursor to the conversation: y at once answers nothing; 2.1 s later Enter answers
    // nothing and y allows. Ctrl+. then goes to the request.
    const p = await buildPlain(t, { search: "?s=live-a", live: LIVE({ phase: "working" }), state: stateOf(WORKING) });
    p.doc.focusLog.splice(0);
    await p.events(REQUEST);
    await p.clock(600);
    const out = record("a plain tool request waiting", p, ["the request arrived with the cursor in the message box; 600 ms later"]);
    await p.press("y");
    out.push(...step("  y in the message box", p));
    await p.press("Enter");
    out.push(...step("  Enter in the message box", p));
    await p.press("a");
    p.doc.getElementById("log").focus();
    await p.press("y");
    out.push(...step("  a in the message box, the cursor to the conversation, y at once", p));
    await p.clock(2100);
    await p.press("Enter");
    out.push(...step("  Enter in the conversation, 2.1 s later", p));
    await p.press("y");
    out.push(...step("  y in the conversation", p));
    await p.press(".", { ctrlKey: true });
    out.push(...step("  Ctrl+. from the conversation", p), "");
    return out;
  }],
  ["the list open beside a session", async (t) => {
    const p = await buildPlain(t, { search: "?s=live-a", live: LIVE({ phase: "finished" }), state: stateOf(IDLE) });
    p.doc.focusLog.splice(0);
    p.doc.getElementById("log").focus();
    await p.press("s");
    return record("the list open beside a session", p, ["from the conversation, s"]);
  }],
  ["a narrow window with the list folded", async (t) => {
    const p = await buildPlain(t, { search: "?s=live-a", narrow: true, live: LIVE({ phase: "finished" }), state: stateOf(IDLE) });
    const out = record("a narrow window with the list folded", p);
    await p.press("S", { ctrlKey: true, shiftKey: true, code: "KeyS" });
    out.push(...step("  Ctrl+Shift+S from the message box", p));
    await p.press("S", { ctrlKey: true, shiftKey: true, code: "KeyS" });
    out.push(...step("  Ctrl+Shift+S again", p), "");
    return out;
  }],
];

test("Plain's page, state by state", async (t) => {
  const lines = [
    "# Plain's page, state by state (test/plain-snapshot.test.js). Made from the code; do not edit by hand.",
    "# Each state: every focus() since the last record, where the cursor is, what was sent to the server, and the page's body.",
    "",
  ];
  for (const [name, run] of STATES) {
    await t.test(name, async (st) => {
      lines.push(...(await run(st)));
    });
  }
  const got = lines.join("\n");
  if (process.env.CAIRN_WRITE_SNAPSHOT === "1") {
    fs.writeFileSync(FIXTURE, got);
    return;
  }
  assert.ok(fs.existsSync(FIXTURE), `no fixture at ${path.relative(ROOT, FIXTURE)}: write it with CAIRN_WRITE_SNAPSHOT=1`);
  const want = fs.readFileSync(FIXTURE, "utf8");
  if (want !== got) assert.fail(`Plain's page is not what it was.\n${diff(want.split("\n"), got.split("\n"))}`);
});
