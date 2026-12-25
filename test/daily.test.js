// A day's use of Mindfulness's page: typing with the cursor somewhere else, leaving a window in the middle of something, Esc twice, a server that was
// started again, a task left running. Nothing written is lost, nothing is done that was not meant, and nothing is said that is not so.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mindful, live, request, item, stateOf, pastRow, T0, HOUR, PAST_GAMMA } from "./mindful-page.js";
import { headline, projectWords } from "../web/mindfulness/words.js";
import { projectStands, runningBehind, standsWords } from "../web/kit/stands.js";
import { stepFate, stepLine } from "../web/kit/plain.js";

const iso = (ms) => new Date(ms).toISOString();
const kind = (w) => w.doc.body.dataset.moment ?? null;
const text = (w, id) => w.page.text(w.$(id));
const at = (w) => w.doc.activeElement?.id || w.doc.activeElement?.tagName;
const button = (w, words, id = "moment") => w.$(id).querySelectorAll("button").find((b) => w.page.text(b).startsWith(words)) ?? null;
const write = (box, words) => {
  box.value = words;
  box.dispatchEvent({ type: "input", bubbles: true });
};
const answers = (w) => w.posts.filter((p) => /\/answer$/.test(p.url)).map((p) => p.body.answer);
const SID = "aaaaaaaa-0000-4000-8000-000000000001";
const working = (extra = {}) => stateOf("LA", "/work/alpha", { turnStartedAt: iso(T0 - 60_000), items: [{ ...item("i1", "prompt", "bring in the paper scans"), ts: iso(T0 - 60_000) }], ...extra });
const waits = (requests = [request()], extra = {}) => working({ phase: "waiting", requests, ...extra });
async function open(t, state = working(), extra = {}) {
  const w = await mindful(t, { search: "?s=LA", sessions: [live("LA", "/work/alpha", { phase: state.phase, waiting: state.requests.length })], states: { LA: state }, ...extra });
  await w.clock(3000);
  return w;
}
const type = async (w, words, gap = 90) => {
  for (const c of words) {
    if (["INPUT", "TEXTAREA"].includes(w.doc.activeElement?.tagName)) { // the browser writes it, unless the page took the key
      if (!(await w.press(c))) write(w.doc.activeElement, w.doc.activeElement.value + c);
    } else await w.press(c);
    await w.clock(gap);
  }
};
const storage = (pairs = {}) => {
  const kept = new Map(Object.entries(pairs));
  return { kept, getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => void kept.set(k, String(v)), removeItem: (k) => void kept.delete(k) };
};

// ---- letters ----------------------------------------------------------------------------------------------------------------

test("a sentence typed with the cursor on the conversation goes into the message box, from its first letter; no letter of it is a shortcut", async (t) => {
  for (const words of ["fix the axis labels", "so what does this do", "do the axis next", "xargs is not what I meant", "could we also try", "whatabout /tmp", "back to the readme", "add a test", "odd, that", "yes please", "try again"]) {
    const w = await open(t);
    w.$("log").focus();
    await type(w, words);
    await w.clock(3000);
    assert.equal(w.$("prompt").value, words);
    assert.equal(at(w), "prompt", `${words}: the cursor is where the words are`);
    assert.deepEqual([kind(w), w.$("side").hidden, w.$("tray").hidden, w.screen(), w.changes()], [null, true, true, "session", []], words);
  }
});

test("a letter pressed alone still does what it does, once it is known to be alone; and words already in the box are kept", async (t) => {
  const w = await open(t);
  w.$("log").focus();
  assert.equal(await w.press("d"), true);
  await w.clock(600);
  assert.equal(w.$("side").hidden, true, "not yet: it may be the start of a word");
  await w.clock(100);
  assert.equal(w.$("side").dataset.panel, "changes");
  await w.letter("d");
  assert.equal(w.$("side").hidden, true);
  write(w.$("prompt"), "half a thought");
  w.$("prompt").setSelectionRange?.(14, 14);
  w.$("log").focus();
  await w.clock(3000);
  await type(w, " and", 90);
  assert.equal(w.$("prompt").value.replace(/\s+/g, " "), "half a thoughtand", "Space alone starts nothing: it scrolls");
});

test("a letter counts while the agent works and the page is drawn again and again", async (t) => {
  const w = await open(t);
  w.$("log").focus();
  await w.press("w");
  for (let i = 0; i < 4; i++) {
    await w.clock(150);
    await w.send(working({ items: [item("i1", "prompt", "bring in the paper scans"), item("i2", "reply", "One page after another. ".repeat(i + 1))] }));
  }
  await w.clock(200);
  assert.equal(kind(w), "wait");
});

test("typing never lands in the terminal, and never in a session that cannot be written to", async (t) => {
  const w = await open(t);
  w.$("log").focus();
  await type(w, "xrm -rf build", 60);
  await w.clock(2000);
  assert.deepEqual([w.$("side").hidden, w.$("terminal-input").value], [true, ""]);
  const past = { ...working({ phase: "finished" }), id: PAST_GAMMA };
  const p = await mindful(t, { search: `?p=${PAST_GAMMA}`, past: [pastRow(PAST_GAMMA, "/work/alpha", "scans", 2)], states: { [PAST_GAMMA]: past } });
  await p.clock(3000);
  p.$("log").focus();
  await type(p, "does this do", 60);
  await p.clock(2000);
  assert.deepEqual([p.$("prompt").value, p.$("side").hidden, p.screen()], ["", true, "session"], "nothing is done, and nothing is written where it would not be seen");
});

test("the message box shut under someone typing: the rest of the word is no shortcut", async (t) => {
  const w = await open(t);
  w.$("prompt").focus();
  await w.press("r");
  w.sources.filter((s) => !s.closed).at(-1).emit("end", {});
  await w.clock(150);
  assert.equal(w.$("prompt").disabled, true);
  await type(w, "eads fast", 150);
  await w.clock(1000);
  assert.deepEqual([kind(w), w.$("side").hidden, w.screen()], [null, true, "session"]);
  await w.clock(3000);
  await w.letter("d");
  assert.equal(w.$("side").hidden, false, "after a pause a letter alone is a key again");
});

// ---- answering ----------------------------------------------------------------------------------------------------------------

test("while the conversation is read in place of a request, y and n answer nothing; Ctrl+. and r bring it back first", async (t) => {
  for (const key of [["Ctrl+.", (w) => w.press(".", { ctrlKey: true })], ["r", (w) => w.letter("r")]]) {
    const w = await open(t, waits());
    button(w, "Read the conversation", "request").click();
    w.$("log").focus();
    await w.clock(3000);
    for (const k of ["y", "n"]) {
      await w.letter(k);
      await w.clock(3000);
    }
    assert.deepEqual(answers(w), [], "what is not in sight is not answered");
    await key[1](w);
    assert.equal(w.$("session-screen").hasAttribute("data-reading-back"), false, key[0]);
    assert.equal(at(w), "request");
    await w.clock(3000);
    await w.letter("y");
    assert.deepEqual(answers(w), [{ allow: true }], "and then it is");
  }
});

test("in a narrow window a panel or More lies where the request would be: it stands aside, nothing answers it there, and one press brings it back", async (t) => {
  for (const [what, id, button2] of [["changes", "side", "panel-changes"], ["files", "side", "panel-files"], ["terminal", "side", "panel-terminal"], ["tasks", "side", "panel-tasks"], ["More", "tray", "tray-toggle"]]) {
    const w = await open(t, waits(), { narrow: true });
    const aside = () => w.$("session-screen").hasAttribute("data-reading-back");
    w.$(button2).click();
    await w.clock(3000);
    assert.deepEqual([w.$(id).hidden, aside()], [false, true], what);
    w.doc.activeElement.blur?.();
    for (const k of ["y", "n"]) {
      await w.letter(k);
      await w.clock(3000);
    }
    assert.deepEqual(answers(w), [], `${what}: what is under it is not answered`);
    const back = button(w, "Show the request", "request");
    back.focus();
    assert.equal(w.$(id).hidden, false, `${what}: the cursor on the way back moves nothing yet`);
    back.click();
    assert.deepEqual([w.$(id).hidden, aside()], [true, false], what);
    const allow = w.$("request").querySelector("button.allow");
    allow.click();
    assert.deepEqual([allow.disabled, answers(w)], [true, []], `${what}: a second click on the same place answers nothing`);
    await w.clock(1000);
    allow.click();
    assert.deepEqual(answers(w), [{ allow: true }]);
  }
});

test("a request that comes while a panel lies over the conversation leaves the panel where it is; closing the panel shows it, and the conversation if that was asked for", async (t) => {
  const w = await open(t, working(), { narrow: true });
  const aside = () => w.$("session-screen").hasAttribute("data-reading-back");
  w.$("panel-files").click();
  await w.send(waits());
  await w.clock(1000);
  assert.deepEqual([w.$("side").hidden, aside(), w.$("request").hidden], [false, true, false]);
  w.$("side-close").click();
  assert.deepEqual([w.$("side").hidden, aside()], [true, false]);
  button(w, "Read the conversation", "request").click();
  w.$("panel-files").click();
  w.$("side-close").click();
  assert.equal(aside(), true, "it was being read before the panel, and is again");
  assert.ok(button(w, "Back to the request", "request"));
  // In a wide window a panel is beside the request, which stays.
  const wide = await open(t, waits());
  wide.$("panel-files").click();
  assert.deepEqual([wide.$("side").hidden, wide.$("session-screen").hasAttribute("data-reading-back")], [false, false]);
});

test("Ctrl+. closes the sheet of controls over a request; with none here it goes to the one that waits elsewhere, and its note is next for Tab", async (t) => {
  const w = await open(t, waits());
  w.$("tray-toggle").click();
  await w.clock(100);
  await w.press(".", { ctrlKey: true });
  assert.deepEqual([w.$("tray").hidden, at(w)], [true, "request"]);
  const b = await mindful(t, { search: "?s=LA", sessions: [live("LA", "/work/alpha"), live("LB", "/work/beta", { phase: "waiting", waiting: 1, waitingFor: "Bash ls" })], states: { LA: working() } });
  await b.clock(3000);
  b.$("prompt").focus();
  assert.equal(await b.press(".", { ctrlKey: true }), true);
  assert.deepEqual([b.$("elsewhere-note").hidden, at(b)], [false, "elsewhere"]);
  const order = [...b.doc.querySelectorAll("button")].filter((n) => !n.closest("[hidden]"));
  assert.equal(b.page.text(order[order.indexOf(b.$("elsewhere")) + 1]), "Go to it", "right after the words that opened it");
});

test("the reason of a no comes right after Deny for Tab", async (t) => {
  const w = await open(t, waits());
  const places = [...w.$("request").querySelectorAll("button, input, textarea, summary")];
  const deny = places.findIndex((n) => n.textContent.startsWith("Deny"));
  assert.ok(places[deny + 1].classList.contains("ask-why"), places[deny + 1].textContent);
});

test("a question half answered is still so after a look at another session; stopped, your own words are in the message box", async (t) => {
  const question = request({ type: "question", tool: "AskUserQuestion", input: {}, questions: [{ question: "Which fruit?", header: "Fruit", multiSelect: false, options: [{ label: "Apple", description: "" }, { label: "Pear", description: "" }] }] });
  const w = await mindful(t, { search: "?s=LA", sessions: [live("LA", "/work/alpha", { phase: "waiting", waiting: 1 }), live("LB", "/work/beta")], states: { LA: waits([question]), LB: stateOf("LB", "/work/beta") } });
  await w.clock(3000);
  const other = () => w.$("request").querySelector("input.other");
  other().focus();
  write(other(), "a quince, if there is one");
  await w.go("?s=LB");
  await w.go("?s=LA");
  assert.equal(other()?.value, "a quince, if there is one");
  assert.equal(w.$("prompt").value, "", "and it is in one place only");
  await w.send(working({ phase: "finished", turnEnd: "stopped" }));
  await w.clock(200);
  assert.equal(w.$("prompt").value, "a quince, if there is one");
});

// ---- Esc ----------------------------------------------------------------------------------------------------------------------

test("an Esc right after one that closed something stops nothing, and says that another one will", async (t) => {
  const stops = (w) => w.posts.filter((p) => /\/(interrupt|stop)$/.test(p.url)).length;
  for (const [what, opens] of [["the quiet view", (w) => w.letter("w")], ["More", (w) => w.letter("c")], ["a panel", (w) => w.letter("f")]]) {
    const w = await open(t);
    w.$("log").focus();
    await opens(w);
    await w.press("Escape");
    assert.deepEqual([kind(w), w.$("tray").hidden, w.$("side").hidden], [null, true, true], what);
    await w.clock(300);
    await w.press("Escape");
    assert.equal(stops(w), 0, `${what}: the second of two`);
    assert.equal(text(w, "now-say"), "Esc again stops it.");
    await w.clock(200);
    await w.press("Escape");
    assert.equal(stops(w), 0, "a third before the words could be read");
    await w.clock(600);
    await w.press("Escape");
    assert.equal(stops(w), 1, "then it stops");
  }
  const w = await open(t);
  w.$("log").focus();
  await w.press("Escape");
  assert.equal(stops(w), 1, "and one that comes after nothing stops at once");
});

test("Esc in the terminal while a command runs closes the panel, wherever the cursor has fallen, and does not stop the agent", async (t) => {
  const w = await open(t);
  await w.letter("x", {}, w.$("log"));
  assert.equal(at(w), "terminal-input");
  assert.equal(w.$("terminal-input").getAttribute("placeholder"), "A command to run in alpha");
  w.$("terminal-input").blur?.();
  w.doc.activeElement = w.doc.body;
  await w.press("Escape", {}, w.doc.body);
  assert.equal(w.$("side").hidden, true);
  assert.equal(w.posts.filter((p) => /interrupt|stop/.test(p.url)).length, 0);
});

test("a stop is over when the turn that was stopped is: what was queued runs, and is not called stopping", async (t) => {
  const w = await open(t, working({ queue: [{ id: "u1", text: "and the readme" }] }));
  assert.match(text(w, "now-hint"), /what is queued is read next/, "said before");
  w.$("log").focus();
  await w.press("Escape");
  await w.clock(100);
  assert.equal(text(w, "now-words"), "It is stopping.");
  await w.send(working({ turnStartedAt: iso(T0 + 5000), items: [item("i1", "prompt", "bring in the paper scans"), item("i2", "prompt", "and the readme")] }));
  await w.clock(200);
  assert.equal(text(w, "now-words"), "It is working.");
  assert.equal(w.$("stop").disabled, false, "and it can be stopped too");
});

// ---- a server that was started again ------------------------------------------------------------------------------------------------

test("Undivided was started again: the page says so and offers the reload, nothing is called kept that is not, and what was written comes along", async (t) => {
  const kept = storage();
  const w = await open(t, working({ id: SID }), { written: kept });
  write(w.$("prompt"), "a message half written");
  w.answers.restarted = true;
  write(w.$("here-one"), "the axis labels");
  w.$("fresh-text").value = "and a first message for another session";
  await w.clock(1000);
  assert.equal(w.$("restarted").hidden, false);
  assert.match(text(w, "restarted"), /^Undivided was started again\. Reload this page to go on\./);
  assert.ok(button(w, "Reload this page", "restarted"));
  assert.doesNotMatch(text(w, "banners"), /Token/, "in words that mean something");
  await w.clock(61_000);
  await w.letter("s", {}, w.$("log"));
  assert.match(text(w, "moment-under"), /^Undivided is not answering, so a line stays in this window/, "not that it is kept on the computer");
  await w.press("Escape");
  for (const fn of w.win._l.pagehide ?? []) fn({});
  // The page read again, under the new launch: the session does not run there, and what was written is still here.
  const again = await open(t, working({ id: SID }), { written: kept, search: "?s=LA" });
  assert.equal(again.$("prompt").value, "a message half written");
  assert.equal(again.$("fresh-text").value, "and a first message for another session");
  assert.deepEqual(again.puts.filter((p) => p.here), [{ cwd: undefined, sessionId: SID, here: "the axis labels" }], "and the line is kept now");
  assert.equal(kept.kept.size, 0, "taken out once");
});

test("a session that is not running any more can be resumed where that is said, and the draft goes with it", async (t) => {
  const w = await open(t, working({ id: SID }));
  write(w.$("prompt"), "go on with the scans");
  w.lists.sessions = [];
  w.sources.at(-1).emit("error", {});
  await w.clock(2000);
  const resume = w.$("now-resume");
  assert.equal(resume.hidden, false);
  assert.match(text(w, "now-say"), /no longer running here/);
  w.answers.post = (u, body) => (body?.resume ? { id: "LB" } : {});
  w.lists.sessions = [live("LB", "/work/alpha", { sessionId: SID })];
  w.states.LB = working({ id: SID, phase: "idle" });
  resume.click();
  await w.clock(500);
  assert.equal(w.posts.at(-1).body.resume, SID);
  assert.equal(w.loc.search, "?s=LB");
  assert.equal(w.$("prompt").value, "go on with the scans");
});

test("a line the server did not take is said on the overview, and offered again", async (t) => {
  const w = await open(t);
  await w.clock(61_000);
  await w.letter("s", {}, w.$("log"));
  w.answers.linesDown = true;
  w.$("moment-write").value = "look at the axis labels";
  w.$("moment").querySelector("form").dispatchEvent({ type: "submit", bubbles: true });
  await w.clock(1000);
  assert.match(text(w, "ov-status"), /could not be saved yet/);
  w.answers.linesDown = false;
  for (const fn of w.win._l.focus ?? []) fn({});
  await w.clock(1000);
  assert.doesNotMatch(text(w, "ov-status"), /could not be saved/);
});

// ---- what still runs ------------------------------------------------------------------------------------------------------------------

test("a background task that still runs is said wherever nothing else does", async (t) => {
  const task = { id: "b1", kind: "shell", label: "npm run dev", running: true };
  const done = working({ phase: "finished", turnOk: true, turnEnd: "ok", turnEndedAt: iso(T0 - 1000), background: [task, { ...task, id: "b2", running: false }] });
  assert.equal(runningBehind(done), 1);
  assert.equal(standsWords("finished", 1).still, "One background task is still running.");
  const w = await open(t, done);
  assert.equal(text(w, "now-say"), "It has finished. One background task is still running.");
  await w.press("S", { ctrlKey: true, shiftKey: true });
  w.lists.sessions = [live("LA", "/work/alpha", { phase: "finished", turnOk: true, turnEnd: "ok", background: 1 })];
  await w.clock(3000);
  assert.equal(text(w, "ov-title"), "alpha still has a background task running. Nothing needs you.");
  assert.match(w.page.text(w.project("/work/alpha")), /One background task is still running/);
  w.$("close-day").click();
  assert.match(text(w, "moment"), /It has finished\. One background task is still running\./);
  button(w, "That is all").click();
  w.$("moment").querySelector("form").dispatchEvent({ type: "submit", bubbles: true });
  assert.match(text(w, "moment"), /alpha still has a background task running/);
  assert.doesNotMatch(text(w, "moment"), /Nothing is running/);
});

test("the overview says what an error stopped since you were last there, in place of saying that the rest can wait", () => {
  assert.deepEqual(headline({ waiting: ["a"], working: [], others: 3, failed: ["kiln-log"] }), ["a needs an answer.", "kiln-log was stopped by an error."]);
  assert.deepEqual(headline({ waiting: [], working: [], others: 3, failed: ["kiln-log"] }), ["Nothing is running.", "kiln-log was stopped by an error."]);
  assert.deepEqual(headline({ waiting: [], working: ["a"], others: 1 }), ["a is at work.", "The rest can wait."]);
  assert.equal(projectStands([{ stands: "failed" }]), "failed");
  assert.equal(projectWords({ cwd: "/a", name: "a", sessions: [] }, new Map()).old, true);
});

test("and only until you have been there", async (t) => {
  const failed = live("LK", "/work/kiln-log", { phase: "failed", turnOk: false, turnEnd: "failed", turnEndedAt: iso(T0 - HOUR) });
  const w = await mindful(t, { sessions: [failed] });
  await w.clock(3000);
  assert.match(text(w, "ov-title"), /kiln-log was stopped by an error\.$/);
  assert.ok(w.project("/work/kiln-log").classList.contains("news"));
  const seen = await mindful(t, { sessions: [failed], lines: { projects: { "/work/kiln-log": { lastHere: T0 - 1000 } }, sessions: {} } });
  await seen.clock(3000);
  assert.equal(text(seen, "ov-title"), "Nothing is running, and nothing needs you.");
});

// ---- steps ------------------------------------------------------------------------------------------------------------------------------

test("a step you said no to did not fail, and one whose turn was stopped is not going on", async (t) => {
  const bash = { type: "step", tool: "Bash", label: "Bash node tools/check.js", agentId: null, ts: iso(T0) };
  assert.equal(stepLine({ ...bash, ok: null }, "unfinished"), "Was running node tools/check.js, not finished");
  assert.equal(stepLine({ ...bash, label: "Write fake.txt", ok: false }, "denied"), "You said no: writing fake.txt");
  assert.equal(stepFate({ ...bash, ok: false, result: "exit 1" }, true), null, "a command that failed before the stop has failed");
  const w = await open(t, working({
    phase: "finished", turnOk: false, turnEnd: "stopped",
    items: [item("i1", "prompt", "check it"), { ...bash, id: "s0", label: "Write fake.txt", tool: "Write", ok: false, denied: true, result: "not now" }, { ...bash, id: "s1", ok: null }, { id: "e1", type: "stopped", agentId: null, label: "You stopped this turn", ts: iso(T0) }],
  }));
  const said = text(w, "items");
  assert.match(said, /You said no: writing fake\.txt ?not now/);
  assert.match(said, /Was running node tools\/check\.js, not finished/);
  assert.doesNotMatch(said, /Now:|Failed:/);
  assert.equal(said.match(/[Ss]topped/g).length, 1, "that it was stopped is said once");
  assert.equal(text(w, "now-say"), "You stopped it.");
});

test("a step that was open when you stopped the turn is drawn again, though nothing in it changed", async (t) => {
  const step = { id: "s1", type: "step", tool: "Bash", label: "Bash npm test", agentId: null, ok: null, ts: iso(T0) };
  const w = await open(t, working({ items: [item("i1", "prompt", "check it"), step] }));
  assert.match(text(w, "items"), /Running npm test/);
  await w.send(working({ phase: "finished", turnOk: false, turnEnd: "stopped", items: [item("i1", "prompt", "check it"), step] }));
  await w.clock(200);
  assert.match(text(w, "items"), /Was running npm test, not finished/);
});

// ---- where the cursor goes, and what stays ----------------------------------------------------------------------------------------------------

test("after Rename the cursor is on the work: the button that asked is out of sight", async (t) => {
  for (const how of ["Escape", "Enter"]) {
    const w = await open(t, working({ phase: "finished" }));
    await w.letter("c", {}, w.$("log"));
    w.$("rename").click();
    await w.clock(100);
    const box = w.doc.activeElement;
    assert.equal(box.tagName, "INPUT");
    box.value = "the scans";
    await w.press(how, {}, box);
    if (how === "Enter") box.closest("form")?.dispatchEvent({ type: "submit", bubbles: true });
    await w.clock(300);
    assert.equal(at(w), "prompt", how);
  }
});

test("arriving in a fork the cursor is on the work: Fork itself went out of sight with More", async (t) => {
  const w = await mindful(t, { search: "?s=LA", sessions: [live("LA", "/work/alpha", { phase: "finished" }), live("LB", "/work/alpha", { phase: "idle" })], states: { LA: working({ phase: "finished" }), LB: stateOf("LB", "/work/alpha", { phase: "idle" }) } });
  await w.clock(3000);
  await w.letter("c", {}, w.$("log"));
  w.$("fork").focus();
  await w.go("?s=LB");
  await w.clock(300);
  assert.equal(at(w), "prompt");
});

test("the names a screen reader has: one main part and one h1 on every screen, and a button's one word", async (t) => {
  const w = await open(t);
  assert.equal(w.$("session-screen").getAttribute("role"), "main");
  assert.equal(w.$("send").getAttribute("aria-label"), "Send");
  assert.equal(w.$("attach").getAttribute("aria-label"), "Attach image");
  await w.letter("w", {}, w.$("log"));
  assert.deepEqual([w.$("moment").getAttribute("role"), w.$("moment-say").tagName], ["main", "H1"]);
});

test("an image stays with the session it was attached in, as the words do", async (t) => {
  const w = await mindful(t, { search: "?s=LA", sessions: [live("LA", "/work/alpha"), live("LB", "/work/beta")], states: { LA: working(), LB: stateOf("LB", "/work/beta") } });
  await w.clock(3000);
  const file = { name: "chart.png", type: "image/png", size: 10 };
  const paste = { type: "paste", bubbles: true, clipboardData: { files: [file], types: ["Files"] }, preventDefault() {} };
  w.$("prompt").dispatchEvent(paste);
  assert.match(text(w, "attachments"), /chart\.png/);
  await w.go("?s=LB");
  assert.equal(text(w, "attachments"), "", "never in another one");
  await w.go("?s=LA");
  assert.match(text(w, "attachments"), /chart\.png/);
});

test("the folder box: what is typed while the folders are read is not written over, and what was filled in is chosen", async (t) => {
  const w = await mindful(t, {});
  await w.clock(2500);
  const listed = { ok: true, path: "/home/me", home: "/home/me", parent: "/home", dirs: ["code"] };
  let answer;
  w.answers.dirs = () => new Promise((r) => (answer = () => r(listed)));
  w.$("welcome-begin").click();
  await w.clock(50);
  write(w.$("fresh-path"), "/srv/sites");
  assert.ok(answer, "the folders were asked for");
  answer();
  await w.clock(50);
  assert.match(text(w, "fresh"), /code/, "they are listed");
  assert.equal(w.$("fresh-path").value, "/srv/sites");
});

test("coming back to a message half written: Space is a space of it; with none, it presses the word on the line", async (t) => {
  for (const half of ["the axis", ""]) {
    const w = await open(t, working({ phase: "finished" }));
    write(w.$("prompt"), half);
    await w.letter("b", {}, w.$("log"));
    assert.equal(kind(w), "again");
    const took = await w.press(" ", {}, w.$("moment-press"));
    assert.deepEqual([took, kind(w), w.$("prompt").value], half ? [true, null, "the axis "] : [false, "again", ""]);
  }
});
