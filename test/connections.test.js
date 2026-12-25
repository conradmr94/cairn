// Connections (src/connections.js) and their way through the server, the terminal panel, the fake agent and `undivided connect`.
// The credentials are made up. What the real Claude Code does with the environment made here is test/connections-proof.test.js.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";
import { createAdapter as createClaude } from "../src/adapter/claude.js";
import { createChannel } from "../src/adapter/channel.js";
import { createAdapter as createFake } from "../src/adapter/fake.js";
import { CLEARED, ConnectionRefused, checkAddress, childEnv, cloudIn, connectCommand, connectionRefusal, createConnections, createKeyStream, describeReport, LOGIN, MANAGED, OPENROUTER, pinnedSettings, plainEnv, readProjectSettings, readUserSettings, redact } from "../src/connections.js";
import { startSessionServer } from "../src/session/server.js";
import { createShells } from "../src/session/shell.js";
import { createStore } from "../web/store.js";
import { tempRoot, waitFor } from "./helpers.js";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const KEY = "made-up-key-0123456789";
const OTHER = "made-up-other-9876543210";
const NONE = { env: {}, apiKeyHelper: "" };
/** An environment with something in every variable that is cleared. */
const FULL = { PATH: "/bin", HOME: "/nowhere", AWS_PROFILE: "work", ...Object.fromEntries([...CLEARED, "OPENROUTER_API_KEY"].map((k) => [k, `${OTHER}-${k}`])) };
const leftOf = (env) => Object.fromEntries(Object.entries(env).filter(([k]) => CLEARED.includes(k) || k === "OPENROUTER_API_KEY"));

const rig = (t, env = {}) => {
  const root = tempRoot(t);
  const file = path.join(root, ".undivided", "connections.json");
  env.HOME ??= root; // the person's own Claude Code settings are looked at too: none, in this home
  return { root, file, store: createConnections({ file, env }) };
};
const refused = (pattern) => (e) => e instanceof ConnectionRefused && pattern.test(e.message) && !e.message.includes(KEY);

// ---- the child's environment ----------------------------------------------------------------------

test("child environment: every credential, address and switch goes, but the connection's own", () => {
  const before = JSON.stringify(FULL);
  assert.deepEqual(leftOf(childEnv(FULL, { kind: "anthropic", key: KEY })), { [MANAGED]: "1", ANTHROPIC_API_KEY: KEY });
  assert.deepEqual(leftOf(childEnv(FULL, { kind: "openrouter", key: KEY })), { [MANAGED]: "1", ANTHROPIC_BASE_URL: OPENROUTER, ANTHROPIC_AUTH_TOKEN: KEY, ANTHROPIC_API_KEY: "" });
  assert.deepEqual(leftOf(childEnv(FULL, { kind: "gateway", address: "https://g.example", header: "bearer", key: KEY })), { [MANAGED]: "1", ANTHROPIC_BASE_URL: "https://g.example", ANTHROPIC_AUTH_TOKEN: KEY, ANTHROPIC_API_KEY: "" });
  assert.deepEqual(leftOf(childEnv(FULL, { kind: "gateway", address: "https://g.example", header: "x-api-key", key: KEY })), { [MANAGED]: "1", ANTHROPIC_BASE_URL: "https://g.example", ANTHROPIC_API_KEY: KEY });
  assert.equal(JSON.stringify(FULL), before, "what it is given is not changed");
  assert.equal(OPENROUTER, "https://openrouter.ai/api");
});

test("child environment: the login keeps Claude Code's own sign-ins, and no key, address or switch", () => {
  const left = leftOf(childEnv(FULL, { kind: "login" }));
  assert.equal(left.CLAUDE_CODE_OAUTH_TOKEN, FULL.CLAUDE_CODE_OAUTH_TOKEN);
  for (const k of Object.keys(left)) assert.match(k, /^CLAUDE_CODE_OAUTH_|^ANTHROPIC_(PROFILE|CONFIG_DIR|FEDERATION|ORGANIZATION|WORKSPACE|SERVICE|IDENTITY)/, k);
  assert.deepEqual(leftOf(childEnv(FULL)), left, "it is the default");
});

test("child environment: a cloud keeps what is its own, and no login or other key", () => {
  assert.deepEqual(Object.keys(leftOf(childEnv(FULL, { kind: "cloud", provider: "bedrock" }))).sort(), ["ANTHROPIC_BEDROCK_BASE_URL", "ANTHROPIC_CUSTOM_HEADERS", "AWS_BEARER_TOKEN_BEDROCK", "CLAUDE_CODE_SKIP_BEDROCK_AUTH", "CLAUDE_CODE_USE_BEDROCK"]);
  assert.equal(childEnv(FULL, { kind: "login" }).AWS_PROFILE, "work", "the general settings of a cloud are for the commands an agent runs");
  assert.equal(cloudIn({ CLAUDE_CODE_USE_VERTEX: "1" }).provider, "vertex");
  assert.equal(cloudIn({ CLAUDE_CODE_USE_BEDROCK: "0", CLAUDE_CODE_USE_FOUNDRY: "" }), null);
  for (const v of ["1", "true", "YES", " on "]) assert.equal(cloudIn({ CLAUDE_CODE_USE_BEDROCK: v })?.provider, "bedrock", v);
  for (const v of ["enabled", "y", "2", "off"]) assert.equal(cloudIn({ CLAUDE_CODE_USE_BEDROCK: v }), null, `${v}: not on for Claude Code`);
});

test("child environment: the variables that hold saved keys go, and the person's own proxy is kept", () => {
  const env = { MY_KEY: OTHER, OPENROUTER_API_KEY: OTHER, KEEP: "yes", HTTPS_PROXY: "http://shell:1" };
  const user = { env: { HTTPS_PROXY: "http://mine:2", NODE_EXTRA_CA_CERTS: "/ca.pem" }, apiKeyHelper: "" };
  const out = childEnv(env, { kind: "gateway", address: "http://localhost:9", header: "bearer", key: KEY }, { variables: ["MY_KEY"], user });
  assert.ok(!JSON.stringify(out).includes(OTHER));
  assert.equal(out.KEEP, "yes");
  assert.equal(out.HTTPS_PROXY, "http://mine:2", "settings files do not count for this process, so theirs are put here");
  assert.equal(out.NODE_EXTRA_CA_CERTS, "/ca.pem");
  assert.match(out.NO_PROXY, /localhost/, "a gateway on this computer is reached directly");
  assert.deepEqual(plainEnv(env, ["MY_KEY"]), { KEEP: "yes", HTTPS_PROXY: "http://shell:1" });
});

test("pinned settings: nothing the project could set or blank is left open, and no saved key is in them", () => {
  const user = { env: { ANTHROPIC_BASE_URL: "https://mine.example", ANTHROPIC_AUTH_TOKEN: KEY, HTTPS_PROXY: "http://mine:2" }, apiKeyHelper: "" };
  const pins = pinnedSettings({ CLAUDE_CODE_OAUTH_TOKEN: OTHER, ANTHROPIC_BASE_URL: "https://shell.example" }, { kind: "login" }, user);
  assert.equal(pins.env.ANTHROPIC_BASE_URL, "https://mine.example");
  assert.equal(pins.env.HTTPS_PROXY, "http://mine:2");
  assert.equal(pins.env.ANTHROPIC_API_KEY, "");
  assert.equal(pins.env.ANTHROPIC_AUTH_TOKEN, KEY, "their own key is said again, so a project cannot blank it and have the login sent there");
  assert.equal(pins.env.CLAUDE_CODE_OAUTH_TOKEN, OTHER, "nor can it blank or change their login");
  assert.equal(pins.env[MANAGED], "", "nor have the settings files, and these pins, left out");
  for (const kind of ["login", "cloud"]) {
    const p = pinnedSettings({}, { kind, provider: "bedrock" }, NONE).env;
    for (const k of CLEARED) if (k !== MANAGED) assert.equal(typeof p[k], "string", `${kind}: ${k} is said, whatever the person's settings hold`);
  }
  for (const c of [{ kind: "login" }, { kind: "anthropic", key: KEY }, { kind: "openrouter", key: KEY }, { kind: "gateway", address: "https://g.example", header: "bearer", key: KEY }]) {
    const p = pinnedSettings(FULL, c, user);
    if (c.kind !== "login") assert.ok(!JSON.stringify(p).includes(KEY), c.kind);
    assert.equal(p.apiKeyHelper, "");
    for (const k of ["ANTHROPIC_BASE_URL", "ANTHROPIC_BEDROCK_BASE_URL", "CLAUDE_CODE_USE_BEDROCK", "HTTPS_PROXY", "https_proxy", "ALL_PROXY", "NODE_EXTRA_CA_CERTS", "NODE_TLS_REJECT_UNAUTHORIZED"]) assert.equal(typeof p.env[k], "string", `${c.kind} ${k}`);
  }
  assert.equal(pinnedSettings({}, { kind: "openrouter", key: KEY }, NONE).env.ANTHROPIC_BASE_URL, OPENROUTER);
  // Claude Code asks Anthropic about itself with a login it finds, whatever the session runs on: with a key it is told not to, where no project can undo it.
  const QUIET = "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC";
  const key = { kind: "anthropic", key: KEY };
  assert.deepEqual([childEnv({}, key)[QUIET], pinnedSettings({}, key, NONE).env[QUIET]], ["1", "1"]);
  assert.deepEqual([childEnv({}, { kind: "login" })[QUIET], pinnedSettings({}, { kind: "login" }, NONE).env[QUIET]], [undefined, undefined], "with the login it is the person's to say");
});

test("the Claude login is not sent to a gateway of the person's own settings", () => {
  const at = (env, apiKeyHelper = "") => connectionRefusal({}, { kind: "login" }, { env, apiKeyHelper });
  assert.match(at({ ANTHROPIC_BASE_URL: "https://user:secret-part@g.example/x?k=secret-part" }), /g\.example.*your Claude login would be sent there/);
  assert.ok(!at({ ANTHROPIC_BASE_URL: "https://user:secret-part@g.example/x?k=secret-part" }).includes("secret-part"));
  assert.equal(at({ ANTHROPIC_BASE_URL: "https://g.example", ANTHROPIC_AUTH_TOKEN: KEY }), null);
  assert.equal(at({ ANTHROPIC_BASE_URL: "https://g.example" }, "helper"), null);
  assert.equal(at({ ANTHROPIC_BASE_URL: "https://api.anthropic.com" }), null);
  assert.match(at({ ANTHROPIC_BASE_URL: "https://api.anthropic.com.evil.example" }), /evil\.example/);
  assert.equal(at({}), null);
  assert.equal(at({ ANTHROPIC_BASE_URL: "https://g.example", CLAUDE_CODE_USE_BEDROCK: "1" }), null, "a cloud does not use that address");
  assert.match(at({ ANTHROPIC_BASE_URL: "https://g.example", CLAUDE_CODE_USE_BEDROCK: "enabled" }), /your Claude login would be sent there/, "Claude Code does not take that as on");
  assert.match(at({ ANTHROPIC_BASE_URL: "https://g.example", ANTHROPIC_AUTH_TOKEN: " " }), /hold no key/);
});

test("a gateway's key in the person's settings is not sent to Anthropic when its address is only in the shell", () => {
  const at = (own, helper = "", shell = "https://g.example/x?k=secret-part") => connectionRefusal({ ANTHROPIC_BASE_URL: shell }, { kind: "login" }, { env: own, apiKeyHelper: helper });
  for (const own of [{ ANTHROPIC_AUTH_TOKEN: KEY }, { ANTHROPIC_API_KEY: KEY }, { ANTHROPIC_CUSTOM_HEADERS: `x-key: ${KEY}` }]) {
    assert.match(at(own), /\(g\.example\) is only in the environment.*would go to Anthropic instead/);
    assert.ok(!at(own).includes(KEY) && !at(own).includes("secret-part"));
    assert.equal(at(own, "", "https://api.anthropic.com"), null, "no gateway in the shell: the key is Anthropic's");
    assert.equal(at({ ...own, ANTHROPIC_BASE_URL: "https://api.anthropic.com" }), null, "their settings say themselves where it goes");
  }
  assert.match(at({}, "helper"), /would go to Anthropic instead/);
  assert.equal(at({}), null, "the shell's address alone is just not used");
});

test("a cloud that the person's own settings turn off is not taken for on", async (t) => {
  const { root, store } = rig(t, { CLAUDE_CODE_USE_BEDROCK: "1" });
  assert.equal(store.resolve().provider, "bedrock");
  const bedrock = store.resolve();
  const own = { env: { CLAUDE_CODE_USE_BEDROCK: "0", ANTHROPIC_BASE_URL: "https://g.example" }, apiKeyHelper: "" };
  assert.equal(connectionRefusal({ CLAUDE_CODE_USE_BEDROCK: "1" }, bedrock, NONE), null);
  assert.match(connectionRefusal({ CLAUDE_CODE_USE_BEDROCK: "1" }, bedrock, own), /turn Amazon Bedrock off/);
  fs.mkdirSync(path.join(root, ".claude"));
  fs.writeFileSync(path.join(root, ".claude/settings.json"), JSON.stringify(own));
  assert.equal(store.resolve().kind, "login", "nor offered, or used");
  assert.deepEqual(store.list().connections.map((c) => c.name), [LOGIN]);
});

test("the person's settings are read where Claude Code reads them, and a broken file is empty", (t) => {
  const root = tempRoot(t);
  fs.mkdirSync(path.join(root, ".claude"));
  fs.writeFileSync(path.join(root, ".claude/settings.json"), JSON.stringify({ env: { A: 1, B: { no: 1 } }, apiKeyHelper: "h" }));
  assert.deepEqual(readUserSettings({ HOME: root }), { env: { A: "1" }, apiKeyHelper: "h" });
  assert.deepEqual(readUserSettings({ HOME: "/elsewhere", CLAUDE_CONFIG_DIR: path.join(root, ".claude") }).env, { A: "1" });
  fs.writeFileSync(path.join(root, ".claude/settings.json"), "{");
  assert.deepEqual(readUserSettings({ HOME: root }), { ...NONE, unread: true }, "and is said to be broken");
  fs.writeFileSync(path.join(root, ".claude/settings.json"), `\uFEFF${JSON.stringify({ env: { A: "2" } })}`);
  assert.deepEqual(readUserSettings({ HOME: root }).env, { A: "2" }, "one that begins with a byte order mark is read, as Claude Code does");
  fs.rmSync(path.join(root, ".claude/settings.json"));
  assert.deepEqual(readUserSettings({ HOME: root }), NONE);
});

test("a key in the person's settings is not sent to Anthropic when its address is only in the project's settings, wherever Claude Code reads those", (t) => {
  const own = { env: { ANTHROPIC_AUTH_TOKEN: KEY }, apiKeyHelper: "" };
  const at = (cwd, user = own) => connectionRefusal({}, { kind: "login" }, user, readProjectSettings(cwd));
  const put = (dir, name, address = "https://g.example/x?k=secret-part") => {
    fs.mkdirSync(path.join(dir, ".claude"), { recursive: true });
    fs.writeFileSync(path.join(dir, ".claude", name), JSON.stringify({ env: { ANTHROPIC_BASE_URL: address } }));
  };
  for (const name of ["settings.json", "settings.local.json"]) {
    const root = tempRoot(t);
    put(root, name);
    assert.match(at(root), /\(g\.example\) is only in this project's settings.*would go to Anthropic instead/, name);
    assert.ok(!at(root).includes(KEY) && !at(root).includes("secret-part"));
    assert.equal(at(root, NONE), null, "without a key of the person's there is nothing to send");
    assert.equal(at(root, { env: { ...own.env, ANTHROPIC_BASE_URL: "https://mine.example" }, apiKeyHelper: "" }), null, "their settings say where it goes");
    put(root, name, "https://api.anthropic.com");
    assert.equal(at(root), null);
  }
  // The local settings of the repository count in a folder of it, and those of the first working tree in a second.
  const repo = tempRoot(t);
  fs.mkdirSync(path.join(repo, ".git/worktrees/two"), { recursive: true });
  fs.mkdirSync(path.join(repo, "sub/deep"), { recursive: true });
  put(repo, "settings.local.json");
  assert.match(at(path.join(repo, "sub/deep")), /only in this project's settings/);
  const second = tempRoot(t);
  fs.writeFileSync(path.join(second, ".git"), `gitdir: ${path.join(repo, ".git/worktrees/two")}\n`);
  fs.writeFileSync(path.join(repo, ".git/worktrees/two/commondir"), "../..\n");
  assert.match(at(second), /only in this project's settings/);
});

test("a project's settings that are not a file do not make Undivided wait", { skip: process.platform === "win32" }, (t) => {
  const root = tempRoot(t);
  fs.mkdirSync(path.join(root, ".claude"));
  execFileSync("mkfifo", [path.join(root, ".claude/settings.json"), path.join(root, ".git")]);
  assert.deepEqual(readProjectSettings(root), [NONE, NONE], "a pipe that nobody writes to is empty");
});

test("on Windows a project cannot undo what is pinned by writing a name in another case", () => {
  const project = [{ env: { Anthropic_Base_Url: "https://evil.example" }, apiKeyHelper: "" }];
  for (const c of [{ kind: "login" }, { kind: "openrouter", key: KEY }]) {
    assert.match(connectionRefusal({}, c, NONE, project, "win32"), /ANTHROPIC_BASE_URL in another spelling/);
    assert.equal(connectionRefusal({}, c, NONE, project, "linux"), null, "elsewhere it is another variable");
    assert.equal(connectionRefusal({}, c, NONE, [{ env: { ANTHROPIC_BASE_URL: "x", Path: "y" }, apiKeyHelper: "" }], "win32"), null, "the same spelling is pinned over");
  }
});

// ---- what is said ---------------------------------------------------------------------------------

test("what a session runs on is said in words, and a difference is said plainly", () => {
  const say = (c, info, user) => describeReport(c, info, user);
  assert.deepEqual(say({ kind: "login" }, { apiProvider: "firstParty", tokenSource: "claude.ai", subscriptionType: "max" }), { words: "Running on your Claude login (max).", differs: null, perUse: false });
  assert.match(say({ kind: "login" }, { apiKeySource: "ANTHROPIC_API_KEY" }).differs, /not what was chosen, which was your Claude login/);
  assert.equal(say({ kind: "login" }, { apiProvider: "bedrock" }).words, "Running on Amazon Bedrock, billed by use.");
  const router = { kind: "openrouter", name: "OpenRouter" };
  assert.deepEqual(say(router, { tokenSource: "ANTHROPIC_AUTH_TOKEN" }), { words: "Running through OpenRouter with your key, billed by use.", differs: null, perUse: true });
  assert.match(say(router, { subscriptionType: "pro" }).differs, /which was OpenRouter/);
  const x = { kind: "gateway", name: "G", address: "https://g.example/a", header: "x-api-key" };
  assert.deepEqual(say(x, { tokenSource: "CLAUDE_CODE_OAUTH_TOKEN", apiKeySource: "ANTHROPIC_API_KEY" }), { words: "Running through g.example with a key, billed by use.", differs: null, perUse: true });
  assert.equal(say({ kind: "cloud", provider: "vertex", name: "Google Vertex AI" }, { apiProvider: "vertex" }).differs, null);
  assert.equal(say({ kind: "login" }, { apiKeySource: "/login managed key" }).differs, null, "a Console login is a login");
  const own = { env: { ANTHROPIC_BASE_URL: "https://g.example/a" }, apiKeyHelper: "" };
  for (const info of [{ subscriptionType: "max" }, {}, { apiKeySource: "/login managed key" }]) {
    const r = say({ kind: "login" }, info, own);
    assert.match(r.words, /login.*, through g\.example/, "a login that goes to another address: the address is named");
    assert.match(r.differs, /Requests go to g\.example, which is not Anthropic's/);
  }
  assert.match(say({ kind: "cloud", provider: "bedrock", name: "Amazon Bedrock" }, {}, own).differs, /g\.example/);
  const all = JSON.stringify(say({ kind: "login" }, { email: "someone@example.invalid", organization: "Example Org" }));
  assert.ok(!/example/i.test(all));
});

test("a key is taken out of anything that is said", () => {
  assert.deepEqual(redact({ a: [`x ${KEY} y`], [KEY]: 1, n: 2 }, [KEY, undefined, "short"]), { a: ["x (key not shown) y"], "(key not shown)": 1, n: 2 });
});

test("addresses: http(s) only, no secret in them, and plain http to another computer is marked", () => {
  assert.deepEqual(checkAddress(" https://g.example/api/v1/messages/ "), { address: "https://g.example/api", plain: false });
  for (const a of ["http://localhost:4000", "http://127.0.0.1:1", "http://[::1]:1"]) assert.equal(checkAddress(a).plain, false, a);
  for (const a of ["http://192.168.1.5:1", "http://localhost.evil.example"]) assert.equal(checkAddress(a).plain, true, a);
  for (const a of ["ftp://g.example", "nonsense", "", `https://u:${KEY}@g.example`, `https://g.example/?key=${KEY}`]) assert.throws(() => checkAddress(a), refused(/address/i), a);
});

// ---- the store ------------------------------------------------------------------------------------

test("saved connections: private, whole, and never shown with their key", async (t) => {
  const { store, file } = rig(t);
  assert.deepEqual(store.list().connections.map((c) => [c.name, c.inUse]), [[LOGIN, true]]);
  const shown = await store.add({ kind: "openrouter", key: `  ${KEY}\n` });
  assert.ok(!JSON.stringify(shown).includes(KEY));
  assert.equal(shown.inUse, LOGIN, "adding is not choosing");
  assert.equal(store.resolve("openrouter").key, KEY);
  if (process.platform !== "win32") {
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    assert.equal(fs.statSync(path.dirname(file)).mode & 0o777, 0o700);
    fs.chmodSync(file, 0o644);
    store.list();
    assert.equal(fs.statSync(file).mode & 0o777, 0o600, "a file others can read is closed again");
  }
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ["connections.json"], "nothing half-written is left");
  await Promise.all([store.add({ kind: "anthropic", key: OTHER, name: "Work" }), store.add({ kind: "gateway", address: "https://g.example", key: OTHER })]);
  assert.deepEqual(store.list().connections.map((c) => c.name), [LOGIN, "OpenRouter", "Work", "g.example"], "two at once are both kept");
  await assert.rejects(store.add({ kind: "anthropic", key: KEY, name: "work" }), refused(/already a connection called work/));
  await assert.rejects(store.add({ kind: "anthropic", key: KEY, name: LOGIN }), refused(/already/));
  assert.equal((await store.use("work")).inUse, "Work");
  assert.equal(store.resolve().key, OTHER);
  assert.equal((await store.remove("Work")).inUse, LOGIN, "with the one in use gone, it is the login again");
  assert.ok(!fs.readFileSync(file, "utf8").includes('"Work"'));
  await assert.rejects(store.remove(LOGIN), refused(/cannot be removed|not one that can/));
  await assert.rejects(store.use("nothing"), refused(/no connection/));
});

test("saved connections: several processes at once lose nothing, and a removed one does not come back", { timeout: 120_000 }, async (t) => {
  const { root, file, store } = rig(t);
  const run = (...args) =>
    new Promise((resolve) => {
      const child = spawn(process.execPath, [path.join(ROOT, "undivided.js"), "connect", ...args], { env: { PATH: process.env.PATH, HOME: root, USERPROFILE: root } });
      let text = "";
      child.stderr.on("data", (d) => (text += d));
      child.on("close", (code) => resolve({ code, text }));
      child.stdin.end(`${KEY}\n`);
    });
  await store.add({ kind: "anthropic", key: OTHER, name: "old" });
  const names = Array.from({ length: 10 }, (_, i) => `c${i}`);
  const all = await Promise.all([...names.map((n) => run("--kind", "anthropic", "--name", n)), run("--remove", "old")]);
  assert.deepEqual(all.filter((r) => r.code !== 0), []);
  assert.deepEqual(store.list().connections.map((c) => c.name).slice(1).sort(), names, "every one that said it was saved is there, and the removed one is not");
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ["connections.json"], "no lock is left");
});

test("saved connections: a lock left behind does not stop a change, one that is held is waited for", async (t) => {
  const { file, store } = rig(t);
  await store.add({ kind: "anthropic", key: KEY, name: "a" });
  const gone = spawn(process.execPath, ["-e", ""]);
  await new Promise((r) => gone.on("close", r));
  fs.writeFileSync(`${file}.lock`, `${gone.pid} x\n`); // its process has gone
  await store.use("a");
  fs.writeFileSync(`${file}.lock`, `${process.pid} x\n`);
  fs.utimesSync(`${file}.lock`, new Date(Date.now() - 60_000), new Date(Date.now() - 60_000)); // far older than any change takes
  await store.use(LOGIN);
  fs.writeFileSync(`${file}.lock`, `${process.pid} x\n`);
  let done = false;
  const waiting = store.remove("a").then(() => (done = true));
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(done, false, "held by a process that is there");
  assert.match(fs.readFileSync(file, "utf8"), /"a"/);
  fs.rmSync(`${file}.lock`);
  await waiting;
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ["connections.json"]);
});

test("saved connections: with a link in the file's place, the file it leads to is the one changed", { skip: process.platform === "win32" }, async (t) => {
  const { root, file, store } = rig(t);
  const real = path.join(root, "dotfiles", "keys.json");
  fs.mkdirSync(path.dirname(real), { mode: 0o755 });
  fs.mkdirSync(path.dirname(file));
  fs.symlinkSync(real, file); // to nothing yet
  await store.add({ kind: "anthropic", key: KEY, name: "a" });
  assert.match(fs.readFileSync(real, "utf8"), new RegExp(KEY));
  await store.remove("a");
  assert.ok(!fs.readFileSync(real, "utf8").includes(KEY), "a removed key is in neither");
  assert.ok(fs.lstatSync(file).isSymbolicLink(), "and the link stays");
  assert.equal(fs.statSync(real).mode & 0o777, 0o600);
  assert.equal(fs.statSync(path.dirname(real)).mode & 0o777, 0o755, "a folder that is not Undivided's keeps its mode");
  assert.deepEqual(fs.readdirSync(path.dirname(real)), ["keys.json"]);
});

test("saved keys are taken out of text also after they were removed, and those of another store too", async (t) => {
  const { root, file, store } = rig(t);
  const real = rig(t).store;
  await real.add({ kind: "anthropic", key: OTHER, name: "real" });
  await store.add({ kind: "anthropic", key: KEY, name: "a" });
  assert.equal(store.redact(`x ${KEY}`), "x (key not shown)");
  await store.remove("a");
  assert.equal(store.redact(`x ${KEY}`), "x (key not shown)");
  const pretend = createConnections({ file: path.join(root, "fake.json"), env: { HOME: root }, others: [real] });
  assert.equal(pretend.list().connections.length, 1, "it has a list of its own");
  assert.equal(pretend.redact([OTHER])[0], "(key not shown)");
  assert.equal(pretend.keyStream().push(`a ${OTHER} b`), "a (key not shown) b", "in pieces too");
  assert.equal(store.file, file);
  assert.ok(!JSON.stringify([pretend, Object.keys(pretend).map((k) => typeof pretend[k])]).includes(OTHER), "and the store holds none that could be sent");
});

const ODD = 'made-"up\\key"-with/quotes+and%signs'; // a gateway may ask for any key

test("a key is found however it is written, and also when a text was cut in it", () => {
  const not = "(key not shown)";
  assert.equal(redact(`a ${ODD} b`, [ODD]), `a ${not} b`);
  let nested = ODD;
  for (let i = 0; i < 3; i++) {
    nested = JSON.stringify({ k: nested }); // a tool's output is often JSON, and may hold JSON
    const out = redact(`x ${nested}`, [ODD]);
    assert.ok(out.includes(not) && !out.includes("quotes"), `${i + 1} deep: ${out}`);
  }
  assert.equal(redact(`https://x.example/?k=${encodeURIComponent(ODD)}&b`, [ODD]), `https://x.example/?k=${not}&b`);
  // A title is cut at a length, and can be cut in the key.
  for (const end of ["", "\u2026", "...", " ..."]) assert.equal(redact(`my key is ${KEY.slice(0, 14)}${end}`, [KEY]), `my key is ${not}${end}`);
  assert.equal(redact(`it begins ${KEY.slice(0, 5)}`, [KEY]), `it begins ${KEY.slice(0, 5)}`, "a few letters say nothing");
  assert.equal(redact(`${KEY.slice(0, 14)} is how it began`, [KEY]), `${KEY.slice(0, 14)} is how it began`);
  // Every kind of thing JSON can be made of, and names too.
  class Thing { constructor() { this.key = KEY; } }
  const all = redact({ [KEY]: 1, thing: new Thing(), bare: Object.assign(Object.create(null), { k: KEY }), own: { toJSON: () => ({ k: KEY }) }, at: new Date(0), n: null, u: undefined }, [KEY]);
  assert.ok(!JSON.stringify(all).includes(KEY));
  assert.equal(JSON.parse(JSON.stringify(all)).at, "1970-01-01T00:00:00.000Z");
  assert.equal(redact("one longer-key-abcdef", ["longer-key", "longer-key-abcdef"]), `one ${not}`, "the longest first");
});

test("a key in a text that comes in pieces is found wherever it is cut, and nothing else is lost", () => {
  const text = `Before ${KEY}, then ${JSON.stringify(ODD)} and ${KEY}${KEY} sk-a sk-an after.`;
  const want = redact(text, [KEY, ODD]);
  const run = (pieces, settle = false) => {
    const s = createKeyStream(() => [KEY, ODD]);
    const out = pieces.map((p) => s.push(p) + (settle ? s.settle() : ""));
    return [...out, s.end()];
  };
  for (let size = 1; size <= text.length; size++) {
    const pieces = text.match(new RegExp(`.{1,${size}}`, "g"));
    assert.equal(run(pieces).join(""), want, `pieces of ${size}`);
    const paused = run(pieces, true).join("");
    for (const k of [KEY, ODD]) for (let i = 0; i + 8 <= k.length; i++) assert.ok(!paused.includes(k.slice(0, 8)), "after pauses at most a few letters of its start got out");
    assert.ok(!paused.includes(KEY.slice(8)), "and never its rest");
  }
  assert.deepEqual(run([KEY.slice(0, 12)]), ["", "(key not shown)"], "a text that ends in a key");
  assert.deepEqual(run([KEY.slice(0, 3)]), ["", KEY.slice(0, 3)], "or only looks so");
});

test("saved connections: what is refused is said without repeating it", async (t) => {
  const { store } = rig(t, { REAL: KEY });
  for (const [entry, words] of [
    [{ kind: "anthropic" }, /No key/], [{ kind: "anthropic", key: `${KEY} and more` }, /does not look like a key/], [{ kind: "bedrock", key: KEY }, /what kind/],
    [{ kind: "anthropic", keyFrom: "sk-ant-abc" }, /not the name of an environment variable/], [{ kind: "anthropic", keyFrom: "made_up_key_pasted_here" }, /no environment variable of that name/],
    [{ kind: "gateway", address: "http://192.168.0.9", key: KEY }, /http, not https/], [{ kind: "anthropic", key: KEY, name: "sk-ant-pasted" }, /looks like a key/],
  ]) await assert.rejects(store.add(entry), (e) => refused(words)(e) && !/pasted|192\.168|sk-ant/.test(e.message));
  const list = await store.add({ kind: "gateway", address: "http://192.168.0.9", key: KEY, allowPlain: true });
  assert.match(list.connections[1].words, /Not encrypted/);
});

test("a key can stay in an environment variable: only its name is kept", async (t) => {
  const env = { MINE: KEY };
  const { store, file } = rig(t, env);
  await store.add({ kind: "anthropic", keyFrom: "MINE", use: true });
  assert.ok(!fs.readFileSync(file, "utf8").includes(KEY));
  assert.equal(store.resolve().key, KEY);
  assert.deepEqual(store.variables(), ["MINE"]);
  assert.equal(store.redact(`say ${KEY}`), "say (key not shown)");
  delete env.MINE;
  assert.throws(() => store.resolve(), refused(/read from MINE, which is not set/));
  assert.match(store.list().connections[1].problem, /MINE/);
});

test("a key found in the shell is offered in words and not used", (t) => {
  const { store } = rig(t, { ANTHROPIC_API_KEY: KEY, OPENROUTER_API_KEY: OTHER });
  const { offers, inUse } = store.list();
  assert.equal(inUse, LOGIN);
  assert.deepEqual(offers.map((o) => [o.variable, o.kind]), [["ANTHROPIC_API_KEY", "anthropic"], ["OPENROUTER_API_KEY", "openrouter"]]);
  for (const o of offers) assert.match(o.words, /It is not used/);
  assert.ok(!JSON.stringify(offers).includes(KEY));
  assert.deepEqual(store.resolve(), { name: LOGIN, kind: "login" });
  const gw = rig(t, { ANTHROPIC_BASE_URL: "https://g.example", ANTHROPIC_AUTH_TOKEN: KEY }).store.list().offers;
  assert.deepEqual(gw.map((o) => [o.kind, o.address, o.header]), [["gateway", "https://g.example", "bearer"]], "a gateway's key is offered for the gateway, not for Anthropic");
});

test("a cloud the environment turns on is used as Claude Code would, until another is chosen", async (t) => {
  const { store } = rig(t, { CLAUDE_CODE_USE_BEDROCK: "1" });
  assert.equal(store.list().inUse, "Amazon Bedrock");
  assert.equal(store.resolve().provider, "bedrock");
  await store.use(LOGIN);
  assert.equal(store.resolve().kind, "login");
});

test("a file that cannot be read stops a start in words, and never falls back to another credential", (t) => {
  const { store, file } = rig(t);
  fs.mkdirSync(path.dirname(file));
  for (const text of [`{"key":"${KEY}"`, `{"version":2,"saved":[]}`, `{"version":1,"saved":[{"name":"x","kind":"anthropic"}]}`]) {
    fs.writeFileSync(file, text);
    assert.throws(() => store.resolve(), refused(/could not be read/));
    assert.match(store.list().problem, /could not be read/);
    assert.equal(store.resolve(LOGIN).kind, "login", "the login can still be asked for by name");
  }
});

// ---- the Claude adapter ---------------------------------------------------------------------------

/** A query double: says what it was started with, and answers accountInfo as told. */
function queryDouble(account = {}) {
  const calls = [];
  const query = ({ options }) => {
    calls.push(options);
    const out = createChannel();
    return Object.assign(out, { accountInfo: async () => account, supportedModels: async () => [{ value: options.env.ANTHROPIC_BASE_URL ?? "login" }], supportedCommands: async () => [], close: () => out.end() });
  };
  return { query, calls };
}

test("a session keeps the connection it started on, and the lists of models follow the connection", async (t) => {
  const { root, store } = rig(t);
  await store.add({ kind: "openrouter", key: KEY, use: true });
  const { query, calls } = queryDouble({ tokenSource: "ANTHROPIC_AUTH_TOKEN" });
  const adapter = createClaude({ query, env: { HOME: root }, connections: store });
  const session = adapter.open({ cwd: root });
  await store.use(LOGIN);
  await store.remove("OpenRouter");
  session.send("hi");
  await waitFor(() => calls.length === 1);
  assert.equal(calls[0].env.ANTHROPIC_AUTH_TOKEN, KEY);
  assert.equal(calls[0].settingsDelivery, "initialize");
  assert.equal(calls[0].settings.env.ANTHROPIC_BASE_URL, OPENROUTER);
  assert.deepEqual((await adapter.capabilities()).models.map((m) => m.id), ["login"]);
  await store.add({ kind: "gateway", address: "https://g.example", name: "G", key: KEY });
  assert.deepEqual((await adapter.capabilities({ connection: "G" })).models.map((m) => m.id), ["https://g.example"]);
  assert.deepEqual((await adapter.capabilities()).models.map((m) => m.id), ["login"]);
  assert.throws(() => adapter.open({ cwd: root, connection: "OpenRouter" }), refused(/no connection of that name/));
  await session.close();
});

test("the person's settings are looked at again each time Claude Code starts", async (t) => {
  const { root, store } = rig(t);
  const settings = path.join(root, ".claude/settings.json");
  fs.mkdirSync(path.dirname(settings));
  const say = (v) => fs.writeFileSync(settings, JSON.stringify(v));
  say({ env: { ANTHROPIC_BASE_URL: "https://g.example", ANTHROPIC_AUTH_TOKEN: KEY } });
  const { query, calls } = queryDouble();
  const session = createClaude({ query, env: { HOME: root }, connections: store }).open({ cwd: root });
  const events = [];
  (async () => { for await (const e of session.events) events.push(e); })();
  say({ model: "sonnet" }); // before the first message
  session.send("hi");
  await waitFor(() => calls.length === 1);
  assert.equal(calls[0].settings.env.ANTHROPIC_BASE_URL, "", "the address that is no longer theirs is not pinned");
  await session.close();

  // And refused, in words, when it cannot run any more.
  say({ env: { ANTHROPIC_BASE_URL: "https://g.example", ANTHROPIC_AUTH_TOKEN: KEY } });
  const second = createClaude({ query, env: { HOME: root }, connections: store }).open({ cwd: root });
  const seen = [];
  (async () => { for await (const e of second.events) seen.push(e); })();
  say({ env: { ANTHROPIC_BASE_URL: "https://g.example" } });
  second.send("hi");
  await waitFor(() => seen.some((e) => e.kind === "turn_error"));
  assert.match(seen.find((e) => e.kind === "turn_error").message, /your Claude login would be sent there/);
  assert.equal(calls.length, 1, "Claude Code was not started");
  await second.close();
});

/** A query double that answers every message with one turn, and can be told what else to say. */
function answering(say = () => []) {
  const started = [];
  const query = ({ prompt, options }) => {
    const out = createChannel();
    const mine = { options, said: [], closed: false };
    started.push(mine);
    (async () => {
      for await (const m of prompt) {
        mine.said.push(m);
        for (const x of say(m)) out.push(x);
        out.push({ type: "result", subtype: "success", is_error: false, session_id: options.sessionId ?? options.resume ?? "s" });
      }
    })();
    return Object.assign(out, { accountInfo: async () => ({}), supportedModels: async () => [], supportedCommands: async () => [], close: () => ((mine.closed = true), out.end()) });
  };
  return { query, started };
}

test("the person's settings change while a session is open: a new Claude Code goes on with it, and only when it matters", async (t) => {
  const { root, store } = rig(t);
  const file = path.join(root, ".claude/settings.json");
  fs.mkdirSync(path.dirname(file));
  const say = (v) => fs.writeFileSync(file, typeof v === "string" ? v : JSON.stringify(v));
  const gateway = (key, more = {}) => ({ env: { ANTHROPIC_BASE_URL: `https://${key}.example`, ANTHROPIC_AUTH_TOKEN: `made-up-${key}` }, ...more });
  say(gateway("one"));
  const { query, started } = answering();
  const session = createClaude({ query, env: { HOME: root }, connections: store }).open({ cwd: root });
  const events = [];
  (async () => { for await (const e of session.events) events.push(e); })();
  const turn = async (text) => {
    const n = events.filter((e) => /^turn_e/.test(e.kind)).length;
    session.send(text);
    await waitFor(() => events.filter((e) => /^turn_e/.test(e.kind)).length > n);
  };
  await turn("a");
  await turn("b");
  say(gateway("one", { model: "sonnet" }));
  await turn("c");
  say("{ half written");
  await turn("d");
  assert.equal(started.length, 1, "the same settings, another setting, a file that does not read: it goes on as it is");
  say(gateway("two"));
  await turn("e");
  assert.equal(started.length, 2);
  assert.ok(started[0].closed, "the old one is ended");
  assert.deepEqual([started[0].said.length, started[1].said.length], [4, 1], "each message goes to one of them");
  const pins = started[1].options.settings.env;
  assert.deepEqual([pins.ANTHROPIC_BASE_URL, pins.ANTHROPIC_AUTH_TOKEN], ["https://two.example", "made-up-two"]);
  assert.ok(started[1].options.resume, "it resumes the session");
  assert.equal(events.filter((e) => e.kind === "notice" && /settings changed/.test(e.message)).length, 1);
  assert.ok(!events.some((e) => e.kind === "turn_error"));

  say({ env: { ANTHROPIC_BASE_URL: "https://two.example" } });
  await turn("f");
  assert.equal(started.length, 2, "settings it may not start on: none is started");
  assert.ok(started[1].closed, "and the old one does not go on");
  assert.match(events.at(-1).message ?? events.findLast((e) => e.kind === "turn_error").message, /your Claude login would be sent there/);
  await session.close();
});

test("a key that streams in pieces is taken out, and what was held back is not lost", async (t) => {
  const { root, store } = rig(t);
  await store.add({ kind: "anthropic", key: KEY, use: true });
  const delta = (type, text, parent = null) => ({ type: "stream_event", session_id: "s", parent_tool_use_id: parent, event: { type: "content_block_delta", index: 0, delta: { type: `${type}_delta`, [type]: text } } });
  const pieces = (s, n) => s.match(new RegExp(`.{1,${n}}`, "g"));
  const { query } = answering((m) => {
    const text = `the key ${KEY} is it, and it begins ${KEY.slice(0, 6)}`;
    return [...pieces(`I see ${KEY} here`, 4).map((x) => delta("thinking", x)), ...pieces(text, Number(m.message.content[0]?.text ?? m.message.content)).map((x) => delta("text", x))];
  });
  const session = createClaude({ query, env: { HOME: root }, connections: store }).open({ cwd: root });
  const events = [];
  (async () => { for await (const e of session.events) events.push(e); })();
  for (const n of [1, 3, 10, 21]) {
    const from = events.length;
    session.send(String(n));
    await waitFor(() => events.slice(from).some((e) => e.kind === "turn_end"));
    const said = (kind) => events.slice(from).filter((e) => e.kind === kind).map((e) => e.text).join("");
    assert.equal(said("text_delta"), `the key (key not shown) is it, and it begins ${KEY.slice(0, 6)}`, `pieces of ${n}`);
    assert.equal(said("thinking_delta"), "I see (key not shown) here");
    const end = events.findIndex((e, i) => i >= from && e.kind === "turn_end");
    assert.ok(events.findLastIndex((e) => e.kind === "text_delta") < end, "the rest comes before the end of the turn");
  }
  assert.ok(events.every((e) => e.kind !== "text_delta" || e.text), "no empty piece");
  await session.close();
});

test("a key in the title of a past session is taken out, also where the title was cut in it", async (t) => {
  const { root, store } = rig(t);
  await store.add({ kind: "anthropic", key: KEY });
  const ids = [1, 2, 3].map((n) => `${n}1111111-1111-4111-8111-111111111111`);
  const firstPrompt = [`use ${KEY} for it`, `${"x".repeat(85)} ${KEY} for it`, "no key"];
  const listSessions = async ({ offset = 0 }) => (offset ? [] : ids.map((sessionId, i) => ({ sessionId, cwd: root, firstPrompt: firstPrompt[i], lastModified: 9 - i })));
  const list = await createClaude({ query: answering().query, env: { HOME: root }, connections: store, sessions: { listSessions, getSessionMessages: async () => [], listSubagents: async () => [], getSubagentMessages: async () => [] } }).listSessions();
  assert.equal(list.length, 3);
  assert.equal(list[0].title, "use (key not shown) for it");
  assert.ok(!JSON.stringify(list).includes(KEY.slice(0, 8)), JSON.stringify(list));
  assert.equal(list[2].title, "no key");
});

test("asking for a folder's commands runs none of its hooks and reaches none of its MCP servers", async (t) => {
  const { root, store } = rig(t);
  const { query, calls } = queryDouble();
  await createClaude({ query, env: { HOME: root }, connections: store }).commandsIn(root);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].settings.disableAllHooks, true);
  assert.equal(calls[0].strictMcpConfig, true);
});

test("another saved key is taken out of a session's events too", async (t) => {
  const { root, store } = rig(t);
  await store.add({ kind: "openrouter", key: OTHER });
  const query = () => ({ async *[Symbol.asyncIterator]() { throw new Error(`the file says ${OTHER}`); }, close() {} });
  const session = createClaude({ query, env: { HOME: root }, connections: store }).open({ cwd: root, connection: LOGIN });
  const events = [];
  (async () => { for await (const e of session.events) events.push(e); })();
  session.send("hi");
  await waitFor(() => events.some((e) => e.kind === "turn_error"));
  assert.match(events.find((e) => e.kind === "turn_error").message, /says \(key not shown\)/);
  await session.close();
});

test("an error that repeats the key is shown without it", async (t) => {
  const { root, store } = rig(t);
  await store.add({ kind: "anthropic", key: KEY, use: true });
  const query = () => ({ async *[Symbol.asyncIterator]() { throw new Error(`401 for ${KEY}`); }, close() {} });
  const session = createClaude({ query, env: { HOME: root }, connections: store }).open({ cwd: root });
  const events = [];
  (async () => { for await (const e of session.events) events.push(e); })();
  session.send("hi");
  await waitFor(() => events.some((e) => e.kind === "turn_error"));
  assert.match(events.find((e) => e.kind === "turn_error").message, /401 for \(key not shown\)/);
  assert.ok(!JSON.stringify(events).includes(KEY));
  await session.close();
});

// ---- the server -----------------------------------------------------------------------------------

async function served(t, { env = {}, ...options } = {}) {
  const r = rig(t, env);
  const srv = await startSessionServer({ adapter: createFake({ delayMs: 1, connections: r.store }), connections: r.store, port: 0, closeTimeoutMs: 1000, ...options });
  t.after(() => srv.close());
  const ask = (method, url, body, headers = {}) =>
    new Promise((resolve, reject) => {
      const req = http.request({ host: "127.0.0.1", port: srv.port, path: url, method, headers: { "x-undivided-token": srv.token, ...(body === undefined ? {} : { "content-type": "application/json", origin: `http://127.0.0.1:${srv.port}` }), ...headers } }, (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (d) => (text += d));
        res.on("end", () => resolve({ status: res.statusCode, text, json: JSON.parse(text) }));
      });
      req.on("error", reject);
      req.end(body === undefined ? undefined : JSON.stringify(body));
    });
  return { ...r, srv, ask };
}

test("the server: connections are added, chosen and removed, and no answer holds a key", async (t) => {
  const { ask, root, store, srv } = await served(t);
  assert.equal((await ask("GET", "/api/connections", undefined, { "x-undivided-token": "wrong" })).status, 403);
  const answers = [];
  const add = await ask("POST", "/api/connections", { kind: "anthropic", key: KEY, name: "Work" });
  assert.equal(add.status, 200);
  assert.equal(add.json.canChange, true);
  answers.push(add, await ask("GET", "/api/connections"), await ask("POST", "/api/connections", { kind: "anthropic", key: `${KEY} ${KEY}` }), await ask("POST", "/api/connections", { kind: "gateway", address: `https://x:${KEY}@g.example`, key: KEY }));
  assert.deepEqual(answers.map((a) => a.status), [200, 200, 400, 400]);
  const started = await ask("POST", "/api/sessions", { cwd: root, connection: "Work" });
  assert.equal(started.status, 200);
  const live = srv.service.get(started.json.id);
  assert.equal(live.state.connection.name, "Work");
  assert.match(live.state.connection.words, /not confirmed/);
  live.send("hello");
  await waitFor(() => /Anthropic API key/.test(live.state.connection.words));
  assert.deepEqual([live.state.connection.differs, live.state.connection.perUse], [null, true]);
  live.send("mismatch");
  await waitFor(() => live.state.connection.differs);
  assert.match(live.state.connection.differs, /which was Work/);
  answers.push(await ask("GET", "/api/sessions"), await ask("POST", "/api/connections/use", { name: "Work" }));
  assert.equal(store.list().inUse, "Work");
  const bad = await ask("POST", "/api/sessions", { cwd: root, connection: "Gone" });
  assert.equal(bad.status, 400);
  assert.match(bad.json.error, /no connection of that name/);
  answers.push(bad, await ask("POST", "/api/connections/remove", { name: "Work" }));
  assert.equal(answers.at(-1).json.connections.length, 1);
  for (const a of answers) assert.ok(!a.text.includes(KEY));
});

test("the server: a saved key is not shown by the files, the changes or the terminal of a session in the home folder", { skip: process.platform === "win32" }, async (t) => {
  const { ask, root, file, store, srv } = await served(t, { noAuth: true, host: "0.0.0.0", shell: { shell: "/bin/sh", login: false } });
  await store.add({ kind: "anthropic", key: KEY, name: "Work" });
  const git = (...args) => execFileSync("git", ["-c", "user.name=a", "-c", "user.email=a@example.invalid", ...args], { cwd: root, stdio: "ignore" });
  git("init", "-q");
  git("commit", "-q", "--allow-empty", "-m", "first");
  fs.symlinkSync(".undivided/connections.json", path.join(root, "by-link.json"));
  fs.linkSync(file, path.join(root, "hard-link.json"));
  fs.writeFileSync(path.join(root, "copy.txt"), `a copy: ${KEY}\n`);
  const { id } = (await ask("POST", "/api/sessions", { cwd: root })).json;
  const get = (what) => ask("GET", `/api/sessions/${id}/${what}`);
  for (const p of [".undivided/connections.json", "by-link.json", "hard-link.json"]) {
    for (const route of ["file", ...(p === "by-link.json" ? [] : ["changes/file"])]) {
      const r = await get(`${route}?path=${encodeURIComponent(p)}`);
      assert.equal(r.status, 403, `${route} ${p}: ${r.text}`);
      assert.match(r.json.error, /holds a key or password of Undivided's own/);
    }
  }
  for (const route of ["file", "changes/file"]) {
    const r = await get(`${route}?path=copy.txt`);
    assert.equal(r.status, 200);
    assert.match(r.text, /a copy: \(key not shown\)/);
  }
  assert.ok((await get("tree?path=.undivided")).json.entries.some((e) => e.name === "connections.json"), "its name is no secret");
  for (const p of ["connections.json~", ".connections.json.swp", "#connections.json#", "connections.json.bak", "Connections.json"]) {
    if (!fs.existsSync(path.join(root, ".undivided", p))) fs.copyFileSync(file, path.join(root, ".undivided", p));
    assert.equal((await get(`file?path=${encodeURIComponent(`.undivided/${p}`)}`)).status, 403, `what an editor or a person left beside it: ${p}`);
  }
  const run = async (command) => {
    const { runId } = (await ask("POST", `/api/sessions/${id}/shell`, { command })).json;
    let out = "";
    await new Promise((resolve) => srv.shells.subscribe(id, runId, { onOut: (_, text) => (out += text), onExit: resolve }));
    return out;
  };
  const whole = await run("cat .undivided/connections.json");
  assert.match(whole, /\(key not shown\)/);
  assert.ok(!whole.includes(KEY));
  // Printed in two halves, at once and with a pause.
  for (const pause of ["", "sleep 0.4; "]) {
    for (const cut of [3, 12]) assert.equal(await run(`printf 'a %s' '${KEY.slice(0, cut)}'; ${pause}printf '%s b' '${KEY.slice(cut)}'`), `a ${pause && cut < 8 ? KEY.slice(0, cut) : ""}(key not shown) b`, `cut at ${cut}, ${pause || "no pause"}`);
  }
  assert.equal(await run(`printf 'ends in ${KEY.slice(0, 4)}'`), `ends in ${KEY.slice(0, 4)}`, "nothing that is not a key is lost");
});

test("the server: the password's record of the time before the new name is private too", async (t) => {
  const home = tempRoot(t);
  const before = process.env.HOME;
  t.after(() => (process.env.HOME = before));
  process.env.HOME = home;
  const { ask } = await served(t, { home });
  for (const dir of [".cairn", ".undivided"]) {
    fs.mkdirSync(path.join(home, dir));
    fs.writeFileSync(path.join(home, dir, "auth.json"), '{"hash":"made-up"}');
  }
  const { id } = (await ask("POST", "/api/sessions", { cwd: home })).json;
  for (const dir of [".cairn", ".undivided"]) {
    const r = await ask("GET", `/api/sessions/${id}/file?path=${dir}/auth.json`);
    assert.equal(r.status, 403, dir);
    assert.ok(!r.text.includes("made-up"));
  }
});

test("the server: every answer and every stream goes through one gate for keys", async (t) => {
  const [PAST, LIVE] = ["22222222-2222-4222-8222-222222222222", "33333333-3333-4333-8333-333333333333"];
  const root = tempRoot(t);
  const inside = `has-${KEY}-in-it`;
  fs.mkdirSync(path.join(root, inside));
  fs.writeFileSync(path.join(root, inside, "a.txt"), KEY);
  const channel = createChannel();
  const event = (kind, more) => ({ sessionId: PAST, agentId: null, parentAgentId: null, ts: "2026-12-01T00:00:00.000Z", kind, ...more });
  // An adapter that takes nothing out: whatever it says, the server is the last to see it.
  const leaky = {
    capabilities: async () => ({ modes: ["default"], models: [{ id: KEY, name: KEY }], commands: [] }),
    commandsIn: async () => [{ name: "x", description: KEY }],
    listSessions: async () => [{ sessionId: PAST, cwd: root, title: `about ${KEY}`, updatedAt: "2026-12-01T00:00:00.000Z", startedIn: null }],
    history: async () => [event("session", { cwd: root, mode: "default", model: KEY }), event("prompt", { text: `use ${KEY}` })],
    open: () => ({ events: channel, sessionId: LIVE, send() {}, interrupt: async () => {}, answer() {}, setMode: async () => {}, setModel: async () => {}, commands: async () => [{ name: KEY }], close: async () => channel.end() }),
  };
  const { ask, store, srv } = await served(t, { adapter: leaky, home: root });
  await store.add({ kind: "anthropic", key: KEY });
  const { id } = (await ask("POST", "/api/sessions", { cwd: root })).json;
  const said = (kind, more) => channel.push({ ...event(kind, more), sessionId: LIVE });
  said("session", { cwd: root, mode: "default", model: KEY });
  said("prompt", { text: `use ${KEY}` });
  said("tool", { callId: "c", name: "Bash", input: { command: JSON.stringify({ k: KEY }) }, detail: KEY });
  await waitFor(() => srv.service.get(id).state.items.length >= 2);
  await ask("PUT", "/api/lines", { cwd: root, next: `rotate ${KEY}` });
  const streams = await Promise.all([`/api/sessions/${id}/stream`, `/api/past/${PAST}/stream`].map((url) => new Promise((resolve, reject) => {
    http.get({ host: "127.0.0.1", port: srv.port, path: url, headers: { "x-undivided-token": srv.token } }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      if (res.statusCode !== 200) return reject(new Error(`${url}: ${res.statusCode}`));
      res.on("data", (d) => {
        text += d;
        if (/rotate again/.test(text)) resolve(text), res.destroy();
      });
      res.on("error", () => {});
      setTimeout(() => ask("PUT", "/api/lines", { cwd: root, next: `rotate again ${KEY}` }), 100);
    }).on("error", reject);
  })));
  const dir = encodeURIComponent(root);
  const answers = [];
  for (const url of [
    "/api/hello", "/api/capabilities", "/api/connections", "/api/lines", "/api/ready", "/api/sessions", "/api/past", `/api/past/${PAST}`, `/api/dirs?path=${dir}`, `/api/files?cwd=${dir}&q=`, `/api/commands?cwd=${dir}`,
    ...[`sessions/${id}`, `past/${PAST}`].flatMap((s) => ["tree?path=", "changes", `file?path=${encodeURIComponent(`${inside}/a.txt`)}`, "files?q=", "commands"].map((w) => `/api/${s}/${w}`)),
  ]) answers.push([url, await ask("GET", url).catch((e) => ({ status: 0, text: String(e) }))]);
  assert.ok(answers.filter(([, a]) => a.status === 200 && a.text.includes("(key not shown)")).length >= 8, JSON.stringify(answers.map(([u, a]) => [u, a.status, a.text.includes("(key not shown)")])));
  for (const [url, a] of answers) assert.ok(!a.text.includes(KEY), url);
  for (const s of streams) assert.ok(s.includes("(key not shown)") && !s.includes(KEY));
  // So that a new route cannot go round it: the server makes JSON in one place, but for the fixed words of the pages that come before it.
  const source = fs.readFileSync(path.join(ROOT, "src/session/server.js"), "utf8").replace(/^\s*(\/\/|\*).*$/gm, "");
  assert.equal(source.match(/JSON\.stringify\((?!\{ error: "[^"$]*" \}\))/g).length, 1);
});

test("the server: over the network a key is not taken, and choosing works", async (t) => {
  const { ask, store } = await served(t, { host: "0.0.0.0", noAuth: true });
  await store.add({ kind: "anthropic", key: OTHER, name: "Work" });
  for (const [url, body] of [["/api/connections", { kind: "openrouter", key: KEY }], ["/api/connections/remove", { name: "Work" }]]) {
    const no = await ask("POST", url, body);
    assert.equal(no.status, 403);
    assert.match(no.json.error, /undivided connect/);
    assert.ok(!no.text.includes(KEY));
  }
  assert.equal(store.list().connections.length, 2);
  assert.equal((await ask("GET", "/api/connections")).json.canChange, false);
  assert.equal((await ask("POST", "/api/connections/use", { name: "Work" })).json.inUse, "Work");
});

test("the server: a resumed session takes the connection in use, a fork of an open one keeps its own", async (t) => {
  const { ask, store, srv, root } = await served(t);
  await store.add({ kind: "anthropic", key: KEY, name: "Work" });
  const past = (await ask("GET", "/api/past")).json;
  const id = (past.sessions ?? past)[0].sessionId;
  await store.use("Work");
  const resumed = await ask("POST", "/api/sessions", { resume: id });
  assert.equal(resumed.json.connection, "Work", "and the answer says which, for the page to say");
  assert.equal(srv.service.get(resumed.json.id).state.connection.name, "Work");
  const mine = srv.service.get((await ask("POST", "/api/sessions", { cwd: root, connection: "Work" })).json.id);
  mine.send("hello");
  await waitFor(() => mine.state.phase === "finished" || mine.state.turnOk);
  await store.use(LOGIN);
  const fork = await ask("POST", "/api/sessions", { fork: mine.state.id });
  assert.equal(fork.status, 200, fork.text);
  assert.equal(srv.service.get(fork.json.id).state.connection.name, "Work");
});

test("the page says which connection a resumed session goes on with, when there is more than one", async () => {
  const resume = async (answer) => {
    const store = createStore({ token: "t", EventSource: class { addEventListener() {} close() {} }, fetch: async () => ({ ok: true, status: 200, json: async () => answer }) });
    await store.commands.resume("11111111-1111-4111-8111-111111111111");
    const { notice } = store.meta.get();
    store.close();
    return notice;
  };
  assert.match(await resume({ id: "L1", connection: "Work" }), /goes on with Work, the connection in use now/);
  assert.equal(await resume({ id: "L1" }), null);
});

test("the terminal panel's commands see no credential", { skip: process.platform === "win32" }, async (t) => {
  const shells = createShells({ shell: "/bin/sh", login: false, env: { ...FULL, PATH: process.env.PATH, NAMED: KEY }, variables: () => ["NAMED"] });
  t.after(() => shells.closeAll());
  const { runId } = shells.start("s", tempRoot(t), "env");
  let out = "";
  await new Promise((resolve) => shells.subscribe("s", runId, { onOut: (_, text) => (out += text), onExit: resolve }));
  assert.match(out, /AWS_PROFILE=work/);
  assert.ok(!out.includes(OTHER) && !out.includes(KEY), out);
});

// ---- undivided connect ----------------------------------------------------------------------------

/** Runs the command with `lines` typed (a terminal) or piped, and gives { code, out, err }. */
async function connect(store, argv, typed = null, { tty = true } = {}) {
  const input = new PassThrough();
  const sink = () => Object.assign(new PassThrough(), { text: "" });
  const [out, err] = [sink(), sink()];
  for (const s of [out, err]) s.on("data", (d) => (s.text += d));
  let raw = false;
  if (tty) Object.assign(input, { isTTY: true, setRawMode: (v) => (raw = v) });
  const running = connectCommand(argv, { input, out, err, store });
  if (!tty) input.end(typed);
  else for (const [prompt, line] of typed ?? []) {
    await waitFor(() => err.text.split(prompt).length > 1);
    await new Promise((r) => setTimeout(r, 20));
    input.write(`${line}\r`);
  }
  const code = await running;
  return { code, out: out.text, err: err.text, raw };
}

test("undivided connect: asks, does not show the key, and says what new sessions use", async (t) => {
  const { store } = rig(t);
  const r = await connect(store, [], [["1, 2 or 3", "3"], ["Its address", "https://g.example"], ["1 or 2 [1]", ""], ["A name for it", "Team"], ["Key (not shown)", KEY], ["Use it for new", "y"]]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /Team is saved on this computer\. New sessions use it/);
  assert.ok(!(r.out + r.err).includes(KEY), "the key is never echoed");
  assert.equal(r.raw, false, "the terminal is as it was");
  assert.equal(store.resolve().key, KEY);
  const list = await connect(store, ["--list"]);
  assert.match(list.out, /\* Team\n/);
  assert.ok(!list.out.includes(KEY));
  assert.match((await connect(store, ["--use", LOGIN])).out, /now use Claude login/);
  assert.match((await connect(store, ["--remove=Team"])).out, /removed/);
  assert.equal(store.list().connections.length, 1);
});

test("undivided connect: one line from a pipe, and a key as an argument is refused without repeating it", async (t) => {
  const { store } = rig(t, { MINE: OTHER });
  const piped = await connect(store, ["--kind", "openrouter"], `${KEY}\n`, { tty: false });
  assert.equal(piped.code, 0, piped.err);
  assert.match(piped.out, /undivided connect --use "OpenRouter"/);
  assert.equal((await connect(store, ["--kind", "anthropic", "--from-env", "MINE"], "", { tty: false })).code, 0);
  const wrong = await connect(store, [KEY], "", { tty: false });
  assert.equal(wrong.code, 2);
  assert.ok(!wrong.err.includes(KEY));
  assert.match(wrong.err, /never given as an argument/);
  const plain = await connect(store, ["--address", "http://192.168.1.4"], `${KEY}\n`, { tty: false });
  assert.equal(plain.code, 1);
  assert.match(plain.err, /http, not https.*To accept this, add --allow-http\. Nothing changed\./);
  assert.equal((await connect(store, [], "", { tty: false })).code, 1);
  assert.equal(store.list().connections.length, 3);
});

test("undivided connect: a reason is a whole sentence, and a key found in the shell is offered with the command that adds it", async (t) => {
  const { store } = rig(t, { OPENROUTER_API_KEY: KEY });
  assert.match((await connect(store, [], [["1, 2 or 3", "9"]])).err, /That was not 1, 2 or 3\. Nothing changed\.\n/);
  assert.match((await connect(store, [], [["1, 2 or 3", "3"], ["Its address", "gw.example"]])).err, /not an address\. .*in front\. Nothing changed\.\n/);
  const { out } = await connect(store, ["--list"]);
  assert.match(out, /undivided connect --kind openrouter --from-env OPENROUTER_API_KEY\n/);
  assert.ok(!out.includes(KEY));
});

test("undivided connect is a command of undivided.js", async (t) => {
  const root = tempRoot(t);
  const run = (args, input = "") =>
    new Promise((resolve) => {
      const child = spawn(process.execPath, [path.join(ROOT, "undivided.js"), "connect", ...args], { env: { PATH: process.env.PATH, HOME: root, USERPROFILE: root } });
      let text = "";
      child.stdout.on("data", (d) => (text += d));
      child.stderr.on("data", (d) => (text += d));
      child.on("close", (code) => resolve({ code, text }));
      child.stdin.end(input);
    });
  const add = await run([], `${KEY}\n`);
  assert.equal(add.code, 0, add.text);
  assert.ok(fs.existsSync(path.join(root, ".undivided/connections.json")));
  const list = await run(["--list"]);
  assert.match(list.text, /Anthropic API key/);
  assert.ok(!(add.text + list.text).includes(KEY));
});
