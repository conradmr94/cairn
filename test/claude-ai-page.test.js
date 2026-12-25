// A session on claude.ai, on the page: one word in More until it is connected, the page that is read before that, and what the rest of the page says of
// it while it is. Over a stand-in server; the server's own part is test/claude-ai-server.test.js, and how it is laid out test/layout.test.js.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { mindful, live, request, item, stateOf } from "./mindful-page.js";
import { AGREE, claudeAiWords, consentWords, isMadeUp, linkOf, saidThere } from "../web/kit/claude-ai.js";
import { askWords, stepFate, stepLine, wantsWords } from "../web/kit/plain.js";
import { AGREE as SERVER_AGREE, LOST_WORDS } from "../src/session/claude-ai.js";
import { MADE_UP_LINK } from "../src/adapter/fake.js";
import { projectWords } from "../web/mindfulness/words.js";

const WEB = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "web");
const LINK = "https://claude.ai/code/session_01AbC-d_9";
const URL_ON = "/api/sessions/LA/claude-ai";
const DROPPED = "The connection to claude.ai dropped. Claude Code is trying again.";
const on = (stands = "connected", extra = {}) => ({ claudeAi: { stands, url: LINK, why: null, ...extra } });
const at = (extra = {}) => stateOf("LA", "/work/alpha", { phase: "finished", turnOk: true, items: [item("i1", "prompt", "make tea")], ...extra });
const text = (w, id) => w.page.text(w.$(id));
const kind = (w) => w.doc.body.dataset.moment ?? null;
const visible = (n) => !n.hidden && !n.closest("[hidden]");
const pressed = (w, words, id = "moment") => w.$(id).querySelectorAll("button").find((b) => visible(b) && w.page.text(b) === words) ?? null;
const sent = (w) => w.posts.filter((p) => p.url === URL_ON).map((p) => p.body);
const deferred = () => {
  let done;
  const promise = new Promise((r) => (done = r));
  return { promise, done };
};
/** The page of one session. `look` is what the server says of connecting it, `post` what it says to a press. */
async function page(t, { state = at(), look = { can: true, keys: [], agree: AGREE }, post = () => ({ url: LINK }), row = {}, ...extra } = {}) {
  const w = await mindful(t, { search: "?s=LA", sessions: [live("LA", "/work/alpha", { phase: state.phase, turnOk: true, ...row })], states: { LA: state }, ...extra });
  w.answers.claudeAi = () => (typeof look === "function" ? look() : look);
  w.answers.post = (u, body) => (u === URL_ON ? post(body) : undefined);
  await w.clock(1500);
  return w;
}
/** Where the stand-in for a page has its focus(). */
function focusOf(w) {
  let proto = w.$("moment");
  while (!Object.hasOwn(proto, "focus")) proto = Object.getPrototypeOf(proto);
  return { proto, focus: proto.focus };
}
async function ask(w) {
  if (w.$("tray").hidden) w.$("tray-toggle").click();
  pressed(w, w.state?.stands === "lost" ? "Connect again" : "Continue elsewhere", "tray-claude-ai").click();
  await w.clock(20);
}

test("the server and the page mean the same text, and the page knows a link of the made-up agent and one to anywhere else", () => {
  assert.equal(AGREE, SERVER_AGREE);
  assert.equal(claudeAiWords({ claudeAi: { stands: "lost", url: null, why: null } }).say, LOST_WORDS);
  assert.equal(claudeAiWords({ claudeAi: { stands: "lost", url: null, why: "Another reason." } }).say, "Another reason.");
  assert.deepEqual(claudeAiWords({ claudeAi: null }), { stands: "off", on: false, say: "", link: null });
  assert.ok(isMadeUp(MADE_UP_LINK));
  assert.equal(linkOf(LINK), LINK);
  for (const bad of [null, 7, "", "javascript:alert(1)", "http://claude.ai/code/session_a", "https://claude.ai.evil.test/code/session_a", `${LINK}/../../x`, `${LINK}?a=b`, ` ${LINK}`, `${LINK}\n`, "https://claude.ai/code/session_"]) assert.equal(linkOf(bad), null, String(bad));
});

test("while it is not connected there is one plain word in More, and nothing anywhere else", async (t) => {
  const w = await page(t);
  const says = w.doc.body.querySelectorAll("*").filter((n) => /claude\.ai/i.test(`${n.getAttribute("title") ?? ""} ${n.children.length ? "" : n.textContent}`) && visible(n));
  assert.deepEqual(says.map((n) => n.id || w.page.text(n)), [], "nothing is said of it anywhere");
  assert.equal(w.$("on-claude-ai").hidden, true);
  w.$("tray-toggle").click();
  await w.clock(20);
  assert.equal(visible(w.$("tray-claude-ai")), true);
  const shown = w.$("tray-claude-ai").querySelectorAll("*").filter((n) => visible(n) && !n.children.length).map((n) => w.page.text(n));
  assert.deepEqual(shown, ["Continue elsewhere"]);
  const parts = w.$("tray").children.map((n) => n.id);
  assert.equal(parts.indexOf("tray-claude-ai"), parts.indexOf("tray-parts") + 1, "after the session's controls, before the other sessions");
  assert.deepEqual(sent(w), [], "nothing was asked of the server");
});

test("a past session, a watched one and one that has ended have no word for it", async (t) => {
  const past = await mindful(t, { search: "?p=PAST", states: { PAST: at() } });
  await past.clock(1000);
  past.$("tray-toggle").click();
  await past.clock(20);
  assert.equal(past.$("tray-claude-ai").hidden, true);
  const w = await page(t);
  w.sources.filter((s) => !s.closed).at(-1).emit("end", {});
  await w.clock(200);
  w.$("tray-toggle").click();
  await w.clock(20);
  assert.equal(w.$("tray-claude-ai").hidden, true);
});

test("the page before it says all of it, to the letter, the second time too; an Enter from habit does nothing", async (t) => {
  const w = await page(t);
  for (const time of ["first", "second"]) {
    await ask(w);
    assert.equal(kind(w), "connect");
    assert.equal(text(w, "moment-say"), "Continue alpha on claude.ai?");
    assert.equal(text(w, "moment-lead"), "You can then go on with it in a browser or on your phone. The work stays on this computer.");
    assert.deepEqual(w.$("moment").querySelector(".lines").children.map((p) => p.children.map((n) => n.textContent)), [
      ["What is stored.", "Anthropic stores a copy under your Claude account: this conversation so far, and everything in it while it is connected. That is your messages, the replies, what commands printed and what was read from files, with this folder's path, its git address and its branch."],
      ["What can be done there.", "Anyone signed in to that account can write to Claude here, answer its requests and change how much it asks. They can read any file in this folder, .env files too, your earlier conversations in this project and Claude's notes. You are not told when something is read."],
      ["Stopping.", "Disconnect at any time. The copy stays until you delete it there."],
    ], time);
    assert.equal(text(w, "moment-under"), "Beta. Nothing is sent until you connect.");
    assert.equal(text(w, "moment-press"), "Connect");
    assert.ok(w.doc.activeElement === w.$("moment-say"), "the cursor is on the sentence");
    assert.ok(w.$("moment-press").getAttribute("aria-describedby") === "moment-lines" && w.$("moment-lines").querySelector("p"), "one who goes straight to the press hears what it means");
    await w.press("Enter");
    await w.press("y");
    assert.deepEqual(sent(w), []);
    w.$("moment-press").click();
    await w.clock(480);
    assert.equal(w.$("moment-press").disabled, true, "it takes nothing in its first half second");
    w.$("moment-press").click();
    assert.deepEqual(sent(w), []);
    await w.clock(100);
    assert.equal(w.$("moment-press").disabled, false);
    assert.equal(w.$("moment").querySelectorAll('[role="alert"], input[type="checkbox"]').length, 0);
    await w.press("Escape");
    assert.equal(kind(w), null, "Esc is Not now");
    assert.deepEqual(sent(w), []);
  }
});

test("the press takes nothing before the end of the text has been in sight", async (t) => {
  const w = await page(t);
  const above = w.$("moment").querySelector(".above");
  const box = (bottom) => () => ({ top: 0, left: 0, right: 300, bottom, width: 300, height: bottom });
  above.getBoundingClientRect = box(400);
  w.$("moment").getBoundingClientRect = box(800);
  Object.defineProperties(above, { scrollHeight: { value: 900, configurable: true }, clientHeight: { value: 400, configurable: true } });
  const lines = above.querySelector(".lines");
  lines.getBoundingClientRect = () => box(880 - above.scrollTop)();
  await ask(w);
  await w.clock(2000);
  const below = w.$("moment").querySelector(".below");
  assert.equal(below.hidden, false);
  assert.equal(w.page.text(below), "There is more below");
  assert.equal(w.$("moment-press").disabled, true);
  w.$("moment-press").click();
  assert.deepEqual(sent(w), []);
  for (let i = 0; i < 4 && !below.hidden; i++) {
    below.click();
    above.dispatchEvent({ type: "scroll" });
    if (i === 0) assert.equal(w.$("moment-press").disabled, true, "half way down is not the end");
  }
  assert.equal(w.$("moment-press").disabled, false);
  assert.ok(w.doc.activeElement === w.$("moment-say"), "not on the press");
  above.scrollTop = 0;
  above.dispatchEvent({ type: "scroll" });
  assert.equal(w.$("moment-press").disabled, false, "what was read was read");
  await w.press("Escape");
  assert.ok(!w.$("moment").querySelector(".below"), "another moment has none of it");
});

test("looking, and what cannot be done: the reason, and the way back", async (t) => {
  const wait = deferred();
  const why = "Undivided is open to the network.";
  const w = await page(t, { look: () => wait.promise });
  await ask(w);
  assert.equal(text(w, "moment-say"), "Continue alpha on claude.ai?");
  assert.equal(text(w, "moment-lead"), "Looking at whether this session can be connected.");
  assert.equal(w.$("moment-press").hidden, true);
  assert.equal(w.$("moment-lead").getAttribute("role"), "status", "a screen reader hears what comes of it");
  wait.done({ can: false, why, keys: [], agree: AGREE });
  await w.clock(20);
  assert.equal(text(w, "moment-say"), "This session cannot be connected to claude.ai.");
  assert.equal(text(w, "moment-lead"), why);
  assert.equal(text(w, "moment-press"), "Back to the work");
  w.$("moment-press").click();
  assert.equal(kind(w), null);

  const old = await page(t, { look: { can: true, keys: [], agree: AGREE - 1 } });
  await ask(old);
  assert.equal(text(old, "moment-lead"), "This page is from another version of Undivided. Reload it first.", "an old page does not agree to another text");
  assert.deepEqual(sent(old), []);
});

test("an answer that comes after the page was closed, or for another session, opens nothing", async (t) => {
  const wait = deferred();
  const w = await page(t, { look: () => wait.promise });
  await ask(w);
  await w.press("Escape");
  wait.done({ can: true, keys: [], agree: AGREE });
  await w.clock(50);
  assert.equal(kind(w), null);
});

test("connecting, and there: the link, the way into a project, and disconnecting", async (t) => {
  const wait = deferred();
  const w = await page(t, { post: (body) => (body.on ? wait.promise : { confirmed: true }) });
  await ask(w);
  await w.clock(600);
  w.$("moment-press").click();
  w.$("moment-press").click();
  await w.clock(20);
  assert.deepEqual(sent(w), [{ on: true, agree: AGREE }], "once, with the text that was agreed to");
  assert.equal(text(w, "moment-lead"), "Connecting. Claude Code is asking claude.ai.");
  assert.equal(w.$("moment-press").disabled, true);
  assert.ok(pressed(w, "Stop trying") && !pressed(w, "Not now"));
  await w.send(at(on()));
  const [own, moved] = [focusOf(w), []];
  own.proto.focus = function (options) { moved.push([this.localName, options?.preventScroll === true]); return own.focus.call(this, options); };
  wait.done({ url: LINK });
  await w.clock(200);
  own.proto.focus = own.focus;
  assert.deepEqual(moved.at(-1), ["a", true], "in a low window the sentence over the link stays in sight");
  assert.equal(text(w, "moment-say"), "alpha is on claude.ai.");
  assert.equal(text(w, "moment-lead"), "Open it there, or find it in your list at claude.ai/code or in the Claude app. Keep this computer awake and Undivided running.");
  assert.match(text(w, "moment"), /To take it into a project: ?In the list there, open this session's menu\. Choose Move, then Continue in project\. ?It is there on Pro, Max and Ultra, where Projects have arrived\. On Team and Enterprise it is not: start a project there and describe the work\./);
  const link = w.$("moment").querySelector("a");
  assert.deepEqual([w.page.text(link), link.href, link.getAttribute("target"), link.getAttribute("rel")], ["Open it on claude.ai", LINK, "_blank", "noopener noreferrer"]);
  assert.ok(w.doc.activeElement === link);
  assert.equal(link.getAttribute("aria-describedby"), "moment-say", "that it is connected is said with the link that has the cursor");
  assert.equal(w.$("moment-press").getAttribute("aria-describedby"), null);
  assert.equal(text(w, "moment-press"), "Back to the work");
  await w.send(at(on("reconnecting")));
  await w.clock(200);
  assert.equal(text(w, "moment-lead"), DROPPED);
  assert.equal(w.$("on-claude-ai").hidden, false, "the word in the foot stays");
  pressed(w, "Disconnect").click();
  await w.clock(20);
  assert.deepEqual(sent(w).at(-1), { on: false });
  assert.equal(kind(w), null);
  await w.send(at());
  await w.clock(200);
  assert.equal(w.$("on-claude-ai").hidden, true);
});

test("refused, stopped, and a key that has come into the conversation since", async (t) => {
  const refused = await page(t, { post: () => ({ status: 409, body: { error: "It is not available for this account." } }) });
  await ask(refused);
  await refused.clock(600);
  refused.$("moment-press").click();
  await refused.clock(20);
  assert.equal(text(refused, "moment-say"), "It was not connected.");
  assert.equal(text(refused, "moment-lead"), "It is not available for this account.");
  assert.equal(refused.$("banners").querySelectorAll('[role="alert"]').filter(visible).length, 0, "no alarm");

  const wait = deferred();
  const w = await page(t, { post: (body) => (body.on ? wait.promise : { confirmed: true }) });
  await ask(w);
  await w.clock(600);
  w.$("moment-press").click();
  await w.clock(20);
  await w.press("Escape");
  assert.deepEqual(sent(w).at(-1), { on: false }, "Esc stops it");
  wait.done({ status: 409, body: { error: "You stopped it before it was connected." } });
  await w.clock(20);
  assert.equal(text(w, "moment-lead"), "You stopped it before it was connected.");

  const keyed = await page(t, { post: (body) => (body.keys ? { url: LINK } : { status: 409, body: { error: "This conversation contains a key you saved.", keys: ["Work key"] } }) });
  await ask(keyed);
  await keyed.clock(600);
  keyed.$("moment-press").click();
  await keyed.clock(20);
  assert.equal(keyed.$("moment").querySelector(".lines").children[0].textContent, "A key is in this conversation.It contains the key you saved as Work key. It would be stored too.");
  assert.equal(text(keyed, "moment-press"), "Connect, with the key in it");
  assert.equal(text(keyed, "moment-under"), "A saved key is named above. Beta. Nothing is sent until you connect.");
  assert.equal(keyed.$("moment-under").getAttribute("role"), "status", "a screen reader hears of the key");
  keyed.$("moment-press").click();
  assert.equal(sent(keyed).length, 1, "it is asked anew: the half second counts again");
  await keyed.clock(600);
  keyed.$("moment-press").click();
  await keyed.clock(20);
  assert.deepEqual(sent(keyed).at(-1), { on: true, agree: AGREE, keys: ["Work key"] });
});

test("saved keys are named first; none found is not said, and that they could not be looked for is", () => {
  const first = (look) => consentWords("a", look).lines[0];
  assert.equal(first({ keys: [] }).label, "What is stored.");
  assert.deepEqual(first({ keys: [], unread: true }), { text: "Undivided could not look for saved keys in this conversation." });
  assert.deepEqual(first({ keys: ["A", "B", "C"] }), { label: "Keys are in this conversation.", text: "It contains the keys you saved as A, B and C. They would be stored too." });
  assert.equal(consentWords("a", { keys: ["A", "B"] }).press, "Connect, with the keys in it");
  const beside = consentWords("a", { keysBeside: ["A"] });
  assert.deepEqual(beside.lines[0], { label: "A key can be read there.", text: "An earlier conversation or a long output that Claude Code kept contains the key you saved as A." });
  assert.equal(beside.press, "Connect, with the key in reach");
  const both = consentWords("a", { keys: ["A"], keysBeside: ["B", "C"] });
  assert.deepEqual(both.lines.slice(0, 2).map((l) => l.label), ["A key is in this conversation.", "Keys can be read there."]);
  assert.match(both.under, /^Saved keys are named above\. /);
  assert.equal(both.press, "Connect, with the key in it");
  assert.deepEqual(first({ unreadBeside: true }), { text: "Undivided could not look for saved keys in all that Claude Code kept of this project." });
});

test("a key that lies beside the conversation is agreed to by name", async (t) => {
  const w = await page(t, { look: { can: true, keys: ["A"], keysBeside: ["B"], agree: AGREE } });
  await ask(w);
  await w.clock(600);
  w.$("moment-press").click();
  await w.clock(20);
  assert.deepEqual(sent(w), [{ on: true, agree: AGREE, keys: ["A", "B"] }]);
});

test("the answer to the press and the state come in any order: a connection that is over already is not said to be there", async (t) => {
  const lost = { claudeAi: { stands: "lost", url: LINK, why: null } };
  const press = async (state) => {
    const wait = deferred();
    const w = await page(t, { state, post: () => wait.promise });
    w.$("tray-toggle").click();
    pressed(w, state.claudeAi ? "Connect again" : "Continue elsewhere", "tray-claude-ai").click();
    await w.clock(20);
    await w.clock(600);
    w.$("moment-press").click();
    await w.clock(20);
    assert.equal(sent(w).length, 1);
    return { w, reply: async () => { wait.done({ url: LINK }); await w.clock(200); }, state: async (s) => { await w.send(at(s)); await w.clock(200); } };
  };
  const late = await press(at());
  await late.state(on("connecting", { url: null }));
  await late.state(on());
  await late.state(lost);
  await late.reply();
  assert.equal(text(late.w, "moment-say"), "It is no longer connected to claude.ai.");
  assert.equal(text(late.w, "moment-lead"), LOST_WORDS);

  const again = await press(at({ claudeAi: { ...lost.claudeAi, why: "Another reason." } }));
  await again.reply();
  assert.equal(text(again.w, "moment-say"), "alpha is on claude.ai.", "that it was lost before the press does not count");
  await again.state(on());
  assert.equal(text(again.w, "moment-say"), "alpha is on claude.ai.");
  await again.state(lost);
  assert.equal(kind(again.w), null);

  const off = await press(at());
  await off.state(on());
  await off.state({ claudeAi: null });
  await off.reply();
  assert.equal(kind(off.w), null);
});

test("connected from another window: a page that says it was not connected does not stay", async (t) => {
  for (const [look, post] of [[{ can: false, why: "Because.", keys: [], agree: AGREE }], [undefined, () => ({ status: 409, body: { error: "It is not available for this account." } })]]) {
    const w = await page(t, { ...(look ? { look } : {}), ...(post ? { post } : {}) });
    await ask(w);
    await w.clock(600);
    if (post) w.$("moment-press").click();
    await w.clock(20);
    assert.match(text(w, "moment-say"), /cannot be connected|was not connected/);
    await w.send(at(on()));
    await w.clock(200);
    assert.equal(text(w, "moment-say"), "alpha is on claude.ai.");
  }
});

test("a try that came to nothing after the page was loaded again is said in More, until the next one", async (t) => {
  const w = await page(t, { state: at(on("connecting", { url: null })) });
  w.$("tray-toggle").click();
  await w.send(at({ claudeAi: null, claudeAiRefused: "No answer." }));
  await w.clock(200);
  assert.match(text(w, "tray-claude-ai"), /It was not connected\. No answer\./);
  await ask(w);
  await w.press("Escape");
  assert.doesNotMatch(text(w, "tray-claude-ai"), /not connected/);
  const quiet = await page(t, { state: at({ claudeAi: null, claudeAiRefused: "No answer." }) });
  quiet.$("tray-toggle").click();
  assert.doesNotMatch(text(quiet, "tray-claude-ai"), /not connected/, "an old one is not said to a page that did not see it begin");
});

test("the made-up agent has no link, and neither has an address that is not claude.ai's", async (t) => {
  const made = await page(t, { fakeAgent: true, state: at(on()) });
  made.$("on-claude-ai").click();
  assert.match(text(made, "moment"), /This is a made-up agent, so there is nothing to open\./);
  assert.ok(!made.$("moment").querySelector("a"));
  const odd = await page(t, { state: at(on("connected", { url: "javascript:alert(1)" })) });
  odd.$("on-claude-ai").click();
  assert.match(text(odd, "moment"), /Find it in your list at claude\.ai\/code\./);
  assert.ok(!odd.$("moment").querySelector("a"));
  assert.ok(odd.doc.activeElement === odd.$("moment-say"));
  odd.$("tray-toggle").click();
  assert.equal(odd.$("tray-claude-ai").querySelector("a").hidden, true);
});

test("connected: the foot and More say so, in plain ink; lost: More says why, and asks everything again", async (t) => {
  const w = await page(t, { state: at(on()), post: () => ({ confirmed: true }) });
  const word = w.$("on-claude-ai");
  assert.deepEqual([word.hidden, w.page.text(word), word.getAttribute("aria-label")], [false, "On claude.ai", "On claude.ai. Show the link and disconnect"]);
  w.$("tray-toggle").click();
  await w.clock(20);
  const more = () => w.$("tray-claude-ai").querySelectorAll("p, button, a").filter((n) => visible(n) && (n.localName !== "p" || !n.children.length)).map((n) => w.page.text(n));
  assert.deepEqual(more(), ["Connected to claude.ai.", "Open it there", "Disconnect"]);
  await w.send(at(on("reconnecting")));
  await w.clock(200);
  assert.equal(more()[0], DROPPED);
  pressed(w, "Disconnect", "tray-claude-ai").focus();
  await w.send(at(on("lost", { url: null })));
  await w.clock(200);
  assert.deepEqual(more(), [LOST_WORDS, "Connect again"]);
  assert.ok(w.doc.activeElement === pressed(w, "Connect again", "tray-claude-ai"), "the cursor is not lost with the button");
  assert.equal(word.hidden, true);
  await w.send(at(on("lost", { why: "Another program has taken over this session's connection to claude.ai. The work here goes on." })));
  await w.clock(200);
  assert.match(more()[0], /^Another program/);
  pressed(w, "Connect again", "tray-claude-ai").click();
  await w.clock(20);
  assert.match(text(w, "moment"), /What is stored/);
  assert.equal(w.$("tray-claude-ai").querySelectorAll('[role="alert"], .needs, .tray-note').length, 0);
});

test("disconnecting that fails is said where it was pressed, and can be tried again", async (t) => {
  const w = await page(t, { state: at(on()), post: () => ({ status: 500, body: { error: "It broke." } }) });
  w.$("tray-toggle").click();
  await w.clock(20);
  pressed(w, "Disconnect", "tray-claude-ai").click();
  assert.match(text(w, "tray-claude-ai"), /Disconnecting\./);
  await w.clock(20);
  assert.match(text(w, "tray-claude-ai"), /Connected to claude\.ai\. It broke\./);
  assert.equal(pressed(w, "Disconnect", "tray-claude-ai").disabled, false);
});

test("the conversation: who wrote it, and what was answered there", async (t) => {
  const step = (id, extra) => ({ ...item(id, "step"), label: "Bash npm test", tool: "Bash", input: { command: "npm test" }, ok: true, result: "", ...extra });
  const NO = "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file).";
  const items = [
    item("a", "prompt", "from here"), { ...item("b", "prompt", "from there"), sentFrom: "claude.ai" }, { ...item("c", "prompt", "from another"), sentFrom: "session" },
    step("d", { answeredAt: "claude.ai" }), step("e", { answeredAt: "claude.ai", ok: false, denied: true, result: `${NO} STOP what you are doing.` }),
    step("f", { answeredAt: "claude.ai", ok: false, denied: true, result: `${NO} To tell you how to proceed, the user said:\nuse pnpm` }),
    step("g", { answeredAt: "claude.ai", ok: false, result: "exit code 1" }), step("h", { ok: false, denied: true, result: "Denied by the user." }),
  ];
  const w = await page(t, { state: at({ ...on(), items }) });
  assert.deepEqual(w.$("items").querySelectorAll(".prompt").map((n) => [n.querySelector(".tag").textContent, n.classList.contains("away")]), [["You", false], ["From claude.ai", true], ["From another Claude session", true]]);
  const said = w.$("items").querySelectorAll(".step").map((n) => n.querySelector("summary").children.filter((x) => !x.classList.contains("st")).map((x) => x.textContent));
  assert.deepEqual(said, [["Ran npm test", "Allowed on claude.ai"], ["Refused on claude.ai: running npm test"], ["Refused on claude.ai: running npm test", "use pnpm"], ["Running npm test", "exit code 1", "Allowed on claude.ai"], ["You said no: running npm test"]]);
  assert.equal(w.$("items").querySelector(".step").querySelector("summary").textContent, "Done: Ran npm test Allowed on claude.ai", "read aloud, its parts are words apart");
  assert.equal(w.$("items").querySelectorAll(".step")[3].dataset.status, "failed", "allowed there and then failed is a failure");
});

test("the words for a step and for a file that would be sent there", () => {
  const failed = { label: "Bash x", ok: false, answeredAt: "claude.ai", result: "exit 1" };
  assert.equal(stepFate(failed), null);
  assert.equal(stepLine({ label: "Edit a.js", ok: false, answeredAt: "claude.ai" }, "denied"), "Refused on claude.ai: changing a.js");
  assert.equal(saidThere("no, thank you"), "no, thank you");
  const words = askWords({ tool: "SendUserFile", input: { files: ["/w/a/notes.txt"], status: "normal" } }, "/w/a");
  assert.equal(words.head, "The agent wants to send notes.txt to claude.ai.");
  assert.deepEqual([words.place, words.note, words.rest], ["notes.txt", "Nothing has been sent yet.", [["status", "normal"]]]);
  assert.match(askWords({ tool: "SendUserFile", input: { files: ["/etc/a", "/etc/b"] } }, "/w/a").head, /send 2 files to claude\.ai/);
  assert.match(JSON.stringify(askWords({ tool: "SendUserFile", input: { files: ["/etc/a", "/etc/b"] } }, "/w/a").rest), /\/etc\/a.*\/etc\/b/, "each is named");
  assert.equal(askWords({ tool: "SendUserFile", input: { files: 7 } }).head, "The agent wants to use SendUserFile.");
  assert.equal(wantsWords("SendUserFile notes.txt"), "wants to send a file to claude.ai");
});

test("a request that was answered there, and a press from here that came too late: said, with no alarm, and nothing is sent again", async (t) => {
  const waiting = at({ ...on(), phase: "waiting", turnOk: null, requests: [request()] });
  const working = at({ ...on(), phase: "working", turnOk: null });
  const w = await page(t, { state: waiting });
  await w.send(working);
  await w.clock(200);
  assert.equal(text(w, "request-hint"), "That request is closed. It was answered on claude.ai, or is not asked any more.");

  const late = await page(t, { state: waiting });
  late.answers.post = () => ({ status: 404, body: { error: "no such request" } });
  await late.clock(2500);
  const why = late.$("request").querySelector(".ask-why");
  why.value = "use pnpm";
  why.dispatchEvent({ type: "input", bubbles: true });
  late.$("request").querySelectorAll("button").find((b) => b.textContent.startsWith("Deny")).click();
  await late.clock(20);
  assert.equal(late.$("request").querySelector(".ask-said").textContent, "This was already answered.");
  await late.send(working);
  await late.clock(200);
  assert.equal(text(late, "request-hint"), "This was already answered.");
  assert.equal(late.$("prompt").value, "use pnpm", "what was written with it is not lost, and not sent");
  assert.equal(late.posts.length, 1);
  assert.equal(late.$("banners").querySelectorAll('[role="alert"]').filter(visible).length, 0);
});

test("the quiet view, the way out, the end of the day and the other sessions say so in a sentence", async (t) => {
  const busy = at({ ...on(), phase: "working", turnOk: null, turnStartedAt: new Date(Date.UTC(2026, 10, 30, 11, 50)).toISOString() });
  const row = { phase: "working", claudeAi: "connected", now: "Bash npm test" };
  const w = await page(t, { state: busy, row });
  await w.letter("w", {}, w.$("log"));
  assert.equal(text(w, "moment-under"), "You can look away. The work comes back here when it needs you, or when it is done. It can also be answered on claude.ai.");
  await w.press("Escape");
  await w.clock(61_000);
  await w.letter("s", {}, w.$("log"));
  assert.equal(kind(w), "leave");
  assert.match(text(w, "moment-lead"), /goes on without you\. It is on claude\.ai, and you can go on there\.$/);
  await w.send({ ...busy, ...on("reconnecting") });
  await w.clock(200);
  assert.ok(!/claude\.ai/.test(text(w, "moment-lead")), "not while the connection is down");
  await w.press("Escape");
  w.$("tray-toggle").click();
  await w.clock(20);
  assert.match(text(w, "here-sessions"), /working ?on claude\.ai too/);
  await w.go("");
  await w.clock(500);
  const about = w.project("/work/alpha").querySelector(".about");
  assert.equal(about.textContent, "Running npm test, on claude.ai too");
  assert.equal(about.querySelector(".of").textContent, ", on claude.ai too");
  assert.ok(!/claude\.ai/.test(text(w, "ov-title")), "not in the headline");
  w.$("close-day").click();
  await w.clock(50);
  w.$("moment-press").click();
  await w.clock(50);
  assert.match(text(w, "moment-lead"), /alpha is still at work, and goes on without you\.\s*alpha is still on claude\.ai\.$/);
});

test("of a project with several sessions it is said of the one that is spoken of, or of another one", () => {
  const at = (id, stands) => ({ live: true, ended: false, liveId: id, stands, updatedAt: 1 });
  const say = (a, b) => projectWords({ cwd: "/w", name: "w", sessions: [at("A", "working"), at("B", "finished")] }, new Map([["A", { id: "A", ...a }], ["B", { id: "B", ...b }]]), 2).there;
  assert.equal(say({}, {}), undefined);
  assert.equal(say({ claudeAi: "connected" }, {}), ", on claude.ai too");
  assert.equal(say({}, { claudeAi: "connected" }), ", another session on claude.ai");
});

test("the list of projects says it before your own line, which can be cut, and the project's page beside the session", async (t) => {
  const w = await mindful(t, {
    sessions: [live("LA", "/work/alpha", { phase: "finished", turnOk: true, claudeAi: "connected" }), live("LB", "/work/alpha", { phase: "finished", turnOk: true })],
    lines: { projects: { "/work/alpha": { next: { text: "a line that is longer than its row", at: 1 } } }, sessions: {} },
  });
  await w.clock(2500);
  const about = w.project("/work/alpha").querySelector(".about");
  assert.match(w.page.text(about), /^On claude\.ai too\. Next time: a line that is longer than its row$/);
  assert.match(about.title, /on claude\.ai/, "and the row's title, for one who points at it");
  w.project("/work/alpha").querySelector("a.go").click();
  await w.clock(1000);
  const metas = w.$("projpane").querySelectorAll(".proj-meta").map((n) => w.page.text(n));
  assert.deepEqual(metas.filter((m) => /on claude\.ai too/.test(m)).length, 1, metas.join(" | "));
  assert.equal(metas.length, 2);
});

test("nothing of it is warm, stored or told to a screen reader as an alarm, and nothing connects but the press on the page before it", () => {
  const src = (f) => fs.readFileSync(path.join(WEB, f), "utf8");
  const connect = src("mindfulness/connect.js");
  assert.doesNotMatch(connect, /localStorage|sessionStorage|keptChoice|"alert"|needs|ink-wait/);
  assert.equal(connect.match(/claudeAi\.connect\(/g).length, 1);
  const css = fs.readdirSync(path.join(WEB, "mindfulness")).filter((f) => f.endsWith(".css")).map((f) => src(`mindfulness/${f}`)).join("\n");
  assert.doesNotMatch(css, /claude-ai/, "it has no look of its own");
  assert.match(css, /\.moment button:disabled \{ opacity: 1;/, "a shut press is read before it can be pressed: it is not dimmed");
  const others = fs.readdirSync(WEB, { recursive: true }).filter((f) => f.endsWith(".js") && !f.endsWith("connect.js") && f !== "store.js");
  for (const f of others) assert.doesNotMatch(src(f), /claudeAi\.connect\(/, f);
});
