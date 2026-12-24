// Mindfulness, the page (web/mindfulness/).
//
//   T10  the orb: only for a request waiting elsewhere
//   T11  text is readable: every text colour the stylesheet names, light and dark, at least 7 to 1 against its surface
//   T12  a passage changes nothing: going into or out of a project starts, stops, answers, resumes and closes nothing
//   T13  still when asked to be: the stylesheet turns every transition and the pulse off under reduce-motion, and every action
//        works without them
//
// The page is built as the browser builds it, on the page stand-in (test/fake-dom.js), over the real store, fed by a stand-in
// server (fetch and EventSource) and a clock that moves only when told, as test/themes.test.js does for T8. The stand-in has no
// layout and no style: where a test is about what is drawn (the orb's pace, the stillness), it reads the stylesheet, and the
// walk-through in a browser measures the rest.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import vm from "node:vm";
import { loadPage, FakeElement } from "./fake-dom.js";
import { initialState } from "../src/session/state.js";
import { createAdapter } from "../src/adapter/fake.js";
import { createConnections } from "../src/connections.js";
import { tempRoot } from "./helpers.js";
import { cssFiles, themeCss } from "./theme-css.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const THEME = path.join(ROOT, "web", "mindfulness");

// The four DOM calls the page stand-in does not have, as test/themes.test.js adds them.
for (const [name, desc] of Object.entries({
  firstElementChild: { get() { return this.children[0] ?? null; } },
  lastElementChild: { get() { return this.children.at(-1) ?? null; } },
  getClientRects: { value() { return this.checkVisibility() && this.isConnected ? [this.getBoundingClientRect()] : []; } },
  replaceWith: { value(node) { const parent = this.parentNode; if (parent && node !== this) { parent.insertBefore(node, this); parent._drop(this); } } },
})) if (!(name in FakeElement.prototype)) Object.defineProperty(FakeElement.prototype, name, { configurable: true, ...desc });

const T0 = Date.UTC(2026, 10, 30, 12, 0, 0);
const TOKEN = "mindfulness-test-token";
const HOUR = 3600_000;
const settle = async (n = 6) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r));
};
let built = 0;

const live = (id, cwd, extra = {}) => ({ id, sessionId: null, title: `live in ${cwd.split("/").pop()}`, cwd, phase: "working", mode: "default", model: "haiku", effort: null, waiting: 0, ended: false, waitingFor: null, ...extra });
const PAST_GAMMA = "eeeeeeee-0000-4000-8000-000000000003";
const pastRow = (sessionId, cwd, title, hoursAgo) => ({ sessionId, cwd, title, updatedAt: new Date(T0 - hoursAgo * HOUR).toISOString(), startedIn: null, liveId: null, heldElsewhere: false });
const request = (extra = {}) => ({ requestId: "q1", type: "tool", tool: "Write", input: { file_path: "notes.txt", content: "hello" }, title: null, description: null, suggestions: [], questions: null, plan: null, agentId: null, ts: null, ...extra });
const item = (id, type, text) => ({ id, type, agentId: null, text, promptId: type === "prompt" ? `p-${id}` : undefined, ts: null });

/**
 * The page and the stand-in server around it. `sessions` and `past` are what the server's lists say, and can be changed;
 * `states` is the state each session's stream sends (by live id or past id). Everything POSTed is recorded.
 * `connections` is a real store of connections (src/connections.js); the stand-in answers its routes from it as the server does.
 */
async function mindful(t, { search = "", sessions = [], past = [], states = {}, reduceMotion = false, storage = null, connections = null, canChange = true, fakeAgent = false } = {}) {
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
  page.setNarrow(false);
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
  const json = (status, body) => ({ ok: status < 400, status, json: async () => structuredClone(body) });
  const stateFor = (id) => states[id] ?? { ...initialState({ id, cwd: "/work/alpha", mode: "default", model: "haiku" }), phase: "working" };
  const fetchFn = async (url, init = {}) => {
    const u = String(url);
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
      return json(200, answers.post?.(u, body) ?? {});
    }
    if (connections && u === "/api/connections") return json(200, { ...connections.list(), canChange });
    const capsOf = /^\/api\/capabilities\?connection=(.*)$/.exec(u);
    if (capsOf) return json(200, await fake.capabilities({ connection: decodeURIComponent(capsOf[1]) }));
    if (u.startsWith("/api/ready") && answers.ready) return json(200, answers.ready(u));
    if (u === "/api/sessions") return json(200, lists.sessions);
    const pastOne = /^\/api\/past\/([^/?]+)/.exec(u);
    if (pastOne) return json(200, stateFor(decodeURIComponent(pastOne[1])));
    if (u.startsWith("/api/past")) return json(200, lists.past);
    if (u === "/api/capabilities") return json(200, caps);
    const folder = /^\/api\/commands\?cwd=(.*)$/.exec(u);
    if (folder) {
      const cwd = decodeURIComponent(folder[1]);
      commandAsks.push(cwd);
      return json(200, { commands: await answers.commands(cwd) });
    }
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
  put("location", loc);
  put("history", { pushState: go, replaceState: go });
  put("fetch", fetchFn);
  put("EventSource", Source);
  put("performance", { now: () => Date.now() - T0 + 1000 });
  put("localStorage", storage);
  t.after(() => {
    for (const [k, d] of saved) {
      if (d) Object.defineProperty(globalThis, k, d);
      else delete globalThis[k];
    }
    page.uninstall();
  });

  await import(`${pathToFileURL(path.join(THEME, "main.js")).href}?mindful=${++built}`);
  await settle();
  const w = {
    page, doc, posts, sources, loc, lists, states, win, commandAsks, answers,
    $: (id) => doc.getElementById(id),
    async clock(ms) {
      t.mock.timers.tick(ms);
      await settle();
    },
    async press(key, mods = {}, target = doc.activeElement ?? doc.body) {
      const e = { type: "keydown", bubbles: true, key, code: "", ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, repeat: false, isComposing: false, target, ...mods };
      target.dispatchEvent(e);
      await settle();
      return e.defaultPrevented === true;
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
    orbOn: () => w.$("orb").hasAttribute("data-on"),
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

const stateOf = (id, cwd, extra = {}) => ({ ...initialState({ id, cwd, mode: "default", model: "haiku" }), phase: "working", ...extra });

// ---- T10 --------------------------------------------------------------------------------------------------------------------

test("the orb: only for a request waiting elsewhere", async (t) => {
  const w = await mindful(t, {
    search: "?s=LA",
    sessions: [live("LA", "/work/alpha"), live("LB", "/work/beta")],
    states: { LA: stateOf("LA", "/work/alpha") },
  });
  await w.clock(2500);
  assert.equal(w.screen(), "session", "inside a project");
  assert.equal(w.orbOn(), false, "nothing waits elsewhere: no orb");
  assert.equal(w.$("orb-say").textContent, "", "and nothing said");

  // Another project's session waits on a request: the orb comes, and says what for, with no focus moved.
  const before = w.doc.focusLog.length;
  w.lists.sessions = [live("LA", "/work/alpha"), live("LB", "/work/beta", { phase: "waiting", waiting: 1, waitingFor: "Write notes.txt" })];
  await w.clock(2100);
  assert.equal(w.orbOn(), true, "a request waits in beta: the orb is on");
  assert.match(w.$("orb-say").textContent, /beta/, "its words name the project");
  assert.match(w.$("orb-say").textContent, /Write notes\.txt/, "and what it waits for");
  assert.equal(w.$("orb-say").getAttribute("role"), "status");
  assert.equal(w.$("orb-say").getAttribute("aria-live"), "polite");
  assert.equal(w.doc.focusLog.length, before, "the orb appearing moves no focus");
  assert.equal(w.$("orb").localName, "button", "it is a control, reachable by Tab");

  // Never for working, finished, failed, ended, or the session shown.
  for (const [why, lb, la] of [
    ["working", live("LB", "/work/beta"), live("LA", "/work/alpha")],
    ["finished", live("LB", "/work/beta", { phase: "finished" }), live("LA", "/work/alpha")],
    ["failed", live("LB", "/work/beta", { phase: "failed" }), live("LA", "/work/alpha")],
    ["ended, though it said it waited", live("LB", "/work/beta", { ended: true, waiting: 1, waitingFor: "Write notes.txt" }), live("LA", "/work/alpha")],
    ["the session shown is the one waiting", live("LB", "/work/beta"), live("LA", "/work/alpha", { phase: "waiting", waiting: 1, waitingFor: "Bash ls" })],
  ]) {
    w.lists.sessions = [la, lb];
    await w.clock(2100);
    assert.equal(w.orbOn(), false, `no orb: ${why}`);
    assert.equal(w.$("orb-say").textContent, "", `nothing said: ${why}`);
  }

  // Waiting again: opened, it says which project and session and what for, and moves no focus.
  w.lists.sessions = [live("LA", "/work/alpha"), live("LB", "/work/beta", { phase: "waiting", waiting: 1, waitingFor: "Write notes.txt" })];
  await w.clock(2100);
  assert.equal(w.orbOn(), true);
  w.$("log").focus();
  const focusBefore = w.doc.focusLog.length;
  w.$("orb").click();
  await settle();
  assert.equal(w.$("orb-panel").hidden, false, "the orb opens its panel");
  assert.equal(w.$("orb").getAttribute("aria-expanded"), "true");
  assert.equal(w.doc.focusLog.length, focusBefore, "opening it moves no focus");
  const panel = w.page.text(w.$("orb-panel"));
  assert.match(panel, /beta/);
  assert.match(panel, /live in beta/, "the session");
  assert.match(panel, /Write notes\.txt/, "what it waits for");

  // Later: the panel closes, the orb stays while something waits.
  w.$("orb-later").click();
  await settle();
  assert.equal(w.$("orb-panel").hidden, true, "Later closes the panel");
  assert.equal(w.orbOn(), true, "the orb stays while something waits");

  // The key opens it too, from outside a box, and answers nothing.
  w.$("log").focus();
  assert.equal(await w.press("o"), true, "o is the orb's key");
  assert.equal(w.$("orb-panel").hidden, false);
  await w.press("y");
  await w.press("n");

  // Go to it: the passage to that session; nothing is answered, started or closed.
  w.$("orb-panel").querySelector("button.orb-go").click();
  await w.clock(1000);
  assert.equal(w.loc.search, "?s=LB", "Go to it goes to the waiting session");
  assert.deepEqual(w.changes(), [], "and sends nothing that changes a session");

  // From there, LA is the other one; it is not waiting. LB is shown and is the one waiting: no orb.
  assert.equal(w.orbOn(), false, "the session waiting is now the one shown");
  // When it is answered elsewhere, nothing comes back.
  w.lists.sessions = [live("LA", "/work/alpha"), live("LB", "/work/beta")];
  await w.clock(2100);
  assert.equal(w.orbOn(), false);
});

test("the orb goes when the request elsewhere is answered, and closes its panel", async (t) => {
  const w = await mindful(t, {
    search: "?s=LA",
    sessions: [live("LA", "/work/alpha"), live("LB", "/work/beta", { phase: "waiting", waiting: 1, waitingFor: "Bash rm a.log" })],
    states: { LA: stateOf("LA", "/work/alpha") },
  });
  await w.clock(2500);
  assert.equal(w.orbOn(), true);
  w.$("orb").click();
  await settle();
  assert.equal(w.$("orb-panel").hidden, false);
  w.lists.sessions = [live("LA", "/work/alpha"), live("LB", "/work/beta", { phase: "working" })];
  await w.clock(2100);
  assert.equal(w.orbOn(), false, "answered elsewhere: the orb goes");
  assert.equal(w.$("orb-panel").hidden, true, "and its panel with it");
  assert.equal(w.$("orb-say").textContent, "");
  assert.deepEqual(w.changes(), []);
});

// ---- the stylesheets ------------------------------------------------------------------------------------------------------------

test("the page links every stylesheet it has, the tokens first, and each stands on its own", () => {
  const files = cssFiles();
  assert.equal(files[0], "style.css", "the tokens and what everything shares come first, so a concern's own rule wins a tie with them");
  const sheets = files.map((f) => [f, noComments(fs.readFileSync(path.join(THEME, f), "utf8"))]);
  for (const [f, css] of sheets) assert.equal(css.split("{").length, css.split("}").length, `${f}: its braces close in it, so it takes nothing of the next one with it`);
  const names = sheets.flatMap(([, css]) => [...css.matchAll(/@keyframes\s+([a-z-]+)/g)].map((m) => m[1]));
  assert.deepEqual(names, [...new Set(names)], "an animation is named once: a second one of the same name would replace the first, whichever file it is in");
  for (const [, css] of sheets) for (const m of css.matchAll(/animation\s*:\s*([a-z][a-z-]*)/g)) if (m[1] !== "none") assert.ok(names.includes(m[1]), `the animation ${m[1]} is there`);
});

// ---- T11 --------------------------------------------------------------------------------------------------------------------

/** The custom properties set in a block of CSS, as { name: value }. */
function propsOf(block) {
  const out = {};
  for (const m of block.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) out[m[1]] = m[2].trim();
  return out;
}
/** The body of the first `{...}` after `at` in `css`, braces balanced. */
function blockAfter(css, at) {
  const open = css.indexOf("{", at);
  let depth = 0;
  for (let i = open; i < css.length; i++) {
    if (css[i] === "{") depth++;
    else if (css[i] === "}" && --depth === 0) return css.slice(open + 1, i);
  }
  throw new Error("unbalanced braces");
}
/** The bodies of every `@media` block with this condition (a pattern), one after the other: each stylesheet has its own. */
function mediaBlocks(css, condition) {
  const found = [...css.matchAll(new RegExp(`@media\\s*\\(\\s*${condition}\\s*\\)`, "g"))].map((m) => blockAfter(css, m.index));
  assert.ok(found.length, `a block for ${condition}`);
  return found.join("\n");
}
const noComments = (css) => css.replace(/\/\*[\s\S]*?\*\//g, "");
function luminance(hex) {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  assert.ok(m, `${hex} is a colour written as #rrggbb`);
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const contrast = (a, b) => {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};

// The stylesheet's convention, which this test holds it to: colours are custom properties named <family>-<role>. A text colour has
// "-ink" in its name; a surface has "-ground", "-raised" or "-well". Text of a family is set on that family's surfaces: every ink of
// a family is at least 7:1 against every surface of the same family. Outside :root no colour is written as a value, except in
// decoration that holds no text (the bloom, the swell, the glow, and dots a ::before draws); every `color` is an ink, every
// background a surface, a glass made from one (color-mix with transparent), or none; a rule that sets both sets them from one family.
// The theme is dark only (the user's choice, 2026-12-07), so there is one scheme. Glass lets the ground show through, and the ground
// is brightest where the bloom of a project's hue is: every ink set on glass is held to 7:1 on that too, for every hue the art has.
const isInk = (name) => /-ink(-|$)/.test(name);
const isSurface = (name) => /-(ground|raised|well)(-|$)/.test(name);
const familyOf = (name) => /^--([a-z]+)-/.exec(name)[1];
const DECORATION = /\.(bloom|swell|grain)\b|::(before|after)\s*$/;

/** The brightest the ground gets under the bloom: the ground with the hue laid over it at the bloom's strongest alpha. */
function bloomPeak(ground, rgb, alpha) {
  const g = [1, 3, 5].map((i) => parseInt(ground.slice(i, i + 2), 16));
  return `#${g.map((v, i) => Math.round(v * (1 - alpha) + rgb[i] * alpha).toString(16).padStart(2, "0")).join("")}`;
}

test("text is readable", async () => {
  const css = noComments(themeCss());
  const rootAt = css.search(/(^|\n):root\s*\{/);
  const props = propsOf(blockAfter(css, rootAt));
  assert.match(blockAfter(css, rootAt), /color-scheme\s*:\s*dark\s*;/, "dark, and says so");
  assert.doesNotMatch(css, /prefers-color-scheme/, "one scheme: dark only, for now");

  const inks = Object.keys(props).filter(isInk);
  const surfaces = Object.keys(props).filter(isSurface);
  assert.ok(inks.length >= 3 && surfaces.length >= 3, "inks and surfaces are named");
  for (const ink of inks) {
    const own = surfaces.filter((s) => familyOf(s) === familyOf(ink));
    assert.ok(own.length, `${ink} has a surface of its family`);
    for (const s of own) {
      const c = contrast(props[ink], props[s]);
      assert.ok(c >= 7, `${ink} ${props[ink]} on ${s} ${props[s]} is ${c.toFixed(2)}:1, under 7:1`);
    }
  }

  // Outside :root, every colour is one of those (or decoration), and text is set from the family of the surface the rule sets.
  const rules = css.replace(/(^|\n):root\s*\{[^}]*\}/, "");
  const glassFamilies = new Set();
  let bloomAlpha = 0;
  for (const m of rules.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const [sel, body] = [m[1].trim(), m[2]];
    if (sel.startsWith("@") || /^(from|to|\d+%)/.test(sel)) continue;
    const decl = (prop) => [...body.matchAll(new RegExp(`(?:^|;|\\s)${prop}\\s*:\\s*([^;]+)`, "g"))].map((x) => x[1].trim());
    const colors = decl("color");
    // Decoration: every selector names a decorative layer or a ::before/::after, and it sets no text colour (it holds no text).
    const decorative = colors.length === 0 && sel.split(",").every((x) => DECORATION.test(x.trim()));
    if (decorative) {
      if (/\.bloom\b/.test(sel)) for (const a of body.matchAll(/rgba\(var\(--room\),\s*([\d.]+)\)/g)) bloomAlpha = Math.max(bloomAlpha, Number(a[1]));
      continue;
    }
    assert.doesNotMatch(body, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i, `${sel}: colours are custom properties, not values`);
    const grounds = [...decl("background"), ...decl("background-color")];
    for (const v of colors) assert.match(v, /^(var\(--[a-z]+-ink[a-z-]*\)|inherit|currentColor|transparent)( !important)?$/, `${sel}: color is an ink (${v})`);
    for (const v of grounds) assert.match(v, /^(var\(--[a-z]+-(ground|raised|well)[a-z-]*\)|color-mix\(in srgb, var\(--[a-z]+-(ground|raised|well)[a-z-]*\) \d+%, transparent\)|none|transparent)( !important)?$/, `${sel}: a background is a surface (${v})`);
    const cf = colors.map((v) => /var\(--([a-z]+)-/.exec(v)?.[1]).filter(Boolean);
    const gf = grounds.map((v) => /var\(--([a-z]+)-/.exec(v)?.[1]).filter(Boolean);
    for (const g of gf) {
      assert.ok(cf.length, `${sel}: sets a surface (${g}) and so says the ink on it`);
      for (const c of cf) assert.equal(c, g, `${sel}: the ink and the surface are of one family`);
    }
    for (const v of grounds) if (v.startsWith("color-mix")) glassFamilies.add(/var\(--([a-z]+)-/.exec(v)[1]);
  }

  // The bloom: at its strongest, over the ground, under every hue the art can give a project, glass inks still read at 7:1.
  assert.ok(bloomAlpha > 0 && bloomAlpha <= 0.16, `the bloom is soft (${bloomAlpha})`);
  const { HUES } = await import(pathToFileURL(path.join(THEME, "art.js")).href);
  assert.ok(HUES.length >= 8, "at least eight hues");
  assert.ok(glassFamilies.size >= 1, "glass is named");
  for (const fam of glassFamilies) {
    for (const ink of inks.filter((i) => familyOf(i) === fam)) {
      for (const h of HUES) {
        const peak = bloomPeak(props["--page-ground"], h.rgb, bloomAlpha);
        const c = contrast(props[ink], peak);
        assert.ok(c >= 7, `${ink} on glass over the ${h.name} bloom (${peak}) is ${c.toFixed(2)}:1, under 7:1`);
      }
    }
  }

  // Your own words are set in a pale tint of the project's hue (art.js tintOf, put on the page by arrive.js): for every hue it reads
  // at 7:1 on the ground at the bloom's strongest. The sheet's own value for it, used outside a project, is held with the inks above.
  const { tintOf } = await import(pathToFileURL(path.join(THEME, "art.js")).href);
  assert.ok(props["--page-ink-asked"], "the ink of your own words is named");
  for (const h of HUES) {
    const peak = bloomPeak(props["--page-ground"], h.rgb, bloomAlpha);
    const c = contrast(tintOf(h.rgb), peak);
    assert.ok(c >= 7, `your own words in ${h.name} (${tintOf(h.rgb)}) over its bloom (${peak}) are ${c.toFixed(2)}:1, under 7:1`);
  }

  // Under the message box the room's colour is stronger still (the foot's ::before, over the bloom). Nothing is written straight on
  // it: the box is a well laid over it, and every ink reads at 7:1 on that well over the strongest colour, for every hue.
  const rise = /\.foot::before\s*\{[^}]*rgba\(var\(--room\),\s*([\d.]+)\)/.exec(css);
  const box = /\.promptform::before\s*\{[^}]*background\s*:\s*color-mix\(in srgb, var\((--page-well)\) (\d+)%, transparent\)/.exec(css);
  assert.ok(rise && box, "the foot's rise and the message box's well are written");
  const strongest = 1 - (1 - bloomAlpha) * (1 - Number(rise[1]));
  assert.ok(strongest <= 0.3, `the room's colour under the message box is at most 0.3 (${strongest.toFixed(2)})`);
  const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  for (const h of HUES) {
    const under = hex(bloomPeak(props["--page-ground"], h.rgb, strongest));
    const k = Number(box[2]) / 100;
    const well = `#${hex(props[box[1]]).map((v, i) => Math.round(v * k + under[i] * (1 - k)).toString(16).padStart(2, "0")).join("")}`;
    for (const ink of inks.filter((i) => familyOf(i) === "page")) {
      const c = contrast(props[ink], well);
      assert.ok(c >= 7, `${ink} in the message box over the ${h.name} room (${well}) is ${c.toFixed(2)}:1, under 7:1`);
    }
  }

  // Where a boundary is the only sign of a place to type (the message box, the find box), it is 3:1 against what is around it.
  assert.match(css, /\.promptform::before\s*\{[^}]*border\s*:\s*1px solid var\(--edge\)/, "the message box's edge");
  assert.match(css, /input\[type="search"\][^{]*\{[^}]*border\s*:\s*1px solid var\(--edge\)/, "the find box's edge");
  for (const around of ["--page-ground", "--page-raised", "--page-raised-glass"]) {
    const c = contrast(props["--edge"], props[around]);
    assert.ok(c >= 3, `the edge ${props["--edge"]} on ${around} is ${c.toFixed(2)}:1, under 3:1`);
  }
});

// ---- the panels -------------------------------------------------------------------------------------------

test("the panels are one step away", async (t) => {
  const alpha = stateOf("LA", "/work/alpha", { items: [item("i1", "prompt", "tidy the readme please"), item("i2", "reply", "Tidied.")], phase: "finished" });
  const w = await mindful(t, { search: "?s=LA", sessions: [live("LA", "/work/alpha", { phase: "finished" })], states: { LA: alpha } });
  await w.clock(2500);
  assert.equal(w.screen(), "session");
  const side = w.$("side");
  assert.equal(side.hidden, true, "no panel is open until one is asked for");

  // Each panel that is built has a button; one that is not built has none.
  const built = ["changes", "files", "terminal", "tasks"].filter((n) => w.$(`panel-${n}`));
  assert.deepEqual(built, ["changes", "files", "terminal", "tasks"]);

  // One click opens it, beside the conversation; the same click closes it; nothing was sent to the session.
  for (const [name, title] of [["changes", "Changes"], ["files", "Files"], ["tasks", "Background tasks"]]) {
    const btn = w.$(`panel-${name}`);
    assert.equal(btn.hidden, false, `${name} is offered on a live session`);
    btn.focus();
    btn.click();
    await w.clock(300);
    assert.equal(side.hidden, false, `${name} opens with one click`);
    assert.equal(w.$(`side-${name}`).hidden, false);
    assert.equal(w.$("side-title").textContent, title);
    assert.equal(btn.getAttribute("aria-expanded"), "true");
    assert.equal(w.doc.activeElement, w.$("side-title"), "the cursor goes to the panel");
    // Esc from inside the panel closes it and the cursor goes back to where it was.
    assert.equal(await w.press("Escape"), true);
    assert.equal(side.hidden, true, `Esc closes ${name}`);
    assert.equal(btn.getAttribute("aria-expanded"), "false");
    assert.equal(w.doc.activeElement, btn, "the cursor is back where it was");
  }

  // One key each, from the conversation: d the changes, a the background tasks. The same key closes it.
  for (const [key, name] of [["d", "changes"], ["f", "files"], ["a", "tasks"]]) {
    w.$("log").focus();
    assert.equal(await w.press(key), true, `${key} is the key of ${name}`);
    await w.clock(300);
    assert.equal(side.hidden, false);
    assert.equal(w.$(`side-${name}`).hidden, false, `${key} opens ${name}`);
    assert.equal(await w.press(key, {}, w.$("log")), true);
    assert.equal(side.hidden, true, `${key} again closes it`);
    // Opened by its key, closed by Esc from inside: the cursor is back in the conversation, not lost to the page.
    w.$("log").focus();
    await w.press(key);
    assert.equal(w.doc.activeElement, w.$("side-title"));
    assert.equal(await w.press("Escape"), true);
    assert.equal(side.hidden, true);
    assert.equal(w.doc.activeElement, w.$("log"), `after ${key} and Esc the cursor is where it was`);
  }
  // Opened by its key from inside the sheet of controls (which closes): Esc puts the cursor on the panel's button, not nowhere.
  w.$("tray-toggle").click();
  await w.clock(300);
  assert.equal(await w.press("f", {}, w.$("tray-head")), true);
  assert.equal(w.$("tray").hidden, true, "the sheet makes way for the panel");
  assert.equal(await w.press("Escape"), true);
  assert.equal(w.doc.activeElement, w.$("panel-files"));
  // Typing a d or an a in the message box is typing.
  w.$("prompt").focus();
  await w.press("d");
  assert.equal(side.hidden, true, "a key typed in the message box opens nothing");

  // The terminal: one click or x; the cursor goes to its line, where you type, and Esc there closes the panel, not the turn.
  w.$("log").focus();
  assert.equal(await w.press("x"), true);
  await w.clock(300);
  assert.equal(w.$("side-terminal").hidden, false);
  assert.equal(w.$("side-title").textContent, "Terminal");
  assert.equal(w.doc.activeElement, w.$("terminal-input"), "the cursor is in the terminal's line");
  assert.equal(await w.press("x"), false, "an x typed in the terminal's line is typing");
  assert.equal(side.hidden, false);
  assert.equal(await w.press("Escape"), true);
  assert.equal(side.hidden, true);
  assert.equal(w.doc.activeElement, w.$("log"));
  w.$("panel-terminal").click();
  await w.clock(300);
  assert.equal(w.$("side-terminal").hidden, false, "one click opens the terminal");
  w.$("side-close").click();

  // With nothing to show, a panel still opens, and says so in one line.
  w.$("panel-tasks").click();
  await w.clock(300);
  assert.equal(w.$("side-tasks-none").hidden, false);
  assert.match(w.page.text(w.$("side-tasks")), /No background tasks\./);
  // One panel at a time: the changes take the place of the tasks.
  w.$("panel-changes").click();
  await w.clock(300);
  assert.equal(w.$("side-tasks").hidden, true);
  assert.equal(w.$("side-changes").hidden, false);
  assert.equal(w.$("changes").hidden, false, "the kit's changes are shown in the panel");
  assert.ok(w.$("side-changes").contains(w.$("changes")));
  w.$("side-close").click();
  assert.equal(side.hidden, true);
  assert.equal(w.$("changes").hidden, true, "closing the panel closes the changes");
  assert.deepEqual(w.changes(), [], "opening and closing panels sent nothing that changes the session");
});

test("a past session offers the changes, not the background tasks", async (t) => {
  const w = await mindful(t, {
    search: `?p=${PAST_GAMMA}`,
    past: [pastRow(PAST_GAMMA, "/work/gamma", "rename the settings", 30)],
    states: { [PAST_GAMMA]: stateOf(PAST_GAMMA, "/work/gamma", { phase: "finished", items: [item("g1", "prompt", "rename it"), item("g2", "reply", "Renamed.")] }) },
  });
  await w.clock(2500);
  assert.equal(w.screen(), "session");
  assert.equal(w.$("panel-changes").hidden, false);
  assert.equal(w.$("panel-files").hidden, false);
  assert.equal(w.$("panel-tasks").hidden, true);
  assert.equal(w.$("panel-terminal").hidden, true, "no terminal on a past session");
  w.$("log").focus();
  await w.press("a");
  assert.equal(w.$("side").hidden, true, "a opens nothing on a past session");
});

// ---- T12 --------------------------------------------------------------------------------------------------------------------

test("a passage changes nothing", async (t) => {
  const alpha = stateOf("LA", "/work/alpha", { items: [item("i1", "prompt", "tidy the readme please"), item("i2", "reply", "The readme is tidied.")], phase: "working" });
  const w = await mindful(t, {
    search: "",
    sessions: [live("LA", "/work/alpha", { sessionId: "aaaaaaaa-0000-4000-8000-000000000001" })],
    past: [pastRow("aaaaaaaa-0000-4000-8000-000000000001", "/work/alpha", "tidy the readme", 0.2), pastRow(PAST_GAMMA, "/work/gamma", "rename the settings", 30)],
    states: { LA: alpha, [PAST_GAMMA]: stateOf(PAST_GAMMA, "/work/gamma", { phase: "finished", items: [item("g1", "prompt", "rename it"), item("g2", "reply", "Renamed.")] }) },
  });
  await w.clock(2500);
  assert.equal(w.screen(), "overview", "with no session named, the overview");
  assert.ok(w.project("/work/alpha") && w.project("/work/gamma"), "both projects are listed");
  assert.match(w.page.text(w.project("/work/alpha")), /[Ww]orking/, "alpha says it is working");
  assert.match(w.page.text(w.project("/work/gamma")), /last active/i, "gamma says when it was last active");

  // In, by the project's link: its latest session, the live one; nothing sent.
  w.project("/work/alpha").querySelector("a.go").click();
  await w.clock(1000);
  assert.equal(w.screen(), "session");
  assert.equal(w.loc.search, "?s=LA", "into the project's latest session, the live one");
  assert.deepEqual(w.changes(), [], "going in sent nothing");

  // Out, by the control: the session is left running, and nothing is sent.
  w.$("to-overview").click();
  await w.clock(1000);
  assert.equal(w.screen(), "overview");
  assert.equal(w.loc.search, "", "the overview's own address");
  assert.deepEqual(w.changes(), [], "coming out stopped, closed and answered nothing");
  assert.equal(w.$("projpane").hidden, false, "Back opens the session's project page, the screen before it");
  assert.equal(w.$("proj-title").textContent, "alpha");
  // The project just left says one short line, as every project does: no wall of what was asked and said (show, don't tell).
  const said = w.page.text(w.project("/work/alpha"));
  assert.doesNotMatch(said, /tidy the readme please|The readme is tidied|When you left/, "nothing of the conversation is repeated on the overview");
  assert.equal(w.project("/work/alpha").querySelector(".left"), null);

  // In and out by key: Ctrl+Shift+S back into the session left, s out again.
  await w.press("S", { ctrlKey: true, shiftKey: true });
  await w.clock(1000);
  assert.equal(w.loc.search, "?s=LA", "Ctrl+Shift+S goes back in to the session left");
  w.$("log").focus();
  assert.equal(await w.press("s"), true);
  await w.clock(1000);
  assert.equal(w.screen(), "overview", "s comes out");
  assert.deepEqual(w.changes(), []);

  // A project with only a past session: it is read, not resumed.
  w.project("/work/gamma").querySelector("a.go").click();
  await w.clock(1000);
  assert.equal(w.loc.search, `?p=${PAST_GAMMA}`, "a past session is read");
  assert.equal(w.$("pastbar").hidden, false, "with the kit's Resume offered");
  assert.deepEqual(w.changes(), [], "and not resumed");
  await w.press("S", { ctrlKey: true, shiftKey: true });
  await w.clock(1000);
  assert.equal(w.screen(), "overview");
  assert.deepEqual(w.changes(), [], "no passage sent anything");
  // The live session left was never closed: its stream was let go, nothing more.
  assert.ok(!w.posts.some((p) => /\/(interrupt|close|answer|resume|start)\b/.test(p.url)));
});

// ---- T13 --------------------------------------------------------------------------------------------------------------------

const seconds = (v) => (/ms$/.test(v) ? parseFloat(v) / 1000 : parseFloat(v));

test("still when asked to be", async (t) => {
  const css = noComments(themeCss());
  const reduce = mediaBlocks(css, "prefers-reduced-motion:\\s*reduce");
  // One rule in it reaches everything, and turns transitions and animations off.
  const all = /(^|\})\s*\*\s*,\s*\*::before\s*,\s*\*::after\s*\{([^}]*)\}/.exec(reduce);
  assert.ok(all, "the reduce-motion block has a rule for every element and its ::before and ::after");
  assert.match(all[2], /transition\s*:\s*none\s*!important/, "no transition");
  assert.match(all[2], /animation\s*:\s*none\s*!important/, "no animation");

  // And what it turns off is there to turn off: the pulse, about six a minute; the orb's fade, about two seconds; the passage.
  const keyframes = [...css.matchAll(/@keyframes\s+([a-z-]+)/g)].map((m) => m[1]);
  assert.ok(keyframes.length >= 1, "the pulse is an animation");
  const pulse = /\.orb[^{]*\{[^}]*animation\s*:\s*([a-z-]+)\s+([\d.]+m?s)/.exec(css);
  assert.ok(pulse && keyframes.includes(pulse[1]), "the orb pulses by a keyframe animation");
  const period = seconds(pulse[2]);
  assert.ok(period >= 8 && period <= 12, `the pulse's period is about ten seconds, six a minute (${period}s)`);
  const fade = /\.orb\s*\{[^}]*transition\s*:\s*opacity\s+([\d.]+m?s)/.exec(css);
  assert.ok(fade, "the orb fades");
  assert.ok(Math.abs(seconds(fade[1]) - 2) <= 0.5, `over about two seconds (${fade[1]})`);
  const passage = /\.screen\s*\{[^}]*transition\s*:\s*opacity\s+([\d.]+m?s)/.exec(css);
  assert.ok(passage, "a screen changes by a transition");
  const p = seconds(passage[1]);
  assert.ok(p >= 0.9 && p <= 1.3, `the passage takes about a second, as in the chosen sketch (${passage[1]})`);

  // No script waits on a transition or an animation, so every action is done whether they run or not.
  for (const f of fs.readdirSync(THEME).filter((x) => x.endsWith(".js"))) {
    const code = fs.readFileSync(path.join(THEME, f), "utf8");
    assert.doesNotMatch(code, /transitionend|animationend|transitionrun|animationiteration|getAnimations/, `web/mindfulness/${f} waits on no transition`);
  }

  // With reduce-motion asked for, every action is done: in, out, the orb, at once.
  const w = await mindful(t, {
    search: "",
    reduceMotion: true,
    sessions: [live("LA", "/work/alpha"), live("LB", "/work/beta", { phase: "waiting", waiting: 1, waitingFor: "Write notes.txt" })],
    states: { LA: stateOf("LA", "/work/alpha") },
  });
  await w.clock(200);
  w.project("/work/alpha").querySelector("a.go").click();
  await w.clock(200);
  assert.equal(w.screen(), "session", "in");
  assert.equal(w.orbOn(), true, "the orb is there, still");
  w.$("orb").click();
  await settle();
  assert.equal(w.$("orb-panel").hidden, false, "it opens");
  w.$("orb-panel").querySelector("button.orb-go").click();
  await w.clock(200);
  assert.equal(w.loc.search, "?s=LB", "and goes to the session waiting");
  w.$("to-overview").click();
  await w.clock(200);
  assert.equal(w.screen(), "overview", "out");
  assert.deepEqual(w.changes(), []);
});

// ---- the review of the first build (4a, 4c, 4e, 4f) and the typeface -------------------------------------------------------

test("each session keeps its own draft, and Enter sends it only to its own session", async (t) => {
  const w = await mindful(t, {
    search: "?s=LA",
    sessions: [live("LA", "/work/alpha", { phase: "idle" }), live("LB", "/work/beta", { phase: "idle" })],
    states: { LA: stateOf("LA", "/work/alpha", { phase: "idle" }), LB: stateOf("LB", "/work/beta", { phase: "idle" }) },
  });
  await w.clock(2500);
  const box = w.$("prompt");
  w.type("words for alpha");
  // To beta: its box is empty, not alpha's draft; Enter there sends nothing at all.
  await w.go("?s=LB");
  assert.equal(w.screen(), "session");
  assert.equal(box.value, "", "beta's box does not hold alpha's draft");
  assert.equal(await w.press("Enter", {}, box), true);
  assert.deepEqual(w.prompts(), [], "an empty box sends nothing, and alpha's words never reach beta");
  w.type("beta's own");
  // Back to alpha: its draft is there again; beta's is kept for beta.
  await w.go("?s=LA");
  assert.equal(box.value, "words for alpha", "alpha's draft is back");
  await w.press("Enter", {}, box);
  await w.clock(100);
  assert.deepEqual(w.prompts(), [["LA", "words for alpha"]], "Enter sends alpha's words to alpha");
  await w.go("?s=LB");
  assert.equal(box.value, "beta's own", "beta's draft waited for it");
  // The overview and a past session have no box: going there and back keeps the draft and puts nothing in a box meanwhile.
  await w.go("");
  assert.equal(w.screen(), "overview");
  assert.equal(box.value, "", "no draft shows while no live session is");
  await w.go("?s=LB");
  assert.equal(box.value, "beta's own");
  assert.deepEqual(w.prompts(), [["LA", "words for alpha"]], "nothing else was sent");
});

test("the note and the controls open over the head and the column only, never over a request or the message box", async (t) => {
  // What a page stand-in can say: where each thing is placed, that opening the note or the controls hides and moves nothing of a
  // request waiting here, and that the stylesheet keeps the note and the sheet out of the foot's row. The measured positions at
  // 800x600 and 1280x800 are the walk-through's.
  const w = await mindful(t, {
    search: "?s=LA",
    sessions: [live("LA", "/work/alpha", { phase: "waiting", waiting: 1, waitingFor: "Write notes.txt" }), live("LB", "/work/beta", { phase: "waiting", waiting: 1, waitingFor: "Bash ls" })],
    states: { LA: stateOf("LA", "/work/alpha", { phase: "waiting", requests: [request()] }) },
  });
  await w.clock(2500);
  const foot = w.$("foot");
  const req = w.$("request");
  assert.equal(req.hidden, false, "a request waits here");
  assert.ok(foot.contains(req) && foot.contains(w.$("send")) && foot.contains(w.$("prompt")), "the request and the message box are in the foot");
  for (const id of ["tray", "orb-panel", "orb-zone"]) {
    assert.ok(!foot.contains(w.$(id)) && !w.$(id).contains(foot), `${id} is not in the foot`);
    assert.equal(w.$(id).parentNode, w.$("session-screen"), `${id} is placed on the session's screen, beside the foot`);
  }
  const whole = () => [req.hidden, req.parentNode, w.page.text(req)];
  const before = whole();
  w.$("orb").click();
  await settle();
  assert.equal(w.$("orb-panel").hidden, false, "the note is open");
  assert.deepEqual(whole(), before, "the request is as it was: shown, in place, all its words");
  w.$("tray-toggle").click();
  await settle();
  assert.equal(w.$("tray").hidden, false, "the controls are open");
  assert.deepEqual(whole(), before, "and still, with the controls open");
  assert.match(w.page.text(req), /Write/, "what it asks");
  assert.ok(req.querySelector("button.allow") && req.querySelector("button.deny"), "both answers are there");

  // The stylesheet: the foot is the third row; the note, the glow and the sheet are in the rows above it, or, in a wide window,
  // beside a column and foot that make room for them (their width and margin fit inside the room made).
  const css = noComments(themeCss());
  const rule = (sel) => {
    const at = css.search(new RegExp(`(^|\\})\\s*${sel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\{`));
    assert.ok(at >= 0, `a rule for ${sel}`);
    return blockAfter(css, at);
  };
  assert.match(rule(".foot"), /grid-row:\s*3\s*;/, "the foot is the screen's last row");
  assert.match(rule(".foot"), /max-height:\s*calc\(100cqh/, "and never taller than the screen leaves it, so Send stays on it");
  assert.match(rule(".session"), /grid-template-rows:\s*var\(--head\)\s+minmax\(0,\s*1fr\)\s+auto/, "head, column, foot");
  for (const sel of [".orb-panel", ".tray"]) assert.match(rule(sel), /grid-row:\s*1 \/ 3\s*;/, `${sel} spans the head and the column, not the foot`);
  assert.match(rule(".orb-zone"), /grid-row:\s*2\s*;/, "the glow is beside the column");
  const wide = mediaBlocks(css, "min-width:\\s*1180px");
  const rem = (v) => parseFloat(v);
  const room = (part) => rem(new RegExp(`\\.session:has\\(> \\.${part}:not\\(\\[hidden\\]\\)\\) > \\.foot \\{ padding-right: ([\\d.]+)rem`).exec(wide)?.[1]);
  const tray = rule(".tray");
  const trayWidth = rem(/width:\s*min\(([\d.]+)rem/.exec(tray)[1]) + 2 * 0.75;
  assert.ok(room("tray") >= trayWidth, `in a wide window the foot makes ${room("tray")}rem of room for the sheet's ${trayWidth}rem`);
  // The note moves nothing: opening it makes no room in the column or the foot; in a wide window it sits in the margin beside the
  // column, in the column's row, never the foot's.
  assert.doesNotMatch(css, /:has\(> \.orb-panel[^{]*\{[^}]*padding/, "the note opening changes no padding of the work");
  assert.match(wide, /\.orb-panel \{ grid-row: 2 \/ 3;[^}]*width: clamp\([\d.]+rem, \(100vw - var\(--column\)\) \/ 2 - [\d.]+rem, [\d.]+rem\)/, "wide: beside the column, as wide as the margin allows");
  assert.doesNotMatch(blockAfter(css, css.search(/@keyframes open-soft/)), /translate/, "and it fades in where it is, it does not slide");
  assert.deepEqual(w.changes(), [], "opening them answered nothing");
});

test("on a phone every button of the session's head is inside the window", () => {
  const css = noComments(themeCss());
  const phone = mediaBlocks(css, "max-width:\\s*30rem");
  const side = mediaBlocks(css, "max-width:\\s*40rem");
  const rem = (re, from = phone) => {
    const m = re.exec(from);
    assert.ok(m, `${re}`);
    return parseFloat(m[1]);
  };
  assert.match(phone, /\.head \.full-toggle \{ display: none; \}/);
  const head = /<header class="head">[^]*?<\/header>/.exec(fs.readFileSync(path.join(THEME, "index.html"), "utf8"))[0];
  const buttons = [...head.matchAll(/<button [^>]*class="([^"]*)"/g)].map((m) => m[1]).filter((c) => !c.includes("full-toggle"));
  assert.ok(buttons.length >= 6 && buttons.every((c) => c.includes("round")), buttons.join(" | "));
  // Back, name, state (a dot), the panels' group and the controls, with a gap between each; the name may shrink to nothing.
  const wide = buttons.length * rem(/\.head \.round \{ width: ([\d.]+)rem/) + 2 * rem(/--side: ([\d.]+)rem/, side) + 4 * rem(/\.head \{ gap: ([\d.]+)rem/) + 0.5 + rem(/\.panel-buttons \{ gap: 0; padding-right: ([\d.]+)rem; margin-right: 0;/);
  assert.ok(wide * 16 + 1 <= 320, `${wide * 16 + 1}px of a 320px window`);
});

test("a project whose sessions record no folder is listed, and goes in", async (t) => {
  const NOFOLDER = "ffffffff-0000-4000-8000-000000000009";
  const w = await mindful(t, {
    past: [pastRow(PAST_GAMMA, "/work/gamma", "rename the settings", 3), { ...pastRow(NOFOLDER, null, "a session from somewhere", 30) }],
    states: { [NOFOLDER]: { ...stateOf(NOFOLDER, null), phase: "finished", items: [item("n1", "prompt", "hello"), item("n2", "reply", "Hello.")] } },
  });
  await w.clock(2500);
  const li = w.doc.querySelectorAll("li.project").find((x) => x.dataset.key === "");
  assert.ok(li, "the project with no folder is in the overview");
  assert.match(w.page.text(li), /No folder recorded/, "named for what it is");
  assert.equal(li.querySelector("button.newhere"), null, "with no New session: there is nowhere to start one");
  li.querySelector("a.go").click();
  await w.clock(1000);
  assert.equal(w.loc.search, `?p=${NOFOLDER}`, "going in reads its session");
  assert.equal(w.screen(), "session");
  assert.deepEqual(w.changes(), []);
});

test("going into a project that waits on you opens the session that waits, not merely the newest", async (t) => {
  const w = await mindful(t, {
    sessions: [live("LA1", "/work/alpha", { phase: "working" }), live("LA2", "/work/alpha", { phase: "waiting", waiting: 1, waitingFor: "Bash ls" })],
    states: { LA2: stateOf("LA2", "/work/alpha", { phase: "waiting", requests: [request()] }) },
  });
  await w.clock(2500);
  assert.match(w.page.text(w.project("/work/alpha")), /Waiting on you: Bash ls\./, "the project says it waits, and for what");
  w.project("/work/alpha").querySelector("a.go").click();
  await w.clock(1000);
  assert.equal(w.loc.search, "?s=LA2", "the session that waits");
  assert.deepEqual(w.changes(), [], "and going in answered nothing");
  // From there, s out and the project just left is that one; Ctrl+Shift+S goes back to it.
  w.$("log").focus();
  await w.press("s");
  await w.clock(1000);
  await w.press("S", { ctrlKey: true, shiftKey: true });
  await w.clock(1000);
  assert.equal(w.loc.search, "?s=LA2");
});

test("the project just left is the session shown, even when you leave before its first state came", async (t) => {
  const alpha = stateOf("LA", "/work/alpha", { items: [item("i1", "prompt", "tidy the readme please"), item("i2", "reply", "Tidied.")], phase: "idle" });
  const w = await mindful(t, {
    search: "?s=LA",
    sessions: [live("LA", "/work/alpha", { phase: "idle" }), live("LB", "/work/beta", { phase: "idle" })],
    states: { LA: alpha, LB: stateOf("LB", "/work/beta", { phase: "idle" }) },
  });
  await w.clock(2500);
  // To beta, and out at once, before beta's stream has sent anything: the stream's first state comes on the next turn of the loop.
  w.loc.search = "?s=LB";
  for (const fn of w.win._l.popstate ?? []) fn({});
  w.loc.search = "";
  for (const fn of w.win._l.popstate ?? []) fn({});
  await w.clock(1000);
  assert.equal(w.screen(), "overview");
  assert.doesNotMatch(w.page.text(w.project("/work/alpha")), /tidy the readme please/, "alpha is not said to be the one just left");
  await w.press("S", { ctrlKey: true, shiftKey: true });
  await w.clock(1000);
  assert.equal(w.loc.search, "?s=LB", "Ctrl+Shift+S goes back to beta, the session that was shown");
});

test("the typeface: three choices, Reading by default, kept, and applied at once without moving the cursor", async (t) => {
  const { FACES, DEFAULT_FACE, FACE_KEY } = await import(pathToFileURL(path.join(THEME, "typeface.js")).href);
  assert.deepEqual(FACES.map((f) => f.id), ["reading", "system", "dyslexia"]);
  assert.deepEqual(FACES.map((f) => f.label), ["Reading", "System", "Dyslexia"]);
  assert.equal(DEFAULT_FACE, "reading");

  // The stylesheet: one property for the face, a stack for each choice, the system's own as the fallback; code is monospace in all.
  const css = noComments(themeCss());
  const root = propsOf(blockAfter(css, css.search(/(^|\n):root\s*\{/)));
  assert.match(root["--face"], /^"Lexend", var\(--face-system\)$/, "Reading is Lexend, then the system's face");
  assert.match(css, /:root\[data-face="system"\]\s*\{\s*--face:\s*var\(--face-system\);/);
  assert.match(css, /:root\[data-face="dyslexia"\]\s*\{\s*--face:\s*"OpenDyslexic", var\(--face-system\);/);
  assert.match(css, /body\s*\{[^}]*font:[^;]*var\(--face\)/, "the whole theme takes it");
  assert.match(css, /pre, code[^{]*\{\s*font-family:\s*var\(--mono\)/, "code stays monospace");
  for (const f of ["Lexend-Variable.ttf", "OpenDyslexic-Regular.woff2", "OpenDyslexic-Bold.woff2", "Lexend-OFL.txt", "OpenDyslexic-OFL.txt"]) {
    assert.ok(fs.existsSync(path.join(THEME, "fonts", f)), `fonts/${f} ships with the theme`);
  }

  // Before the first paint: the plain script in the head sets the face kept, and only one of the three.
  const early = fs.readFileSync(path.join(THEME, "face-early.js"), "utf8");
  assert.match(fs.readFileSync(path.join(THEME, "index.html"), "utf8"), /<script src="\/web\/mindfulness\/face-early\.js"><\/script>\s*<link rel="stylesheet"/, "it runs before the stylesheet, so before any paint");
  assert.match(early, new RegExp(`var FACES = \\[${FACES.map((f) => `"${f.id}"`).join(", ")}\\]`), "it knows the same three");
  assert.ok(early.includes(`"${FACE_KEY}"`), "and reads the same key");
  const runEarly = (saved) => {
    const attrs = {};
    const sandbox = { window: { localStorage: { getItem: () => saved } }, document: { documentElement: { setAttribute: (k, v) => (attrs[k] = v) } } };
    vm.runInNewContext(early, sandbox);
    return attrs["data-face"];
  };
  assert.equal(runEarly(null), "reading", "nothing kept: Reading");
  assert.equal(runEarly("dyslexia"), "dyslexia");
  assert.equal(runEarly("comic"), "reading", "anything else: Reading");

  // On the page: the choice is in the controls and on the overview; choosing applies it, keeps it, moves no focus, sends nothing.
  const kept = new Map();
  const storage = { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, String(v)) };
  const w = await mindful(t, { search: "?s=LA", sessions: [live("LA", "/work/alpha")], states: { LA: stateOf("LA", "/work/alpha") }, storage });
  await w.clock(2500);
  const inTray = w.$("tray").querySelectorAll("input.face-choice");
  const inOverview = w.$("overview").querySelectorAll("input.face-choice");
  assert.deepEqual(inTray.map((r) => r.value), ["reading", "system", "dyslexia"], "in the controls");
  assert.deepEqual(inOverview.map((r) => r.value), ["reading", "system", "dyslexia"], "and on the overview");
  w.$("log").focus();
  const focusBefore = w.doc.focusLog.length;
  const dys = inTray.find((r) => r.value === "dyslexia");
  dys.checked = true;
  dys.dispatchEvent({ type: "change", bubbles: true });
  await settle();
  assert.equal(w.doc.documentElement.getAttribute("data-face"), "dyslexia", "applied at once");
  assert.equal(kept.get(FACE_KEY), "dyslexia", "and kept");
  assert.equal(inOverview.find((r) => r.value === "dyslexia").checked, true, "the overview's control says the same");
  assert.equal(w.doc.focusLog.length, focusBefore, "no focus moved");
  assert.deepEqual(w.changes(), [], "nothing sent");
});

test("decoration holds no text and is hidden from screen readers", async (t) => {
  const w = await mindful(t, {});
  await w.clock(2500);
  for (const node of [w.doc.querySelector(".bloom"), w.$("grain")]) {
    assert.equal(node.getAttribute("aria-hidden"), "true");
    assert.equal(w.page.text(node), "");
  }
});

test("the overview at a glance: a project has one picture everywhere, a card says one short line", async (t) => {
  const art = await import(pathToFileURL(path.join(THEME, "art.js")).href);
  // The user's choice, 2026-12-08: three kinds of picture, mixed across projects (a map's lines, a pile of stones, still water).
  assert.deepEqual([...art.COMPOSITIONS], ["contour", "stones", "tide"], "the three kinds of picture");
  // A project has one picture, the same wherever it is shown (the user's rule, 2026-12-08): the kind comes from the folder alone,
  // and nothing can ask for another. Over many folders every kind turns up.
  assert.equal(art.distinctCompositions, undefined, "no way to give a project another kind for one page");
  const kinds = new Set();
  for (let i = 0; i < 60; i++) {
    const own = art.artFor(`/work/p${i}`);
    assert.deepEqual(art.artFor(`/work/p${i}`), own, "always the same for a folder");
    kinds.add(own.composition);
  }
  assert.equal(kinds.size, 3, "every kind is some project's");
  for (const f of fs.readdirSync(THEME).filter((x) => x.endsWith(".js") && x !== "art.js")) assert.doesNotMatch(fs.readFileSync(path.join(THEME, f), "utf8"), /drawArt\([^)]*composition/, `${f}: no page chooses a picture's kind`);

  const w = await mindful(t, {
    sessions: [live("LA", "/work/alpha", { phase: "waiting", waiting: 1, waitingFor: "Write notes.txt" })],
    past: [pastRow(PAST_GAMMA, "/work/gamma", "one", 0.1), pastRow("eeeeeeee-0000-4000-8000-000000000004", "/work/delta", "two", 30), pastRow("eeeeeeee-0000-4000-8000-000000000005", "/work/epsilon", "three", 50), pastRow("eeeeeeee-0000-4000-8000-000000000006", "/work/zeta", "four", 100)],
  });
  await w.clock(2500);
  const seen = (li) => w.page.text(li.querySelector(".state"));
  assert.match(seen(w.project("/work/alpha")), /^Waiting on you: Write notes\.txt$/, "a cover: one short line");
  const card = w.project("/work/zeta");
  assert.ok(card.classList.contains("card"), "older projects are cards under Earlier");
  assert.equal(seen(card), "4 days ago", "a card: one short line");
  assert.equal(card.querySelector(".state").getAttribute("aria-hidden"), "true", "the short line is for the eye");
  assert.match(w.page.text(card.querySelector(".sr")), /Last active 4 days ago\./, "the whole sentence is for the ear");
});

test("a calm request card: its key help waits behind a small Keys disclosure, still in the card", async (t) => {
  const w = await mindful(t, {
    search: "?s=LA",
    sessions: [live("LA", "/work/alpha", { phase: "waiting", waiting: 1 })],
    states: { LA: stateOf("LA", "/work/alpha", { phase: "waiting", requests: [request()] }) },
  });
  await w.clock(2500);
  const req = w.$("request");
  const box = req.querySelector("details.req-keys");
  assert.ok(box, "a Keys disclosure in the card");
  assert.equal(box.open, false, "closed until asked");
  assert.equal(box.querySelector("summary").textContent, "Keys");
  assert.match(w.page.text(box), /Press y to allow/, "holding the kit's own words, unchanged");
  assert.equal(req.querySelectorAll("p.hint.keys").length, 1, "once");
  // The keys still work as before: y allows, after the card has been there a moment.
  w.$("log").focus();
  await w.clock(3000);
  await w.press("y");
  await w.clock(100);
  assert.ok(w.posts.some((p) => /\/answer$/.test(p.url) && p.body.answer?.allow === true), "y allowed it");
});

test("text size and density: kept, set before the first paint, and every choice has its rule in the stylesheet", async () => {
  const { SETTINGS, setChoice, savedChoice } = await import(pathToFileURL(path.join(THEME, "size.js")).href);
  assert.deepEqual(SETTINGS.map((s) => s.name), ["size", "width", "density"]);
  const early = fs.readFileSync(path.join(THEME, "face-early.js"), "utf8");
  const css = themeCss();
  for (const s of SETTINGS) {
    assert.ok(early.includes(`["${s.name}", "${s.key}", [${s.choices.map((c) => `"${c.id}"`).join(", ")}]]`), `face-early.js knows the same ${s.name} choices`);
    for (const c of s.choices) if (c.id !== s.fallback) assert.ok(css.includes(`:root[data-${s.name}="${c.id}"]`), `a rule for ${s.name} ${c.id}`);
    const kept = new Map();
    const storage = { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => void kept.set(k, v) };
    const attrs = new Map();
    const doc = { documentElement: { setAttribute: (k, v) => void attrs.set(k, v) }, querySelectorAll: () => [] };
    assert.equal(savedChoice(storage, s), s.fallback, "the default until one is chosen");
    const other = s.choices.find((c) => c.id !== s.fallback).id;
    assert.equal(setChoice(doc, storage, s, other), other);
    assert.equal(attrs.get(`data-${s.name}`), other);
    assert.equal(savedChoice(storage, s), other, "kept");
    assert.equal(setChoice(doc, storage, s, "nonsense"), s.fallback, "an unknown choice is the default");
  }
});

test("scratch and temporary folders are told apart from projects", async () => {
  const { isAside } = await import(pathToFileURL(path.join(THEME, "words.js")).href);
  for (const cwd of ["/tmp/x", "/private/tmp/claude-501/s/1/scratchpad/e10", "/private/var/folders/ab/cd/T/undivided-smoke-1", "/Users/someone/.undivided/scratch/scratch-2026-12-24-a1b2c3", "/home/someone/.undivided/scratch", "/Users/someone/Library/Application Support/Claude/scratch-workspaces/a/b/scratch-2026-10-20-b9da27"]) assert.equal(isAside(cwd), true, cwd);
  for (const cwd of ["/Users/someone/Projects/undivided", "/Users/someone/.undivided", "/Users/someone/undivided/scratch/x", "/Users/someone/.undivided/scratches", "/Users/someone/tmp-notes", "/srv/tmp/app", null, undefined, ""]) assert.equal(isAside(cwd), false, String(cwd));
});

test("a repository's worktrees are gathered under the repository, the session that waits first", async () => {
  const { gather, rootOf } = await import(pathToFileURL(path.join(THEME, "words.js")).href);
  assert.equal(rootOf("/work/app/.claude/worktrees/fix-1"), "/work/app");
  assert.equal(rootOf("/work/app/.worktrees/fix-2/sub/dir"), "/work/app");
  assert.equal(rootOf("/work/app"), "/work/app");
  assert.equal(rootOf(null), null);
  const row = (key, extra) => ({ key, live: false, ended: false, updatedAt: 1, phaseKind: null, ...extra });
  const out = gather([
    { cwd: "/work/app/.claude/worktrees/fix-1", name: "fix-1", sessions: [row("a", { updatedAt: 30 })] },
    { cwd: "/work/other", name: "other", sessions: [row("b")] },
    { cwd: "/work/app", name: "app", sessions: [row("c", { updatedAt: 10 }), row("d", { live: true, phaseKind: "waiting", updatedAt: 5 })] },
  ]);
  assert.deepEqual(out.map((p) => [p.cwd, p.name, p.sessions.map((r) => r.key)]), [["/work/app", "app", ["d", "a", "c"]], ["/work/other", "other", ["b"]]]);
});

// ---- the panel's width ---------------------------------------------------------------------------------------------------------

test("the panel beside the conversation can be made wider or narrower, by dragging or by key, within limits", async () => {
  const G = await import("../web/mindfulness/grip.js");
  assert.equal(G.clampSide(100, 1400), G.SIDE_MIN, "never narrower than the narrowest");
  assert.equal(G.clampSide(5000, 1400), Math.round(1400 * G.SIDE_SHARE), "never more than its share of the session");
  assert.equal(G.clampSide(600.4, 1400), 600);
  assert.equal(G.clampSide(NaN, 1400), null);
  assert.equal(G.gripKey("ArrowLeft", 600, 1400), 600 + G.SIDE_STEP, "the handle is on the left edge: left widens");
  assert.equal(G.gripKey("ArrowRight", 600, 1400), 600 - G.SIDE_STEP);
  assert.equal(G.gripKey("ArrowRight", G.SIDE_MIN, 1400), G.SIDE_MIN);
  assert.equal(G.gripKey("Home", 600, 1400), G.sideMax(1400));
  assert.equal(G.gripKey("End", 600, 1400), G.SIDE_MIN);
  assert.equal(G.gripKey("a", 600, 1400), null, "other keys are left alone");

  // The width is kept, and what is kept is read back only when it is a width.
  const kept = new Map();
  const storage = { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, v), removeItem: (k) => kept.delete(k) };
  assert.equal(G.savedSide(storage), null);
  kept.set(G.SIDE_KEY, "640");
  assert.equal(G.savedSide(storage), 640);
  kept.set(G.SIDE_KEY, "nonsense");
  assert.equal(G.savedSide(storage), null);
  assert.equal(G.savedSide({ getItem() { throw new Error("refused"); } }), null);

  // Wired: a key on the handle sets the width on the session and keeps it; Delete goes back to the theme's own width.
  const props = new Map();
  const attrs = new Map();
  const handlers = new Map();
  const session = { clientWidth: 1400, dataset: {}, style: { setProperty: (k, v) => props.set(k, v), removeProperty: (k) => props.delete(k) } };
  const side = { getBoundingClientRect: () => ({ width: 600, right: 1400 }) };
  const grip = { setAttribute: (k, v) => attrs.set(k, v), addEventListener: (k, f) => handlers.set(k, f) };
  kept.clear();
  G.wireGrip(storage, { session, side, grip });
  assert.equal(props.has("--side-w"), false, "nothing kept: the theme's own width");
  let stopped = 0;
  handlers.get("keydown")({ key: "ArrowLeft", preventDefault() {}, stopPropagation: () => stopped++ });
  assert.equal(props.get("--side-w"), "632px");
  assert.equal(session.dataset.sideW, "set");
  assert.equal(kept.get(G.SIDE_KEY), "632");
  assert.equal(attrs.get("aria-valuenow"), "632");
  assert.equal(stopped, 1, "the arrow key is the handle's: it does not also move anything else");
  handlers.get("pointerdown")({ button: 0, pointerId: 1, preventDefault() {} });
  handlers.get("pointermove")({ clientX: 900 });
  assert.equal(props.get("--side-w"), "500px", "dragging: from the pointer to the panel's right edge");
  handlers.get("pointerup")({ pointerId: 1 });
  assert.equal(session.dataset.sizing, undefined);
  handlers.get("keydown")({ key: "Delete", preventDefault() {} });
  assert.equal(props.has("--side-w"), false);
  assert.equal(kept.has(G.SIDE_KEY), false);

  const page = fs.readFileSync(new URL("../web/mindfulness/index.html", import.meta.url), "utf8");
  assert.match(page, /<\/aside>\s*<div id="side-grip"[^>]*role="separator"[^>]*tabindex="0"/, "the handle follows the panel, and the keyboard reaches it");
});

// ---- the new-session window: `/` offers what a session in the chosen folder would offer -------------------------------------------

/** What the open `/` picker of the new-session window lists: the command names. */
const slashNames = (w) => w.doc.getElementById("fresh-picker-list").children.map((li) => li.textContent.split(/\s/)[0].replace(/^\//, ""));

/** Types `/` (and what follows it) into the first message of the new-session window. */
async function typeSlash(w, text = "/") {
  const box = w.$("fresh-text");
  box.focus();
  box.value = text;
  box.setSelectionRange(text.length, text.length);
  box.dispatchEvent({ type: "input", bubbles: true });
  await settle();
}

test("the new-session window: `/` lists the folder's own commands once the folder is chosen, and the built-in list until they come", async (t) => {
  const w = await mindful(t, { sessions: [live("LA", "/work/alpha"), live("LB", "/work/beta")] });
  await w.clock(2500);
  let release;
  const gate = new Promise((r) => (release = r));
  const own = w.answers.commands;
  w.answers.commands = async (cwd) => (await gate, own(cwd));

  w.$("new-session").click();
  await settle();
  assert.equal(w.$("fresh").hidden, false, "the window is open");
  assert.equal(w.$("fresh-project").value, "/work/alpha", "a folder is chosen as it opens");
  assert.deepEqual(w.commandAsks, ["/work/alpha"], "the folder's commands are asked for at once");

  await typeSlash(w);
  assert.ok(slashNames(w).includes("hello"), "the built-in list shows while the folder's is on its way");
  assert.ok(!slashNames(w).includes("project-alpha"));

  release();
  await settle();
  assert.ok(slashNames(w).includes("project-alpha"), "the open picker takes the folder's list when it arrives");
  assert.ok(slashNames(w).includes("hello"), "which holds the built-in ones too");
  assert.ok(!slashNames(w).includes("doctor"), "the ones that stay in the CLI are not offered");
});

test("the new-session window: another folder is another list, a typed path is looked up once it settles, and an answer for a folder no longer chosen is dropped", async (t) => {
  const w = await mindful(t, { sessions: [live("LA", "/work/alpha"), live("LB", "/work/beta")] });
  await w.clock(2500);
  const slow = new Map(); // cwd -> release
  const own = w.answers.commands;
  w.answers.commands = (cwd) => (slow.has(cwd) ? new Promise((r) => slow.get(cwd).push(() => r(own(cwd)))) : own(cwd));
  slow.set("/work/alpha", []);

  w.$("new-session").click();
  await settle();
  // Alpha's answer is slow; the person chooses beta before it comes.
  const select = w.$("fresh-project");
  select.value = "/work/beta";
  select.dispatchEvent({ type: "change", bubbles: true });
  await settle();
  assert.deepEqual(w.commandAsks, ["/work/alpha", "/work/beta"]);
  await typeSlash(w);
  assert.ok(slashNames(w).includes("project-beta"), "beta's list is on show");
  slow.get("/work/alpha").forEach((release) => release());
  await settle();
  assert.ok(slashNames(w).includes("project-beta") && !slashNames(w).includes("project-alpha"), "alpha's late answer is dropped");

  // A typed path: nothing is asked per key, one question once typing stops.
  select.value = "other";
  select.dispatchEvent({ type: "change", bubbles: true });
  await settle();
  const path = w.$("fresh-path");
  const asks = w.commandAsks.length;
  for (const typed of ["/w", "/wo", "/work/ga", "/work/gamma"]) {
    path.value = typed;
    path.dispatchEvent({ type: "input", bubbles: true });
    await w.clock(50);
  }
  assert.equal(w.commandAsks.length, asks, "no question while the path is still being typed");
  await w.clock(600);
  assert.deepEqual(w.commandAsks.slice(asks), ["/work/gamma"], "one question for the path that was typed");
  await typeSlash(w);
  assert.ok(slashNames(w).includes("project-gamma"));

  // No folder (a scratch one is made): the built-in list, and nothing asked.
  select.value = "none";
  select.dispatchEvent({ type: "change", bubbles: true });
  await w.clock(600);
  assert.equal(w.commandAsks.length, asks + 1, "no folder: nothing asked");
});

// ---- connections: what sessions run on -------------------------------------------------------------------------------------------

const MADE_UP = "made-up-key-0123456789";
const storeOf = (t, env = {}) => createConnections({ file: path.join(tempRoot(t), "own", "connections.json"), env });
const words = (w, id) => w.$(id).textContent;
const pick = (w, id, value) => {
  w.$(id).value = value;
  w.$(id).dispatchEvent({ type: "change", bubbles: true });
};
const buttonIn = (node, text) => node.querySelectorAll("button").find((b) => b.textContent === text) ?? null;
/** Waits for a store that writes a real file (the page's clock is a stand-in, the disk is not). */
async function until(ok) {
  for (let i = 0; i < 400 && !ok(); i++) await settle();
  assert.ok(ok(), String(ok));
}
async function save(w) {
  w.$("conns-form").dispatchEvent({ type: "submit", bubbles: true });
  await settle();
}

test("the connections: from the settings, one is added, chosen, and removed after a second press, by keyboard focus all the way", async (t) => {
  const store = storeOf(t);
  const w = await mindful(t, { connections: store });
  w.$("ov-menu").click();
  w.$("open-connections").click();
  await settle();
  assert.equal(w.$("ov-foot").hidden, true, "the settings close");
  assert.equal(w.$("conns").hidden, false);
  assert.equal(w.doc.activeElement, w.$("conns-title"));
  assert.match(words(w, "conns-list"), /Claude login.*New sessions use this/);

  w.$("conns-add").click();
  assert.equal(w.doc.activeElement, w.$("conns-kind"));
  assert.equal(w.$("conns-key").type, "password", "what is typed does not show");
  pick(w, "conns-kind", "openrouter");
  w.$("conns-key").value = MADE_UP;
  assert.equal(w.$("conns-use").checked, true, "one that is added is meant to be used");
  w.$("conns-use").checked = false;
  await save(w);
  await until(() => w.$("conns-list").children.length === 2);
  assert.deepEqual([w.$("conns-key").value, w.$("conns-form").hidden], ["", true], "the key does not stay on the page");
  assert.match(words(w, "conns-say"), /do not use it until you choose it/);
  assert.equal(store.list().inUse, "Claude login");

  buttonIn(w.$("conns-list").children[1], "Use for new sessions").click();
  await until(() => /now use OpenRouter/.test(words(w, "conns-say")));
  assert.equal(store.list().inUse, "OpenRouter");
  assert.equal(w.doc.activeElement, w.$("conns-title"), "the button pressed is gone, and the cursor is still on the page");

  buttonIn(w.$("conns-list"), "Remove").click();
  assert.equal(w.doc.activeElement.textContent, "Keep it", "it asks, with the cursor on the answer that changes nothing");
  assert.equal(store.list().connections.length, 2);
  assert.match(words(w, "conns-list"), /New sessions will then use Claude login\./, "it is the one in use: what follows is said first");
  await w.press("Escape");
  assert.equal(w.$("conns").hidden, false, "Esc keeps it, and the page stays");
  assert.equal(w.doc.activeElement?.getAttribute("aria-label"), "Remove: OpenRouter (asks first)");
  buttonIn(w.$("conns-list"), "Remove").click();
  buttonIn(w.$("conns-list"), "Yes, remove it").click();
  await until(() => w.$("conns-list").children.length === 1);
  assert.equal(words(w, "conns-say"), "OpenRouter was removed. New sessions now use Claude login.");
  assert.equal(store.list().inUse, "Claude login");
  assert.ok(!w.doc.body.textContent.includes(MADE_UP));

  await w.press("Escape");
  assert.equal(w.$("conns").hidden, true);
  assert.equal(w.doc.activeElement, w.$("ov-menu"), "Esc goes back to where it was opened from");
});

test("the connections: a key from the shell is offered and saved only on Save, and plain http has to be accepted", async (t) => {
  const store = storeOf(t, { OPENROUTER_API_KEY: MADE_UP });
  const w = await mindful(t, { connections: store });
  w.$("open-connections").click();
  await settle();
  assert.match(words(w, "conns-offers"), /OPENROUTER_API_KEY.*not used/);
  buttonIn(w.$("conns-offers"), "Add it").click();
  assert.deepEqual([w.$("conns-kind").value, w.$("conns-variable").value, w.$("conns-form").hidden], ["openrouter", "OPENROUTER_API_KEY", false]);
  assert.equal(w.posts.length, 0, "nothing is sent by that press");
  await save(w);
  await until(() => w.$("conns-list").children.length === 2);
  assert.equal(w.posts[0].body.keyFrom, "OPENROUTER_API_KEY");
  assert.equal(w.posts[0].body.key, undefined);

  w.$("conns-add").click();
  pick(w, "conns-kind", "gateway");
  w.$("conns-address").value = "http://192.168.1.9:4000";
  w.$("conns-key").value = MADE_UP;
  await save(w);
  await until(() => words(w, "conns-form-problem"));
  assert.match(words(w, "conns-form-problem"), /http, not https/);
  assert.equal(w.doc.activeElement, w.$("conns-plain"), "the cursor is on what has to be accepted");
  assert.equal(w.$("conns-plain").getAttribute("aria-describedby"), "conns-form-problem", "and why is read with it");
  const parts = [...w.$("conns-form").children];
  assert.ok(parts.indexOf(w.$("conns-form-problem")) < parts.findIndex((n) => n.contains(w.$("conns-plain"))), "the reason comes first");
  w.$("conns-plain").checked = true;
  await save(w);
  await until(() => w.$("conns-list").children.length === 3);
  assert.match(words(w, "conns-list"), /Not encrypted/);
  // The key's box is empty again however the page is left.
  w.$("conns-add").click();
  w.$("conns-key").value = MADE_UP;
  await w.press("Escape");
  assert.equal(w.$("conns-key").value, "");
});

test("the connections: over the network they can be chosen, and not added or removed", async (t) => {
  const store = storeOf(t, { OPENROUTER_API_KEY: MADE_UP });
  await store.add({ kind: "anthropic", key: MADE_UP });
  const w = await mindful(t, { connections: store, canChange: false });
  w.$("open-connections").click();
  await settle();
  assert.deepEqual([w.$("conns-add").hidden, w.$("conns-form").hidden, w.$("conns-offers").hidden], [true, true, true]);
  assert.equal(buttonIn(w.$("conns-list"), "Remove"), null);
  assert.match(words(w, "conns"), /on the computer Undivided runs on, with: undivided connect/);
  buttonIn(w.$("conns-list").children[1], "Use for new sessions").click();
  await until(() => store.list().inUse === "Anthropic API key");
});

test("the new-session window: the connection is chosen, its models are listed, one can be typed, and the connections are a step away", async (t) => {
  const store = storeOf(t);
  await store.add({ kind: "gateway", address: "https://g.example", key: MADE_UP, use: true });
  const w = await mindful(t, { connections: store, sessions: [live("LA", "/work/alpha")] });
  await w.clock(2500);
  w.$("new-session").click();
  await settle();
  const models = () => w.$("fresh-model").children.map((o) => o.textContent);
  assert.equal(w.$("fresh-runs").value, "g.example", "the one in use is chosen");
  assert.match(words(w, "fresh-runs-say"), /Billed by use/);
  const through = models();
  assert.ok(!through.some((m) => /Opus/.test(m)));
  pick(w, "fresh-runs", "Claude login");
  await settle();
  assert.ok(models().some((m) => /Opus/.test(m)), "another connection, another list");
  pick(w, "fresh-runs", "g.example");
  await settle();
  assert.deepEqual(models(), through);

  w.$("fresh-text").value = "a first message";
  w.$("fresh-connections").click();
  await settle();
  assert.deepEqual([w.$("fresh").hidden, w.$("conns").hidden], [true, false]);
  await w.press("Escape");
  assert.deepEqual([w.$("fresh").hidden, w.$("conns").hidden, w.$("fresh-text").value, w.$("fresh-runs").value], [false, true, "a first message", "g.example"], "back in the window as it was");
  assert.equal(w.doc.activeElement, w.$("fresh-connections"));

  pick(w, "fresh-model", "another model");
  assert.equal(w.doc.activeElement, w.$("fresh-model-id"));
  assert.match(words(w, "fresh"), /Claude Code does not support models other than Claude through a gateway/);
  const start = async () => {
    w.$("fresh").querySelector("form").dispatchEvent({ type: "submit", bubbles: true });
    await settle();
  };
  await start();
  assert.ok(!w.posts.some((p) => p.url === "/api/sessions"), "no id: nothing starts");
  w.$("fresh-model-id").value = " maker/some-model ";
  await start();
  const made = w.posts.find((p) => p.url === "/api/sessions").body;
  assert.deepEqual([made.connection, made.model], ["g.example", "maker/some-model"]);
});

test("a session says in its controls what it runs on and what it cost, and warns over the message box when that is not what was chosen", async (t) => {
  const store = storeOf(t);
  await store.add({ kind: "gateway", address: "https://g.example", key: MADE_UP });
  const base = { ...initialState({ id: "LA", cwd: "/work/alpha", mode: "default", model: "haiku" }), phase: "finished" };
  const good = { ...base, connection: { name: "g.example", words: "Running through OpenRouter with your key, billed by use.", differs: null, perUse: true } };
  const w = await mindful(t, { connections: store, search: "?s=LA", sessions: [live("LA", "/work/alpha")], states: { LA: good } });
  await w.clock(200);
  assert.equal(words(w, "runs-words"), "Running through OpenRouter with your key, billed by use.");
  assert.match(words(w, "runs-cost"), /after the first turn/);
  assert.equal(w.$("runs-warn").hidden, true);
  assert.ok(!w.$("model").children.some((o) => /Opus/.test(o.textContent)), "its list of models is that of its connection");
  await w.send({ ...good, usage: { costUsd: 0.1234, turns: 2 } });
  await w.clock(200);
  assert.equal(words(w, "runs-cost"), "About $0.12 so far. This is an estimate: Claude Code counts it at Anthropic's prices.");

  const wrong = { ...base, connection: { name: "g.example", words: "Running on your Claude login.", differs: "This is not what was chosen, which was OpenRouter.", perUse: false } };
  await w.send(wrong);
  await w.clock(200);
  assert.equal(w.$("runs-warn").hidden, false);
  assert.equal(words(w, "runs-warn-words"), "Running on your Claude login. This is not what was chosen, which was OpenRouter.");
  assert.equal(w.$("runs-cost").hidden, true, "no cost under a subscription");
  w.$("runs-warn-hide").click();
  assert.equal(w.$("runs-warn").hidden, true);
  assert.equal(w.$("runs-differs").hidden, false, "put away over the message box, it stays in the controls");
});

// ---- the leaving note (R5) and the welcome ------------------------------------------------------------------------------------------

const REPLY = "## Done\n\nI made the **tide chart** readable, see [the page](https://example.com/very/long/address).\n\n```js\nconst secret = 1;\n```\n\n- one `size` for all\n- no table";
const noteOn = (w) => !w.$("left-note").hidden;
/** Leaves with Ctrl+Shift+S, which lands on all projects. */
async function stepOut(w) {
  await w.press("S", { ctrlKey: true, shiftKey: true });
  await w.clock(1000);
}

test("leaving: a note says where the project stands, what you asked and what it said, in words, without taking the cursor", async (t) => {
  const w = await mindful(t, {
    search: "?s=LA",
    sessions: [live("LA", "/work/alpha", { phase: "working" }), live("LB", "/work/beta", { phase: "idle" })],
    states: { LA: stateOf("LA", "/work/alpha", { items: [item("i1", "prompt", `please ${"make the chart readable ".repeat(12)}`), item("i2", "reply", REPLY)] }) },
  });
  await w.clock(2500);
  assert.equal(noteOn(w), false, "nothing was left yet");
  await stepOut(w);
  assert.equal(w.screen(), "overview");
  assert.ok(noteOn(w));
  const said = words(w, "left-note");
  assert.match(said, /You left alpha\. It is still working\./);
  assert.match(said, /As you left, it had saidDone: I made the tide chart readable, see the page\. one size for all\. no table/);
  assert.doesNotMatch(said, /[*#`]|https:|secret/, "no marks, no addresses, no code");
  const asked = w.$("left-note").querySelectorAll("dd")[0].textContent;
  assert.ok(asked.length <= 121 && /(make|the|chart|readable)…$/.test(asked), `cut on a word: ${asked}`);
  assert.ok(!w.$("left-note").contains(w.doc.activeElement), "the cursor is not in it");
  const told = w.$("left-say").textContent;
  assert.match(told, /^You left alpha\. It is still working\. You last asked: /, "said once to a screen reader");
  assert.equal(w.$("left-say").getAttribute("role"), "status");
  assert.deepEqual(w.changes(), [], "and nothing was sent");

  // The session goes on: the state follows the list; what was said stays worded as of leaving; it is not read out again.
  w.lists.sessions = [live("LA", "/work/alpha", { phase: "waiting", waiting: 1, waitingFor: "Write chart.js" }), live("LB", "/work/beta", { phase: "idle" })];
  await w.clock(2100);
  assert.match(words(w, "left-note"), /It is waiting on you: Write chart\.js\..*As you left, it had said/);
  w.lists.sessions = [live("LA", "/work/alpha", { phase: "finished", turnOk: true }), live("LB", "/work/beta", { phase: "idle" })];
  await w.clock(2100);
  assert.match(words(w, "left-note"), /It has finished\..*As you left, it had said/, "it may have said more since");
  w.lists.sessions = [live("LB", "/work/beta", { phase: "idle" })];
  await w.clock(2100);
  assert.match(words(w, "left-note"), /The session is closed\./);
  assert.equal(w.$("left-say").textContent, told);
});

test("leaving: the note goes when it is put away, by button or Esc, and when you go back in", async (t) => {
  const w = await mindful(t, {
    search: "?s=LA",
    sessions: [live("LA", "/work/alpha", { phase: "finished", turnOk: false })],
    states: { LA: stateOf("LA", "/work/alpha", { phase: "finished", turnOk: false, items: [item("i1", "prompt", "go"), item("i2", "reply", "Half way.")] }) },
  });
  await w.clock(2500);
  for (const away of [() => w.$("left-dismiss").click(), () => (w.$("left-dismiss").focus(), w.press("Escape"))]) {
    await stepOut(w);
    assert.match(words(w, "left-note"), /It was stopped\.You last askedgoIt last saidHalf way\./);
    await away();
    await w.clock(2100);
    assert.equal(noteOn(w), false);
    assert.equal(w.$("left-say").textContent, "");
    assert.equal(w.doc.activeElement, w.project("/work/alpha").querySelector("a.go"), "the cursor is on its project");
    await w.press("S", { ctrlKey: true, shiftKey: true });
    await w.clock(1000);
    assert.equal(w.loc.search, "?s=LA", "the way back in is still there");
  }
  await stepOut(w);
  w.$("left-back").click();
  await w.clock(1000);
  assert.equal(w.loc.search, "?s=LA");
  assert.equal(noteOn(w), false, "back in: it is gone");
  assert.deepEqual(w.changes(), []);
});

test("leaving: the note is on the project's own page too, and not on another project's", async (t) => {
  const w = await mindful(t, {
    search: "?s=LA",
    sessions: [live("LA", "/work/alpha", { phase: "idle" }), live("LB", "/work/beta", { phase: "idle" })],
    states: { LA: stateOf("LA", "/work/alpha", { phase: "idle" }) },
  });
  await w.clock(2500);
  w.$("to-overview").click();
  await w.clock(1000);
  assert.ok(w.$("projpane").contains(w.$("left-note")) && noteOn(w), "on the project's page");
  assert.match(words(w, "left-note"), /You left alpha\. Nothing has been asked there yet\./);
  w.$("projpane").querySelector("button").click(); // back to all projects
  await w.clock(1000);
  assert.ok(w.$("ov-col").contains(w.$("left-note")) && noteOn(w), "and still there on all projects");
});

test("leaving: a state that could not be read again is the one you saw, and a stopped turn is not called working", async (t) => {
  await mindful(t); // the words of a reply are read off the elements its Markdown makes
  const { leftOff, leftWords } = await import(pathToFileURL(path.join(THEME, "words.js")).href);
  const { standing } = await import(pathToFileURL(path.join(THEME, "..", "kit", "portfolio.js")).href);
  const off = (extra) => leftOff({ which: "LA", past: false, cwd: "/work/alpha", standing: standing(stateOf("LA", "/work/alpha", extra)) });
  const asked = [item("i1", "prompt", "go")];
  assert.equal(leftWords(off({ items: asked })).now, "It is still working.", "no list since: as you saw it");
  assert.deepEqual(leftWords(off({ items: asked })).lines.at(-1), { label: "As you left", text: "It had not said anything yet." });
  const row = (extra) => leftWords(off({ items: asked }), { live: [live("LA", "/work/alpha", extra)] }).now;
  assert.equal(row({ phase: "failed", turnOk: false }), "It was stopped by an error.");
  assert.equal(row({ phase: "failed", turnOk: null }), "It is still working.");
  assert.equal(row({ phase: "waiting", waiting: 1, waitingFor: "Which fruit?" }), "It is waiting on you: Which fruit?");
  assert.equal(row({ phase: "finished", ended: true }), "The session has ended.");
  // A reply still being written is what it was saying, with no half word and no open mark.
  const mid = off({ items: asked, live: { text: "I will **change the ti", thinking: "" } });
  assert.equal(mid.said, "I will change the…");
  assert.equal(leftWords(leftOff({ which: "P", past: true, cwd: "/work/alpha", standing: null }), { past: [], live: [] }).now, "You were reading a past session. Nothing runs in it here.");
});

test("the welcome: with no sessions there is one line on what this is and one way to begin, with the cursor on it", async (t) => {
  const w = await mindful(t, {});
  await w.clock(2500);
  assert.equal(w.$("welcome").hidden, false);
  assert.match(words(w, "welcome"), /Undivided is a quiet place to work with Claude Code/);
  assert.equal(w.doc.activeElement, w.$("welcome-begin"));
  assert.equal(w.$("new-session").closest(".ov-new").hidden, true, "no second way beside it");
  assert.equal(w.$("welcome-connect").closest(".welcome-need").hidden, true, "nothing is said of a login that is there, or cannot be told");
  w.$("welcome-begin").click();
  await w.clock(1000);
  assert.equal(w.doc.activeElement, w.$("fresh-path"), "a folder is asked for");
  assert.equal(w.$("ov-col").hidden, true);
  await w.press("Escape");
  await w.clock(1000);
  assert.equal(w.doc.activeElement, w.$("welcome-begin"), "and out again to where it was");
  // The first session: the page is what it always is.
  w.lists.sessions = [live("LA", "/work/alpha", { phase: "idle" })];
  await w.clock(2100);
  assert.equal(w.$("welcome").hidden, true);
  assert.equal(w.$("new-session").closest(".ov-new").hidden, false);
});

test("the welcome: nobody signed in is said, with what to do, and is gone once you come back signed in", async (t) => {
  const w = await mindful(t, { past: [] });
  let state = { state: "signed_out", words: "Claude Code is not signed in. Do this first." };
  w.answers.ready = () => state;
  for (const fn of w.win._l.focus) fn({});
  await w.clock(2500);
  assert.equal(w.$("welcome-first").textContent, "Claude Code is not signed in. Do this first.");
  assert.equal(w.$("welcome-connect").closest(".welcome-need").hidden, false);
  w.$("welcome-connect").click();
  await w.clock(500);
  assert.equal(w.$("ov-col").hidden, true, "the connections are a page of their own");
  await w.press("Escape");
  await w.clock(500);
  state = { state: "ready", words: null };
  for (const fn of w.win._l.focus) fn({}); // back from the terminal
  await w.clock(500);
  assert.equal(w.$("welcome-connect").closest(".welcome-need").hidden, true);
  assert.deepEqual(w.changes(), [], "looking sent nothing");
});

test("the new-session window: a login that is not there is said before anything is sent", async (t) => {
  const store = storeOf(t);
  const w = await mindful(t, { connections: store, sessions: [live("LA", "/work/alpha")] });
  let state = { state: "signed_out", words: "Claude Code is not signed in. Do this first." };
  const asked = [];
  w.answers.ready = (u) => (asked.push(u), state);
  await w.clock(2500);
  assert.deepEqual(asked, [], "not asked until it is wanted");
  w.$("new-session").click();
  await settle();
  assert.equal(w.$("fresh-runs-need").textContent, "Claude Code is not signed in. Do this first.");
  state = { state: "ready", words: null };
  for (const fn of w.win._l.focus) fn({});
  await settle();
  assert.equal(w.$("fresh-runs-need").textContent, "");
});

test("leaving: a session closed since is gone back into as the past session it is now, or not at all when nothing was kept of it", async (t) => {
  const w = await mindful(t, {
    search: "?s=LA",
    sessions: [live("LA", "/work/alpha", { phase: "finished", turnOk: true, sessionId: PAST_GAMMA })],
    past: [{ ...pastRow(PAST_GAMMA, "/work/alpha", "the tide chart", 0), liveId: "LA" }],
    states: { LA: { ...stateOf("LA", "/work/alpha", { phase: "finished", turnOk: true, items: [item("i1", "prompt", "go"), item("i2", "reply", "Done.")] }), id: PAST_GAMMA } },
  });
  await w.clock(2500);
  await stepOut(w);
  w.lists.sessions = [];
  w.lists.past = [pastRow(PAST_GAMMA, "/work/alpha", "the tide chart", 0)];
  for (const fn of w.win._l.focus) fn({});
  await w.clock(2100);
  assert.match(words(w, "left-note"), /The session is closed\./);
  assert.equal(w.$("left-back").hidden, false);
  w.$("left-back").click();
  await w.clock(1000);
  assert.equal(w.loc.search, `?p=${PAST_GAMMA}`, "its past session, to read or resume");
  await stepOut(w);
  await w.press("S", { ctrlKey: true, shiftKey: true });
  await w.clock(1000);
  assert.equal(w.loc.search, `?p=${PAST_GAMMA}`);

  // Closed from its own screen: the list the page holds as you land has already lost it.
  const c = await mindful(t, {
    search: "?s=LA",
    sessions: [live("LA", "/work/alpha", { phase: "idle", sessionId: PAST_GAMMA })],
    past: [{ ...pastRow(PAST_GAMMA, "/work/alpha", "the tide chart", 0), liveId: "LA" }],
    states: { LA: { ...stateOf("LA", "/work/alpha", { phase: "idle" }), id: PAST_GAMMA } },
  });
  await c.clock(2500);
  c.lists.sessions = [];
  c.lists.past = [pastRow(PAST_GAMMA, "/work/alpha", "the tide chart", 0)];
  c.$("close").click();
  await settle();
  await c.clock(2100);
  assert.equal(c.screen(), "overview");
  c.$("left-back").click();
  await c.clock(1000);
  assert.equal(c.loc.search, `?p=${PAST_GAMMA}`);

  // One in which nothing was said leaves nothing behind.
  const n = await mindful(t, { search: "?s=LB", sessions: [live("LB", "/work/beta", { phase: "idle" }), live("LC", "/work/gamma")], states: { LB: stateOf("LB", "/work/beta", { phase: "idle" }) } });
  await n.clock(2500);
  await stepOut(n);
  assert.equal(n.$("left-back").hidden, false);
  n.$("left-back").focus();
  n.lists.sessions = [live("LC", "/work/gamma")];
  await n.clock(2100);
  assert.equal(n.$("left-back").hidden, true);
  assert.equal(n.doc.activeElement, n.$("left-dismiss"), "the cursor does not fall to the page");
  await n.press("S", { ctrlKey: true, shiftKey: true });
  await n.clock(500);
  assert.equal(n.screen(), "overview", "there is nothing to go back into");
});

test("a session that is not open any more: it is not called new, no restart is blamed for sure, and the cursor is on the conversation", async (t) => {
  const w = await mindful(t, { search: "?s=LA", sessions: [live("LA", "/work/alpha", { phase: "idle" })], states: { LA: stateOf("LA", "/work/alpha", { phase: "idle" }) } });
  await w.clock(2500);
  w.$("prompt").focus();
  w.lists.sessions = [];
  w.sources.filter((s) => !s.closed).at(-1).emit("error", {});
  for (let i = 0; i < 4; i++) await w.clock(2000);
  assert.equal(w.$("prompt").disabled, true);
  assert.equal(w.$("empty").hidden, true, "not: Nothing has been said yet. Type a message below.");
  assert.match(words(w, "now-words"), /is no longer running here: it was closed, or Undivided was started again\./);
  assert.match(w.doc.title, /^Not running - alpha/);
  assert.equal(w.doc.activeElement, w.$("log"));
});

test("leaving: Esc puts the note away first, wherever the cursor is on the page, and the next Esc is the page's", async (t) => {
  const w = await mindful(t, { search: "?s=LA", sessions: [live("LA", "/work/alpha", { phase: "idle" })], states: { LA: stateOf("LA", "/work/alpha", { phase: "idle" }) } });
  await w.clock(2500);
  w.$("to-overview").click();
  await w.clock(1000);
  assert.ok(noteOn(w) && !w.$("projpane").hidden);
  const at = w.doc.activeElement;
  assert.ok(!w.$("left-note").contains(at));
  await w.press("Escape");
  assert.deepEqual([noteOn(w), w.$("projpane").hidden, w.doc.activeElement === at], [false, false, true], "the note only, and the cursor stays");
  await w.press("Escape");
  assert.equal(w.$("projpane").hidden, true);
  await w.press("S", { ctrlKey: true, shiftKey: true });
  await w.clock(1000);
  await stepOut(w);
  // What is typed to find a project is cleared by its own Esc first.
  w.$("filter").value = "al";
  w.$("filter").focus();
  await w.press("Escape");
  assert.deepEqual([w.$("filter").value, noteOn(w)], ["", true]);
  await w.press("Escape");
  assert.equal(noteOn(w), false);
});

test("the welcome: a connection that is saved and not in use is named, and the way back from the connections is the button they were opened from", async (t) => {
  const store = storeOf(t);
  await store.add({ kind: "openrouter", key: MADE_UP });
  const w = await mindful(t, { connections: store });
  w.answers.ready = () => ({ state: "signed_out", words: "Claude Code is not signed in." });
  for (const fn of w.win._l.focus) fn({});
  await w.clock(2500);
  assert.match(w.$("welcome-first").textContent, /^Claude Code is not signed in\. Or use OpenRouter, which is saved but not in use: choose it under Connections\.$/);
  w.$("welcome-connect").click();
  await settle();
  await w.press("Escape");
  await w.clock(200);
  assert.equal(w.doc.activeElement, w.$("welcome-connect"));
  w.$("welcome-connect").click();
  await settle();
  w.answers.ready = () => ({ state: "ready", words: null });
  await w.press("Escape");
  await w.clock(200);
  assert.equal(w.$("welcome-connect").closest(".welcome-need").hidden, true);
  assert.equal(w.doc.activeElement, w.$("welcome-begin"), "nothing is missing now, so that button is gone: the cursor is on the next one");
});

test("the settings: the keys are the last thing in the document as they are on the page, so Tab follows the eye", async (t) => {
  const w = await mindful(t);
  assert.ok(w.$("ov-foot").children.at(-1).classList.contains("ov-keys"));
  assert.doesNotMatch(themeCss(), /\.ov-keys \{[^}]*order:/);
});

test("a fake agent is named on both screens, and only when it is one", async (t) => {
  const marks = (w) => w.doc.querySelectorAll(".fake-mark");
  assert.equal(marks(await mindful(t)).length, 0);
  const w = await mindful(t, { fakeAgent: true });
  assert.deepEqual(marks(w).map((n) => n.textContent), Array(2).fill("A fake agent answers here. Nothing is sent to Claude."));
  assert.ok(w.$("ov-col").contains(marks(w)[0]) && w.$("foot").contains(marks(w)[1]));
});

test("on a phone the state of the project left can be read whole, and a notice does not lie over the header's buttons", () => {
  const phone = mediaBlocks(themeCss(), "max-width: 40rem");
  assert.match(phone, /\.left-now \{[^}]*white-space: normal;[^}]*min-height: 3\.2em;/);
  assert.match(phone, /\.banners \{ top: var\(--head\);/);
});

test("words in a script that runs from the right are laid out from the right: every place that shows a person's or an agent's words", async (t) => {
  const auto = (n) => n?.getAttribute("dir") === "auto";
  const w = await mindful(t, {
    search: "?s=LA",
    sessions: [live("LA", "/work/alpha", { phase: "idle", title: "\u05e9\u05dc\u05d5\u05dd" })],
    states: { LA: stateOf("LA", "/work/alpha", { phase: "idle", title: "\u05e9\u05dc\u05d5\u05dd", items: [item("i1", "prompt", "\u05e9\u05dc\u05d5\u05dd"), item("i2", "reply", "# \u05e9\u05dc\u05d5\u05dd\n\n\u05e9\u05dc\u05d5\u05dd\n\n- \u05e9\u05dc\u05d5\u05dd\n\n  \u05e9\u05dc\u05d5\u05dd\n\n> \u05e9\u05dc\u05d5\u05dd\n\n| \u05e9 |\n|---|\n| \u05dc |\n\n```\ncode\n```")] }) },
  });
  await w.clock(2500);
  for (const id of ["prompt", "here-title", "fresh-text", "name-input"]) assert.ok(auto(w.$(id)), id);
  const items = w.$("items");
  assert.ok(auto(items.querySelector("pre.prose")), "what you asked");
  for (const tag of ["h3", "p", "ul", "blockquote", "th", "td"]) assert.ok(auto(items.querySelector(".md").querySelector(tag)), tag);
  for (const tag of ["ul", "blockquote"]) assert.equal(items.querySelector(".md").querySelector(tag).querySelector("p").getAttribute("dir"), null, `a paragraph in a ${tag} goes the way of the whole`);
  assert.equal(items.querySelector("pre.md-code").getAttribute("dir"), null, "code keeps its own");
  w.$("to-overview").click();
  await w.clock(1000);
  assert.ok(auto(w.$("projpane").querySelector(".proj-name")));
  assert.ok(w.$("left-note").querySelectorAll("dd").length && w.$("left-note").querySelectorAll("dd").every(auto));
  assert.ok(auto(w.$("left-note").querySelector(".left-now")));
});

test("a folder on Windows: its name, the way to it, and a folder inside it", async () => {
  const { folderName, folderSteps, folderInside, isWholePath } = await import(pathToFileURL(path.join(THEME, "..", "kit", "portfolio.js")).href);
  const { rootOf, isAside } = await import(pathToFileURL(path.join(THEME, "words.js")).href);
  assert.deepEqual(["C:\\Users\\me\\tide", "C:/Users/me/tide/", "\\\\server\\share\\tide", "/work/tide/", "/work/a\\b", "C:\\", "/", ""].map(folderName), ["tide", "tide", "tide", "tide", "a\\b", "C:\\", "/", "No folder recorded"]);
  assert.deepEqual(folderSteps("C:\\Users\\me").map((s) => s.path), ["C:\\", "C:\\Users", "C:\\Users\\me"]);
  assert.deepEqual(folderSteps("\\\\server\\share\\tide").map((s) => s.path), ["\\\\server\\share\\", "\\\\server\\share\\tide"]);
  assert.deepEqual(folderSteps("/a/b").map((s) => s.path), ["/", "/a", "/a/b"]);
  assert.deepEqual([folderInside("C:\\", "x"), folderInside("C:\\a", "x"), folderInside("/", "x"), folderInside("/a", "x")], ["C:\\x", "C:\\a\\x", "/x", "/a/x"]);
  assert.deepEqual(["/a", "C:\\a", "a/b", "~/a", ""].map(isWholePath), [true, true, false, false, false]);
  assert.equal(rootOf("C:\\work\\tide\\.claude\\worktrees\\one"), "C:\\work\\tide");
  assert.equal(isAside("C:\\Users\\me\\.undivided\\scratch\\scratch-1"), true);
  assert.equal(isAside("C:\\work\\scratch"), false);
});
