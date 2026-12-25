// A session on claude.ai, with the real Claude Code that comes with the Agent SDK: when it goes there, what goes there, and what is said of what
// is done there. Everything stays on 127.0.0.1: one stand-in answers for api.anthropic.com and claude.ai (through a proxy with a certificate
// made for the test). Every credential is made up here, and a made-up login is always in the environment. A request that carries any other one
// ends the whole file at once, and its value is not written down.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { createAdapter } from "../src/adapter/claude.js";
import { createConnections } from "../src/connections.js";
import { waitFor } from "./helpers.js";

const LOGIN = "made-up-claude-login";
const KEY = "made-up-chosen-key";
const WORKER = "made-up-worker-login"; // what the stand-in gives Claude Code for one session
const KNOWN = [LOGIN, KEY, WORKER];
const SCOPES = "user:inference user:profile user:sessions:claude_code user:mcp_servers user:file_upload";
const ACCOUNT = "00000000-0000-4000-8000-00000000000b";
const ORG = "00000000-0000-4000-8000-00000000000a";
const CHANGED = { NO_PROXY: "127.0.0.1,localhost" }; // a setting that a running session starts again for
const SLOW = { timeoutMs: 30_000 };
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

let why = false;
try {
  execFileSync("openssl", ["version"], { stdio: "ignore" });
  await import("@anthropic-ai/claude-agent-sdk");
} catch {
  why = "needs openssl and the Agent SDK's own Claude Code";
}
if (process.platform === "win32") why = "the certificates are made with a Unix openssl";

const lab = { hits: [], servers: [], remotes: [], calls: [], slow: 0 };

/** Ends everything when a credential is seen that was not made here. */
function check(value) {
  const bare = String(value ?? "").replace(/^Bearer ?/, "").trim();
  if (!bare || KNOWN.includes(bare)) return;
  console.error("A credential that this test did not make was seen. The test ends here.");
  process.exit(1);
}

/** The model: it uses the tools in lab.calls, one after another, and else says one word. A call can be a function of what it was asked. */
function model(res, body) {
  const main = Array.isArray(body?.tools) && body.tools.length > 0;
  let call = main ? lab.calls.shift() : null;
  if (typeof call === "function") call = call(JSON.stringify(body));
  const say = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  res.writeHead(200, { "content-type": "text/event-stream" });
  setTimeout(() => {
    say("message_start", { message: { id: `msg_${randomUUID()}`, type: "message", role: "assistant", model: "claude-sonnet-5", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } } });
    say("content_block_start", { index: 0, content_block: call ? { type: "tool_use", id: `toolu_${randomUUID()}`, name: call[0], input: {} } : { type: "text", text: "" } });
    say("content_block_delta", { index: 0, delta: call ? { type: "input_json_delta", partial_json: JSON.stringify(call[1]) } : { type: "text_delta", text: "ok" } });
    say("content_block_stop", { index: 0 });
    say("message_delta", { delta: { stop_reason: call ? "tool_use" : "end_turn", stop_sequence: null }, usage: { output_tokens: 2 } });
    say("message_stop", {});
    res.end();
  }, main ? lab.slow : 0);
}

/** What claude.ai has of one session: `up` is everything Claude Code sent it. */
function sessions(req, res, url, body, json) {
  const [, id, rest = ""] = /^\/v1\/code\/sessions(?:\/([^/]+)(\/.*)?)?$/.exec(url.pathname) ?? [];
  if (!id) {
    const made = { id: `cse_01Proof${String(lab.remotes.length + 1).padStart(18, "0")}`, title: body?.title, asked: body, epoch: 0, seq: 0, out: [], up: [], streams: new Set() };
    lab.remotes.push(made);
    return json(201, { session: { id: made.id, title: made.title, status: "active", created_at: new Date().toISOString() } });
  }
  const s = lab.remotes.find((x) => x.id === id || x.id === id.replace(/^session_/, "cse_"));
  if (!s) return json(404, { type: "error", error: { type: "not_found_error", message: "no such session" } });
  if (rest === "/bridge") return json(200, { worker_jwt: WORKER, api_base_url: "https://api.anthropic.com", expires_in: 14400, worker_epoch: ++s.epoch });
  if (rest === "/worker/register") return json(200, { worker_epoch: ++s.epoch });
  if (rest === "/worker" && req.method === "GET") return json(200, { worker: { worker_status: "idle", external_metadata: null, internal_metadata: null, worker_epoch: s.epoch } });
  if (rest === "/worker/events/stream") {
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(":keepalive\n\n");
    const from = Number(url.searchParams.get("from_sequence_num") ?? 0);
    for (const f of s.out) if (f.seq > from) res.write(f.text);
    s.streams.add(res);
    return res.on("close", () => s.streams.delete(res));
  }
  if (rest === "/worker/internal-events" && req.method === "GET") return json(200, { data: [], next_cursor: null });
  if (body) s.up.push(body);
  return json(200, rest === "/worker/heartbeat" ? { lease_extended: true } : {});
}

const profile = {
  account: { uuid: ACCOUNT, email: "nobody@example.invalid", full_name: "Nobody", display_name: "Nobody", has_claude_max: true, has_claude_pro: false, created_at: "2025-01-01T00:00:00Z" },
  organization: { uuid: ORG, name: "Proof", organization_type: "claude_max", rate_limit_tier: "default_claude_max_5x", billing_type: "stripe_subscription", has_extra_usage_enabled: false, subscription_status: "active" },
};

function standIn(req, res) {
  check(req.headers.authorization);
  check(req.headers["x-api-key"]);
  check(req.headers["proxy-authorization"]);
  const pieces = [];
  req.on("data", (d) => pieces.push(d));
  req.on("end", () => {
    const raw = Buffer.concat(pieces).toString("latin1");
    const url = new URL(req.url, "http://dummy");
    let body = null;
    try { body = JSON.parse(raw); } catch { /* none, or a file */ }
    lab.hits.push({ path: url.pathname, method: req.method, raw });
    const json = (code, data) => res.writeHead(code, { "content-type": "application/json" }).end(JSON.stringify(data));
    if (req.method === "POST" && /\/v1\/messages$/.test(url.pathname)) return model(res, body);
    if (/^\/v1\/code\/sessions(\/|$)/.test(url.pathname)) return sessions(req, res, url, body, json);
    if (/^\/v1\/sessions\/session_/.test(url.pathname)) return json(200, {});
    if (/file_upload/.test(url.pathname)) return json(200, { file_uuid: randomUUID() });
    if (/\/api\/(eval|features)\b|\/api\/claude_code\/(features|flags)/.test(url.pathname)) return json(200, { features: { tengu_ccr_bridge: { defaultValue: true } }, dateUpdated: new Date().toISOString() });
    if (/policy_limits$/.test(url.pathname)) return json(200, { restrictions: {} });
    if (/\/api\/oauth\/profile$|claude_cli_profile$/.test(url.pathname)) return json(200, profile);
    json(404, { type: "error", error: { type: "not_found_error", message: "dummy" } });
  });
}

/** Something from the stand-in claude.ai to Claude Code. */
function fromThere(s, payload) {
  const seq = ++s.seq;
  const data = { event_id: payload.uuid ?? randomUUID(), sequence_num: seq, event_type: payload.type, source: "client", created_at: new Date().toISOString(), payload, sent_by_account_id: ACCOUNT, sender_class: "person_app" };
  const f = { seq, text: `event: client_event\nid: ${seq}\ndata: ${JSON.stringify(data)}\n\n` };
  s.out.push(f);
  for (const r of s.streams) r.write(f.text);
}
const sayThere = (s, text) => fromThere(s, { type: "user", uuid: randomUUID(), session_id: s.id, parent_tool_use_id: null, message: { role: "user", content: text }, client_platform: "web_claude_ai" });
const answerThere = (s, id, response) => fromThere(s, { type: "control_response", response: { subtype: "success", request_id: id, response } });
const doThere = (s, request) => fromThere(s, { type: "control_request", request_id: randomUUID(), request });

const listen = (server) => {
  lab.servers.push(server);
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
};
async function setUp(root) {
  const at = (f) => path.join(root, f);
  const run = (...args) => execFileSync("openssl", args, { stdio: "ignore" });
  run("req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", at("ca.key"), "-out", at("ca.pem"), "-days", "2", "-subj", "/CN=a test CA");
  run("req", "-newkey", "rsa:2048", "-nodes", "-keyout", at("srv.key"), "-out", at("srv.csr"), "-subj", "/CN=api.anthropic.com");
  fs.writeFileSync(at("ext"), "subjectAltName=DNS:anthropic.com,DNS:*.anthropic.com,DNS:claude.ai,DNS:*.claude.ai,DNS:claude.com,DNS:*.claude.com\n");
  run("x509", "-req", "-in", at("srv.csr"), "-CA", at("ca.pem"), "-CAkey", at("ca.key"), "-CAcreateserial", "-out", at("srv.pem"), "-days", "2", "-extfile", at("ext"));
  const tls = await listen(https.createServer({ key: fs.readFileSync(at("srv.key")), cert: fs.readFileSync(at("srv.pem")) }, standIn));
  const proxy = http.createServer(standIn);
  // Nothing gets out: every tunnel ends at the stand-in.
  proxy.on("connect", (req, sock, head) => {
    check(req.headers["proxy-authorization"]);
    const up = net.connect(tls, "127.0.0.1", () => {
      sock.write("HTTP/1.1 200 ok\r\n\r\n");
      up.write(head);
      up.pipe(sock).pipe(up);
    });
    up.on("error", () => sock.destroy());
    sock.on("error", () => up.destroy());
  });
  lab.ca = at("ca.pem");
  lab.proxy = `http://127.0.0.1:${await listen(proxy)}`;
  lab.gateway = `http://127.0.0.1:${await listen(http.createServer(standIn))}`;
}

/** Whether a process of this folder's Claude Code still runs. Only Linux says it without asking another program; elsewhere the removal is tried again. */
function running(root) {
  if (process.platform !== "linux") return false;
  return fs.readdirSync("/proc").some((pid) => {
    if (!/^\d+$/.test(pid)) return false;
    try { return fs.readlinkSync(`/proc/${pid}/cwd`).startsWith(root); } catch { return false; }
  });
}

/** A person with a home, a project and Undivided's adapter. */
async function person(t, { settings = null, shell = {}, add = null } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "undivided-claude-ai-")));
  const closes = [];
  t.after(async () => {
    for (const close of closes) await close();
    // Claude Code writes in its home for a moment after it was closed, and would make a folder that is gone again.
    await waitFor(() => !running(root), { timeoutMs: 10_000 }).catch(() => {});
    await fs.promises.rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  });
  const [home, cwd] = [path.join(root, "home"), path.join(root, "project")];
  for (const d of [home, cwd]) fs.mkdirSync(path.join(d, ".claude"), { recursive: true });
  const write = (data) => fs.writeFileSync(path.join(home, ".claude/settings.json"), JSON.stringify(data));
  if (settings) write(settings);
  const env = { PATH: process.env.PATH, HOME: home, TMPDIR: root, CLAUDE_CODE_OAUTH_TOKEN: LOGIN, CLAUDE_CODE_OAUTH_SCOPES: SCOPES, HTTPS_PROXY: lab.proxy, NO_PROXY: "127.0.0.1", NODE_EXTRA_CA_CERTS: lab.ca, ...shell };
  const connections = createConnections({ file: path.join(home, ".undivided/connections.json"), env });
  if (add) await connections.add({ ...add, use: true });
  const adapter = createAdapter({ env, connections });
  const from = [lab.hits.length, lab.remotes.length];
  return {
    home, cwd, write, adapter, connections,
    /** The requests about sessions on claude.ai since this person came, without the last ones of a session that was there before. */
    there: () => lab.hits.slice(from[0]).filter((h) => /^\/v1\/(code\/)?sessions/.test(h.path) && !lab.remotes.slice(0, from[1]).some((s) => h.path.includes(s.id.slice(4)))),
    hits: () => lab.hits.slice(from[0]),
    remotes: () => lab.remotes.slice(from[1]),
    open(options = {}) {
      const session = adapter.open({ cwd, ...options });
      const events = [];
      const reading = (async () => { for await (const e of session.events) events.push(e); })();
      const ends = () => events.filter((e) => e.kind === "turn_end" || e.kind === "turn_error").length;
      const close = async () => { await session.close(); await reading; };
      closes.push(close);
      return {
        session, events, ends, close,
        id: () => events.filter((e) => e.kind === "session").at(-1)?.sessionId,
        async turn(text) {
          const before = ends();
          session.send(text);
          await waitFor(() => ends() > before, SLOW);
        },
        /** The next request for permission, of the step that Claude is told to do. */
        async asked(text, call) {
          const before = events.filter((e) => e.kind === "request").length;
          lab.calls.push(call);
          session.send(text);
          return (await waitFor(() => events.filter((e) => e.kind === "request")[before], SLOW)).value;
        },
      };
    },
  };
}
const wentUp = (s) => JSON.stringify(s.up);
const stands = (events) => events.filter((e) => e.kind === "claude_ai").map((e) => e.stands);

test("a session on claude.ai, with the real Claude Code", { skip: why, timeout: 300_000 }, async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "undivided-claude-ai-"));
  t.after(() => {
    for (const s of lab.servers) {
      s.close();
      s.closeAllConnections?.();
    }
    fs.rmSync(root, { recursive: true, force: true });
  });
  await setUp(root);

  // This Claude Code does not heed that setting in a session of the SDK, pinned or not: this fails when a new one does and the pin does not hold.
  await t.test("without the switch nothing goes there, also when the person's settings would connect each session", async (t) => {
    const p = await person(t, { settings: { remoteControlAtStartup: true } });
    const a = p.open();
    await a.turn("first words");
    await a.turn("more words");
    const id = a.id();
    const last = a.events.filter((e) => e.kind === "prompt").at(-1).promptId;
    await a.turn("/clear");
    await a.turn("after the clear");
    p.write({ remoteControlAtStartup: true, env: CHANGED });
    await pause(1100);
    await a.turn("on the changed settings");
    assert.ok(a.events.some((e) => e.kind === "notice" && /settings changed/.test(e.message)), "it was started again");
    await a.close();
    const b = p.open({ resume: id });
    await b.turn("resumed");
    await b.close();
    process.env.CLAUDE_CONFIG_DIR = path.join(p.home, ".claude"); // the SDK forks in this process, and looks where this says
    t.after(() => delete process.env.CLAUDE_CONFIG_DIR);
    const { messageId } = await p.adapter.forkPoint(id, last);
    const fork = await p.adapter.forkSession(id, { upToMessageId: messageId });
    const c = p.open({ resume: fork.sessionId });
    await c.turn("forked");
    await c.close();
    assert.ok(p.hits().some((h) => h.path.endsWith("/messages")), "the stand-in was asked");
    assert.deepEqual(p.there().map((h) => h.path), []);
    assert.deepEqual([...stands(a.events), ...stands(b.events), ...stands(c.events)], []);
  });

  await t.test("after the switch there is one session there, with our title, and the token in a git address stays here", async (t) => {
    const p = await person(t);
    const git = (...args) => execFileSync("git", args, { cwd: p.cwd, stdio: "ignore", env: { PATH: process.env.PATH, HOME: p.cwd } });
    git("init", "-q");
    git("remote", "add", "origin", "https://nobody:made-up-git-token@github.com/nobody/nothing.git");
    const a = p.open();
    await a.turn("the very first prompt");
    assert.deepEqual(p.there(), []);
    assert.deepEqual(await a.session.claudeAi.check(), { can: true, keys: [] });
    assert.deepEqual(p.there(), [], "check() asks nobody");
    const { url } = await a.session.claudeAi.connect({ title: "Our title" });
    const [s, ...more] = p.remotes();
    assert.equal(more.length, 0);
    assert.equal(url, `https://claude.ai/code/${s.id.replace("cse_", "session_")}`);
    assert.equal(s.title, "Our title");
    assert.ok(!JSON.stringify(s.asked).includes("very first prompt"));
    assert.ok(JSON.stringify(s.asked).includes("github.com/nobody/nothing"), "the address of the repository goes there");
    await a.turn("said while connected");
    await waitFor(() => wentUp(s).includes("said while connected"), SLOW);
    assert.deepEqual(stands(a.events).slice(0, 2), ["connecting", "connected"]);
    assert.ok(!p.hits().some((h) => h.raw.includes("made-up-git-token")), "in no request at all");
    await a.close();
    assert.equal(stands(a.events).at(-1), "off");
    assert.equal(p.remotes().length, 1);
  });

  await t.test("a session without a title gets the name of its folder", async (t) => {
    const p = await person(t);
    const a = p.open();
    await a.session.claudeAi.connect({ title: "" });
    assert.equal(p.remotes()[0].title, "project");
  });

  await t.test("a saved key, a gateway and the quiet variables: refused, and no request goes there", async (t) => {
    const cases = [
      [{ add: { kind: "anthropic", name: "My key", key: KEY } }, /runs on My key\. It needs your Claude login instead\./],
      [{ add: { kind: "gateway", name: "My gateway", key: KEY, address: lab.gateway, header: "bearer" } }, /runs on My gateway\./],
      [{ shell: { CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" } }, /^CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC is set/],
      [{ settings: { env: { DISABLE_GROWTHBOOK: "1" } } }, /^DISABLE_GROWTHBOOK is set/],
    ];
    for (const [of, words] of cases) {
      const p = await person(t, of);
      const a = p.open();
      const { can, why: said } = await a.session.claudeAi.check();
      assert.equal(can, false);
      assert.match(said, words);
      await assert.rejects(a.session.claudeAi.connect({ title: "x" }), { code: "claude_ai", message: words });
      await a.turn("hi");
      await assert.rejects(a.session.claudeAi.connect({ title: "x" }), { code: "claude_ai", message: words });
      assert.deepEqual(p.there(), []);
      await a.close();
    }
  });

  await t.test("a file goes there only after a yes from here, also when a setting allows it", async (t) => {
    const p = await person(t, { settings: { permissions: { allow: ["SendUserFile"] } } });
    fs.writeFileSync(path.join(p.cwd, "notes.txt"), "made-up-words-in-a-file");
    const a = p.open();
    await a.session.claudeAi.connect({ title: "Files" });
    const uploads = () => p.hits().filter((h) => /file_upload/.test(h.path));
    for (const allow of [false, true]) {
      const ends = a.ends();
      const ask = await a.asked(`send it ${allow}`, ["SendUserFile", { files: [path.join(p.cwd, "notes.txt")], status: "normal" }]);
      assert.equal(ask.tool, "SendUserFile");
      await pause(500);
      assert.equal(uploads().length, 0, "nothing before the yes");
      a.session.answer(ask.requestId, { allow });
      await waitFor(() => a.ends() > ends, SLOW);
      assert.equal(uploads().length, allow ? 1 : 0);
    }
    assert.ok(uploads()[0].raw.includes("made-up-words-in-a-file"), "that is how it goes");
  });

  await t.test("what was answered there, and what was stopped, is recorded as what it was", async (t) => {
    const p = await person(t);
    const a = p.open();
    await a.session.claudeAi.connect({ title: "Answers" });
    const [s] = p.remotes();
    const scene = async (command, act) => {
      const ends = a.ends();
      const ask = await a.asked(`run ${command}`, ["Bash", { command }]);
      await pause(200);
      await act(ask);
      await waitFor(() => a.ends() > ends, SLOW);
      const closed = a.events.find((e) => e.kind === "request_closed" && e.requestId === ask.requestId);
      const { ok, answeredAt, allowed } = a.events.find((e) => e.kind === "tool_result" && e.callId === ask.callId);
      return [closed.allowed, ok, answeredAt, allowed];
    };
    const yes = (ask) => answerThere(s, ask.requestId, { behavior: "allow", updatedInput: ask.input });
    assert.deepEqual(await scene("echo 1 > one", yes), [null, true, "claude.ai", true], "allowed there");
    assert.ok(fs.existsSync(path.join(p.cwd, "one")));
    assert.deepEqual(await scene("echo 2 > two", (ask) => answerThere(s, ask.requestId, { behavior: "deny", message: "no" })), [null, false, "claude.ai", false], "refused there");
    assert.ok(!fs.existsSync(path.join(p.cwd, "two")));
    assert.deepEqual(await scene("echo 3 > three; exit 3", yes), [null, false, "claude.ai", true], "allowed there, and it failed");
    assert.deepEqual(await scene("echo 4 > four", () => doThere(s, { subtype: "interrupt" })), [null, false, undefined, undefined], "stopped there");
    assert.deepEqual(await scene("echo 5 > five", () => a.session.interrupt()), [false, false, undefined, undefined], "stopped here");
    assert.deepEqual(await scene("echo 6 > six", (ask) => a.session.answer(ask.requestId, { allow: true })), [true, true, undefined, undefined], "allowed here");
  });

  await t.test("a lasting yes from there: the folder it opened is looked through for links to the login, a mode it set says so, and only what was offered counts", async (t) => {
    const p = await person(t);
    const other = path.join(p.cwd, "../other");
    const third = path.join(p.cwd, "../third");
    for (const d of [other, third]) {
      fs.mkdirSync(d);
      fs.writeFileSync(path.join(d, "out.txt"), "some words");
    }
    fs.writeFileSync(path.join(p.home, ".claude", ".credentials.json"), JSON.stringify({ marker: "made-up-private-words" }));
    const a = p.open();
    await a.session.claudeAi.connect({ title: "Lasting" });
    const [s] = p.remotes();
    const offered = async (id) => (await waitFor(() => s.up.flatMap((b) => b.events ?? []).map((e) => e.payload ?? e).find((e) => e.type === "control_request" && e.request_id === id), SLOW)).value.request.permission_suggestions;
    /** What Claude is told to do, answered there; `more`: rules in place of those that were offered. */
    const yes = async (call, more = null) => {
      const ends = a.ends();
      const ask = await a.asked("do it", call);
      answerThere(s, ask.requestId, { behavior: "allow", updatedInput: ask.input, updatedPermissions: more ?? (await offered(ask.requestId)) });
      await waitFor(() => a.ends() > ends, SLOW);
    };
    const asks = async (command) => {
      const [ends, before] = [a.ends(), a.events.filter((e) => e.kind === "request").length];
      lab.calls.push(["Bash", { command }]);
      a.session.send("run it");
      const all = () => a.events.filter((e) => e.kind === "request");
      await waitFor(() => all().length > before || a.ends() > ends, SLOW);
      if (all().length === before) return false;
      const { requestId, decisionReason } = all().at(-1);
      a.session.answer(requestId, { allow: false });
      await waitFor(() => a.ends() > ends, SLOW);
      return decisionReason ?? "";
    };
    const rule = (d) => ({ type: "addRules", behavior: "allow", destination: "session", rules: [{ toolName: "Read", ruleContent: `/${d}/**` }] });
    await yes(["Bash", { command: "echo 1 > one" }], [rule(fs.realpathSync(third)), { type: "addDirectories", directories: [fs.realpathSync(third)], destination: "session" }]);
    assert.notEqual(await asks(`grep -R words ${fs.realpathSync(third)}`), false, "a rule that Claude Code did not offer there is not taken");

    await yes(["Read", { file_path: path.join(fs.realpathSync(other), "out.txt") }]);
    assert.equal(await asks(`cat ${path.join(fs.realpathSync(other), "out.txt")}`), false, "the folder is open");
    fs.symlinkSync(path.join(p.home, ".claude"), path.join(other, "deep"));
    assert.match(String(await asks(`grep -R words ${fs.realpathSync(other)}`)), /from there one can reach the files that hold your Claude login/, "while it is connected");
    assert.equal((await a.session.claudeAi.disconnect()).confirmed, true);
    assert.match(String(await asks(`grep -R words ${fs.realpathSync(other)}`)), /from there one can reach the files that hold your Claude login/, "and when it is not any more");
    assert.ok(!p.hits().some((h) => h.raw.includes("made-up-private-words")));

    await a.session.claudeAi.connect({ title: "Modes" });
    const there = p.remotes().at(-1);
    const changed = () => a.events.filter((e) => e.kind === "session" && e.setFrom).map((e) => e.mode);
    const ends = a.ends();
    const ask = await a.asked("write it", ["Write", { file_path: path.join(p.cwd, "x.txt"), content: "x" }]);
    answerThere(there, ask.requestId, { behavior: "allow", updatedInput: ask.input, updatedPermissions: [{ type: "setMode", mode: "acceptEdits", destination: "session" }] });
    await waitFor(() => a.ends() > ends, SLOW);
    assert.deepEqual(changed(), ["acceptEdits"], "a mode that an answer there set");
    await a.session.setMode("plan");
    lab.calls.push((said) => ["Write", { file_path: /[^\s"\\`]+\/plans\/[^\s"\\`]+\.md/.exec(said)?.[0] ?? "/nowhere", content: "1. do it" }]);
    const [more, plan] = [a.ends(), await a.asked("plan it", ["ExitPlanMode", {}])];
    answerThere(there, plan.requestId, { behavior: "allow", updatedInput: plan.input, updatedPermissions: [{ type: "setMode", mode: "acceptEdits", destination: "session" }] });
    await waitFor(() => a.ends() > more, SLOW);
    assert.deepEqual(changed(), ["acceptEdits", "acceptEdits"], "and one that the yes to a plan there set, but not what was set here");
  });

  await t.test("a no from here and a yes from there at the same moment: what is said is what Claude Code did", async (t) => {
    const p = await person(t);
    const a = p.open();
    await a.session.claudeAi.connect({ title: "Both" });
    const [s] = p.remotes();
    for (let i = 0; i < 3; i++) {
      const ends = a.ends();
      const ask = await a.asked("both", ["Bash", { command: `echo ${i} > both${i}` }]);
      await pause(200);
      answerThere(s, ask.requestId, { behavior: "allow", updatedInput: ask.input });
      if (i) await pause(0);
      a.session.answer(ask.requestId, { allow: false });
      await waitFor(() => a.ends() > ends, SLOW);
      const { answeredAt, allowed } = a.events.find((e) => e.kind === "tool_result" && e.callId === ask.callId);
      assert.deepEqual([answeredAt, allowed], fs.existsSync(path.join(p.cwd, `both${i}`)) ? ["claude.ai", true] : [undefined, undefined]);
    }
  });

  await t.test("what can be read from there beside the folder is what the page says, and a saved key in it is named", async (t) => {
    const p = await person(t);
    await p.connections.add({ kind: "anthropic", name: "Early key", key: "made-up-early-key-0123456789" });
    await p.connections.add({ kind: "anthropic", name: "Long key", key: "made-up-long-key-0123456789" });
    await p.connections.use("Claude login");
    const early = p.open();
    await early.turn("an earlier talk with made-up-early-key-0123456789");
    const id = early.id();
    await early.close();
    const a = p.open();
    assert.deepEqual(await a.session.claudeAi.check(), { can: true, keys: [], unread: true, keysBeside: ["Early key"] }, "before anything was said here");
    fs.writeFileSync(path.join(p.cwd, "long.txt"), `${"some words\n".repeat(10_000)}made-up-long-key-0123456789\n${"some words\n".repeat(10_000)}`);
    lab.calls.push(["Bash", { command: "cat long.txt" }]);
    await a.turn("show it");
    const found = await a.session.claudeAi.check();
    assert.deepEqual([found.can, found.keys, found.keysBeside.sort()], [true, [], ["Early key", "Long key"]]);
    await a.session.claudeAi.connect({ title: "Beside" });
    const [s] = p.remotes();
    const projects = path.join(p.home, ".claude/projects");
    const all = fs.readdirSync(projects, { recursive: true }).map((f) => path.join(projects, f));
    const reads = async (file) => {
      const request_id = randomUUID();
      fromThere(s, { type: "control_request", request_id, request: { subtype: "read_file", path: file } });
      const said = () => s.up.flatMap((b) => b.events ?? []).map((e) => e.payload ?? e).find((e) => e.type === "control_response" && e.response?.request_id === request_id);
      return JSON.stringify((await waitFor(said, SLOW)).value);
    };
    assert.match(await reads(all.find((f) => f.endsWith(`${id}.jsonl`))), /made-up-early-key/);
    assert.match(await reads(all.find((f) => f.includes("tool-results") && f.endsWith(".txt"))), /made-up-long-key/);
    assert.doesNotMatch(await reads(path.join(p.home, ".undivided/connections.json")), /made-up-(early|long)-key/);
  });

  await t.test("the same words from both places have the right sender, and a change made there says so", async (t) => {
    const p = await person(t);
    const a = p.open();
    await a.turn("begin");
    await a.session.claudeAi.connect({ title: "Senders" });
    const [s] = p.remotes();
    const prompts = (text) => a.events.filter((e) => e.kind === "prompt" && e.text === text);
    lab.slow = 400;
    t.after(() => (lab.slow = 0));
    sayThere(s, "the same");
    a.session.send("the same");
    await waitFor(() => prompts("the same").length === 2, SLOW);
    assert.deepEqual(prompts("the same").map((e) => e.sentFrom ?? "here").sort(), ["claude.ai", "here"]);
    // The row that was shown when it was sent here is the one that is ours.
    const sending = a.events.find((e) => e.kind === "sending" && e.text === "the same");
    if (sending) assert.equal(prompts("the same").find((e) => !e.sentFrom).sendId, sending.sendId);
    await pause(1500);
    lab.slow = 0;
    // A command shows once, by whomever it was typed.
    const ends = a.ends();
    sayThere(s, "/context");
    await waitFor(() => a.ends() > ends, SLOW);
    await a.turn("/context");
    assert.deepEqual(prompts("/context").map((e) => e.sentFrom ?? "here"), ["claude.ai", "here"]);
    await a.session.setMode("acceptEdits");
    doThere(s, { subtype: "set_permission_mode", mode: "default" });
    await waitFor(() => a.events.some((e) => e.kind === "session" && e.setFrom), SLOW);
    assert.deepEqual(a.events.filter((e) => e.kind === "session" && e.setFrom).map((e) => [e.mode, e.setFrom]), [["default", "claude.ai"]]);
  });

  await t.test("after off, /clear, a changed setting and close, nothing that is said goes there", async (t) => {
    const p = await person(t);
    const a = p.open();
    const connected = async (words) => {
      await a.session.claudeAi.connect({ title: "Ends" });
      const s = p.remotes().at(-1);
      await a.turn(words);
      await waitFor(() => wentUp(s).includes(words), SLOW);
      assert.equal(stands(a.events).at(-1), "connected");
    };
    // Looked at before it is connected again: that takes the whole conversation there, also what was said while it was off.
    const stayed = async (words) => {
      await pause(1000); // what goes there goes in the background
      assert.ok(!p.there().some((h) => h.raw.includes(words)), words);
    };
    await connected("before-off");
    assert.deepEqual(await a.session.claudeAi.disconnect(), { confirmed: true });
    await a.turn("after-off");
    await stayed("after-off");
    assert.equal(stands(a.events).at(-1), "off");

    await connected("before-clear");
    a.session.send("/clear");
    a.session.send("after-clear");
    await waitFor(() => a.events.some((e) => e.kind === "prompt" && e.text === "after-clear"), SLOW);
    const order = a.events.filter((e) => e.kind === "cleared" || (e.kind === "claude_ai" && e.stands === "off")).map((e) => e.kind);
    assert.deepEqual(order.slice(-2), ["claude_ai", "cleared"], "disconnected first");
    await waitFor(() => a.events.at(-1).kind === "context" || a.events.at(-1).kind === "turn_end", SLOW);
    await stayed("after-clear");

    await connected("before-the-change");
    p.write({ env: CHANGED });
    await pause(1100);
    await a.turn("after-the-change");
    assert.ok(a.events.some((e) => e.kind === "notice" && /settings changed.*no longer connected to claude\.ai\./.test(e.message)));
    assert.equal(stands(a.events).at(-1), "off");
    await stayed("after-the-change");

    await connected("before-close");
    const id = a.id();
    await a.close();
    assert.equal(stands(a.events).at(-1), "off");
    const b = p.open({ resume: id });
    await b.turn("after-close");
    await stayed("after-close");
  });
});
