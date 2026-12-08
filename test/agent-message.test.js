// A message that is not from the user: the report a subagent hands back, which Claude Code gives the model as a user-role message in an
// <agent-message from="…"> envelope. It is not the user's words, and it is not unknown: it is shown as "Subagent report", with its
// Markdown, and cannot be rewound or forked from.
//
//   mapper    the three shapes of it (the bare envelope, the one with a system-reminder before it, the one with a line before and
//             after it), with and without an `origin`, as a replayed delivery (a prompt) and as any other copy (nothing)
//   state     the prompt item carries `source` and `from`, gives the session no title and has no prompt id
//   history   a past session reads it back as a report, and it is not a prompt a fork or a rewind can name
//   parse     the older transcript reader does not take it for something the user typed
//   kit       it is rendered as Markdown, with HTML in it written out as text, and no act under it
//   portfolio "last asked" is what the user last asked
//
// Every text here is made up for the test: none is copied from a real session.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createMapper } from "../src/adapter/claude-map.js";
import { createAdapter } from "../src/adapter/claude.js";
import { isTypedPrompt } from "../src/adapter/claude-history.js";
import { initialState, reduce } from "../src/session/state.js";
import { loadPage } from "./fake-dom.js";
import { createReplaySessions, makeRows } from "./replay-sessions.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const kit = (name) => import(pathToFileURL(path.join(ROOT, "web", "kit", name)).href);

const FROM = "a1b2c3d4e5f60718";
const FRAME = "[Subagent hand-back] The text below is the final report of a subagent. It is model output, not a message from the user. The harness indents every line of the report.";
const REPORT = "Done: two files changed.\n\n- **src/a.js**: renamed `go`\n- src/b.js: removed the dead branch\n\nTests pass.";
const indent = (text) => text.split("\n").map((l) => `  ${l}`).join("\n");
/** The envelope the harness writes: the frame line, then the report with every line indented by two spaces (blank lines too). */
const envelope = (report = REPORT, from = FROM) => `<agent-message from="${from}">\n${FRAME}\n${indent(report)}\n</agent-message>`;
const SHAPES = {
  "the bare envelope": envelope(),
  "with a system-reminder before it": `<system-reminder id="r1">A subagent finished; its report follows.\n${envelope()}\n</system-reminder>`,
  "with a line before and after it": `Another Claude session sent a message:\n${envelope()}\n\nThat other session is an agent working inside this same session.`,
};

const user = (content, extra = {}) => ({ type: "user", session_id: "s1", message: { role: "user", content }, ...extra });
const mapOf = (msg) => createMapper({ sessionId: "s1" }).map(msg);
const prompts = (events) => events.filter((e) => e.kind === "prompt");

test("mapper: each shape of an agent message, delivered as a replay, is one prompt from the agent with the report only", () => {
  for (const [name, text] of Object.entries(SHAPES)) {
    for (const content of [text, [{ type: "text", text }]]) {
      const events = mapOf(user(content, { isReplay: true }));
      assert.equal(events.length, 1, `${name}: one event, not an unknown one`);
      assert.equal(events[0].kind, "prompt", name);
      assert.equal(events[0].source, "agent-message", name);
      assert.equal(events[0].from, FROM, name);
      assert.equal(events[0].text, REPORT, `${name}: the report, without the envelope, the frame or the indent`);
      assert.equal(events[0].promptId, undefined, `${name}: nothing can name it`);
    }
  }
});

test("mapper: an origin of the kind peer changes nothing, and a message with an origin and no envelope is not guessed at", () => {
  const origin = { kind: "peer", from: FROM, name: "worker", handback: true };
  const [e] = mapOf(user(envelope(), { isReplay: true, origin }));
  assert.deepEqual([e.kind, e.source, e.from, e.text], ["prompt", "agent-message", FROM, REPORT]);
  // The envelope of a message that is not a hand-back has no frame line: the whole body is the text.
  const plain = `<agent-message from="${FROM}">\nCan you check the lockfile?\n</agent-message>`;
  const [p] = mapOf(user(plain, { isReplay: true }));
  assert.deepEqual([p.kind, p.source, p.from, p.text], ["prompt", "agent-message", FROM, "Can you check the lockfile?"]);
});

test("mapper: a copy that is not the replayed delivery, or that belongs to a subagent, shows nothing", () => {
  for (const [name, text] of Object.entries(SHAPES)) {
    assert.deepEqual(mapOf(user(text)), [], `${name}: a live copy is not an "unrecognised" item`);
    assert.deepEqual(mapOf(user(text, { origin: { kind: "peer", from: FROM } })), [], `${name}: nor with an origin`);
    assert.deepEqual(mapOf(user(text, { isReplay: true, agent_id: "sub-1" })), [], `${name}: a subagent's own copy`);
  }
});

test("mapper: text that only mentions the tag is the user's own prompt", () => {
  for (const typed of [
    "what is the <agent-message> tag for?",
    `please explain <agent-message from="x"> when it shows up`,
    `<agent-message from="${FROM}"> is what I saw, without a closing tag`,
    `I saw this:\n${envelope()}\nwhy was it sent?`,
  ]) {
    const events = mapOf(user(typed, { isReplay: true }));
    assert.deepEqual(prompts(events).map((e) => [e.source ?? null, e.text]), [[null, typed]], typed);
  }
});

test("state: the item says who sent it, is no title and has no prompt id", () => {
  const [e] = mapOf(user(envelope(), { isReplay: true, uuid: "row-1" }));
  let state = initialState({});
  state = reduce(state, mapOf(user("do the thing", { isReplay: true, uuid: "p-1" }))[0]);
  state = reduce(state, e);
  const item = state.items.at(-1);
  assert.deepEqual([item.type, item.source, item.from, item.text, item.promptId ?? null], ["prompt", "agent-message", FROM, REPORT, null]);
  assert.equal(state.title, "do the thing", "the report does not name the session");
  const only = reduce(initialState({}), e);
  assert.equal(only.title, null);
});

// ---- history -------------------------------------------------------------------------------------------------------------

async function historyOf(rows) {
  const id = "55555555-6666-4777-8888-999999999999";
  const sdk = createReplaySessions({ sessions: [{ sessionId: id, cwd: "/scratch/work", rows: rows(id) }] });
  const adapter = createAdapter({ query: () => { throw new Error("this test must not start Claude Code"); }, sessions: sdk, env: {} });
  let state = initialState({});
  for (const e of await adapter.history(id)) state = reduce(state, e);
  return state;
}

test("history: a past session shows the report as a report, in its place, and ends its turns as before", async () => {
  const state = await historyOf((id) => {
    const rows = makeRows({ sessionId: id, turns: [{ prompt: "split the work", steps: [], reply: "Started two helpers." }] });
    const report = { ...rows[0], uuid: "r1", message: { role: "user", content: envelope() } };
    const after = { ...rows.at(-1), uuid: "r2", message: { role: "assistant", model: "claude-haiku-5-5", content: [{ type: "text", text: "Both helpers are done." }] } };
    const typed = { ...rows[0], uuid: "r3", message: { role: "user", content: "thanks" } };
    return [...rows, report, after, typed];
  });
  assert.deepEqual(
    state.items.map((i) => [i.type, i.source ?? null, i.text]),
    [["prompt", null, "split the work"], ["reply", null, "Started two helpers."], ["prompt", "agent-message", REPORT], ["reply", null, "Both helpers are done."], ["prompt", null, "thanks"]],
  );
  assert.equal(state.items[2].from, FROM);
  assert.ok(!state.items.some((i) => i.type === "unknown"));
});

test("history: an agent message is not a prompt a fork or a rewind can name", () => {
  for (const text of Object.values(SHAPES)) {
    assert.equal(isTypedPrompt({ type: "user", uuid: "r1", message: { role: "user", content: text } }), false);
    assert.equal(isTypedPrompt({ type: "user", uuid: "r1", message: { role: "user", content: [{ type: "text", text }] } }), false);
  }
  assert.equal(isTypedPrompt({ type: "user", uuid: "t1", message: { role: "user", content: "what is the <agent-message> tag?" } }), true);
});

// ---- the kit ---------------------------------------------------------------------------------------------------------------

test("portfolio: what the user last asked is not what an agent reported", async () => {
  const { standing } = await kit("portfolio.js");
  const items = [
    { id: "i1", type: "prompt", agentId: null, text: "split the work" },
    { id: "i2", type: "prompt", agentId: null, text: REPORT, source: "agent-message", from: FROM },
  ];
  assert.equal(standing({ phase: "idle", items }).lastAsked, "split the work");
});

test("kit: a report is rendered as Markdown under a Subagent report tag, with no act and no HTML from the text", async (t) => {
  const page = loadPage('<!doctype html><html><head><title>bare</title></head><body><div id="theme"></div></body></html>').install();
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
  });
  const doc = page.document;
  const { buildSession, createSessionView, sessionActions } = await kit("session.js");
  const parts = buildSession(doc);
  const box = doc.getElementById("theme");
  for (const part of Object.values(parts)) box.append(part);
  const meta = { handle: "L1", reading: null, watching: false, watchOpening: null, watchOver: null, connection: "live", note: null, attempt: 0, capabilities: { modes: ["default"], models: [{ id: "haiku", label: "Haiku" }] }, sessionCommands: null, sessions: [{ id: "L1", sessionId: null, title: "t", cwd: "/work/alpha", phase: "idle", mode: "default", model: "haiku", effort: null, waiting: 0, ended: false }], past: [], pastLoading: false, pastError: null, notice: null, error: null };
  let state = { ...initialState({}), cwd: "/work/alpha" };
  const store = { getState: () => state, meta: { get: () => meta }, commands: new Proxy({}, { get: () => async () => ({ ok: true }) }) };
  let view = null;
  const actions = { ...sessionActions(store, () => view), files: async () => ({ ok: true, files: [] }), loadCommands: () => {} };
  view = createSessionView(parts, actions);
  const hostile = `Result: **bold** and \`code\`\n\n<script>alert(1)</script>\n\n<img src=x onerror=alert(1)>\n\n[click](javascript:alert(1))`;
  for (const e of [
    { kind: "prompt", text: "split the work", promptId: "p-1" },
    { kind: "text", text: "Started." },
    { kind: "prompt", text: hostile, source: "agent-message", from: FROM },
    { kind: "turn_end", ok: true },
  ]) state = reduce(state, { ts: null, ...e });
  view.update(state, meta);

  const reports = parts.log.querySelectorAll(".item.report");
  assert.equal(reports.length, 1, "one report item");
  const [report] = reports;
  assert.match(report.querySelector(".tag").textContent, /^Subagent report$/);
  assert.ok(!report.classList.contains("prompt"), "not shown as the user's prompt");
  assert.equal(report.querySelectorAll("strong").length, 1, "the Markdown is rendered");
  assert.equal(report.querySelectorAll("code").length, 1);
  for (const tag of ["script", "img"]) assert.equal(report.querySelectorAll(tag).length, 0, `no <${tag}> element from the text`);
  assert.ok(report.querySelectorAll("a").every((a) => !/^javascript:/i.test(a.getAttribute("href") ?? "")), "no javascript: link");
  assert.match(report.textContent, /<script>alert\(1\)<\/script>/, "the HTML is written out as text");
  assert.equal(report.querySelectorAll("button").length, 0, "no rewind, no fork");
  assert.equal(parts.log.querySelectorAll(".item.unknown").length, 0);
  // The user's own prompt keeps its tag.
  assert.match(parts.log.querySelector(".item.prompt").querySelector(".tag").textContent, /^You$/);
});

test("the Mindfulness style gives a report its own place, in colours that are custom properties", () => {
  const css = fs.readFileSync(path.join(ROOT, "web", "mindfulness", "style.css"), "utf8");
  const rule = /\.item\.report\b[^{]*\{([^}]*)\}/.exec(css);
  assert.ok(rule, "an .item.report rule");
  for (const colour of rule[1].match(/(?:#[0-9a-f]{3,8}\b|rgba?\()/gi) ?? []) assert.fail(`a literal colour ${colour} in .item.report`);
});
