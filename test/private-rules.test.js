// The permission rules that keep the agent from the files a credential is in (src/adapter/private-rules.js). What Claude Code makes of them is in
// connections-proof.test.js, with the real one.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { HOME_WORDS, holdsPrivate, privateRules } from "../src/adapter/private-rules.js";
import { createAdapter } from "../src/adapter/claude.js";
import { tempRoot, waitFor } from "./helpers.js";

const UNIX = { skip: process.platform === "win32" && "paths as Unix writes them" };
const NONE = { env: {}, apiKeyHelper: "" };
const LOGIN = { kind: "login" };
const GATEWAY = { kind: "gateway" };

test("the files are refused by name, wherever the session is, for reading and for writing", UNIX, () => {
  const of = { env: { HOME: "/none/me" }, user: NONE, connection: LOGIN, file: "/none/me/.undivided/connections.json" };
  const { deny, ask } = privateRules({ ...of, cwd: "/none/me/work/app" });
  for (const f of ["~/.undivided/connections*.json*", "~/.undivided/auth.json*", "~/.undivided/lines*.json*", "~/.claude/.credentials.json*", "~/.claude.json*", "~/.claude/backups/**"]) {
    for (const tool of ["Read", "Edit"]) assert.ok(deny.includes(`${tool}(${f})`), `${tool} ${f}`);
  }
  assert.ok(!deny.some((r) => r.includes("settings.json")), "the person's settings are read as ever");
  assert.deepEqual(ask, ["SendUserFile"], "and what sends a file to claude.ai is always asked about");
  const held = { env: { ANTHROPIC_AUTH_TOKEN: "made-up" }, apiKeyHelper: "" };
  assert.ok(!privateRules({ ...of, user: held, cwd: "/none/x" }).deny.includes("Read(~/.claude/settings.json)"), "a key in them is the login session's own");
  assert.ok(privateRules({ ...of, user: held, connection: GATEWAY, cwd: "/none/x" }).deny.includes("Read(~/.claude/settings.json)"), "and not another address's");
  const elsewhere = privateRules({ ...of, env: { HOME: "/none/me", CLAUDE_CONFIG_DIR: "/none/conf (x) [y]" }, cwd: "/none/x" }).deny;
  assert.ok(elsewhere.includes("Read(//none/conf \\(x\\) \\\\[y\\\\]/.credentials.json*)"), elsewhere.join("\n"));
});

test("a link is followed to the file that holds the keys", UNIX, (t) => {
  const home = fs.realpathSync(tempRoot(t));
  for (const d of [".undivided", "dots"]) fs.mkdirSync(path.join(home, d));
  fs.writeFileSync(path.join(home, "dots/connections.json"), "{}");
  fs.symlinkSync("../dots/connections.json", path.join(home, ".undivided/connections.json"));
  const { deny } = privateRules({ env: { HOME: home }, user: NONE, connection: LOGIN, cwd: "/none" });
  assert.ok(deny.includes("Read(~/dots/connections.json*)"));
});

test("commands are asked about where a session's folders have the files in them, and nowhere else", UNIX, () => {
  const holds = (cwd, folders) => {
    const of = { env: { HOME: "/none/me" }, user: NONE, connection: LOGIN, cwd, folders };
    assert.equal(privateRules(of).ask.includes("Bash"), holdsPrivate(of));
    return holdsPrivate(of);
  };
  for (const cwd of ["/", "/none", "/none/me", "/none/me/.undivided", "/none/me/.claude"]) assert.equal(holds(cwd), true, cwd);
  for (const cwd of ["/none/me/app", "/none/mean", "/none/me/.undivided/scratch/scratch-1", "/none/me/.undivided/demo/x", "/none/me/..undivided"]) assert.equal(holds(cwd), false, cwd);
  for (const extra of ["~", "~/", "..", "/none/me"]) assert.equal(holds("/none/me/app", [extra]), true, extra);
  assert.equal(holds("/none/me/app", ["../lib", "~/docs"]), false);
});

test("Claude Code gets the rules with the pinned settings, and the person is told once in such a folder", UNIX, async (t) => {
  const home = fs.realpathSync(tempRoot(t));
  fs.mkdirSync(path.join(home, "app"));
  const run = async (cwd) => {
    let options = null;
    const query = (q) => ((options = q.options), { async *[Symbol.asyncIterator]() {}, close() {} });
    const session = createAdapter({ query, env: { HOME: home } }).open({ cwd });
    const events = [];
    const reading = (async () => { for await (const e of session.events) events.push(e); })();
    session.send("hi");
    await waitFor(() => options);
    await session.close();
    await reading;
    return { permissions: options.settings.permissions, said: events.filter((e) => e.kind === "notice").map((e) => e.message) };
  };
  const [inHome, inApp] = [await run(home), await run(path.join(home, "app"))];
  assert.deepEqual([inHome.said, inApp.said], [[HOME_WORDS], []]);
  assert.ok(inHome.permissions.ask.includes("Bash"));
  assert.deepEqual(inApp.permissions.ask, ["SendUserFile"]);
  assert.ok(inApp.permissions.deny.includes("Read(~/.claude/.credentials.json*)"));
});
