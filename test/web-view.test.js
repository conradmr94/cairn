// The request panel's logic (E4): what can be pressed, which keys apply to which request, what answer a
// click builds. All of it is in pure functions (web/plain/request.js), so it is tested without a page.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  KEY_WINDOW_MS,
  requestKind,
  keyCommand,
  mayTakeFocus,
  emptyPick,
  applyPick,
  pickAnswer,
  unanswered,
  questionAnswer,
  suggestionChoices,
  suggestionAnswer,
  allowAnswer,
  denyAnswer,
  planText,
  planAnswer,
  planChangesLabel,
  keyHelp,
  TO_REQUEST_CHORD,
} from "../web/plain/request.js";
import {
  IMAGE_TYPES, MAX_IMAGES, MAX_IMAGE_BASE64, MAX_TOTAL_IMAGE_BASE64, base64Size, typeWords, sizeWords, chipWords, checkAttach, attachAll, imagesWords,
  composerTrigger, closedPicker, pickerUpdate, pickerDismiss, moveIndex, commandChoices, commandList, insertPick, pickerWords,
  boxKeyAction, escapeAction, createLookup, createAttachments, sendable, pastedImages,
} from "../web/plain/composer.js";
import * as serverImages from "../src/adapter/images.js";
import {
  agoWords, folderName, resumeCheck, sessionRows, groupRows, filterRows, latestInFolder, closeCheck, rowWhen, listKey, screenKey, promptState, pageOf, NO_FOLDER,
} from "../web/plain/sessions.js";
import { agentList, outNow, outWords, agentsHeading } from "../web/plain/agents.js";
import * as S from "../web/plain/status.js";
import { splitActions } from "../web/plain/layout.js";
import { modelName, resolveModelId } from "../web/plain/format.js";
import { createMapper } from "../src/adapter/claude-map.js";
import { createAdapter as createClaude } from "../src/adapter/claude.js";
import { parseStream } from "../src/adapter/replay-query.js";
import { initialState, reduce } from "../src/session/state.js";
import { createReplaySessions, readRows } from "./replay-sessions.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PLAIN = path.join(ROOT, "web", "plain");

// ---- requests as the state carries them (the shapes of src/session/state.js's Request) ---------------

const toolRequest = (extra = {}) => ({
  requestId: "r1", type: "tool", tool: "Bash", input: { command: "touch x" }, title: null, description: null,
  suggestions: [], questions: null, plan: null, agentId: null, ts: null, ...extra,
});
const QUESTIONS = [
  { question: "Which fruit do you prefer?", header: "Fruit", options: [{ label: "Apple", description: "A crisp apple" }, { label: "Pear", description: "A soft pear" }], multiSelect: false },
  { question: "Which toppings do you want?", header: "Toppings", options: [{ label: "Cream", description: "" }, { label: "Nuts", description: "" }, { label: "Honey", description: "" }], multiSelect: true },
];
const questionRequest = (questions = QUESTIONS) => toolRequest({ type: "question", tool: "AskUserQuestion", questions, input: { questions } });
const planRequest = (plan = "# Plan\n1. do it") => toolRequest({ type: "plan", tool: "ExitPlanMode", plan, input: { plan } });
const SUGGESTIONS = [
  { kind: "rule", label: 'Always allow the command "touch x"', destination: "localSettings", where: "this project, only for you (.claude/settings.local.json)" },
  { kind: "rule", label: 'Always allow commands starting with "touch"', destination: "userSettings", where: "all your projects (your user settings)" },
  { kind: "directory", label: "Allow access to the folder /p", destination: "session", where: "this session only" },
];

const key = (k, extra = {}) => ({ key: k, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, repeat: false, isComposing: false, ...extra });
const idle = { sinceBoxKeyMs: Infinity };

// ---- which request is which ---------------------------------------------------------------------------

test("a request is a tool, a question, a plan, or something this client does not know", () => {
  assert.equal(requestKind(toolRequest()), "tool");
  assert.equal(requestKind(questionRequest()), "question");
  assert.equal(requestKind(planRequest()), "plan");
  assert.equal(requestKind(toolRequest({ type: "something-new" })), "other");
  assert.equal(requestKind(null), null);
});

// ---- keys ----------------------------------------------------------------------------------------------

test("y and n answer a plain tool request, and nothing else", () => {
  const ctx = { request: toolRequest(), inField: false, ...idle };
  assert.equal(keyCommand(key("y"), ctx), "allow");
  assert.equal(keyCommand(key("n"), ctx), "deny");
  assert.equal(keyCommand(key("Y"), ctx), "allow", "caps lock");
  for (const k of ["Enter", " ", "a", "1", "Tab", "Escape", "ArrowDown"]) assert.equal(keyCommand(key(k), ctx), null, `${k} never answers`);
});

test("y and n never answer a question, a plan or a request of a kind this client does not know", () => {
  for (const request of [questionRequest(), planRequest(), toolRequest({ type: "something-new" })]) {
    for (const k of ["y", "n", "Y", "N", "Enter"]) assert.equal(keyCommand(key(k), { request, inField: false, inSession: true, ...idle }), null, `${request.type} ${k}`);
  }
});

test("y never picks a suggestion: a request with suggestions answers 'allow' and nothing more", () => {
  const request = toolRequest({ suggestions: SUGGESTIONS });
  assert.equal(keyCommand(key("y"), { request, inField: false, ...idle }), "allow");
  // The key's result is a word; the answer built for it carries no choice.
  assert.deepEqual(allowAnswer(), { allow: true });
  assert.deepEqual(denyAnswer(), { allow: false });
});

test("a key typed in a field, with a modifier, held down or part of a composition never answers", () => {
  const request = toolRequest();
  assert.equal(keyCommand(key("y"), { request, inField: true, ...idle }), null);
  for (const m of ["ctrlKey", "metaKey", "altKey", "shiftKey"]) assert.equal(keyCommand(key("y", { [m]: true }), { request, inField: false, ...idle }), null, m);
  assert.equal(keyCommand(key("y", { repeat: true }), { request, inField: false, ...idle }), null);
  assert.equal(keyCommand(key("y", { isComposing: true }), { request, inField: false, ...idle }), null);
  assert.equal(keyCommand(key("y"), { request: null, inField: false, ...idle }), null, "nothing is waiting");
});

test("no y or n answers within two seconds of a key pressed in the message box", () => {
  assert.equal(KEY_WINDOW_MS, 2000);
  const request = toolRequest();
  for (const ms of [0, 1, 500, 1999]) {
    assert.equal(keyCommand(key("y"), { request, inField: false, sinceBoxKeyMs: ms }), null, `${ms} ms`);
    assert.equal(keyCommand(key("n"), { request, inField: false, sinceBoxKeyMs: ms }), null, `${ms} ms`);
  }
  assert.equal(keyCommand(key("y"), { request, inField: false, sinceBoxKeyMs: 2000 }), "allow");
  assert.equal(keyCommand(key("n"), { request, inField: false, sinceBoxKeyMs: Infinity }), "deny");
});

test("r goes to the request that is waiting, / to the message box; neither answers", () => {
  const ctx = (request) => ({ request, inField: false, inSession: true, ...idle });
  assert.equal(keyCommand(key("r"), ctx(toolRequest())), "to-request");
  assert.equal(keyCommand(key("r"), ctx(questionRequest())), "to-request");
  assert.equal(keyCommand(key("r"), ctx(null)), null, "no request, nothing to go to");
  assert.equal(keyCommand(key("/"), ctx(planRequest())), "to-prompt");
  assert.equal(keyCommand(key("/"), { request: null, inField: false, inSession: false, ...idle }), null, "no session open");
  assert.equal(keyCommand(key("r"), { request: toolRequest(), inField: true, inSession: true, ...idle }), null, "typing an r is typing");
});

test("the help text names the keys that work for each kind of request, and only those", () => {
  assert.match(keyHelp(toolRequest()), /\by\b/);
  assert.match(keyHelp(toolRequest()), /\bn\b/);
  assert.doesNotMatch(keyHelp(questionRequest()), /\by\b.*allow|press y/i);
  assert.doesNotMatch(keyHelp(planRequest()), /press y|\by\b to/i);
  for (const r of [toolRequest(), questionRequest(), planRequest(), toolRequest({ type: "x" })]) assert.match(keyHelp(r), /Tab/);
});

// ---- focus ---------------------------------------------------------------------------------------------

test("a request never takes focus from the message box, however long ago the last key was", () => {
  assert.equal(mayTakeFocus({ boxFocused: false }), true, "focus was somewhere else");
  // The box is focused: nothing about it (empty, idle for a minute, never typed in) changes that.
  for (const extra of [{}, { boxHasText: false, sinceBoxKeyMs: Infinity }, { boxHasText: false, sinceBoxKeyMs: 2000 }, { boxHasText: false, sinceBoxKeyMs: 60_000 }, { boxHasText: true, sinceBoxKeyMs: 0 }, { boxHasText: true, sinceBoxKeyMs: Infinity }]) {
    assert.equal(mayTakeFocus({ boxFocused: true, ...extra }), false, JSON.stringify(extra));
  }
});

test("from inside the message box one chord goes to the request, and only while one is waiting", () => {
  assert.equal(TO_REQUEST_CHORD, "Ctrl+.");
  const chord = key(".", { ctrlKey: true });
  assert.equal(keyCommand(chord, { request: toolRequest(), inField: true, inSession: true, ...idle }), "to-request", "from the message box");
  assert.equal(keyCommand(chord, { request: toolRequest(), inField: false, inSession: true, ...idle }), "to-request", "and from anywhere else");
  for (const r of [questionRequest(), planRequest(), toolRequest({ type: "x" })]) assert.equal(keyCommand(chord, { request: r, inField: true, inSession: true, ...idle }), "to-request");
  assert.equal(keyCommand(chord, { request: null, inField: true, inSession: true, ...idle }), null, "nothing waiting: the browser keeps its key");
  assert.equal(keyCommand(chord, { request: toolRequest(), inField: true, inSession: false, ...idle }), null, "a past session has no request to go to");
  for (const m of ["metaKey", "altKey", "shiftKey"]) assert.equal(keyCommand(key(".", { ctrlKey: true, [m]: true }), { request: toolRequest(), inField: true, inSession: true, ...idle }), null, m);
  assert.equal(keyCommand(key(".", { ctrlKey: true, repeat: true }), { request: toolRequest(), inField: true, inSession: true, ...idle }), null);
  assert.equal(keyCommand(key(".", { ctrlKey: true, isComposing: true }), { request: toolRequest(), inField: true, inSession: true, ...idle }), null);
  assert.equal(keyCommand(key("."), { request: toolRequest(), inField: true, inSession: true, ...idle }), null, "a plain full stop is typing");
  // It goes to the request; it never answers it.
  assert.notEqual(keyCommand(chord, { request: toolRequest(), inField: true, inSession: true, ...idle }), "allow");
});

test("y and n still wait two seconds after a key in the box; the chord needs no wait because it answers nothing", () => {
  const request = toolRequest();
  assert.equal(keyCommand(key("y"), { request, inField: false, inSession: true, sinceBoxKeyMs: 1999 }), null);
  assert.equal(keyCommand(key("y"), { request, inField: false, inSession: true, sinceBoxKeyMs: 2000 }), "allow");
  assert.equal(keyCommand(key("."  , { ctrlKey: true }), { request, inField: true, inSession: true, sinceBoxKeyMs: 0 }), "to-request");
});

test("every kind of help says how to reach the request from the message box", () => {
  for (const r of [toolRequest(), questionRequest(), planRequest(), toolRequest({ type: "x" })]) {
    assert.match(keyHelp(r), /Ctrl\+\./);
    assert.match(keyHelp(r), /Tab/);
  }
});

// ---- a question ----------------------------------------------------------------------------------------

test("a question is complete only when every question has an answer", () => {
  let picks = QUESTIONS.map(emptyPick);
  assert.deepEqual(unanswered(QUESTIONS, picks), [0, 1]);
  assert.equal(questionAnswer(questionRequest(), picks), null, "nothing can be sent");

  picks[0] = applyPick(QUESTIONS[0], picks[0], { option: "Pear", on: true });
  assert.deepEqual(unanswered(QUESTIONS, picks), [1]);
  assert.equal(questionAnswer(questionRequest(), picks), null, "one of two is not enough");

  picks[1] = applyPick(QUESTIONS[1], picks[1], { option: "Nuts", on: true });
  assert.deepEqual(unanswered(QUESTIONS, picks), []);
  assert.deepEqual(questionAnswer(questionRequest(), picks), {
    allow: true,
    answers: { "Which fruit do you prefer?": "Pear", "Which toppings do you want?": ["Nuts"] },
  });
});

test("a single-choice question takes one option or free text, never both; a multi-select takes several and free text too", () => {
  const [single, multi] = QUESTIONS;
  let p = applyPick(single, emptyPick(), { option: "Apple", on: true });
  assert.deepEqual(p, { selected: ["Apple"], other: "" });
  p = applyPick(single, p, { option: "Pear", on: true });
  assert.deepEqual(p, { selected: ["Pear"], other: "" }, "a second pick replaces the first");
  p = applyPick(single, p, { other: "a mango" });
  assert.deepEqual(p, { selected: [], other: "a mango" }, "typing clears the option");
  assert.equal(pickAnswer(single, p), "a mango");
  p = applyPick(single, p, { option: "Apple", on: true });
  assert.deepEqual(p, { selected: ["Apple"], other: "" }, "choosing an option clears the typed text");
  assert.equal(pickAnswer(single, applyPick(single, emptyPick(), { other: "   " })), null, "spaces are not an answer");

  let m = applyPick(multi, emptyPick(), { option: "Honey", on: true });
  m = applyPick(multi, m, { option: "Cream", on: true });
  assert.deepEqual(m.selected, ["Cream", "Honey"], "in the order they were offered");
  m = applyPick(multi, m, { other: "  sprinkles " });
  assert.deepEqual(pickAnswer(multi, m), ["Cream", "Honey", "sprinkles"]);
  m = applyPick(multi, m, { option: "Cream", on: false });
  assert.deepEqual(pickAnswer(multi, m), ["Honey", "sprinkles"]);
  assert.equal(pickAnswer(multi, applyPick(multi, emptyPick(), { other: "" })), null);

  assert.deepEqual(applyPick(single, emptyPick(), { option: "Banana", on: true }), emptyPick(), "an option that was not offered changes nothing");
});

test("a single answer for a multi-select is still a list, and a question with no questions cannot be answered", () => {
  const [, multi] = QUESTIONS;
  assert.deepEqual(pickAnswer(multi, applyPick(multi, emptyPick(), { option: "Nuts", on: true })), ["Nuts"]);
  assert.equal(questionAnswer(questionRequest([]), []), null);
  assert.equal(questionAnswer(toolRequest(), []), null, "not a question at all");
});

// ---- a tool request with suggestions -------------------------------------------------------------------

test("a suggestion's button says where it is saved first, and a very long label cannot push that out of view (it is never cut)", () => {
  const long = "Always allow the command " + `"${"x".repeat(900)}"`;
  const request = toolRequest({ suggestions: [{ ...SUGGESTIONS[0], label: long }, { ...SUGGESTIONS[1], label: long }] });
  const [a, b] = suggestionChoices(request);
  assert.match(a.text, /^this project, only for you \(\.claude\/settings\.local\.json\): Always allow/, "where first, then what");
  assert.match(b.text, /^ALL YOUR PROJECTS: all your projects \(your user settings\): Always allow/);
  for (const c of [a, b]) assert.ok(c.text.endsWith(long), "the rule is shown whole: it is what would be saved");
  assert.ok(a.text.indexOf("settings.local.json") < 60, "where it is saved is within the first words");
  assert.match(suggestionChoices(toolRequest({ suggestions: SUGGESTIONS }))[2].text, /^this session only: Allow access/);
});

test("the tool help says y waits a moment after typing in the box", () => {
  assert.match(keyHelp(toolRequest()), /about 2 seconds/);
  assert.doesNotMatch(keyHelp(questionRequest()), /about 2 seconds/, "only the keys that wait say so");
});

test("y and n answer only in a live session, even if the state shows a request", () => {
  const request = toolRequest();
  for (const k of ["y", "n"]) assert.equal(keyCommand(key(k), { request, inField: false, inSession: false, ...idle }), null, k);
  assert.equal(keyCommand(key("y"), { request, inField: false, inSession: true, ...idle }), "allow");
});

test("each suggestion is its own choice, in words, and one for all the user's projects looks different", () => {
  const request = toolRequest({ suggestions: SUGGESTIONS });
  const choices = suggestionChoices(request);
  assert.deepEqual(choices.map((c) => c.index), [0, 1, 2]);
  assert.match(choices[0].text, /Always allow the command "touch x"/);
  assert.match(choices[0].text, /this project, only for you/);
  assert.equal(choices[0].broad, false);
  assert.equal(choices[0].warning, null);
  assert.equal(choices[1].broad, true);
  assert.match(choices[1].text, /all your projects/i);
  assert.match(choices[1].text, /^ALL YOUR PROJECTS/, "it says so before anything else");
  assert.match(choices[1].warning, /all your projects, not just this one/i);
  assert.equal(choices[2].broad, false);
  assert.deepEqual(suggestionChoices(toolRequest()), []);
  assert.deepEqual(suggestionChoices(questionRequest()), [], "only a tool request offers them");
});

test("a suggestion is sent as its index, and only for an index the request offered", () => {
  const request = toolRequest({ suggestions: SUGGESTIONS });
  assert.deepEqual(suggestionAnswer(request, 0), { allow: true, choice: 0 });
  assert.deepEqual(suggestionAnswer(request, 2), { allow: true, choice: 2 });
  for (const bad of [-1, 3, 1.5, "0", null, undefined, NaN]) assert.equal(suggestionAnswer(request, bad), null, String(bad));
  assert.equal(suggestionAnswer(toolRequest(), 0), null, "nothing was offered");
});

// ---- a plan --------------------------------------------------------------------------------------------

test("the plan is shown in full, and cannot be approved if there is none to see", () => {
  assert.equal(planText(planRequest("# A\nsteps")), "# A\nsteps");
  assert.equal(planText(planRequest("")), null);
  assert.equal(planText(toolRequest({ type: "plan", plan: null, input: { plan: "from the input" } })), "from the input", "falls back on the tool's own input");
  assert.equal(planText(toolRequest({ type: "plan", plan: null, input: null })), null);
  assert.equal(planAnswer(planRequest(""), "approve"), null);
  assert.equal(planAnswer(planRequest(""), "acceptEdits"), null);
  assert.deepEqual(planAnswer(planRequest(""), "changes", "no"), { allow: false, message: "no" }, "rejecting needs no plan text");
});

test("a plan is approved, approved with edits accepted, or sent back with an optional message", () => {
  const r = planRequest();
  assert.deepEqual(planAnswer(r, "approve"), { allow: true });
  assert.deepEqual(planAnswer(r, "acceptEdits"), { allow: true, mode: "acceptEdits" });
  assert.deepEqual(planAnswer(r, "changes", "  use fewer steps \n"), { allow: false, message: "use fewer steps" });
  assert.deepEqual(planAnswer(r, "changes", ""), { allow: false }, "no message is a plain rejection");
  assert.deepEqual(planAnswer(r, "changes", "   "), { allow: false });
  assert.deepEqual(planAnswer(r, "changes"), { allow: false });
  assert.equal(planAnswer(r, "bypassPermissions"), null, "no other mode can be asked for");
  assert.equal(planAnswer(r, undefined), null);
  assert.equal(planAnswer(toolRequest(), "approve"), null, "not a plan");
  assert.equal(planChangesLabel(""), "Reject the plan");
  assert.equal(planChangesLabel("  "), "Reject the plan");
  assert.equal(planChangesLabel("fewer steps"), "Send these changes back");
});

// ---- the view is wired through all of it --------------------------------------------------------------

// PLAN-2026-12-08-2, E2: the session's markup is the kit's, built with createElement, and Plain places it on its page. The tests that
// read the page's HTML read it as built: index.html with the kit's parts placed (web/plain/place.js), written out as HTML.
import { placeSession } from "../web/plain/place.js";
import { parsePage } from "./fake-dom.js";
function builtHtml() {
  const doc = parsePage(fs.readFileSync(path.join(PLAIN, "index.html"), "utf8"));
  placeSession(doc);
  const esc = (t) => String(t).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const VOIDS = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);
  const write = (n) => {
    if (n.nodeType === 3) return esc(n.data);
    if (n.nodeType !== 1) return "";
    const attrs = [...new Set(n.attributeNames)].map((k) => [k, n.getAttribute(k)]).filter(([, v]) => v !== null).map(([k, v]) => (v === "" ? ` ${k}` : ` ${k}="${esc(v).replace(/"/g, "&quot;")}"`)).join("");
    return VOIDS.has(n.localName) ? `<${n.localName}${attrs}>` : `<${n.localName}${attrs}>${n.childNodes.map(write).join("")}</${n.localName}>`;
  };
  return `<!doctype html>\n${write(doc.documentElement)}`;
}

const code = (file) => fs.readFileSync(path.join(PLAIN, file), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");

test("the view asks request.js before it takes focus or reacts to a key", () => {
  const view = (code("view.js") + code("../kit/session.js"));
  assert.equal((view.match(/\bpanel\.focus\(\)/g) ?? []).length, 1, "one place gives the panel focus");
  assert.match(view, /mayTakeFocus\([\s\S]{0,300}panel\.focus\(\)/, "and only after asking");
  const main = code("../kit/keys.js"); // PLAN-2026-12-08-2, E1: the page's key handler moved from main.js to the kit
  assert.match(main, /keyCommand|view\.answerKey|view\.key/, "the keys are decided by the pure function");
  assert.ok(!/key\s*===\s*["'][yn]["']/i.test(main), "main.js does not decide on y or n itself");
});

test("the thinking and the stopped mark are drawn", () => {
  const view = (code("view.js") + code("../kit/session.js"));
  assert.match(view, /case\s+["']thinking["']/);
  assert.match(view, /case\s+["']stopped["']/);
});

// =====================================================================================================
// E5: the sessions screen and the subagent view. The logic is in web/plain/sessions.js, agents.js and
// format.js, with no page, so it is all tested here.
// =====================================================================================================

const NOW = Date.parse("2026-12-07T12:00:00Z");
const ago = (ms) => new Date(NOW - ms).toISOString();
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;

const past = (n, extra = {}) => ({ sessionId: `aaaaaaaa-0000-4000-8000-${String(n).padStart(12, "0")}`, cwd: "/work/alpha", title: `Session ${n}`, updatedAt: ago(n * HOUR), startedIn: null, liveId: null, ...extra });
const liveSummary = (id, extra = {}) => ({ id, sessionId: null, title: "Live one", cwd: "/work/alpha", phase: "working", mode: "default", model: "haiku", effort: null, waiting: 0, ended: false, ...extra });

// ---- when, in words ---------------------------------------------------------------------------------

test("when a session was last active is said in words", () => {
  assert.equal(agoWords(ago(5_000), NOW), "just now");
  assert.equal(agoWords(ago(70_000), NOW), "a minute ago");
  assert.equal(agoWords(ago(12 * MIN), NOW), "12 minutes ago");
  assert.equal(agoWords(ago(HOUR), NOW), "an hour ago");
  assert.equal(agoWords(ago(5 * HOUR), NOW), "5 hours ago");
  assert.equal(agoWords(ago(DAY + HOUR), NOW), "yesterday");
  assert.equal(agoWords(ago(4 * DAY), NOW), "4 days ago");
  assert.equal(agoWords(ago(15 * DAY), NOW), "2 weeks ago");
  assert.equal(agoWords(ago(90 * DAY), NOW), "3 months ago");
  assert.equal(agoWords(ago(800 * DAY), NOW), "over a year ago");
  assert.equal(agoWords(new Date(NOW + HOUR).toISOString(), NOW), "just now", "a clock a little ahead is not a mystery");
  for (const bad of [null, undefined, "", "not a date", NaN]) assert.equal(agoWords(bad, NOW), "at an unknown time");
});

// ---- resumable or not ---------------------------------------------------------------------------------

test("a past session can be resumed only if it says which folder it was in, and the reason is in words", () => {
  assert.deepEqual(resumeCheck({ cwd: "/work/alpha" }), { ok: true, why: null });
  for (const cwd of [null, undefined, "", "   ", 7]) {
    const r = resumeCheck({ cwd });
    assert.equal(r.ok, false, String(cwd));
    assert.match(r.why, /folder/i);
    assert.match(r.why, /read/i, "and it says it can still be read");
  }
});

test("a folder is named by its last part, and a missing one in words", () => {
  assert.equal(folderName("/Users/me/Projects/cairn"), "cairn");
  assert.equal(folderName("/Users/me/Projects/cairn/"), "cairn");
  assert.equal(folderName("/"), "/");
  assert.equal(folderName(null), NO_FOLDER);
  assert.equal(folderName(""), NO_FOLDER);
});

// ---- rows: live and past sessions together ------------------------------------------------------------------

test("a live session that has a past record is one row, not two; startedIn is never carried", () => {
  const p = [past(1, { liveId: "L1", startedIn: "terminal" }), past(2)];
  const rows = sessionRows({ live: [liveSummary("L1", { sessionId: p[0].sessionId, title: "short title" }), liveSummary("L2", { cwd: "/work/beta", title: "brand new" })], past: p });
  assert.equal(rows.length, 3);
  const merged = rows.find((r) => r.liveId === "L1");
  assert.equal(merged.live, true);
  assert.equal(merged.title, "Session 1", "the past record's title wins");
  assert.equal(merged.sessionId, p[0].sessionId);
  assert.equal(merged.updatedAt, Date.parse(p[0].updatedAt));
  const fresh = rows.find((r) => r.liveId === "L2");
  assert.deepEqual([fresh.live, fresh.sessionId, fresh.updatedAt, fresh.title, fresh.cwd], [true, null, null, "brand new", "/work/beta"]);
  assert.ok(rows.some((r) => !r.live && r.sessionId === p[1].sessionId));
  for (const r of rows) {
    assert.ok(!("startedIn" in r), "where a session was started is never shown or guessed");
    assert.ok(!/terminal/.test(r.hay), "nor searched");
  }
});

test("a past session open in cairn whose live row is not in the list yet is still shown, as live", () => {
  const rows = sessionRows({ live: [], past: [past(1, { liveId: "L9" })] });
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].live, rows[0].liveId], [true, "L9"]);
});

test("a live session that ended says so, and a row with no title is still readable", () => {
  const rows = sessionRows({ live: [liveSummary("L1", { ended: true, phase: "finished", title: null })], past: [past(3, { title: "" })] });
  const ended = rows.find((r) => r.liveId === "L1");
  assert.equal(ended.ended, true);
  assert.match(rowWhen(ended, NOW), /ended/);
  assert.ok(ended.title.length > 0 && rows.every((r) => r.title.length > 0), "every row has something to read");
});

test("a past session with no folder is a row that reads but does not resume, and says why", () => {
  const [row] = sessionRows({ live: [], past: [past(1, { cwd: null })] });
  assert.equal(row.cwd, null);
  assert.equal(row.resume.ok, false);
  assert.match(row.resume.why, /folder/i);
  const [ok] = sessionRows({ live: [], past: [past(1)] });
  assert.equal(ok.resume.ok, true);
  const [open] = sessionRows({ live: [], past: [past(1, { liveId: "L1" })] });
  assert.equal(open.resume.ok, false, "one that is open in cairn is gone to, not resumed");
});

test("rowWhen says when a row was last active, and what a live one is doing", () => {
  const [p] = sessionRows({ live: [], past: [past(2)] });
  assert.equal(rowWhen(p, NOW), "last active 2 hours ago");
  const [l] = sessionRows({ live: [liveSummary("L1", { phase: "waiting", waiting: 2 })], past: [] });
  assert.match(rowWhen(l, NOW), /^open now: Waiting on you \(2 requests waiting\)/);
  const [m] = sessionRows({ live: [liveSummary("L1", { sessionId: past(1).sessionId, phase: "finished" })], past: [past(1, { liveId: "L1" })] });
  assert.match(rowWhen(m, NOW), /open now: Finished.*last active an hour ago/);
});

// ---- grouping and order ---------------------------------------------------------------------------------------

test("sessions are grouped by project folder, newest first, live ones first, a missing folder last", () => {
  const rows = sessionRows({
    live: [liveSummary("L1", { cwd: "/work/beta", title: "fresh" })],
    past: [
      past(5, { cwd: "/work/alpha" }), past(1, { cwd: "/work/alpha" }), past(3, { cwd: "/work/gamma" }),
      past(2, { cwd: "/work/beta" }), past(4, { cwd: null }), past(9, { cwd: "/work/gamma" }),
    ],
  });
  const groups = groupRows(rows);
  assert.deepEqual(groups.map((g) => g.cwd), ["/work/beta", "/work/alpha", "/work/gamma", null], "the folder with a live session first, then by newest session, no folder last");
  assert.deepEqual(groups.map((g) => g.name), ["beta", "alpha", "gamma", NO_FOLDER]);
  assert.deepEqual(groups[0].rows.map((r) => r.title), ["fresh", "Session 2"], "live first");
  assert.deepEqual(groups[1].rows.map((r) => r.title), ["Session 1", "Session 5"], "newest first");
  assert.equal(rows.length, groups.reduce((n, g) => n + g.rows.length, 0), "nothing lost");
  assert.deepEqual(groupRows([]), []);
  const same = groupRows(sessionRows({ live: [], past: [past(1, { updatedAt: ago(HOUR) }), past(2, { updatedAt: ago(HOUR) })] }))[0].rows.map((r) => r.title);
  assert.deepEqual(same, groupRows(sessionRows({ live: [], past: [past(2, { updatedAt: ago(HOUR) }), past(1, { updatedAt: ago(HOUR) })] }))[0].rows.map((r) => r.title), "ties are broken the same way whatever order the list came in");
});

test("a session with no time sorts last among the past, and an unreadable time is the same as none", () => {
  const rows = sessionRows({ live: [], past: [past(1, { updatedAt: null }), past(2, { updatedAt: "garbage" }), past(3)] });
  const [g] = groupRows(rows);
  assert.equal(g.rows[0].title, "Session 3");
  assert.deepEqual(g.rows.slice(1).map((r) => r.updatedAt), [null, null]);
});

// ---- the filter ---------------------------------------------------------------------------------------------------

test("the filter matches every word, in the title or the folder, in any case; nothing typed is the same list", () => {
  const rows = sessionRows({ live: [], past: [past(1, { title: "Fix the Login bug", cwd: "/work/alpha" }), past(2, { title: "Tidy README", cwd: "/work/login-service" }), past(3, { title: "Other", cwd: "/work/beta" })] });
  const titles = (q) => filterRows(rows, q).map((r) => r.title);
  assert.equal(filterRows(rows, ""), rows, "no query: the same array, no work");
  assert.equal(filterRows(rows, "   "), rows);
  assert.deepEqual(titles("login"), ["Fix the Login bug", "Tidy README"]);
  assert.deepEqual(titles("LOGIN bug"), ["Fix the Login bug"]);
  assert.deepEqual(titles("alpha fix"), ["Fix the Login bug"], "folder and title together");
  assert.deepEqual(titles("zzz"), []);
  assert.deepEqual(titles("/work/beta"), ["Other"]);
});

test("the text to search is made once per row, not on every key", () => {
  const rows = sessionRows({ live: [], past: Array.from({ length: 300 }, (_, i) => past(i + 1, { title: `Session ${i + 1}` })) });
  assert.equal(rows.length, 300);
  assert.ok(rows.every((r) => typeof r.hay === "string" && r.hay === r.hay.toLowerCase()));
  // A filter reads only `hay`: rows that carry nothing else still filter.
  const bare = rows.map((r) => ({ hay: r.hay }));
  assert.equal(filterRows(bare, "session 29").length, 13, "29, 129, 229 and 290 to 299");
});

test("a long list is shown a page at a time, and the rest is counted", () => {
  const rows = sessionRows({ live: [], past: Array.from({ length: 450 }, (_, i) => past(i + 1)) });
  const p1 = pageOf(rows, 0, 100);
  assert.equal(p1.rows.length, 100);
  assert.deepEqual([p1.hidden, p1.more], [350, true]);
  const p2 = pageOf(rows, 100, 100);
  assert.deepEqual([p2.rows.length, p2.hidden], [200, 250]);
  const all = pageOf(rows, 400, 100);
  assert.deepEqual([all.rows.length, all.hidden, all.more], [450, 0, false]);
  assert.equal(pageOf([], 0, 100).rows.length, 0);
  assert.equal(pageOf(rows, -5, 0).rows.length >= 1, true, "a bad size still shows something");
});

// ---- continue the latest ------------------------------------------------------------------------------------------

test("continue the latest in a folder is the newest past session there, whatever the filter", () => {
  const rows = sessionRows({ live: [], past: [past(5), past(1), past(3, { cwd: "/work/beta" }), past(7, { cwd: null })] });
  assert.equal(latestInFolder(rows, "/work/alpha").title, "Session 1");
  assert.equal(latestInFolder(rows, "/work/beta").title, "Session 3");
  assert.equal(latestInFolder(rows, "/work/none"), null);
  assert.equal(latestInFolder(rows, null), null, "a session with no folder cannot be continued");
  // The newest one may be open in cairn already: it is still the newest, and the answer is to go to it.
  const live = sessionRows({ live: [liveSummary("L1", { sessionId: past(1).sessionId })], past: [past(1, { liveId: "L1" }), past(5)] });
  const latest = latestInFolder(live, "/work/alpha");
  assert.deepEqual([latest.title, latest.liveId], ["Session 1", "L1"]);
  // A live session with no record yet is not something to resume.
  assert.equal(latestInFolder(sessionRows({ live: [liveSummary("L2")], past: [] }), "/work/alpha"), null);
});

// ---- closing --------------------------------------------------------------------------------------------------

test("closing a session with a turn running or a request waiting needs a second step", () => {
  const summary = (extra) => ({ phase: "idle", waiting: 0, ended: false, ...extra });
  assert.equal(closeCheck(summary({ phase: "idle" })).confirm, false);
  assert.equal(closeCheck(summary({ phase: "finished" })).confirm, false);
  assert.equal(closeCheck(summary({ phase: "working" })).confirm, true);
  assert.equal(closeCheck(summary({ phase: "waiting", waiting: 1 })).confirm, true);
  assert.equal(closeCheck(summary({ phase: "finished", waiting: 2 })).confirm, true, "a request waiting counts whatever the phase says");
  assert.equal(closeCheck(summary({ phase: "failed" })).confirm, true, "a summary cannot tell a failed step from a stopped turn, so it asks");
  assert.equal(closeCheck(summary({ phase: "working", ended: true })).confirm, false, "an ended session has nothing left to stop");
  assert.match(closeCheck(summary({ phase: "working" })).why, /turn/i);
  assert.match(closeCheck(summary({ phase: "waiting", waiting: 1 })).why, /waiting/i);

  // A whole state, as the open session has it, knows more: a turn that ended with an error is not running.
  const st = (extra) => ({ phase: "finished", turnOk: true, requests: [], ...extra });
  assert.equal(closeCheck(st({})).confirm, false);
  assert.equal(closeCheck(st({ phase: "working", turnOk: null })).confirm, true);
  assert.equal(closeCheck(st({ phase: "failed", turnOk: false })).confirm, false);
  assert.equal(closeCheck(st({ phase: "failed", turnOk: null })).confirm, true);
  assert.equal(closeCheck(st({ requests: [{ requestId: "r" }] })).confirm, true);
});

// ---- keys -----------------------------------------------------------------------------------------------------

test("the list's keys: / filters, arrows move, Enter opens; nothing resumes or closes", () => {
  const ctx = { inField: false, onRow: false, filterHasText: false, isFilter: false };
  const on = { ...ctx, onRow: true };
  assert.equal(listKey(key("/"), ctx), "filter");
  assert.equal(listKey(key("n"), ctx), "new");
  assert.equal(listKey(key("ArrowDown"), on), "next");
  assert.equal(listKey(key("j"), on), "next");
  assert.equal(listKey(key("ArrowUp"), on), "prev");
  assert.equal(listKey(key("k"), on), "prev");
  assert.equal(listKey(key("Home"), on), "first");
  assert.equal(listKey(key("End"), on), "last");
  assert.equal(listKey(key("Enter"), on), "open");
  assert.equal(listKey(key("ArrowDown"), ctx), "list", "from nowhere, the arrow goes into the list");
  assert.equal(listKey(key("Enter"), ctx), null, "Enter on a button or link is the browser's, not ours");
  assert.equal(listKey(key("Enter", { repeat: true }), on), null);
  // No letter ever resumes or closes.
  for (const k of ["r", "c", "x", "d", "Delete", "Backspace", " "]) assert.equal(listKey(key(k), on), null, k);
  // Modifiers, composition and other fields leave keys alone.
  // (Ctrl+/ is the one deliberate chord, tested below; every other key with Ctrl stays the browser's.)
  for (const extra of [{ metaKey: true }, { altKey: true }, { isComposing: true }]) assert.equal(listKey(key("/", extra), ctx), null);
  for (const k of ["n", "j", "k", "Enter", "ArrowDown"]) assert.equal(listKey(key(k, { ctrlKey: true }), { ...ctx, onRow: true }), null, `Ctrl+${k}`);
  assert.equal(listKey(key("/"), { ...ctx, inField: true }), null);
  assert.equal(listKey(key("ArrowDown"), { ...ctx, inField: true }), null);
  // The filter box: arrow down or Enter goes to the list; Escape clears, then leaves.
  const f = { inField: true, onRow: false, isFilter: true, filterHasText: true };
  assert.equal(listKey(key("ArrowDown"), f), "list");
  assert.equal(listKey(key("Enter"), f), "list");
  assert.equal(listKey(key("Escape"), f), "clear");
  assert.equal(listKey(key("Escape"), { ...f, filterHasText: false }), "list");
  assert.equal(listKey(key("n"), f), null, "letters are typed into the box");
});

test("the list's keys: Ctrl+/ reaches the filter from anywhere, even from the folder box, which has the focus when the list opens", () => {
  const ctrlSlash = key("/", { ctrlKey: true });
  for (const inField of [true, false]) assert.equal(listKey(ctrlSlash, { inField, onRow: false, isFilter: false, filterHasText: false }), "filter", `inField ${inField}`);
  assert.equal(listKey(ctrlSlash, { inField: true, onRow: false, isFilter: true, filterHasText: true }), "filter");
  assert.equal(listKey(key("/", { ctrlKey: true, altKey: true }), { inField: true, onRow: false }), null, "no other chord");
  assert.equal(listKey(key("/", { metaKey: true }), { inField: false, onRow: false }), null, "the browser's own chords are left alone");
  assert.equal(listKey(key("/"), { inField: true, onRow: false }), null, "a plain / in the folder box is part of a path");
});

test("the list's keys: Down from an empty folder box goes into the list, and only then", () => {
  const box = { inField: true, onRow: false, isFilter: false, filterHasText: false };
  assert.equal(listKey(key("ArrowDown"), { ...box, emptyFolder: true }), "list");
  assert.equal(listKey(key("ArrowDown"), box), null, "a folder being typed keeps its keys");
  assert.equal(listKey(key("j"), { ...box, emptyFolder: true }), null, "letters are typed");
  assert.equal(listKey(key("Enter"), { ...box, emptyFolder: true }), null, "Enter in the box still starts a session");
});

test("the message box is shut for a past, ended or gone session, and open otherwise (the view applies this before it moves the focus)", () => {
  assert.deepEqual(promptState({ reading: "x", connection: "past" }), { closed: true, placeholder: "" });
  assert.equal(promptState({ reading: null, connection: "ended" }).closed, true);
  assert.match(promptState({ connection: "ended" }).placeholder, /ended/);
  assert.match(promptState({ connection: "gone" }).placeholder, /not running/);
  for (const c of ["connecting", "live", "reconnecting"]) assert.deepEqual(promptState({ reading: null, connection: c }), { closed: false, placeholder: "" });
});

test("the view shuts or opens the message box before it moves the focus into it", () => {
  // PLAN-2026-12-08-2, E2: two renders draw a session: Plain's (the page around the kit's session) and the kit's own (for a theme that
  // leaves the page to the kit). Each is read on its own, from its first line to its closing brace, and each must shut or open the box
  // before it moves the focus into it.
  const renderIn = (file) => {
    const src = code(file);
    const at = src.indexOf("  function render() {");
    assert.ok(at > -1, `${file} has a render`);
    return src.slice(at, src.indexOf("\n  }\n", at));
  };
  const plain = renderIn("view.js");
  for (const [file, render] of [["view.js", plain], ["../kit/session.js", renderIn("../kit/session.js")]]) {
    const apply = render.search(/applyPromptState\(\)/);
    const focus = render.search(/\.prompt\)\.focus\(\)/);
    assert.ok(apply > -1 && focus > -1 && apply < focus, `${file}: a box that is still shut cannot take the focus`);
  }
  const hide = plain.indexOf("nodes.session.hidden = !inSession");
  assert.ok(hide > -1 && hide < plain.search(/\.prompt\)\.focus\(\)/), "and neither can one that is hidden");
});

test("the session screen's keys: a goes to the subagents, s back to the sessions", () => {
  const ctx = { inField: false, inSession: true, hasAgents: true };
  assert.equal(screenKey(key("a"), ctx), "to-agents");
  assert.equal(screenKey(key("s"), ctx), "to-sessions");
  assert.equal(screenKey(key("a"), { ...ctx, hasAgents: false }), null, "nothing to go to");
  assert.equal(screenKey(key("a"), { ...ctx, inSession: false }), null);
  assert.equal(screenKey(key("s"), { ...ctx, inSession: false }), null);
  assert.equal(screenKey(key("a"), { ...ctx, inField: true }), null, "typed into a box");
  for (const extra of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }, { shiftKey: true }, { repeat: true }, { isComposing: true }]) assert.equal(screenKey(key("s", extra), ctx), null);
});

// ---- the model, by name ---------------------------------------------------------------------------------------

test("a model is shown by its name when the list has its id or a known alias, else as it is", () => {
  const models = [{ id: "default", label: "Default" }, { id: "haiku", label: "Haiku 5.5" }, { id: "sonnet", label: "Sonnet 5.5" }, { id: "opus[1m]", label: "Opus (1M context)" }, { id: "opus", label: "Opus 5" }];
  assert.equal(modelName("haiku", models), "Haiku 5.5", "its own id");
  assert.equal(modelName("claude-haiku-5-5", models), "Haiku 5.5", "an alias: the family in a full id");
  assert.equal(modelName("claude-sonnet-4-5-20250929", models), "Sonnet 5.5");
  assert.equal(modelName("claude-opus-5[1m]", models), "Opus (1M context)", "the suffix is kept when the list has it");
  assert.equal(modelName("claude-opus-5", models), "Opus 5");
  assert.equal(modelName("claude-mystery-1", models), "claude-mystery-1", "unknown: the raw id");
  assert.equal(modelName("claude-haiku-5-5", []), "claude-haiku-5-5", "no list: the raw id");
  assert.equal(modelName("claude-haiku-5-5", null), "claude-haiku-5-5");
  assert.equal(modelName(null, models), null);
  assert.equal(modelName("claude-haikuish", models), "claude-haikuish", "a family is a whole word, not a prefix");
  assert.equal(resolveModelId("claude-haiku-5-5", models), "haiku");
  assert.equal(resolveModelId("claude-mystery-1", models), null);
  assert.equal(resolveModelId("haiku", models), "haiku");
});

// ---- subagents (F22) --------------------------------------------------------------------------------------------

const FIX = new URL("./fixtures/claude-session/", import.meta.url);
const MAIN_ID = "fe8fed9b-5a09-4cab-8d18-144c01667546";
const AGENT_ID = "ac717f5e0ea122135";

/** The recorded live stream, through the real mapper and reducer. */
function liveFixtureState() {
  const mapper = createMapper({});
  let state = initialState({});
  for (const m of parseStream(fs.readFileSync(new URL("stream.jsonl", FIX), "utf8"))) for (const e of mapper.map(m)) state = reduce(state, e);
  return state;
}
/** The recorded transcript of the same session, as a past session: the Claude adapter's history through the reducer. */
async function pastFixtureState() {
  const sdk = createReplaySessions({ sessions: [{ sessionId: MAIN_ID, cwd: "/scratch/work", rows: readRows(new URL("transcript.jsonl", FIX)), subagents: { [AGENT_ID]: readRows(new URL("transcript-subagent.jsonl", FIX)) } }] });
  const adapter = createClaude({ query: () => { throw new Error("no Claude Code here"); }, sessions: sdk, env: {} });
  let state = initialState({ id: MAIN_ID });
  for (const e of await adapter.history(MAIN_ID)) state = reduce(state, e);
  return state;
}

test("the subagent list of the recorded session: what it was asked, its steps, that it finished, and what it returned", async () => {
  for (const [where, state] of [["live", liveFixtureState()], ["past", await pastFixtureState()]]) {
    const list = agentList(state, { live: false });
    assert.equal(list.length, 1, where);
    const [a] = list;
    assert.equal(a.id, AGENT_ID, where);
    assert.equal(a.name, "general-purpose", where);
    assert.equal(a.task, "Count entries in work directory", where);
    assert.match(a.prompt, /^Run `ls` in the directory \/scratch\/work/, `${where}: what it was asked, whole`);
    assert.equal(a.status, "done", where);
    assert.equal(a.running, false, where);
    assert.match(a.words, /finished/i, where);
    assert.match(a.result, /directory `\/scratch\/work` is empty/, `${where}: what it returned`);
    assert.equal(a.steps.length, 1, where);
    assert.deepEqual([a.steps[0].label, a.steps[0].status], ["Bash echo", "ok"], where);
    assert.equal(a.depth, 1, where);
    assert.equal(outNow(list), 0, where);
    assert.equal(outWords(list), "", `${where}: nothing out, nothing said`);
    assert.match(agentsHeading(list), /Subagents: 1\b/, where);
  }
  // Only the subagent's own steps belong to it; the main agent's do not.
  const state = liveFixtureState();
  assert.ok(state.items.filter((i) => i.type === "step").length > 1);
  assert.equal(agentList(state)[0].steps.length, state.items.filter((i) => i.type === "step" && i.agentId === AGENT_ID).length);
});

const spawned = (extra = {}) => ({ id: "a1", parentAgentId: null, callId: "c1", name: "explorer", task: "look around", prompt: "Look at everything.", status: "running", ok: null, result: null, ...extra });
const stepOf = (agentId, id, ok = null, extra = {}) => ({ id, type: "step", agentId, tool: "Bash", label: `Bash ${id}`, input: null, result: null, ok, ts: null, ...extra });
const stateWith = (agents, items = []) => ({ ...initialState({}), agents, items });

test("subagents out now are counted and said, for a live session only", () => {
  const state = stateWith([spawned(), spawned({ id: "a2", name: null, task: null, prompt: null }), spawned({ id: "a3", status: "done", ok: true, result: "ok" })], [stepOf("a1", "s1"), stepOf("a1", "s2", true), stepOf("a2", "s3", false, { result: "Exit code 1\nmore" }), stepOf(null, "s4")]);
  const list = agentList(state, { live: true });
  assert.equal(list.length, 3);
  assert.equal(outNow(list), 2);
  assert.equal(outWords(list), "2 subagents are out now");
  assert.equal(outWords(list.slice(2)), "");
  assert.equal(outWords(list.slice(0, 1)), "1 subagent is out now");
  assert.match(agentsHeading(list), /Subagents: 3, 2 out now/);
  assert.deepEqual(list[0].steps.map((s) => [s.id, s.status]), [["s1", "running"], ["s2", "ok"]]);
  assert.equal(list[0].doing, "Bash s1", "what it is doing: its step that has not finished");
  assert.equal(list[1].name, "subagent", "no name is not a blank");
  assert.equal(list[1].prompt, null);
  assert.deepEqual([list[1].steps[0].status, list[1].steps[0].why], ["failed", "Exit code 1"]);
  assert.match(list[2].words, /finished/i);

  // Read from the past, or after the session ended, nothing is out: what never finished says so.
  const old = agentList(state, { live: false });
  assert.equal(outNow(old), 0);
  assert.equal(outWords(old), "");
  assert.equal(old[0].status, "unfinished");
  assert.match(old[0].words, /no result was recorded/i);
  assert.equal(old[0].steps[0].status, "unfinished");
  assert.doesNotMatch(agentsHeading(old), /out now/);
});

test("a failed subagent says so and keeps what it returned; a nested one is indented", () => {
  const list = agentList(stateWith([spawned({ status: "failed", ok: false, result: "It gave up." }), spawned({ id: "a2", parentAgentId: "a1" }), spawned({ id: "a3", parentAgentId: "a2" })]), { live: true });
  assert.match(list[0].words, /failed/i);
  assert.equal(list[0].result, "It gave up.");
  assert.deepEqual(list.map((a) => a.depth), [1, 2, 3]);
  assert.equal(agentList(stateWith([]), { live: true }).length, 0);
  assert.equal(agentsHeading([]), "");
  // A result that is not text is shown as text; an agent that ended with no spawn event is still listed.
  const odd = agentList(stateWith([{ id: "z", parentAgentId: null, callId: null, name: null, task: null, prompt: null, status: "done", ok: true, result: { n: 3 } }]), { live: false });
  assert.match(odd[0].result, /"n": 3/);
});

test("the subagent list reads the items once, however many subagents there are", () => {
  const n = 2000;
  const real = Array.from({ length: n }, (_, i) => stepOf(`a${i % 5}`, `s${i}`, true));
  let reads = 0;
  const items = new Proxy(real, { get(target, prop, receiver) { if (typeof prop === "string" && /^\d+$/.test(prop)) reads++; return Reflect.get(target, prop, receiver); } });
  const agents = [0, 1, 2, 3, 4].map((i) => spawned({ id: `a${i}`, status: "done", ok: true }));
  const list = agentList(stateWith(agents, items), { live: false });
  assert.deepEqual(list.map((a) => a.steps.length), [400, 400, 400, 400, 400]);
  assert.equal(reads, n, "each item was read once, not once per subagent");
  reads = 0;
  agentList(stateWith([], items), { live: true });
  assert.equal(reads, 0, "with no subagent the items are not looked at");
});

test("the view reuses the subagent list while the agents and items are the same objects (a streamed word changes neither)", () => {
  const view = (code("view.js") + code("../kit/session.js"));
  assert.match(view, /last\.agents === state\.agents && last\.items === state\.items && last\.live === live\) return last\.list/);
});

// ---- the view is wired as the brief says ------------------------------------------------------------------------

test("resume and close are called only from a click on a deliberate control", () => {
  const view = (code("view.js") + code("../kit/session.js"));
  const calls = [...view.matchAll(/actions\s*\.\s*(resume|close)\s*\(/g)];
  assert.ok(calls.length >= 2, "the view has resume and close controls");
  for (const m of calls) {
    const before = view.slice(Math.max(0, m.index - 400), m.index);
    assert.match(before, /addEventListener\(\s*["']click["']/, `actions.${m[1]} is called inside a click handler`);
  }
  const main = code("main.js");
  assert.ok(!/keydown[\s\S]{0,600}actions\s*\.\s*(resume|close)/.test(main), "no key handler resumes or closes");
  assert.ok(!/store\.commands\.(prompt|answer)/.test(code("sessions.js") + code("../kit/screen.js") + code("../kit/agents.js")), "the pure modules send nothing");
});

test("a past session is read through the store's read call, which has no prompt box to send from", () => {
  const html = builtHtml();
  assert.match(html, /id="pastbar"/);
  assert.match(html, /class="[^"]*live-only[^"]*"[^>]*>\s*<label for="prompt"|id="promptform"[^>]*class="[^"]*live-only/, "the message form is for live sessions only");
});

// ======================================================================================================
// E4: the composer (images, @ file names, slash commands). All of it is decided by web/plain/composer.js.
// ======================================================================================================

const png = (name = "a.png", bytes = 1000) => ({ name, mediaType: "image/png", bytes });
const MIB = 1024 * 1024;
const MAX_RAW = Math.floor((MAX_IMAGE_BASE64 * 3) / 4); // the most bytes whose base64 is within 5 MiB

// ---- images ----------------------------------------------------------------------------------------------

test("the client's image limits are the server's", () => {
  assert.deepEqual(IMAGE_TYPES, serverImages.IMAGE_TYPES);
  assert.equal(MAX_IMAGES, serverImages.MAX_IMAGES);
  assert.equal(MAX_IMAGE_BASE64, serverImages.MAX_IMAGE_BASE64);
  assert.equal(MAX_TOTAL_IMAGE_BASE64, serverImages.MAX_TOTAL_IMAGE_BASE64);
  for (const n of [0, 1, 2, 3, 4, 100, 3_932_160, 3_932_161]) assert.equal(base64Size(n), Buffer.alloc(n).toString("base64").length, `${n} bytes`);
});

test("a size is said in words, and so is a type", () => {
  assert.equal(sizeWords(0), "0 bytes");
  assert.equal(sizeWords(1), "1 byte");
  assert.equal(sizeWords(999), "999 bytes");
  assert.equal(sizeWords(1024), "1 KiB");
  assert.equal(sizeWords(1536), "1.5 KiB");
  assert.equal(sizeWords(12345), "12.1 KiB");
  assert.equal(sizeWords(MIB), "1 MiB");
  assert.equal(sizeWords(MAX_RAW), "3.75 MiB");
  assert.equal(typeWords("image/png"), "PNG");
  assert.equal(typeWords("image/jpeg"), "JPEG");
  assert.equal(typeWords("image/gif"), "GIF");
  assert.equal(typeWords("image/webp"), "WebP");
  assert.equal(typeWords("image/bmp"), "image/bmp");
  assert.equal(typeWords(""), "a file of unknown type");
  assert.equal(chipWords(png("a.png", 12345)), "PNG, 12.1 KiB");
});

test("an image of a good type and size is attached", () => {
  assert.deepEqual(checkAttach([], png()), { ok: true });
  assert.deepEqual(checkAttach([png(), png()], png("b.png", MAX_RAW)), { ok: true }, "the largest one the server takes");
  for (const type of IMAGE_TYPES) assert.equal(checkAttach([], { name: "x", mediaType: type, bytes: 10 }).ok, true, type);
});

test("an image that is not one of the four types is refused, in words that name the file and the types", () => {
  for (const mediaType of ["image/bmp", "image/svg+xml", "application/pdf", "text/plain", ""]) {
    const r = checkAttach([], { name: "pic.bmp", mediaType, bytes: 10 });
    assert.equal(r.ok, false, mediaType);
    assert.match(r.why, /pic\.bmp/);
    assert.match(r.why, /PNG, JPEG, GIF or WebP/);
  }
});

test("an empty file is refused, and one over 5 MiB of base64 is refused with both numbers", () => {
  assert.match(checkAttach([], png("none.png", 0)).why, /none\.png.*empty/);
  const big = checkAttach([], png("big.png", MAX_RAW + 1));
  assert.equal(big.ok, false);
  assert.match(big.why, /big\.png/);
  assert.match(big.why, /3\.75 MiB/);
  assert.match(big.why, /5 MiB/);
});

test("at most five images, and 15 MiB of base64 between them", () => {
  const five = [1, 2, 3, 4, 5].map((n) => png(`${n}.png`));
  const sixth = checkAttach(five, png("6.png"));
  assert.equal(sixth.ok, false);
  assert.match(sixth.why, /at most 5/);
  assert.match(sixth.why, /6\.png/);

  const three = [1, 2, 3].map((n) => png(`${n}.png`, MAX_RAW)); // 3 x 5 MiB of base64 = 15 MiB
  const fourth = checkAttach(three, png("4.png", 3));
  assert.equal(fourth.ok, false);
  assert.match(fourth.why, /together/);
  assert.match(fourth.why, /15 MiB/);
  assert.equal(checkAttach(three.slice(0, 2), png("3.png", MAX_RAW)).ok, true, "exactly 15 MiB is within the limit");
});

test("attaching several at once takes what fits, in order, and says why for each that does not", () => {
  const have = [1, 2, 3, 4].map((n) => png(`${n}.png`));
  const { accepted, refused } = attachAll(have, [png("5.png"), { name: "x.bmp", mediaType: "image/bmp", bytes: 5 }, png("6.png")]);
  assert.deepEqual(accepted.map((a) => a.name), ["5.png"]);
  assert.deepEqual(refused.map((r) => r.name), ["x.bmp", "6.png"]);
  assert.match(refused[0].why, /PNG, JPEG, GIF or WebP/);
  assert.match(refused[1].why, /at most 5/);
});

test("the attached images: added, removed one by one, and cleared; each keeps its own id", () => {
  const list = createAttachments();
  const r = list.add([png("1.png"), png("2.png"), { name: "no.txt", mediaType: "text/plain", bytes: 3 }]);
  assert.equal(r.added.length, 2);
  assert.equal(r.refused.length, 1);
  assert.equal(list.list().length, 2);
  const [a, b] = list.list();
  assert.notEqual(a.id, b.id);
  assert.equal(list.remove("nope"), false);
  assert.equal(list.remove(a.id), true);
  assert.deepEqual(list.list().map((x) => x.name), ["2.png"]);
  const six = list.add([1, 2, 3, 4, 5, 6].map((n) => png(`n${n}.png`)));
  assert.equal(six.added.length, 4, "one was there, so only four more fit");
  assert.equal(six.refused.length, 2);
  const gone = list.clear();
  assert.equal(gone.length, 5, "what was cleared is handed back");
  assert.deepEqual(list.list(), []);
});

test("something can be sent with words, or with an image and no words, and not with neither", () => {
  assert.equal(sendable("hello", 0), true);
  assert.equal(sendable("", 1), true);
  assert.equal(sendable("   \n", 2), true);
  assert.equal(sendable("   \n", 0), false);
  assert.equal(sendable("", 0), false);
});

test("a prompt in the log says how many images went with it", () => {
  assert.equal(imagesWords(undefined), null);
  assert.equal(imagesWords([]), null);
  assert.equal(imagesWords([{ mediaType: "image/png", bytes: 12345 }]), "1 image went with this prompt: PNG, 12.1 KiB.");
  assert.equal(imagesWords([{ mediaType: "image/png", bytes: 12345 }, { mediaType: "image/jpeg", bytes: 2048 }]), "2 images went with this prompt: PNG, 12.1 KiB; JPEG, 2 KiB.");
});

// ---- what opens a picker --------------------------------------------------------------------------------

test("a slash as the very first character opens the command picker, for the first word only", () => {
  assert.deepEqual(composerTrigger("/", 1), { kind: "command", start: 0, end: 1, query: "" });
  assert.deepEqual(composerTrigger("/con", 4), { kind: "command", start: 0, end: 4, query: "con" });
  assert.deepEqual(composerTrigger("/context some words", 3), { kind: "command", start: 0, end: 8, query: "co" }, "the cursor is inside the first word");
  assert.equal(composerTrigger("/context ", 9), null, "past the first word it is an argument");
  assert.equal(composerTrigger("/context fo", 11), null);
  assert.equal(composerTrigger("hello /con", 10), null, "a slash that is not first is only text");
  assert.equal(composerTrigger(" /con", 5), null, "not the first character");
  assert.equal(composerTrigger("", 0), null);
});

test("an @ at the start of a word opens the file picker, and an @ inside a word does not", () => {
  assert.deepEqual(composerTrigger("@", 1), { kind: "file", start: 0, end: 1, query: "" });
  assert.deepEqual(composerTrigger("look at @src/ap", 15), { kind: "file", start: 8, end: 15, query: "src/ap" });
  assert.deepEqual(composerTrigger("look @src/app.js x", 9), { kind: "file", start: 5, end: 16, query: "src" }, "the cursor is inside the word");
  assert.deepEqual(composerTrigger("a\n@x", 4), { kind: "file", start: 2, end: 4, query: "x" }, "after a new line is a new word");
  assert.deepEqual(composerTrigger("(@x", 3), null, "a word starts at a space, not at a bracket");
  assert.equal(composerTrigger("me@example.com", 14), null, "an address is not a mention");
  assert.equal(composerTrigger("look at @src/app.js and", 23), null, "the cursor is past the word");
  assert.equal(composerTrigger("look at @src/app.js ", 20), null, "a space ends the word");
});

test("the picker closes with Esc and stays closed for that word, and opens again for the next", () => {
  let p = closedPicker;
  p = pickerUpdate(p, "/", 1);
  assert.equal(p.trigger.kind, "command");
  assert.equal(p.index, 0);
  p = { ...p, index: 2 };
  assert.equal(pickerUpdate(p, "/", 1).index, 2, "the same word keeps the one you moved to");
  assert.equal(pickerUpdate(p, "/c", 2).index, 0, "a different query starts at the top");

  p = pickerDismiss(pickerUpdate(p, "/c", 2));
  assert.equal(p.trigger, null);
  assert.equal(pickerUpdate(p, "/co", 3).trigger, null, "typing on does not bring it back");
  assert.equal(pickerUpdate(p, "/", 1).trigger, null);
  assert.equal(pickerUpdate(p, "/context ", 9).trigger, null);
  assert.equal(pickerUpdate(pickerUpdate(p, "/context ", 9), "/", 1).trigger?.kind, "command", "once the word is left, a new one opens it");

  let f = pickerUpdate(closedPicker, "look @sr", 8);
  f = pickerDismiss(f);
  assert.equal(pickerUpdate(f, "look @src", 9).trigger, null);
  assert.equal(pickerUpdate(f, "look @src and @pa", 17).trigger?.kind, "file", "another mention is a new one");
  assert.deepEqual(pickerDismiss(closedPicker), closedPicker, "closing what is not open changes nothing");
});

test("up and down move through the choices and wrap round; with none they stay at 0", () => {
  assert.equal(moveIndex(0, 3, "next"), 1);
  assert.equal(moveIndex(2, 3, "next"), 0);
  assert.equal(moveIndex(0, 3, "prev"), 2);
  assert.equal(moveIndex(1, 3, "prev"), 0);
  assert.equal(moveIndex(5, 0, "next"), 0);
  assert.equal(moveIndex(7, 3, "next"), 0, "an index left over from a longer list is brought back to the last, then moved");
});

// ---- slash commands ---------------------------------------------------------------------------------------

const COMMANDS = [
  { name: "usage", description: "Show session cost, plan usage" },
  { name: "context", description: "Show current context usage" },
  { name: "hello", description: "Say hello to a word", argumentHint: "<word>" },
  { name: "compact", description: "Free up context by summarising" },
  { name: "clear", description: "Clear the conversation" },
];
const names = (list) => list.map((c) => c.name);

test("the command list with nothing typed is all of them, by name", () => {
  assert.deepEqual(names(commandChoices(COMMANDS, "")), ["clear", "compact", "context", "hello", "usage"]);
});

test("typing narrows it: names that start with it first, then names that contain it, then descriptions; each group by name", () => {
  assert.deepEqual(names(commandChoices(COMMANDS, "c")), ["clear", "compact", "context", "usage"]);
  assert.deepEqual(names(commandChoices(COMMANDS, "co")), ["compact", "context", "clear", "usage"]);
  assert.deepEqual(names(commandChoices(COMMANDS, "text")), ["context", "compact"], "context has it in its name; compact only in its description ('context')");
  assert.deepEqual(names(commandChoices(COMMANDS, "usage")), ["usage", "context"], "the name itself, then a command that says it in its description");
  assert.deepEqual(names(commandChoices(COMMANDS, "con")), ["context", "clear", "compact"]);
  assert.deepEqual(names(commandChoices(COMMANDS, "CON")), ["context", "clear", "compact"], "case does not matter");
  assert.deepEqual(commandChoices(COMMANDS, "zzz"), []);
});

test("a choice shows the command with its argument hint and description, and inserts only its name", () => {
  const [hello] = commandChoices(COMMANDS, "hel");
  assert.equal(hello.label, "/hello <word>");
  assert.equal(hello.insert, "/hello");
  assert.equal(hello.description, "Say hello to a word");
  const [clear] = commandChoices(COMMANDS, "clear");
  assert.equal(clear.label, "/clear");
});

test("rows that are not commands are left out, and no command is added that the list does not hold", () => {
  const rows = [null, 3, {}, { name: "" }, { name: "ok" }, { name: "fine", description: 5 }];
  assert.deepEqual(names(commandChoices(rows, "")), ["fine", "ok"]);
  assert.deepEqual(commandChoices(undefined, ""), []);
  assert.deepEqual(commandChoices(COMMANDS, "doctor"), [], "a CLI-only command is simply not listed: the server does not report it");
});

test("the session's own list is used when it is known, else the adapter's", () => {
  const caps = { commands: [{ name: "a" }] };
  assert.deepEqual(commandList({ sessionCommands: [{ name: "b" }], capabilities: caps }), [{ name: "b" }]);
  assert.deepEqual(commandList({ sessionCommands: null, capabilities: caps }), [{ name: "a" }]);
  assert.deepEqual(commandList({ sessionCommands: null, capabilities: null }), []);
  assert.deepEqual(commandList(null), []);
});

// ---- what picking inserts, and where the cursor lands -------------------------------------------------------

test("picking a command puts /name and a space in the box and the cursor after the space; nothing is sent", () => {
  assert.deepEqual(insertPick("/co", { start: 0, end: 3 }, "/context"), { text: "/context ", cursor: 9 });
  assert.deepEqual(insertPick("/", { start: 0, end: 1 }, "/hello"), { text: "/hello ", cursor: 7 });
  assert.deepEqual(insertPick("/he later", { start: 0, end: 3 }, "/hello"), { text: "/hello later", cursor: 7 }, "a space that is already there is not doubled");
});

test("picking a file puts @path and a space in the box, in the middle of a message too", () => {
  assert.deepEqual(insertPick("look at @sr", { start: 8, end: 11 }, "@src/app.js"), { text: "look at @src/app.js ", cursor: 20 });
  assert.deepEqual(insertPick("look @sr please", { start: 5, end: 8 }, "@src/app.js"), { text: "look @src/app.js please", cursor: 17 });
  assert.deepEqual(insertPick("@s\nnext", { start: 0, end: 2 }, "@a.js"), { text: "@a.js \nnext", cursor: 6 });
  assert.deepEqual(insertPick("@", { start: 0, end: 1 }, "@a$&b.js"), { text: "@a$&b.js ", cursor: 9 }, "the path is text, nothing in it is a pattern");
});

test("the words under the picker say what is there and what Enter will do", () => {
  const cmd = (o) => pickerWords({ kind: "command", count: 0, loading: false, error: null, truncated: false, query: "", ...o });
  assert.match(cmd({ count: 3 }), /3 commands/);
  assert.match(cmd({ count: 3 }), /Enter or Tab/);
  assert.match(cmd({ count: 1 }), /1 command\b/);
  assert.match(cmd({ count: 0, query: "zz" }), /No command matches \/zz/);
  assert.match(cmd({ count: 0, query: "zz" }), /Enter sends/);
  assert.match(cmd({ count: 0, query: "" }), /no commands/i);
  const file = (o) => pickerWords({ kind: "file", count: 0, loading: false, error: null, truncated: false, query: "", ...o });
  assert.match(file({ loading: true }), /Looking/);
  assert.match(file({ count: 12 }), /12 files/);
  assert.match(file({ count: 50, truncated: true }), /first 50/);
  assert.match(file({ count: 0, query: "zz" }), /No file matches "zz"/);
  assert.match(file({ error: "the server is away" }), /Could not list the files: the server is away/);
  assert.match(file({ error: "x" }), /Enter sends/);
});

// ---- which key does what, in which state ---------------------------------------------------------------------

const boxKey = (k, extra = {}, ctx = {}) => boxKeyAction(key(k, extra), { visible: false, count: 0, loading: false, ...ctx });

test("with no picker open, Enter sends, Shift+Enter is a new line, and Esc is left to stop the turn", () => {
  assert.equal(boxKey("Enter"), "send");
  assert.equal(boxKey("Enter", { shiftKey: true }), null);
  assert.equal(boxKey("Escape"), null, "not the box's: the page stops the turn");
  assert.equal(boxKey("Tab"), null);
  assert.equal(boxKey("ArrowDown"), null);
  assert.equal(boxKey("Enter", { repeat: true }), "hold", "a held Enter sends once");
  assert.equal(boxKey("Enter", { isComposing: true }), null, "Enter that finishes an IME word is not a send");
  assert.equal(boxKeyAction({ ...key("Enter"), keyCode: 229 }, { visible: false, count: 0, loading: false }), null);
});

test("with a picker open and something to pick, Enter and Tab pick, Up and Down move, Esc closes; Enter never sends", () => {
  const open = { visible: true, count: 3, loading: false };
  assert.equal(boxKey("Enter", {}, open), "pick");
  assert.equal(boxKey("Tab", {}, open), "pick");
  assert.equal(boxKey("ArrowDown", {}, open), "next");
  assert.equal(boxKey("ArrowUp", {}, open), "prev");
  assert.equal(boxKey("Escape", {}, open), "close");
  assert.equal(boxKey("Tab", { shiftKey: true }, open), null, "Shift+Tab leaves the box as it always did");
  assert.equal(boxKey("Enter", { shiftKey: true }, open), null, "Shift+Enter is still a new line");
  assert.equal(boxKey("Enter", { repeat: true }, open), "hold", "a held Enter picks once, then does nothing");
  assert.equal(boxKey("a", {}, open), null, "other keys are typing");
  assert.equal(boxKey("ArrowLeft", {}, open), null);
  assert.equal(boxKey("Enter", { isComposing: true }, open), null);
  for (const k of ["Enter", "Tab", "ArrowDown", "ArrowUp", "Escape", "a", "Home"]) {
    for (const mods of [{}, { ctrlKey: true }, { metaKey: true }, { altKey: true }, { shiftKey: true }, { repeat: true }]) {
      assert.notEqual(boxKey(k, mods, open), "send", `${k} ${JSON.stringify(mods)} never sends while a picker is open`);
    }
  }
});

test("a picker with nothing yet to pick: Enter waits while it looks, and sends when there is nothing to find", () => {
  const looking = { visible: true, count: 0, loading: true };
  assert.equal(boxKey("Enter", {}, looking), "hold", "never a send while a picker is on its way");
  assert.equal(boxKey("Tab", {}, looking), null);
  assert.equal(boxKey("Escape", {}, looking), "close");
  const empty = { visible: true, count: 0, loading: false };
  assert.equal(boxKey("Enter", {}, empty), "send", "nothing matches: it is a message as typed (for /doctor, the server says to use the terminal)");
  assert.equal(boxKey("Escape", {}, empty), "close", "the note under the box goes with Esc, not the turn");
  assert.equal(boxKey("Tab", {}, empty), null);
});

test("Esc closes a picker that is open and stops the turn only when none is", () => {
  const esc = (o) => escapeAction({ pickerVisible: false, turnActive: false, inSelect: false, repeat: false, ...o });
  assert.equal(esc({ pickerVisible: true, turnActive: true }), "close-picker");
  assert.equal(esc({ pickerVisible: true, turnActive: false }), "close-picker");
  assert.equal(esc({ turnActive: true }), "stop");
  assert.equal(esc({ turnActive: false }), null);
  assert.equal(esc({ turnActive: true, inSelect: true }), null, "Esc in a drop-down closes the drop-down");
  assert.equal(esc({ turnActive: true, repeat: true }), null, "a held Esc stops once at most");
});

test("no key that works the picker can answer a request: the request keys are for outside a box, and the picker lives in one", () => {
  const request = toolRequest();
  for (const k of ["Enter", "Tab", "ArrowDown", "ArrowUp", "Escape", "y", "n"]) {
    assert.notEqual(keyCommand(key(k), { request, inField: true, inSession: true, ...idle }), "allow", k);
    assert.notEqual(keyCommand(key(k), { request, inField: true, inSession: true, ...idle }), "deny", k);
  }
  assert.equal(keyCommand(key("Enter"), { request, inField: false, inSession: true, ...idle }), null, "Enter answers nothing anywhere");
});

test("/ still jumps to the message box from outside it, and does nothing inside it", () => {
  assert.equal(keyCommand(key("/"), { request: null, inField: false, inSession: true, ...idle }), "to-prompt");
  assert.equal(keyCommand(key("/"), { request: toolRequest(), inField: false, inSession: true, ...idle }), "to-prompt");
  assert.equal(keyCommand(key("/"), { request: null, inField: true, inSession: true, ...idle }), null, "in the box it is the first character of a command");
});

// ---- asking for file names: debounced, the newest wins ------------------------------------------------------------

function fakeTimers() {
  const timers = [];
  return {
    timers,
    setTimer: (fn, ms) => {
      const t = { fn, ms, cleared: false };
      timers.push(t);
      return t;
    },
    clearTimer: (t) => {
      if (t) t.cleared = true;
    },
    fire() {
      for (const t of timers.splice(0)) if (!t.cleared) t.fn();
    },
  };
}
const settle = () => new Promise((r) => setImmediate(r));

test("a lookup waits for a pause in typing, then asks once, for the last thing typed", async () => {
  const clock = fakeTimers();
  const asked = [];
  const lookup = createLookup({ run: async (q) => (asked.push(q), { ok: true, files: [q] }), onResult: () => {}, debounceMs: 150, setTimer: clock.setTimer, clearTimer: clock.clearTimer });
  lookup.ask("s");
  lookup.ask("sr");
  lookup.ask("src");
  assert.equal(clock.timers.every((t) => t.ms === 150), true);
  assert.deepEqual(asked, [], "nothing asked while typing goes on");
  clock.fire();
  await settle();
  assert.deepEqual(asked, ["src"]);
});

test("an answer that arrives after a newer question was asked is dropped, whichever came back first", async () => {
  const clock = fakeTimers();
  const pending = {};
  const results = [];
  const lookup = createLookup({ run: (q) => new Promise((resolve) => (pending[q] = resolve)), onResult: (q, r) => results.push([q, r]), setTimer: clock.setTimer, clearTimer: clock.clearTimer });
  lookup.ask("a");
  clock.fire();
  await settle();
  lookup.ask("ab");
  clock.fire();
  await settle();
  pending.ab({ ok: true, files: ["ab.js"] });
  await settle();
  pending.a({ ok: true, files: ["a.js"] });
  await settle();
  assert.deepEqual(results, [["ab", { ok: true, files: ["ab.js"] }]], "the old answer never shows");
});

test("a question asked again while the old answer is still on its way drops that answer; cancel drops it too", async () => {
  const clock = fakeTimers();
  const pending = {};
  const results = [];
  const lookup = createLookup({ run: (q) => new Promise((resolve) => (pending[q] = resolve)), onResult: (q) => results.push(q), setTimer: clock.setTimer, clearTimer: clock.clearTimer });
  lookup.ask("a");
  clock.fire();
  await settle();
  lookup.ask("b"); // not yet fired
  pending.a({ ok: true, files: [] });
  await settle();
  assert.deepEqual(results, [], "a newer question exists, so the older answer is stale even before the newer one is sent");
  clock.fire();
  await settle();
  lookup.cancel();
  pending.b({ ok: true, files: [] });
  await settle();
  assert.deepEqual(results, [], "closed pickers show no answer");
});

test("a lookup that throws is an answer in words, not a crash", async () => {
  const clock = fakeTimers();
  const results = [];
  const lookup = createLookup({ run: async () => { throw new Error("boom"); }, onResult: (q, r) => results.push([q, r]), setTimer: clock.setTimer, clearTimer: clock.clearTimer });
  lookup.ask("x");
  clock.fire();
  await settle();
  assert.equal(results.length, 1);
  assert.equal(results[0][1].ok, false);
  assert.match(results[0][1].error, /boom/);
});

// ---- how the view is wired -----------------------------------------------------------------------------------------

test("the message box's keys are decided by composer.js, and picking never calls send", () => {
  const main = code("../kit/keys.js"); // PLAN-2026-12-08-2, E1: the page's key handler moved from main.js to the kit
  assert.match(main, /escapeAction\(/, "Esc goes through the pure function");
  assert.match(main, /boxKeyAction|view\.boxKey/, "the box's keys go through the pure function");
  const ui = code("../kit/composer-ui.js");
  assert.match(ui, /boxKeyAction\(/);
  assert.ok(!/actions\s*\.\s*(send|answer|stop|interrupt)\b/.test(ui), "the composer's own code never sends, answers or stops anything");
  assert.ok(!/\.(innerHTML|insertAdjacentHTML)\b/.test(ui));
});

test("the page has a button to choose an image, a list of attached ones, and a place for what the server refused", () => {
  const html = builtHtml();
  assert.match(html, /<button[^>]*id="attach"[^>]*type="button"|<button[^>]*type="button"[^>]*id="attach"/);
  const input = /<input[^>]*id="attach-input"[^>]*>/.exec(html)?.[0] ?? "";
  assert.match(input, /type="file"/);
  assert.match(input, /multiple/);
  const accept = /accept="([^"]*)"/.exec(input)?.[1] ?? "";
  assert.deepEqual(accept.split(","), IMAGE_TYPES);
  assert.match(html, /id="attachments"/);
  assert.match(html, /id="prompt-problem"[^>]*role="alert"|role="alert"[^>]*id="prompt-problem"/);
  assert.match(html, /id="picker"/);
});

test("a chip's remove control is a button, so it is reached with Tab", () => {
  const ui = code("../kit/composer-ui.js");
  assert.match(ui, /el\(\s*["']button["'][^)]*Remove/);
});

test("the panel and the message box both say how to reach a waiting request without a mouse", () => {
  assert.match((code("view.js") + code("../kit/session.js")), /TO_REQUEST_CHORD/);
  const html = builtHtml();
  assert.match(html, /id="request-hint"/);
});

test("pastedImages: a pasted picture is taken, a paste with words is left alone", () => {
  const png = { type: "image/png" };
  const doc = { type: "text/plain" };
  assert.deepEqual(pastedImages([png], ["Files"]), [png]);
  assert.deepEqual(pastedImages([png, doc], ["Files"]), [png], "only the images of a mixed paste");
  assert.deepEqual(pastedImages([png], ["text/plain", "Files"]), [], "words on the clipboard paste as words");
  assert.deepEqual(pastedImages([], ["text/plain"]), []);
  assert.deepEqual(pastedImages(null, null), []);
});

// =====================================================================================================
// E5 of PLAN-2026-12-07: the session's status in the plain client (F23, F24, F26, F27). What each part
// says is in web/plain/status.js as plain functions, so it is all tested here without a page.
// =====================================================================================================


const TASKS = [
  { id: "1", text: "say-hi", status: "completed" },
  { id: "2", text: "say-ho", status: "in_progress" },
  { id: "3", text: "say-hum", status: "pending" },
];
const BACKGROUND = [
  { id: "b1", kind: "bash", label: "Run sleep 60 in background", running: true, startedAt: "2026-12-07T10:00:00.000Z" },
  { id: "b2", kind: "agent", label: "Look around the repo", running: false, startedAt: null },
  { id: "b3", kind: "monitor", label: "watch the build", running: true, startedAt: null },
];
const STATUS_STATE = {
  tasks: TASKS, background: BACKGROUND, context: { used: 24000, max: 200000, percent: 12 },
  usage: { costUsd: 0.0369, turns: 3 }, account: { plan: "Max" }, limits: null,
};
const EMPTY_STATUS = { tasks: [], background: [], context: null, usage: null, account: null, limits: null };

// ---- F24: the task list ---------------------------------------------------------------------------------

test("the task list: its progress in words, and each task with its status in words", () => {
  const p = S.taskProgress(TASKS);
  assert.deepEqual([p.total, p.done, p.doing, p.todo], [3, 1, 1, 1]);
  assert.match(p.words, /1 of 3 done/);
  assert.match(p.words, /1 in progress/);
  assert.match(p.words, /1 not started/);
  assert.deepEqual(S.taskRows(TASKS).map((r) => [r.text, r.words]), [["say-hi", "done"], ["say-ho", "in progress"], ["say-hum", "not started"]]);
  assert.deepEqual(S.taskRows(TASKS).map((r) => r.id), ["1", "2", "3"], "the agent's order");
  const all = S.taskProgress(TASKS.map((t) => ({ ...t, status: "completed" })));
  assert.match(all.words, /3 of 3 done/);
  assert.doesNotMatch(all.words, /0 in progress|0 not started/, "no noise about nothing");
});

test("the task list: no list is said so, and nothing that is not a list breaks it", () => {
  for (const none of [[], undefined, null]) {
    const p = S.taskProgress(none);
    assert.equal(p.total, 0);
    assert.match(p.words, /no task list/i);
    assert.deepEqual(S.taskRows(none), []);
  }
});

// ---- F23: background tasks --------------------------------------------------------------------------------

test("background tasks: running and ended are said in words, and only a running one of a live session can be stopped", () => {
  const rows = S.backgroundRows(BACKGROUND, { live: true });
  assert.deepEqual(rows.map((r) => r.id), ["b1", "b2", "b3"], "in the order they started");
  assert.deepEqual(rows.map((r) => r.status), ["running", "ended", "running"]);
  assert.deepEqual(rows.map((r) => r.canStop), [true, false, true]);
  assert.deepEqual(rows.map((r) => r.kindWords), ["shell command", "subagent", "monitor"], "a kind that is not known is shown as given");
  assert.match(rows[0].words, /running/i);
  assert.match(rows[1].words, /ended/i);
  assert.match(rows[0].started, /^started at \d\d:\d\d/);
  assert.match(rows[1].started, /start time not known/i);
  assert.equal(rows[0].label, "Run sleep 60 in background");
});

test("background tasks: in a session that is over, was read, or is out of reach, nothing is called running and nothing can be stopped", () => {
  const rows = S.backgroundRows(BACKGROUND, { live: false });
  assert.deepEqual(rows.map((r) => r.status), ["unfinished", "ended", "unfinished"]);
  assert.ok(rows.every((r) => !r.canStop && !r.running));
  assert.match(rows[0].words, /was running/i);
});

test("background tasks: the heading counts them, and says when there are none", () => {
  assert.match(S.backgroundHeading(S.backgroundRows(BACKGROUND, { live: true })), /3 background tasks, 2 running/);
  assert.match(S.backgroundHeading(S.backgroundRows([BACKGROUND[1]], { live: true })), /1 background task, none running/);
  assert.match(S.backgroundHeading([]), /no background tasks/i);
  assert.deepEqual(S.backgroundRows(undefined, { live: true }), []);
});

// ---- F26: context, compaction and clear -------------------------------------------------------------------

test("context: the numbers as the SDK reported them, and 'not known' when they are not", () => {
  assert.match(S.contextWords(null), /not known/i);
  assert.match(S.contextWords(undefined), /not known/i);
  const full = S.contextWords({ used: 24000, max: 200000, percent: 12 });
  assert.match(full, /24,000 of 200,000 tokens/);
  assert.match(full, /12%/);
  const noPercent = S.contextWords({ used: 24000, max: 200000 });
  assert.match(noPercent, /24,000 of 200,000 tokens/);
  assert.doesNotMatch(noPercent, /%/, "a percentage the SDK did not give is not made up");
  const noMax = S.contextWords({ used: 24000, max: null });
  assert.match(noMax, /24,000 tokens/);
  assert.match(noMax, /size of the window.*not (known|reported)/i);
  assert.doesNotMatch(noMax, /\d of \d/);
  assert.match(S.contextWords({ used: 0, max: 1000 }), /0 of 1,000/);
});

test("compaction and clear markers: what happened, with the numbers Claude Code gave, in words", () => {
  const manual = S.markerWords({ id: "k1", type: "compacted", trigger: "manual", before: 80000, after: 24000, ts: null });
  assert.match(manual.head, /compacted/i);
  assert.match(manual.detail, /manual/i);
  assert.match(manual.detail, /80,000/);
  assert.match(manual.detail, /24,000/);
  const auto = S.markerWords({ id: "k2", type: "compacted", trigger: "auto", before: 90000, after: 30000, ts: null });
  assert.match(auto.detail, /automatic/i);
  const unknown = S.markerWords({ id: "k3", type: "compacted", trigger: null, before: null, after: null, ts: null });
  assert.match(unknown.head, /compacted/i);
  assert.match(unknown.detail, /not known/i);
  assert.doesNotMatch(unknown.detail, /null|NaN|undefined/);
  const cleared = S.markerWords({ id: "k4", type: "cleared", ts: null });
  assert.match(cleared.head, /cleared/i);
  assert.match(cleared.detail, /new conversation|no longer/i);
});

// ---- F27: cost, plan, limits --------------------------------------------------------------------------------

test("cost is not shown: it depends on the plan and the model, so no figure is given anywhere", () => {
  assert.equal(S.costWords, undefined);
  const line = S.statusSummary(STATUS_STATE, { live: true, sinceClear: true });
  assert.doesNotMatch(line, /\$|cost|estimate/i);
});

test("limits, readable: each limit in words with a percentage and when it resets; an unknown shape is shown as given", () => {
  const when = (d) => d.toISOString().slice(0, 16);
  assert.deepEqual(S.limitsReadable({ text: "seven_day: allowed_warning, utilization 0.66, resets 2026-12-13T21:00:00.000Z" }, { when }), ["Weekly limit: 66% used. Resets 2026-12-13T21:00."]);
  assert.deepEqual(S.limitsReadable({ text: "five_hour: rejected, using overage, resets 2026-12-08T12:00:00Z; seven_day_opus: allowed, utilization 0.1" }, { when }), [
    "5-hour limit reached. Using extra usage. Resets 2026-12-08T12:00.",
    "Weekly Opus limit: 10% used.",
  ]);
  assert.deepEqual(S.limitsReadable({ text: "something else entirely" }), ["something else entirely"], "never guessed at");
  assert.ok(!/[‮\u0007]/.test(S.limitsReadable({ text: "odd ‮text\u0007" })[0]), "bidi and control characters are made visible");
  assert.equal(S.limitsReadable(null), null);
  assert.doesNotMatch(S.limitsReadable({ text: "seven_day: allowed_warning, utilization 0.66" })[0], /seven_day|allowed_warning|0\.66/);
});

test("plan: the plan name and nothing else about the account, whatever the object carries", () => {
  assert.equal(S.planWords({ plan: "Max" }), "Plan: Max");
  assert.match(S.planWords(null), /not known/i);
  const leaky = S.planWords({ plan: "Max", email: "someone@example.test", organization: "Acme Org", orgId: "o-1", accountUuid: "u-1" });
  assert.equal(leaky, "Plan: Max");
  assert.ok(!JSON.stringify(S.statusSummary({ ...STATUS_STATE, account: { plan: "Max", email: "someone@example.test", organization: "Acme Org" } }, { live: true })).match(/someone@|Acme/));
});

test("limits: Claude Code's text exactly as given, uninterpreted; nothing when there is none", () => {
  const text = "five_hour: allowed_warning, utilization 0.92, resets 2026-12-07T12:00:00Z";
  assert.equal(S.limitsText({ text }), text);
  const odd = "  <b>odd</b> text & more \n second line  ";
  assert.equal(S.limitsText({ text: odd }), odd, "not trimmed, not turned into anything");
  assert.equal(S.limitsText(null), null);
  assert.equal(S.limitsText({}), null);
  assert.doesNotMatch(S.statusSummary({ ...STATUS_STATE, limits: { text } }, { live: true }), /92%|warning/i, "the summary does not interpret it");
});

// ---- the one line, and the key that opens the rest ------------------------------------------------------------------

test("the status line: what is known, in words, and 'context not known' when it is not", () => {
  const line = S.statusSummary(STATUS_STATE, { live: true });
  assert.match(line, /^Status \(t to open or close\)/);
  assert.match(line, /tasks 1 of 3 done/);
  assert.match(line, /2 background tasks running/);
  assert.match(line, /context 12%/);
  assert.doesNotMatch(line, /\$|estimate/);
  assert.match(line, /plan Max/);

  const bare = S.statusSummary(EMPTY_STATUS, { live: true });
  assert.match(bare, /context not known/);
  assert.doesNotMatch(bare, /tasks|background|\$/);
  assert.match(S.statusSummary({ ...EMPTY_STATUS, context: { used: 5000, max: null } }, { live: true }), /context 5,000 tokens/);
  assert.match(S.statusSummary({ ...EMPTY_STATUS, background: [BACKGROUND[1]] }, { live: true }), /1 background task, none running/);
  assert.match(S.statusSummary(STATUS_STATE, { live: false }), /background tasks: not known to be running/i);
});

test("the status is shown for a live session always, and for a session that was read only when it has something to show", () => {
  assert.equal(S.hasStatus(EMPTY_STATUS), false);
  for (const patch of [{ tasks: TASKS }, { background: BACKGROUND }, { context: { used: 1, max: null } }, { usage: { costUsd: 0, turns: 0 } }, { account: { plan: "Pro" } }, { limits: { text: "x" } }]) {
    assert.equal(S.hasStatus({ ...EMPTY_STATUS, ...patch }), true, Object.keys(patch)[0]);
  }
});

test("t opens the status, only on a session's screen, outside a box, on its own; and it is the only key that does", () => {
  const ctx = { inField: false, inSession: true, hasStatus: true };
  assert.equal(S.statusKey(key("t"), ctx), "to-status");
  assert.equal(S.statusKey(key("t"), { ...ctx, hasStatus: false }), null, "nothing to go to");
  assert.equal(S.statusKey(key("t"), { ...ctx, inSession: false }), null);
  assert.equal(S.statusKey(key("t"), { ...ctx, inField: true }), null, "typing a t is typing");
  for (const extra of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }, { shiftKey: true }, { repeat: true }, { isComposing: true }]) assert.equal(S.statusKey(key("t", extra), ctx), null, JSON.stringify(extra));
  for (const k of "abcdefghijklmnopqrsuvwxyz0123456789/.,;'-=[]".split("").concat(["Enter", " ", "Tab", "Escape", "Delete", "Backspace", "ArrowDown"])) assert.equal(S.statusKey(key(k), ctx), null, `${k} opens nothing`);
});

// ---- stop, compact, clear: never one key, always a second deliberate step ---------------------------------------------------

test("no single key stops a task, compacts or clears: every key the page knows gives a command that only moves or answers", () => {
  const request = toolRequest();
  const forbidden = /stop|compact|clear/i;
  const keys = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789/.,;'-=[]".split("").concat(["Enter", " ", "Tab", "Escape", "Delete", "Backspace", "ArrowDown", "ArrowUp", "Home", "End"]);
  for (const k of keys) {
    for (const mods of [{}, { ctrlKey: true }, { shiftKey: true }, { altKey: true }, { metaKey: true }]) {
      const e = key(k, mods);
      const answers = [
        keyCommand(e, { request, inField: false, inSession: true, ...idle }),
        keyCommand(e, { request: null, inField: false, inSession: true, ...idle }),
        screenKey(e, { inField: false, inSession: true, hasAgents: true }),
        S.statusKey(e, { inField: false, inSession: true, hasStatus: true }),
        listKey(e, { inField: false, onRow: true }),
        boxKeyAction(e, { visible: false, count: 0, loading: false }),
      ];
      for (const a of answers) if (a !== null) assert.doesNotMatch(String(a), forbidden, `${k} ${JSON.stringify(mods)} -> ${a}`);
    }
  }
});

test("a stop, a compact or a clear is asked, then confirmed by a second press on the very same thing; anything else runs nothing", () => {
  const ask = S.confirmStep(null, { do: "ask", kind: "stop", id: "b1" });
  assert.deepEqual(ask, { pending: { kind: "stop", id: "b1" }, run: null }, "the first press only asks");
  const yes = S.confirmStep(ask.pending, { do: "yes", kind: "stop", id: "b1" });
  assert.deepEqual(yes, { pending: null, run: { kind: "stop", id: "b1" } });

  assert.equal(S.confirmStep(null, { do: "yes", kind: "stop", id: "b1" }).run, null, "a confirm nobody asked for does nothing");
  const other = S.confirmStep(ask.pending, { do: "yes", kind: "stop", id: "b3" });
  assert.equal(other.run, null, "another task's confirm does not stop this one");
  assert.deepEqual(other.pending, ask.pending);
  assert.equal(S.confirmStep(ask.pending, { do: "yes", kind: "clear" }).run, null, "nor a different kind");
  assert.deepEqual(S.confirmStep(ask.pending, { do: "no" }), { pending: null, run: null });
  assert.deepEqual(S.confirmStep(ask.pending, { do: "ask", kind: "clear" }), { pending: { kind: "clear", id: null }, run: null }, "asking again replaces the question");
  assert.equal(S.confirmStep(S.confirmStep(null, { do: "ask", kind: "compact" }).pending, { do: "yes", kind: "compact" }).run.kind, "compact");
  assert.equal(S.confirmStep(null, { do: "nonsense" }).run, null);
  assert.equal(S.confirmStep(undefined, undefined).run, null);
});

test("compact and clear send exactly /compact and /clear, and only when the session is live and not working", () => {
  assert.equal(S.statusCommand("compact"), "/compact");
  assert.equal(S.statusCommand("clear"), "/clear");
  assert.equal(S.statusCommand("stop"), null, "stopping a task is not a prompt");
  assert.equal(S.statusCommand("login"), null);
  assert.equal(S.statusCommand(undefined), null);
  assert.equal(S.mayRunCommand({ live: true, turnActive: false }).ok, true);
  const busy = S.mayRunCommand({ live: true, turnActive: true });
  assert.equal(busy.ok, false);
  assert.match(busy.why, /working|turn/i);
  const away = S.mayRunCommand({ live: false, turnActive: false });
  assert.equal(away.ok, false);
  assert.match(away.why, /live|session/i);
});

test("the question before each of the three says what it will do, and its buttons say what they press", () => {
  const stop = S.confirmWords("stop", { label: "Run sleep 60 in background" });
  assert.match(stop.question, /Run sleep 60 in background/);
  assert.match(stop.question, /stop/i);
  assert.match(stop.yes, /stop/i);
  assert.match(stop.no, /keep/i);
  const compact = S.confirmWords("compact");
  assert.match(compact.question, /\/compact/);
  assert.equal(compact.yes, "Send /compact");
  const clear = S.confirmWords("clear");
  assert.match(clear.question, /\/clear/);
  assert.match(clear.question, /new conversation|no longer/i);
  assert.equal(clear.yes, "Send /clear");
  assert.match(clear.no, /cancel|keep/i);
});

// ---- the page ------------------------------------------------------------------------------------------------------------

test("the page: the status sits above the conversation, the request below it and before the message box", () => {
  const html = builtHtml();
  const at = (s) => html.indexOf(s);
  for (const id of ["bar", "statuspanel", "log", "request", "promptform"]) assert.ok(at(`id="${id}"`) > 0, id);
  assert.ok(at('id="bar"') < at('id="statuspanel"') && at('id="statuspanel"') < at('id="log"'), "the status is above the log");
  assert.ok(at('id="log"') < at('id="request"') && at('id="request"') < at('id="promptform"'));
  assert.match(html, /<details[^>]*id="statuspanel"/, "it is a closed list that opens with Enter or Space");
  assert.match(html, /id="limits"/);
});

test("the page: compaction and clear markers are drawn in the log, in words, from createElement", () => {
  const view = (code("view.js") + code("../kit/session.js"));
  assert.match(view, /case\s+["']compacted["']/);
  assert.match(view, /case\s+["']cleared["']/);
  assert.match(view, /markerWords\(/);
});

test("the page: stopping a task goes through the store, compact and clear through the prompt, and only after the second press", () => {
  const main = code("main.js");
  assert.match(main, /store\.commands\.stopTask\(/);
  assert.match(main, /store\.commands\.prompt\(/);
  assert.ok(!/["']\/(compact|clear)["']/.test(main + (code("view.js") + code("../kit/session.js"))), "the two commands are named in status.js alone");
  const view = (code("view.js") + code("../kit/session.js"));
  assert.match(view, /answerStep\(/);
  assert.match(view, /actions\.stopTask\(/);
  assert.match(view, /actions\.sendCommand\(/);
  assert.match(view, /statusCommand\(/);
});

test("the page: the account's email and organisation are never read anywhere in the client", () => {
  const KIT_DIR = path.join(ROOT, "web", "kit"); // PLAN-2026-12-08-2, E2: the kit is client code too
  const files = [path.join(ROOT, "web", "store.js"), ...[PLAIN, KIT_DIR].flatMap((dir) => fs.readdirSync(dir).filter((f) => f.endsWith(".js") || f.endsWith(".html")).map((f) => path.join(dir, f)))];
  for (const file of files) {
    const text = fs.readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/<!--[\s\S]*?-->/g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
    assert.doesNotMatch(text, /\bemail\b|organi[sz]ation|\borgId\b|accountUuid/i, path.relative(ROOT, file));
  }
});

test("the style: a waiting request has its own scroll area and a footer for its buttons, and the status gives way to it", () => {
  const css = fs.readFileSync(path.join(PLAIN, "style.css"), "utf8");
  assert.match(css, /\.request-body\s*\{[^}]*overflow:\s*auto/, "what is long scrolls inside the request, above its buttons");
  assert.match(css, /\.request-foot\s*\{[^}]*flex:\s*0 0 auto/, "the buttons are a footer that is never scrolled away or covering anything");
  assert.doesNotMatch(css, /position:\s*sticky/, "no bar floats over the request's own heading or subject");
  const cap = /body:has\(\.request:not\(\[hidden\]\)\)\s+\.statuspanel\s*\{[^}]*max-height:\s*(\d+)vh/.exec(css);
  assert.ok(cap, "a rule caps the status while a request is waiting");
  assert.ok(Number(cap[1]) <= 15, `capped at ${cap[1]}vh`);
  assert.match(css, /(?:^|\n)\.statuspanel\s*\{[^}]*flex:\s*0 1 auto/, "the status can shrink when the window is short");
  assert.match(css, /body:has\(\.request:not\(\[hidden\]\)\)\s+\.request\s*\{[^}]*min-height:/, "a waiting request keeps a floor of height, so nothing squeezes it away");
});

// ---- E4 fix round 1 ------------------------------------------------------------------------------------------------
// New functions are reached through a namespace (and a dynamic import) so that a missing one fails its own test only.

import * as Cmp from "../web/plain/composer.js";

/** The smallest page that can carry events: nodes with a parent, bubbling events, and an active element. */
function fakePage() {
  class Node {
    constructor(name, parent = null) {
      this.name = name;
      this.parentNode = parent;
      this.listeners = {};
    }
    contains(n) {
      for (let x = n; x; x = x.parentNode) if (x === this) return true;
      return false;
    }
    addEventListener(type, fn) {
      (this.listeners[type] ??= []).push(fn);
    }
    dispatch(type, extra = {}) {
      const e = { type, target: this, ...extra };
      for (let n = this; n; n = n.parentNode) for (const fn of n.listeners[type] ?? []) fn(e);
      return e;
    }
  }
  const body = new Node("body");
  const panel = new Node("request panel", body);
  const form = new Node("form", body);
  const box = new Node("box", form);
  const picker = new Node("picker", form);
  const option = new Node("option", picker);
  const remove = new Node("remove", form);
  const attach = new Node("attach", form);
  const send = new Node("send", form);
  const doc = { activeElement: body };
  let t = 0;
  return { body, panel, form, box, option, remove, attach, send, doc, now: () => t, at: (ms) => void (t = ms) };
}

const composerControls = (p) => [["the message box", p.box], ["a choice in the picker", p.option], ["a chip's Remove", p.remove], ["Attach", p.attach], ["Send", p.send]];

test("y and n never answer while focus is anywhere inside the message form", async () => {
  const { createTyping, pageKey } = await import("../web/plain/typing.js");
  const p = fakePage();
  const typing = createTyping({ form: p.form, doc: p.doc, now: p.now });
  p.at(60_000); // the last key is long ago
  const ctx = { typing, request: toolRequest(), inSession: true, isField: (n) => n === p.box };
  for (const [what, node] of composerControls(p)) {
    p.doc.activeElement = node;
    for (const k of ["y", "n", "Y"]) assert.equal(pageKey(key(k, { target: node }), ctx), null, `${k} on ${what}`);
  }
  p.doc.activeElement = p.body;
  assert.equal(pageKey(key("y", { target: p.body }), ctx), "allow", "elsewhere on the page it still answers");
  assert.equal(pageKey(key("n", { target: p.panel }), ctx), "deny");
});

test("the example from the review: press Remove, resume typing, press y: nothing is allowed", async () => {
  const { createTyping, pageKey } = await import("../web/plain/typing.js");
  const p = fakePage();
  const typing = createTyping({ form: p.form, doc: p.doc, now: p.now });
  const ctx = { typing, request: toolRequest(), inSession: true, isField: (n) => n === p.box };
  p.at(0);
  p.doc.activeElement = p.remove;
  p.remove.dispatch("keydown", { key: "Enter" });
  p.doc.activeElement = p.attach; // focus moved on to the next control
  p.at(3000);
  assert.equal(pageKey(key("y", { target: p.attach }), ctx), null);
});

test("keys and focus moves inside the form count as box keys for the 2 second window", async () => {
  const { createTyping, pageKey } = await import("../web/plain/typing.js");
  for (const [what, fire] of [["a key on Remove", (p) => p.remove.dispatch("keydown", { key: "Enter" })], ["input in the box", (p) => p.box.dispatch("input")], ["focus arriving on Attach", (p) => p.attach.dispatch("focusin")], ["a key on Send", (p) => p.send.dispatch("keydown", { key: "Tab" })]]) {
    const p = fakePage();
    const typing = createTyping({ form: p.form, doc: p.doc, now: p.now });
    const ctx = { typing, request: toolRequest(), inSession: true, isField: () => false };
    p.at(10_000);
    fire(p);
    p.doc.activeElement = p.body; // Tab took the focus out of the form
    p.at(10_000 + KEY_WINDOW_MS - 1);
    assert.equal(pageKey(key("y", { target: p.body }), ctx), null, `${what}: just inside the window`);
    p.at(10_000 + KEY_WINDOW_MS);
    assert.equal(pageKey(key("y", { target: p.body }), ctx), "allow", `${what}: window over`);
  }
});

test("a key outside the form does not start the window", async () => {
  const { createTyping } = await import("../web/plain/typing.js");
  const p = fakePage();
  const typing = createTyping({ form: p.form, doc: p.doc, now: p.now });
  p.at(5000);
  p.panel.dispatch("keydown", { key: "x" });
  assert.ok(typing.sinceKey() >= KEY_WINDOW_MS);
});

test("keyCommand: a composer control blocks y and n, and leaves r and / alone", () => {
  const ctx = { request: toolRequest(), inField: false, inComposer: true, sinceBoxKeyMs: Infinity, inSession: true };
  assert.equal(keyCommand(key("y"), ctx), null);
  assert.equal(keyCommand(key("n"), ctx), null);
  assert.equal(keyCommand(key("r"), ctx), "to-request");
  assert.equal(keyCommand(key("/"), ctx), "to-prompt");
  assert.equal(keyCommand(key(".", { ctrlKey: true }), ctx), "to-request");
  assert.equal(keyCommand(key("y"), { ...ctx, inComposer: false }), "allow");
});

test("what is passed to mayTakeFocus is whether the box or anything in its form has focus", async () => {
  const { createTyping } = await import("../web/plain/typing.js");
  const p = fakePage();
  const typing = createTyping({ form: p.form, doc: p.doc, now: p.now });
  for (const [what, node] of composerControls(p)) {
    p.doc.activeElement = node;
    assert.equal(typing.hasFocus(), true, what);
    assert.equal(mayTakeFocus({ boxFocused: typing.hasFocus() }), false, `${what}: a request must not take the focus`);
  }
  for (const node of [p.body, p.panel, null]) {
    p.doc.activeElement = node;
    assert.equal(typing.hasFocus(), false);
    assert.equal(mayTakeFocus({ boxFocused: typing.hasFocus() }), true);
  }
  const view = (code("view.js") + code("../kit/session.js"));
  assert.match(view, /mayTakeFocus\(\s*\{\s*boxFocused:\s*typing\.hasFocus\(\)\s*\}\s*\)/, "the view asks the form's focus, not just the box's");
  assert.ok(!/activeElement\s*===\s*nodes\.prompt/.test(view), "and no longer compares with the box alone");
  assert.match(view, /pageKey\(/, "page keys go through the form-aware function");
});

test("the stay note no longer says Tab, then r (a picker would take the Tab)", () => {
  const view = (code("view.js") + code("../kit/session.js"));
  assert.ok(!/Tab, then r/.test(view));
  assert.match(view, /class:\s*"stayed"[^\n]*TO_REQUEST_CHORD/);
});

test("after Remove and after the file chooser closes, the focus returns to the message box", () => {
  const ui = code("../kit/composer-ui.js");
  const remove = /remove\.addEventListener\("click"[\s\S]*?\n {6}\}\);/.exec(ui)?.[0] ?? "";
  assert.match(remove, /nodes\.prompt\.focus\(\)/);
  assert.ok(!/rest\[/.test(remove), "not on to the next Remove");
  const change = /attachInput\.addEventListener\("change"[\s\S]*?\n {2}\}\);/.exec(ui)?.[0] ?? "";
  assert.match(change, /nodes\.prompt\.focus\(\)/);
  assert.match(ui, /attachInput\.addEventListener\("cancel"[\s\S]{0,120}nodes\.prompt\.focus\(\)/, "a chooser that is cancelled too");
});

test("a refused send puts its words back in front of what was typed since, and drops neither", () => {
  assert.deepEqual(Cmp.mergeRefused("hello", "", 0), { text: "hello", cursor: 5 });
  const m = Cmp.mergeRefused("hello", "new words", 4);
  assert.ok(m.text.startsWith("hello"));
  assert.ok(m.text.endsWith("new words"));
  assert.equal(m.text.slice(m.cursor), "words", "the cursor stays where it was in the new text");
  assert.equal(Cmp.mergeRefused("/doctor", "x", 1).text.startsWith("/doctor"), true);
  assert.equal(Cmp.mergeRefused("", "typed", 5).text, "typed");
  assert.ok(Cmp.mergeRefused("a\n", "b", 0).text.includes("a\n") && Cmp.mergeRefused("a\n", "b", 0).text.includes("b"));
  const main = code("main.js");
  assert.ok(!/if\s*\(\s*!box\.value\s*\)/.test(main), "main.js restores whether or not the box is empty");
  assert.match(code("../kit/composer-ui.js"), /mergeRefused\(/);
});

test("commands: a name that starts with _ goes last, and never first for a bare /", () => {
  const rows = [{ name: "_internal" }, { name: "zebra" }, { name: "alpha" }, { name: "__x" }];
  assert.deepEqual(names(Cmp.commandChoices(rows, "")), ["alpha", "zebra", "__x", "_internal"]);
  assert.deepEqual(names(Cmp.commandChoices([{ name: "_clx" }, { name: "zzz", description: "cl is at the start of this" }, { name: "clear" }], "cl")), ["clear", "zzz", "_clx"]);
  assert.deepEqual(names(Cmp.commandChoices(rows, "_i")), ["_internal"], "asking for it by its _ finds it");
});

test("commands: in a match group the shorter name comes first; prefix, then substring, then description", () => {
  const rows = [{ name: "claude-api" }, { name: "clear" }, { name: "cleanup-all" }, { name: "xclaim" }, { name: "other", description: "clip things" }];
  assert.deepEqual(names(Cmp.commandChoices(rows, "cl")), ["clear", "claude-api", "cleanup-all", "xclaim", "other"]);
  assert.deepEqual(names(Cmp.commandChoices(rows, "claim")), ["xclaim"]);
});

test("commands: a description counts only for 4 or more characters, or at the start of one of its words", () => {
  const rows = [{ name: "x", description: "Search the web" }];
  assert.deepEqual(names(Cmp.commandChoices(rows, "ea")), [], "inside a word, two letters: no");
  assert.deepEqual(names(Cmp.commandChoices(rows, "we")), ["x"], "the start of a word: yes");
  assert.deepEqual(names(Cmp.commandChoices(rows, "arch")), ["x"], "four letters: anywhere");
  assert.deepEqual(names(Cmp.commandChoices(rows, "ar")), [], "three or fewer, not at a word start");
  assert.deepEqual(names(Cmp.commandChoices(rows, "ARC")), [], "case does not matter, and 'arc' is inside 'Search'");
  assert.deepEqual(names(Cmp.commandChoices(rows, "se")), ["x"]);
});

const TRICKY = "gp‮exe.txt";
const bidi = /[‪-‮⁦-⁩]/;
const controls = /[\u0000-\u001F\u007F-\u009F]/;

test("displayed names lose bidi and control characters; what is inserted stays the real name", () => {
  const shown = Cmp.displayName(TRICKY);
  assert.ok(!bidi.test(shown), shown);
  assert.ok(shown.includes("�") || shown.includes("□") || /\?|<|\[/.test(shown), "a visible placeholder stands in");
  assert.equal(Cmp.displayName("naïve résumé 日本語 🎉.png"), "naïve résumé 日本語 🎉.png", "ordinary names are untouched");
  for (const ch of ["‪", "‫", "‬", "‭", "‮", "⁦", "⁧", "⁨", "⁩", "\u0000", "\u0007", "\u001B", "\u007F", "\u0085", "\u009B", "\n", "\t"]) {
    const s = Cmp.displayName(`a${ch}b`);
    assert.ok(!bidi.test(s) && !controls.test(s), JSON.stringify(ch));
    assert.ok(s.startsWith("a") && s.endsWith("b") && s.length >= 3);
  }
  const [c] = Cmp.commandChoices([{ name: `x${"‮"}y`, description: "d‮e", argumentHint: "<a‮b>" }], "");
  assert.ok(!bidi.test(c.label) && !bidi.test(c.description));
  assert.equal(c.insert, "/x‮y", "inserted as it really is");
  assert.equal(c.name, "x‮y");
  const files = Cmp.fileChoices([`src/${TRICKY}`]);
  assert.ok(!bidi.test(files[0].label));
  assert.equal(files[0].value, `@src/${TRICKY}`);
  assert.ok(!bidi.test(Cmp.checkAttach([], { name: TRICKY, mediaType: "text/plain", bytes: 5 }).why), "the problem text");
  assert.ok(!bidi.test(Cmp.pickerWords({ kind: "file", count: 0, loading: false, error: null, truncated: false, query: TRICKY })));
  assert.ok(!bidi.test(Cmp.removeLabel({ name: TRICKY, mediaType: "image/png", bytes: 9 }, 0, 1)), "the aria-label");
});

test("announcements: a text is written only when it changed", () => {
  let writes = 0;
  const node = { _t: "", get textContent() { return this._t; }, set textContent(v) { writes++; this._t = v; } };
  assert.equal(Cmp.setTextIfChanged(node, "one"), true);
  assert.equal(Cmp.setTextIfChanged(node, "one"), false);
  assert.equal(Cmp.setTextIfChanged(node, "two"), true);
  assert.equal(writes, 2);
  const ui = code("../kit/composer-ui.js");
  assert.match(ui, /setTextIfChanged\(nodes\.pickerWords/);
  assert.match((code("view.js") + code("../kit/session.js")), /setTextIfChanged\(nodes\.requestHint/);
});

test("picker rows are rebuilt only when the rows change; moving the choice updates in place", () => {
  const a = [{ value: "/a", label: "/a", note: "x" }, { value: "/b", label: "/b", note: "" }];
  assert.equal(Cmp.rowsSignature(a), Cmp.rowsSignature(a.map((r) => ({ ...r }))));
  assert.notEqual(Cmp.rowsSignature(a), Cmp.rowsSignature([a[1], a[0]]));
  assert.notEqual(Cmp.rowsSignature(a), Cmp.rowsSignature([a[0]]));
  assert.notEqual(Cmp.rowsSignature(a), Cmp.rowsSignature([a[0], { ...a[1], note: "y" }]));
  const ui = code("../kit/composer-ui.js");
  assert.match(ui, /rowsSignature\(/);
});

test("chips with the same name get Remove labels that tell them apart", () => {
  const same = { name: "image.png", mediaType: "image/png", bytes: 100 };
  const labels = [0, 1, 2].map((i) => Cmp.removeLabel(same, i, 3));
  assert.equal(new Set(labels).size, 3);
  for (const l of labels) assert.match(l, /^Remove /);
  assert.match(labels[1], /2 of 3/);
});

test("the looking-for-files line says Esc closes it", () => {
  assert.match(Cmp.pickerWords({ kind: "file", count: 0, loading: true, error: null, truncated: false, query: "a" }), /Esc/);
});

test("Esc closes a picker; typing more in that word opens it again, moving the cursor does not", () => {
  let p = Cmp.pickerUpdate(closedPicker, "/co", 3);
  p = pickerDismiss(p);
  assert.equal(Cmp.pickerUpdate(p, "/co", 3).trigger, null, "nothing changed");
  assert.equal(Cmp.pickerUpdate(p, "/co", 2).trigger, null, "the cursor moved inside the word");
  assert.equal(Cmp.pickerUpdate(p, "/con", 4, { typed: true }).trigger?.query, "con", "a character typed");
  assert.equal(Cmp.pickerUpdate(p, "/c", 2, { typed: true }).trigger?.query, "c", "or deleted: the text changed");
  assert.equal(Cmp.pickerUpdate(p, "/con ", 5, { typed: true }).trigger, null, "typing a space leaves the word");
  let f = pickerDismiss(Cmp.pickerUpdate(closedPicker, "see @sr", 7));
  assert.equal(Cmp.pickerUpdate(f, "see @src", 8).trigger, null);
  assert.equal(Cmp.pickerUpdate(f, "see @src", 8, { typed: true }).trigger?.kind, "file");
  assert.match(code("../kit/composer-ui.js"), /typed:\s*true/, "the input event says it was typing");
});

test("the Attach button's count comes from the limit", () => {
  assert.equal(Cmp.attachLabel(0), "Attach image");
  assert.equal(Cmp.attachLabel(2), `Attach another image (2 of ${MAX_IMAGES})`);
  assert.ok(!/of 5/.test(code("../kit/composer-ui.js")), "no 5 written into the view");
});

test("a dropped folder is refused with the word folder, and the images beside it are kept", () => {
  const png = { name: "a.png", type: "image/png", size: 5 };
  const dir = { name: "photos", type: "", size: 0 };
  const { files, folders } = Cmp.splitDropped([{ file: png, isDirectory: false }, { file: dir, isDirectory: true }]);
  assert.deepEqual(files, [png]);
  assert.deepEqual(folders, ["photos"]);
  assert.match(Cmp.folderWhy("photos"), /folder/);
  assert.match(Cmp.folderWhy("photos"), /photos/);
  assert.match(code("../kit/composer-ui.js"), /splitDropped\(/);
});

// =====================================================================================================
// E5 fix round 1: the status read in a short window, `t` as a toggle, words that do not mislead, outside text
// made safe to show, the confirm step held against a double click, and a page that at least parses.
// =====================================================================================================

test("every file of the plain client parses: a duplicate declaration or a stray token is a blank page, and shows here", async () => {
  const files = [path.join(ROOT, "web", "store.js"), ...fs.readdirSync(PLAIN).filter((f) => f.endsWith(".js")).map((f) => path.join(PLAIN, f))];
  assert.ok(files.length >= 10);
  for (const file of files) {
    try {
      await import(pathToFileURL(file).href);
    } catch (err) {
      // Running a file that wants a page (document, window) is not what is checked: only that it was read.
      assert.ok(!(err instanceof SyntaxError), `${path.relative(ROOT, file)}: ${err.message}`);
    }
  }
});

test("the style: an open status takes up to half the window when nothing waits, and the short-window savings do not wait for a request", () => {
  const css = fs.readFileSync(path.join(PLAIN, "style.css"), "utf8");
  const open = /\.statuspanel\[open\]\s*\{[^}]*max-height:\s*(\d+)vh/.exec(css);
  assert.ok(open && Number(open[1]) >= 45 && Number(open[1]) <= 50, "about half the window");
  const short = /@media\s*\(max-height:\s*700px\)\s*\{([\s\S]*?)\n\}/.exec(css);
  assert.ok(short, "a rule for windows under 700px");
  assert.match(short[1], /(?:^|\n)\s*\.promptform textarea\s*\{[^}]*height/, "the box is two rows, whether or not a request waits");
  assert.match(short[1], /(?:^|\n)\s*#prompt-help\s*\{[^}]*display:\s*none/, "and its help line waits, whether or not a request waits");
  assert.match(css, /\.statuspanel:not\(\[open\]\)\s*\{[^}]*overflow:\s*hidden/, "a closed status is one line, with no scrollbar of its own");
});

test("the request is a body that scrolls and a footer that does not: splitActions", () => {
  const kids = [{ n: "h2" }, { n: "what" }, { n: "actions", actions: true }, { n: "suggestions" }, { n: "keys" }];
  const { body, foot } = splitActions(kids, (k) => Boolean(k.actions));
  assert.deepEqual(body.map((k) => k.n), ["h2", "what", "suggestions", "keys"], "the heading and the subject stay in the body, in order");
  assert.deepEqual(foot.map((k) => k.n), ["actions"]);
  assert.deepEqual(splitActions([], () => true), { body: [], foot: [] });
  assert.deepEqual(splitActions(undefined, () => true), { body: [], foot: [] });
  const two = splitActions([{ a: 1, actions: true }, { a: 2 }, { a: 3, actions: true }], (k) => Boolean(k.actions));
  assert.deepEqual(two.foot.map((k) => k.a), [1, 3], "all the answer buttons, in order");
});

test("t is a toggle: it opens the status and goes to it, and closes it and goes back to the message box; it is left alone while a request has the focus", () => {
  const ctx = { inField: false, inSession: true, hasStatus: true };
  assert.equal(S.statusKey(key("t"), { ...ctx, inRequest: true }), null, "a t with the keyboard on the request is not for the status");
  assert.equal(S.statusKey(key("t"), { ...ctx, inRequest: false }), "to-status");
  assert.deepEqual(S.statusToggle({ open: false, hasPrompt: true }), { open: true, focus: "summary" });
  assert.deepEqual(S.statusToggle({ open: true, hasPrompt: true }), { open: false, focus: "prompt" });
  assert.deepEqual(S.statusToggle({ open: true, hasPrompt: false }), { open: false, focus: "summary" }, "a session that is only read has no box to return to");
});

test("the summary says how to open and close the status, and the opened status says it again", () => {
  const line = S.statusSummary(STATUS_STATE, { live: true });
  assert.match(line, /^Status \(t[^)]*open[^)]*close[^)]*\)/i);
  assert.match(S.closeHint(), /\bt\b/);
  assert.match(S.closeHint(), /Enter|Space/);
  assert.match(S.closeHint(), /close/i);
});

test("context: the line is Claude Code's own reading, and the words say it can differ from a compaction marker's count", () => {
  const note = S.contextNote();
  assert.match(note, /Claude Code/);
  assert.match(note, /own (reading|figure|count)/i);
  assert.match(note, /compaction/i);
  assert.match(note, /after/i);
  assert.match(note, /differ/i);
});

test("outside text in the status (task text, background labels, limits) is shown with bidi and control characters made visible", () => {
  const evil = "run ‮txt.exe‬ and \u0007bell‏";
  const shown = (t) => !/[\u0000-\u001F‪-‮​-‏⁦-⁩]/.test(t);
  const tasks = S.taskRows([{ id: "1", text: evil, status: "pending" }]);
  assert.ok(shown(tasks[0].text), tasks[0].text);
  assert.match(tasks[0].text, /�/);
  const bg = S.backgroundRows([{ id: "b", kind: "bash", label: `${evil}\nsecond line`, running: true, startedAt: null, note: evil }], { live: true });
  assert.ok(shown(bg[0].label), "one line, nothing hidden");
  assert.ok(bg[0].note && shown(bg[0].note));
  const limits = { text: `five_hour ${evil}\nresets later` };
  assert.ok(shown(S.limitsShown(limits).replace(/\n/g, " ")));
  assert.match(S.limitsShown(limits), /\n/, "its own lines stay lines");
  assert.equal(S.limitsText(limits), limits.text, "what was given is still what was given");
  assert.equal(S.limitsShown(null), null);
  assert.equal(S.limitsShown({}), null);
});

test("the rate-limit line is one line, clamped, prefixed as given; the whole text is in the status body", () => {
  const long = `five_hour: allowed_warning ${"and more words ".repeat(60)}`;
  const line = S.limitsLine({ text: long });
  assert.ok(line.length <= 241, `${line.length}`);
  assert.match(line, /…$/);
  assert.ok(long.startsWith(line.slice(0, -1)), "a verbatim start, cut, not reworded");
  assert.doesNotMatch(line, /\n/);
  assert.equal(S.limitsLine({ text: "short text" }), "short text", "nothing cut when it fits");
  assert.equal(S.limitsLine({ text: "two\nlines" }), "two lines", "the one-line form joins its lines");
  assert.equal(S.limitsLine(null), null);
  assert.equal(S.LIMITS_PREFIX, "Usage:");
});

test("a background task that cairn lost track of says so in words", () => {
  const rows = S.backgroundRows([{ id: "b", kind: "bash", label: "x", running: false, startedAt: null, note: "Claude Code stopped while it ran." }], { live: true });
  assert.equal(rows[0].note, "Claude Code stopped while it ran.");
  assert.equal(S.backgroundRows([{ id: "b", kind: "bash", label: "x", running: false, startedAt: null }], { live: true })[0].note, null);
});

test("the second press: ignored for 400 ms after the question appears, and checked again when it is pressed", () => {
  assert.equal(S.CONFIRM_ARM_MS, 400);
  const ok = { live: true, turnActive: false, canStop: true };
  const asked = S.confirmStep(null, { do: "ask", kind: "stop", id: "b1" }).pending;
  const tooSoon = S.answerStep(asked, { do: "yes", kind: "stop", id: "b1" }, { ...ok, sinceAskMs: 120 });
  assert.equal(tooSoon.run, null, "a double click on Stop must not land on Yes");
  assert.deepEqual(tooSoon.pending, asked, "the question is still there");
  const late = S.answerStep(asked, { do: "yes", kind: "stop", id: "b1" }, { ...ok, sinceAskMs: 400 });
  assert.deepEqual(late.run, { kind: "stop", id: "b1" });
  assert.equal(S.answerStep(asked, { do: "yes", kind: "stop", id: "b1" }, ok).run, null, "no time given is no time passed");
  assert.equal(S.answerStep(asked, { do: "yes", kind: "stop", id: "b1" }, { ...ok, sinceAskMs: NaN }).run, null);

  const ended = S.answerStep(asked, { do: "yes", kind: "stop", id: "b1" }, { ...ok, canStop: false, sinceAskMs: 900 });
  assert.equal(ended.run, null, "the task ended while the question was open");
  assert.equal(ended.pending, null);

  const compact = S.confirmStep(null, { do: "ask", kind: "compact" }).pending;
  const busy = S.answerStep(compact, { do: "yes", kind: "compact" }, { ...ok, turnActive: true, sinceAskMs: 900 });
  assert.equal(busy.run, null, "a turn began while the question was open: /compact is not sent");
  assert.match(busy.why, /turn|working/i);
  const away = S.answerStep(compact, { do: "yes", kind: "compact" }, { ...ok, live: false, sinceAskMs: 900 });
  assert.equal(away.run, null);
  assert.deepEqual(S.answerStep(compact, { do: "yes", kind: "compact" }, { ...ok, sinceAskMs: 900 }).run, { kind: "compact", id: null });
  // The other steps are confirmStep's, unchanged.
  assert.deepEqual(S.answerStep(compact, { do: "no" }, ok), { pending: null, run: null, why: null });
  assert.deepEqual(S.answerStep(null, { do: "ask", kind: "clear" }, ok).pending, { kind: "clear", id: null });
});

test("the page: the status does not find its controls with selector strings built from ids, and the question is announced from one place that is set once", () => {
  const view = (code("view.js") + code("../kit/session.js"));
  const status = view.slice(view.indexOf("let statusSig"), view.indexOf("function renderRequest"));
  assert.ok(status.length > 500);
  assert.doesNotMatch(status, /querySelector\(`\[data-key/, "an id is never put into a selector");
  assert.doesNotMatch(status, /role:\s*"alert"/, "a rebuilt node would be announced again each time");
  assert.match(builtHtml(), /id="status-say"[^>]*role="alert"/);
  assert.match(status, /answerStep\(/);
  assert.match(status, /statusToggle\(/);
});

// =====================================================================================================
// PLAN-2026-12-07-2 E4: the client's session acts (F19 rename and fork, F20 rewind). The logic is in web/plain/acts.js;
// the store's half is in test/web-seam.test.js. Imported inside each test, so one missing file fails only these.
// =====================================================================================================

const acts = () => import("../web/plain/acts.js");

const promptItem = (id, extra = {}) => ({ id, type: "prompt", agentId: null, text: `text of ${id}`, ts: null, ...extra });

test("acts: only a prompt of the main conversation that has an id offers them, and the first of them is known", async () => {
  const { promptActs } = await acts();
  const items = [
    promptItem("i1", { promptId: "p1" }),
    { id: "i2", type: "reply", agentId: null, text: "hello" },
    promptItem("i3", { promptId: "sub", agentId: "agent-1" }),
    promptItem("i4", { promptId: "note", source: "task-notification" }),
    promptItem("i5", { promptId: "p2" }),
    promptItem("i6"), // the adapter gave it no id: nothing can name it
  ];
  const map = promptActs(items);
  assert.deepEqual([...map.keys()], ["i1", "i5"], "not a subagent's prompt, not a notice, not one without an id");
  assert.deepEqual(map.get("i1"), { promptId: "p1", first: true });
  assert.deepEqual(map.get("i5"), { promptId: "p2", first: false });
  // The first prompt is the first of the conversation, whether or not it can be named (the server's rule, service.js findPrompt).
  const second = promptActs([promptItem("a"), promptItem("b", { promptId: "pb" })]);
  assert.deepEqual(second.get("b"), { promptId: "pb", first: false });
  assert.equal(promptActs([]).size, 0);
  assert.equal(promptActs(undefined).size, 0);
});

test("acts: the keys on a prompt's act buttons only move the focus, and no letter does anything", async () => {
  const { actsKey } = await acts();
  const ctx = { inField: false };
  assert.equal(actsKey(key("ArrowUp"), ctx), "prev");
  assert.equal(actsKey(key("ArrowDown"), ctx), "next");
  assert.equal(actsKey(key("Home"), ctx), "first");
  assert.equal(actsKey(key("End"), ctx), "last");
  for (const k of "abcdefghijklmnopqrstuvwxyz/.0123456789 ".split("")) assert.equal(actsKey(key(k), ctx), null, `the key ${JSON.stringify(k)} is not an act key`);
  for (const k of ["Enter", "Escape", "Tab", "Delete", "Backspace"]) assert.equal(actsKey(key(k), ctx), null, k);
  for (const mod of ["ctrlKey", "metaKey", "altKey", "shiftKey"]) assert.equal(actsKey(key("ArrowDown", { [mod]: true }), ctx), null, mod);
  assert.equal(actsKey(key("ArrowDown", { isComposing: true }), ctx), null);
  assert.equal(actsKey(key("ArrowDown"), { inField: true }), null, "in a box the arrows are the box's");
});

test("acts: a title is shown as one line with hidden characters made visible, and a missing one is said so", async () => {
  const { shownTitle, nameWords } = await acts();
  const { PLACEHOLDER } = await import("../web/plain/composer.js");
  assert.equal(shownTitle("Fix  the\nbuild"), "Fix the build");
  assert.ok(shownTitle("report‮txt.exe").includes(PLACEHOLDER), "a right-to-left override is made visible");
  assert.ok(!/[‪-‮⁦-⁩​-‏]/.test(shownTitle("a‮b‏c⁦d")), "no bidi or zero-width character is left");
  assert.ok(shownTitle("x".repeat(500), 40).length <= 40);
  assert.equal(nameWords("  Rewind tests  "), "Rewind tests");
  assert.match(nameWords(null), /not named/i);
  assert.match(nameWords("   "), /not named/i);
  assert.ok(nameWords("a‮b").includes(PLACEHOLDER));
});

test("acts: the dry run in words: the files, the line totals, whether the conversation can come back, and a warning about edits", async () => {
  const { previewWords, FILES_SHOWN } = await acts();
  const w = previewWords({ ok: true, files: ["b.txt", "a.txt"], added: 1, removed: 2, conversation: true });
  assert.match(w.head, /\b2 files\b/);
  assert.deepEqual(w.files, ["b.txt", "a.txt"], "named, in the order the dry run gave them");
  assert.equal(w.more, 0);
  assert.match(w.lines, /1 line\b/);
  assert.match(w.lines, /2 lines\b/);
  assert.match(w.lines, /add/i);
  assert.match(w.lines, /remov/i);
  assert.match(w.conversation, /conversation can be taken back/i);
  assert.match(w.conversation, /new session/i);
  assert.match(w.conversation, /kept/i, "and says this session is kept");
  assert.match(w.warning, /yourself/i, "edits made by hand since are lost too");

  assert.match(previewWords({ ok: true, files: ["only.txt"], added: 0, removed: 1, conversation: false }).head, /\b1 file\b(?!s)/);
  const none = previewWords({ ok: true, files: [], added: 0, removed: 0, conversation: true });
  assert.match(none.head, /no file would change/i);
  assert.equal(none.lines, null);
  assert.equal(none.warning, null, "nothing to lose when nothing changes");

  const cannot = previewWords({ ok: true, files: ["a"], added: 0, removed: 0, conversation: false });
  assert.match(cannot.conversation, /cannot be taken back/i);
  const first = previewWords({ ok: true, files: ["a"], added: 0, removed: 0, conversation: false }, { first: true });
  assert.match(first.conversation, /first prompt/i, "the reason is said for the first prompt");

  const many = previewWords({ ok: true, files: Array.from({ length: FILES_SHOWN + 15 }, (_, i) => `f${i}.txt`), added: 3, removed: 4, conversation: true });
  assert.equal(many.files.length, FILES_SHOWN, "a long list is cut");
  assert.equal(many.more, 15);
  assert.match(many.head, new RegExp(`\\b${FILES_SHOWN + 15} files\\b`), "but the head counts them all");
});

test("acts: a file name from outside is shown with hidden characters made visible; the server's reason is shown in its words", async () => {
  const { previewWords } = await acts();
  const { PLACEHOLDER } = await import("../web/plain/composer.js");
  const w = previewWords({ ok: true, files: ["notes‮gpj.exe", "ok.txt"], added: 0, removed: 0, conversation: true });
  assert.ok(w.files[0].includes(PLACEHOLDER) && !w.files[0].includes("‮"));
  assert.equal(w.files[1], "ok.txt");

  const refused = previewWords({ ok: false, error: "No file checkpoint found for this message.", conversation: true });
  assert.equal(refused.head, "No file checkpoint found for this message.", "the server's words, as given");
  assert.deepEqual(refused.files, []);
  assert.match(refused.conversation, /conversation can be taken back/i, "the conversation may still be possible");
  assert.ok(previewWords({ ok: false, error: "bad‮reason" }).head.includes(PLACEHOLDER));
  assert.match(previewWords({ ok: false, error: "" }).head, /could not/i, "an empty reason is not a silent failure");
});

test("acts: the three choices, which are open, and why a shut one is shut", async () => {
  const { rewindChoices } = await acts();
  const values = (list) => list.map((c) => c.value);
  const open = rewindChoices({ ok: true, files: ["a"], added: 1, removed: 1, conversation: true }, { first: false });
  assert.deepEqual(values(open), ["files", "conversation", "both"]);
  assert.deepEqual(open.map((c) => c.available), [true, true, true]);
  assert.ok(open.every((c) => c.why === null && typeof c.label === "string" && c.label.length > 10));
  assert.equal(new Set(open.map((c) => c.label)).size, 3, "three different labels");
  assert.ok(!open.some((c) => "selected" in c && c.selected), "none of them is chosen for the user");

  const noFiles = rewindChoices({ ok: true, files: [], added: 0, removed: 0, conversation: true }, { first: false });
  assert.deepEqual(noFiles.map((c) => c.available), [false, true, false]);
  assert.match(noFiles[0].why, /no file/i);

  const first = rewindChoices({ ok: true, files: ["a"], added: 1, removed: 0, conversation: false }, { first: true });
  assert.deepEqual(first.map((c) => c.available), [true, false, false]);
  assert.match(first[1].why, /first prompt/i);

  const noCheckpoint = rewindChoices({ ok: false, error: "No file checkpoint found for this message.", conversation: true }, { first: false });
  assert.deepEqual(noCheckpoint.map((c) => c.available), [false, true, false], "a fork's inherited prompt: only the conversation");
  assert.equal(noCheckpoint[0].why, "No file checkpoint found for this message.", "the server's words");

  assert.deepEqual(rewindChoices({ ok: false, error: "No." }, { first: false }).map((c) => c.available), [false, false, false]);
  assert.deepEqual(rewindChoices(null, { first: false }).map((c) => c.available), [false, false, false]);
  assert.deepEqual(rewindChoices({ ok: true, files: ["a"], added: 0, removed: 0, conversation: false }, { first: false }).map((c) => c.available), [true, false, false], "the server said the conversation cannot come back");
});

test("acts: what each choice sends, and what the confirming button says", async () => {
  const { rewindRequest, confirmLabel } = await acts();
  assert.deepEqual(rewindRequest("files"), { files: true, conversation: false });
  assert.deepEqual(rewindRequest("conversation"), { files: false, conversation: true });
  assert.deepEqual(rewindRequest("both"), { files: true, conversation: true });
  for (const bad of [null, undefined, "", "all", "FILES", 1, {}]) assert.equal(rewindRequest(bad), null, JSON.stringify(bad));
  assert.match(confirmLabel(null), /choose/i, "until something is chosen it says so");
  assert.match(confirmLabel("files"), /put the files back/i);
  assert.doesNotMatch(confirmLabel("files"), /conversation/i);
  assert.match(confirmLabel("conversation"), /conversation/i);
  assert.match(confirmLabel("conversation"), /new session/i);
  assert.doesNotMatch(confirmLabel("conversation"), /files/i);
  assert.match(confirmLabel("both"), /files/i);
  assert.match(confirmLabel("both"), /conversation/i);
});

test("acts: a second look at the press: the same answer is the same, anything else is not", async () => {
  const { samePreview, RECHECK_WORDS } = await acts();
  const a = { ok: true, files: ["b.txt", "a.txt"], added: 1, removed: 2, conversation: true };
  assert.equal(samePreview(a, { ...a, files: ["a.txt", "b.txt"] }), true, "the order is not a difference");
  assert.equal(samePreview(a, { ...a }), true);
  for (const change of [{ files: ["a.txt"] }, { files: ["a.txt", "b.txt", "c.txt"] }, { added: 2 }, { removed: 3 }, { conversation: false }, { ok: false, error: "No." }]) {
    assert.equal(samePreview(a, { ...a, ...change }), false, JSON.stringify(change));
  }
  assert.equal(samePreview({ ok: false, error: "x", conversation: true }, { ok: false, error: "x", conversation: true }), true);
  assert.equal(samePreview({ ok: false, error: "x" }, { ok: false, error: "y" }), false);
  assert.equal(samePreview(a, null), false);
  assert.equal(samePreview(null, a), false);
  assert.equal(samePreview(null, null), false, "nothing was seen, nothing is confirmed");
  assert.match(RECHECK_WORDS, /no longer|changed/i);
});

test("acts: rewind uses the status panel's second press: 400 ms, asked again when pressed, nothing happens for the wrong question", () => {
  const ok = { live: true, turnActive: false };
  const asked = S.confirmStep(null, { do: "ask", kind: "rewind", id: "p2" });
  assert.deepEqual(asked.pending, { kind: "rewind", id: "p2" }, "rewind is a question like stop, compact and clear");
  assert.equal(asked.run, null, "asking does nothing");
  const yes = { do: "yes", kind: "rewind", id: "p2" };
  assert.equal(S.confirmStep(asked.pending, { do: "yes", kind: "rewind", id: "p3" }).run, null, "another prompt's yes is not this question's");
  assert.equal(S.confirmStep(asked.pending, { do: "yes", kind: "stop", id: "p2" }).run, null);
  assert.equal(S.confirmStep(null, yes).run, null, "no question, no run");

  assert.equal(S.CONFIRM_ARM_MS, 400);
  const early = S.answerStep(asked.pending, yes, { ...ok, sinceAskMs: 399 });
  assert.equal(early.run, null, "ignored for 400 ms");
  assert.deepEqual(early.pending, asked.pending, "and the question is still asked");
  assert.match(early.why, /too soon/i);
  assert.equal(S.answerStep(asked.pending, yes, ok).run, null, "no time given is no time passed");
  assert.deepEqual(S.answerStep(asked.pending, yes, { ...ok, sinceAskMs: 400 }).run, { kind: "rewind", id: "p2" });

  const busy = S.answerStep(asked.pending, yes, { ...ok, turnActive: true, sinceAskMs: 900 });
  assert.equal(busy.run, null, "a turn began while the question was open");
  assert.equal(busy.pending, null);
  assert.match(busy.why, /turn|working/i);
  const away = S.answerStep(asked.pending, yes, { ...ok, live: false, sinceAskMs: 900 });
  assert.equal(away.run, null);
  assert.match(away.why, /live|open|not running/i);
  assert.ok(typeof S.mayRewind === "function");
  assert.equal(S.mayRewind({ live: true, turnActive: false }).ok, true);
  assert.equal(S.mayRewind({ live: true, turnActive: true }).ok, false);
  assert.equal(S.mayRewind({ live: false, turnActive: false }).ok, false);
  assert.deepEqual(S.answerStep(asked.pending, { do: "no" }, ok), { pending: null, run: null, why: null });
});

test("acts: the marker for files that were put back says what, how many lines, and that a reload will not show it", async () => {
  const { rewoundWords } = await acts();
  const { PLACEHOLDER } = await import("../web/plain/composer.js");
  const w = rewoundWords({ type: "rewound", to: "p2", files: ["b.txt", "a.txt"], added: 1, removed: 2 });
  assert.match(w.head, /put back/i);
  assert.match(w.detail, /\b2 files\b/);
  assert.match(w.detail, /b\.txt/);
  assert.match(w.detail, /a\.txt/);
  assert.match(w.detail, /1 line\b/);
  assert.match(w.detail, /2 lines\b/);
  assert.match(w.detail, /conversation was not changed/i);
  assert.match(w.detail, /not saved|only in this view|will not (be )?(show|there)/i, "it is live only");
  const odd = rewoundWords({ type: "rewound", files: ["x‮y.txt"], added: 0, removed: 0 });
  assert.ok(odd.detail.includes(PLACEHOLDER) && !odd.detail.includes("‮"));
  assert.match(rewoundWords({ type: "rewound", files: [], added: 0, removed: 0 }).detail, /no file/i);
  const long = rewoundWords({ type: "rewound", files: Array.from({ length: 80 }, (_, i) => `file${i}.txt`), added: 5, removed: 5 });
  assert.match(long.detail, /\b80 files\b/);
  assert.ok(long.detail.length < 2500, "a long list is cut");
  assert.doesNotThrow(() => rewoundWords({ type: "rewound" }));
});

test("acts: the rename form's keys and focus count as typing for the 2 second window, and a request does not take its focus", async () => {
  const { createTyping, combineTyping, pageKey } = await import("../web/plain/typing.js");
  const p = fakePage();
  // A second form (the rename field's) beside the message form.
  class Sub { constructor(parent) { this.parentNode = parent; this.listeners = {}; } contains(n) { for (let x = n; x; x = x.parentNode) if (x === this) return true; return false; } addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); } dispatch(type, extra = {}) { const e = { type, target: this.field, ...extra }; for (const fn of this.listeners[type] ?? []) fn(e); return e; } }
  const renameForm = new Sub(p.body);
  renameForm.field = { parentNode: renameForm };
  const message = createTyping({ form: p.form, doc: p.doc, now: p.now });
  const rename = createTyping({ form: renameForm, doc: p.doc, now: p.now });
  const typing = combineTyping(message, rename);

  p.at(60_000);
  p.doc.activeElement = p.body;
  assert.equal(typing.hasFocus(), false);
  assert.ok(typing.sinceKey() >= KEY_WINDOW_MS);
  p.doc.activeElement = renameForm.field;
  assert.equal(typing.hasFocus(), true, "the rename field has the focus");
  assert.equal(mayTakeFocus({ boxFocused: typing.hasFocus() }), false, "so a request that arrives does not take it");
  assert.equal(typing.inside(renameForm.field), true);
  assert.equal(typing.inside(p.box), true, "the message form still counts");
  assert.equal(typing.inside(p.panel), false);

  const ctx = { typing, request: toolRequest(), inSession: true, isField: () => false };
  assert.equal(pageKey(key("y", { target: renameForm.field }), ctx), null, "y never answers from the rename field");
  p.doc.activeElement = p.body;
  p.at(70_000);
  renameForm.dispatch("keydown", { key: "x" });
  p.at(70_000 + KEY_WINDOW_MS - 1);
  assert.equal(pageKey(key("y", { target: p.body }), ctx), null, "just after a key in the rename form");
  p.at(70_000 + KEY_WINDOW_MS);
  assert.equal(pageKey(key("y", { target: p.body }), ctx), "allow", "and after the window it answers again, as before");
  assert.equal(typing.sinceKey(), KEY_WINDOW_MS, "the newer of the two forms' keys");
});

test("acts: the page asks the combined typing, escapes the rename field itself, and binds no new letter", () => {
  const view = (code("view.js") + code("../kit/session.js"));
  assert.match(view, /combineTyping\(/, "the rename form is typing too");
  assert.match(view, /mayTakeFocus\(\s*\{\s*boxFocused:\s*typing\.hasFocus\(\)\s*\}\s*\)/, "still the form-aware question");
  assert.match(view, /pageKey\(/);
  assert.match(view, /actsKey\(/);
  assert.match(view, /answerStep\(/);
  assert.match(view, /kind:\s*"rewind"/);
  assert.match(view, /rewindPreview|rewindLook/, "the dry run is looked at before anything is asked");
  assert.match(view, /samePreview\(/, "and again at the press");
  // Esc in the rename field closes the field and is not the page's stop-the-turn.
  // (The key itself is decided by acts.js closesForm, tested above; here the handler is on the whole form, so Save and Cancel take it too.)
  assert.ok(/renameForm\.addEventListener\("keydown"[\s\S]{0,200}closesForm\([\s\S]{0,120}preventDefault/.exec(view), "the form takes its own Escape, field and buttons alike");
  assert.ok(!/nameInput\.addEventListener\("keydown"/.test(view), "and not the field alone");
  // Nothing here puts a letter key on an act.
  const main = code("main.js");
  assert.doesNotMatch(main, /e\.key\s*===\s*"(f|w|x|d|e)"/, "no new single key in the page's key handler");
  const sessionsSrc = code("sessions.js") + code("../kit/screen.js");
  assert.doesNotMatch(sessionsSrc, /return\s+"(rename|fork|rewind)"/);
  assert.doesNotMatch(code("request.js"), /(rename|fork|rewind)/i);
});

test("acts: the page's new text goes through displayName and DOM construction, never through HTML", () => {
  const view = (code("view.js") + code("../kit/session.js"));
  const acts = code("../kit/acts.js");
  assert.match(view, /shownTitle\(/, "titles are shown through the safe form");
  assert.match(acts, /displayName\(/);
  for (const file of [view, acts]) assert.doesNotMatch(file, /innerHTML|insertAdjacentHTML|outerHTML/);
  const html = builtHtml();
  assert.match(html, /id="acts"/);
  assert.match(html, /id="acts-say"[^>]*role="(status|alert)"/, "one live region for what the acts say");
  assert.match(html, /id="rename"/);
  assert.match(html, /id="fork"/);
  assert.match(html, /id="name"/);
});

test("acts: the style keeps the request first: the acts panel is capped, and gives way while a request waits", () => {
  const css = fs.readFileSync(path.join(PLAIN, "style.css"), "utf8");
  const cap = /(?:^|\n)\.actspanel\s*\{[^}]*max-height:\s*(\d+)vh/.exec(css);
  assert.ok(cap && Number(cap[1]) <= 40, "the panel is capped and scrolls inside itself");
  const during = /body:has\(\.request:not\(\[hidden\]\)\)\s+\.actspanel\s*\{[^}]*max-height:\s*(\d+)vh/.exec(css);
  assert.ok(during && Number(during[1]) <= 15, "and smaller still while a request waits");
  assert.match(css, /\.session\.past\s+\.rewind-act\s*\{[^}]*display:\s*none/, "a past session offers no rewind: it needs a live session");
});

test("acts: the style gives an open question room, and a rename refusal room while a request waits (measured in a browser; this only keeps the rules)", () => {
  const css = fs.readFileSync(path.join(PLAIN, "style.css"), "utf8");
  const q = /\n\.actspanel:has\(\.rewindq:not\(\[hidden\]\)\)\s*\{[^}]*max-height:\s*(\d+)vh/.exec(css);
  assert.ok(q && Number(q[1]) > 35 && Number(q[1]) <= 55, "an open question has more than the plain cap, and still leaves the log and the form");
  const waiting = /body:has\(\.request:not\(\[hidden\]\)\)\s+\.actspanel:has\(#renameform:not\(\[hidden\]\),\s*#acts-problem:not\(\[hidden\]\)\)\s*\{([^}]*)\}/.exec(css);
  assert.ok(waiting, "a rename form, or a refusal, has its own rule while a request waits");
  assert.ok(Number(/max-height:\s*(\d+)vh/.exec(waiting[1])?.[1]) > 15, "more than the squeeze");
  assert.match(waiting[1], /flex-shrink:\s*0/, "and the request is what gives, not the refusal");
  assert.match(css, /body:has\(\.request:not\(\[hidden\]\)\):has\(#renameform:not\(\[hidden\]\),\s*#acts-problem:not\(\[hidden\]\)\)\s+\.request\s*\{[^}]*min-height/, "the request keeps a smaller floor then, so its heading, subject and buttons fit");
});

// PLAN-2026-12-07-2 E4 (after E2's review): the rewind's changed list, paths outside the folder, a cut list, links not restored.

test("acts: a path outside the session's folder is said to be, in words, and a cut list says how many more are not listed", async () => {
  const { previewWords } = await acts();
  const w = previewWords({ ok: true, files: ["a.txt", "/etc/x.conf"], outside: ["/etc/x.conf"], added: 0, removed: 1, conversation: true });
  assert.equal(w.files[0], "a.txt", "an ordinary path is just the path");
  assert.match(w.files[1], /\/etc\/x\.conf/);
  assert.match(w.files[1], /outside this session's folder/i, "said next to the path, not by colour");
  assert.match(w.outside, /1 of these/i);
  assert.match(w.outside, /outside this session's folder/i);
  assert.equal(previewWords({ ok: true, files: ["a"], added: 0, removed: 0, conversation: true }).outside, null);

  const cut = previewWords({ ok: true, files: Array.from({ length: 200 }, (_, i) => `f${i}`), more: 37, added: 5, removed: 6, conversation: true });
  assert.match(cut.head, /\b237 files\b/, "the head counts the ones not listed too");
  assert.equal(cut.more, 200 - 30 + 37, "the ones the page does not show and the ones the server did not list");
  assert.match(cut.moreWords, /\b207 more files not listed\b/);
  const one = previewWords({ ok: true, files: ["a"], more: 1, added: 0, removed: 0, conversation: true });
  assert.match(one.moreWords, /\b1 more file not listed\b/);
  assert.equal(previewWords({ ok: true, files: ["a"], added: 0, removed: 0, conversation: true }).moreWords, null);
  for (const bad of [-3, "5", NaN, null]) assert.equal(previewWords({ ok: true, files: ["a"], more: bad, added: 0, removed: 0, conversation: true }).more, 0, `more: ${bad}`);
});

test("acts: an outside path is named safely too: hidden characters are made visible there as well", async () => {
  const { previewWords } = await acts();
  const { PLACEHOLDER } = await import("../web/plain/composer.js");
  const w = previewWords({ ok: true, files: ["/tmp/x‮gpj.exe"], outside: ["/tmp/x‮gpj.exe"], added: 0, removed: 0, conversation: true });
  assert.ok(w.files[0].includes(PLACEHOLDER) && !w.files[0].includes("‮"));
  assert.match(w.files[0], /outside/i);
});

test("acts: two dry runs differ when the outside paths or the number not listed differ", async () => {
  const { samePreview } = await acts();
  const base = { ok: true, files: ["a", "/x"], outside: ["/x"], more: 0, added: 1, removed: 1, conversation: true };
  assert.equal(samePreview(base, { ...base, files: ["/x", "a"] }), true);
  assert.equal(samePreview(base, { ...base, outside: [] }), false, "a path that is now outside");
  assert.equal(samePreview(base, { ...base, more: 4 }), false, "more files than were listed");
  assert.equal(samePreview({ ...base, outside: undefined }, { ...base, outside: [] }), true, "none given is none");
});

test("acts: the question names the changed list: the page says nothing was rewound and the list is the new one", async () => {
  const { LIST_CHANGED_WORDS, RECHECK_WORDS } = await acts();
  assert.match(LIST_CHANGED_WORDS, /nothing was (rewound|put back)/i);
  assert.match(LIST_CHANGED_WORDS, /new list|list below|now/i);
  assert.notEqual(LIST_CHANGED_WORDS, RECHECK_WORDS);
});

test("acts: the words after files were put back count only what was, and say what was not", async () => {
  const { putBackWords } = await acts();
  const clean = putBackWords({ count: 2 });
  assert.match(clean, /2 files were put back/);
  assert.match(clean, /conversation was not changed/i);
  assert.doesNotMatch(clean, /not restored|still differ/i);
  assert.match(putBackWords({ count: 1 }), /1 file was put back/);
  const links = putBackWords({ count: 3, skipped: 2 });
  assert.match(links, /2 links? (was|were) not restored/i);
  const left = putBackWords({ count: 3, left: ["x/y.txt", "z‮t"] });
  assert.match(left, /still differ/i);
  assert.match(left, /x\/y\.txt/);
  assert.doesNotMatch(left, /z‮t/, "a path from outside is shown safely");
  assert.doesNotMatch(left, /all (the )?files were put back/i, "never claims all of it when some is left");
  const many = putBackWords({ count: 40, left: Array.from({ length: 50 }, (_, i) => `p${i}`) });
  assert.match(many, /and 20 more/i, "a long list of what is left is cut, and says so");
});

test("acts: the marker in the log says what was left, and does not claim everything was put back", async () => {
  const { rewoundWords } = await acts();
  const clean = rewoundWords({ type: "rewound", to: "p", files: ["a"], added: 0, removed: 1 });
  assert.match(clean.head, /put back/i);
  assert.doesNotMatch(clean.detail, /not restored|still differ/i);
  const partial = rewoundWords({ type: "rewound", to: "p", files: ["a", "b"], added: 0, removed: 1, skipped: 1, left: ["b"] });
  assert.doesNotMatch(partial.head, /^Files were put back to before a prompt\.$/, "the head is not the clean one");
  assert.match(partial.head, /not all|some|left/i);
  assert.match(partial.detail, /1 link (was|were) not restored/i);
  assert.match(partial.detail, /still differ[^.]*\bb\b/i);
  const same = rewoundWords({ type: "rewound", to: "p", files: [], added: 0, removed: 0, left: [], skipped: 0 });
  assert.doesNotMatch(same.head, /not all|some|left/i);
});

test("acts: a rewind asks with the file list it showed, and a changed list is asked about again, never sent again by itself", () => {
  const view = (code("view.js") + code("../kit/session.js"));
  const main = code("main.js");
  assert.match(view, /expect:/, "the list the question showed goes with the request");
  assert.match(main, /expect/, "and the page's action passes it to the store");
  assert.match(view, /\.changed\b/, "the changed list from the server is the new question");
  assert.match(view, /LIST_CHANGED_WORDS/);
  const press = /async function pressRewind[\s\S]*?\n  }\n/.exec(view)?.[0] ?? "";
  assert.ok(press, "found the confirming press");
  assert.equal((press.match(/actions\.rewind\(/g) ?? []).length, 1, "one request per press: no retry loop");
  assert.doesNotMatch(press, /while\s*\(|for\s*\(.*;;/);
});

// PLAN-2026-12-07-2 E4 fix round: what the question says, what the marker says, and the small decisions the page makes,
// each as a pure function so a test can hold it.

test("acts: the question says what a files rewind does: created files are deleted, others overwritten, shell changes not undone", async () => {
  const { previewWords, FILE_EFFECT_WORDS } = await acts();
  const w = previewWords({ ok: true, files: ["a.txt"], added: 0, removed: 1, conversation: true });
  assert.equal(w.effects, FILE_EFFECT_WORDS);
  assert.match(FILE_EFFECT_WORDS, /created/i);
  assert.match(FILE_EFFECT_WORDS, /deleted/i);
  assert.match(FILE_EFFECT_WORDS, /overwritten/i);
  assert.match(FILE_EFFECT_WORDS, /earlier content|before/i);
  assert.match(FILE_EFFECT_WORDS, /shell/i);
  assert.match(FILE_EFFECT_WORDS, /not undone|cannot be undone|are not put back/i);
  assert.equal(previewWords({ ok: true, files: [], added: 0, removed: 0, conversation: true }).effects, null, "nothing to say when no file would change");
  assert.equal(previewWords({ ok: false, error: "No." }).effects, null, "or when files are not a choice");
  assert.ok(previewWords({ ok: true, files: ["a"], more: 3, added: 0, removed: 0, conversation: true }).effects, "a cut list is still a list of files");
});

test("acts: in a forked session the words say files cannot be put back, and a fork's files choice is shut with them", async () => {
  const { previewWords, rewindChoices, FORKED_FILES_WORDS } = await acts();
  assert.match(FORKED_FILES_WORDS, /forked session/i);
  assert.match(FORKED_FILES_WORDS, /files cannot be put back/i);
  const refused = { ok: false, error: "No file checkpoint found for this message.", conversation: true };
  const choices = rewindChoices(refused, { first: false, forked: true });
  assert.deepEqual(choices.map((c) => c.available), [false, true, false], "the conversation can still go back, the files cannot");
  assert.match(choices[0].why, /forked session/i);
  assert.match(choices[2].why, /forked session/i);
  assert.equal(previewWords(refused, { forked: true }).note, FORKED_FILES_WORDS);
  assert.equal(previewWords(refused, { forked: false }).note, null, "not a fork: the server's words are all there is");
  assert.equal(previewWords({ ok: true, files: ["a"], added: 0, removed: 0, conversation: true }, { forked: true }).note, null, "a file record the server did give is not denied");
  assert.deepEqual(rewindChoices({ ok: true, files: ["a"], added: 0, removed: 0, conversation: true }, { first: false, forked: true }).map((c) => c.available), [true, true, true]);
});

test("acts: a prompt row offers a rewind unless nothing could be rewound: not the first prompt of a fork", async () => {
  const { rewindOffer, allShut, rewindChoices } = await acts();
  assert.equal(rewindOffer({ first: false, forked: false }).offered, true);
  assert.equal(rewindOffer({ first: true, forked: false }).offered, true, "the first prompt of an ordinary session: the files may still go back");
  assert.equal(rewindOffer({ first: false, forked: true }).offered, true, "a fork's later prompt: the conversation may");
  const none = rewindOffer({ first: true, forked: true });
  assert.equal(none.offered, false);
  assert.match(none.why, /first prompt/i);
  assert.match(none.why, /forked session/i);
  const shut = rewindChoices({ ok: false, error: "No." }, { first: true, forked: true });
  assert.equal(allShut(shut), true);
  assert.equal(allShut(rewindChoices({ ok: true, files: ["a"], added: 0, removed: 0, conversation: false }, { first: true })), false);
});

test("acts: a prompt sent while Claude was working has no id, and its row says it cannot be forked or rewound to", async () => {
  const { unnamedPrompts, promptActs, UNNAMED_WORDS } = await acts();
  const items = [
    promptItem("i1", { promptId: "p1" }),
    promptItem("i2"), // sent mid-turn: no id
    promptItem("i3", { promptId: "sub", agentId: "agent-1" }),
    promptItem("i4", { source: "task-notification" }),
    promptItem("i5", { promptId: "p5" }),
    promptItem("i6", { promptId: "" }),
  ];
  assert.deepEqual([...unnamedPrompts(items)], ["i2", "i6"], "main prompts the user typed that nothing can name");
  assert.ok(![...promptActs(items).keys()].some((k) => ["i2", "i6"].includes(k)), "they offer no act");
  assert.match(UNNAMED_WORDS, /cannot be forked or rewound to/i);
  assert.match(UNNAMED_WORDS, /while Claude was working/i);
  assert.equal(unnamedPrompts(undefined).size, 0);
});

test("acts: Escape in a rewind question that is checking or working changes nothing; while it is looking or asking it closes", async () => {
  const { rewindEscape } = await acts();
  assert.equal(rewindEscape({ phase: "looking" }), "close");
  assert.equal(rewindEscape({ phase: "asking" }), "close");
  assert.equal(rewindEscape({ phase: "checking" }), "keep", "the press was made: the outcome must not be lost");
  assert.equal(rewindEscape({ phase: "working" }), "keep");
  assert.equal(rewindEscape(null), "none");
  assert.equal(rewindEscape({ phase: "unknown" }), "keep", "anything else is not closed from under a rewind");
});

test("acts: a question that arrives late takes the focus only from itself or from the button that opened it", async () => {
  const { mayRefocus } = await acts();
  assert.equal(mayRefocus({ inBox: true, onOpener: false, onBody: false }), true);
  assert.equal(mayRefocus({ inBox: false, onOpener: true, onBody: false }), true);
  assert.equal(mayRefocus({ inBox: false, onOpener: false, onBody: false }), false, "the message form, a select, the list: not ours");
  assert.equal(mayRefocus({ inBox: false, onOpener: false, onBody: true }), false, "nothing is focused: leave it");
  assert.equal(mayRefocus(undefined), false);
});

test("acts: a held Enter or Space is not a new press, anything else is not touched", async () => {
  const { isHeld } = await acts();
  assert.equal(isHeld(key("Enter", { repeat: true })), true);
  assert.equal(isHeld(key(" ", { repeat: true })), true);
  assert.equal(isHeld(key("Enter", { repeat: false })), false);
  assert.equal(isHeld(key("Enter")), false);
  assert.equal(isHeld(key("ArrowDown", { repeat: true })), false, "moving the focus may repeat");
  assert.equal(isHeld(key("Escape", { repeat: true })), false);
  assert.equal(isHeld(undefined), false);
});

test("acts: a form's Escape closes it, but not while composing, and not from another key", async () => {
  const { closesForm } = await acts();
  assert.equal(closesForm(key("Escape")), true);
  assert.equal(closesForm(key("Escape", { isComposing: true })), false);
  assert.equal(closesForm(key("Escape", { ctrlKey: true })), false);
  assert.equal(closesForm(key("Enter")), false);
  assert.equal(closesForm(undefined), false);
});

test("acts: the marker says a restore that stopped partway may have left files half put back, and does not say all were put back", async () => {
  const { rewoundWords } = await acts();
  const w = rewoundWords({ type: "rewound", to: "p", files: ["a.txt", "b.txt"], added: 1, removed: 2, failed: true });
  assert.match(w.head, /stopped partway|failed partway/i);
  assert.match(w.head, /may/i);
  assert.doesNotMatch(w.head, /^Files were put back/);
  assert.match(w.detail, /half|some|may/i);
  assert.match(w.detail, /look at them/i);
  assert.match(w.detail, /a\.txt/);
  assert.doesNotMatch(w.detail, /added 1 line|put them back added/i, "the lines are what a restore would have done, not what it did");
  assert.match(w.detail, /conversation was not changed/i);
});

test("acts: the marker says it could not be confirmed that everything was put back", async () => {
  const { rewoundWords } = await acts();
  const w = rewoundWords({ type: "rewound", to: "p", files: ["a.txt"], added: 0, removed: 1, unchecked: true });
  assert.match(w.head, /could not be confirmed|not confirmed/i);
  assert.doesNotMatch(w.head, /^Files were put back to before a prompt\.$/);
  assert.match(w.detail, /could not be confirmed/i);
  const both = rewoundWords({ type: "rewound", to: "p", files: ["a.txt"], added: 0, removed: 1, unchecked: true, left: ["a.txt"] });
  assert.match(both.detail, /still differ/i);
  assert.match(both.detail, /could not be confirmed/i);
});

test("acts: the marker counts the files that were not listed, and says which lie outside the folder", async () => {
  const { rewoundWords } = await acts();
  const w = rewoundWords({ type: "rewound", to: "p", files: Array.from({ length: 200 }, (_, i) => `f${i}.txt`).concat("/elsewhere/o.txt"), more: 51, outside: ["/elsewhere/o.txt"], added: 5, removed: 6 });
  assert.match(w.detail, /\b252 files\b/, "the ones listed and the ones that were cut");
  assert.match(w.detail, /\b222 more files not listed\b/, "171 the page does not show and 51 the server cut");
  assert.doesNotMatch(w.detail, /\b201 files\b/, "never the count of the list alone");
  const short = rewoundWords({ type: "rewound", to: "p", files: ["a.txt", "/elsewhere/o.txt"], more: 3, outside: ["/elsewhere/o.txt"], added: 0, removed: 0 });
  assert.match(short.detail, /\b5 files\b/);
  assert.match(short.detail, /\/elsewhere\/o\.txt \(outside this session's folder\)/);
  assert.match(short.detail, /3 more files not listed/);
});

test("acts: the words after a files rewind count the files that were not listed, and tell what could not be confirmed", async () => {
  const { putBackWords } = await acts();
  assert.match(putBackWords({ count: 251 }), /251 files were put back/);
  const u = putBackWords({ count: 2, unchecked: true });
  assert.match(u, /could not be confirmed/i);
  assert.match(u, /but not all of it|not confirmed|could not be confirmed that all/i);
  assert.doesNotMatch(u, /^2 files were put back to before that prompt\. The conversation/);
  assert.match(putBackWords({ count: 2, unchecked: false }), /^2 files were put back to before that prompt\. The conversation was not changed\.$/);
});

test("acts: the page's file count includes the files that were not listed", async () => {
  const { shownCount } = await acts();
  assert.equal(shownCount({ ok: true, files: ["a", "b"], more: 40 }), 42);
  assert.equal(shownCount({ ok: true, files: ["a"] }), 1);
  assert.equal(shownCount({ ok: false }), 0);
  assert.equal(shownCount(null), 0);
});

test("typing: a deliberate move to the request clears the 2 second wait, and every later key or focus move in a form starts it again", async () => {
  const { createTyping, combineTyping, pageKey } = await import("../web/plain/typing.js");
  const p = fakePage();
  const message = createTyping({ form: p.form, doc: p.doc, now: p.now });
  const other = createTyping({ form: p.form, doc: p.doc, now: p.now });
  const typing = combineTyping(message, other);
  assert.equal(typeof message.reset, "function");
  assert.equal(typeof typing.reset, "function");
  const ctx = { typing, request: toolRequest(), inSession: true, isField: () => false };

  p.at(80_000);
  p.doc.activeElement = p.box;
  p.form.dispatch("keydown", { key: "x" });
  p.doc.activeElement = p.body; // the focus is off the form, a request waits, and the key was just now
  p.at(80_100);
  assert.equal(pageKey(key("y", { target: p.body }), ctx), null, "held back as before");
  typing.reset();
  assert.equal(pageKey(key("y", { target: p.body }), ctx), "allow", "after a deliberate move to the request, y works at once");
  assert.equal(pageKey(key("n", { target: p.body }), ctx), "deny");

  // Every later key or focus move in the form starts the wait again.
  p.at(80_200);
  p.form.dispatch("keydown", { key: "z" });
  p.at(80_300);
  assert.equal(pageKey(key("y", { target: p.body }), ctx), null, "a key after the reset starts it again");
  typing.reset();
  p.at(80_400);
  p.form.dispatch("focusin", {});
  p.at(80_500);
  assert.equal(pageKey(key("y", { target: p.body }), ctx), null, "and so does a focus move");
  typing.reset();
  p.form.dispatch("input", {});
  assert.equal(pageKey(key("y", { target: p.body }), ctx), null, "and an input");

  // The reset does not make a key in the form answer a request: the focus there is still the box's.
  typing.reset();
  p.doc.activeElement = p.box;
  assert.equal(pageKey(key("y", { target: p.box }), ctx), null, "never from inside the form");
});

test("typing: only a deliberate move to the request resets it: the page calls reset in that branch alone, after the focus has moved", () => {
  const view = (code("view.js") + code("../kit/session.js"));
  const branch = /command === "to-request"[\s\S]*?\n      }\n?/.exec(view)?.[0] ?? "";
  assert.ok(branch, "found the branch");
  assert.match(branch, /nodes\.request\.focus\(\)[\s\S]*typing\.reset\(\)/, "after the focus has moved");
  assert.equal((view.match(/typing\.reset\(\)/g) ?? []).length, 1, "and nowhere else");
});

// =====================================================================================================
// PLAN-2026-12-07-2 E5: watching a session another program runs (F18), resuming one that seems held, the changes view (F28),
// and the rewind question's buttons below its scroll.
// =====================================================================================================

const watchMod = () => import("../web/plain/watch.js");
const changesMod = () => import("../web/plain/changes.js");

test("watch: a past session's held state has three answers, said in words, and never merged", async () => {
  const { heldKind, heldWords } = await watchMod();
  assert.equal(heldKind({ heldElsewhere: true }), "held");
  assert.equal(heldKind({ heldElsewhere: false }), "free");
  for (const unknown of [{}, { heldElsewhere: null }, { heldElsewhere: undefined }, { heldElsewhere: "yes" }, null, undefined]) assert.equal(heldKind(unknown), "unknown", JSON.stringify(unknown));
  const held = heldWords({ heldElsewhere: true, heldStatus: "busy" });
  const free = heldWords({ heldElsewhere: false });
  const unknown = heldWords({});
  assert.match(held.text, /running in another program/i);
  assert.match(held.text, /working/i, "what the other program is doing, when it said");
  assert.match(held.text, /watch/i, "and what to do about it");
  assert.match(free.text, /no other program/i);
  assert.match(unknown.text, /not known/i);
  assert.equal(new Set([held.text, free.text, unknown.text]).size, 3, "three different sentences");
  assert.doesNotMatch(unknown.text, /no other program has it open\./i, "not known is not the same as not held");
  assert.match(heldWords({ heldElsewhere: true, heldStatus: "waiting" }).text, /waiting for an answer/i);
  assert.match(heldWords({ heldElsewhere: true, heldStatus: "idle" }).text, /idle/i);
  assert.doesNotMatch(heldWords({ heldElsewhere: true }).text, /\(\s*\)/, "no empty brackets when the status is not given");
  assert.doesNotMatch(heldWords({ heldElsewhere: true, heldStatus: "<b>x</b>" }).text, /<b>/, "a status it does not know is not shown");
});

test("watch: the sessions list carries the held state of a past session through to its row, and a live row has none", () => {
  const past = [
    { sessionId: "a", cwd: "/p", title: "A", updatedAt: "2026-12-01T00:00:00Z", heldElsewhere: true, heldStatus: "busy" },
    { sessionId: "b", cwd: "/p", title: "B", updatedAt: "2026-12-02T00:00:00Z", heldElsewhere: false },
    { sessionId: "c", cwd: "/p", title: "C", updatedAt: "2026-12-03T00:00:00Z" },
    { sessionId: "d", cwd: "/p", title: "D", updatedAt: "2026-12-04T00:00:00Z", heldElsewhere: null },
  ];
  const rows = Object.fromEntries(sessionRows({ live: [], past }).map((r) => [r.sessionId, r]));
  assert.equal(rows.a.heldElsewhere, true);
  assert.equal(rows.a.heldStatus, "busy");
  assert.equal(rows.b.heldElsewhere, false);
  assert.ok(!("heldElsewhere" in rows.c) || rows.c.heldElsewhere === null, "absent stays absent: it is not guessed");
  assert.ok(rows.d.heldElsewhere === null);
  // A past session that cairn itself has open is cairn's: nothing is said of another program.
  const merged = sessionRows({ live: [{ id: "L1", sessionId: "a", cwd: "/p", title: "A", phase: "idle" }], past: past.slice(0, 1) });
  assert.equal(merged[0].live, true);
  assert.ok(!merged[0].heldElsewhere, "a session open in cairn is not described as held elsewhere");
});

test("watch: the screen says plainly, all the time, that the session runs elsewhere and cannot be driven", async () => {
  const { watchView, watchPhase, WATCH_FALLBACK } = await watchMod();
  const meta = { reading: "s1", watching: true, watchOver: null };
  const note = "This session is running in another Claude Code process. cairn is only watching it, so it cannot be driven from here: nothing can be sent to it.";
  const v = watchView({ watching: true, watchNote: note, heldElsewhere: true, heldStatus: "busy" }, meta);
  assert.equal(v.mode, "following");
  assert.equal(v.words, note, "the server's own words, as sent");
  assert.match(v.held, /another program has it open; it is working/i);
  assert.deepEqual(v.offers, { read: false, resume: false, back: false }, "while it runs elsewhere nothing but watching is offered");
  assert.equal(watchPhase(v).word, "Watching");
  assert.match(watchPhase(v).now, /read only/i);
  // The server's words missing: the page's own say the same.
  assert.equal(watchView({ watching: true }, meta).words, WATCH_FALLBACK);
  assert.match(WATCH_FALLBACK, /cannot be driven/);
  assert.match(WATCH_FALLBACK, /sent.*answered.*stopped.*renamed.*forked.*rewound/);
  // Not known: it is still said to be watched only, and not known is said.
  assert.match(watchView({ watching: true, watchNote: note }, meta).held, /not known/i);
  // Not a watched screen: nothing.
  assert.equal(watchView({}, { reading: "s1" }), null);
  assert.equal(watchView({}, { handle: "h" }), null);
  assert.equal(watchView({ watching: true }, { reading: null, watching: true }), null);
});

test("watch: when the session is no longer held, or the stream ended, the screen says so and offers what is then true", async () => {
  const { watchView, watchPhase } = await watchMod();
  const note = "n";
  const freed = watchView({ watching: true, watchNote: note, heldElsewhere: false }, { reading: "s1", watching: true });
  assert.equal(freed.mode, "released");
  assert.match(freed.head, /no longer/i);
  assert.deepEqual(freed.offers, { read: true, resume: true, back: true });
  assert.match(freed.words, /only being watched/i, "and it still says it is only being watched");
  assert.equal(watchPhase(freed).word, "Watching");

  const over = watchView({ watching: true, watchNote: note, heldElsewhere: true, heldStatus: "idle" }, { reading: "s1", watching: false, watchOver: "The other program stopped." });
  assert.equal(over.mode, "over");
  assert.match(over.words, /The other program stopped\./, "the reason, as the store gave it");
  assert.match(over.words, /watch has ended/i);
  assert.deepEqual(over.offers, { read: true, resume: true, back: true }, "read it, resume it, or go back to the list");
  assert.match(watchPhase(over).now, /read only/i);
  // Only what is known is claimed: the watch ended and this is the last reading. Nothing says whether another program has it open,
  // whatever the last state said (it can be a long time old).
  for (const held of [true, false, undefined]) {
    const v = watchView({ watching: true, ...(held === undefined ? {} : { heldElsewhere: held }) }, { reading: "s1", watching: false, watchOver: "The stream ended." });
    assert.match(v.held, /nothing newer is being read/i);
    assert.doesNotMatch(`${v.words} ${v.held}`, /no other program|not running elsewhere|has let go|no longer has/i, `held=${held}`);
    assert.doesNotMatch(`${v.words} ${v.held}`, /still (seems to )?(have|has) it open|had it open/i);
    assert.equal(v.held, over.held, "the same line whatever the stale state said");
  }
  assert.match(over.held, /resuming it here asks first/i, "what resuming does, which is true whoever holds it");
  assert.deepEqual(watchView({ watching: true, heldElsewhere: true }, { reading: "s1", watching: true }).offers, { read: false, resume: false, back: false });
});

test("watch: the held-resume question asks, in words, and its two answers are what they say", async () => {
  const { heldQuestion, heldRefusal, mayResumeHeld } = await watchMod();
  const q = heldQuestion({ title: "Fix the build", status: "busy", serverWords: "Another program has this session open." });
  assert.match(q.head, /Fix the build/);
  assert.match(q.body, /another program has this session open \(it is working\)/i);
  assert.match(q.body, /two writers/i);
  assert.match(q.body, /lose|lost/i, "a turn can be lost");
  assert.match(q.server, /Another program has this session open\./, "the server's sentence follows, as sent");
  assert.equal(q.yes, "Resume it anyway");
  assert.match(q.no, /^No\b/);
  assert.notEqual(q.yes, q.no);
  assert.equal(heldQuestion({}).server, "");
  assert.doesNotMatch(heldQuestion({ title: "a‮b" }).head, /‮/, "a title is shown safely");
  // Only the server's refusal with needsConfirm makes a question.
  assert.deepEqual(heldRefusal({ ok: false, needsConfirm: true, heldStatus: "waiting", error: "words" }), { status: "waiting", words: "words" });
  for (const other of [null, undefined, { ok: true }, { ok: false, error: "x" }, { ok: false, heldElsewhere: true }, { ok: false, needsConfirm: "yes" }]) assert.equal(heldRefusal(other), null, JSON.stringify(other));
  assert.equal(mayResumeHeld({ open: false }).ok, true);
  assert.equal(mayResumeHeld({ open: true }).ok, false);
  assert.match(mayResumeHeld({ open: true }).why, /open now/i);
});

test("watch: the held-resume question is a confirm step: its Yes is ignored at first, re-checked at the press, and never runs without being asked", () => {
  const ask = S.answerStep(null, { do: "ask", kind: "resume", id: "s1" }, {});
  assert.deepEqual(ask.pending, { kind: "resume", id: "s1" });
  assert.equal(ask.run, null);
  const yes = { do: "yes", kind: "resume", id: "s1" };
  const early = S.answerStep(ask.pending, yes, { sinceAskMs: S.CONFIRM_ARM_MS - 1, open: false });
  assert.equal(early.run, null, "a press too soon after the question runs nothing");
  assert.match(early.why, /too soon/i);
  assert.deepEqual(early.pending, ask.pending, "and the question stays");
  assert.equal(S.answerStep(ask.pending, yes, { open: false }).run, null, "no time given is too young");
  const ok = S.answerStep(ask.pending, yes, { sinceAskMs: S.CONFIRM_ARM_MS, open: false });
  assert.deepEqual(ok.run, { kind: "resume", id: "s1" });
  const open = S.answerStep(ask.pending, yes, { sinceAskMs: 5000, open: true });
  assert.equal(open.run, null, "cairn opened the session meanwhile: the question is dropped");
  assert.equal(open.pending, null);
  assert.match(open.why, /open now/i);
  // Yes for something else, or with nothing asked, runs nothing.
  assert.equal(S.answerStep(null, yes, { sinceAskMs: 5000 }).run, null);
  assert.equal(S.answerStep(ask.pending, { do: "yes", kind: "resume", id: "other" }, { sinceAskMs: 5000 }).run, null);
  assert.equal(S.answerStep(ask.pending, { do: "yes", kind: "rewind", id: "s1" }, { sinceAskMs: 5000, live: true }).run, null);
  assert.equal(S.answerStep(ask.pending, { do: "no" }, {}).pending, null);
  const words = S.confirmWords("resume", { label: "Fix", status: "idle" });
  assert.match(words.question, /another program has this session open \(it is idle\)/i);
  assert.match(words.question, /two writers/i);
  assert.equal(words.yes, "Resume it anyway");
});

test("watch: the view builds the watching screen without a form, buttons that change anything, or a key that answers", () => {
  const view = (code("view.js") + code("../kit/session.js"));
  const html = builtHtml();
  for (const id of ["watchbar", "watch-head", "watch-words", "watch-held", "watch-read", "watch-resume", "heldq"]) assert.match(html, new RegExp(`id="${id}"`), id);
  assert.match(html, /id="watchbar"[^>]*aria-label/, "the bar has a name");
  assert.match(view, /watchView\(/);
  // Rename and Fork, the message form, answers: shut while watching.
  assert.match(view, /nodes\.rename\.hidden\s*=[^;]*watched/);
  assert.match(view, /nodes\.fork\.hidden\s*=[^;]*watched/);
  assert.match(view, /watched\s*\?\s*null\s*:\s*promptActMap\.get/, "no act row under a prompt while watching");
  // The key handler gets no request while there is no live handle: y and n have nothing to answer.
  assert.match(view, /meta\?\.handle \? state\?\.requests\[0\]/);
  // The one place a resume is sent with `confirm`, and it is the press of Yes behind answerStep.
  assert.equal((view.match(/confirm:\s*true/g) ?? []).length, 1, "confirm: true is written once in the view");
  const press = /async function pressHeld[\s\S]*?\n  }\n/.exec(view)?.[0] ?? "";
  assert.ok(press, "found pressHeld");
  assert.match(press, /answerStep\(/);
  assert.match(press, /confirm:\s*true/);
  assert.ok(press.indexOf("answerStep(") < press.indexOf("confirm: true"), "after the step");
  const main = fs.readFileSync(path.join(PLAIN, "main.js"), "utf8");
  assert.doesNotMatch(main, /confirm:\s*true/, "main never adds it by itself");
  assert.match(main, /confirm/, "it only passes on what the view says");
  // No new single-key shortcut that changes anything: the keys main.js reads are the old ones.
  assert.doesNotMatch(main, /e\.key\s*===\s*["'](w|c|d|f|x|e)["']/);
  assert.doesNotMatch(view, /e\.key\s*===\s*["'](w|c|d)["']/);
});

test("watch: the store is the only file that calls the server, and the watch stream's token is a header and never in a URL", () => {
  const store = fs.readFileSync(path.join(ROOT, "web", "store.js"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
  for (const url of store.match(/`\/api\/[^`]*`|"\/api\/[^"]*"/g) ?? []) assert.doesNotMatch(url, /token/i, url);
  assert.match(store, /\/api\/past\/\$\{enc\([^)]*\)\}\/stream/);
  assert.match(store, /changes\/file\?path=/);
  for (const file of fs.readdirSync(PLAIN).filter((f) => f.endsWith(".js"))) assert.doesNotMatch(code(file), /X-Cairn-Token/, `${file} never touches the token`);
});

// ---- the changes view ---------------------------------------------------------------------------------------------

test("changes: a file's row says its status and counts in words as well as in signs", async () => {
  const { fileRow, statusLabel, countWords, countShort } = await changesMod();
  assert.equal(statusLabel({ status: "modified" }), "Modified");
  assert.equal(statusLabel({ status: "added" }), "Added");
  assert.equal(statusLabel({ status: "added", untracked: true }), "New (not tracked by git)");
  assert.equal(statusLabel({ status: "deleted" }), "Deleted");
  assert.equal(statusLabel({ status: "renamed", from: "a" }), "Renamed");
  assert.match(statusLabel({ status: "unmerged" }), /unmerged.*conflict/i);
  assert.equal(statusLabel({ status: "teleported" }), "teleported", "a status it does not know is shown as sent");
  assert.equal(countShort({ added: 2, removed: 1 }), "+2 -1");
  assert.equal(countWords({ added: 2, removed: 1 }), "2 lines added, 1 removed");
  assert.equal(countWords({ added: 1, removed: 0 }), "1 line added, 0 removed");
  assert.match(countWords({ binary: true, added: 0, removed: 0 }), /binary file/);
  assert.equal(countShort({ binary: true }), "binary");
  assert.match(countWords({ added: 3, removed: 0, partial: true }), /start of the file only/);
  const r = fileRow({ path: "src/a.js", status: "renamed", from: "src/old.js", added: 0, removed: 0 });
  assert.equal(r.path, "src/a.js");
  assert.match(r.from, /from src\/old\.js/);
  assert.match(r.label, /src\/a\.js: Renamed, from src\/old\.js, 0 lines added, 0 removed\./);
  assert.match(r.label, /Show what changed/);
  // A name is shown with hidden characters made visible.
  const odd = fileRow({ path: "x‮gpj.exe", status: "modified", added: 1, removed: 1 });
  assert.doesNotMatch(odd.path, /‮/);
  assert.match(odd.path, /�/);
  assert.doesNotMatch(odd.label, /‮/);
  assert.doesNotMatch(fileRow({ path: "a", status: "renamed", from: "b\u0007c" }).from, /\u0007/);
});

test("changes: the basis, the summary and every reason there is no list are shown in the server's words", async () => {
  const { basisWords, listSummary, truncatedWords, problemWords, BASIS_FALLBACK } = await changesMod();
  const basis = "Uncommitted changes in this folder, compared with the last commit (HEAD).";
  assert.equal(basisWords({ basis }), basis);
  assert.equal(basisWords({}), BASIS_FALLBACK);
  assert.equal(basisWords(null), BASIS_FALLBACK);
  assert.deepEqual(listSummary({ files: [{ path: "a" }], truncated: false }), { kind: "files", text: "1 file changed." });
  assert.equal(listSummary({ files: [{}, {}], truncated: false }).text, "2 files changed.");
  assert.match(listSummary({ files: [{}, {}], truncated: true }).text, /^the first 2 files changed/i);
  assert.equal(listSummary({ files: [] }).kind, "none");
  assert.match(listSummary({ files: [] }).text, /no uncommitted changes/i);
  // Any reason the server gave in words is shown as it was given, for every reason it has.
  for (const reason of ["no_git", "not_a_work_tree", "folder_gone", "too_slow", "git_refused", "git_failed", "repo_filters", "a_reason_not_invented_yet"]) {
    const words = `Server words for ${reason}.`;
    const s = listSummary({ basis: "b", files: [], truncated: false, unavailable: words, reason });
    assert.deepEqual(s, { kind: "unavailable", text: words }, reason);
  }
  assert.equal(listSummary(null).kind, "unavailable");
  assert.equal(truncatedWords({ files: [1, 2, 3], truncated: false }), null);
  assert.match(truncatedWords({ files: Array.from({ length: 300 }), truncated: true }), /first 300 files.*more/i);
  assert.equal(problemWords({ ok: false, error: "That file is not in the list." }), "That file is not in the list.");
  assert.equal(problemWords({ ok: false, unavailable: "No git." }), "No git.");
  assert.match(problemWords({ ok: false }, "that file's changes"), /could not read that file's changes/i);
  assert.doesNotMatch(problemWords({ error: "x‮y" }), /‮/);
});

test("changes: a diff's lines are told apart by a +/- column, and the lines before its first hunk are not changes", async () => {
  const { diffRows, diffNote, moreRowsWords, DIFF_FIRST, DIFF_CHUNK } = await changesMod();
  const diff = [
    "diff --git a/a.txt b/a.txt", "index 1..2 100644", "--- a/a.txt", "+++ b/a.txt",
    "@@ -1,3 +1,3 @@", " one", "-two", "+TWO", " three", "\\ No newline at end of file", "--- looks like a header", "+++ so does this", "",
  ].join("\n");
  const rows = diffRows(diff);
  assert.deepEqual(rows.map((r) => r.kind), ["head", "head", "head", "head", "hunk", "context", "remove", "add", "context", "note", "remove", "add"]);
  assert.deepEqual(rows.map((r) => r.mark), ["", "", "", "", "@@", " ", "-", "+", " ", "", "-", "+"]);
  assert.equal(rows[6].text, "two", "the marker is its own column: the text is without it");
  assert.equal(rows[10].text, "-- looks like a header", "inside a hunk a line that begins with --- is a removed line");
  assert.equal(rows[11].text, "++ so does this");
  assert.equal(rows.length, 12, "no empty last row from the trailing line break");
  // An untracked file: a hunk header and added lines, no file header.
  assert.deepEqual(diffRows("@@ -0,0 +1,2 @@\n+u1\n+u2\n").map((r) => r.mark), ["@@", "+", "+"]);
  // A second file section starts again with headers.
  assert.equal(diffRows("@@ -1 +1 @@\n-a\n+b\ndiff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n+c\n").map((r) => r.kind).join(","), "hunk,remove,add,head,head,head,hunk,add");
  // Nothing, or something that is not text, gives no rows; tabs are spaces and hidden characters are visible.
  assert.deepEqual(diffRows(""), []);
  assert.deepEqual(diffRows(null), []);
  assert.equal(diffRows("@@ -1 +1 @@\n+\tx").at(1).text, "    x");
  assert.doesNotMatch(diffRows("@@ -1 +1 @@\n+a‮b").at(1).text, /‮/);
  // The marks are in the text of the page, not only in colour.
  assert.ok(rows.filter((r) => r.kind === "add").every((r) => r.mark === "+"));
  assert.ok(rows.filter((r) => r.kind === "remove").every((r) => r.mark === "-"));
  assert.match(diffNote({ binary: true }), /binary file/i);
  assert.match(diffNote({ diff: "", truncated: false }), /no text changes/i);
  assert.match(diffNote({ diff: "x", truncated: true }), /cut/i);
  assert.equal(diffNote({ diff: "x", truncated: false }), null);
  assert.ok(DIFF_FIRST > 0 && DIFF_CHUNK > DIFF_FIRST);
  assert.match(moreRowsWords(10), /last 10 lines/);
  assert.match(moreRowsWords(DIFF_CHUNK + 5000), /not shown/);
});

test("changes: the panel is read only, asks the store for the lists on open and on Refresh, and never on a timer", () => {
  const view = (code("view.js") + code("../kit/session.js"));
  const html = builtHtml();
  for (const id of ["changes", "changes-open", "changes-refresh", "changes-close", "changes-basis", "changes-summary", "changes-list", "changes-diff"]) assert.match(html, new RegExp(`id="${id}"`), id);
  assert.match(html, /id="changes-open"[^>]*type="button"/);
  assert.match(html, /id="changes-refresh"[^>]*type="button"/);
  assert.match(view, /actions\.changes\(/);
  assert.match(view, /actions\.changeFile\(/);
  assert.match(view, /fileRow\(/);
  assert.match(view, /diffRows\(/);
  assert.match(view, /basisWords\(/);
  // The end marker is a comment, so the section is cut from the raw source and its comments are taken out after.
  const raw = fs.readFileSync(path.join(ROOT, "web", "kit", "session.js"), "utf8"); // PLAN-2026-12-08-2, E2: the session view moved to the kit
  const panel = (/function openChanges[\s\S]*?\n  \/\/ -- end of changes/.exec(raw)?.[0] ?? "").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
  assert.ok(panel, "found the changes section");
  assert.doesNotMatch(panel, /setInterval|setTimeout\(\s*\w+,\s*\d{4,}/, "no polling");
  assert.doesNotMatch(panel, /keydown|e\.key|\.key ===/, "no key of its own changes anything");
  const main = fs.readFileSync(path.join(PLAIN, "main.js"), "utf8");
  assert.match(main, /store\.commands\.changes\(/);
  assert.match(main, /store\.commands\.changeFile\(/);
  assert.doesNotMatch(view, /innerHTML|insertAdjacentHTML|outerHTML/);
});

// ---- the rewind question: its buttons are outside its scroll ----------------------------------------------------------------------------

test("acts: the rewind question has a scrolling body and a footer for its buttons, as the tool request has, and no sticky bar", () => {
  const css = fs.readFileSync(path.join(PLAIN, "style.css"), "utf8");
  const view = (code("view.js") + code("../kit/session.js"));
  assert.match(css, /\.rewindq\s+\.rwbody\s*\{[^}]*overflow(-y)?:\s*auto/, "what is long scrolls in the body");
  assert.match(css, /\.rewindq\s+\.rwactions\s*\{[^}]*flex:\s*0 0 auto/, "the choices' actions are a footer that is never scrolled away");
  assert.match(css, /\.rewindq\s*\{[^}]*display:\s*flex[^}]*flex-direction:\s*column/s, "a column: body above footer");
  assert.match(css, /\.actspanel:has\(\.rewindq:not\(\[hidden\]\)\)\s*\{[^}]*display:\s*flex/s, "the panel keeps the question inside its cap");
  assert.doesNotMatch(css, /position:\s*sticky/);
  // The question opens at the top of its body: its heading and files first.
  assert.match(view, /class:\s*"rwbody"/);
  assert.match(view, /rwbody[\s\S]{0,200}scrollTop\s*=\s*0|scrollTop\s*=\s*0[\s\S]{0,200}rwbody/);
  // The choices are not in the scrolling part: they sit between it and the buttons, so a person sees that there is a choice, and what
  // it is, as the question opens. Tab order is the choices, then the confirm, then Cancel (the safe answer, which has the focus first).
  const draw = /function drawRewind\(\)[\s\S]*?\n  }\n/.exec(view)?.[0] ?? "";
  assert.match(draw, /el\("div",\s*\{\s*class:\s*"rwactions"\s*\},\s*confirm,\s*cancel\)/, "the confirm comes before Cancel, in the page and on screen");
  assert.match(draw, /box\.append\(body,\s*group,\s*el\("div",\s*\{\s*class:\s*"rwactions"/, "body, then the choices, then the footer");
  assert.doesNotMatch(draw, /body\.append\(group/, "the choices are not in the scrolling body");
  assert.match(draw, /aria-describedby[^;]*rewind-choices-legend/, "Cancel's description points at the choice, for a screen reader that is on it");
  assert.match(css, /\.rewindq\s+fieldset\.rwchoices\s*\{[^}]*flex:\s*0 0 auto/, "the choices are never scrolled away or squeezed out");
});

test("watch: nothing that acts on a session is reachable while one is watched or while a watch is opening", async () => {
  const { mayDrive } = await watchMod();
  assert.equal(mayDrive({ handle: "h1", watching: false, watchOpening: null }).ok, true);
  assert.equal(mayDrive({}).ok, true);
  for (const meta of [{ watchOpening: "s1" }, { handle: "h1", watchOpening: "s1" }, { watching: true, reading: "s1" }]) {
    const r = mayDrive(meta);
    assert.equal(r.ok, false, JSON.stringify(meta));
    assert.ok(r.why && r.why.length > 20, "and says why");
  }
  // The view uses it for every control that acts: rename, fork, rewind, the message form, and the answers.
  const view = (code("view.js") + code("../kit/session.js"));
  assert.match(view, /mayDrive\(/, "the view asks");
  assert.match(view, /watched\s*=\s*watch\s*!==\s*null\s*\|\|\s*!mayDrive\(meta\)\.ok/, "watched also holds while a watch is opening");
});

test("watch: the watch bar has a way back to the list next to Read and Resume, in words", () => {
  const html = builtHtml();
  const bar = /<[^>]*id="watchbar"[\s\S]*?<\/section>|<[^>]*id="watchbar"[\s\S]*?<\/div>\s*<\/div>/.exec(html)?.[0] ?? "";
  assert.match(bar, /id="watch-read"/);
  assert.match(bar, /id="watch-resume"/);
  assert.match(bar, /id="watch-back"[^>]*>\s*Back to all sessions\s*</, "a control with those words");
  const view = (code("view.js") + code("../kit/session.js"));
  assert.match(view, /watchBack\.hidden\s*=\s*!watch\.offers\.back/);
  assert.match(view, /watchBack\.addEventListener\("click",\s*\(\)\s*=>\s*actions\.navigate\("\/"\)\)/, "it goes to the list");
});

// ---- a conditional null handed to append() is the text "null" ------------------------------------------------------------------------------

/**
 * The arguments of every direct DOM insertion call (append, prepend, after, before, replaceChildren) in `src` that can be null,
 * undefined or false, as they are written: a conditional ending in `: null`, a `?? null`, a `&&` or a `||`. Those add the TEXT "null"
 * (or "false") to the page. el() and put() drop such arguments themselves, so only the direct calls matter. Arguments inside a nested
 * call are not looked at: they are that call's.
 */
function nullableInsertions(src) {
  const found = [];
  const re = /\.(append|prepend|after|before|replaceChildren)\(/g;
  let m;
  while ((m = re.exec(src))) {
    let i = m.index + m[0].length;
    let depth = 0;
    let top = "";
    const args = [];
    for (; i < src.length; i++) {
      const c = src[i];
      if (c === "'" || c === '"' || c === "`") {
        const q = c;
        i++;
        while (i < src.length && src[i] !== q) i += src[i] === "\\" ? 2 : 1;
        top += "S";
        continue;
      }
      if (c === "(" || c === "[" || c === "{") { depth++; if (depth === 1) top += "G"; continue; }
      if (c === ")" || c === "]" || c === "}") {
        if (depth === 0) break;
        depth--;
        continue;
      }
      if (depth === 0 && c === ",") { args.push(top); top = ""; continue; }
      if (depth === 0) top += c;
    }
    args.push(top);
    for (const a of args) {
      const flat = a.trim();
      if (/:\s*(null|undefined|false)\s*$/.test(flat) || /\?\s*(null|undefined|false)\s*:/.test(flat) || /\?\?\s*(null|undefined)\b/.test(flat) || /&&|\|\|/.test(flat)) found.push(`${m[1]}(${flat})`);
    }
  }
  return found;
}

test("web/plain: no append(), prepend(), after(), before() or replaceChildren() is handed a value that can be null, undefined or false (it would be shown as text)", () => {
  // The scan is of the code of every client file. It would have caught `li.append(open, when, held ? el(...) : null)`.
  assert.deepEqual(nullableInsertions('li.append(open, el("span", {}), held ? el("span", { text: held.text }) : null);'), ['append(held ? elGS : null)'], "the scan finds the bug it is for");
  assert.deepEqual(nullableInsertions("a.append(x && el(\"b\")); b.before(c ?? null);").length, 2);
  assert.deepEqual(nullableInsertions('ul.append(cond ? el("a") : el("b"), ...rows);'), [], "a choice between two nodes is fine");
  assert.deepEqual(nullableInsertions('ul.append(el("li", {}, kid ? el("b") : null));'), [], "inside el() a null is dropped by el");
  const bad = [];
  for (const file of fs.readdirSync(PLAIN).filter((f) => f.endsWith(".js"))) for (const hit of nullableInsertions(code(file))) bad.push(`${file}: ${hit}`);
  // PLAN-2026-12-08-2, E2: and every file of the kit, which builds the session's parts.
  for (const file of fs.readdirSync(path.join(ROOT, "web", "kit")).filter((f) => f.endsWith(".js"))) for (const hit of nullableInsertions(code(`../kit/${file}`))) bad.push(`kit/${file}: ${hit}`);
  assert.deepEqual(bad, []);
});

test("sessions: a row that is live, or not held, has no text node reading null", () => {
  const view = (code("view.js") + code("../kit/session.js"));
  const row = /function makeRow\(r\)[\s\S]*?const acts = /.exec(view)?.[0] ?? "";
  assert.ok(row, "found makeRow");
  assert.doesNotMatch(row, /\.append\([^;]*:\s*null\)/);
  assert.match(row, /put\(li,|el\("span", \{ class: "held"/);
});

test("displayName: invisible and bidi formatting characters are all made visible", () => {
  const hidden = ["\u061C", "\u2060", "\u2061", "\u2062", "\u2063", "\u2064", "\u2065", "\u206A", "\u206B", "\u206C", "\u206D", "\u206E", "\u206F", "\u200B", "\u200E", "\u200F", "\u202A", "\u202E", "\u2066", "\u2069", "\uFEFF"];
  for (const ch of hidden) {
    const shown = Cmp.displayName(`a${ch}b`);
    assert.equal(shown, `a${Cmp.PLACEHOLDER}b`, `U+${ch.codePointAt(0).toString(16).toUpperCase()}`);
  }
  assert.equal(Cmp.displayName("plain \u00E9 \u65E5\u672C \u{1F389} - \u2013 \u2014"), "plain \u00E9 \u65E5\u672C \u{1F389} - \u2013 \u2014", "what is meant to be seen is untouched");
});

// ======================================================================================================
// PLAN-2026-12-08, E2: all projects, always there. The list of projects and sessions is a sidebar beside the open session.
// These tests build the real page (index.html, view.js) on a small stand-in for a browser (test/fake-dom.js) and look at what
// it shows: which projects and rows there are, which is marked, what a row says, where the focus is.
// ======================================================================================================

import { loadPage, shown } from "./fake-dom.js";
import { inspect as e2Inspect } from "node:util";
/** Node identity, said briefly when it fails (an assertion that prints two whole pages takes minutes). */
const sameNode = (a, b, msg = "") => assert.ok(a === b, `${msg} (got ${e2Inspect(a)}, wanted ${e2Inspect(b)})`);
const notSameNode = (a, b, msg = "") => assert.ok(a !== b, `${msg} (both ${e2Inspect(a)})`);

import { createStore } from "../web/store.js";

const E2_HOUR = 60 * 60 * 1000;
const sid = (n) => `bbbbbbbb-0000-4000-8000-${String(n).padStart(12, "0")}`;
const e2Past = (n, cwd, hoursAgo, extra = {}) => ({ sessionId: sid(n), cwd, title: `${cwd.split("/").pop()} ${n}`, updatedAt: new Date(Date.now() - hoursAgo * E2_HOUR).toISOString(), startedIn: null, liveId: null, ...extra });
const e2Live = (id, cwd, extra = {}) => ({ id, sessionId: null, title: `live in ${cwd.split("/").pop()}`, cwd, phase: "working", mode: "default", model: "haiku", effort: null, waiting: 0, ended: false, ...extra });
const e2Meta = (extra = {}) => ({ handle: null, reading: null, watching: false, watchOpening: null, watchOver: null, connection: "none", note: null, attempt: 0, capabilities: { modes: ["default"], models: [{ id: "haiku", label: "Haiku" }] }, sessionCommands: null, sessions: [], past: [], pastLoading: false, pastError: null, notice: null, error: null, ...extra });
const e2State = (extra = {}) => ({ ...initialState({}), ...extra });
const ev = (key, target, extra = {}) => ({ key, code: "", ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, repeat: false, isComposing: false, target, defaultPrevented: false, preventDefault() {}, ...extra });

/** The real page, built by the real view, with every action recorded. `answers` gives what an action resolves to. */
let pageNow = null; // one page is installed at a time: a second one in a test takes the first one's place
async function builtPage(t, { narrow = false, answers = {} } = {}) {
  pageNow?.uninstall();
  const page = loadPage(fs.readFileSync(path.join(PLAIN, "index.html"), "utf8"));
  pageNow = page.install();
  page.setNarrow(narrow);
  t.after(() => {
    if (pageNow !== page) return;
    page.uninstall();
    pageNow = null;
  });
  const { createView } = await import("../web/plain/view.js");
  const calls = [];
  const actions = new Proxy({}, {
    get: (_, name) => (...args) => {
      calls.push([name, ...args]);
      const a = answers[name];
      return typeof a === "function" ? a(...args) : Promise.resolve(a ?? { ok: true });
    },
  });
  const view = createView(actions);
  const $ = page.$;
  const sidebar = $("sidebar");
  const groups = () => [...$("groups").querySelectorAll("section.group")];
  const groupName = (g) => g.querySelector("span.gname").textContent;
  const rowTitles = (g) => g.querySelectorAll("a.open").map((a) => a.textContent);
  const rowOf = (title) => $("groups").querySelectorAll("li.srow").find((li) => li.querySelector("a.open").textContent === title) ?? null;
  return { page, view, calls, $, sidebar, groups, groupName, rowTitles, rowOf, doc: page.document };
}

test("sidebar: every project, beside the open session", async (t) => {
  // T4. Sessions in three folders; the one open is a live session in beta.
  const p = await builtPage(t);
  const past = [e2Past(1, "/work/alpha", 1), e2Past(2, "/work/alpha", 5), e2Past(3, "/work/beta", 30, { liveId: "LB" }), e2Past(4, "/work/gamma", 3)];
  const sessions = [e2Live("LB", "/work/beta", { sessionId: sid(3) })];
  p.view.update(e2State({ cwd: "/work/beta", title: "beta 3", phase: "working" }), e2Meta({ handle: "LB", connection: "live", sessions, past }));

  assert.ok(shown(p.$("session")), "the open session is shown");
  assert.ok(shown(p.sidebar), "and the list beside it");
  assert.ok(!shown(p.$("start")), "the page with no session is not");
  assert.ok(!p.$("session").contains(p.sidebar) && !p.sidebar.contains(p.$("session")), "the list is beside the session, not in it");

  const gs = p.groups();
  assert.deepEqual(gs.map(p.groupName), ["beta", "alpha", "gamma"], "every project that has sessions, the most recently active first (one that is running now first)");
  assert.deepEqual(gs.map(p.rowTitles), [["beta 3"], ["alpha 1", "alpha 2"], ["gamma 4"]], "each with its sessions under it");

  const marked = p.sidebar.querySelectorAll("[aria-current]");
  assert.equal(marked.length, 1, "one session is marked as the one open");
  assert.equal(marked[0].textContent, "beta 3");
  const row = marked[0].closest("li");
  assert.ok(row.classList.contains("current"), "its row looks different, too");
  sameNode(marked[0].closest("section").querySelector("span.gname").textContent, "beta", "under its own project");
  assert.match(p.page.text(row), /Showing/, "and says so in words");
  assert.match(p.page.text(row), /Working/, "it says what it is doing");
  assert.doesNotMatch(p.page.text(p.sidebar), /\bnull\b|\bundefined\b|\[object/, "nothing on the list reads null");

  // Reading a past session marks that one instead.
  p.view.update(e2State({ cwd: "/work/gamma", title: "gamma 4" }), e2Meta({ reading: sid(4), connection: "past", sessions, past }));
  const now = p.sidebar.querySelectorAll("[aria-current]");
  assert.deepEqual(now.map((a) => a.textContent), ["gamma 4"]);
  assert.ok(shown(p.sidebar) && shown(p.$("session")));
});

test("sidebar: a session that needs you says so", async (t) => {
  // T6. Session A is open and the cursor is in its message box; session B, in another project, starts waiting on the user.
  // The store keeps the live list current while a session is open; one refresh later B's row says so, and the cursor has not moved.
  const p = await builtPage(t);
  const stateA = e2State({ cwd: "/work/alpha", title: "the open one", phase: "working" });
  let live = [e2Live("LA", "/work/alpha", { title: "the open one" }), e2Live("LB", "/work/beta", { title: "the other one" })];
  const fetchFn = async (url) => {
    const u = String(url);
    const body = u.startsWith("/api/sessions") ? live : u.startsWith("/api/past") ? [] : u.startsWith("/api/capabilities") ? { modes: ["default"], models: [] } : null;
    return { ok: body !== null, status: body ? 200 : 404, json: async () => structuredClone(body) };
  };
  class Source {
    constructor() {
      this.on = {};
      setImmediate(() => this.on.state?.forEach((f) => f({ data: JSON.stringify(stateA), lastEventId: "0" })));
    }
    addEventListener(type, fn) { (this.on[type] ??= []).push(fn); }
    close() {}
  }
  const timers = [];
  const store = createStore({ fetch: fetchFn, EventSource: Source, token: "tok", setTimeout: (fn, ms) => (timers.push({ fn, ms }), timers.length), clearTimeout: (i) => { if (timers[i - 1]) timers[i - 1].fn = null; } });
  t.after(() => store.close());
  store.subscribe((s) => p.view.update(s, store.meta.get()));
  store.meta.subscribe((m) => p.view.update(store.getState(), m));

  store.meta.attach("LA");
  await settle();
  await Promise.all([store.meta.refreshSessions(), store.meta.refreshPast()]);
  const stop = store.meta.keepSessionsCurrent();
  assert.equal(typeof stop, "function");

  const box = p.$("prompt");
  sameNode(p.doc.activeElement, box, "the open session's message box has the cursor");
  box.value = "half a thought";
  const focusMoves = p.doc.focusLog.length;
  const other = () => p.rowOf("the other one");
  assert.match(p.page.text(other()), /Working/, "the other session's row says what it is doing");

  live = [live[0], { ...live[1], phase: "waiting", waiting: 1 }];
  const due = timers.filter((x) => x.fn);
  assert.equal(due.length, 1, "one refresh is waiting");
  assert.ok(due[0].ms > 0 && due[0].ms <= 3000, "and it comes within a few seconds");
  const refresh = due[0].fn;
  due[0].fn = null; // it has run
  refresh();
  await settle();
  await settle();

  const said = other().querySelector(".rphase");
  assert.ok(said, "a live row has its phase as words of its own");
  assert.match(said.textContent, /^Waiting on you/);
  assert.equal(said.dataset.phase, "waiting", "and is marked so it can be seen from across the room");
  assert.match(p.page.text(p.rowOf("the open one")), /Working/, "the open one still says Working");
  sameNode(p.doc.activeElement, box, "the cursor is still in the message box");
  assert.equal(p.doc.focusLog.length, focusMoves, "nothing was given the focus");
  assert.equal(box.value, "half a thought", "and nothing typed was touched");
  assert.ok(timers.filter((x) => x.fn).length >= 1, "it keeps refreshing");

  stop();
  assert.equal(timers.filter((x) => x.fn).length, 0, "until it is told to stop");
});

test("sidebar: new session in a known project", async (t) => {
  // T7. Each project has a New session button; pressed, a session starts in that folder and no path is typed.
  const p = await builtPage(t, { answers: { start: () => new Promise(() => {}) } });
  const past = [e2Past(1, "/work/alpha", 1), e2Past(2, "/work/beta", 2)];
  p.view.update(e2State(), e2Meta({ sessions: [], past }));
  assert.ok(shown(p.$("start")), "with no session open, the right side is the page that says so");
  assert.match(p.page.text(p.$("start")), /No session is open/);
  assert.ok(shown(p.$("cwd")) && p.$("start").contains(p.$("cwd")), "and offers the folder box for a project cairn has not seen");

  const beta = p.groups().find((g) => p.groupName(g) === "beta");
  const button = beta.querySelector("button.newhere");
  assert.ok(button, "the project has a New session button");
  assert.equal(button.textContent, "New session");
  assert.match(button.getAttribute("aria-label"), /New session in beta/, "named for its project");
  assert.equal(button.type, "button");
  button.click();
  assert.deepEqual(p.calls.filter((c) => c[0] === "start"), [["start", "/work/beta"]], "it starts a session in that folder");
  assert.equal(p.$("cwd").value, "", "with nothing typed");

  // With a session open, every project still has one, and the folder box is in the list.
  const p2 = await builtPage(t, { answers: { start: () => new Promise(() => {}) } });
  p2.view.update(e2State({ cwd: "/work/alpha", phase: "finished" }), e2Meta({ handle: "LA", connection: "live", sessions: [e2Live("LA", "/work/alpha", { phase: "finished" })], past }));
  const b2 = p2.groups().find((g) => p2.groupName(g) === "beta").querySelector("button.newhere");
  b2.click();
  assert.deepEqual(p2.calls.filter((c) => c[0] === "start"), [["start", "/work/beta"]]);
  assert.ok(p2.sidebar.contains(p2.$("cwd")) && shown(p2.$("cwd")), "beside a session, the folder box is in the list");

  // Through the store, the folder is the one sent, and nothing else.
  const sent = [];
  const store = createStore({
    fetch: async (url, init = {}) => {
      sent.push({ url: String(url), method: init.method ?? "GET", body: init.body ? JSON.parse(init.body) : null });
      return { ok: true, status: 200, json: async () => ({ id: "NEW" }) };
    },
    EventSource: class { addEventListener() {} close() {} },
    token: "tok",
  });
  t.after(() => store.close());
  const r = await store.commands.start({ cwd: p.calls.find((c) => c[0] === "start")[1] });
  assert.equal(r.ok, true);
  assert.deepEqual(sent.filter((s) => s.method === "POST"), [{ url: "/api/sessions", method: "POST", body: { cwd: "/work/beta" } }]);
});

test("sidebar: the list is beside a past session and a watched one too, and a session's row says what it is doing in words", async () => {
  const S = await import("../web/plain/sessions.js");
  const [w] = S.sessionRows({ live: [e2Live("L1", "/w/a", { phase: "waiting", waiting: 2 })], past: [] });
  assert.deepEqual(S.rowStatus(w, Date.now()), { phase: "Waiting on you (2 requests waiting)", kind: "waiting", when: "" });
  const [k] = S.sessionRows({ live: [e2Live("L1", "/w/a", { phase: "working" })], past: [] });
  assert.equal(S.rowStatus(k).phase, "Working");
  assert.equal(S.rowStatus(k).kind, "working");
  const [e] = S.sessionRows({ live: [e2Live("L1", "/w/a", { ended: true })], past: [] });
  assert.deepEqual([S.rowStatus(e).phase, S.rowStatus(e).kind], ["Ended", "ended"]);
  const [pp] = S.sessionRows({ live: [], past: [e2Past(1, "/w/a", 2)] });
  assert.deepEqual(S.rowStatus(pp, Date.now()), { phase: null, kind: null, when: "last active 2 hours ago" });
});

test("sidebar: it folds away behind one button and one key, and in a narrow window it is folded while a session is open", async (t) => {
  const S = await import("../web/plain/sessions.js");
  const chord = (extra = {}) => ev("S", null, { code: "KeyS", ctrlKey: true, shiftKey: true, ...extra });
  assert.equal(S.foldKey(chord()), "fold");
  assert.equal(S.foldKey(chord({ key: "s" })), "fold");
  for (const extra of [{ metaKey: true }, { altKey: true }, { repeat: true }, { isComposing: true }, { shiftKey: false }, { ctrlKey: false }]) assert.equal(S.foldKey(chord(extra)), null, JSON.stringify(extra));
  assert.equal(S.foldKey(ev("s", null)), null, "a plain s is not it");

  // Wide: the list is there; the key and the button fold it and bring it back, and the button says which.
  const p = await builtPage(t);
  const sessions = [e2Live("LA", "/work/alpha"), e2Live("LB", "/work/beta")];
  p.view.update(e2State({ cwd: "/work/alpha", phase: "working" }), e2Meta({ handle: "LA", connection: "live", sessions }));
  const toggle = p.$("sidebar-toggle");
  assert.ok(toggle && shown(toggle), "one button, always on screen");
  assert.equal(toggle.getAttribute("aria-controls"), "sidebar");
  assert.equal(toggle.getAttribute("aria-expanded"), "true");
  const box = p.$("prompt");
  sameNode(p.doc.activeElement, box);
  assert.equal(p.view.sidebarKey(chord({ target: box })), true, "the key works from the message box");
  assert.ok(!shown(p.sidebar), "folded");
  assert.equal(toggle.getAttribute("aria-expanded"), "false");
  sameNode(p.doc.activeElement, box, "folding from the box leaves the cursor there");
  assert.equal(p.view.sidebarKey(chord({ target: box })), true);
  assert.ok(shown(p.sidebar), "back");
  sameNode(p.doc.activeElement, box, "and the cursor still has not moved");
  toggle.click();
  assert.ok(!shown(p.sidebar), "the button folds it");
  toggle.click();
  assert.ok(shown(p.sidebar), "and brings it back");
  // Folding it while the focus is in it puts the focus back in the session, not nowhere.
  p.rowOf("live in beta").querySelector("a.open").focus();
  p.view.sidebarKey(chord({ target: p.doc.activeElement }));
  assert.ok(!shown(p.sidebar));
  sameNode(p.doc.activeElement, box);

  // Narrow: folded while a session is open; s brings it and goes to the open session's row; choosing a session folds it again.
  const n = await builtPage(t, { narrow: true });
  n.view.update(e2State({ cwd: "/work/alpha", phase: "working" }), e2Meta({ handle: "LA", connection: "live", sessions }));
  assert.ok(!shown(n.sidebar), "a narrow window gives the session the room");
  assert.equal(n.$("sidebar-toggle").getAttribute("aria-expanded"), "false");
  assert.equal(n.view.screenKey(ev("s", n.doc.body), false), true, "s goes to the list");
  assert.ok(shown(n.sidebar), "which unfolds");
  sameNode(n.doc.activeElement, n.rowOf("live in alpha").querySelector("a.open"), "on the open session's own row");
  const link = n.rowOf("live in beta").querySelector("a.open");
  link.focus();
  link.click();
  assert.deepEqual(n.calls.filter((c) => c[0] === "navigate"), [["navigate", "/?s=LB"]], "choosing a session goes to it");
  n.view.update(e2State({ cwd: "/work/beta", phase: "working" }), e2Meta({ handle: "LB", connection: "live", sessions }));
  assert.ok(!shown(n.sidebar), "and the list folds away again");
  sameNode(n.doc.activeElement, n.$("prompt"), "the cursor is in the chosen session's message box");

  // With no session open the list is shown, narrow or not: there is nothing else to show.
  n.view.update(e2State(), e2Meta({ sessions }));
  assert.ok(shown(n.sidebar) && shown(n.$("start")));
});

test("sidebar: the list's keys work in it beside a session, and the session's keys outside it", async (t) => {
  const p = await builtPage(t);
  const sessions = [e2Live("LA", "/work/alpha"), e2Live("LB", "/work/beta"), e2Live("LC", "/work/gamma")];
  p.view.update(e2State({ cwd: "/work/alpha", phase: "working" }), e2Meta({ handle: "LA", connection: "live", sessions }));
  const links = () => p.$("groups").querySelectorAll("a.open");
  // From the session (the log), the list's keys are not the list's: / is the message box's, ArrowDown scrolls.
  const log = p.$("log");
  assert.equal(p.view.listKey(ev("ArrowDown", log), false), false);
  assert.equal(p.view.listKey(ev("/", log), false), false);
  assert.equal(p.view.listKey(ev("n", log), false), false);
  // s goes to the list; there the same keys as ever.
  p.view.screenKey(ev("s", log), false);
  sameNode(p.doc.activeElement, p.rowOf("live in alpha").querySelector("a.open"));
  assert.equal(p.view.listKey(ev("ArrowDown", p.doc.activeElement), false), true);
  sameNode(p.doc.activeElement, links()[1]);
  assert.equal(p.view.listKey(ev("j", p.doc.activeElement), false), true);
  sameNode(p.doc.activeElement, links()[2]);
  assert.equal(p.view.listKey(ev("Home", p.doc.activeElement), false), true);
  sameNode(p.doc.activeElement, links()[0]);
  assert.equal(p.view.listKey(ev("End", p.doc.activeElement), false), true);
  sameNode(p.doc.activeElement, links()[2]);
  assert.equal(p.view.listKey(ev("/", p.doc.activeElement), false), true);
  sameNode(p.doc.activeElement, p.$("filter"), "/ in the list is the filter");
  assert.equal(p.view.listKey(ev("ArrowDown", p.$("filter")), true), true);
  assert.equal(p.view.listKey(ev("n", p.doc.activeElement), false), true);
  sameNode(p.doc.activeElement, p.$("cwd"), "n is the folder box, which is in the list beside a session");
  assert.ok(p.sidebar.contains(p.$("cwd")));
  // Ctrl+/ reaches the filter from anywhere, the message box too (a deliberate chord; nothing does it by itself).
  assert.equal(p.view.listKey(ev("/", p.$("prompt"), { ctrlKey: true }), true), true);
  sameNode(p.doc.activeElement, p.$("filter"));
  // Enter on a row opens it. (Down from the filter is the first row, here the open session's own; j goes on to the next.)
  p.view.listKey(ev("ArrowDown", p.$("filter")), true);
  p.view.listKey(ev("j", p.doc.activeElement), false);
  const at = p.doc.activeElement;
  assert.equal(p.view.listKey(ev("Enter", at), false), true);
  assert.equal(p.calls.filter((c) => c[0] === "navigate").at(-1)[1], at.href, "Enter opens the row it is on");

  // With a plain tool request waiting, n in the list is still the folder box (fix round: y and n never answer from the list).
  const request = { requestId: "q1", type: "tool", tool: "Bash", input: { command: "ls" }, suggestions: [] };
  p.view.update(e2State({ cwd: "/work/alpha", phase: "waiting", requests: [request] }), e2Meta({ handle: "LA", connection: "live", sessions }));
  p.rowOf("live in beta").querySelector("a.open").focus();
  assert.equal(p.view.listKey(ev("n", p.doc.activeElement), false), true, "the folder box, as the hint says");
  sameNode(p.doc.activeElement, p.$("cwd"));
});

test("sidebar: the fold key and the way to the list are in the key list and in the page's key hints; the old link to the first screen is gone", () => {
  const main = fs.readFileSync(path.join(PLAIN, "main.js"), "utf8");
  const head = main.slice(0, main.indexOf("import "));
  assert.match(head, /Ctrl\+Shift\+S/, "main.js's key list names the fold key");
  assert.match(head, /\bs\b[^\n]*list/i);
  const html = fs.readFileSync(path.join(PLAIN, "index.html"), "utf8");
  assert.match(html, /<kbd>Ctrl<\/kbd>\+<kbd>Shift<\/kbd>\+<kbd>S<\/kbd>/, "the page's key hints name it");
  assert.match(html, /id="sidebar-toggle"[^>]*aria-keyshortcuts="Control\+Shift\+S"|aria-keyshortcuts="Control\+Shift\+S"[^>]*id="sidebar-toggle"/);
  assert.doesNotMatch(html, /id="all"/, "the session no longer has a link back to a separate list");
  assert.doesNotMatch(fs.readFileSync(path.join(PLAIN, "style.css"), "utf8"), /position:\s*sticky/);
});

test("sidebar: choosing another session only follows it; nothing is stopped or closed on the way", async (t) => {
  const p = await builtPage(t);
  const sessions = [e2Live("LA", "/work/alpha"), e2Live("LB", "/work/beta")];
  p.view.update(e2State({ cwd: "/work/alpha", phase: "working" }), e2Meta({ handle: "LA", connection: "live", sessions }));
  p.rowOf("live in beta").querySelector("a.open").click();
  p.view.update(e2State({ cwd: "/work/beta", phase: "working" }), e2Meta({ handle: "LB", connection: "live", sessions }));
  const names = p.calls.map((c) => c[0]);
  for (const bad of ["close", "stop", "interrupt", "answer"]) assert.ok(!names.includes(bad), `${bad} was not called`);
  assert.match(p.page.text(p.rowOf("live in alpha")), /Working/, "the one left is still listed as working");
});

test("sidebar: a session started from the folder box beside a session gets the cursor when it opens; choosing the one shown goes back to it", async (t) => {
  const p = await builtPage(t, { narrow: true, answers: { start: () => new Promise(() => {}) } });
  const sessions = [e2Live("LA", "/work/alpha")];
  p.view.update(e2State({ cwd: "/work/alpha", phase: "working" }), e2Meta({ handle: "LA", connection: "live", sessions }));
  p.view.screenKey(ev("s", p.doc.body), false);
  assert.ok(shown(p.sidebar));
  // The row of the session already shown: the list folds again (narrow) and the cursor is back in the session.
  p.doc.activeElement.click();
  assert.ok(!shown(p.sidebar));
  sameNode(p.doc.activeElement, p.$("prompt"));
  assert.deepEqual(p.calls.filter((c) => c[0] === "navigate"), [], "nothing to go to");
  // The folder box in the list starts a session, and the new one has the cursor once it is open.
  p.view.screenKey(ev("s", p.doc.body), false);
  p.$("cwd").focus();
  p.$("cwd").value = "/work/new";
  p.$("startform").dispatchEvent({ type: "submit", bubbles: true });
  assert.deepEqual(p.calls.filter((c) => c[0] === "start"), [["start", "/work/new"]]);
  p.view.update(e2State({ cwd: "/work/new", phase: "ready" }), e2Meta({ handle: "LN", connection: "live", sessions: [...sessions, e2Live("LN", "/work/new", { phase: "ready" })] }));
  sameNode(p.doc.activeElement, p.$("prompt"));
  assert.ok(!shown(p.sidebar), "and the list is folded again");
});

// ---- E2 fix round: review and keyboard walk-through findings ------------------------------------------------------------------

const e2Sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const e2Tool = (extra = {}) => ({ requestId: "q1", type: "tool", tool: "Bash", input: { command: "ls" }, title: null, description: null, suggestions: [], questions: null, plan: null, agentId: null, ts: null, ...extra });
const e2Key = (target, type = "keydown") => target.dispatchEvent({ type, bubbles: true, key: "x", target });

test("sidebar fix 1: a request never takes the focus from the list's text boxes, and y typed there or after never answers", async (t) => {
  const p = await builtPage(t);
  const sessions = [e2Live("LA", "/work/alpha"), e2Live("LB", "/work/beta")];
  const past = [e2Past(1, "/work/alpha", 1)];
  const working = e2State({ cwd: "/work/alpha", phase: "working" });
  p.view.update(working, e2Meta({ handle: "LA", connection: "live", sessions, past }));
  for (const [name, box] of [["the filter", () => p.$("filter")], ["the folder box", () => p.$("cwd")]]) {
    p.view.update(working, e2Meta({ handle: "LA", connection: "live", sessions, past }));
    box().focus();
    e2Key(box());
    p.view.update(e2State({ cwd: "/work/alpha", phase: "waiting", requests: [e2Tool({ requestId: `q-${name}` })] }), e2Meta({ handle: "LA", connection: "live", sessions, past }));
    sameNode(p.doc.activeElement, box(), `${name} keeps the focus when a request arrives`);
    await e2Sleep(600);
    assert.equal(p.view.key(ev("y", box()), true), false, `y in ${name} is a letter`);
    sameNode(p.doc.activeElement, box());
  }
  assert.deepEqual(p.calls.filter((c) => c[0] === "answer"), [], "nothing was answered");
});

test("sidebar fix 1: a row's rename field is a typing place too", async (t) => {
  const p = await builtPage(t);
  const past = [e2Past(1, "/work/alpha", 1)];
  p.view.update(e2State({ cwd: "/work/alpha", phase: "working" }), e2Meta({ handle: "LA", connection: "live", sessions: [e2Live("LA", "/work/alpha")], past }));
  p.rowOf("alpha 1").querySelector("button.renamebtn").click();
  const field = p.rowOf("alpha 1").querySelector("input.rowname");
  sameNode(p.doc.activeElement, field);
  e2Key(field);
  p.view.update(e2State({ cwd: "/work/alpha", phase: "waiting", requests: [e2Tool()] }), e2Meta({ handle: "LA", connection: "live", sessions: [e2Live("LA", "/work/alpha")], past }));
  assert.equal(p.doc.activeElement.classList.contains("rowname"), true, "the request did not take the focus");
});

test("sidebar fix 2: a redraw of the list keeps the focus on the same control, with what was typed, and a button busy with its request stays disabled", async (t) => {
  const never = () => new Promise(() => {});
  const p = await builtPage(t, { answers: { resume: never, close: async () => ({ confirm: "A turn is still running. Closing now stops it." }) } });
  const past = [e2Past(1, "/work/alpha", 1), e2Past(2, "/work/alpha", 2), e2Past(3, "/work/beta", 3)];
  let n = 0;
  const redraw = () => p.view.update(e2State({ cwd: "/work/alpha", phase: "working" }), e2Meta({ handle: "LA", connection: "live", sessions: [e2Live("LA", "/work/alpha", { title: `live ${++n}` }), e2Live("LB", "/work/beta")], past }));
  redraw();
  const check = (find, what) => {
    const before = find();
    assert.ok(before, `${what} is there`);
    before.focus();
    sameNode(p.doc.activeElement, before);
    redraw();
    const after = find();
    notSameNode(after, before, "the list was drawn again");
    sameNode(p.doc.activeElement, after, `${what} still has the focus`);
  };
  check(() => p.rowOf("alpha 2").querySelector("button.resume"), "a row's Resume");
  check(() => p.rowOf("live in beta").querySelector("button.closebtn"), "a row's Close");
  check(() => p.groups().find((g) => p.groupName(g) === "beta").querySelector("button.newhere"), "a project's New session");
  check(() => p.groups().find((g) => p.groupName(g) === "alpha").querySelector("button.continue"), "a project's Continue");
  check(() => p.rowOf("alpha 1").querySelector("button.forkbtn"), "a row's Fork");

  // Close asks a second time; the question and its focus survive a redraw.
  p.rowOf("live in beta").querySelector("button.closebtn").click();
  await settle();
  sameNode(p.doc.activeElement, p.rowOf("live in beta").querySelector("button.keep"));
  check(() => p.rowOf("live in beta").querySelector("button.keep"), "Keep it open");
  check(() => p.rowOf("live in beta").querySelector("button.yes"), "Close it anyway");

  // A rename being typed keeps its form, its words and its caret.
  p.rowOf("alpha 1").querySelector("button.renamebtn").click();
  const field = () => p.rowOf("alpha 1").querySelector("input.rowname");
  field().value = "a new name";
  field().dispatchEvent({ type: "input", bubbles: true });
  field().setSelectionRange(2, 5, "forward");
  redraw();
  sameNode(p.doc.activeElement, field());
  assert.equal(field().value, "a new name");
  assert.deepEqual([field().selectionStart, field().selectionEnd], [2, 5]);
  check(() => p.rowOf("alpha 1").querySelector("button.rowsave"), "Save name");
  check(() => p.rowOf("alpha 1").querySelector("button.rowcancel"), "Cancel");

  // A Resume on its way stays disabled when the list is drawn again.
  p.rowOf("alpha 2").querySelector("button.resume").click();
  assert.equal(p.rowOf("alpha 2").querySelector("button.resume").disabled, true);
  redraw();
  assert.equal(p.rowOf("alpha 2").querySelector("button.resume").disabled, true, "still on its way");
});

test("sidebar fix 2: reading the same lists again draws nothing again", async (t) => {
  const p = await builtPage(t);
  const past = [e2Past(1, "/work/alpha", 1)];
  const live = [e2Live("LA", "/work/alpha")];
  const store = createStore({
    fetch: async (url) => ({ ok: true, status: 200, json: async () => structuredClone(String(url).startsWith("/api/past") ? past : live) }),
    EventSource: class { addEventListener() {} close() {} },
    token: "tok",
  });
  t.after(() => store.close());
  store.meta.subscribe((m) => p.view.update(store.getState(), m));
  await Promise.all([store.meta.refreshSessions(), store.meta.refreshPast()]);
  const row = p.rowOf("alpha 1");
  const link = row.querySelector("a.open");
  link.focus();
  const pastBefore = store.meta.get().past;
  await Promise.all([store.meta.refreshSessions(), store.meta.refreshPast()]); // what coming back to the window does
  assert.equal(store.meta.get().past, pastBefore, "the same past list is the same array");
  sameNode(p.rowOf("alpha 1"), row, "the row was not drawn again");
  sameNode(p.doc.activeElement, link);
});

test("sidebar fix 3: the open session's row says its phase in the header's words", async (t) => {
  const p = await builtPage(t);
  const sessions = [e2Live("LA", "/work/alpha", { phase: "finished" })];
  for (const [turnOk, words] of [[false, "Stopped"], [true, "Finished"]]) {
    p.view.update(e2State({ cwd: "/work/alpha", phase: "finished", turnOk }), e2Meta({ handle: "LA", connection: "live", sessions }));
    assert.equal(p.$("phase").textContent, words);
    assert.equal(p.rowOf("live in alpha").querySelector(".rphase").textContent, words);
  }
  p.view.update(e2State({ cwd: "/work/alpha", phase: "failed", turnOk: false }), e2Meta({ handle: "LA", connection: "live", sessions }));
  assert.equal(p.rowOf("live in alpha").querySelector(".rphase").textContent, p.$("phase").textContent);
  assert.equal(p.$("phase").textContent, "Stopped by an error");
});

test("sidebar fix 4: Esc in the list never stops the turn; it closes a row's question, or folds a narrow drawer back to where the cursor was", async (t) => {
  const main = code("../kit/keys.js"); // PLAN-2026-12-08-2, E1: the page's key handler moved from main.js to the kit
  const esc = main.indexOf('if (e.key === "Escape")');
  assert.ok(esc > 0 && main.indexOf("view.sidebarEscape(e)") > esc && main.indexOf("view.sidebarEscape(e)") < main.indexOf("escapeAction(", esc), "the page asks the list before it stops a turn");

  const p = await builtPage(t, { narrow: true, answers: { close: async () => ({ confirm: "A turn is still running. Closing now stops it." }) } });
  const sessions = [e2Live("LA", "/work/alpha"), e2Live("LB", "/work/beta")];
  p.view.update(e2State({ cwd: "/work/alpha", phase: "working" }), e2Meta({ handle: "LA", connection: "live", sessions }));
  const log = p.$("log");
  log.focus();
  p.view.screenKey(ev("s", log), false);
  const link = p.doc.activeElement;
  assert.ok(p.sidebar.contains(link));
  for (const target of [link, p.$("cwd"), p.$("refresh")]) assert.equal(p.view.sidebarEscape(ev("Escape", target)), true, "the list's own");
  assert.ok(!shown(p.sidebar), "the narrow drawer folded");
  sameNode(p.doc.activeElement, log, "and the cursor is back where it was");
  assert.equal(p.view.sidebarEscape(ev("Escape", log)), false, "in the session, Esc is the session's");
  // A row's question: Esc closes it (Keep it open) and the drawer stays.
  p.view.screenKey(ev("s", log), false);
  p.rowOf("live in beta").querySelector("button.closebtn").click();
  await settle();
  assert.equal(p.view.sidebarEscape(ev("Escape", p.doc.activeElement)), true);
  assert.equal(p.rowOf("live in beta").querySelector("button.keep"), null, "the question is closed");
  assert.ok(shown(p.sidebar));
  assert.deepEqual(p.calls.filter((c) => ["stop", "close"].includes(c[0]) && c[2] === true), [], "nothing stopped or closed");
  assert.equal(p.calls.filter((c) => c[0] === "stop").length, 0);
});

test("sidebar fix 5: y and n never answer from the list, n there is the folder box, and a narrow drawer says plainly that the shown session waits", async (t) => {
  const p = await builtPage(t, { narrow: true });
  const sessions = [e2Live("LA", "/work/alpha"), e2Live("LB", "/work/beta")];
  const waiting = e2State({ cwd: "/work/alpha", phase: "waiting", requests: [e2Tool()] });
  p.view.update(waiting, e2Meta({ handle: "LA", connection: "live", sessions }));
  await e2Sleep(600);
  p.view.key(ev(".", p.doc.activeElement, { ctrlKey: true }), false); // to the request: the 2 second wait is over
  p.view.screenKey(ev("s", p.doc.activeElement), false);
  const link = p.doc.activeElement;
  assert.ok(p.sidebar.contains(link));
  assert.equal(p.view.key(ev("y", link), false), false, "y on a row answers nothing");
  assert.deepEqual(p.calls.filter((c) => c[0] === "answer"), []);
  const say = p.$("side-waiting");
  assert.ok(say && shown(say), "the drawer says the shown session is waiting");
  assert.match(say.textContent, /waiting on you/i);
  assert.match(say.textContent, /Ctrl\+Shift\+S/);
  assert.equal(say.getAttribute("role"), "status");
  sameNode(p.doc.activeElement, link, "and moves no focus");
  assert.ok(shown(p.sidebar), "nor folds itself");
  assert.equal(p.view.listKey(ev("n", link), false), true, "n is the folder box, request or not");
  sameNode(p.doc.activeElement, p.$("cwd"));
  // A request that arrives while the drawer is open is said too.
  p.view.update(e2State({ cwd: "/work/alpha", phase: "working" }), e2Meta({ handle: "LA", connection: "live", sessions }));
  assert.ok(!shown(say));
  p.view.update(waiting, e2Meta({ handle: "LA", connection: "live", sessions }));
  assert.ok(shown(say));
  sameNode(p.doc.activeElement, p.$("cwd"));
});

test("sidebar fix 6: folded, the button says how many other sessions wait on you, and names its key", async (t) => {
  const p = await builtPage(t, { narrow: true });
  const rail = p.$("sidebar-toggle");
  const said = p.$("rail-say");
  const meta = (waiting) => e2Meta({ handle: "LA", connection: "live", sessions: [e2Live("LA", "/work/alpha", { phase: "waiting", waiting: 1 }), e2Live("LB", "/work/beta", { phase: waiting ? "waiting" : "working", waiting }), e2Live("LC", "/work/gamma", { phase: "waiting", waiting: 2 })] });
  p.view.update(e2State({ cwd: "/work/alpha", phase: "working" }), meta(0));
  const box = p.$("prompt");
  sameNode(p.doc.activeElement, box);
  const moves = p.doc.focusLog.length;
  assert.match(rail.textContent, /Ctrl\+Shift\+S/, "the button names its key");
  assert.match(rail.textContent, /1 waiting on you/, "the other sessions that wait, not the one shown");
  assert.ok(rail.classList.contains("waiting"), "in the request's colours");
  assert.equal(said.getAttribute("role"), "status");
  assert.match(said.textContent, /1 waiting on you/);
  p.view.update(e2State({ cwd: "/work/alpha", phase: "working" }), meta(1));
  assert.match(rail.textContent, /2 waiting on you/);
  assert.equal(p.doc.focusLog.length, moves, "no focus moved");
  p.view.sidebarKey(ev("S", box, { code: "KeyS", ctrlKey: true, shiftKey: true }));
  assert.doesNotMatch(rail.textContent, /waiting/, "shown, the list says it itself");
});

test("sidebar fix 7: Down or Enter from the filter goes to the first row, whichever row was last", async (t) => {
  const p = await builtPage(t);
  const sessions = [e2Live("LA", "/work/alpha"), e2Live("LB", "/work/beta"), e2Live("LC", "/work/gamma")];
  p.view.update(e2State({ cwd: "/work/beta", phase: "working" }), e2Meta({ handle: "LB", connection: "live", sessions }));
  const links = () => p.$("groups").querySelectorAll("a.open");
  for (const k of ["ArrowDown", "Enter"]) {
    links()[2].focus();
    p.view.listKey(ev("/", links()[2]), false);
    sameNode(p.doc.activeElement, p.$("filter"));
    p.view.listKey(ev(k, p.$("filter")), true);
    sameNode(p.doc.activeElement, links()[0], k);
  }
});

test("sidebar fix: a pick that failed does not move the cursor later, and the page with no session says how to open a folded list", async (t) => {
  const p = await builtPage(t, { answers: { start: async () => ({ ok: false, error: "no" }) } });
  const sessions = [e2Live("LA", "/work/alpha")];
  const past = [e2Past(1, "/work/beta", 1)];
  p.view.update(e2State(), e2Meta({ sessions, past }));
  assert.match(p.page.text(p.$("start")), /list/);
  p.view.sidebarKey(ev("S", p.doc.body, { code: "KeyS", ctrlKey: true, shiftKey: true }));
  assert.ok(!shown(p.sidebar));
  assert.match(p.page.text(p.$("start")), /Ctrl\+Shift\+S/, "folded, it says how to bring the list back");
  assert.doesNotMatch(p.page.text(p.$("start")), /Choose a session in the list/);
  p.view.sidebarKey(ev("S", p.doc.body, { code: "KeyS", ctrlKey: true, shiftKey: true }));
  p.view.update(e2State({ cwd: "/work/alpha" }), e2Meta({ handle: "LA", connection: "live", sessions, past }));
  p.$("filter").focus();
  p.groups().find((g) => p.groupName(g) === "beta").querySelector("button.newhere").click();
  await settle();
  p.$("filter").focus();
  p.view.update(e2State({ cwd: "/work/gamma" }), e2Meta({ handle: "LX", connection: "live", sessions, past })); // some later arrival, not that pick
  sameNode(p.doc.activeElement, p.$("filter"), "the failed pick does not take the cursor");
});
