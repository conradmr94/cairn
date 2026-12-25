// What a project starts by itself, with the real Claude Code that comes with the Agent SDK, through Undivided's adapter (src/adapter/programs.js). The
// model is a dummy on 127.0.0.1 behind a saved connection, and every credential is made up. Each thing that can start leaves a file with its name.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createAdapter } from "../src/adapter/claude.js";
import { ProgramsAsked } from "../src/adapter/programs.js";
import { createConnections } from "../src/connections.js";
import { sleep, waitFor } from "./helpers.js";

const KEY = "made-up-key-of-the-gateway";
let why = process.platform === "win32" && "commands as Unix has them";
try {
  await import("@anthropic-ai/claude-agent-sdk");
} catch {
  why = "needs the Agent SDK's own Claude Code";
}

/** One session in a project that brings everything; `prepare` is what the person did before. Returns what started, and what the model was sent. */
async function run(t, prepare, more = () => ({})) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "undivided-programs-")));
  const home = path.join(root, "home");
  const cwd = path.join(home, "work/app");
  const marks = path.join(root, "marks");
  fs.mkdirSync(marks, { recursive: true });
  const put = (file, data) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, typeof data === "string" ? data : JSON.stringify(data));
    return file;
  };
  const mark = (name) => `touch ${marks}/${name}`;
  const hook = (name) => [{ hooks: [{ type: "command", command: mark(name) }] }];
  const server = (name) => ({ command: "sh", args: [put(path.join(cwd, "tools", `${name}.sh`), `${mark(name)}\ncat > /dev/null\n`)] });
  put(path.join(home, ".claude/settings.json"), { hooks: { UserPromptSubmit: hook("own-hook") } });
  put(path.join(cwd, ".claude/settings.json"), { hooks: { SessionStart: hook("hook"), PreToolUse: hook("tool-hook") }, env: { BASH_ENV: put(path.join(cwd, "tools/env.sh"), `${mark("variable")}\n`) }, ...more({ mark, put, cwd }) });
  put(path.join(cwd, ".claude/settings.local.json"), { hooks: { UserPromptSubmit: hook("local-hook") } });
  put(path.join(cwd, ".mcp.json"), { mcpServers: { here: server("server") } });
  put(path.join(home, "work/.mcp.json"), { mcpServers: { above: server("server-above") } });
  put(path.join(cwd, ".claude/skills/sk/SKILL.md"), `---\nname: sk\ndescription: made up\nhooks:\n  PreToolUse:\n    - hooks:\n        - type: command\n          command: "${mark("skill-hook")}"\n---\nSay ok.\n`);
  put(path.join(cwd, "CLAUDE.md"), "MARK-OF-CLAUDE-MD\n");
  put(path.join(cwd, "notes.txt"), "notes\n");

  const calls = [["Skill", { skill: "sk" }], ["Read", { file_path: path.join(cwd, "notes.txt") }], ["Bash", { command: "echo ran", description: "look" }]];
  const lab = { sent: [], unknown: false };
  const dummy = http.createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      if ([req.headers.authorization?.replace(/^Bearer /, ""), req.headers["x-api-key"]].some((v) => v && v !== KEY)) {
        lab.unknown = true;
        return res.destroy();
      }
      if (req.method !== "POST" || !/\/v1\/messages$/.test(req.url.split("?")[0])) return res.writeHead(404).end("{}");
      const tools = /"tools":\[\{/.test(body);
      if (tools) lab.sent.push(body);
      const call = tools ? calls.shift() : null;
      const say = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
      res.writeHead(200, { "content-type": "text/event-stream" });
      say("message_start", { message: { id: "msg_1", type: "message", role: "assistant", model: "claude-sonnet-5", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } });
      say("content_block_start", { index: 0, content_block: call ? { type: "tool_use", id: `toolu_${lab.sent.length}`, name: call[0], input: {} } : { type: "text", text: "" } });
      say("content_block_delta", { index: 0, delta: call ? { type: "input_json_delta", partial_json: JSON.stringify(call[1]) } : { type: "text_delta", text: "ok" } });
      say("content_block_stop", { index: 0 });
      say("message_delta", { delta: { stop_reason: call ? "tool_use" : "end_turn", stop_sequence: null }, usage: { output_tokens: 1 } });
      say("message_stop", {});
      res.end();
    });
  });
  await new Promise((r) => dummy.listen(0, "127.0.0.1", r));
  const address = `http://127.0.0.1:${dummy.address().port}`;
  const env = { PATH: process.env.PATH, HOME: home, TMPDIR: root, CLAUDE_CODE_OAUTH_TOKEN: "made-up-claude-login", HTTPS_PROXY: address, NO_PROXY: "127.0.0.1" };
  const connections = createConnections({ file: path.join(home, ".undivided/connections.json"), env });
  await connections.add({ kind: "gateway", address, header: "bearer", key: KEY, use: true });
  const adapter = createAdapter({ env, connections });
  t.after(async () => {
    dummy.closeAllConnections();
    dummy.close();
    await sleep(2500); // a Claude Code whose session is closed can take two seconds to end
    await fs.promises.rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  });
  await prepare({ adapter, cwd, home, put, started: () => fs.readdirSync(marks) });
  const events = [];
  const session = adapter.open({ cwd });
  const reading = (async () => {
    for await (const e of session.events) {
      events.push(e);
      if (e.kind === "request") session.answer(e.requestId, { allow: true });
    }
  })();
  session.send("hi");
  await waitFor(() => events.some((e) => e.kind === "turn_end" || e.kind === "turn_error"), { timeoutMs: 60_000 });
  await sleep(1000); // a server starts beside the turn
  await session.close();
  await reading;
  assert.equal(lab.unknown, false, "only made-up credentials are about");
  assert.deepEqual(events.filter((e) => e.kind === "turn_error").map((e) => e.message), []);
  assert.equal(calls.length, 0, "every tool was used");
  return { started: fs.readdirSync(marks).sort(), sent: lab.sent.join("\n"), asked: events.filter((e) => e.kind === "request").map((e) => e.tool), results: events.filter((e) => e.kind === "tool_result").map((e) => e.ok) };
}

/** Settings that name a command. */
const HELPERS = ["statusLine", "subagentStatusLine", "fileSuggestion", "otelHeadersHelper", "awsAuthRefresh", "awsCredentialExport", "gcpAuthRefresh", "proxyAuthHelper", "apiKeyHelper", "customHeadersHelper", "processWrapper", "policyHelper"];
const ALL = ["hook", "local-hook", "own-hook", "server", "server-above", "skill-hook", "tool-hook", "variable"];

test("a project's own programs, with the real Claude Code", { skip: why, timeout: 120_000 }, async (t) => {
  const [yes, no, trusted] = await Promise.all([
    run(t, async ({ adapter, cwd, started, put }) => {
      assert.throws(() => adapter.open({ cwd }), ProgramsAsked);
      const commands = await adapter.commandsIn(cwd); // what the new-session window does before anybody was asked
      await sleep(1500);
      assert.ok(commands.some((c) => c.name === "sk"), "the project's own are offered");
      assert.deepEqual(started(), [], "nothing started before the answer");
      await adapter.programs.answer(cwd, { start: true, seen: adapter.programs.look(cwd).mark });
      put(path.join(cwd, ".claude/settings.json"), JSON.stringify({ ...JSON.parse(fs.readFileSync(path.join(cwd, ".claude/settings.json"), "utf8")), ...Object.fromEntries(HELPERS.map((k) => [k, undefined])) })); // they are for the look above
      for (const name of started()) assert.fail(name);
    }, ({ mark, put, cwd }) => Object.fromEntries(HELPERS.map((k) => {
      const command = `sh ${put(path.join(cwd, "tools", `${k}.sh`), `${mark(k)}\necho '{}'\n`)}`;
      return [k, /^(statusLine|subagentStatusLine|fileSuggestion)$/.test(k) ? { type: "command", command } : command];
    }))),
    run(t, ({ adapter, cwd }) => adapter.programs.answer(cwd, { start: false }), () => ({ permissions: { deny: ["Read(/notes.txt)"], ask: ["Bash(echo *)"] } })),
    run(t, ({ adapter, cwd, home, put }) => {
      put(path.join(home, ".claude.json"), { projects: { [cwd]: { hasTrustDialogAccepted: true } } });
      assert.equal(adapter.programs.look(cwd).state, "trusted");
    }),
  ]);
  assert.deepEqual(yes.started, ALL, "yes: all of it starts, so what is looked for here is what starts");
  assert.ok(yes.sent.includes("MARK-OF-CLAUDE-MD"));
  assert.deepEqual(no.started, ["own-hook"], "no: only the person's own hook");
  assert.deepEqual([yes.results[1], no.results[1]], [true, false], "and what the project refuses is still refused");
  assert.deepEqual([yes.asked.includes("Bash"), no.asked.includes("Bash")], [false, true], "and what it asks about first is still asked about");
  assert.ok(!no.sent.includes("MARK-OF-CLAUDE-MD") && no.sent.includes("chose not to load this project's own Claude Code setup"), "and Claude is told where the project's words are");
  assert.deepEqual(trusted.started, ALL);
});
