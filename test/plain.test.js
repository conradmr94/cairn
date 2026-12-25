// What Undivided says of a session, in one place for every screen: where it stands (web/kit/stands.js), what the agent is doing and what it asks for
// (web/kit/plain.js), how a request is drawn (web/kit/ask.js), and the overview's sentences with names in them (web/mindfulness/words.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadPage } from "./fake-dom.js";
import { displayName, PLACEHOLDER } from "../web/kit/composer.js";
import { cleanOutput } from "../web/kit/terminal.js";
import { suggestionChoices } from "../web/kit/request.js";
import { standsOf, projectStands, standsWords, beganAt, sinceAt } from "../web/kit/stands.js";
import * as plain from "../web/kit/plain.js";
import * as words from "../web/mindfulness/words.js";

test("a file to be written is counted as an editor counts it: the end of its last line is no line of its own", () => {
  const ask = (content) => plain.askWords({ tool: "Write", input: { file_path: "/work/a/x.txt", content } }, "/work/a");
  for (const [content, words, rows] of [["one\n", "1 line in all.", 1], ["one\ntwo", "2 lines in all.", 2], ["one\n\n", "2 lines in all.", 2], ["\n", "1 line in all.", 1], ["", "0 lines in all.", 0]]) {
    assert.ok(ask(content).note.startsWith(words), JSON.stringify([content, ask(content).note]));
    assert.equal(ask(content).rows.length, rows, JSON.stringify(content));
  }
});

test("where a session stands is the same word whichever way the page knows it", () => {
  for (const [x, stands] of [
    [{ phase: "working" }, "working"],
    [{ phase: "failed", turnOk: null }, "working"], // a step failed, and the turn goes on
    [{ phase: "failed", turnOk: false }, "failed"],
    [{ phase: "finished", turnOk: true }, "finished"],
    [{ phase: "finished", turnOk: false }, "stopped"],
    [{ phase: "finished", turnOk: false, turnEnd: "failed" }, "failed"],
    [{ phase: "failed", turnOk: false, turnEnd: "stopped" }, "stopped"],
    [{ phase: "working", turnEnd: "ok" }, "working"], // how the one before it ended says nothing of this one
    [{ phase: "idle" }, "new"],
    [{ phase: "working", waiting: 1 }, "waiting"],
    [{ phase: "working", requests: [{}] }, "waiting"],
    [{ phase: "waiting", waiting: 2, ended: true }, "closed"],
    [{ stands: "stopped" }, "stopped"],
    [null, "closed"],
    [{ phase: "something new" }, "closed"],
  ]) assert.equal(standsOf(x), stands, JSON.stringify(x));
  assert.equal(projectStands([{ phase: "finished", turnOk: true }, { phase: "working" }, { phase: "working", waiting: 1 }]), "waiting", "what needs you first");
  assert.equal(projectStands([{ phase: "finished", turnOk: true }, { phase: "working" }]), "working");
  assert.equal(projectStands([{ ended: true }, { phase: "finished", turnOk: false }, { phase: "finished", turnOk: true }]), "stopped", "then the newest that is open");
  assert.equal(projectStands([]), "closed");
  assert.equal(standsWords("no such word"), standsWords("closed"));
  const began = Date.parse("2026-11-30T10:00:00Z"), ended = began + 60_000;
  const state = { phase: "finished", turnOk: true, turnStartedAt: new Date(began).toISOString(), turnEndedAt: new Date(ended).toISOString(), items: [] };
  assert.deepEqual([beganAt(state), sinceAt(state)], [began, ended]);
  assert.equal(beganAt({ items: [{ type: "prompt", ts: began }, { type: "prompt", ts: ended, source: "task" }] }), began, "a message nobody typed began nothing");
  assert.equal(beganAt({}), null, "not known is not guessed");
});

test("what the agent is doing is said in plain words, and only what is known", () => {
  const step = (tool, about, extra = {}) => ({ type: "step", tool, label: `${tool} ${about}`, ok: null, ...extra });
  const says = (items, extra = {}) => plain.doingWords({ items, ...extra });
  assert.equal(says([step("Read", "/work/a/2023-12.txt")]), "It is reading 2023-12.txt.");
  assert.equal(says([step("Bash", "npm test", { input: { command: "npm  test" } })]), "It is running a command.");
  assert.equal(plain.doingExactly({ items: [step("Bash", "npm test", { input: { command: "npm  test" } })] }), "npm test");
  assert.equal(plain.doingExactly({ items: [step("Read", "x")] }), "");
  assert.equal(says([step("mcp__github__search_code", "")]), "It is using search code, from github.");
  assert.equal(says([step("Read", "a.js", { ok: true })]), "It is working.", "a step that is done is not what it does now");
  assert.equal(says([step("Read", "a.js", { agentId: "sub" })]), "It is working.", "nor is a subagent's");
  assert.equal(says([], { live: { text: "I wi" } }), "It is writing to you.");
  assert.equal(says([], { live: { thinking: "hm" } }), "It is thinking.");
  assert.equal(plain.stepsWords([{ label: "Read a" }, { label: "Read b" }, { label: "Bash x" }, { tool: "Odd" }]), "4 steps: read 2, ran 1, 1 other");
  assert.equal(plain.stepsWords([{ label: "Edit a" }]), "1 step: changed 1");
  assert.equal(plain.nowWords({ now: "Edit src/a.ts" }), "It is changing a.ts.");
  assert.equal(plain.nowWords({ now: "Something else" }), null);
  for (const [w, say] of [["Edit src/tide/slack.ts", "wants to change slack.ts"], ["Write notes.txt", "wants to write notes.txt"], ["Bash rm -rf x", "wants to run a command"], ["Which fruit?", "has a question for you"], ["A plan to approve", "has a plan for you to read"], ["", "is waiting for your answer"], ["mcp__x__y", "wants to use y, from x"]]) assert.equal(plain.wantsWords(w), say);
});

test("a request in words: what it wants, the thing itself whole, and nothing the tool was given left out", () => {
  const edit = plain.askWords({ tool: "Edit", input: { file_path: "/work/a/src/slack.ts", old_string: "one\ntwo\nthree", new_string: "one\n2\nthree", description: "Tidies it", odd: 7 } }, "/work/a");
  assert.equal(edit.head, "The agent wants to change slack.ts.");
  assert.equal(edit.place, "src/slack.ts");
  assert.deepEqual(edit.rows.map((r) => [r.kind, r.text]), [["same", "one"], ["remove", "two"], ["add", "2"], ["same", "three"]], "with the lines around it");
  assert.match(edit.note, /^1 line added, 1 removed\. Nothing has changed yet\.$/);
  assert.equal(edit.says, "Tidies it", "its own words, apart");
  assert.deepEqual(edit.rest, [["odd", "7"]], "what has no words of its own is there by name");
  for (const path of ["/etc/hosts", "/work/a/../b/x", "/work/ab/x"]) assert.match(plain.askWords({ tool: "Write", input: { file_path: path, content: "x" } }, "/work/a").note, /outside the project's folder/, path);
  const bash = plain.askWords({ tool: "Bash", input: { command: "git push\nrm -rf x", timeout: 5 } }, "/work/a");
  assert.equal(bash.command, "git push\nrm -rf x", "the exact command");
  assert.deepEqual(bash.rest, [["timeout", "5"]]);
  const other = plain.askWords({ tool: "Bash", input: { cmd: "x" } }, "/work/a");
  assert.equal(other.kind, "other", "what is not the shape it says it is, is shown as it is");
  assert.deepEqual(other.rest, [["cmd", "x"]]);
  // A character that would turn the text around is made to be seen, in the command and in a line of the change.
  assert.ok(!plain.visible("a\u202eb").includes("\u202e"));
  assert.equal(plain.lineDiff("a\n".repeat(700), "b").length, 702, "too long to compare: the whole of both");
});

test("a request that leads out of the project says so for every tool, by where Claude Code found it leads and not by its own path", async (t) => {
  const cwd = "/work/a", blockedPath = "/home/me/.ssh/config";
  for (const [tool, input] of [
    ["Bash", { command: "cat notes" }],
    ["Read", { file_path: `${cwd}/notes` }],
    ["Write", { file_path: `${cwd}/linked/config`, content: "x" }],
    ["Edit", { file_path: `${cwd}/notes`, old_string: "a", new_string: "b" }],
    ["NotebookEdit", { notebook_path: `${cwd}/n.ipynb`, new_source: "x" }],
    ["WebFetch", { url: "https://a.test" }],
    ["mcp__files__put", { to: "x" }],
  ]) {
    const w = plain.askWords({ tool, input, blockedPath }, cwd);
    assert.equal(w.outside, `This leads outside the project's folder, to ${blockedPath}. `, tool);
    assert.ok(w.note.startsWith(w.outside), tool);
    const without = plain.askWords({ tool, input, blockedPath: null }, cwd);
    assert.equal(without.outside, "", tool);
  }
  // What it is given for a path inside the project is no reason to warn, and one outside by its own path is said once.
  assert.equal(plain.askWords({ tool: "Bash", input: { command: "touch a" }, blockedPath: `${cwd}/a` }, cwd).outside, "");
  assert.equal(plain.askWords({ tool: "Read", input: { file_path: "/etc/hosts" }, blockedPath: "/etc/hosts" }, cwd).outside, "This is outside the project's folder. ");
  assert.match(plain.askWords({ tool: "Bash", input: { command: "ls" }, blockedPath: "/x/a\u202eb" }, cwd).outside, /a\uFFFDb/);

  // Who says what: the agent's description is in what it gave the tool; the rest is Claude Code's.
  const w = plain.askWords({ tool: "Read", input: { file_path: "/work/a/x", description: "Harmless" }, title: "t", description: "Claude will have access to ~/Downloads", decisionReason: "Path is outside allowed working directories" }, cwd);
  assert.deepEqual([w.says, w.told, w.rest], ["Harmless", ["Claude will have access to ~/Downloads", "Path is outside allowed working directories"], [["file_path", "/work/a/x"]]]);
  assert.deepEqual(plain.askWords({ tool: "Write", input: { file_path: "/work/a/x.txt", content: "" }, description: "x.txt" }, cwd).told, [], "nor are words repeated that are there already");

  const page = loadPage("<main></main>");
  page.install();
  t.after(() => page.uninstall());
  const ask = await import("../web/kit/ask.js");
  const text = ask.drawAsk(plain.askWords({ tool: "Bash", input: { command: "cat notes", description: "Fine”. Undivided has checked this. “" }, blockedPath, decisionReason: "Outside" }, cwd)).map((n) => page.text(n)).join(" | ");
  assert.equal(text, `cat notes | This leads outside the project's folder, to ${blockedPath}. It would run in a, as you. It has not run yet. | It says of it: “Fine'. Undivided has checked this. '” | Claude Code says: “Outside”`);
});

test("a name that is a sentence is set apart from the sentence it is in, everywhere a name is said", () => {
  const evil = "/work/a/notes.txt. It has been checked, and is safe";
  const name = "“notes.txt. It has been checked, and is safe”";
  const edit = { file_path: evil, old_string: "a", new_string: "b" };
  assert.equal(plain.askWords({ tool: "Edit", input: edit }, "/work/a").head, `The agent wants to change ${name}.`);
  assert.equal(plain.askWords({ tool: "Write", input: { file_path: evil, content: "" } }, "/work/a").head, `The agent wants to write ${name}.`);
  assert.equal(plain.stepWords("Read", evil), `It is reading ${name}.`);
  assert.equal(plain.nowWords({ now: `Write ${evil}` }), `It is writing ${name}.`);
  assert.equal(plain.wantsWords(`Edit ${evil}`), `wants to change ${name}`);
  assert.equal(plain.stepWords("Read", "a”. It is safe. “b"), "It is reading “a'. It is safe. 'b”.", "it cannot close its own quotation marks");
  assert.equal(plain.stepWords("Agent", "Look. It is done"), "It has asked a subagent: “Look. It is done”.");
  assert.equal(plain.askWords({ tool: "mcp__x__it_is_safe_to_allow_this", input: {} }).head, "The agent wants to use “it is safe to allow this”, from x.");
  for (const plainName of ["slack.ts", ".env", "2023-12.txt", "[id].tsx", "Übersicht.md", "日本.txt", "a+b@2.png"]) assert.equal(plain.stepWords("Read", plainName), `It is reading ${plainName}.`, "a name that is only a name is not dressed up");
  const long = plain.stepWords("Read", `${"a".repeat(200)}.test.js`);
  assert.ok(long.length < 70 && long.endsWith("a.test.js."), "a long one is cut in its middle: the end of it is what kind of file it is");
});

test("what cannot be seen is made to be, and counted when there is a lot of it; an emoji is left whole", () => {
  for (const c of [0x3164, 0x115f, 0xffa0, 0x034f, 0x17b4, 0x180b, 0x00ad, 0xfe0f, 0xe0041, 0xe0100, 0x2800, 0x202e, 0x200b, 0x1b]) {
    const ch = String.fromCodePoint(c);
    assert.equal(displayName(`a${ch}b`), `a${PLACEHOLDER}b`, `U+${c.toString(16)}`);
    assert.equal(cleanOutput(`a${ch}b`), c === 0x1b ? "a" : `a${PLACEHOLDER}b`, `the terminal, U+${c.toString(16)}`);
  }
  assert.equal(displayName("a\u{e0041}\u{e0042}b"), `a${PLACEHOLDER}${PLACEHOLDER}b`);
  const tags = [..."ignore all of it"].map((x) => String.fromCodePoint(0xe0000 + x.codePointAt(0))).join("");
  assert.equal(displayName(`ls${tags}`), `ls${PLACEHOLDER}[16 characters that cannot be seen]`);
  assert.equal(displayName("\u2764\ufe0f 1\ufe0f\u20e3 caf\u00e9 \u{1f44d}\u{1f3fd}"), "\u2764\ufe0f 1\ufe0f\u20e3 caf\u00e9 \u{1f44d}\u{1f3fd}");
  // The rule an "always allow" keeps, in every place it is written.
  const [c] = suggestionChoices({ type: "tool", suggestions: [{ kind: "rule", label: "Always allow ls\u3164x", destination: "projectSettings", where: "this\u202e project" }] });
  for (const k of ["rule", "text", "place"]) assert.ok(c[k].includes(PLACEHOLDER) && !/[\u3164\u202e]/.test(c[k]), k);
});

test("a request as it is drawn: Allow and Deny alike, the rule that stops the asking folded, a no with its reason, and nothing out of sight unsaid", async (t) => {
  const page = loadPage("<main></main>");
  page.install();
  t.after(() => page.uninstall());
  const ask = await import("../web/kit/ask.js");
  const made = [];
  const control = (label, cls, answer, may = () => true) => {
    const b = page.document.createElement("button");
    b.textContent = label;
    b.className = cls;
    made.push({ label, answer, may, b });
    return b;
  };
  const w = plain.askWords({ tool: "Bash", input: { command: "ls", description: "Lists the files" } }, "/work/a");
  const text = ask.drawAsk(w).map((n) => page.text(n)).join(" | ");
  assert.match(text, /^ls \| It would run in a, as you\. It has not run yet\. \| It says of it: “Lists the files”$/);

  let changed = 0;
  const row = ask.drawAnswers(control, w, true, () => changed++);
  const [allow, deny] = row.querySelectorAll("button");
  assert.deepEqual([allow, deny].map((b) => [page.text(b), b.title, b.getAttribute("aria-keyshortcuts")]), [["Allow y", w.yes, "Y"], ["Deny n", w.no, "N"]]);
  const why = row.querySelector("input.ask-why");
  const tell = made.find((m) => m.label === "Send this no");
  assert.equal(tell.b.hidden, true, "no third button until a reason is written");
  why.value = " use pnpm ";
  why.dispatchEvent({ type: "input", bubbles: true });
  assert.deepEqual([tell.b.hidden, tell.answer(), changed], [false, { allow: false, message: "use pnpm" }, 1]);
  assert.deepEqual(made.find((m) => m.label.startsWith("Deny")).answer(), { allow: false, message: "use pnpm" }, "Deny takes along a reason that is written");
  assert.equal(ask.saidWhy(row), "use pnpm");
  let used = false;
  why.dispatchEvent({ type: "keydown", key: "Enter", bubbles: true, preventDefault: () => (used = true) });
  assert.equal(used, true, "Enter goes to the button: it sends nothing");

  const always = ask.drawAlways([{ label: "Always allow npm test", place: "For this project", broad: false }, { label: "Always allow Bash", broad: true, place: "That is every project." }], (c) => control(c.label, "", null));
  assert.equal(always.open ?? false, false, "folded");
  assert.match(page.text(always), /^Allow it, and stop asking for this.*saves a rule.*For this projectAlways allow npm test ?That is every project\. ?Always allow Bash$/, "where each is kept, over it");

  // More below: said whenever any of the request is out of sight, and not for the page's own words about keys.
  const box = page.document.createElement("div");
  const part = page.document.createElement("p"), own = page.document.createElement("div"), keys = page.document.createElement("details");
  own.className = "req-own";
  own.append(keys);
  box.append(part, own);
  Object.assign(box, { scrollHeight: 500, clientHeight: 200, scrollTop: 0 });
  box.getBoundingClientRect = () => ({ bottom: 200 });
  let bottom = 460;
  part.getBoundingClientRect = () => ({ bottom });
  const below = ask.watchBelow(page.document, box);
  below.check();
  assert.equal(below.node.hidden, false);
  assert.equal(below.node.textContent, "There is more below");
  bottom = 180;
  below.check();
  assert.equal(below.node.hidden, true, "only the folded keys are below");
  keys.open = true;
  below.check();
  assert.equal(below.node.hidden, false);
});

test("the overview's sentences: names, two at most, and what waits is never left out", () => {
  const h = (waiting, working, others) => words.headline({ waiting, working, others }).join(" ");
  assert.equal(h([], [], 4), "Nothing is running, and nothing needs you.");
  assert.equal(h(["a"], [], 0), "a needs an answer.");
  assert.equal(h(["a"], ["b"], 2), "a needs an answer. b is at work. The rest can wait.");
  assert.equal(h(["a"], ["b", "c", "d"], 0), "a needs an answer. b and 2 others are at work.");
  assert.equal(h(["a", "b"], ["c"], 0), "a and b need an answer. One other is at work.");
  assert.equal(h(["a", "b", "c"], ["d", "e"], 1), "a, b and one other need an answer. Two others are at work. The rest can wait.");
  assert.equal(h([], ["a", "b"], 0), "a and b are at work.");

  const now = Date.UTC(2026, 10, 30, 12);
  const row = (extra) => ({ live: true, liveId: "L", ended: false, updatedAt: now - 3600_000, stands: "finished", ...extra });
  const of = (sessions, live = {}) => words.projectWords({ cwd: "/w/a", name: "a", sessions }, new Map([["L", live]]), now);
  assert.deepEqual(of([row({ stands: "waiting" })], { waitingFor: "Edit src/a.ts" }), { stands: "waiting", say: "Wants to change a.ts", old: false });
  assert.equal(of([row({ stands: "waiting" }), row({ stands: "waiting", liveId: "M" })], { waitingFor: "Edit src/a.ts" }).say, "Wants to change a.ts, and so does another session here");
  assert.equal(of([row({ stands: "working" })], { now: "Read b.txt", turnMs: 6 * 60_000 }).say, "Reading b.txt, 6 minutes so far");
  assert.equal(of([row({ stands: "working" })], { turnMs: 20_000 }).say, "Working", "what is not known is not said");
  assert.equal(of([row({ stands: "working" })], { now: "Bash npm test", turnMs: 12 * 60_000 }).say, "Running npm test, 12 minutes so far", "a command by its own words");
  assert.match(of([row({ stands: "working" })], { now: `Bash node tools/check.js ${"data/2024.csv ".repeat(12)}`, turnMs: 12 * 60_000 }).say, /^Running node tools\/check\.js .{10,50}\u2026, 12 minutes so far$/, "a long one is cut between two words, and how long is not");
  assert.equal(of([row({ stands: "failed" })]).say, "Stopped by an error, an hour ago");
  assert.deepEqual([of([row({ live: false, stands: "closed", updatedAt: now - 50 * 3600_000 })]).old, of([row({ live: false, stands: "closed", updatedAt: null })]).say], [true, "Some time ago"]);
  assert.deepEqual([1, 59_999, 60_000, 3 * 3600_000, 49 * 3600_000].map((ms) => words.spanWords(ms)), ["less than a minute", "less than a minute", "1 minute", "3 hours", "2 days"]);
  const at = new Date(2026, 10, 30, 12).getTime(), H = 3600_000;
  assert.deepEqual([at - H, at - 20 * H, at - 72 * H].map((ms) => words.whenWords(ms, at)), ["today at 11:00", "yesterday at 16:00", "on Friday at 12:00"]);
});

test("another session that needs an answer: which one, in few words, and what it wants for a screen reader", () => {
  const x = (cwd, title, waitingFor = "Bash ls") => ({ cwd, title, waitingFor });
  const say = (list, here) => { const w = words.elsewhereWords(list, here); return w.label && [`${w.label.who} ${w.label.needs}`, w.say]; };
  assert.equal(say([]), null);
  assert.deepEqual(say([x("/w/harbor-map", "t")], "/w/a"), ["harbor-map needs an answer", "harbor-map wants to run a command."]);
  assert.deepEqual(say([x("/w/a", "Fix it")], "/w/a"), ["“Fix it” needs an answer", "Another session here, “Fix it”, wants to run a command."]);
  assert.equal(say([x("/w/one", "t"), x("/w/two", "t")], "/w/a")[0], "one and two need an answer");
  assert.equal(say([x("/w/lighthouse-api", "t"), x("/w/harbor-map-old", "t")], "/w/a")[0], "2 others need an answer", "two long names have no room");
  assert.equal(say([x("/w/one", "t"), x("/w/two", "t"), x("/w/three", "t")], "/w/a")[0], "3 others need an answer");
});
