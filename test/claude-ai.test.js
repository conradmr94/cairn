// One session on claude.ai without the real Claude Code: the words, the connection itself (src/adapter/claude-ai.js), what the mapper makes of
// Claude Code's messages about it, and what the Claude adapter does around it. With the real one: test/claude-ai-proof.test.js.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { WORDS, bridgeEvent, createClaudeAi, goodLink, refusalHere, refusalWords, titleOf } from "../src/adapter/claude-ai.js";
import { createAdapter } from "../src/adapter/claude.js";
import { createMapper } from "../src/adapter/claude-map.js";
import { createChannel } from "../src/adapter/channel.js";
import { createConnections } from "../src/connections.js";
import { sleep, tempRoot, waitFor } from "./helpers.js";

const LINK = "https://claude.ai/code/session_01Made";
const LOGIN = { kind: "login", name: "Your Claude login" };
const refused = (words) => ({ code: "claude_ai", message: words });

test("what stops it is said before Claude Code is asked", () => {
  const here = (of = {}) => refusalHere({ connection: LOGIN, env: {}, query: { enableRemoteControl() {} }, ...of });
  assert.equal(here(), null);
  assert.equal(here({ query: null }), null, "nothing runs yet, so nothing is known about it");
  assert.equal(here({ connection: { kind: "gateway", name: "Work" } }), "This session runs on Work. It needs your Claude login instead.");
  assert.equal(here({ private: true }), WORDS.private);
  assert.equal(here({ query: {} }), WORDS.version);
  for (const k of ["CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "CLAUDE_CODE_DISABLE_FEATURE_FLAGS", "DISABLE_GROWTHBOOK"]) {
    assert.match(here({ env: { [k]: "1" } }), new RegExp(`^${k} is set`));
    assert.match(here({ user: { env: { [k]: "true" } } }), new RegExp(`^${k} is set`), "in the person's own settings");
    assert.equal(here({ env: { [k]: "1" }, user: { env: { [k]: "0" } } }), null, "which win");
  }
});

test("each refusal of Claude Code has its sentence", () => {
  const said = (message, codes = {}) => refusalWords(Object.assign(new Error(message), codes));
  for (const [codes, words] of [
    [{ refusalCause: "login", errorCode: "remote_control_auth" }, WORDS.login],
    [{ refusalCause: "not_subscription_auth" }, WORDS.subscription],
    [{ refusalCause: "not_first_party" }, WORDS.direct],
    [{ refusalCause: "policy_disabled" }, WORDS.setting],
    [{ refusalCause: "policy_disabled", errorCode: "remote_control_policy_disabled" }, WORDS.organization],
    [{ refusalCause: "policy_unverified" }, WORDS.unreachable],
    [{ refusalCause: "init_failed_generic", errorCode: "remote_control_flags_unreachable" }, WORDS.unreachable],
    [{ refusalCause: "init_failed_generic", errorCode: "remote_control_flags_disabled" }, WORDS.limited],
    [{ refusalCause: "init_failed_generic", errorCode: "remote_control_gate_off" }, WORDS.account],
  ]) assert.equal(said("x", codes), words, JSON.stringify(codes));
  assert.equal(said("Session creation failed (server 403) — see debug log", { refusalCause: "session_create_failed" }), "claude.ai refused (403).");
  assert.equal(said("some\n\u001b[31mnew   words", { refusalCause: "constructor" }), "Claude Code refused. some [31mnew words");
  assert.equal(refusalWords(new Error("with my-key in it"), (s) => s.replace("my-key", "(key not shown)")), "Claude Code refused. with (key not shown) in it");
  assert.equal(refusalWords(undefined), "Claude Code refused.");
  assert.ok(said("x".repeat(900)).length < 230);
});

test("only a link to a session on claude.ai is one, and a title is never empty", () => {
  assert.equal(goodLink(LINK), LINK);
  for (const bad of [undefined, "", "http://claude.ai/code/session_1", "https://claude.ai.example/code/session_1", "https://claude.ai/code/session_1?x=1", "https://claude.ai/code/session_1\nx", "javascript:alert(1)"]) assert.equal(goodLink(bad), null, String(bad));
  assert.equal(titleOf(" A\nname ", "app"), "A name");
  assert.equal(titleOf("", "app"), "app");
  assert.equal(titleOf(undefined, ""), "A session");
  assert.equal(titleOf("has KEY", "app", (s) => s.replace("KEY", "(key not shown)")), "has (key not shown)");
  assert.equal([...titleOf("\u{1F642}".repeat(300), "app")].length, 200);
});

test("what Claude Code says of the connection", () => {
  assert.deepEqual(["ready", "connected", "reconnecting", "failed", "policy_disabled"].map((state) => bridgeEvent({ state })?.stands), ["connected", "connected", "reconnecting", "lost", "lost"]);
  assert.equal(bridgeEvent({ state: "failed", detail: "closed (code 4090)" }).why, WORDS.taken);
  assert.equal(bridgeEvent({ state: "failed", detail: "closed (code 1006)" }).why, null);
  for (const state of [undefined, "new", "toString"]) assert.equal(bridgeEvent({ state }), null);
});

/** A connection over a stand-in: `answers` are what each switch gives (a function of on, title); default at once. */
function connection({ answer = () => ({ session_url: LINK }), off = () => undefined, onMs = 60, offMs = 40, ...more } = {}) {
  const [events, lines, asked] = [[], [], []];
  const q = {
    async enableRemoteControl(on, title) {
      asked.push(on ? title : false);
      return on ? answer() : off();
    },
  };
  const c = createClaudeAi({ start: async () => q, running: () => q, refuse: () => null, emit: (e) => events.push(e), say: (w) => lines.push(w), folder: "app", onMs, offMs, ...more });
  return { c, q, events, lines, asked, stands: () => events.map((e) => e.stands) };
}
const never = () => new Promise(() => {});

test("connected and disconnected", async () => {
  const { c, events, asked, lines } = connection();
  assert.deepEqual([c.on, c.open, c.ever], [false, false, false]);
  const connecting = c.connect({ title: "Mine" });
  assert.equal(c.on, true, "what is said now may go there");
  await assert.rejects(c.connect(), refused(WORDS.busy));
  assert.deepEqual(await connecting, { url: LINK });
  assert.deepEqual(await c.connect(), { url: LINK }, "it is already");
  assert.deepEqual([c.on, c.open, c.ever], [true, true, true]);
  assert.deepEqual(await c.disconnect(), { confirmed: true });
  assert.deepEqual(await c.disconnect(), { confirmed: true });
  assert.deepEqual(events, [{ stands: "connecting" }, { stands: "connected", url: LINK }, { stands: "off" }]);
  assert.deepEqual(asked, ["Mine", false]);
  assert.deepEqual([c.on, c.ever, lines.length], [false, true, 0]);
});

test("a refusal leaves it off, and a link that cannot be trusted is not given", async () => {
  const no = connection({ answer: () => { throw Object.assign(new Error("x"), { refusalCause: "policy_disabled" }); } });
  await assert.rejects(no.c.connect(), refused(WORDS.setting));
  assert.deepEqual(no.events, [{ stands: "connecting" }, { stands: "off", why: WORDS.setting }], "a page that did not ask hears why too");
  const own = connection({ refuse: () => "Not here." });
  await assert.rejects(own.c.connect(), refused("Not here."));
  assert.deepEqual([own.events, own.asked], [[], []]);
  const odd = connection({ answer: () => ({ session_url: "https://example.invalid/x" }) });
  assert.deepEqual(await odd.c.connect(), { url: null });
  assert.deepEqual(odd.events.at(-1), { stands: "connected" });
});

test("no answer in time: it is told to stop, and an answer that comes later is switched off too", async () => {
  let late;
  const { c, asked, lines, stands } = connection({ answer: () => new Promise((r) => (late = r)) });
  await assert.rejects(c.connect({ title: "T" }), refused(WORDS.silent));
  assert.deepEqual(asked, ["T", false]);
  late({ session_url: LINK });
  await waitFor(() => lines.length === 1);
  assert.deepEqual(asked, ["T", false, false]);
  assert.deepEqual([stands(), lines, c.on], [["connecting", "off"], [WORDS.off], false]);
});

test("stopped while it is being connected", async () => {
  const { c, asked, stands } = connection({ answer: never, onMs: 5000 });
  const connecting = assert.rejects(c.connect({ title: "T" }), refused(WORDS.stopped));
  await sleep(5);
  assert.deepEqual(await c.disconnect(), { confirmed: true });
  await connecting;
  assert.deepEqual([asked, stands()], [["T", false], ["connecting", "off"]]);
});

test("a disconnect that is not confirmed counts as connected until it is", async () => {
  let done;
  const { c, events, lines } = connection({ off: () => new Promise((r) => (done = r)) });
  await c.connect();
  assert.deepEqual(await c.disconnect(), { confirmed: false });
  assert.deepEqual(events.at(-1), { stands: "lost", url: LINK, why: WORDS.unsure });
  assert.deepEqual([c.on, c.open], [true, false]);
  done();
  await waitFor(() => events.at(-1).stands === "off");
  assert.deepEqual([c.on, lines], [false, [WORDS.off]]);
  const { c: other } = connection({ off: () => new Promise(() => {}) });
  await other.connect();
  await other.disconnect();
  assert.equal(other.ended(), true, "its process ended before it said so: that is worth a line too");
  assert.deepEqual([other.on, other.ended()], [false, false]);
});

test("what Claude Code says later: lost stays lost, and it is told to stop trying", async () => {
  const { c, asked, events } = connection();
  c.saw({ stands: "connected" });
  assert.deepEqual(events, [], "nothing that was not asked for is believed");
  await c.connect();
  c.saw({ stands: "connected" });
  c.saw({ stands: "reconnecting" });
  c.saw({ stands: "connected" });
  c.saw({ stands: "lost", why: WORDS.taken });
  c.saw({ stands: "connected" });
  assert.deepEqual(events.slice(2), [{ stands: "reconnecting", url: LINK }, { stands: "connected", url: LINK }, { stands: "lost", url: LINK, why: WORDS.taken }]);
  await sleep(1);
  assert.deepEqual(asked, ["app", false]);
  assert.equal(c.on, false);
  await c.connect();
  assert.equal(events.at(-1).stands, "connected", "until someone presses again");
});

test("lost while the answer was on its way, and ended with its process", async () => {
  let give;
  const early = connection({ answer: () => new Promise((r) => (give = r)) });
  const connecting = early.c.connect();
  await sleep(1);
  early.c.saw({ stands: "lost" });
  give({ session_url: LINK });
  assert.deepEqual(await connecting, { url: LINK });
  assert.deepEqual(early.stands(), ["connecting", "connected", "lost"]);

  const gone = connection();
  assert.equal(gone.c.ended(), false);
  await gone.c.connect();
  assert.equal(gone.c.ended(), true);
  assert.deepEqual([gone.stands().at(-1), gone.c.on, gone.c.ended()], ["off", false, false]);
  const during = connection({ answer: never });
  const waiting = assert.rejects(during.c.connect(), refused(WORDS.gone));
  await sleep(1);
  during.c.ended();
  await waiting;
});

const ID = "11111111-1111-4111-8111-111111111111";
const row = (m) => ({ session_id: ID, parent_tool_use_id: null, ...m });
const INIT = row({ type: "system", subtype: "init", cwd: "/w", model: "claude-sonnet-5", permissionMode: "default", tools: [], slash_commands: [] });

test("the mapper: the connection, what was changed there, who said it and what was answered", () => {
  const m = createMapper();
  m.map(INIT);
  const map = (x) => m.map(row(x)).map(({ kind, stands, why, mode, model, effort, setFrom, origin, decision }) => JSON.parse(JSON.stringify({ kind, stands, why, mode, model, effort, setFrom, origin, decision })));
  assert.deepEqual(map({ type: "system", subtype: "bridge_state", state: "failed", detail: "code 4090" }), [{ kind: "claude_ai", stands: "lost", why: WORDS.taken }]);
  assert.deepEqual(map({ type: "system", subtype: "bridge_state", state: "something new" }), []);
  assert.deepEqual(map({ type: "system", subtype: "session_metadata", metadata: { permission_mode: "plan" } }).map((e) => [e.kind, e.mode, e.setFrom]), [["session", "plan", "claude.ai"]]);
  assert.deepEqual(map({ type: "system", subtype: "session_metadata", metadata: { effort_level: "low" } }).map((e) => [e.effort, e.setFrom]), [["low", "claude.ai"]]);
  assert.deepEqual(map({ type: "system", subtype: "session_metadata", metadata: {} }), []);
  assert.deepEqual(map({ type: "command_lifecycle", command_uuid: ID, state: "started" }), []);
  const user = (content, more) => map({ type: "user", isReplay: true, uuid: ID, message: { role: "user", content }, ...more });
  assert.deepEqual(user("hi", { origin: { kind: "human" } }), [{ kind: "prompt", origin: "human" }]);
  assert.deepEqual(user([{ type: "text", text: "hi" }], { origin: { kind: "peer" } }), [{ kind: "prompt", origin: "peer" }]);
  assert.deepEqual(user("hi", {}), [{ kind: "prompt" }]);
  const result = (meta) => map({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "x" }] }, tool_result_meta: meta })[0].decision;
  assert.deepEqual(result([{ id: "t1", permission_decision: { decision: "reject", source: "user_reject" } }]), { allowed: false, by: "user_reject" });
  assert.equal(result([{ id: "t2", permission_decision: { decision: "accept", source: "user_temporary" } }]), undefined);
  assert.equal(result([{ id: "t1", non_execution_kind: "user-rejected" }]), undefined);
  assert.equal(result("odd"), undefined);
});

/** The adapter over a Claude Code that says what the test tells it to. */
function adapter(t, { env = {}, connections = null, off = async () => undefined, cwd = "/w" } = {}) {
  const runs = [];
  const query = ({ prompt, options }) => {
    const out = createChannel();
    const run = { options, got: [], asked: [], closed: false, say: (m) => out.push(row(m)), end: () => out.end() };
    (async () => { for await (const m of prompt) run.got.push(m); })();
    runs.push(run);
    out.push(INIT);
    const none = async () => [];
    return {
      [Symbol.asyncIterator]: () => out[Symbol.asyncIterator](),
      supportedCommands: none, supportedModels: none, initializationResult: async () => ({ commands: [], models: [] }), interrupt: async () => {}, setPermissionMode: async () => {},
      async enableRemoteControl(on, title) {
        run.asked.push(on ? title : false);
        return on ? { session_url: LINK } : off();
      },
      close() { run.closed = true; out.end(); },
    };
  };
  const session = createAdapter({ query, env: { HOME: "/none/me", ...env }, connections }).open({ cwd });
  const events = [];
  (async () => { for await (const e of session.events) events.push(e); })();
  t.after(() => session.close());
  const of = (kind) => events.filter((e) => e.kind === kind);
  return { session, runs, events, of, end: (run) => run.say({ type: "result", subtype: "success", is_error: false, usage: {} }) };
}
const echo = (m, more = {}) => ({ type: "user", isReplay: true, uuid: m.uuid, message: m.message, ...more });

test("every session is pinned off and asks before it sends a file; a message has a uuid, a command none", async (t) => {
  const { session, runs } = adapter(t);
  session.send("hello");
  session.send("/compact");
  await waitFor(() => runs[0]?.got.length === 2);
  assert.equal(runs[0].options.settings.remoteControlAtStartup, false);
  assert.ok(runs[0].options.settings.permissions.ask.includes("SendUserFile"));
  assert.match(runs[0].got[0].uuid, /^[0-9a-f-]{36}$/);
  assert.equal("uuid" in runs[0].got[1], false);
  assert.deepEqual(runs[0].asked, [], "and nothing is connected");
});

test("who sent a message is known by its uuid, not by its words", async (t) => {
  const { session, runs, of, end } = adapter(t);
  await session.claudeAi.connect({ title: "T" });
  const [run] = runs;
  session.send("same");
  await waitFor(() => run.got.length === 1);
  const theirs = { type: "user", isReplay: true, uuid: "22222222-2222-4222-8222-222222222222", message: { role: "user", content: "same" } };
  run.say({ ...theirs, origin: { kind: "human" } });
  run.say(echo(run.got[0], { origin: { kind: "human" } }));
  end(run);
  run.say({ ...theirs, uuid: "33333333-3333-4333-8333-333333333333", origin: { kind: "peer" } });
  end(run);
  await waitFor(() => of("turn_end").length === 2);
  assert.deepEqual(of("prompt").map((e) => e.sentFrom ?? "here"), ["claude.ai", "here", "session"]);
  assert.equal(of("prompt")[1].sendId, of("sending")[0].sendId);
  assert.ok(of("prompt").every((e) => !("origin" in e)));
  assert.equal(of("prompt")[2].promptId, "33333333-3333-4333-8333-333333333333");
});

test("a request that went away: null, and then what a person answered there, and nothing for a hook", async (t) => {
  const { session, runs, of } = adapter(t);
  await session.claudeAi.connect({ title: "T" });
  const [run] = runs;
  const went = async (id, by) => {
    const ac = new AbortController();
    run.options.canUseTool("Bash", { command: "ls" }, { signal: ac.signal, toolUseID: id, requestId: id, suggestions: [] }).catch(() => {});
    await waitFor(() => of("request").some((e) => e.requestId === id));
    ac.abort();
    run.say({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "x" }] }, ...(by ? { tool_result_meta: [{ id, permission_decision: { decision: "accept", source: by } }] } : {}) });
    await waitFor(() => of("tool_result").some((e) => e.callId === id));
    const { answeredAt, allowed, ...rest } = of("tool_result").at(-1);
    assert.ok(!("decision" in rest));
    return [of("request_closed").at(-1).allowed, answeredAt, allowed];
  };
  assert.deepEqual(await went("a", "user_temporary"), [null, "claude.ai", true]);
  assert.deepEqual(await went("b", "hook"), [null, undefined, undefined]);
  assert.deepEqual(await went("c", null), [null, undefined, undefined]);
  await session.interrupt();
  assert.deepEqual((await went("d", null))[0], false, "stopped here");
  await session.claudeAi.disconnect();
  run.say({ type: "user", isReplay: true, uuid: ID, message: { role: "user", content: "x" } });
  await waitFor(() => of("prompt").length === 1);
  assert.deepEqual((await went("e", "user_temporary")), [false, undefined, undefined], "not connected: as ever");
});

test("a yes from there that Claude Code took before the no from here: the result says so; an end that came after an answer here changes nothing", async (t) => {
  const { session, runs, of } = adapter(t);
  await session.claudeAi.connect({ title: "T" });
  const [run] = runs;
  const both = async (id, allow, meta) => {
    const ac = new AbortController();
    run.options.canUseTool("Bash", { command: "ls" }, { signal: ac.signal, toolUseID: id, requestId: id, suggestions: [] }).catch(() => {});
    await waitFor(() => of("request").some((e) => e.requestId === id));
    session.answer(id, { allow });
    ac.abort();
    run.say({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "x" }] }, tool_result_meta: [{ id, permission_decision: meta }] });
    await waitFor(() => of("tool_result").some((e) => e.callId === id));
    const { answeredAt, allowed } = of("tool_result").at(-1);
    return [answeredAt, allowed];
  };
  assert.deepEqual(await both("a", false, { decision: "accept", source: "user_temporary" }), ["claude.ai", true]);
  assert.deepEqual(await both("b", true, { decision: "reject", source: "user_reject" }), ["claude.ai", false]);
  assert.deepEqual(await both("c", true, { decision: "accept", source: "user_temporary" }), [undefined, undefined]);
  assert.deepEqual(await both("d", false, { decision: "accept", source: "hook" }), [undefined, undefined]);
});

test("a mode that an answer there set is marked, and one that was set or answered here is not", async (t) => {
  const { session, runs, of } = adapter(t);
  await session.claudeAi.connect({ title: "T" });
  const [run] = runs;
  const marks = () => of("session").filter((e) => e.setFrom).map((e) => e.mode);
  const mode = (permissionMode) => run.say({ type: "system", subtype: "status", status: null, permissionMode });
  const ask = async (id) => {
    const ac = new AbortController();
    run.options.canUseTool("Write", { file_path: "/w/a" }, { signal: ac.signal, toolUseID: id, requestId: id, suggestions: [{ type: "setMode", mode: "acceptEdits", destination: "session" }] }).catch(() => {});
    await waitFor(() => of("request").some((e) => e.requestId === id));
    return ac;
  };
  const result = async (id) => {
    run.say({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "x" }] }, tool_result_meta: [{ id, permission_decision: { decision: "accept", source: "user_temporary" } }] });
    await waitFor(() => of("tool_result").some((e) => e.callId === id));
  };
  await waitFor(() => of("session").some((e) => e.mode === "default"));
  await ask("here");
  session.answer("here", { allow: true, choice: 0 });
  mode("acceptEdits");
  await result("here");
  assert.deepEqual(marks(), []);
  await session.setMode("default");
  (await ask("there")).abort();
  mode("acceptEdits");
  await result("there");
  assert.deepEqual(marks(), ["acceptEdits"]);
  (await ask("other")).abort();
  await session.setMode("plan"); // while the step that was allowed there still runs
  mode("plan");
  await result("other");
  mode("default"); // nothing was answered there since: whoever did it, it is not said to be claude.ai's
  await waitFor(() => of("session").at(-1).mode === "default");
  assert.deepEqual(marks(), ["acceptEdits"]);
});

test("/clear sent here disconnects first, and what is sent after it waits for it", async (t) => {
  let confirm;
  const { session, runs, of, events } = adapter(t, { off: () => new Promise((r) => (confirm = r)) });
  await session.claudeAi.connect({ title: "T" });
  session.send("/clear");
  session.send("after");
  await waitFor(() => confirm);
  await sleep(20);
  assert.equal(runs[0].got.length, 0);
  await assert.rejects(session.claudeAi.connect({ title: "T" }), refused(WORDS.clearing));
  confirm();
  await waitFor(() => runs[0].got.length === 2);
  assert.deepEqual(runs[0].got.map((m) => m.message.content), ["/clear", "after"]);
  assert.deepEqual(events.filter((e) => ["claude_ai", "notice"].includes(e.kind)).map((e) => e.stands ?? e.message), ["connecting", "connected", "off", WORDS.cleared]);
  assert.equal(of("turn_error").length, 0);
});

test("/clear is not sent when it could not be disconnected", { timeout: 20_000 }, async (t) => {
  const { session, runs, of } = adapter(t, { off: async () => { throw new Error("no"); } });
  await session.claudeAi.connect({ title: "T" });
  session.send("/clear");
  await waitFor(() => of("turn_error").length === 1);
  assert.equal(of("turn_error")[0].message, "Not sent: /clear");
  assert.deepEqual([of("claude_ai").at(-1).stands, of("claude_ai").at(-1).why], ["lost", WORDS.unsure]);
  assert.equal(runs[0].got.length, 0);
});

test("a process that ends ends the connection, and the next one is not connected", async (t) => {
  const { session, runs, of } = adapter(t);
  await session.claudeAi.connect({ title: "T" });
  runs[0].end();
  await waitFor(() => of("notice").length === 1);
  assert.deepEqual([of("claude_ai").at(-1).stands, of("notice")[0].message], ["off", WORDS.ended]);
  session.send("again");
  await waitFor(() => runs[1]?.got.length === 1);
  assert.deepEqual(runs[1].asked, []);
  await session.close();
  await assert.rejects(session.claudeAi.connect({ title: "T" }), /closed/);
});

test("check() asks Claude Code nothing, and names the saved keys that stand in the transcript", async (t) => {
  const home = fs.realpathSync(tempRoot(t));
  const cwd = path.join(home, "work/app");
  fs.mkdirSync(path.join(home, ".claude/projects/x"), { recursive: true });
  fs.mkdirSync(cwd, { recursive: true });
  const env = { HOME: home };
  const connections = createConnections({ file: path.join(home, ".undivided/connections.json"), env });
  await connections.add({ kind: "anthropic", name: "Work key", key: "sk-made-up-0123456789" });
  const { session, runs, of } = adapter(t, { env, connections, cwd });
  assert.deepEqual(await session.claudeAi.check(), { can: true, keys: [], unread: true }, "nothing was said, and there is no transcript");
  assert.equal(runs.length, 0, "and nothing was started");
  session.send("hello");
  await waitFor(() => of("session").some((e) => e.sessionId === ID));
  fs.writeFileSync(path.join(home, `.claude/projects/x/${ID}.jsonl`), JSON.stringify({ text: "it is sk-made-up-0123456789" }));
  assert.deepEqual(await session.claudeAi.check(), { can: true, keys: ["Work key"] });
  await connections.add({ kind: "anthropic", name: "Old key", key: "sk-made-up-9876543210" });
  fs.writeFileSync(path.join(home, ".claude/projects/x/an-earlier-one.jsonl"), "sk-made-up-9876543210 and sk-made-up-0123456789");
  assert.deepEqual(await session.claudeAi.check(), { can: true, keys: ["Work key"], keysBeside: ["Old key"] }, "each is named once, where it matters most");
  assert.deepEqual(runs[0].asked, []);
});
