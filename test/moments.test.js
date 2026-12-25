// Mindfulness's moments: arriving, waiting, reading, beginning again, leaving, closing the day; the bell; the lines you write for yourself; and the light
// they all stand before. Each is one page with one thing to read and one to write or press; none of them answers, stops or sends anything.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { mindful, settle, live, pastRow, request, item, stateOf, PAST_GAMMA, T0, HOUR } from "./mindful-page.js";

const THEME = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "web", "mindfulness");
const theme = (f) => import(pathToFileURL(path.join(THEME, f)).href);
const MIN = 60_000;
const iso = (ms) => new Date(ms).toISOString();
const kind = (w) => w.doc.body.dataset.moment ?? null;
const text = (w, id) => w.page.text(w.$(id));
const button = (w, words, id = "moment") => w.$(id).querySelectorAll("button").find((b) => w.page.text(b).startsWith(words)) ?? null;
const keep = (pairs = {}) => {
  const kept = new Map(Object.entries(pairs));
  return { kept, getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => void kept.set(k, String(v)), removeItem: (k) => void kept.delete(k) };
};
const SID = "aaaaaaaa-0000-4000-8000-000000000001";
/** A session whose last turn ended `hours` ago. */
const ended = (hours, extra = {}) => stateOf(SID, "/work/alpha", {
  phase: "finished", turnOk: true, turnStartedAt: iso(T0 - hours * HOUR - 5 * MIN), turnEndedAt: iso(T0 - hours * HOUR),
  items: [{ ...item("i1", "prompt", "add a weekly view of high and low water"), ts: iso(T0 - hours * HOUR - 5 * MIN) }, { ...item("i2", "reply", "The weekly view is **in**."), ts: iso(T0 - hours * HOUR) }], ...extra,
});
const NEXT = { projects: { "/work/alpha": { next: { text: "check the axis labels", at: 1 } } }, sessions: {} };

test("arriving: after four hours away the line you left is the one thing there; Enter begins with it, and nothing starts by itself", async (t) => {
  const w = await mindful(t, { search: "?s=LA", sessions: [live("LA", "/work/alpha", { sessionId: SID, phase: "finished", turnOk: true })], states: { LA: ended(20) }, lines: structuredClone(NEXT) });
  await w.clock(500);
  assert.equal(kind(w), "arrive");
  assert.equal(text(w, "moment-say"), "check the axis labels");
  assert.ok(w.$("moment-say").classList.contains("mine"), "in the face of what you wrote");
  assert.match(text(w, "moment"), /alpha\. You were last here yesterday at \d\d:\d\d\..*You had asked ?add a weekly view.*The agent's last words ?The weekly view is in\./);
  assert.equal(w.doc.activeElement, w.$("moment-write"));
  assert.match(text(w, "moment-under"), /The agent never sees it\./);
  assert.equal(await w.press("y", {}, w.$("moment-say")), true, "a letter pressed here goes nowhere");
  w.$("moment").querySelector("form").dispatchEvent({ type: "submit", bubbles: true });
  await w.clock(1000);
  assert.equal(kind(w), null);
  assert.equal(w.$("here-one").value, "check the axis labels", "it is what you are here to do now");
  assert.deepEqual(w.puts.filter((p) => !p.visit).map(({ cwd, sessionId, next, here }) => [cwd ?? sessionId, next, here]).sort(), [["/work/alpha", null, undefined], [SID, undefined, "check the axis labels"]], "and no longer for next time");
  assert.deepEqual(w.changes(), [], "nothing was sent to the agent");
});

test("arriving: not sooner than four hours, not when something waits or works, not with nothing to say; Esc only looks", async (t) => {
  const at = async (state, extra = {}) => {
    const w = await mindful(t, { search: "?s=LA", sessions: [live("LA", "/work/alpha", { sessionId: SID, phase: state.phase, waiting: state.requests?.length ?? 0 })], states: { LA: state }, lines: structuredClone(NEXT), ...extra });
    await w.clock(500);
    return w;
  };
  assert.equal(kind(await at(ended(3.9))), null, "three hours and fifty minutes");
  assert.equal(kind(await at(ended(20), { lines: { projects: { "/work/alpha": { ...NEXT.projects["/work/alpha"], lastHere: T0 - HOUR } }, sessions: {} } })), null, "you were in the project an hour ago");
  assert.equal(kind(await at(ended(20, { phase: "waiting", requests: [request()] }))), null, "a request is what you came for");
  assert.equal(kind(await at(ended(20, { phase: "working", turnOk: null }))), null, "so is work that is going on");
  assert.equal(kind(await at(ended(20, { items: [] }), { lines: { projects: {}, sessions: {} } })), null);
  const w = await at(ended(20), { lines: { projects: {}, sessions: {} } });
  assert.equal(text(w, "moment-say"), "Back in alpha.", "with no line left the large sentence is not made of what you had asked");
  assert.match(text(w, "moment"), /You had asked ?add a weekly view of high and low water ?The agent's last words/, "that is under it, to be read");
  assert.ok(!w.$("moment-say").classList.contains("mine"));
  await w.press("Escape");
  await w.clock(1000);
  assert.deepEqual([kind(w), w.screen(), w.puts.filter((p) => !p.visit).length, w.changes().length], [null, "session", 0, 0]);
});

test("arriving in a past session: Only read the conversation starts nothing, and Begin is the kit's own Resume", async (t) => {
  const past = { search: `?p=${PAST_GAMMA}`, past: [pastRow(PAST_GAMMA, "/work/alpha", "the weekly view", 20)], states: { [PAST_GAMMA]: { ...ended(20), id: PAST_GAMMA } } };
  const w = await mindful(t, { ...past, lines: structuredClone(NEXT) });
  await w.clock(500);
  assert.equal(kind(w), "arrive");
  button(w, "Only read the conversation").click();
  await w.clock(500);
  assert.deepEqual([kind(w), w.loc.search, w.changes()], [null, `?p=${PAST_GAMMA}`, []]);
  const b = await mindful(t, { ...past, lines: structuredClone(NEXT) });
  await b.clock(500);
  button(b, "Begin").click();
  await b.clock(100);
  assert.deepEqual(b.posts.map((p) => p.body?.resume), [PAST_GAMMA], "resumed, once, because you asked");
});

test("Begin on a past session that is asked about first: the line for next time goes only once it has begun", async (t) => {
  const past = { search: `?p=${PAST_GAMMA}`, past: [pastRow(PAST_GAMMA, "/work/alpha", "the weekly view", 20)], states: { [PAST_GAMMA]: { ...ended(20), id: PAST_GAMMA } } };
  const w = await mindful(t, { ...past, lines: structuredClone(NEXT) });
  let asks = true;
  w.answers.post = (u) => (u !== "/api/sessions" ? undefined : asks ? { status: 409, body: { error: "It brings programs.", programs: { cwd: "/work/alpha", state: "ask", list: [{ from: ".mcp.json", runs: "MCP server a: b" }], more: 0, mark: "m" } } } : { id: "LA" });
  await w.clock(500);
  const cleared = () => w.puts.filter((p) => p.next === null).length;
  button(w, "Begin").click();
  await w.clock(100);
  assert.equal(kind(w), "programs");
  await w.press("Escape");
  await w.clock(1500);
  assert.deepEqual([kind(w), cleared()], [null, 0], "not now: nothing began, and the line stands");
  asks = false;
  w.$("resume").click();
  await w.clock(1500);
  assert.equal(w.changes().length, 2);
});

/** A session at work, with a sentence to say. */
const working = (extra = {}) => stateOf("LA", "/work/alpha", {
  phase: "working", turnStartedAt: iso(T0 - 6 * MIN), items: [{ ...item("i1", "prompt", "bring in the paper scans"), ts: iso(T0 - 6 * MIN) }, { id: "s1", type: "step", agentId: null, tool: "Read", label: "Read scans/2024-02.pdf", ok: null, ts: iso(T0) }], ...extra,
});

test("waiting: one key, one sentence; it follows the work, says what else waits, and changes nothing", async (t) => {
  const w = await mindful(t, { search: "?s=LA", sessions: [live("LA", "/work/alpha", { sessionId: SID }), live("LB", "/work/beta", { phase: "waiting", waiting: 1, waitingFor: "Bash ls" })], states: { LA: working() }, lines: { projects: {}, sessions: { [SID]: {} } } });
  await w.clock(500);
  assert.equal(w.$("quiet").hidden, false);
  w.$("log").focus();
  assert.equal(await w.letter("w"), true);
  assert.equal(kind(w), "wait");
  assert.equal(text(w, "moment-say"), "alpha is reading 2024-02.pdf.");
  assert.match(text(w, "moment"), /\.At work for 6 minutes\./, "whose work it is has been said");
  assert.match(text(w, "moment-under"), /You can look away\..*beta needs an answer, and will wait\./);
  assert.equal(w.$("session-screen").inert, true, "the screen under it is out of reach");
  // A sentence stays long enough to be read.
  await w.send(working({ items: [...working().items.slice(0, 1), { id: "s2", type: "step", agentId: null, tool: "Bash", label: "Bash npm test", input: { command: "npm test" }, ok: null, ts: iso(T0) }] }));
  await w.clock(100);
  assert.equal(text(w, "moment-say"), "alpha is reading 2024-02.pdf.");
  await w.clock(6000);
  assert.equal(text(w, "moment-say"), "alpha is running a command.");
  for (const key of ["y", "n", "s", "d", "x"]) assert.equal(await w.press(key), true, `${key} does nothing here`);
  assert.equal(kind(w), "wait");
  await w.press("Escape");
  assert.equal(kind(w), null, "Esc is the way back, and stops no turn");
  await w.press(",", { ctrlKey: true }, w.$("prompt"));
  assert.equal(kind(w), "wait", "Ctrl+, from the message box");
  await w.letter("w");
  assert.equal(kind(w), null, "and w again is the way back");
  await w.clock(1000);
  assert.deepEqual(w.changes(), []);
});

test("waiting: the work comes back by itself when it needs you or is done, and no key held from the quiet view answers", async (t) => {
  const w = await mindful(t, { search: "?s=LA", sessions: [live("LA", "/work/alpha")], states: { LA: working() } });
  await w.clock(500);
  w.$("log").focus();
  await w.letter("w");
  await w.send(working({ phase: "waiting", requests: [request()] }));
  await w.clock(50);
  assert.equal(kind(w), null, "a request ends the quiet");
  assert.equal(w.$("request").hidden, false);
  await w.press("y");
  await w.clock(500);
  assert.ok(!w.posts.some((p) => /answer/.test(p.url)), "a y that comes with it is no answer");
  await w.send(working());
  await w.clock(3000);
  w.$("log").focus();
  await w.letter("w");
  assert.equal(kind(w), "wait");
  await w.send(ended(0));
  await w.clock(50);
  assert.equal(kind(w), null, "so does the end of the turn");
  assert.equal(w.$("quiet").hidden, true, "with nothing to wait for");
  await w.letter("w", {}, w.$("log"));
  assert.equal(kind(w), null);
});

test("reading: opened only by choice, and when the work needs you a line says so while the page stays", async (t) => {
  const { PIECES } = await theme("library.js");
  const w = await mindful(t, { search: "?s=LA", sessions: [live("LA", "/work/alpha")], states: { LA: working() } });
  await w.clock(500);
  w.$("log").focus();
  await w.letter("w");
  button(w, "Something to read").click();
  assert.equal(kind(w), "read");
  assert.deepEqual(w.$("moment").querySelector(".pieces").querySelectorAll("button").map((b) => b.textContent), PIECES.map((p) => p.title));
  w.$("moment").querySelector(".pieces").querySelectorAll("button")[1].click();
  assert.equal(text(w, "moment-say"), PIECES[1].title);
  await w.send(working({ phase: "waiting", requests: [request()] }));
  await w.clock(50);
  assert.equal(kind(w), "read", "the page is not taken away");
  assert.match(text(w, "moment-under"), /^It needs you now\./);
  await w.press("Escape");
  await w.clock(50);
  assert.deepEqual([kind(w), w.$("request").hidden, w.changes()], [null, false, []]);
});

test("beginning again: after ten minutes away, once, with what happened and the message you had begun; a key goes on with it", async (t) => {
  const w = await mindful(t, { search: "?s=LA", sessions: [live("LA", "/work/alpha", { sessionId: SID })], states: { LA: { ...working(), id: SID } }, lines: { projects: {}, sessions: { [SID]: { here: { text: "get the scans in", at: 1 } } } } });
  await w.clock(500);
  const away = async (ms) => {
    for (const fn of w.win._l.blur) fn({});
    await w.clock(ms);
    for (const fn of w.win._l.focus) fn({});
    await settle();
  };
  await away(9 * MIN);
  assert.equal(kind(w), null, "nine minutes is not away");
  w.type("and then the ");
  await away(11 * MIN);
  assert.equal(kind(w), "again");
  assert.equal(text(w, "moment-say"), "get the scans in");
  assert.match(text(w, "moment"), /You were here for this\..*Meanwhile it has gone on.*You had begun to write ?and then the/);
  assert.doesNotMatch(text(w, "moment"), /minute|wander|distract|focus|again\?/i, "no blame, and no count of the time away");
  await w.press("m");
  assert.equal(kind(w), null, "a key you type is a letter of your message");
  assert.equal(w.$("prompt").value, "and then the m");
  assert.equal(w.doc.activeElement, w.$("prompt"));
  // Asked for by hand; and Something else now.
  w.$("log").focus();
  await w.letter("b");
  assert.equal(kind(w), "again");
  button(w, "Something else now").click();
  assert.deepEqual([kind(w), w.doc.activeElement === w.$("here-one")], [null, true]);
  assert.deepEqual(w.changes(), []);
});

test("beginning again: never while a request waits, over another moment, from the overview, or when it was turned off", async (t) => {
  const back = async (w) => {
    for (const fn of w.win._l.blur) fn({});
    await w.clock(20 * MIN);
    for (const fn of w.win._l.focus) fn({});
    await settle();
    return kind(w);
  };
  const open = async (states, extra = {}) => {
    const w = await mindful(t, { search: "?s=LA", sessions: [live("LA", "/work/alpha", extra.row)], states: { LA: states }, ...extra });
    await w.clock(500);
    return w;
  };
  assert.equal(await back(await open(working({ phase: "waiting", requests: [request()] }), { row: { phase: "waiting", waiting: 1 } })), null, "a request waits");
  assert.equal(await back(await open(working(), { storage: keep({ "undivided.again": "off" }) })), null, "turned off");
  assert.equal(await back(await open(working(), { search: "" })), null, "the overview");
  const q = await open(working());
  q.$("log").focus();
  await q.letter("w");
  assert.equal(await back(q), "wait", "the quiet view is where you left it");
});

test("the one thing you are here to do: written in the head, kept for the session, and still there when another session waits or a panel is open", async (t) => {
  const w = await mindful(t, { search: "?s=LA", sessions: [live("LA", "/work/alpha", { sessionId: SID }), live("LB", "/work/beta", { phase: "waiting", waiting: 1, waitingFor: "Bash ls" })], states: { LA: { ...working(), id: SID } } });
  await w.clock(500);
  const one = w.$("here-one");
  one.focus();
  one.value = "get the scans in";
  one.dispatchEvent({ type: "input", bubbles: true });
  await w.press("y", {}, one);
  await w.clock(600);
  assert.deepEqual(w.puts.map(({ sessionId, here }) => [sessionId, here]), [[SID, "get the scans in"]]);
  await w.press("Enter", {}, one);
  assert.equal(w.doc.activeElement, w.$("prompt"), "Enter goes on to the work");
  assert.equal(w.$("elsewhere").hidden, false);
  w.$("log").focus();
  await w.letter("d");
  assert.equal(w.$("side").hidden, false);
  assert.deepEqual([one.value, one.hidden, one.closest(".head") !== null], ["get the scans in", false, true]);
  assert.ok(!w.posts.some((p) => JSON.stringify(p).includes("scans in")), "the agent is never told");
});

test("the lines: with no server to keep them they hold in this page, and it says so", async (t) => {
  const { oneLineOf } = await theme("lines.js");
  assert.equal(oneLineOf("  a\n\tb\u202ec\u200bd  "), "a bcd");
  assert.equal(oneLineOf("x".repeat(400)).length, 280);
  const w = await mindful(t, { sessions: [live("LA", "/work/alpha", { phase: "idle" })], states: { LA: ended(0) }, lines: null });
  await w.clock(500);
  w.$("close-day").click();
  assert.equal(kind(w), "day");
  const box = w.$("moment").querySelector(".day-list").querySelector("input");
  box.value = "start with the labels";
  box.dispatchEvent({ type: "input", bubbles: true });
  await w.clock(1000);
  await w.press("Escape");
  await w.clock(100);
  assert.match(w.page.text(w.project("/work/alpha")), /Next time: start with the labels/);
  w.$("close-day").click();
  assert.match(text(w, "moment-under"), /kept in this window only\. The agent never sees them\./);
});

test("closing the day: today's projects, where each stands and a line for each; it stops nothing and sends nothing", async (t) => {
  const w = await mindful(t, {
    sessions: [live("LA", "/work/alpha", { phase: "waiting", waiting: 1, waitingFor: "Bash ls" }), live("LB", "/work/beta")],
    past: [pastRow(PAST_GAMMA, "/work/gamma", "one", 1), pastRow("eeeeeeee-0000-4000-8000-000000000006", "/work/zeta", "old", 80)],
  });
  await w.clock(500);
  w.$("close-day").click();
  const rows = () => w.$("moment").querySelector(".day-list").querySelectorAll("li");
  assert.deepEqual(rows().map((li) => li.querySelector(".name").textContent), ["alpha", "beta", "gamma"], "and none that was not touched today");
  assert.deepEqual(rows().map((li) => li.querySelector(".day-stands").textContent), ["It is waiting for your answer.", "It is still working.", "Nothing is running."]);
  const first = rows()[0].querySelector("input");
  assert.equal(w.doc.activeElement, first);
  first.value = "answer it first";
  first.dispatchEvent({ type: "input", bubbles: true });
  await w.press("Enter", {}, first);
  assert.equal(w.doc.activeElement, rows()[1].querySelector("input"), "Enter goes to the next");
  button(w, "That is all").click();
  await settle();
  assert.equal(kind(w), "day-over");
  assert.match(text(w, "moment"), /alpha still needs an answer, and will wait as long as Undivided is running\. beta is still at work, and goes on without you\./);
  assert.deepEqual(w.puts.map((p) => [p.cwd, p.next]), [["/work/alpha", "answer it first"]]);
  assert.doesNotMatch(text(w, "moment"), /well done|great|streak|\d+ (hours|tasks|sessions)/i, "no praise and no count");
  button(w, "Back to the projects").click();
  assert.deepEqual([kind(w), w.screen(), w.changes()], [null, "overview", []]);
});

// ---- the bell -----------------------------------------------------------------------------------------------------------------------------------

/** A page with a bell that can be heard: how often it rang (`rings`), and the notifications that are out. `blocked`: the browser lets no sound out. */
async function belled(t, bell, { sessions, states = { LA: working() }, front = true, blocked = false, permission = "granted", refuses = false, quiet = true } = {}) {
  const heard = { rings: 0, notes: [], slept: 0 };
  class Audio {
    constructor() { this.state = "suspended"; this.currentTime = 0; this.destination = {}; }
    resume() { return blocked ? new Promise((go) => (heard.letOut = go)) : (this.state = "running", Promise.resolve()); }
    suspend() { heard.slept++; this.state = "suspended"; return Promise.resolve(); }
    createOscillator() { return { frequency: {}, connect: (x) => x, start() { heard.rings += 0.5; }, stop() {} }; } // two tones are one bell
    createGain() { return { gain: { setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect: (x) => x }; }
  }
  class Note {
    static permission = permission;
    static requestPermission = async () => (Note.permission = "granted");
    constructor(title, more) {
      if (refuses) throw new TypeError("Illegal constructor");
      Object.assign(this, { title, ...more, open: true });
      heard.notes.push(this);
    }
    close() { this.open = false; }
  }
  Object.assign(globalThis, { AudioContext: Audio, Notification: Note, isSecureContext: true });
  t.after(() => { for (const k of ["AudioContext", "Notification", "isSecureContext"]) delete globalThis[k]; });
  const w = await mindful(t, { search: "?s=LA", sessions: sessions ?? [live("LA", "/work/alpha"), live("LB", "/work/beta")], states, storage: keep(bell ? { "undivided.bell": bell } : {}) });
  w.doc.hasFocus = () => front;
  await w.clock(500);
  w.$("log").focus();
  if (quiet) await w.letter("w");
  heard.now = async (...rows) => {
    w.lists.sessions = rows;
    await w.clock(2100); // the list is read
    await w.clock(300); // and the other windows have had their moment to answer
    return heard.rings;
  };
  return { w, heard };
}
const A = (extra) => live("LA", "/work/alpha", extra);
const B = (extra) => live("LB", "/work/beta", extra);
const NEEDS = { phase: "waiting", waiting: 1, waitingFor: "Bash npm test" };

test("the bell: off until you ask for it", async (t) => {
  const { w, heard } = await belled(t, null);
  assert.equal(w.$("moment").querySelector("select.bell-choice").value, "off");
  assert.equal(await heard.now(A(), B(NEEDS)), 0);
  assert.equal(heard.notes.length, 0);
});

test("the bell: rings for any session in any project that starts to need an answer, once, and for nothing else", async (t) => {
  const { heard } = await belled(t, "sound");
  assert.equal(await heard.now(A(), B()), 0, "not for progress");
  assert.equal(await heard.now(A(), B({ phase: "finished", turnOk: true })), 0, "not for an end");
  assert.equal(await heard.now(A(), B({ phase: "failed", turnOk: false })), 0, "not for a failure");
  assert.equal(await heard.now(A(), B({ phase: "finished", ended: true, waiting: 1 })), 0, "not for a session that is over");
  assert.equal(await heard.now(A(), B(NEEDS)), 1, "for a request in another project");
  assert.equal(await heard.now(A(), B(NEEDS)), 1, "once for one wait");
  assert.equal(await heard.now(A(), B({ ...NEEDS, waiting: 2 })), 1, "and not again while it still waits");
  assert.equal(await heard.now(A(), B(NEEDS), live("LC", "/work/gamma", NEEDS), live("LD", "/work/beta", NEEDS)), 2, "two at once are one bell, in a new project or the same one");
  assert.equal(await heard.now(A(), B()), 2);
  assert.equal(await heard.now(A(), B(NEEDS)), 3, "it was answered, and needs you again: that is another wait");
  assert.equal(heard.notes.length, 0, "no notification was asked for");
});

test("the bell: for the session you wait on too, once, when its request ends the quiet view", async (t) => {
  const { w, heard } = await belled(t, "sound");
  await w.send(working({ phase: "waiting", requests: [request()] }));
  await w.clock(300);
  assert.equal(kind(w), null);
  assert.equal(heard.rings, 1, "it was the quiet view it came to");
  assert.equal(await heard.now(A(NEEDS), B()), 1, "and not again when the list says the same");
});

test("the bell: silent while you look at the work, and for what waited already when the page opened", async (t) => {
  const looking = await belled(t, "sound", { quiet: false });
  assert.equal(await looking.heard.now(A(), B(NEEDS)), 0, "the page says it in words");
  const before = await belled(t, "sound", { sessions: [A(), B(NEEDS)] });
  assert.equal(await before.heard.now(A(), B(NEEDS)), 0);
  const behind = await belled(t, "sound", { quiet: false, front: false });
  assert.equal(await behind.heard.now(A(), B(NEEDS)), 1, "with the window behind another, it rings from the work too");
});

test("the bell: in a window that is hidden it still knows, because the list is read there while the bell is on, and only then", async (t) => {
  for (const [bell, rings] of [["sound", 1], [null, 0]]) {
    const { w, heard } = await belled(t, bell, { front: false, quiet: false });
    w.doc.hidden = true;
    assert.equal(await heard.now(A(), B(NEEDS)), rings);
    w.doc.hidden = false;
  }
});

test("the bell: one bell in however many windows; the one you look at keeps the others quiet", async (t) => {
  const other = async (answer) => {
    const { w, heard } = await belled(t, "sound");
    w.lists.sessions = [A(), B(NEEDS)];
    await w.clock(2100);
    const ask = w.windows.said.find((m) => m.ask);
    assert.deepEqual(ask.ask, ["LB"], "it asks before it rings, and tells no more than which session");
    assert.equal(heard.rings, 0);
    answer(w, ask);
    await w.clock(300);
    return heard.rings;
  };
  assert.equal(await other(() => {}), 1, "nobody answers");
  assert.equal(await other((w, ask) => w.windows.hear({ no: ask.from })), 0, "another window looks at the work, or has rung");
  assert.equal(await other((w) => w.windows.hear({ no: 7 })), 1, "that was not said to this one");
  // What this window answers when another one asks.
  const { w, heard } = await belled(t, "sound");
  w.windows.hear({ ask: ["LB"], from: 0.5 });
  assert.equal(w.windows.said.length, 0, "in the quiet view it says nothing");
  await heard.now(A(), B(NEEDS));
  w.windows.said.length = 0;
  w.windows.hear({ ask: ["LB"], from: 0.5 });
  assert.deepEqual(w.windows.said, [{ no: 0.5 }], "it has rung for this one");
  const eyes = await belled(t, null, { quiet: false });
  eyes.w.windows.hear({ ask: ["LB"], from: 0.5 });
  assert.deepEqual(eyes.w.windows.said, [{ no: 0.5 }], "it is being looked at, whatever its own bell is set to");
});

test("the bell: a sound the browser holds back is not made later, when it would no longer be true", async (t) => {
  const { w, heard } = await belled(t, "sound", { blocked: true });
  await heard.now(A(), B(NEEDS));
  await w.clock(5 * MIN);
  heard.letOut();
  await w.clock(100);
  assert.equal(heard.rings, 0);
});

test("the bell: a notification only for a request, only when asked for, only while the window is not in front; it goes when the wait does, and leads there", async (t) => {
  const { w, heard } = await belled(t, "both", { front: false });
  await heard.now(A(), B({ phase: "finished", turnOk: true }));
  assert.equal(heard.notes.length, 0);
  await heard.now(A(), B(NEEDS));
  assert.deepEqual(heard.notes.map((n) => [n.title, n.silent, n.open]), [["beta needs an answer", true, true]]);
  await heard.now(A(), B());
  assert.equal(heard.notes[0].open, false, "answered elsewhere: it is taken away");
  await heard.now(A(), B(NEEDS));
  heard.notes[1].onclick();
  await w.clock(200);
  assert.deepEqual([w.loc.search, kind(w), w.changes()], ["?s=LB", null, []], "to the session, and nothing is answered by it");
  const front = await belled(t, "both");
  assert.equal(await front.heard.now(A(), B(NEEDS)), 1);
  assert.equal(front.heard.notes.length, 0, "in front there is the sound, and the words");
});

test("the bell: what the browser does not allow is said in plain words", async (t) => {
  const said = async (options, choice = "both") => {
    const { w, heard } = await belled(t, null, options);
    const select = w.$("moment").querySelector("select.bell-choice");
    select.value = choice;
    select.dispatchEvent({ type: "change", bubbles: true });
    await w.clock(50);
    return { words: w.page.text(select.parentNode.querySelector(".hint")), heard, w };
  };
  assert.equal((await said({}, "sound")).words, "That was the bell.");
  assert.equal((await said({})).words, "That was the bell.");
  assert.match((await said({ permission: "denied" })).words, /has been told not to show notifications from here, so there is only the sound/);
  assert.equal((await said({ permission: "default" })).words, "That was the bell.", "it is asked, once, because you chose it");
  const { w, heard } = await belled(t, "both", { front: false, refuses: true });
  await heard.now(A(), B(NEEDS));
  assert.equal(heard.rings, 1, "a browser that will not make one still rings");
  await w.press("Escape");
  await w.letter("w", {}, w.$("log"));
  assert.match(w.page.text(w.$("moment").querySelector("select.bell-choice").parentNode.querySelector(".hint")), /shows no notifications from a page, so there is only the sound/);
});

// ---- nothing between you and what you are typing ------------------------------------------------------------------------------------------------------

test("nothing opens over what is being typed: not arriving, not beginning again, not while the lines are slow to come", async (t) => {
  // Arriving: the conversation is there, the lines are not yet, and you begin to type.
  const slow = async (act) => {
    let answer;
    const held = new Promise((go) => (answer = go));
    const w = await mindful(t, { search: "?s=LA", sessions: [live("LA", "/work/alpha", { sessionId: SID, phase: "finished", turnOk: true })], states: { LA: ended(20) }, lines: structuredClone(NEXT), linesAfter: held });
    await w.clock(300);
    assert.equal(kind(w), null, "it is not decided before the lines are known");
    await act(w);
    answer();
    await w.clock(300);
    return w;
  };
  assert.equal(kind(await slow(() => {})), "arrive", "a moment later they are, and it stands there");
  const typed = await slow((w) => w.type("one more th"));
  assert.deepEqual([kind(typed), typed.$("prompt").value], [null, "one more th"]);
  assert.equal(kind(await slow((w) => w.clock(1500))), null, "nor once the conversation has been there to read");

  // Beginning again: with the cursor in another box, or in a panel.
  const w = await mindful(t, { search: "?s=LA", sessions: [live("LA", "/work/alpha", { sessionId: SID })], states: { LA: { ...working(), id: SID } } });
  await w.clock(500);
  const back = async () => {
    for (const fn of w.win._l.blur) fn({});
    await w.clock(20 * MIN);
    for (const fn of w.win._l.focus) fn({});
    await settle();
    return kind(w);
  };
  w.$("here-one").focus();
  w.$("here-one").value = "see the first p";
  assert.equal(await back(), null, "the line in the head was being written");
  w.lists.sessions = [live("LA", "/work/alpha", { sessionId: SID }), live("LB", "/work/beta", NEEDS)];
  await w.clock(2100);
  w.$("prompt").focus();
  assert.equal(await back(), null, "something needs you elsewhere: its word is what you should see");
});

test("beginning again: what is said is true as it stands, and changes when that does; a request ends it", async (t) => {
  const w = await mindful(t, { search: "?s=LA", sessions: [live("LA", "/work/alpha", { sessionId: SID })], states: { LA: { ...working(), id: SID } } });
  await w.clock(500);
  for (const fn of w.win._l.blur) fn({});
  await w.clock(20 * MIN);
  for (const fn of w.win._l.focus) fn({});
  await settle();
  assert.equal(kind(w), "again");
  assert.match(text(w, "moment"), /Meanwhile it has gone on/);
  // The page slept with the computer, and only now hears what happened.
  const at = Date.now() - MIN;
  await w.send({ ...working({ phase: "finished", turnOk: true, turnEndedAt: iso(at), items: [...working().items, { ...item("i9", "reply", "The scans are in."), ts: iso(at) }] }), id: SID });
  await w.clock(200);
  assert.match(text(w, "moment"), /Meanwhile it has finished\..*It last said ?The scans are in\./);
  await w.send({ ...working({ phase: "waiting", requests: [request()] }), id: SID });
  await w.clock(200);
  assert.deepEqual([kind(w), w.$("request").hidden, w.changes()], [null, false, []]);
});

test("arriving: when you were here is when you last did something here, not when the agent was done; another line leaves the one from last time", async (t) => {
  // Asked at 20 hours, done at 2: the four hours are yours, not the agent's.
  const night = ended(20, { turnEndedAt: iso(T0 - 2 * HOUR) });
  const w = await mindful(t, { search: "?s=LA", sessions: [live("LA", "/work/alpha", { sessionId: SID, phase: "finished", turnOk: true })], states: { LA: night }, lines: structuredClone(NEXT) });
  await w.clock(500);
  assert.equal(kind(w), "arrive");
  assert.match(text(w, "moment-lead"), /You were last here yesterday at/);
  w.$("moment-write").value = "only the legend today";
  w.$("moment").querySelector("form").dispatchEvent({ type: "submit", bubbles: true });
  await w.clock(1000);
  assert.deepEqual(w.puts.filter((p) => !p.visit).map(({ cwd, sessionId, next, here }) => [cwd ?? sessionId, next, here]), [[SID, undefined, "only the legend today"]]);
  // Another window begins something while you stand there.
  const two = await mindful(t, { search: "?s=LA", sessions: [live("LA", "/work/alpha", { sessionId: SID, phase: "finished", turnOk: true })], states: { LA: ended(20) }, lines: structuredClone(NEXT) });
  await two.clock(500);
  assert.equal(kind(two), "arrive");
  await two.send({ ...working({ phase: "waiting", requests: [request()] }), id: SID });
  await two.clock(200);
  assert.deepEqual([kind(two), two.$("request").hidden], [null, false], "a request is what there is to do");
});

test("waiting: when Undivided no longer answers it says that, and nothing of the agent", async (t) => {
  const w = await mindful(t, { search: "?s=LA", sessions: [live("LA", "/work/alpha")], states: { LA: working() } });
  await w.clock(500);
  w.$("log").focus();
  await w.letter("w");
  w.lists.sessions = new Error("down");
  await w.clock(2100);
  assert.equal(text(w, "moment-say"), "alpha is reading 2024-02.pdf.", "once may be chance");
  await w.clock(2100);
  await w.clock(200);
  assert.equal(kind(w), "wait");
  assert.equal(text(w, "moment-say"), "Undivided is not answering.");
  assert.doesNotMatch(text(w, "moment"), /It is (reading|running)|at work for|You can look away/);
  w.lists.sessions = [live("LA", "/work/alpha")];
  await w.clock(2100);
  await w.clock(6000);
  assert.equal(text(w, "moment-say"), "alpha is reading 2024-02.pdf.", "and goes on by itself");
});

test("the lines: what could not be kept is offered again when Undivided answers", async (t) => {
  const w = await mindful(t, { search: "?s=LA", sessions: [live("LA", "/work/alpha", { sessionId: SID })], states: { LA: { ...working(), id: SID } } });
  await w.clock(500);
  w.answers.linesDown = true;
  w.lists.sessions = new Error("down");
  const one = w.$("here-one");
  one.focus();
  one.value = "get the scans in";
  one.dispatchEvent({ type: "input", bubbles: true });
  for (let i = 0; i < 3; i++) await w.clock(2100);
  assert.deepEqual(w.puts.filter((p) => !p.visit), []);
  assert.equal(one.value, "get the scans in", "it is still here");
  w.answers.linesDown = false;
  w.lists.sessions = [live("LA", "/work/alpha", { sessionId: SID })];
  await w.clock(2100);
  await w.clock(500);
  assert.deepEqual(w.puts.filter((p) => !p.visit).map((p) => [p.sessionId, p.here]), [[SID, "get the scans in"]]);
});

// ---- the light ----------------------------------------------------------------------------------------------------------------------------------

test("the light: at rest, rising while the agent works, warm when it needs you, setting when it is done; never a switch, and still when asked", async () => {
  const { lightOf, riseOf, towards, skylineOf, landOf, REDRAW_MS } = await theme("scene.js");
  const at = (stands, began, since, now, still = false) => lightOf({ stands, began, since, still }, now);
  const rest = at("closed", null, null, 0).level;
  let last = rest;
  for (const m of [1, 5, 20, 60, 600]) {
    const l = at("working", 0, 0, m * MIN);
    assert.ok(l.level > last && l.level <= 1 && l.warm === 0, `higher after ${m} minutes`);
    last = l.level;
  }
  assert.equal(at("working", 0, 0, 0).level, rest, "from where it was");
  assert.equal(riseOf(-5), 0);
  assert.equal(at("waiting", 0, 20 * MIN, 90 * MIN).level, at("waiting", 0, 20 * MIN, 30 * MIN).level, "it does not rise while it is you it waits for");
  assert.equal(at("waiting", 0, MIN, MIN).warm, 1);
  assert.ok(at("finished", 0, 20 * MIN, 21 * MIN).level > rest && at("finished", 0, 20 * MIN, 60 * MIN).level === rest, "it goes down, and rests");
  const step = towards({ level: 0.16, warm: 0 }, { level: 1, warm: 1 }, 5000);
  assert.ok(step.level < 0.2 && step.warm < 0.06, "five seconds bring it a little nearer, no more");
  assert.ok(REDRAW_MS >= 10_000, "and it is drawn seldom");

  assert.deepEqual(skylineOf("/work/alpha", 40, 0.05), skylineOf("/work/alpha", 40, 0.05), "a project's skyline is its own, and the same every day");
  assert.notDeepEqual(skylineOf("/work/alpha", 40, 0.05), skylineOf("/work/beta", 40, 0.05));
  const kinds = new Set(Array.from({ length: 200 }, (_, i) => landOf(`/work/p${i}`)));
  assert.ok(kinds.size >= 5, "of many kinds");
  for (let i = 0; i < 30; i++) for (const v of skylineOf(`/work/p${i}`, 300, 0.05)) assert.ok(v >= 0 && v <= 1);
});

test("the scene: drawn once before anything is known and again only when it changed; true at once for a project gone into; no canvas, no fault", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: T0 });
  const { createScene } = await theme("scene.js");
  const view = { innerWidth: 60, innerHeight: 80, performance: { now: () => 0 }, getComputedStyle: () => ({ colorScheme: "dark", getPropertyValue: (n) => (n === "--line-b" ? "20px" : "26") }), addEventListener() {} };
  const document = { defaultView: view, hidden: false, documentElement: {}, addEventListener() {} };
  let puts = 0;
  const canvas = { width: 0, height: 0, dataset: {}, getContext: () => ({ createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }), putImageData: () => puts++ }) };
  const scene = createScene(document, canvas);
  assert.equal(puts, 1, "at once, at rest");
  scene.set({ cwd: "/work/alpha", stands: "working", began: T0 - 60 * MIN, since: T0, land: false });
  assert.ok(scene.light.level > 0.9, "an hour of work is there at first sight");
  const after = puts;
  scene.set({ cwd: "/work/alpha", stands: "working", began: T0 - 60 * MIN, since: T0, land: false });
  assert.equal(puts, after, "nothing changed: nothing drawn");
  scene.set({ cwd: "/work/alpha", stands: "waiting", began: T0 - 60 * MIN, since: T0, land: false });
  assert.ok(scene.light.warm < 0.1, "what changes under your eyes changes slowly");
  t.mock.timers.tick(3 * MIN);
  assert.equal(scene.light.warm, 1);
  const n = puts;
  document.hidden = true;
  t.mock.timers.tick(10 * MIN);
  assert.equal(puts, n, "nothing is drawn in a window that is not seen");
  // Told in two parts: where it stands, and a moment later when it began. It is still true at once.
  const two = createScene({ ...document, hidden: false }, { ...canvas, dataset: {} });
  two.set({ cwd: "/work/alpha", stands: "working", began: null, since: null, land: false });
  two.set({ cwd: "/work/alpha", stands: "working", began: Date.now() - 60 * MIN, since: null, land: false });
  assert.ok(two.light.level > 0.9);
  for (const none of [null, { getContext: () => null }]) assert.doesNotThrow(() => createScene(document, none).set({ stands: "waiting" }));
});

test("the quiet view's picture: every word on it is 7:1 at the light's strongest, and where nothing is written the light is let go", async () => {
  const { paintRows, shoreOf } = await theme("scene.js");
  const css = fs.readFileSync(path.join(THEME, "style.css"), "utf8");
  const ink = (name) => new RegExp(`${name}: light-dark\\((#\\w{6}), (#\\w{6})\\)`).exec(css).slice(1).map((c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16)));
  const lum = (rgb) => rgb.map((v) => v / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)).reduce((s, c, i) => s + c * [0.2126, 0.7152, 0.0722][i], 0);
  const against = (a, b) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);
  // w, h, the line's distance from the foot, the light, the column's two edges, the foot of the words over the line, how far the words under it go, the veil, the room
  const sizes = [["wide", 1440, 900, 152, 1092, 384, 1056, 336, 384 + 576, 0.4, 26], ["short", 1280, 640, 90, 1012, 304, 976, 336, 304 + 576, 0.4, 26], ["a phone", 390, 844, 128, 335, 22, 368, 288, 368, 0.64, 40]];
  for (const [name, w, h, below, x, from, end, foot, underTo, veil, room] of sizes) for (const day of [false, true]) for (const warm of [0, 1]) {
    const line = h - below, data = new Uint8ClampedArray(w * h * 4);
    paintRows(data, { w, h, line, x, level: 1, warm, day, end, room, foot, veil, land: shoreOf("/work/alpha", { w, h, x }) }, 0, h);
    const at = (i, j) => [...data.slice((j * w + i) * 4, (j * w + i) * 4 + 3)];
    for (const [ofInk, r0, r1, to] of [["--page-ink", 0, foot, end], ["--page-ink-quiet", 0, foot, end], ["--page-ink-said", line + 12, h, underTo]]) {
      const words = ink(ofInk)[day ? 0 : 1];
      for (let j = r0; j < r1; j += 2) for (let i = from; i < to; i += 5) {
        const c = against(words, at(i, j));
        assert.ok(c >= 7, `${name}, ${day ? "daylight" : "dark"}, ${warm ? "warm" : "plain"}: ${ofInk} at ${i},${j} is ${c.toFixed(2)}:1`);
      }
    }
    if (!day && !warm) assert.ok(Math.max(...Array.from({ length: 44 }, (_, k) => lum(at(x, line - 1 - k)))) > 0.5, `${name}: the light itself is a light`);
  }
});

test("a project's skyline: at most forty pixels in a window 900 high, on the light's side, gone before the text", async () => {
  const { shoreOf } = await theme("scene.js");
  for (let i = 0; i < 40; i++) {
    const shore = shoreOf(`/work/p${i}`, { w: 1440, h: 900, x: 1092 });
    assert.ok(Math.max(...shore) <= 40.05 && Math.max(...shore) >= 17.9, `p${i} is ${Math.max(...shore)} high`);
    assert.ok(shore.slice(0, 1040).every((v) => v === 0), "nothing of it over the column");
  }
  const css = fs.readFileSync(path.join(THEME, "wait.css"), "utf8");
  assert.match(css, /\[data-kind="wait"\] \.under > \* \{ max-width: 36rem; \}/, "the words under the line end before the light on the water (scene.js, freeWater)");
});

test("beginning again: every way of writing goes into the message; none of the page's letters does its own thing there", async (t) => {
  const w = await mindful(t, { search: "?s=LA", sessions: [live("LA", "/work/alpha", { sessionId: SID })], states: { LA: { ...working(), id: SID } } });
  await w.clock(500);
  const again = async () => {
    w.$("log").focus();
    await w.letter("b");
    assert.equal(kind(w), "again");
  };
  for (const key of ["y", "n", "a", "t", "r", "/", "w", "d"]) {
    await again();
    w.$("prompt").value = "";
    assert.equal(await w.press(key), true);
    assert.deepEqual([kind(w), w.$("prompt").value, w.doc.activeElement === w.$("prompt")], [null, key, true], key);
  }
  // A paste, an accent, another way of writing, taking a letter away: the page gives way before the browser does it, and does not stand in for it.
  for (const [key, mods] of [["v", { ctrlKey: true }], ["v", { metaKey: true }], ["Dead", {}], ["Process", {}], ["Backspace", {}]]) {
    await again();
    assert.equal(await w.press(key, mods), false, `${key} is left to the browser`);
    assert.deepEqual([kind(w), w.doc.activeElement === w.$("prompt")], [null, true], key);
  }
  assert.deepEqual(w.changes(), []);
});

test("closing the day: what waits stands first; and a list that has not come, or a server that is gone, is not called nothing", async (t) => {
  const w = await mindful(t, { sessions: [live("LA", "/work/alpha", { phase: "finished", turnOk: true }), live("LB", "/work/beta"), live("LC", "/work/gamma", { phase: "waiting", waiting: 1 })] });
  await w.clock(500);
  w.$("close-day").click();
  assert.deepEqual(w.$("moment").querySelector(".day-list").querySelectorAll("li").map((li) => li.querySelector(".name").textContent), ["gamma", "beta", "alpha"]);
  w.lists.sessions = new Error("down");
  await w.clock(2100);
  await w.clock(2100);
  await w.clock(200);
  assert.match(text(w, "moment-lead"), /^Undivided is not answering, so this is where each thing stood/);
  button(w, "That is all").click();
  await settle();
  assert.match(text(w, "moment-lead"), /whether anything still runs is not known/);
  assert.doesNotMatch(text(w, "moment"), /Nothing is running/);
  const none = await mindful(t, { sessions: new Error("down") });
  await none.clock(500);
  none.$("close-day").click();
  assert.equal(text(none, "moment-say"), "Today is not known yet.");
});

test("closing the day just after the page was opened: where each stands is read again, and what had not come yet comes to the page", async (t) => {
  // The list was read in the moment before the first message arrived: every session in it is new.
  const w = await mindful(t, { sessions: [live("LA", "/work/alpha", { phase: "idle" }), live("LB", "/work/beta", { phase: "idle" })] });
  await w.clock(100);
  const rows = () => w.$("moment").querySelector(".day-list").querySelectorAll("li").map((li) => [li.querySelector(".name").textContent, li.querySelector(".day-stands").textContent]);
  w.lists.sessions = [live("LA", "/work/alpha"), live("LB", "/work/beta", { phase: "waiting", waiting: 1 })];
  w.$("close-day").click();
  await settle();
  await w.clock(50);
  assert.deepEqual(rows(), [["alpha", "It is still working."], ["beta", "It is waiting for your answer."]], "at once, and not with the next reading of the list");

  // Opened before any list has come: not called nothing, and it does not stay so.
  const early = await mindful(t, { sessions: new Error("not yet") });
  early.$("close-day").click();
  assert.equal(text(early, "moment-say"), "Today is not known yet.");
  early.lists.sessions = [live("LA", "/work/alpha")];
  await early.clock(2100);
  await early.clock(100);
  assert.equal(text(early, "moment-say"), "Close the day.");
  assert.equal(early.$("moment").querySelector(".day-list").querySelectorAll("li").length, 1);
  assert.equal(early.doc.activeElement, early.$("moment").querySelector(".day-list").querySelector("input"), "and the cursor is where it would have been");
});

test("closing the day while the past sessions are still being read: today's come under what is there, and a line half written stays", async (t) => {
  let come;
  const slow = new Promise((r) => (come = r));
  const past = Object.assign([pastRow(PAST_GAMMA, "/work/gamma", "one", 1)], { after: slow });
  const w = await mindful(t, { sessions: [live("LA", "/work/alpha")], past });
  await w.clock(100);
  w.$("close-day").click();
  await settle();
  const names = () => w.$("moment").querySelector(".day-list").querySelectorAll("li").map((li) => li.querySelector(".name").textContent);
  assert.deepEqual(names(), ["alpha"]);
  const box = w.doc.activeElement;
  box.value = "half a li";
  box.dispatchEvent({ type: "input", bubbles: true });
  come();
  await settle();
  await w.clock(100);
  assert.deepEqual(names(), ["alpha", "gamma"]);
  assert.deepEqual([w.doc.activeElement === box, box.value], [true, "half a li"]);
  // with nothing open, and the past still to come, it is not known that nothing was worked on
  const quiet = await mindful(t, { sessions: [], past: Object.assign([], { after: new Promise(() => {}) }) });
  await quiet.clock(100);
  quiet.$("close-day").click();
  assert.equal(text(quiet, "moment-say"), "Today is not known yet.");
});

test("leaving: a page after more than a minute, for a session you only read too; and what it says is what is known", async (t) => {
  const w = await mindful(t, { search: `?p=${PAST_GAMMA}`, past: [pastRow(PAST_GAMMA, "/work/alpha", "the weekly view", 1)], states: { [PAST_GAMMA]: { ...ended(1), id: PAST_GAMMA } } });
  await w.clock(500);
  w.$("to-overview").click();
  await w.clock(100);
  assert.deepEqual([kind(w), w.screen()], [null, "overview"], "after a glance it is out at once");
  await w.go(`?p=${PAST_GAMMA}`);
  await w.clock(2 * MIN);
  w.$("to-overview").click();
  assert.equal(kind(w), "leave");
  assert.match(text(w, "moment"), /Leaving alpha\..*This is a past session\. Nothing is running in it\./);
  await w.press("Escape");
  assert.deepEqual([kind(w), w.screen(), w.changes()], [null, "session", []], "Esc stays");
});
