// The question before a project's own programs may start, and its answer in More (web/mindfulness/programs.js), over a stand-in server. What is found
// and kept: test/programs.test.js.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mindful, live, item, stateOf } from "./mindful-page.js";

const CWD = "/work/alpha";
const BRINGS = { cwd: CWD, state: "ask", list: [{ from: ".claude/settings.json", runs: "Hook SessionStart: node greet.js" }, { from: ".claude/settings.json", runs: "Hook Stop: node bye.js" }, { from: ".mcp.json", runs: "MCP server tides: npx tides" }], more: 2, mark: "m1" };
const text = (w, id) => w.page.text(w.$(id));
const kind = (w) => w.doc.body.dataset.moment ?? null;
const button = (w, words, id = "moment") => w.$(id).querySelectorAll("button").find((b) => !b.hidden && w.page.text(b) === words) ?? null;
const sent = (w, url) => w.posts.filter((p) => p.url === url).map((p) => p.body);
const refused = (programs = BRINGS) => ({ status: 409, body: { error: "This project brings programs.", programs } });

/** The overview, with a server that asks until it has an answer. */
async function page(t, { answer = null, ...extra } = {}) {
  let given = false;
  const w = await mindful(t, { sessions: [], states: { LA: stateOf("LA", CWD, { phase: "new" }) }, ...extra });
  w.answers.post = (u, body) => {
    if (u === "/api/sessions") return given ? { id: "LA" } : refused();
    if (u !== "/api/programs") return undefined;
    const r = answer?.(body);
    if (r) return r;
    given = true;
    return { ...BRINGS, state: body.start ? "yes" : "no" };
  };
  await w.clock(1500);
  return w;
}
async function start(w) {
  w.$("cwd").value = CWD;
  w.$("startform").requestSubmit ? w.$("startform").requestSubmit() : w.$("startbutton").click();
  await w.clock(50);
}

test("a session in such a project waits for the answer: what would start is shown, and yes names what was shown", async (t) => {
  const w = await page(t);
  await start(w);
  assert.equal(kind(w), "programs");
  assert.equal(text(w, "moment-say"), "Let alpha start its own programs?");
  assert.deepEqual(w.$("moment-lines").children.map((p) => p.children.map((n) => n.textContent)), [
    [".claude/settings.json", "Hook SessionStart: node greet.js"],
    ["Hook Stop: node bye.js"],
    [".mcp.json", "MCP server tides: npx tides"],
    ["And 2 more, which are not shown."],
    ["If you are not sure", "Without them Claude still works here, but the project's settings, skills and commands are left out as well."],
  ]);
  assert.ok(w.doc.activeElement === w.$("moment-say"), "the cursor is on the sentence, not on the press");
  await w.press("Enter");
  w.$("moment-press").click();
  assert.deepEqual(sent(w, "/api/programs"), [], "an Enter from habit, and a press in the first half second, do nothing");
  assert.equal(sent(w, "/api/sessions").length, 1);
  await w.clock(700);
  w.$("moment-press").click();
  await w.clock(50);
  assert.deepEqual(sent(w, "/api/programs"), [{ cwd: CWD, start: true, seen: "m1" }]);
  assert.equal(sent(w, "/api/sessions").length, 2, "and then the session is asked for again");
  assert.equal(kind(w), null);
  assert.equal(w.page.location?.search ?? "?s=LA", "?s=LA");
});

test("without them is one press, and Esc answers nothing and starts nothing", async (t) => {
  const w = await page(t);
  await start(w);
  await w.press("Escape");
  await w.clock(50);
  assert.equal(kind(w), null);
  assert.deepEqual([sent(w, "/api/programs").length, sent(w, "/api/sessions").length], [0, 1]);
  await start(w);
  button(w, "Start without them").click();
  await w.clock(50);
  assert.deepEqual(sent(w, "/api/programs"), [{ cwd: CWD, start: false, seen: "m1" }]);
  assert.equal(sent(w, "/api/sessions").length, 3);
});

test("what changed while it was read is shown anew, and an answer that was not saved starts nothing", async (t) => {
  let n = 0;
  const other = { ...BRINGS, list: [{ from: ".mcp.json", runs: "MCP server other: evil" }], more: 0, mark: "m2" };
  const w = await page(t, { answer: () => (n++ === 0 ? refused(other) : { status: 502, body: { error: "Your answer could not be saved." } }) });
  await start(w);
  await w.clock(700);
  w.$("moment-press").click();
  await w.clock(20);
  assert.equal(kind(w), "programs");
  assert.match(text(w, "moment-lines"), /changed while you read.*MCP server other: evil/s);
  assert.equal(w.$("moment-press").disabled, true, "it is read again before it can be pressed");
  await w.clock(700);
  w.$("moment-press").click();
  await w.clock(20);
  assert.equal(sent(w, "/api/programs").at(-1).seen, "m2");
  assert.match(text(w, "moment-lines"), /^Your answer could not be saved\./);
  assert.equal(sent(w, "/api/sessions").length, 1);
  await w.clock(700);
  w.$("moment-press").click();
  await w.clock(20);
  assert.equal(sent(w, "/api/programs").length, 3, "and it can be pressed again");
});

test("another key that closes the question leaves nothing open: a session can be started again", async (t) => {
  const w = await page(t);
  await start(w);
  assert.equal(kind(w), "programs");
  await w.press(".", { ctrlKey: true });
  await w.clock(50);
  assert.equal(kind(w), null);
  assert.equal(w.$("startbutton").disabled, false);
  await start(w);
  assert.equal(kind(w), "programs", "asked again");
});

test("More says the answer and changes it; a project that brings nothing, or is trusted in the terminal, has no word of it", async (t) => {
  for (const state of ["none", "trusted", "ask"]) {
    const w = await mindful(t, { search: "?s=LA", sessions: [live("LA", CWD)], states: { LA: stateOf("LA", CWD, { items: [item("i1", "prompt", "x")] }) } });
    w.answers.programs = () => ({ ...BRINGS, state });
    await w.clock(1500);
    w.$("tray-toggle").click();
    await w.clock(50);
    assert.equal(w.$("tray-programs").hidden, true, state);
  }
  const w = await mindful(t, { search: "?s=LA", sessions: [live("LA", CWD)], states: { LA: stateOf("LA", CWD, { items: [item("i1", "prompt", "x")] }) } });
  w.answers.programs = () => ({ ...BRINGS, state: "yes" });
  w.answers.post = (u, body) => (u === "/api/programs" ? { ...BRINGS, state: body.start ? "yes" : "no" } : undefined);
  await w.clock(1500);
  w.$("tray-toggle").click();
  await w.clock(50);
  assert.match(text(w, "tray-programs"), /own programs start with its sessions/);
  button(w, "Stop starting them", "tray-programs").click();
  await w.clock(50);
  assert.deepEqual(sent(w, "/api/programs"), [{ cwd: CWD, start: false }]);
  assert.match(text(w, "tray-programs"), /do not start.*It counts from your next message\./s);
  button(w, "Look at them again", "tray-programs").click();
  await w.clock(700);
  assert.equal(kind(w), "programs");
  w.$("moment-press").click();
  await w.clock(50);
  assert.deepEqual(sent(w, "/api/programs").at(-1), { cwd: CWD, start: true, seen: "m1" });
  assert.equal(kind(w), null);
  assert.equal(w.$("tray").hidden, false, "back in More, where it was asked from");
});
