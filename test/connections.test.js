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
import { CLEARED, ConnectionRefused, checkAddress, childEnv, cloudIn, connectCommand, connectionRefusal, createConnections, describeReport, LOGIN, MANAGED, OPENROUTER, pinnedSettings, plainEnv, readUserSettings, redact } from "../src/connections.js";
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

test("pinned settings: nothing the project could set is left open, and no key is in them", () => {
  const user = { env: { ANTHROPIC_BASE_URL: "https://mine.example", ANTHROPIC_AUTH_TOKEN: KEY, HTTPS_PROXY: "http://mine:2" }, apiKeyHelper: "" };
  const pins = pinnedSettings({ CLAUDE_CODE_OAUTH_TOKEN: OTHER, ANTHROPIC_BASE_URL: "https://shell.example" }, { kind: "login" }, user);
  assert.equal(pins.env.ANTHROPIC_BASE_URL, "https://mine.example");
  assert.equal(pins.env.HTTPS_PROXY, "http://mine:2");
  assert.equal(pins.env.ANTHROPIC_API_KEY, "");
  assert.ok(!("ANTHROPIC_AUTH_TOKEN" in pins.env), "their own key is left to their own settings");
  assert.ok(!("CLAUDE_CODE_OAUTH_TOKEN" in pins.env), "nor is their login blanked");
  for (const c of [{ kind: "login" }, { kind: "anthropic", key: KEY }, { kind: "openrouter", key: KEY }, { kind: "gateway", address: "https://g.example", header: "bearer", key: KEY }]) {
    const p = pinnedSettings(FULL, c, user);
    assert.ok(!JSON.stringify(p).includes(KEY), c.kind);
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
  assert.deepEqual(readUserSettings({ HOME: root }), NONE);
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
  assert.equal(store.file, file);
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
  const { runId } = (await ask("POST", `/api/sessions/${id}/shell`, { command: "cat .undivided/connections.json" })).json;
  let out = "";
  await new Promise((resolve) => srv.shells.subscribe(id, runId, { onOut: (_, text) => (out += text), onExit: resolve }));
  assert.match(out, /\(key not shown\)/);
  assert.ok(!out.includes(KEY));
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
