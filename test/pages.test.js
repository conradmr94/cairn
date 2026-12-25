// Mindfulness's pages: the overview, a new session, the settings, the connections, a project's sessions and the welcome. What each says in every state, where
// the cursor is, and what Esc and Back do. (How they look is for eyes; the page stand-in has no layout, so what depends on one is given one here.)
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createConnections } from "../src/connections.js";
import { mindful, settle, live, pastRow, stateOf, PAST_GAMMA } from "./mindful-page.js";
import { tempRoot } from "./helpers.js";

const THEME = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "web", "mindfulness");
const theme = (f) => import(pathToFileURL(path.join(THEME, f)).href);
const css = (f) => fs.readFileSync(path.join(THEME, f), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const text = (w, id) => w.page.text(w.$(id));
const waits = (id, cwd) => live(id, cwd, { phase: "waiting", waiting: 1, waitingFor: "Write fake.txt" });
const storeOf = (t, env = {}) => createConnections({ file: path.join(tempRoot(t), "own", "connections.json"), env });
const pick = (w, id, value) => {
  w.$(id).value = value;
  w.$(id).dispatchEvent({ type: "change", bubbles: true });
};

test("the overview: each sentence of the large one is a piece of its own, and only the first is loud", async (t) => {
  const w = await mindful(t, { sessions: [waits("LA", "/work/alpha"), live("LB", "/work/beta")], past: [pastRow(PAST_GAMMA, "/work/gamma", "old", 30)] });
  await w.clock(2500);
  assert.deepEqual(w.$("ov-title").children.map((n) => [n.className, w.page.text(n)]), [["first", "alpha needs an answer."], ["then", "beta is at work."], ["then", "The rest can wait."]]);
  assert.equal(text(w, "ov-title"), "alpha needs an answer. beta is at work. The rest can wait.", "and it is read as one");
});

test("the overview: what starts to need an answer is told to a screen reader once, and not what was waiting already", async (t) => {
  const w = await mindful(t, { sessions: [waits("LA", "/work/alpha"), live("LB", "/work/beta")] });
  await w.clock(2500);
  const news = w.$("ov-news");
  assert.equal(news.getAttribute("role"), "status");
  assert.equal(news.textContent, "", "that one was there when the page was opened: it is in the title");
  w.lists.sessions = [waits("LA", "/work/alpha"), waits("LB", "/work/beta")];
  await w.clock(2500);
  assert.equal(news.textContent, "beta needs an answer.");
  // Answered in another window: it is no longer said to wait, and when it waits again that is news again.
  w.lists.sessions = [live("LA", "/work/alpha"), live("LB", "/work/beta")];
  await w.clock(2500);
  assert.equal(news.textContent, "");
  assert.match(text(w, "ov-title"), /^alpha and beta are at work\.$/);
  w.lists.sessions = [live("LA", "/work/alpha"), waits("LB", "/work/beta")];
  await w.clock(2500);
  assert.equal(news.textContent, "beta needs an answer.");
});

test("the overview: a server that does not answer is said in the large sentence, after two tries, and taken back when it does", async (t) => {
  const w = await mindful(t, { sessions: [live("LA", "/work/alpha")] });
  await w.clock(2500);
  const list = w.lists.sessions;
  w.lists.sessions = new Error("gone");
  for (let i = 0; i < 12 && !/not answering/.test(text(w, "ov-title")); i++) await w.clock(2500);
  assert.equal(text(w, "ov-title"), "Undivided is not answering.");
  assert.match(text(w, "ov-status"), /What stands here is what was last read\. The page goes on asking\./);
  assert.ok(w.project("/work/alpha"), "the projects are still there to see");
  w.lists.sessions = list;
  for (let i = 0; i < 12 && /not answering/.test(text(w, "ov-title")); i++) await w.clock(2500);
  assert.equal(text(w, "ov-title"), "alpha is at work.");
  assert.equal(text(w, "ov-status"), "");
});

test("the overview: typing finds a project with the cursor on nothing, too, and what was typed is gone when you come out", async (t) => {
  const w = await mindful(t, { sessions: [live("LA", "/work/alpha"), live("LB", "/work/beta")] });
  await w.clock(2500);
  w.doc.activeElement?.blur?.();
  assert.equal(await w.letter("b", {}, w.doc.body), true);
  assert.deepEqual([w.$("filter").value, w.doc.activeElement === w.$("filter")], ["b", true]);
  w.$("filter").value = "bet";
  w.$("filter").dispatchEvent({ type: "input", bubbles: true });
  assert.equal(w.project("/work/alpha"), null);
  await w.press("Enter");
  await w.clock(1500);
  assert.equal(w.screen(), "session");
  await w.press("S", { ctrlKey: true, shiftKey: true, code: "KeyS" });
  await w.clock(1500);
  assert.equal(w.screen(), "overview");
  assert.equal(w.$("filter").value, "");
  assert.ok(w.project("/work/alpha"), "every project is there again");
  assert.deepEqual(w.changes(), [], "and nothing was sent by going in and out");
});

test("the overview: what only a pointer brings out is not there to be touched under a finger", () => {
  assert.match(css("overview.css"), /@media \(hover: none\) \{[^}]*\.newhere \{ display: none; \}/);
});

test("there is more below: said while something is out of sight, gone with the last of it, and the cursor is then somewhere", async (t) => {
  const w = await mindful(t, {});
  const { createBelow } = await theme("below.js");
  const box = w.doc.createElement("div"), last = w.doc.createElement("p");
  box.append(last);
  let top = 0;
  Object.defineProperties(box, { scrollHeight: { value: 500 }, clientHeight: { value: 200 }, scrollTop: { get: () => top, set: (v) => void (top = Math.min(300, v)) } });
  box.getBoundingClientRect = () => ({ bottom: 200, height: 200 });
  last.getBoundingClientRect = () => ({ bottom: 480 - top, height: 480 });
  let ended = 0;
  const { node, check } = createBelow(box, () => ended++);
  assert.equal(node.hidden, true);
  check();
  assert.deepEqual([node.hidden, node.textContent, node.tagName], [false, "There is more below", "BUTTON"]);
  node.click();
  assert.deepEqual([top, node.hidden, ended], [110, false, 0], "it goes on by less than a windowful, so the last line read is still there");
  node.click();
  node.click();
  assert.deepEqual([top, node.hidden, ended], [300, true, 1]);
});

test("a new session: the sentence is whole when the connections cannot be read, and what is to know of a choice stands before the box", async (t) => {
  const w = await mindful(t, { sessions: [live("LA", "/work/alpha")] }); // a server with no such route
  await w.clock(2500);
  w.$("new-session").click();
  await settle();
  const on = w.$("fresh-runs").closest(".whole");
  assert.equal(on.hidden, true, "it does not say on what: nobody knows");
  assert.match(on.parentNode.querySelector(".whole").textContent, /\.$/, "and it ends before that");
  assert.ok(text(w, "fresh-runs-say"), "why is said");
  for (const id of ["fresh-runs-say", "fresh-runs-need", "fresh-model-id"]) assert.ok(w.$("fresh").querySelector(".above").contains(w.$(id)), `${id}: read before what is written, and never under the line`);
});

test("a new session: a name too long for the question gives way in its middle, and the choice is still the whole folder", async (t) => {
  const long = "/work/an-extremely-long-project-name-that-someone-really-did-give-their-repository-2026";
  const w = await mindful(t, { sessions: [live("LA", long), live("LB", "/work/beta")] });
  await w.clock(2500);
  const had = globalThis.getComputedStyle;
  globalThis.getComputedStyle = () => ({ fontSize: "40px" });
  t.after(() => void (globalThis.getComputedStyle = had));
  Object.defineProperty(w.$("fresh-title"), "clientWidth", { value: 672 });
  w.$("new-session").click();
  await settle();
  const o = w.$("fresh-project").children.find((x) => x.value === long);
  assert.match(o.textContent, /^an-extremely.*\u2026.*repository-2026$/);
  assert.ok(o.textContent.length <= 32);
  assert.equal(o.title, long);
  assert.equal(w.$("fresh-project").children.find((x) => x.value === "/work/beta").textContent, "beta");
});

test("a new session: while it begins the button says so, and says Begin again when it was refused", async (t) => {
  const w = await mindful(t, { sessions: [live("LA", "/work/alpha")] });
  await w.clock(2500);
  w.$("new-session").click();
  await settle();
  const begin = w.$("fresh").querySelectorAll("button").find((b) => b.type === "submit");
  w.answers.post = (u) => {
    if (u === "/api/sessions") throw new Error("That folder is gone.");
  };
  w.$("fresh-text").value = "look at the tide tables";
  w.$("fresh").querySelector("form").dispatchEvent({ type: "submit", bubbles: true });
  assert.deepEqual([begin.textContent, begin.disabled], ["Beginning", true]);
  await settle();
  assert.deepEqual([begin.textContent, begin.disabled], ["Begin", false]);
  assert.match(text(w, "fresh"), /That folder is gone\./);
  assert.equal(w.$("fresh-text").value, "look at the tide tables", "what was written is still there");
});

test("the settings: what new sessions run on is said by its name, and Back is where Settings was", async (t) => {
  const store = storeOf(t);
  await store.add({ kind: "gateway", address: "https://g.example", key: "made-up-key-0123456789", use: true });
  const w = await mindful(t, { connections: store, sessions: [live("LA", "/work/alpha")] });
  await w.clock(2500);
  const open = w.$("open-connections"), menu = w.$("ov-menu");
  assert.equal(open.textContent, "Connections", "not known yet");
  menu.click();
  await settle();
  assert.deepEqual([open.textContent, open.getAttribute("aria-label")], ["g.example", "What new sessions run on: g.example. Opens the connections"]);
  assert.deepEqual([menu.textContent, menu.getAttribute("aria-expanded")], ["Back", "true"]);
  menu.click();
  assert.deepEqual([menu.textContent, menu.getAttribute("aria-expanded"), w.$("ov-foot").hidden], ["Settings", "false", true]);
});

test("the connections: adding one is a page of its own, with its press on the line; Back and Esc are one step, to the list, and keep nothing typed", async (t) => {
  const w = await mindful(t, { connections: storeOf(t, { OPENROUTER_API_KEY: "made-up-key-0123456789" }) });
  w.$("ov-menu").click();
  w.$("open-connections").click();
  await settle();
  const pane = w.$("conns"), form = w.$("conns-form"), save = pane.querySelector(".sill").querySelectorAll("button").find((b) => b.type === "submit");
  const back = pane.querySelector(".under-do").querySelector("button");
  const seen = () => [w.$("conns-title").textContent, form.hidden, save.hidden, w.$("conns-add").hidden, w.$("conns-list").hidden, w.$("conns-offers").hidden];
  const LIST = ["Connections", true, true, false, false, false], ADDING = ["Add a connection", false, false, true, true, true];
  assert.deepEqual(seen(), LIST);
  assert.equal(save.getAttribute("form"), "conns-form", "on the line, and the form's all the same");
  for (const leave of [() => back.click(), () => w.press("Escape", {}, w.$("conns-key"))]) {
    w.$("conns-add").click();
    assert.deepEqual(seen(), ADDING);
    assert.equal(w.doc.activeElement, w.$("conns-kind"));
    w.$("conns-key").value = "made-up-key-0123456789";
    await leave();
    assert.deepEqual(seen(), LIST);
    assert.equal(w.$("conns-key").value, "");
    assert.equal(w.doc.activeElement, w.$("conns-add"), "the cursor is where the step was taken");
    assert.equal(pane.hidden, false);
  }
  back.click();
  assert.equal(pane.hidden, true, "from the list, out");
  assert.deepEqual(w.changes(), []);
});

test("the welcome: what has to be done first is said first, straight under the title", async (t) => {
  const w = await mindful(t, {});
  const parts = w.$("welcome").children;
  assert.ok(parts[0].classList.contains("welcome-need"), "so it is in sight in a short window");
  assert.ok(parts.length <= 4, "and there is little to read");
});

test("Esc is the way back from every page with the cursor on nothing, too, and on the list it does nothing", async (t) => {
  const w = await mindful(t, { connections: storeOf(t), sessions: [live("LA", "/work/alpha")] });
  await w.clock(2500);
  const esc = () => w.press("Escape", {}, w.doc.body);
  w.$("ov-menu").click();
  await esc();
  assert.deepEqual([w.$("ov-foot").hidden, w.doc.activeElement === w.$("ov-menu")], [true, true]);
  w.$("new-session").click();
  await settle();
  await esc();
  assert.deepEqual([w.$("fresh").hidden, w.$("ov-col").hidden], [true, false]);
  w.$("open-connections").click();
  await settle();
  w.$("conns-add").click();
  await esc();
  assert.deepEqual([w.$("conns-form").hidden, w.$("conns").hidden], [true, false], "one step");
  await esc();
  assert.equal(w.$("conns").hidden, true);
  await esc();
  assert.equal(w.screen(), "overview");
  assert.deepEqual(w.changes(), []);
});

test("a new session: the same trouble is said once", async (t) => {
  const w = await mindful(t, { sessions: [live("LA", "/work/alpha")] });
  await w.clock(2500);
  w.$("new-session").click();
  await settle();
  const why = "Could not reach Undivided: gone";
  w.$("fresh-runs-say").textContent = why; // as it stands when the server went before the page was opened
  w.answers.post = () => {
    throw new Error("gone");
  };
  w.$("fresh").querySelector("form").dispatchEvent({ type: "submit", bubbles: true });
  await settle();
  assert.deepEqual(w.$("fresh").querySelectorAll(".problem").map((n) => n.textContent).filter(Boolean), [why]);
  assert.equal(text(w, "fresh-runs-say"), "");
  assert.match(css("fresh.css"), /body:has\(#fresh:not\(\[hidden\]\)\) #error \{ display: none; \}/, "nor at the top of the window as well");
});
