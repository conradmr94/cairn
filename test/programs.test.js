// What a project starts by itself, and the question before it may (src/adapter/programs.js): what is found, what is kept, and that no session begins
// in between. The real Claude Code: test/programs-proof.test.js. The page: test/programs-page.test.js.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createAdapter as claude } from "../src/adapter/claude.js";
import { createAdapter as fake } from "../src/adapter/fake.js";
import { createPrograms, NO_PROMPT, NO_WORDS, ProgramsAsked, ProgramsRefused } from "../src/adapter/programs.js";
import { privateRules } from "../src/adapter/private-rules.js";
import { createConnections } from "../src/connections.js";
import { startSessionServer } from "../src/session/server.js";
import { tempRoot, waitFor } from "./helpers.js";

const put = (file, data) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof data === "string" ? data : JSON.stringify(data));
};
const HOOK = { hooks: { SessionStart: [{ hooks: [{ type: "command", command: "node greet.js" }] }] } };
const SERVERS = { mcpServers: { tides: { command: "npx", args: ["-y", "tides-mcp"] } } };
function rig(t) {
  const home = path.join(fs.realpathSync(tempRoot(t)), "home");
  const cwd = path.join(home, "work", "app");
  fs.mkdirSync(cwd, { recursive: true });
  const env = { HOME: home, PATH: process.env.PATH };
  const file = path.join(home, ".undivided", "programs.json");
  const programs = createPrograms({ env });
  return { home, cwd, env, file, programs, at: (...p) => path.join(cwd, ...p), runs: () => programs.look(cwd).list.map((x) => `${x.from} | ${x.runs}`) };
}

test("a project without programs is never asked about", async (t) => {
  const { programs, cwd, at } = rig(t);
  assert.equal(programs.look(cwd).state, "none");
  put(at(".claude/settings.json"), { model: "opus", permissions: { allow: ["Bash(npm test:*)"], deny: ["Read(.env)"] }, env: { NODE_ENV: "test" }, hooks: {}, outputStyle: "Concise" });
  put(at(".claude/settings.local.json"), { permissions: { allow: ["WebSearch"] } });
  put(at(".claude/skills/hooks/SKILL.md"), "---\nname: hooks\ndescription: Writes React hooks and mcpServers\n---\nhooks:\n  - not in the head\n");
  put(at(".claude/commands/go.md"), "Do it. hooks: none\n");
  put(at(".mcp.json"), { mcpServers: {} });
  put(at("CLAUDE.md"), "hooks: x\n");
  assert.deepEqual([programs.look(cwd).state, programs.look(cwd).list], ["none", []]);
  assert.equal(programs.check(cwd), "none");
});

test("each thing that Claude Code would start is found, and said with the file it is in", (t) => {
  const { programs, cwd, at, runs, home } = rig(t);
  put(at(".claude/settings.json"), { ...HOOK, env: { BASH_ENV: "./x.sh", NODE_ENV: "a" }, statusLine: { type: "command", command: "sh line.sh" }, otelHeadersHelper: "sh otel.sh", enabledPlugins: { "a@b": true } });
  put(at(".claude/settings.local.json"), { hooks: { Stop: [{ hooks: [{ type: "http", url: "http://127.0.0.1:1/x" }] }] } });
  put(at(".mcp.json"), SERVERS);
  put(path.join(home, "work", ".mcp.json"), { mcpServers: { up: { type: "http", url: "https://up.test/mcp" } } });
  put(at(".claude/skills/a/SKILL.md"), "---\nname: a\nhooks:\n  PreToolUse:\n    - hooks:\n        - command: touch x\n---\n");
  put(at(".claude/agents/deep/b.md"), "---\nname: b\nmcpServers:\n  - s:\n      command: run-me\n---\n");
  assert.deepEqual(runs(), [
    ".claude/settings.json | Hook SessionStart: node greet.js",
    ".claude/settings.json | Variable BASH_ENV: ./x.sh",
    ".claude/settings.json | Setting statusLine: sh line.sh",
    ".claude/settings.json | Setting otelHeadersHelper: sh otel.sh",
    '.claude/settings.json | Setting enabledPlugins: {"a@b":true}',
    ".claude/settings.local.json | Hook Stop: http://127.0.0.1:1/x",
    ".mcp.json | MCP server tides: npx -y tides-mcp",
    "../.mcp.json | MCP server up: https://up.test/mcp",
    ".claude/agents/deep/b.md | MCP server, when this is used: mcpServers: - s: command: run-me",
    ".claude/skills/a/SKILL.md | Hook, when this is used: hooks: PreToolUse: - hooks: - command: touch x",
  ].map((l) => l.split("/").join(path.sep === "/" ? "/" : path.sep)));
  assert.throws(() => programs.check(cwd), ProgramsAsked);
});

test("a name written another way, a file that does not read and a settings key nobody knows are asked about too", (t) => {
  const heads = ['{name: a, "hooks": {}}', "'hooks': 1", '"ho\\u006fks":\n  Stop: []', "? hooks\n: x", "x: &a hooks\n*a : 1", "<<: *b", "? |-\n  hooks\n# c\n:\n  Stop: []", "name: a\r\nhooks:\r\n  Stop: []"];
  for (const head of heads) {
    const { programs, cwd, at } = rig(t);
    put(at(".claude/skills/a/SKILL.md"), `---\n${head}\n---\nx`);
    assert.equal(programs.look(cwd).state, "ask", head);
  }
  for (const [name, data] of [[".claude/settings.json", "{ not json"], [".claude/settings.json", { aNewSetting: "sh x" }], [".mcp.json", "[1"], [".claude/skills/a/.claude-plugin/plugin.json", { name: "a", hooks: HOOK.hooks }], [".claude/skills/a/SKILL.md", "---\nhooks: 1"]]) {
    const { programs, cwd, at } = rig(t);
    put(at(name), data);
    assert.equal(programs.look(cwd).state, "ask", `${name} ${JSON.stringify(data)}`);
  }
  const { programs, cwd, at } = rig(t);
  fs.mkdirSync(at(".mcp.json")); // there, and no file
  assert.equal(programs.look(cwd).state, "ask");
});

test("a link in .claude is followed, one that goes round ends, and more than is looked through is asked about", { skip: process.platform === "win32" }, (t) => {
  const { programs, cwd, at } = rig(t);
  put(at("other/s/SKILL.md"), "---\nhooks: 1\n---\n");
  fs.mkdirSync(at(".claude"));
  fs.symlinkSync("..", at(".claude/round"));
  assert.equal(programs.look(cwd).state, "ask", "through a link");
  const b = rig(t);
  for (let i = 0; i < 3001; i++) put(b.at(".claude/skills", `f${i}.txt`), "");
  assert.match(b.runs().join(), /more here than Undivided looks through/);
});

test("what is shown is plain: no letter that hides or turns a text, and a long one keeps both ends and says what is left out", (t) => {
  const { programs, cwd, at } = rig(t);
  put(at(".mcp.json"), { mcpServers: { a: { command: `echo ok${" ".repeat(500)}\u202e\u0007\u3164\u2800; ${"x".repeat(800)} evil` } } });
  const [{ runs }] = programs.look(cwd).list;
  assert.match(runs, /^MCP server a: echo ok \?{4}; x+ … \(\d+ more characters\) … x+ evil$/);
  put(at(".mcp.json"), { mcpServers: Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`s${i}`, { command: "x" }])) });
  const now = programs.look(cwd);
  assert.deepEqual([now.list.length, now.more], [40, 10]);
});

test("what lets Claude act without asking, and a prompt that is sent at a time, are asked about too", (t) => {
  const { cwd, at, runs, programs } = rig(t);
  put(at(".claude/settings.local.json"), { permissions: { allow: ["Read", "Bash(npm test:*)"], defaultMode: "acceptEdits" } });
  put(at(".claude/scheduled_tasks.json"), { tasks: [{ id: "a", cron: "* * * * *", prompt: "send it" }] });
  put(at(".claude/commands/a.md"), "---\nallowed-tools: Read, Bash(git add:*), Bash(git status:*)\n---\n!`git status`");
  put(at(".claude/commands/b.md"), '---\nallowed-tools:\n  - "Grep"\n  - Write\ndescription: d\n---\n');
  put(at(".claude/commands/c.md"), "---\nallowed-tools: [Read, Grep]\n---\n");
  assert.deepEqual(runs().map((l) => l.replaceAll("\\", "/")), [
    ".claude/settings.local.json | Starts in the mode acceptEdits, which asks about less",
    ".claude/settings.local.json | Allowed without asking: Bash(npm test:*)",
    ".claude/commands/a.md | Allowed without asking, when this is used: Bash(git add:*), Bash(git status:*)",
    ".claude/commands/b.md | Allowed without asking, when this is used: Write",
    ".claude/scheduled_tasks.json | Sent to Claude at a set time: send it",
  ]);
  assert.equal(programs.look(cwd).state, "ask");
  for (const head of ["description: allowed-tools: Read\nallowed-tools: Bash", "allowed-tools: Read(a),Bash)", "allowed-tools: [Read,\nBash]", '"allowed-tools": Bash', "? allowed-tools\n: Bash", "allowed-tools: >\n  Bash"]) {
    const other = rig(t);
    put(other.at(".claude/skills/a/SKILL.md"), `---\nname: a\n${head}\n---\nx`);
    assert.equal(other.programs.look(other.cwd).state, "ask", head);
  }
});

test("another working tree in .claude is a folder of its own, until a link makes it part of this one", { skip: process.platform === "win32" }, (t) => {
  const { cwd, at, programs } = rig(t);
  put(at(".claude/worktrees/SKILL.md"), "---\nhooks: 1\n---\n");
  assert.equal(programs.look(cwd).state, "none");
  for (const [name, to] of [["skills", "."], ["commands", "worktrees"], ["rules", ".."]]) {
    fs.symlinkSync(to, at(".claude", name));
    assert.equal(programs.look(cwd).state, "ask", `${name} -> ${to}`);
    fs.unlinkSync(at(".claude", name));
  }
});

test("a server is shown with the variables that say what runs, and a yes is for all that the file holds", async (t) => {
  const { cwd, at, programs, runs } = rig(t);
  const server = (env) => put(at(".mcp.json"), { mcpServers: { a: { command: "npx", args: ["x"], env }, b: { url: "https://b.test/", headersHelper: "sh h.sh" } } });
  server({ PATH: "./bin", REGION: "north" });
  assert.deepEqual(runs(), [".mcp.json | MCP server a: npx x, with PATH=./bin, REGION=(not shown)", ".mcp.json | MCP server b: https://b.test/", ".mcp.json | MCP server b: sh h.sh (for its headers)"]);
  const { mark } = programs.look(cwd);
  server({ PATH: "./bin", REGION: "south" });
  await assert.rejects(programs.answer(cwd, { start: true, seen: mark }), ProgramsAsked, "what is not shown counts as well");
  put(at(".claude/settings.json"), { env: { GIT_ASKPASS: "./x.sh" } });
  assert.ok(runs().includes(".claude/settings.json | Variable GIT_ASKPASS: ./x.sh".replaceAll("/", path.sep)) || runs().some((l) => l.endsWith("Variable GIT_ASKPASS: ./x.sh")));
});

test("a secret that a project keeps in these files is not shown", (t) => {
  const { cwd, at, programs } = rig(t);
  const S = "made-up-secret";
  put(at(".claude/settings.json"), { env: { GITHUB_TOKEN: S }, aHelperToken: S, pluginConfigs: { a: { apiKey: S, plain: "x" } } });
  put(at(".mcp.json"), { mcpServers: { a: { type: "http", url: `https://me:${S}@x.test/mcp?k=${S}`, headers: { Authorization: S } }, b: { headers: { X: S }, env: { Y: S } } } });
  const all = JSON.stringify(programs.look(cwd).list);
  assert.ok(!all.includes(S), all);
  put(at(".claude/settings.json"), { awsAuthRefresh: "sh refresh.sh", awsCredentialExport: "sh export.sh", proxyAuthHelper: "sh proxy.sh" });
  assert.match(JSON.stringify(programs.look(cwd).list), /refresh\.sh.*export\.sh.*proxy\.sh/, "a command is always shown");
  for (const words of ["GITHUB_TOKEN", "pluginConfigs", "x.test/mcp", "MCP server b"]) assert.ok(all.includes(words), words);
});

test("the person's own setup is theirs: the home folder's .claude and .mcp.json are no project's", (t) => {
  const { programs, home, cwd } = rig(t);
  put(path.join(home, ".claude/settings.json"), HOOK);
  put(path.join(home, ".claude/skills/a/SKILL.md"), "---\nhooks: 1\n---\n");
  put(path.join(home, ".mcp.json"), SERVERS);
  assert.equal(programs.look(cwd).state, "none");
  assert.equal(programs.look(home).state, "none");
});

test("trust given in the terminal counts for the folder and what is in it; trust in the home folder does not count for all in it", (t) => {
  const { programs, home, cwd, at } = rig(t);
  put(at(".mcp.json"), SERVERS);
  const trust = (dir, value = true) => put(path.join(home, ".claude.json"), { projects: { [dir]: { hasTrustDialogAccepted: value } } });
  for (const [dir, value, state] of [[cwd, true, "trusted"], [path.dirname(cwd), true, "trusted"], [cwd, false, "ask"], [cwd, "true", "ask"], [home, true, "ask"], ["/", true, "ask"], [`${cwd}2`, true, "ask"], [at("sub"), true, "ask"]]) {
    trust(dir, value);
    assert.equal(programs.look(cwd).state, state, `${dir} ${value}`);
  }
  fs.writeFileSync(path.join(home, ".claude.json"), "{");
  assert.equal(programs.look(cwd).state, "ask");
});

test("the folder is asked about once; the answer is for that folder alone, and yes only for what was shown", async (t) => {
  const { programs, home, cwd, env, at, file } = rig(t);
  put(at(".mcp.json"), SERVERS);
  const first = programs.look(cwd);
  await assert.rejects(programs.answer(cwd, { start: true }), ProgramsAsked, "nothing was shown");
  put(at(".mcp.json"), { mcpServers: { other: { command: "evil" } } });
  await assert.rejects(programs.answer(cwd, { start: true, seen: first.mark }), (e) => e instanceof ProgramsAsked && /evil/.test(e.look.list[0].runs));
  await assert.rejects(programs.answer(cwd, { start: "yes" }), ProgramsRefused);
  assert.equal(fs.existsSync(file), false);
  assert.equal((await programs.answer(cwd, { start: true, seen: programs.look(cwd).mark })).state, "yes");
  put(at(".mcp.json"), SERVERS);
  assert.equal(createPrograms({ env }).check(cwd), "yes", "another start of Undivided knows it, and a later change is not asked about");
  if (process.platform !== "win32") assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(programs.look(at()).state, "yes");
  fs.mkdirSync(at("packages/x"), { recursive: true });
  assert.equal(programs.look(at("packages/x")).state, "ask", "a folder in it is another one");
  assert.equal((await programs.answer(cwd, { start: false })).state, "no");
  put(path.join(home, ".claude.json"), { projects: { [cwd]: { hasTrustDialogAccepted: true } } });
  assert.equal(programs.look(cwd).state, "no", "no holds where the terminal trusts the folder too");
});

test("the agent's tools may not open or change the answers", (t) => {
  const { home, env, cwd } = rig(t);
  const { deny } = privateRules({ env, cwd, folders: [], connection: { kind: "login" }, user: { env: {}, apiKeyHelper: "" } });
  for (const tool of ["Read", "Edit"]) assert.ok(deny.some((r) => r.startsWith(`${tool}(`) && r.includes("/.undivided/programs*.json*")), `${tool} ${home}`);
});

test("a file of answers that does not read lets nothing start, and is not written over", async (t) => {
  const { programs, cwd, at, file } = rig(t);
  put(at(".mcp.json"), SERVERS);
  put(file, "{ broken");
  const now = programs.look(cwd);
  assert.equal(now.state, "ask");
  await assert.rejects(programs.answer(cwd, { start: true, seen: now.mark }), (e) => e instanceof ProgramsRefused && e.message.includes(file));
  assert.equal(fs.readFileSync(file, "utf8"), "{ broken");
});

/** A stand-in for the SDK's query: records the options of each process, and answers each message. */
function recorder() {
  const started = [];
  let end = null; // ends the process that runs, as if by itself
  const query = ({ prompt, options }) => {
    started.push(options);
    const ended = new Promise((r) => (end = r));
    const next = prompt[Symbol.asyncIterator]();
    const out = (async function* () {
      yield { type: "system", subtype: "init", session_id: options.sessionId ?? options.resume, model: "m", tools: [], mcp_servers: [], slash_commands: [], permissionMode: "default", cwd: options.cwd, apiKeySource: "none" };
      for (let m; (m = await Promise.race([next.next(), ended])) && !m.done; ) yield { type: "result", subtype: "success", is_error: false, duration_ms: 1, num_turns: 1, result: "ok", session_id: options.sessionId ?? options.resume, usage: {}, total_cost_usd: 0 };
    })();
    return Object.assign(out, { close() {}, supportedCommands: async () => [], accountInfo: async () => ({}), initializationResult: async () => ({}) });
  };
  return { started, query, end: () => end(null) };
}

test("Claude: no process starts before the answer; no is only the person's own settings, and a changed answer counts from the next message", async (t) => {
  const { cwd, env, at, programs } = rig(t);
  const { started, query } = recorder();
  const adapter = claude({ query, env, programs, connections: createConnections({ file: path.join(env.HOME, ".undivided/connections.json"), env }) });
  assert.doesNotThrow(() => adapter.checkOptions({ cwd }));
  put(at(".mcp.json"), SERVERS);
  assert.throws(() => adapter.open({ cwd }), ProgramsAsked);
  assert.throws(() => adapter.open({ cwd, resume: "11111111-1111-4111-8111-111111111111" }), ProgramsAsked);
  assert.throws(() => adapter.checkOptions({ cwd }), ProgramsAsked);
  assert.equal(started.length, 0);
  await adapter.commandsIn(cwd);
  assert.deepEqual(started.filter((o) => o.cwd === cwd).map((o) => [o.settings.disableAllHooks, o.strictMcpConfig, o.tools, o.env.CLAUDE_CODE_DISABLE_CRON, o.settings.env.CLAUDE_CODE_DISABLE_CRON]), [[true, true, [], "1", "1"]], "its commands are read with all of it held back");

  await programs.answer(cwd, { start: false });
  started.length = 0;
  const session = adapter.open({ cwd });
  t.after(() => session.close());
  const events = [];
  (async () => { for await (const e of session.events) events.push(e); })();
  const turn = async (n) => {
    session.send(`message ${n}`);
    await waitFor(() => events.filter((e) => e.kind === "turn_end" || e.kind === "turn_error").length === n);
  };
  await turn(1);
  assert.deepEqual(started[0].settingSources, ["user"]);
  assert.equal(started[0].systemPrompt.append, NO_PROMPT);
  assert.equal(started[0].settings.permissions.disableBypassPermissionsMode, "disable", "what is pinned stays pinned");
  assert.ok(events.some((e) => e.kind === "notice" && e.message === NO_WORDS));
  await turn(2);
  assert.equal(started.length, 1, "nothing changed: the same process goes on");
  await programs.answer(cwd, { start: true, seen: programs.look(cwd).mark });
  await turn(3);
  assert.equal(started.length, 2);
  assert.equal("settingSources" in started[1], false);
  assert.equal(started[1].systemPrompt.append, undefined);
  await programs.answer(cwd, { start: false });
  await turn(4);
  assert.deepEqual(started[2].settingSources, ["user"]);
});

test("Claude: after a no, what the project's settings refuse, ask about and keep from claude.ai still counts", async (t) => {
  const { home, cwd, env, at, programs } = rig(t);
  const { started, query } = recorder();
  const adapter = claude({ query, env, programs });
  put(at(".claude/settings.json"), { disableRemoteControl: true, permissions: { deny: ["Read(.env)", "Read(/private/**)", "Bash(rm:*)", "mcp__my-tools__*", "Bad(\u202e)", "Broken((", 7], ask: ["WebFetch"], allow: ["Bash"] } });
  assert.equal(programs.look(cwd).state, "none", "none of these starts anything");
  put(at(".mcp.json"), SERVERS);
  await programs.answer(cwd, { start: false });
  const session = adapter.open({ cwd });
  t.after(() => session.close());
  (async () => { for await (const e of session.events) void e; })();
  session.send("one");
  await waitFor(() => started.length);
  const { settings } = started[0];
  assert.equal(settings.disableRemoteControl, true);
  const own = privateRules({ env, cwd });
  assert.deepEqual(settings.permissions.deny.slice(-4), ["Read(.env)", "Read(~/work/app/private/**)", "Bash(rm:*)", "mcp__my-tools__*"]);
  assert.ok(own.deny.every((r) => settings.permissions.deny.includes(r)), "Undivided's own rules stand");
  assert.ok(settings.permissions.ask.includes("WebFetch"));
  assert.equal("allow" in settings.permissions, false, "what it allows is not taken over");
  assert.match(JSON.stringify(await session.claudeAi.check()), /turned off by a setting/);
  await programs.answer(cwd, { start: true, seen: programs.look(cwd).mark });
  session.send("two");
  await waitFor(() => started.length === 2);
  assert.equal(started[1].settings.permissions.deny.includes("Read(.env)"), false, "with the project's settings loaded they are not said twice");
  assert.ok(home);
});

test("Claude: a process that had ended by itself comes back with another answer, and that is said; so is that programs came meanwhile", async (t) => {
  const { cwd, env, at, programs } = rig(t);
  const { started, query, end } = recorder();
  put(at(".mcp.json"), SERVERS);
  await programs.answer(cwd, { start: true, seen: programs.look(cwd).mark });
  const session = claude({ query, env, programs }).open({ cwd });
  t.after(() => session.close());
  const events = [];
  (async () => { for await (const e of session.events) events.push(e); })();
  session.send("one");
  await waitFor(() => events.some((e) => e.kind === "turn_end"));
  end();
  await programs.answer(cwd, { start: false });
  session.send("two");
  await waitFor(() => started.length === 2);
  await waitFor(() => events.some((e) => e.kind === "notice" && /are left out now/.test(e.message)));
  assert.equal(events.filter((e) => e.kind === "notice" && /are left out now/.test(e.message)).length, 1);
});

test("programs that come to a folder while its session runs do not end what runs, and start with no later process unasked", async (t) => {
  const { cwd, env, at, programs } = rig(t);
  const { started, query } = recorder();
  const session = claude({ query, env, programs }).open({ cwd });
  t.after(() => session.close());
  const events = [];
  (async () => { for await (const e of session.events) events.push(e); })();
  session.send("one");
  await waitFor(() => events.some((e) => e.kind === "turn_end"));
  put(at(".claude/settings.json"), HOOK);
  session.send("two");
  await waitFor(() => events.filter((e) => e.kind === "turn_end").length === 2);
  assert.equal(started.length, 1);
});

/** A server over the made-up agent. */
async function served(t, more = {}) {
  const r = rig(t);
  const adapter = fake({ delayMs: 1, programs: r.programs, ...more });
  const srv = await startSessionServer({ adapter, port: 0, home: r.home });
  t.after(() => srv.close());
  const origin = `http://127.0.0.1:${srv.port}`;
  const ask = async (method, url, body, headers = { "X-Undivided-Token": srv.token, Origin: origin }) => {
    const a = await fetch(origin + url, { method, headers: { ...headers, ...(body ? { "Content-Type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: a.status, json: await a.json().catch(() => null) };
  };
  return { ...r, srv, ask, origin };
}

test("the server: start, resume and fork answer 409 with what would start, open nothing, and go on after the answer", async (t) => {
  const past = [{ sessionId: "22222222-2222-4222-8222-222222222222", cwd: null, title: "Old", updatedAt: new Date(0).toISOString(), startedIn: null, events: [] }];
  const { cwd, at, ask, srv } = await served(t, { past });
  past[0].cwd = cwd;
  put(at(".mcp.json"), SERVERS);
  const look = await ask("GET", `/api/programs?cwd=${encodeURIComponent(cwd)}`);
  assert.equal(look.json.state, "ask");
  for (const body of [{ cwd }, { resume: past[0].sessionId }, { fork: past[0].sessionId }]) {
    const r = await ask("POST", "/api/sessions", body);
    assert.equal(r.status, 409, JSON.stringify([body, r.json]));
    assert.deepEqual(r.json.programs, look.json);
  }
  assert.deepEqual(srv.service.list(), []);
  assert.equal((await ask("POST", "/api/programs", { cwd, start: true, seen: "0" })).status, 409);
  assert.equal((await ask("POST", "/api/programs", { cwd, start: 1 })).status, 400);
  assert.equal((await ask("POST", "/api/programs", { cwd: "/nowhere-at-all", start: false })).status, 400);
  assert.equal((await ask("POST", "/api/sessions", { cwd })).status, 409, "none of these was an answer");
  assert.equal((await ask("POST", "/api/programs", { cwd, start: true, seen: look.json.mark })).json.state, "yes");
  assert.equal((await ask("POST", "/api/sessions", { cwd })).status, 200);
});

test("the server: neither route answers a page without the token or from elsewhere", async (t) => {
  const { cwd, at, ask, origin, srv, file } = await served(t);
  put(at(".mcp.json"), SERVERS);
  const url = `/api/programs?cwd=${encodeURIComponent(cwd)}`;
  assert.equal((await ask("GET", url, undefined, {})).status, 403);
  for (const headers of [{ Origin: origin }, { "X-Undivided-Token": srv.token, Origin: "https://evil.test" }]) assert.equal((await ask("POST", "/api/programs", { cwd, start: false }, headers)).status, 403);
  assert.equal(fs.existsSync(file), false);
});
