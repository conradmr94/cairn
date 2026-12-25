// A session on claude.ai: the routes, the state, the lines in the conversation and the store, over the made-up agent (src/adapter/fake.js),
// which connects to nothing. The words for refusals and the connection itself: test/claude-ai.test.js. The real Claude Code: test/claude-ai-proof.test.js.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createAdapter, MADE_UP_LINK } from "../src/adapter/fake.js";
import { DEMO_LIVE, demoTurn, startDemo } from "../src/adapter/demo.js";
import { WORDS } from "../src/adapter/claude-ai.js";
import { createConnections } from "../src/connections.js";
import { AGREE, BESIDE_WORDS, KEY_WORDS, LAN_WORDS, LOST_WORDS, nameFor } from "../src/session/claude-ai.js";
import { startSessionServer } from "../src/session/server.js";
import { initialState } from "../src/session/state.js";
import { createStore } from "../web/store.js";
import { forTheme } from "../web/kit/store.js";
import { modeLabel } from "../web/kit/format.js";
import { tempRoot, waitFor } from "./helpers.js";

const KEY = "made-up-key-0123456789";

/** A server over the made-up agent, with one session open in it. `wrap` may change the adapter; `calls` lists what reached a session's claudeAi. */
async function rigOf(t, { claudeAi, wrap = (a) => a, key = null, open = true, ...server } = {}) {
  const cwd = path.join(fs.realpathSync(tempRoot(t)), "tea-shop");
  fs.mkdirSync(cwd);
  const connections = createConnections({ file: path.join(path.dirname(cwd), "connections.json"), env: { HOME: path.dirname(cwd) } });
  if (key) await connections.add({ name: "Work key", kind: "anthropic", key });
  if (key) await connections.use("Claude login");
  const calls = [];
  const inner = createAdapter({ delayMs: 1, connections, claudeAi: { offMs: 200, ...claudeAi } });
  const fake = wrap({
    ...inner,
    open(o) {
      const s = inner.open(o);
      const { check, connect, disconnect } = s.claudeAi;
      s.claudeAi = { check: () => (calls.push(["check"]), check()), connect: (x) => (calls.push(["connect", x]), connect(x)), disconnect: () => (calls.push(["disconnect"]), disconnect()) };
      return s;
    },
  });
  const srv = await startSessionServer({ adapter: fake, connections, port: 0, ...server });
  t.after(() => srv.close());
  const origin = `http://127.0.0.1:${srv.port}`;
  const ask = async (method, url, body, headers = { "X-Undivided-Token": srv.token, Origin: origin }) => {
    const r = await fetch(origin + url, { method, headers: { ...headers, ...(body ? { "Content-Type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: r.status, json: await r.json().catch(() => null) };
  };
  const rig = { srv, cwd, fake, calls, ask, origin, connections, service: srv.service };
  rig.start = async (extra = {}) => {
    const r = await ask("POST", "/api/sessions", { cwd, ...extra });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    return at(r.json.id);
  };
  const at = (id) => ({
    id,
    get state() { return srv.service.get(id).state; },
    look: (headers) => ask("GET", `/api/sessions/${id}/claude-ai`, undefined, headers),
    on: (body = {}, headers) => ask("POST", `/api/sessions/${id}/claude-ai`, { on: true, agree: AGREE, ...body }, headers),
    off: () => ask("POST", `/api/sessions/${id}/claude-ai`, { on: false }),
    act: (name, body = {}) => ask("POST", `/api/sessions/${id}/${name}`, body),
    lines() { return this.state.items.filter((i) => i.type === "notice").map((i) => i.label); },
    /** Sends it, and waits for the end of its turn. */
    async say(text) {
      let ended = false;
      const sub = srv.service.get(id).subscribe({ onEvent: (e) => (ended ||= e.kind === "turn_end") });
      await this.act("prompt", { text });
      await waitFor(() => ended, { timeoutMs: 5000 });
      sub.unsubscribe();
    },
    idle() { return waitFor(() => !["working", "waiting"].includes(this.state.phase), { timeoutMs: 5000 }); },
    until(check) { return waitFor(() => check(this.state), { timeoutMs: 5000 }); },
    there: (act) => inner.fromClaudeAi(id, act),
  });
  rig.at = at;
  if (open) rig.s = await rig.start();
  return rig;
}
const last = (list) => list.at(-1);
const step = (s, name) => s.state.items.findLast((i) => i.type === "step" && i.tool === name);

// ---- the routes ----------------------------------------------------------------------------------------

test("looking asks for the token, says what can be done, and connects nothing", async (t) => {
  const { s, ask, calls } = await rigOf(t);
  assert.equal((await s.look({})).status, 403);
  assert.deepEqual((await s.look()), { status: 200, json: { can: true, keys: [], agree: AGREE } });
  assert.equal((await ask("GET", "/api/sessions/nobody/claude-ai")).status, 404);
  assert.deepEqual(calls, [["check"]]);
  assert.equal(s.state.claudeAi, null);
});

test("it is connected after a press, once, with the folder's name and never the first prompt", async (t) => {
  const { s, calls, service } = await rigOf(t);
  await s.say("My landlord Mr Pine wants the money");
  assert.equal("claudeAi" in service.list()[0], false, "the list says nothing while it is off");
  const seen = [];
  service.get(s.id).subscribe({ onEvent: (e) => e.kind === "claude_ai" && seen.push(e.stands) });
  assert.deepEqual(await s.on(), { status: 200, json: { url: MADE_UP_LINK } });
  assert.deepEqual(s.state.claudeAi, { stands: "connected", url: MADE_UP_LINK, why: null });
  assert.deepEqual(seen, ["connecting", "connected"]);
  assert.equal(service.list()[0].claudeAi, "connected");
  assert.deepEqual(await s.on(), { status: 200, json: { url: MADE_UP_LINK } }, "again: the same link");
  assert.deepEqual(calls.filter(([n]) => n === "connect"), [["connect", { title: "tea-shop" }]]);
  assert.deepEqual(s.lines(), [], "no line for what the person sees at the switch");
});

test("the name there: one that was given is used, one that repeats the first prompt is not", () => {
  const of = (title, ...prompts) => nameFor({ ...initialState({}), title, items: prompts.map((text) => ({ type: "prompt", text })) }, "/home/a/tea-shop");
  assert.equal(of("Autumn menu", "write the menu"), "Autumn menu");
  assert.equal(of(null), "tea-shop");
  assert.equal(of("My landlord wants\u2026", "My landlord\nwants the money"), "tea-shop");
  assert.equal(of("My landlord wants\u2026 (fork)", "My landlord wants the money"), "tea-shop");
  assert.equal(of("(image)", ""), "tea-shop");
});

test("without the agreement, with a wrong one or a wrong body it is refused, and nothing is asked of Claude Code", async (t) => {
  const { s, ask, calls, srv } = await rigOf(t);
  for (const body of [{ agree: undefined }, { agree: 0 }, { agree: AGREE + 1 }, { agree: "1" }, { agree: true }, { on: "yes" }, { on: undefined }, { keys: "Work key" }, { keys: [1] }]) {
    assert.equal((await s.on(body)).status, 400, JSON.stringify(body));
  }
  assert.equal((await s.on({}, { "X-Undivided-Token": srv.token, Origin: "http://evil.example" })).status, 403);
  assert.equal((await s.on({}, { Origin: srv.origin })).status, 403, "no token");
  assert.equal((await ask("POST", "/api/sessions/nobody/claude-ai", { on: true, agree: AGREE })).status, 404);
  assert.deepEqual(calls, []);
});

test("open to the network it cannot be switched on, but it can be switched off", async (t) => {
  const { s, calls, service } = await rigOf(t, { host: "0.0.0.0", noAuth: true });
  assert.deepEqual((await s.look()).json, { can: false, why: LAN_WORDS, keys: [], agree: AGREE });
  assert.deepEqual(await s.on(), { status: 403, json: { error: LAN_WORDS } });
  assert.deepEqual(calls, []);
  await service.get(s.id).claudeAi.connect();
  assert.deepEqual(await s.off(), { status: 200, json: { confirmed: true } });
  assert.equal(s.state.claudeAi, null);
});

test("a saved key in the conversation is named, never shown, and has to be agreed to by name", async (t) => {
  const { s, calls } = await rigOf(t, { key: KEY });
  await s.say(`use ${KEY} for it`);
  const looked = await s.look();
  assert.deepEqual(looked.json, { can: true, keys: ["Work key"], agree: AGREE });
  for (const keys of [undefined, [], ["Another"]]) assert.deepEqual(await s.on({ keys }), { status: 409, json: { error: KEY_WORDS, keys: ["Work key"] } });
  assert.ok(!calls.some(([n]) => n === "connect"));
  assert.equal(s.state.claudeAi, null);
  assert.ok(!JSON.stringify([looked, await s.on()]).includes(KEY));
  assert.equal((await s.on({ keys: ["Work key"] })).status, 200);
});

test("a saved key in an earlier conversation of the project is named on its own, and has to be agreed to by name too", async (t) => {
  const { s, start } = await rigOf(t, { key: KEY });
  await s.say(`use ${KEY} for it`);
  await s.act("close");
  const next = await start();
  await next.say("hello");
  assert.deepEqual((await next.look()).json, { can: true, keys: [], keysBeside: ["Work key"], agree: AGREE });
  assert.deepEqual(await next.on(), { status: 409, json: { error: BESIDE_WORDS, keys: [], keysBeside: ["Work key"] } });
  assert.equal(next.state.claudeAi, null);
  assert.equal((await next.on({ keys: ["Work key"] })).status, 200);
});

test("a transcript that could not be read is said, once there is one", async (t) => {
  const { s } = await rigOf(t, { claudeAi: { unread: true } });
  assert.equal("unread" in (await s.look()).json, false, "nothing was said yet: there is nothing to read");
  await s.say("hello");
  assert.equal((await s.look()).json.unread, true);
});

test("a session that runs on a key cannot, and is told so in words", async (t) => {
  const { start } = await rigOf(t, { key: KEY, open: false });
  const s = await start({ connection: "Work key" });
  const why = "This session runs on Work key. It needs your Claude login instead.";
  assert.deepEqual((await s.look()).json, { can: false, why, keys: [], agree: AGREE });
  assert.deepEqual(await s.on(), { status: 409, json: { error: why } });
});

test("an agent that knows nothing of claude.ai: a plain cannot, and no crash", async (t) => {
  const { s } = await rigOf(t, { wrap: (a) => ({ ...a, open: (o) => Object.assign(a.open(o), { claudeAi: undefined }) }) });
  assert.deepEqual((await s.look()).json, { can: false, why: WORDS.version, keys: [], agree: AGREE });
  assert.deepEqual(await s.on(), { status: 409, json: { error: WORDS.version } });
  assert.deepEqual(await s.off(), { status: 200, json: { confirmed: true } });
  await s.say("/clear");
  assert.equal(last(s.state.items).type, "cleared");
});

test("a refusal of claude.ai leaves it off, in words", async (t) => {
  const { s } = await rigOf(t, { claudeAi: { refuse: { message: "no", refusalCause: "not_signed_in" } } });
  assert.deepEqual(await s.on(), { status: 409, json: { error: WORDS.login } });
  await s.until((x) => x.claudeAi === null);
  assert.deepEqual(s.lines(), []);
  assert.equal(s.state.claudeAiRefused, WORDS.login, "for a page that did not ask itself");
});

test("no answer: a second press is told so, stopping ends it, and a wait that is over does too", async (t) => {
  const { s } = await rigOf(t, { claudeAi: { never: true } });
  const first = s.on();
  await s.until((x) => x.claudeAi?.stands === "connecting");
  assert.deepEqual(await s.on(), { status: 409, json: { error: WORDS.busy } });
  assert.deepEqual(await s.off(), { status: 200, json: { confirmed: true } });
  assert.deepEqual(await first, { status: 409, json: { error: WORDS.stopped } });
  assert.equal(s.state.claudeAi, null);
  assert.deepEqual(s.lines(), [], "nothing was connected, so nothing is said about a copy");

  const { s: quiet } = await rigOf(t, { claudeAi: { never: true, onMs: 50 } });
  assert.deepEqual(await quiet.on(), { status: 409, json: { error: WORDS.silent } });
  await quiet.until((x) => x.claudeAi === null);
});

test("a session that only is watched, or has ended, is refused", async (t) => {
  const { s, ask, service } = await rigOf(t);
  const real = service.isWatching;
  service.isWatching = (id) => id === "0b7e1c1e-1111-4222-8333-444455556666" || real(id);
  assert.equal((await ask("GET", "/api/sessions/0b7e1c1e-1111-4222-8333-444455556666/claude-ai")).status, 409);
  assert.equal((await ask("POST", "/api/sessions/0b7e1c1e-1111-4222-8333-444455556666/claude-ai", { on: true, agree: AGREE })).status, 409);
  const live = service.get(s.id);
  await s.on();
  await s.act("close");
  await assert.rejects(live.claudeAi.connect(), { name: "SessionEnded" });
  await assert.rejects(live.claudeAi.check(), { name: "SessionEnded" });
  assert.equal(live.state.claudeAi, null, "a session that has ended is connected to nothing");
});

// ---- how it ends -----------------------------------------------------------------------------------------

test("switched off: confirmed, one line, also for two presses at once", async (t) => {
  const { s, service } = await rigOf(t);
  await s.on();
  const answers = await Promise.all([s.off(), s.off()]);
  assert.deepEqual(answers.map((r) => r.json), [{ confirmed: true }, { confirmed: true }]);
  assert.equal(s.state.claudeAi, null);
  assert.equal("claudeAi" in service.list()[0], false);
  assert.deepEqual(s.lines(), [WORDS.off]);
  assert.deepEqual((await s.off()).json, { confirmed: true });
  assert.deepEqual(s.lines(), [WORDS.off]);
});

test("switched off without an answer: not said to be off, and one line that says what to do", async (t) => {
  const { s } = await rigOf(t, { claudeAi: { offFails: true } });
  await s.on();
  assert.deepEqual(await s.off(), { status: 200, json: { confirmed: false } });
  assert.deepEqual(s.state.claudeAi, { stands: "lost", url: MADE_UP_LINK, why: WORDS.unsure });
  assert.deepEqual(s.lines(), [WORDS.unsure]);
});

test("an outage is shown and passes; a loss gets one line, and nothing connects again by itself", async (t) => {
  const { s, calls, service } = await rigOf(t);
  await s.on();
  s.there({ state: "reconnecting" });
  await s.until((x) => x.claudeAi.stands === "reconnecting");
  assert.equal(service.list()[0].claudeAi, "reconnecting");
  assert.equal(s.state.claudeAi.url, MADE_UP_LINK);
  s.there({ state: "connected" });
  await s.until((x) => x.claudeAi.stands === "connected");
  assert.deepEqual(s.lines(), []);
  s.there({ state: "failed" });
  await s.until((x) => x.claudeAi.stands === "lost");
  assert.deepEqual(s.lines(), [LOST_WORDS]);
  await s.say("hello");
  assert.equal(s.state.claudeAi.stands, "lost");
  assert.equal(calls.filter(([n]) => n === "connect").length, 1);

  assert.equal((await s.on()).status, 200, "a press connects it again");
  s.there({ state: "failed", taken: true });
  await s.until((x) => x.claudeAi.stands === "lost");
  assert.equal(last(s.lines()), WORDS.taken);
});

test("/clear sent here disconnects first; when that is not confirmed it is not sent; asked for there it stays connected", async (t) => {
  const { s } = await rigOf(t);
  await s.say("hello");
  await s.on();
  await s.act("prompt", { text: "/clear" });
  await s.until((x) => x.items.some((i) => i.type === "cleared"));
  assert.equal(s.state.claudeAi, null);
  assert.deepEqual(s.lines(), [WORDS.cleared]);
  const at = s.state.items.findIndex((i) => i.type === "cleared");
  assert.ok(s.state.items.findIndex((i) => i.label === WORDS.cleared) < at, "said before it is cleared");

  await s.on();
  s.there({ say: "/clear" });
  await s.until((x) => x.items.filter((i) => i.type === "cleared").length === 2);
  assert.equal(s.state.claudeAi.stands, "connected");

  const { s: stuck } = await rigOf(t, { claudeAi: { offFails: true } });
  await stuck.say("hello");
  await stuck.on();
  await stuck.act("prompt", { text: "/clear" });
  await stuck.until((x) => x.claudeAi.stands === "lost" && x.items.some((i) => i.type === "error" && i.message === "Not sent: /clear"));
  assert.ok(!stuck.state.items.some((i) => i.type === "cleared"));
  assert.deepEqual(stuck.lines(), [WORDS.unsure]);
});

test("a new session, a fork and one that is opened again are not connected", async (t) => {
  const { s, ask, at, start } = await rigOf(t);
  await s.say("hello");
  await s.on();
  const fork = await ask("POST", "/api/sessions", { fork: s.state.id });
  assert.equal(fork.status, 200, JSON.stringify(fork.json));
  assert.equal(at(fork.json.id).state.claudeAi, null);
  assert.equal(s.state.claudeAi.stands, "connected", "the old one stays");
  assert.equal((await start()).state.claudeAi, null);
  const { id: sessionId } = s.state;
  await s.act("close");
  const again = await ask("POST", "/api/sessions", { resume: sessionId });
  assert.equal(again.status, 200, JSON.stringify(again.json));
  assert.equal(at(again.json.id).state.claudeAi, null);
});

// ---- what is said and done there ----------------------------------------------------------------------------

test("the same words from both places each have their sender, also when they waited", async (t) => {
  const { s } = await rigOf(t);
  await s.on();
  const prompts = () => s.state.items.filter((i) => i.type === "prompt");
  await s.say("same words");
  s.there({ say: "same words" });
  await s.until(() => prompts().length === 2);
  await s.idle();
  s.there({ say: "from another", from: "session" });
  await s.until(() => prompts().length === 3);
  await s.idle();
  assert.deepEqual(prompts().map((p) => p.sentFrom), [undefined, "claude.ai", "session"]);
  assert.ok(prompts().every((p) => p.source === undefined));

  await s.act("prompt", { text: "(write) first" });
  await s.until((x) => x.requests.length === 1);
  await s.act("prompt", { text: "twice" });
  s.there({ say: "twice" });
  assert.deepEqual(s.state.queue, ["twice"], "only what waits here is in the queue here");
  await s.act("answer", { requestId: s.state.requests[0].requestId, answer: { allow: true } });
  await s.until(() => prompts().filter((p) => p.text === "twice").length === 2);
  await s.idle();
  assert.deepEqual(prompts().filter((p) => p.text === "twice").map((p) => p.sentFrom), [undefined, "claude.ai"]);
  assert.deepEqual(s.state.queue, []);
});

test("a request that was answered there: allowed, refused, allowed and failed, and stopped are each what they were", async (t) => {
  const { s } = await rigOf(t);
  await s.on();
  const ask = async () => {
    await s.idle();
    await s.act("prompt", { text: "(write) it" });
    await s.until((x) => x.requests.length === 1);
  };
  const done = async (act) => {
    await ask();
    s.there(act);
    await s.until((x) => x.requests.length === 0);
    await s.idle();
    const { ok, denied, answeredAt } = step(s, "Write");
    return { ok, denied, answeredAt };
  };
  assert.deepEqual(await done({ answer: "allow" }), { ok: true, denied: undefined, answeredAt: "claude.ai" });
  assert.deepEqual(await done({ answer: "deny" }), { ok: false, denied: true, answeredAt: "claude.ai" });
  assert.deepEqual(await done({ answer: "allow", fails: true }), { ok: false, denied: undefined, answeredAt: "claude.ai" });
  await ask();
  s.there({ stop: true });
  await s.until((x) => x.requests.length === 0 && x.phase === "finished");
  assert.equal(step(s, "Write").denied, undefined, "nobody refused it");
  assert.equal(step(s, "Write").answeredAt, undefined);
  assert.equal(last(s.state.items).type, "stopped");

  await ask();
  await s.act("answer", { requestId: s.state.requests[0].requestId, answer: { allow: false } });
  await s.idle();
  assert.equal(step(s, "Write").denied, true);
  assert.equal(step(s, "Write").answeredAt, undefined, "answered here");
});

test("a mode, a model and an effort set there each get a line; what was set here gets none", async (t) => {
  const { s } = await rigOf(t);
  await s.on();
  assert.equal((await s.act("mode", { mode: "acceptEdits" })).status, 200);
  await s.until((x) => x.mode === "acceptEdits");
  s.there({ model: "claude-opus-5-6" });
  await s.until((x) => x.model === "claude-opus-5-6");
  await waitFor(() => s.lines().length === 1);
  s.there({ mode: "plan" });
  await waitFor(() => s.lines().length === 2);
  s.there({ effort: "low" });
  await waitFor(() => s.lines().length === 3);
  await s.say("hello");
  assert.deepEqual(s.lines(), ["Changed from claude.ai: the model is now Opus (fake).", `Changed from claude.ai: it now ${modeLabel("plan")}.`, "Changed from claude.ai: the model now works with low effort."]);

  // A plan that is approved here changes the mode too, and that was done here.
  await s.act("prompt", { text: "(plan) it" });
  await s.until((x) => x.requests.length === 1);
  await s.act("answer", { requestId: s.state.requests[0].requestId, answer: { allow: true } });
  await s.until((x) => x.mode !== "plan");
  await s.idle();
  assert.equal(s.lines().length, 3);
});

// ---- the made-up agent, the demo and the store ----------------------------------------------------------------

test("the made-up agent takes nothing from claude.ai while it is not connected, and keeps none of it in the transcript", async (t) => {
  const { s, fake, service } = await rigOf(t);
  assert.throws(() => s.there({ say: "hello" }), /not connected/);
  assert.throws(() => fake.fromClaudeAi("nobody", { say: "hello" }), /no such running session/);
  await s.on();
  s.there({ say: "hello" });
  await s.until((x) => x.items.some((i) => i.sentFrom));
  await s.idle();
  const { id: sessionId } = s.state;
  await s.act("close");
  const past = await service.readPast(sessionId);
  assert.ok(past.items.some((i) => i.type === "prompt" && i.text === "hello"));
  assert.ok(!JSON.stringify(past).includes("sentFrom"));
});

test("the demo starts with nothing connected", async (t) => {
  const srv = await startSessionServer({ adapter: createAdapter({ demo: demoTurn }), port: 0 });
  t.after(() => srv.close());
  const root = tempRoot(t);
  for (const { name } of DEMO_LIVE) fs.mkdirSync(path.join(root, name));
  startDemo(srv.service, root);
  assert.equal(srv.service.list().length, DEMO_LIVE.length);
  for (const row of srv.service.list()) assert.equal("claudeAi" in row, false);
});

test("the store: look, connect and disconnect, each with its answer and none as an error of the page", async (t) => {
  const { s, srv, origin } = await rigOf(t, { key: KEY });
  await s.say(`use ${KEY}`);
  class Quiet { addEventListener() {} close() {} }
  const store = createStore({ fetch: (url, init = {}) => fetch(new URL(url, origin), { ...init, headers: { ...init.headers, Origin: origin } }), EventSource: Quiet, token: srv.token });
  t.after(() => store.close());
  const { claudeAi } = forTheme(store);
  assert.deepEqual(await claudeAi.look(s.id), { ok: true, can: true, why: null, keys: ["Work key"], unread: false, keysBeside: [], unreadBeside: false, agree: AGREE });
  assert.deepEqual(await claudeAi.connect(s.id, { agree: AGREE }), { ok: false, error: KEY_WORDS, status: 409, keys: ["Work key"], keysBeside: [] });
  assert.equal((await claudeAi.connect(s.id)).status, 400);
  assert.deepEqual(await claudeAi.connect(s.id, { agree: AGREE, keys: ["Work key"] }), { ok: true, url: MADE_UP_LINK });
  assert.deepEqual(await claudeAi.disconnect(s.id), { ok: true, confirmed: true });
  for (const r of [await claudeAi.look("nobody"), await claudeAi.disconnect("nobody")]) assert.equal(r.status, 404);
  assert.equal((await claudeAi.look(null)).ok, false);
  assert.equal(store.meta.get().error, null);
});
