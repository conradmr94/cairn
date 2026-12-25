// Answering, on the whole page (web/mindfulness/ over web/kit/): what is written is never lost, where the cursor goes, and what is said when a request
// goes away without an answer from here. That typing never answers is in test/themes.test.js and test/web-view.test.js.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mindful, live, request, stateOf } from "./mindful-page.js";
import { LETTER_AFTER_MS } from "../web/kit/request.js";
import { stepLine, stepsWords } from "../web/kit/plain.js";
import { phaseWords } from "../web/kit/phase.js";

const at = (requests, extra = {}) => stateOf("LA", "/work/alpha", { phase: requests.length ? "waiting" : "working", requests, ...extra });
async function asked(t, requests = [request()]) {
  const w = await mindful(t, { search: "?s=LA", sessions: [live("LA", "/work/alpha", { phase: "waiting", waiting: 1 })], states: { LA: at(requests) } });
  await w.clock(2500);
  return w;
}
const answers = (w) => w.posts.filter((p) => /\/answer$/.test(p.url)).map((p) => p.body.answer);
const write = (box, words) => {
  box.value = words;
  box.dispatchEvent({ type: "input", bubbles: true });
};
const button = (w, name) => w.$("request").querySelectorAll("button").find((b) => b.textContent.startsWith(name));

test("another window answers first: it is said, and a reason half written here is in the message box, not sent", async (t) => {
  const w = await asked(t);
  const why = w.$("request").querySelector(".ask-why");
  why.focus();
  write(why, "use pnpm");
  await w.send(at([]));
  await w.clock(200);
  assert.equal(w.$("request").hidden, true);
  assert.match(w.$("request-hint").textContent, /answered in another window, or is not asked any more/);
  assert.equal(w.$("request-hint").hidden, false);
  assert.equal(w.$("prompt").value, "use pnpm");
  assert.ok(w.doc.activeElement === w.$("prompt"), "the cursor goes on in the message box");
  assert.deepEqual([answers(w), w.posts.filter((p) => /\/prompt$/.test(p.url)).length], [[], 0]);
  await w.send(at([], { phase: "idle" }));
  await w.clock(200);
  assert.equal(w.$("request-hint").hidden, true, "said until the turn is over");
});

test("an answer from here: nothing is said of another window, its reason is not left behind, and the cursor is never lost", async (t) => {
  const w = await asked(t);
  write(w.$("request").querySelector(".ask-why"), "use pnpm");
  button(w, "Deny").focus();
  button(w, "Deny").click();
  assert.deepEqual(answers(w), [{ allow: false, message: "use pnpm" }], "Deny takes the reason along");
  assert.ok(w.doc.activeElement === w.$("request"), "the button is shut now: the request keeps the cursor");
  await w.send(at([]));
  await w.clock(200);
  assert.equal(w.$("prompt").value, "");
  assert.equal(w.$("request-hint").hidden, true);
  assert.ok(w.doc.activeElement === w.$("prompt"));
});

test("n takes a written reason along too, and what a key is about to do is said until it is done", async (t) => {
  const w = await asked(t);
  write(w.$("request").querySelector(".ask-why"), "not now");
  w.$("request").focus();
  await w.clock(3000);
  await w.press("n");
  assert.match(w.$("request").querySelector(".ask-said").textContent, /^Saying no\. A letter or Esc takes that back\.$/);
  await w.clock(LETTER_AFTER_MS);
  assert.deepEqual(answers(w), [{ allow: false, message: "not now" }]);
});

test("the line says no while the message box is not in use, and gives it back as soon as it is", async (t) => {
  const w = await asked(t);
  const has = () => w.$("session-screen").hasAttribute("data-no-line");
  assert.equal(has(), true);
  write(w.$("prompt"), "a thought");
  assert.equal(has(), false, "words in the message box are never hidden");
  write(w.$("prompt"), "");
  assert.equal(has(), true);
  w.$("request").querySelector(".readback").click();
  assert.equal(has(), false, "while the conversation is read the line is the message's");
  await w.send(at([]));
  await w.clock(200);
  assert.equal(has(), false);
});

test("a plan: three answers, and what should change goes with Reject or by its own button", async (t) => {
  const w = await asked(t, [request({ type: "plan", tool: "ExitPlanMode", input: {}, plan: "# Tidy\n\n1. One\n2. Two" })]);
  assert.match(w.page.text(w.$("request")), /Tidy[^#]*One/, "drawn as text to read, with no marks of its own");
  assert.equal(button(w, "Send these changes").hidden, true);
  write(w.$("request").querySelector(".ask-why"), "fewer steps");
  assert.equal(button(w, "Send these changes").hidden, false);
  assert.equal(button(w, "Reject").textContent, "Reject", "the answers keep their names, so they keep their places");
  button(w, "Reject").click();
  assert.deepEqual(answers(w), [{ allow: false, message: "fewer steps" }]);
});

test("a plan: all that came with it is there by name, and what cannot be seen in it is made to be", async (t) => {
  const w = await asked(t, [request({ type: "plan", tool: "ExitPlanMode", input: { plan: "x", allowedPrompts: [{ tool: "Bash", prompt: "push to the server" }] }, plan: "# Tidy\u3164\n\n1. One" })]);
  assert.match(w.page.text(w.$("request")), /This came with the plan:.*allowedPrompts.*push to the server/);
  assert.match(w.page.text(w.$("request")), /Tidy\uFFFD/);
});

test("a question: a label that hides something shows it, and the answer sent is still the label itself", async (t) => {
  const questions = [{ question: "Which\u202e one?", header: "One\u3164", options: [{ label: "A\u3164", description: "the\u2800 first" }, { label: "B", description: "" }], multiSelect: false }];
  const w = await asked(t, [request({ type: "question", tool: "AskUserQuestion", input: { questions }, questions })]);
  assert.doesNotMatch(w.page.text(w.$("request")), /[\u3164\u202e\u2800]/);
  assert.match(w.page.text(w.$("request")), /A\uFFFD/);
  const radio = w.$("request").querySelectorAll("input").find((n) => n.type === "radio");
  radio.checked = true;
  radio.dispatchEvent({ type: "change", bubbles: true });
  button(w, "Submit").click();
  assert.deepEqual(answers(w), [{ allow: true, answers: { "Which\u202e one?": "A\u3164" } }]);
});

test("a step in words: done, being done, failed, and a tool that is not known keeps its name", () => {
  const line = (label, ok = true) => stepLine({ label, ok });
  assert.deepEqual([line("Bash npm test"), line("Bash npm test", null), line("Edit src/a.js", false), line("Read a.js")], ["Ran npm test", "Running npm test", "Changing src/a.js", "Read a.js"]);
  assert.deepEqual([line("mcp__github__list_issues tides"), line("Odd thing"), line("Bash"), line("constructor x")], ["list issues, from github: tides", "Odd thing", "Bash", "constructor x"]);
  assert.equal(stepsWords([{ label: "TaskCreate a" }, { label: "TaskUpdate b" }]), "2 steps on its list of tasks");
  assert.equal(stepsWords([{ label: "Odd a" }, { label: "Other b" }]), "2 steps");
  assert.deepEqual([phaseWords({ phase: "working", now: "Working" }), phaseWords({ phase: "working", now: "Read a" })].map((x) => x.detail), ["", "Read a"], "never Working twice");
});
