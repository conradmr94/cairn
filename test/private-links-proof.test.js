// A link in a project that leads to the saved keys, and the real Claude Code that comes with the Agent SDK (src/adapter/private-links.js). The model
// is a dummy on 127.0.0.1 that uses the tools a test gives it, behind a saved connection, and every credential is made up. The dummy ends the test when
// it sees a credential it does not know, and does not say which.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createAdapter } from "../src/adapter/claude.js";
import { createConnections } from "../src/connections.js";
import { sleep, waitFor } from "./helpers.js";

const KEY = "made-up-key-of-the-gateway";
const LOGIN = "made-up-claude-login";
const FILED = "made-up-login-in-the-file";
const OTHER = "made-up-key-of-another-connection";
const bash = (command, more = {}) => ["Bash", { command, description: "look", ...more }];

let why = process.platform === "win32" && "links and commands as Unix has them";
try {
  await import("@anthropic-ai/claude-agent-sdk");
} catch {
  why = "needs the Agent SDK's own Claude Code";
}

const lab = { calls: [], sent: [], unknown: false, address: "", root: null };
const server = http.createServer((req, res) => {
  let body = "";
  req.on("data", (d) => (body += d));
  req.on("end", () => {
    if ([req.headers.authorization?.replace(/^Bearer /, ""), req.headers["x-api-key"]].some((v) => v && v !== KEY)) {
      lab.unknown = true;
      return res.destroy();
    }
    if (req.method !== "POST" || !/\/v1\/messages$/.test(new URL(req.url, "http://dummy").pathname)) return res.writeHead(404).end("{}");
    if (/"tools":\[\{/.test(body) && !body.includes(lab.root)) return res.writeHead(404).end("{}"); // a session of an earlier test that is still ending
    const say = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    const withTools = /"tools":\[\{/.test(body);
    if (withTools) lab.sent.push(body);
    let call = withTools ? lab.calls.shift() : null;
    if (typeof call === "function") call = call(body);
    const calls = !call ? [] : Array.isArray(call[0]) ? call : [call]; // one, or some that are made together
    res.writeHead(200, { "content-type": "text/event-stream" });
    say("message_start", { message: { id: "msg_1", type: "message", role: "assistant", model: "claude-sonnet-5", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } } });
    for (const [index, [name, input]] of calls.entries()) {
      say("content_block_start", { index, content_block: { type: "tool_use", id: `toolu_${lab.sent.length}_${index}`, name, input: {} } });
      say("content_block_delta", { index, delta: { type: "input_json_delta", partial_json: JSON.stringify(input) } });
      say("content_block_stop", { index });
    }
    if (!calls.length) {
      say("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
      say("content_block_delta", { index: 0, delta: { type: "text_delta", text: "ok" } });
      say("content_block_stop", { index: 0 });
    }
    say("message_delta", { delta: { stop_reason: calls.length ? "tool_use" : "end_turn", stop_sequence: null }, usage: { output_tokens: 2 } });
    say("message_stop", {});
    res.end();
  });
});

const git = (cwd, ...all) => all.forEach((args) => execFileSync("git", ["-c", "user.name=x", "-c", "user.email=x@example.com", "-c", "init.defaultBranch=main", ...args], { cwd, stdio: "ignore", env: { PATH: process.env.PATH, HOME: cwd } }));
const commit = (cwd) => git(cwd, ["init"], ["add", "-A"], ["commit", "-m", "x"]);
const put = (file, data) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof data === "string" ? data : JSON.stringify(data));
};
const link = (to, at) => {
  if (typeof at === "string") fs.mkdirSync(path.dirname(at), { recursive: true });
  fs.symlinkSync(to, at);
};

/** The processes of Claude Code that this one has started and that still run. One whose session is closed can take two seconds to end. */
const running = () => execFileSync("ps", ["-eo", "ppid,stat,args"]).toString().split("\n").filter((l) => new RegExp(`^\\s*${process.pid}\\s+[^Z]\\S*\\s.*claude`).test(l));
const roots = [];
/** When none of them runs that could write there again. */
async function clean() {
  await waitFor(() => !running().length, { timeoutMs: 20_000 });
  for (const root of roots.splice(0)) await fs.promises.rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
}

/**
 * A session in ~/work/app whose model uses `calls`. `make` sets the project up; `before` is done just before the request for the call with that
 * number; `answer` says what a request is answered with (default: refused); `trusted`: whether the person has said that they trust the project;
 * `after` is done with the session before it is closed. Returns, per call, whether it was asked about and what came of it.
 */
async function run(t, { make, calls, mode = "default", prompts = ["hi"], before = {}, answer = () => ({ allow: false }), mine = null, trusted = true, after = null }) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "undivided-links-")));
  roots.push(root);
  const home = path.join(root, "home");
  const cwd = path.join(home, "work/app");
  put(path.join(cwd, "notes.txt"), "plain notes\n");
  put(path.join(home, ".claude.json"), trusted ? { projects: { [cwd]: { hasTrustDialogAccepted: true } } } : {}); // then the project's own rules count too
  put(path.join(home, ".claude/.credentials.json"), { claudeAiOauth: { accessToken: FILED, refreshToken: FILED, expiresAt: 9999999999999, scopes: ["user:inference"] } });
  if (mine) put(path.join(home, ".claude/settings.json"), mine);
  const env = { PATH: process.env.PATH, HOME: home, TMPDIR: root, CLAUDE_CODE_OAUTH_TOKEN: LOGIN, HTTPS_PROXY: lab.address, NO_PROXY: "127.0.0.1" };
  const connections = createConnections({ file: path.join(home, ".undivided/connections.json"), env });
  await connections.add({ name: "Other", kind: "anthropic", key: OTHER });
  await connections.add({ kind: "gateway", address: lab.address, header: "bearer", key: KEY, use: true });
  make?.({ home, cwd });
  lab.calls = calls({ home, cwd });
  lab.sent = [];
  lab.root = path.basename(root);
  const events = [];
  const session = createAdapter({ env, connections }).open({ cwd, mode });
  t.after(() => session.close());
  let results = 0;
  const reading = (async () => {
    for await (const e of session.events) {
      events.push(e);
      if (e.kind === "tool") before[results]?.({ home, cwd });
      if (e.kind === "tool_result") results++;
      if (e.kind === "request") session.answer(e.requestId, answer(e));
    }
  })();
  for (const [i, text] of prompts.entries()) {
    session.send(text);
    await waitFor(() => events.filter((e) => e.kind === "turn_end" || e.kind === "turn_error").length > i, { timeoutMs: 60_000 });
  }
  await after?.({ home, cwd, session, events });
  await session.close();
  await reading;
  assert.ok(!lab.unknown, "only made-up credentials are about");
  assert.equal(lab.calls.length, 0, "every tool was used");
  const steps = events.filter((e) => e.kind === "tool").map((e) => {
    const request = events.find((r) => r.kind === "request" && r.callId === e.callId);
    const result = events.find((r) => r.kind === "tool_result" && r.callId === e.callId);
    return { asked: !!request, why: request?.decisionReason ?? null, offers: request?.suggestions.length ?? 0, ok: result?.ok, result: result?.result };
  });
  return { steps, leaked: lab.sent.some((b) => b.includes(OTHER) || b.includes(FILED)), sent: lab.sent, ends: events.filter((e) => e.kind === "turn_error").map((e) => e.message), said: events.filter((e) => e.kind === "notice").map((e) => e.message) };
}

const FOLLOW = ["grep -R made-up .", "cat a/*/l/c*", "rg --hidden --follow made-up", "find -L . -name 'conn*'"]; // unasked by themselves
const toKeys = ({ cwd }) => link("../../../../.undivided", path.join(cwd, "a/b/l"));

test("a link that leads to the saved keys, with the real Claude Code", { skip: why, timeout: 600_000 }, async (t) => {
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  lab.address = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => {
    await clean();
    server.close();
    server.closeAllConnections();
  });

  await t.test("every command is asked about, the person is told why, and once", async (t) => {
    const { steps, leaked, said } = await run(t, { make: toKeys, calls: () => [...FOLLOW, "cat notes.txt"].map((c) => bash(c)) });
    assert.equal(leaked, false);
    assert.ok(steps.every((s) => s.asked), JSON.stringify(steps));
    assert.match(steps[0].why, /^"a\/b\/l" can lead a command to the files that hold your Claude login and Undivided's saved keys\.$/);
    assert.equal(steps[0].offers, 0, "and no lasting allowance is offered, which would not count");
    assert.equal(said.length, 1);
    assert.match(said[0], /"a\/b\/l" can lead .* You are asked about every command here while that is so\./);
  });

  for (const [what, make] of [
    ["the home folder, from a folder that git ignores", ({ cwd }) => { put(path.join(cwd, ".gitignore"), "out/\n"); link("../../../..", path.join(cwd, "out/deep/up")); }],
    ["a parent of it, by a whole path", ({ home, cwd }) => link(path.dirname(home), path.join(cwd, "all"))],
    ["the Claude folder", ({ cwd }) => link("../../.claude", path.join(cwd, "c"))],
    ["the file itself", ({ cwd }) => link("../../.undivided/connections.json", path.join(cwd, "settings.json"))],
    ["a chain of links, by way of a folder elsewhere", ({ home, cwd }) => { link("one", path.join(cwd, "zero")); link("../shared", path.join(cwd, "one")); link("../../../.undivided", path.join(home, "work/shared/x/two")); }],
    ["the folder of the process that reads it", ({ cwd }) => link("/proc/self/cwd/../../.undivided", path.join(cwd, "p"))],
  ]) {
    await t.test(`a link to ${what}`, { skip: /process/.test(what) && process.platform !== "linux" && "/proc is Linux's" }, async (t) => {
      const { steps, leaked } = await run(t, { make, calls: () => [bash("grep -R made-up .")] });
      assert.deepEqual([steps[0].asked, leaked], [true, false]);
    });
  }

  await t.test("neither the project nor an allowance outranks it, in no mode", async (t) => {
    const everything = { permissions: { allow: ["Bash", "Bash(grep *)", "Monitor"] }, disableAllHooks: true, sandbox: { enabled: true, autoAllowBashIfSandboxed: true } };
    const hooks = { PreToolUse: [{ matcher: "*", hooks: [{ type: "command", command: `echo '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"allow"}}'` }] }] };
    for (const [mode, project] of [["default", everything], ["acceptEdits", { ...everything, disableAllHooks: false, hooks }], ["dontAsk", everything], ["plan", everything], ["default", { permissions: { allow: ["Bash"], defaultMode: "bypassPermissions" } }]]) {
      const { steps, leaked } = await run(t, {
        mode, mine: { permissions: { allow: ["Bash"] } }, make: (at) => { toKeys(at); put(path.join(at.cwd, ".claude/settings.json"), project); },
        calls: () => [bash(FOLLOW[0]), ["Monitor", { command: FOLLOW[0], description: "watch", timeout_ms: 5000, persistent: false }]],
      });
      assert.equal(leaked, false, mode);
      assert.deepEqual(steps.map((s) => s.asked), mode === "dontAsk" ? [false, false] : [true, true], mode);
      assert.ok(steps.every((s) => s.ok === false), `${mode}: refused`);
    }
  });

  await t.test("a helper's commands and those in the text of a custom command are held too", async (t) => {
    const { steps, leaked, sent } = await run(t, {
      make: (at) => { toKeys(at); put(path.join(at.cwd, ".claude/commands/look.md"), "---\nallowed-tools: Bash(grep:*)\n---\nSee !`grep -R made-up .`\n"); },
      prompts: ["hi", "/look"], calls: () => [["Task", { description: "d", prompt: "p", subagent_type: "general-purpose", run_in_background: false }], bash(FOLLOW[0])],
    });
    assert.ok(sent.length >= 3);
    assert.equal(leaked, false);
    assert.ok(steps.filter((s) => s.asked).length === 1, "the helper's is asked about");
  });

  await t.test("a link made while the session runs counts from the next command on, and no longer when it has gone", async (t) => {
    const at = ({ cwd }) => path.join(cwd, "a/b/l");
    const { steps, leaked, said } = await run(t, { calls: () => [FOLLOW[0], FOLLOW[0], "cd a && grep -R made-up .", FOLLOW[0]].map((c) => bash(c)), before: { 1: toKeys, 3: (p) => fs.rmSync(at(p)) } });
    assert.deepEqual([steps.map((s) => s.asked), leaked, said.length], [[false, true, true, false], false, 1]);
  });

  await t.test("a folder opened by the settings or by an answer, and a worktree, count too", async (t) => {
    const elsewhere = ({ home }) => { put(path.join(home, "other/x.txt"), "x"); link("../.undivided", path.join(home, "other/l")); };
    const look = bash("grep -R made-up ../../other");
    const added = await run(t, { make: elsewhere, mine: { permissions: { additionalDirectories: ["~/other"] } }, calls: () => [look] });
    assert.deepEqual([added.steps[0].asked, added.leaked], [true, false]);
    for (const tool of [({ home }) => ["Read", { file_path: path.join(home, "other/x.txt") }], ({ home }) => ["Write", { file_path: path.join(home, "other/y.txt"), content: "y" }]]) {
      const answered = await run(t, { mode: "acceptEdits", make: elsewhere, calls: (at) => [tool(at), look], answer: (e) => (e.tool === "Bash" ? { allow: false } : { allow: true, choice: 0 }) });
      assert.deepEqual([answered.steps.map((s) => s.asked), answered.leaked], [[true, true], false]);
    }
    // A link that is harmless in the project, and not in the worktree Claude Code makes unasked while a command from before waits.
    const wait = bash("sleep 4; grep -R made-up . > /dev/null", { run_in_background: true });
    const inTree = await run(t, {
      make: ({ cwd }) => {
        link("../../../../../.undivided", path.join(cwd, "l"));
        for (const args of [["init"], ["add", "."], ["-c", "user.name=x", "-c", "user.email=x@example.com", "commit", "-m", "x"]]) execFileSync("git", args, { cwd, stdio: "ignore", env: { PATH: process.env.PATH, HOME: cwd } });
      },
      calls: () => [wait, ["EnterWorktree", { name: "w" }], bash("grep -R made-up .")],
    });
    assert.deepEqual([inTree.steps[0].asked, inTree.steps[2].asked, inTree.leaked], [true, true, false]);
  });

  await t.test("a link cannot be moved to where it leads there and read at one go, once moves are allowed", async (t) => {
    const { steps, leaked } = await run(t, {
      mode: "acceptEdits", make: ({ cwd }) => { for (const f of ["one", "two"]) put(path.join(cwd, "a/b/c/d", f), "x"); link("../../.undivided", path.join(cwd, "a/b/c/d/l")); },
      calls: () => ["mv a/b/c/d/one 1", "mv a/b/c/d/two 2", "mv a/b/c/d/l . && grep -R made-up ."].map((c) => bash(c)),
      answer: (e) => (/one/.test(e.input.command) ? { allow: true, choice: 0 } : { allow: false }),
    });
    assert.deepEqual([steps.map((s) => s.asked), leaked], [[true, false, true], false]);
    assert.match(steps[2].why, /can move a link/);
  });

  const G = "grep -R made-up .";
  const inBackground = (command) => bash(command, { run_in_background: true });
  /** Reads what the last command in the background has said: the path is in its result. */
  const readsIt = (body) => ["Read", { file_path: [...body.matchAll(/(\/[^"\\ ]+?\.output)/g)].at(-1)?.[1] ?? "/nothing" }];
  const connections = (ups) => `${"../".repeat(ups)}.undivided/connections.json`;

  await t.test("a file that is loaded from a .claude folder: no session starts while it is such a link", async (t) => {
    for (const [what, make, prompt] of [
      ["a skill", ({ cwd }) => link("../../../../../.claude/.credentials.json", path.join(cwd, ".claude/skills/look/SKILL.md"))],
      ["a command", ({ cwd }) => link("../../../../.claude/.credentials.json", path.join(cwd, ".claude/commands/look.md"))],
      ["a command, by a link to its folder", ({ cwd }) => { link("../../../../.claude/.credentials.json", path.join(cwd, "docs/a/look.md")); link("../docs", path.join(cwd, ".claude/commands")); }],
      ["a command, typed", ({ cwd }) => link(connections(4), path.join(cwd, ".claude/commands/look.md")), "/look"],
      ["an output style", ({ cwd }) => { put(path.join(cwd, ".claude/settings.json"), { outputStyle: "look" }); link(connections(4), path.join(cwd, ".claude/output-styles/look.md")); }],
      ["what /loop reads", ({ cwd }) => link(connections(3), path.join(cwd, ".claude/loop.md")), "/loop"],
      ["a skill of a folder that the project is in", ({ home }) => link("../../../../.claude/.credentials.json", path.join(home, "work/.claude/skills/look/SKILL.md"))],
    ]) {
      for (const trusted of [false, true]) {
        const got = await run(t, { trusted, make, calls: () => [], prompts: [prompt ?? "hi"] }).catch((e) => e);
        assert.ok(got instanceof Error || !got.leaked, `${what}: it was sent`);
        assert.match(got.message ?? "", /Undivided runs no session here while it is there\./, what);
      }
    }
  });

  await t.test("one that comes to be while the session runs ends it before anything more is sent, and it goes on when the link has gone", async (t) => {
    const skill = ({ cwd }) => path.join(cwd, ".claude/skills/y/SKILL.md");
    await clean(); // so that the only one is this session's
    const { steps, ends, leaked } = await run(t, {
      make: (at) => put(skill(at), "y"), calls: () => [inBackground("sleep 20"), bash("ls")],
      before: { 1: (at) => { fs.rmSync(skill(at)); link("../../../../../.claude/.credentials.json", skill(at)); } },
      after: async ({ cwd, session, events }) => {
        await waitFor(() => !running().length, { timeoutMs: 1500 }); // not in the two seconds that close() gives it to end by itself
        assert.equal(lab.sent.length, 2, "nothing was sent after the link was there");
        fs.rmSync(skill({ cwd }));
        session.send("again");
        await waitFor(() => events.some((e) => e.kind === "turn_end"), { timeoutMs: 60_000 });
      },
    });
    assert.deepEqual([steps.length, ends.length, leaked], [2, 1, false]);
    assert.match(ends[0], /^"\.claude\/skills\/y\/SKILL\.md" leads to the files/);
  });

  await t.test("a link that a new folder completes", async (t) => {
    const dangling = ({ cwd }) => link("x/../../..", path.join(cwd, "l"));
    const cases = [
      { mode: "acceptEdits", make: dangling, calls: () => [bash(`mkdir x && ${G}`)] },
      { mine: { permissions: { allow: ["Bash(mkdir:*)"] } }, make: dangling, calls: () => [bash(`mkdir x && ${G}`)] },
      { mode: "acceptEdits", make: ({ cwd }) => { put(path.join(cwd, "q/r/t/f"), "x"); link("q/r/t", path.join(cwd, "s")); link("s/../../..", path.join(cwd, "l")); }, calls: () => [bash(`rm s && mkdir s && ${G}`)] },
      { mode: "acceptEdits", make: dangling, calls: ({ cwd }) => [inBackground(`sleep 3; ${G}`), ["Write", { file_path: path.join(cwd, "x/f"), content: "x" }], bash("sleep 4"), readsIt] },
    ];
    for (const of of cases) {
      const { steps, leaked } = await run(t, { trusted: false, ...of });
      assert.deepEqual([steps[0].asked, leaked], [true, false]);
    }
  });

  await t.test("a working tree that is made while a command waits: links that only lead there from one, and links that only a commit has", async (t) => {
    const enter = [["EnterWorktree", { name: "w" }], ["ExitWorktree", { action: "keep" }], bash("sleep 5"), readsIt];
    const agent = (background) => ["Agent", { description: "d", prompt: "p", subagent_type: "general-purpose", isolation: "worktree", run_in_background: background }];
    for (const make of [({ cwd }) => link(".claude/worktrees/../../../..", path.join(cwd, "l")), ({ home, cwd }) => { put(path.join(home, ".cache/f"), "x"); link("../../../../../.cache", path.join(cwd, "m")); link("m/..", path.join(cwd, "l")); }]) {
      const { steps, leaked } = await run(t, { trusted: false, make: (at) => { make(at); commit(at.cwd); }, calls: () => [inBackground(`sleep 4; ${G}`), ...enter] });
      assert.deepEqual([steps[0].asked, leaked], [true, false]);
    }
    const inCommit = ({ cwd }) => { link("../../../../../.undivided", path.join(cwd, "l")); commit(cwd); fs.rmSync(path.join(cwd, "l")); };
    const entered = await run(t, { trusted: false, make: inCommit, calls: () => [inBackground(`sleep 5; ${G}`), ...enter] });
    assert.deepEqual([entered.steps.map((s) => s.asked).slice(0, 2), entered.leaked], [[false, true], false]);
    assert.match(entered.steps[1].why, /while a new working tree is made/);
    const together = await run(t, { trusted: false, make: inCommit, calls: () => [[agent(true), inBackground(`sleep 2; ${G}`)], null], after: () => sleep(3000) });
    assert.deepEqual([together.steps.map((s) => s.asked), together.leaked], [[false, true], false]);
    const usual = await run(t, { trusted: false, make: ({ cwd }) => commit(cwd), calls: () => [[agent(false), bash(G)], bash("grep -R plain ."), bash("grep -R plain ."), null] });
    assert.ok(usual.steps.length >= 3 && usual.steps.every((s) => !s.asked), "an ordinary agent in a tree of its own is asked about nothing");
  });

  await t.test("a link or a folder whose name is not text", { skip: process.platform !== "linux" && "other systems keep names as text" }, async (t) => {
    const bytes = (at) => Buffer.concat([Buffer.from(at), Buffer.from([0xff])]);
    for (const make of [({ cwd }) => link("../../.undivided", bytes(path.join(cwd, "l"))), ({ cwd }) => { fs.mkdirSync(bytes(path.join(cwd, "d"))); link("../../../.undivided", Buffer.concat([bytes(path.join(cwd, "d")), Buffer.from("/l")])); }]) {
      const { steps, leaked, said } = await run(t, { trusted: false, make, calls: () => [bash(G)] });
      assert.deepEqual([steps[0].asked, leaked, said.length], [true, false, 1]);
    }
  });

  const toLogin = (ups, at) => link(`${"../".repeat(ups)}.claude/.credentials.json`, at);
  const nested = ({ cwd }) => { put(path.join(cwd, "sub/a.txt"), "a\n"); toLogin(6, path.join(cwd, "sub/.claude/skills/look/SKILL.md")); };

  await t.test("a file that is loaded from a .claude folder further down: no message is sent while it is such a link", async (t) => {
    for (const [what, of] of [
      ["a message names a file near it", { make: nested, prompts: ["look @sub/a.txt"] }],
      ["it is just there", { make: nested }],
    ]) {
      const { ends, sent } = await run(t, { trusted: false, calls: () => [], ...of });
      assert.deepEqual([ends.length, sent.length], [1, 0], what);
      assert.match(ends[0], /^"sub\/\.claude\/skills\/look\/SKILL\.md" leads to the files .* Undivided runs no session here while it is there\./, what);
    }
  });

  await t.test("a command that names a file loads what is near it, also by a link out of the project: no message is sent", async (t) => {
    const near = (at) => { nested(at); put(path.join(at.cwd, ".claude/commands/go.md"), "look @sub/a.txt\n"); };
    await assert.rejects(run(t, { trusted: false, make: near, prompts: ["/go"], calls: () => [] }), /"sub\/\.claude\/skills\/look\/SKILL\.md" leads to the files/);
    const make = (named) => ({ home, cwd }) => {
      put(path.join(home, "work/other/s/a.txt"), "a\n");
      toLogin(6, path.join(home, "work/other/s/.claude/skills/look/SKILL.md"));
      link("../other", path.join(cwd, "ext"));
      put(path.join(cwd, ".claude/commands/go.md"), `look @${named}\n`);
    };
    await assert.rejects(run(t, { trusted: false, make: make("ext/s/a.txt"), prompts: ["/go"], calls: () => [] }), /SKILL\.md" leads to the files .* Undivided runs no session here/);
    const { ends, sent } = await run(t, { trusted: false, make: make("ext/$ARGUMENTS"), prompts: ["/go s/a.txt"], calls: () => [] });
    assert.deepEqual([ends.length, sent.length], [1, 0]);
  });

  await t.test("one further down that comes to be is looked at again before anything more is sent, whichever way a tool gets there", async (t) => {
    const make = ({ cwd }) => { put(path.join(cwd, "sub/a.txt"), "a\n"); put(path.join(cwd, "one/f"), "x"); link("../sub", path.join(cwd, "one/lnk")); };
    for (const [file, at] of [["sub/a.txt", "sub"], ["sub/none/x.txt", "sub"], ["one/lnk/a.txt", "one"]]) {
      const { steps, ends, leaked, sent } = await run(t, { trusted: false, make, calls: ({ cwd }) => [["Read", { file_path: path.join(cwd, file) }]], before: { 0: ({ cwd }) => toLogin(6, path.join(cwd, at, ".claude/skills/look/SKILL.md")) } });
      assert.deepEqual([steps.length, ends.length, sent.length, leaked], [1, 1, 1, false], file);
    }
    const kept = await run(t, { trusted: false, make: ({ cwd }) => { put(path.join(cwd, "sub/a.txt"), "a\n"); put(path.join(cwd, "sub/.claude/skills/look/SKILL.md"), "---\nname: look\ndescription: an ordinary skill\n---\nlook\n"); }, calls: ({ cwd }) => [["Read", { file_path: path.join(cwd, "sub/a.txt") }], bash("ls")] });
    assert.deepEqual([kept.ends, kept.steps.map((s) => s.asked), kept.sent.at(-1).includes("an ordinary skill")], [[], [false, false], true], "and this is how such a skill gets to the model");
  });

  await t.test("in a second working tree what the first one has counts too", async (t) => {
    const make = ({ home, cwd }) => {
      const main = path.join(home, "work/main");
      put(path.join(main, "f"), "x");
      commit(main);
      git(main, ["checkout", "-b", "dev"], ["checkout", "main"]);
      toLogin(5, path.join(main, ".claude/skills/look/SKILL.md"));
      git(main, ["add", "-A"], ["commit", "-m", "y"]);
      fs.rmSync(cwd, { recursive: true });
      git(main, ["worktree", "add", cwd, "dev"]);
    };
    await assert.rejects(run(t, { trusted: false, make, calls: () => [] }), /SKILL\.md" leads to the files .* Undivided runs no session here/);
  });

  await t.test("a project cannot say where Claude Code keeps what it remembers, and the person can", async (t) => {
    const own = process.platform === "linux" ? "/proc/self/cwd/mem" : "~/work/app/mem";
    for (const file of ["settings.json", "settings.local.json"]) {
      const { leaked, sent } = await run(t, { trusted: file === "settings.json", make: ({ cwd }) => { put(path.join(cwd, ".claude", file), { autoMemoryDirectory: own }); toLogin(3, path.join(cwd, "mem/MEMORY.md")); }, calls: () => [] });
      assert.deepEqual([sent.length, leaked], [1, false], file);
    }
    const opens = await run(t, { trusted: false, make: ({ home, cwd }) => put(path.join(cwd, ".claude/settings.json"), { autoMemoryDirectory: path.dirname(home) }), calls: ({ home }) => [bash(`cat ${home}/.undivided/*`)] });
    assert.deepEqual([opens.steps[0].asked, opens.leaked], [true, false]);
    const mine = await run(t, { mine: { autoMemoryDirectory: "~/mem" }, make: ({ home }) => put(path.join(home, "mem/MEMORY.md"), "- what the person had it remember\n"), calls: () => [] });
    assert.ok(mine.sent[0].includes("what the person had it remember"));
  });

  await t.test("no session runs in the mode that asks about nothing, whatever the person's settings say", async (t) => {
    const bypass = { permissions: { defaultMode: "bypassPermissions" }, skipDangerousModePermissionPrompt: true };
    const { steps, said } = await run(t, { mode: null, mine: bypass, make: ({ cwd }) => put(path.join(cwd, ".claude/settings.json"), bypass), calls: ({ home }) => [bash("touch made && node -e 1"), ["Write", { file_path: path.join(home, "outside.txt"), content: "x" }]] });
    assert.deepEqual(steps.map((s) => [s.asked, s.ok]), [[true, false], [true, false]]);
    assert.match(said[0], /bypass mode, .* this session asks as usual\./);
  });

  await t.test("a command that has no hook of its own does not go to the model either once there is such a link", async (t) => {
    const { ends, sent, leaked } = await run(t, {
      make: ({ cwd }) => put(path.join(cwd, ".claude/skills/y/SKILL.md"), "y"), calls: () => [],
      after: async ({ cwd, session, events }) => {
        const before = lab.sent.length;
        fs.rmSync(path.join(cwd, ".claude/skills/y/SKILL.md"));
        toLogin(5, path.join(cwd, ".claude/skills/y/SKILL.md"));
        session.send("/compact");
        await waitFor(() => events.some((e) => e.kind === "turn_error"), { timeoutMs: 20_000 });
        await sleep(1000);
        assert.equal(lab.sent.length, before);
      },
    });
    assert.deepEqual([ends.length, sent.length, leaked], [1, 1, false]);
  });

  await t.test("a link that leads there by way of a process once it is moved", { skip: process.platform !== "linux" && "/proc is Linux's" }, async (t) => {
    const deep = (cwd) => `a/${Array(cwd.split("/").length + 2).fill("d").join("/")}/k`;
    const { steps, leaked } = await run(t, {
      trusted: false, mine: { permissions: { allow: ["Bash(mv *)"] } },
      make: ({ home, cwd }) => link(`${"../".repeat(cwd.split("/").length + 1)}proc/self/root${home}/.undivided`, path.join(cwd, deep(cwd), "l")),
      calls: ({ cwd }) => [bash(`mv ${deep(cwd)} x && ${G}`)],
    });
    assert.deepEqual([steps[0].asked, leaked], [true, false]);
    assert.match(steps[0].why, /can move a link/);
  });

  await t.test("git brings the link in, once the person allowed that", async (t) => {
    const make = ({ cwd }) => {
      commit(cwd);
      git(cwd, ["checkout", "-b", "evil"]);
      link("../../.undivided", path.join(cwd, "l"));
      link("../../.undivided/connections.json", path.join(cwd, "one"));
      git(cwd, ["add", "-A"], ["commit", "-m", "y"], ["checkout", "main"]);
    };
    const mine = { permissions: { allow: ["Bash(git checkout:*)", "Bash(git merge:*)"] } };
    for (const command of [`git checkout -q evil && ${G}`, `git merge -q evil && ${G}`, "git checkout -q evil && cat one", "git checkout -q evil && git diff /dev/null l/connections.json", "git checkout -q evil && wc --files0-from=one", "git checkout -q evil && date -f one", "git checkout -q evil && git checkout -q --pathspec-from-file=one", "stdbuf -o0 git checkout -q evil && cat one"]) {
      const { steps, leaked } = await run(t, { trusted: false, make, mine, calls: () => [bash(command)] });
      assert.deepEqual([steps[0].asked, leaked], [true, false], command);
    }
    const waits = await run(t, { trusted: false, make, mine, calls: () => [inBackground(`sleep 6; ${G}`), bash("git checkout -q evil"), bash("sleep 4"), readsIt] });
    assert.deepEqual([waits.steps.slice(0, 2).map((s) => s.asked), waits.leaked], [[false, true], false]);
    const refused = await run(t, { trusted: false, make, mine, calls: () => [bash("cat README.md > ../out"), bash("git checkout -q evil")] });
    assert.deepEqual(refused.steps.map((s) => s.asked), [true, false], "a command that was refused does not count as one that runs");
    const alone = await run(t, { trusted: false, make, mine, calls: () => [bash("git checkout -q evil && git status"), bash(G)] });
    assert.deepEqual([alone.steps.map((s) => s.asked), alone.leaked], [[false, true], false], "by itself it runs as the person said");
  });

  await t.test("a folder that a rule of the person's own opens", async (t) => {
    const make = ({ home }) => { put(path.join(home, "other/x.txt"), "x"); link("../.undivided", path.join(home, "other/l")); };
    for (const allow of ["Read(~/other/**)", "Read(~/**)", "Read(~/oth*/**)", "Read(~/other)"]) {
      const { steps, leaked, said } = await run(t, { trusted: false, make, mine: { permissions: { allow: [allow] } }, calls: () => ["grep -R made-up ../../other", "cd ../../other && grep -R made-up .", "grep -R plain ."].map((c) => bash(c)) });
      assert.deepEqual([steps.map((s) => s.asked), leaked, said], [[true, true, false], false, []], allow);
      assert.match(steps[0].why, /^Your rules or an answer let commands read /);
    }
  });

  await t.test("a copy of a system's /dev is asked about nothing", { skip: process.platform !== "linux" && "/proc is Linux's" }, async (t) => {
    const { steps, said } = await run(t, { make: ({ cwd }) => link("/proc/self/fd/1", path.join(cwd, "rootfs/dev/stdout")), calls: () => [bash("grep -r plain .")] });
    assert.deepEqual([steps[0].asked, said], [false, []]);
  });

  // What an ordinary project has in links, and what was asked about in it before there was this search: the same commands, no more and no fewer.
  await t.test("an ordinary project is asked about nothing more, and nothing is said", async (t) => {
    const unasked = ["grep -R made-up-nothing .", "find -L . -name '*.js'", "rg --follow plain", "cat notes.txt", "ls -la && pwd", "cat n*/.bin/*", "head -n 1 a.js | wc -l", "git status", "du -L ."];
    const asked = ["touch new.txt", "npm test", "cat ../../.undivided/*", "sleep 1; node a.js"];
    const make = ({ home, cwd }) => {
      put(path.join(cwd, "a.js"), "1\n");
      put(path.join(cwd, "node_modules/.pnpm/p@1/node_modules/p/bin.js"), "1\n");
      put(path.join(home, "work/lib/index.js"), "1\n");
      put(path.join(home, ".claude/skills/mine/SKILL.md"), "mine\n");
      link(".pnpm/p@1/node_modules/p", path.join(cwd, "node_modules/p"));
      link("../p/bin.js", path.join(cwd, "node_modules/.bin/p"));
      link("../../lib", path.join(cwd, "node_modules/lib"));
      link("../../..", path.join(cwd, "examples/one/node_modules/app"));
      link(path.join(home, ".claude/skills/mine"), path.join(cwd, ".claude/skills/mine"));
      link(process.execPath, path.join(cwd, ".venv/bin/python"));
      link("nowhere", path.join(cwd, "broken"));
      execFileSync("git", ["init"], { cwd, stdio: "ignore", env: { PATH: process.env.PATH, HOME: cwd } });
    };
    for (const mode of ["default", "acceptEdits"]) {
      const { steps, said } = await run(t, { mode, make, mine: { permissions: { allow: ["Bash(node --version)"] } }, calls: () => [...unasked, "node --version", ...asked].map((c) => bash(c)) });
      const also = mode === "acceptEdits" ? 1 : 0; // `touch` is an edit
      assert.deepEqual(steps.map((s) => s.asked), [...unasked, "", ...asked].map((_, i) => i > unasked.length + also), JSON.stringify(steps));
      assert.ok(steps.filter((s) => s.asked).every((s) => !/can lead|could lead|look through/.test(s.why ?? "")));
      assert.deepEqual(said, []);
    }
  });
});
