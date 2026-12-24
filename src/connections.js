// Connections: what a session runs on. One connection is one credential and the one address it may go to.
//
//   Claude login            the default: Claude Code's own login, and whatever the person's own ~/.claude/settings.json says, as in the terminal
//   Anthropic API key       ANTHROPIC_API_KEY, to Anthropic
//   OpenRouter              the key in ANTHROPIC_AUTH_TOKEN, ANTHROPIC_API_KEY set to nothing, to https://openrouter.ai/api
//   another gateway         an address that speaks Anthropic's format, and a key sent as a bearer token or as x-api-key
//   Bedrock, Vertex, ...    when the environment Undivided was started in turns one on for Claude Code: passed through as it is
//
// How one credential is kept to one address (shown with the real Claude Code in test/connections-proof.test.js):
//   - childEnv() makes the environment of Claude Code's process. It clears every credential, address and cloud switch it knows (CLEARED),
//     then puts back only what the connection is.
//   - Claude Code also reads `env` and `apiKeyHelper` from ~/.claude/settings.json and from a project's .claude/settings.json and
//     settings.local.json, at the start and again when one changes, and lets them win over its environment. So:
//       * with a key of Undivided's, CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST=1 is set: Claude Code then takes the provider, the address, the
//         credentials and the proxy from its environment only, and ignores them in every settings file;
//       * always, pinnedSettings() is passed at the level of `--settings`, which wins over the person's, the project's and the local
//         files. For the Claude login it says again what the person's own settings say, and nothing where they say nothing, so
//         a project cannot name an address, a key, a helper or a proxy. It holds no key, and goes over stdin, not as an argument.
//   - connectionRefusal(): the person's own settings may name a gateway without a key for it, and Claude Code would send it the Claude login; or
//     they may hold a gateway's key while its address is only in the shell, and the key would go to Anthropic. It looks at what will really be in
//     force, and the session is refused instead, in words.
//   - All of this is worked out again each time a Claude Code process starts (src/adapter/claude.js), because the person's settings may have
//     changed since the session was opened.
//   - With a key of Undivided's, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 is set too. Claude Code asks Anthropic about some things of its own
//     (whether fast mode is allowed, for one) with a login it finds on the computer, whatever the session runs on.
//   Not covered: settings an organisation manages on this computer win over all of this (they are the administrator's to set), and a
//   project's hooks and the commands the agent runs may be able to read the key of the process that started them, as in a terminal.
//
// Kept in ~/.undivided/connections.json (0600, in a 0700 folder, replaced whole): { version, inUse, saved: [{ name, kind, address?, header?,
// key | keyFrom }] }. `keyFrom` is the name of an environment variable to read the key from. The file is read each time it is needed, so
// `undivided connect` reaches an Undivided that is running. Reading, changing and replacing it is done under a lock file beside it, since
// they are two processes. When the file is a link, the file it leads to is the one replaced.
//
//   const store = createConnections({ file?, env?, others? });      others: stores whose keys redact() and variables() cover too
//   store.list()          -> { connections: Shown[], inUse, offers: Offer[], problem }   no key is in it, ever
//        Shown { name, kind, words, perUse, builtIn, inUse, problem }     Offer { variable, kind, address?, words }
//   store.resolve(name?)  -> Connection, with its key: for the adapter only. No name: the one in use. Throws ConnectionRefused, in words.
//   store.add(entry), store.use(name), store.remove(name)  -> Promise<list()>
//   store.variables()     -> the environment variables that hold keys (for the terminal panel and the agent to go without)
//   store.redact(value)   -> the same text or object with every saved key taken out, also one removed since this process first saw it
//   store.file            -> the path of the file
//   connectCommand(argv)  -> the exit code of `undivided connect`
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { randomUUID } from "node:crypto";
import { readSecret } from "./auth.js";

export const OPENROUTER = "https://openrouter.ai/api";
export const LOGIN = "Claude login";
export const MANAGED = "CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST";
const QUIET = "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC";

// What Claude Code reads a credential from (https://code.claude.com/docs/en/env-vars, and the names its program holds).
const LOGINS = [
  "CLAUDE_CODE_OAUTH_TOKEN", "CLAUDE_CODE_OAUTH_REFRESH_TOKEN", "CLAUDE_CODE_OAUTH_SCOPES", "CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR",
  "ANTHROPIC_PROFILE", "ANTHROPIC_CONFIG_DIR", "ANTHROPIC_FEDERATION_RULE_ID", "ANTHROPIC_ORGANIZATION_ID", "ANTHROPIC_WORKSPACE_ID", "ANTHROPIC_SERVICE_ACCOUNT_ID",
  "ANTHROPIC_IDENTITY_TOKEN", "ANTHROPIC_IDENTITY_TOKEN_FILE",
];
const KEYS = [
  "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_CUSTOM_HEADERS", "CLAUDE_API_KEY", "CLAUDE_CODE_API_KEY_FILE_DESCRIPTOR",
  "CLAUDE_CODE_GATEWAY_TOKEN", "CLAUDE_CODE_GATEWAY_TOKEN_FILE_DESCRIPTOR", "CLAUDE_CODE_SESSION_ACCESS_TOKEN", "CLAUDE_CODE_WEBSOCKET_AUTH_FILE_DESCRIPTOR",
];
const ADDRESSES = ["ANTHROPIC_BASE_URL", "ANTHROPIC_UNIX_SOCKET", "CLAUDE_CODE_API_BASE_URL", "CLAUDE_CODE_CUSTOM_OAUTH_URL", "CLAUDE_CODE_USE_GATEWAY"];
// The clouds Claude Code can run on: the switch, the name for people, and what is that cloud's alone. The general variables of a cloud
// (AWS_PROFILE, GOOGLE_APPLICATION_CREDENTIALS, ...) are left as they are: Claude Code reads them only with the switch on, and the
// commands an agent runs need them.
const CLOUDS = [
  { provider: "bedrock", name: "Amazon Bedrock", on: "CLAUDE_CODE_USE_BEDROCK", keys: ["AWS_BEARER_TOKEN_BEDROCK"], rest: ["ANTHROPIC_BEDROCK_BASE_URL", "CLAUDE_CODE_SKIP_BEDROCK_AUTH"] },
  { provider: "vertex", name: "Google Vertex AI", on: "CLAUDE_CODE_USE_VERTEX", keys: [], rest: ["ANTHROPIC_VERTEX_BASE_URL", "CLAUDE_CODE_SKIP_VERTEX_AUTH"] },
  { provider: "foundry", name: "Microsoft Foundry", on: "CLAUDE_CODE_USE_FOUNDRY", keys: ["ANTHROPIC_FOUNDRY_API_KEY", "ANTHROPIC_FOUNDRY_AUTH_TOKEN"], rest: ["ANTHROPIC_FOUNDRY_BASE_URL", "ANTHROPIC_FOUNDRY_RESOURCE", "CLAUDE_CODE_SKIP_FOUNDRY_AUTH"] },
  { provider: "mantle", name: "Amazon Bedrock (Mantle)", on: "CLAUDE_CODE_USE_MANTLE", keys: ["AWS_BEARER_TOKEN_BEDROCK"], rest: ["ANTHROPIC_BEDROCK_MANTLE_BASE_URL", "CLAUDE_CODE_SKIP_MANTLE_AUTH"] },
  { provider: "anthropicAws", name: "Claude Platform on AWS", on: "CLAUDE_CODE_USE_ANTHROPIC_AWS", keys: ["ANTHROPIC_AWS_API_KEY"], rest: ["ANTHROPIC_AWS_BASE_URL", "CLAUDE_CODE_SKIP_ANTHROPIC_AWS_AUTH"] },
  { provider: "anthropicGoogleCloud", name: "Claude Platform on Google Cloud", on: "CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD", keys: [], rest: ["ANTHROPIC_GOOGLE_CLOUD_BASE_URL", "CLAUDE_CODE_SKIP_ANTHROPIC_GOOGLE_CLOUD_AUTH"] },
];
const CLOUD_KEYS = [...new Set(CLOUDS.flatMap((c) => c.keys))];
const CLOUD_REST = CLOUDS.flatMap((c) => [c.on, ...c.rest]);
/** Every credential, address and switch that is cleared unless the connection is the one that has it. */
export const CLEARED = [...LOGINS, ...KEYS, ...ADDRESSES, ...CLOUD_KEYS, ...CLOUD_REST, MANAGED];
/** Keys Claude Code does not read, but people keep where Undivided is started. */
const FOREIGN_KEYS = ["OPENROUTER_API_KEY"];

// How a request travels. A proxy, with a certificate of its own to trust, reads every request, so a project may not name one.
const PROXIES = [["HTTPS_PROXY", "https_proxy"], ["HTTP_PROXY", "http_proxy"], ["ALL_PROXY", "all_proxy"], ["NO_PROXY", "no_proxy"]];
const TRUST = ["NODE_EXTRA_CA_CERTS", "NODE_TLS_REJECT_UNAUTHORIZED"];

/** A refusal in words a person can read. No key is ever in the message. */
export class ConnectionRefused extends Error {
  constructor(message, code = "connection") {
    super(message);
    this.name = "ConnectionRefused";
    this.code = code;
  }
}

// What Claude Code takes as "on" for a switch: these four words, and nothing else (read in the program that comes with the Agent SDK 0.3.337).
const on = (v) => typeof v === "string" && ["1", "true", "yes", "on"].includes(v.trim().toLowerCase());
const cloudOf = (provider) => CLOUDS.find((c) => c.provider === provider) ?? null;
/** The cloud an environment turns on for Claude Code, or null. */
export const cloudIn = (env) => CLOUDS.find((c) => on(env?.[c.on])) ?? null;

/** Whether an address is this computer. */
function isLoopback(hostname) {
  const h = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  return h === "localhost" || h.endsWith(".localhost") || h === "::1" || (net.isIPv4(h) && h.startsWith("127."));
}

/** Whether an address is Anthropic's own. */
function isAnthropic(address) {
  try {
    const u = new URL(address);
    return u.protocol === "https:" && (u.hostname === "anthropic.com" || u.hostname.endsWith(".anthropic.com"));
  } catch {
    return false;
  }
}

/** An address as people read it: its host, never a user name, password or query that may be in it. */
function hostOf(address) {
  try {
    return new URL(address).host || "an address of its own";
  } catch {
    return "an address of its own";
  }
}

/**
 * A gateway's address, checked: { address, plain }. `plain`: it is http to another computer, so the key can be read on the way.
 * Claude Code adds /v1/messages itself, so that ending is taken off.
 */
export function checkAddress(text) {
  let u;
  try {
    u = new URL(String(text ?? "").trim());
  } catch {
    throw new ConnectionRefused("That is not an address. One looks like https://gateway.example.com, with the https:// in front.", "address");
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") throw new ConnectionRefused("The address has to start with https:// (or http:// for a gateway on this computer).", "address");
  if (u.username || u.password) throw new ConnectionRefused("The address has a user name or password in it. Leave it out, and give the key in its own place.", "address");
  if (u.search || u.hash) throw new ConnectionRefused("Leave out everything from the ? or # in the address: a key in it would be shown.", "address");
  const address = (u.origin + u.pathname).replace(/\/+$/, "").replace(/\/v1(\/messages)?$/, "");
  return { address, plain: u.protocol === "http:" && !isLoopback(u.hostname) };
}

/** A key, checked: one word an HTTP header can carry. What was given is never in the message. */
export function checkKey(text) {
  const key = typeof text === "string" ? text.trim() : "";
  if (!key) throw new ConnectionRefused("No key was given.", "key");
  if (key.length < 8 || key.length > 4096 || !/^[\x21-\x7e]+$/.test(key)) throw new ConnectionRefused("That does not look like a key: it should be one word, at least 8 letters, digits and signs long.", "key");
  return key;
}

function checkVariable(name, env) {
  if (typeof name !== "string" || !/^[A-Za-z_][A-Za-z0-9_]{0,99}$/.test(name)) throw new ConnectionRefused("That is not the name of an environment variable. If it is the key itself, put it in the place for the key.", "variable");
  // Not repeated back: a key can look like a name.
  if (!env[name]) throw new ConnectionRefused("There is no environment variable of that name where Undivided runs.", "variable");
  return name;
}

function checkName(name) {
  const s = typeof name === "string" ? name.trim() : "";
  if (!s || s.length > 40 || /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(s)) throw new ConnectionRefused("Give the connection a name of 1 to 40 characters.", "name");
  if (/^sk-/i.test(s)) throw new ConnectionRefused("That name looks like a key. Give the connection a name you can show.", "name");
  return s;
}

const KIND_NAMES = { anthropic: "Anthropic API key", openrouter: "OpenRouter", gateway: "Gateway" };
const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();

/** What a connection is, in a sentence. Never a key. */
export function describeConnection(c) {
  if (c.kind === "login") return "Your Claude Code login, as in the terminal.";
  if (c.kind === "cloud") return `${cloudOf(c.provider).name}, as Claude Code is set up where Undivided was started. Billed by use.`;
  const key = c.keyFrom ? `the key in ${c.keyFrom}` : "a key kept on this computer";
  if (c.kind === "anthropic") return `Anthropic directly, with ${key}. Billed by use.`;
  if (c.kind === "openrouter") return `openrouter.ai, with ${key}. Billed by use.`;
  return `${hostOf(c.address)}, with ${key}. Billed by use.${checkAddress(c.address).plain ? " Not encrypted: the key can be read on the way there." : ""}`;
}

/** The person's own Claude Code settings, as far as they are about this: { env, apiKeyHelper }. A file that is not there or does not read is empty. */
export function readUserSettings(env = process.env) {
  try {
    const dir = env.CLAUDE_CONFIG_DIR || path.join(env.HOME || env.USERPROFILE || os.homedir(), ".claude");
    const raw = JSON.parse(fs.readFileSync(path.join(dir, "settings.json"), "utf8"));
    const vars = Object.fromEntries(Object.entries(raw?.env && typeof raw.env === "object" ? raw.env : {}).filter(([, v]) => ["string", "number", "boolean"].includes(typeof v)).map(([k, v]) => [k, String(v)]));
    return { env: vars, apiKeyHelper: typeof raw?.apiKeyHelper === "string" ? raw.apiKeyHelper : "" };
  } catch {
    return { env: {}, apiKeyHelper: "" };
  }
}

/** The proxies and certificates in force: the person's settings win over the environment, as in the terminal. Both spellings of a name get a value. */
function network(env, user) {
  const out = {};
  const say = (k) => user.env[k] || env[k] || "";
  for (const [upper, lower] of PROXIES) {
    out[upper] = say(upper) || say(lower);
    out[lower] = say(lower) || say(upper);
  }
  for (const k of TRUST) out[k] = say(k);
  return out;
}

/**
 * The environment of Claude Code's process for a connection. Pure: a new object from what it is given.
 * `variables` are the names of the variables that hold saved keys; `user` is readUserSettings().
 */
export function childEnv(env, connection = { kind: "login" }, { variables = [], user = { env: {}, apiKeyHelper: "" } } = {}) {
  const out = { ...env };
  for (const k of [...CLEARED, ...FOREIGN_KEYS, ...variables]) delete out[k];
  if (connection.kind === "login") {
    for (const k of LOGINS) if (env[k] !== undefined) out[k] = env[k];
    return out;
  }
  if (connection.kind === "cloud") {
    const cloud = cloudOf(connection.provider);
    for (const k of [cloud.on, ...cloud.keys, ...cloud.rest, "ANTHROPIC_CUSTOM_HEADERS"]) if (env[k] !== undefined) out[k] = env[k];
    return out;
  }
  // A key of Undivided's. Settings files no longer count for the network either, so what the person's own say is put here.
  for (const [k, v] of Object.entries(network(env, user))) if (v) out[k] = v;
  out[MANAGED] = "1";
  out[QUIET] = "1";
  if (connection.kind === "anthropic") {
    out.ANTHROPIC_API_KEY = connection.key;
    return out;
  }
  out.ANTHROPIC_BASE_URL = connection.kind === "openrouter" ? OPENROUTER : connection.address;
  if (connection.kind === "gateway" && connection.header === "x-api-key") out.ANTHROPIC_API_KEY = connection.key;
  else {
    out.ANTHROPIC_AUTH_TOKEN = connection.key;
    out.ANTHROPIC_API_KEY = ""; // set to nothing, not left out: Claude Code then does not look for another
  }
  if (isLoopback(new URL(out.ANTHROPIC_BASE_URL).hostname)) {
    const direct = [out.NO_PROXY, "localhost", "127.0.0.1", "::1"].filter(Boolean).join(",");
    out.NO_PROXY = out.no_proxy = direct; // a gateway on this computer is not asked for through a proxy
  }
  return out;
}

/**
 * The settings that go in at the level of `--settings`, above the person's, the project's and the local files: { apiKeyHelper, env }.
 * No key is ever in it: a key the person's own settings hold is left to them.
 */
export function pinnedSettings(env, connection = { kind: "login" }, user = { env: {}, apiKeyHelper: "" }) {
  const child = childEnv(env, connection, { user });
  const pins = {};
  if (connection.kind === "login" || connection.kind === "cloud") {
    for (const k of [...LOGINS, ...KEYS, ...CLOUD_KEYS]) if (!user.env[k] && !child[k]) pins[k] = "";
    for (const k of CLOUD_REST) pins[k] = user.env[k] ?? child[k] ?? "";
    for (const k of ADDRESSES) pins[k] = "";
    pins.ANTHROPIC_BASE_URL = user.env.ANTHROPIC_BASE_URL ?? "";
    return { apiKeyHelper: user.apiKeyHelper, env: { ...pins, ...network(env, user) } };
  }
  for (const k of [...ADDRESSES, ...CLOUD_REST]) pins[k] = child[k] ?? "";
  const net = network(env, user);
  return { apiKeyHelper: "", env: { ...pins, ...net, NO_PROXY: child.NO_PROXY ?? "", no_proxy: child.no_proxy ?? "", [QUIET]: child[QUIET] } };
}

/**
 * Why a session cannot start on the Claude login or a cloud as things stand now, in a sentence, or null. It is decided from what will be in
 * force: the environment of the process, the person's own settings over it, and the pinned settings over both.
 */
export function connectionRefusal(env, connection = { kind: "login" }, user = { env: {}, apiKeyHelper: "" }) {
  if (connection.kind !== "login" && connection.kind !== "cloud") return null;
  const force = { ...childEnv(env, connection, { user }), ...user.env, ...pinnedSettings(env, connection, user).env };
  if (cloudIn(force)) return null;
  const SETTINGS = "Your Claude Code settings (settings.json in your .claude folder)";
  if (connection.kind === "cloud") return `${SETTINGS} turn ${cloudOf(connection.provider).name} off, so this session would not run on it. Choose another connection, or change those settings.`;
  const has = (k) => !!force[k]?.trim();
  const address = force.ANTHROPIC_BASE_URL;
  const key = has("ANTHROPIC_AUTH_TOKEN") || has("ANTHROPIC_API_KEY") || !!user.apiKeyHelper.trim();
  if (address && !isAnthropic(address)) {
    return key ? null : `${SETTINGS} send requests to ${hostOf(address)} but hold no key for it, so your Claude login would be sent there. Undivided does not do that. Add the gateway and its key as a connection, or take the address out of those settings.`;
  }
  const shell = env.ANTHROPIC_BASE_URL;
  if (!address && shell && !isAnthropic(shell) && (key || has("ANTHROPIC_CUSTOM_HEADERS"))) {
    return `${SETTINGS} hold a key, and the address it belongs to (${hostOf(shell)}) is only in the environment Undivided was started in, which is not used for the Claude login. The key would go to Anthropic instead. Undivided does not do that. Add the gateway and its key as a connection, or put its address in those settings too.`;
  }
  return null;
}

/**
 * What a session runs on, in words, from what Claude Code reports (accountInfo()): { words, differs, perUse }. `differs` is a sentence when
 * that is not what was chosen. Only the four fields named here are read: never an email or an organisation.
 */
export function describeReport(connection, info, user = { env: {}, apiKeyHelper: "" }) {
  const { apiProvider = "firstParty", apiKeySource = "none", tokenSource = "none", subscriptionType = null } = info ?? {};
  const cloud = cloudOf(apiProvider);
  // A helper named above the person's own file is used but not reported, so it counts as soon as their settings have one.
  const helper = connection.kind === "login" && !!user.apiKeyHelper;
  const viaToken = helper || tokenSource === "ANTHROPIC_AUTH_TOKEN" || tokenSource === "apiKeyHelper" || apiKeySource === "apiKeyHelper";
  const viaKey = !viaToken && !!apiKeySource && apiKeySource !== "none" && apiKeySource !== "oauth";
  const consoleLogin = viaKey && /login/i.test(apiKeySource);
  const own = connection.kind === "login" || connection.kind === "cloud" ? user.env.ANTHROPIC_BASE_URL : connection.address;
  const host = own && !isAnthropic(own) ? hostOf(own) : null;
  const plan = typeof subscriptionType === "string" && subscriptionType ? subscriptionType : null;

  let words;
  if (cloud || (apiProvider && apiProvider !== "firstParty")) words = `Running on ${cloud?.name ?? (apiProvider === "gateway" ? "your organisation's gateway" : "another provider")}, billed by use.`;
  else if (connection.kind === "openrouter" && viaToken) words = "Running through OpenRouter with your key, billed by use.";
  else if (viaToken || viaKey) {
    if (consoleLogin) words = "Running on your Claude Console login, billed by use.";
    else if (host) words = `Running through ${host} with a key, billed by use.`;
    else words = "Running on an Anthropic API key, billed by use.";
  } else words = `Running on your Claude login${plan ? ` (${plan})` : ""}${host ? `, through ${host}` : ""}.`;
  // The last check a person can see: a login that goes to an address that is not Anthropic's. connectionRefusal() is there so that it never does.
  const astray = host && apiProvider === "firstParty" && (consoleLogin || (!viaToken && !viaKey));
  if (astray && consoleLogin) words = `Running on your Claude Console login, through ${host}, billed by use.`;

  const fits =
    connection.kind === "login" ? apiProvider === "firstParty" && (consoleLogin || (!viaToken && !viaKey))
    : connection.kind === "cloud" ? apiProvider === connection.provider
    : apiProvider !== "firstParty" ? false
    : connection.kind === "anthropic" || connection.header === "x-api-key" ? viaKey && !consoleLogin
    : viaToken;
  const perUse = !!cloud || apiProvider !== "firstParty" || viaToken || viaKey;
  const chosen = connection.kind === "login" ? "your Claude login" : connection.name;
  const cause = connection.kind === "login" ? " Your own Claude Code settings, or your organisation's, say so." : "";
  if (astray) return { words, differs: `Requests go to ${host}, which is not Anthropic's, and Claude Code reports no key for it: your login may be sent there. Stop this session.`, perUse };
  return { words, differs: fits ? null : `This is not what was chosen, which was ${chosen}.${cause}`, perUse };
}

/** What is known before Claude Code has said anything: what was chosen. The same shape as a session's report. */
export function describeChosen(connection) {
  return { name: connection.name, words: `Set to run on ${connection.kind === "login" ? "your Claude login" : connection.name}. Claude Code has not confirmed it yet.`, differs: null, perUse: connection.kind !== "login" };
}

/** The same value with every key taken out of its text. */
export function redact(value, keys) {
  const list = keys.filter((k) => typeof k === "string" && k.length >= 8);
  if (!list.length) return value;
  const walk = (v) => {
    if (typeof v === "string") return list.reduce((s, k) => (s.includes(k) ? s.split(k).join("(key not shown)") : s), v);
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object" && Object.getPrototypeOf(v) === Object.prototype) return Object.fromEntries(Object.entries(v).map(([k, x]) => [walk(k), walk(x)]));
    return v;
  };
  return walk(value);
}

export const connectionsPath = () => path.join(os.homedir(), ".undivided", "connections.json");

/** One saved entry as this version can use it, or null. */
function savedEntry(e) {
  if (!e || typeof e !== "object" || typeof e.name !== "string" || !Object.hasOwn(KIND_NAMES, e.kind)) return null;
  if (typeof e.key !== "string" && typeof e.keyFrom !== "string") return null;
  try {
    const out = { name: checkName(e.name), kind: e.kind };
    if (e.kind === "gateway") Object.assign(out, { address: checkAddress(e.address).address, header: e.header === "x-api-key" ? "x-api-key" : "bearer" });
    return typeof e.keyFrom === "string" ? { ...out, keyFrom: e.keyFrom } : { ...out, key: checkKey(e.key) };
  } catch {
    return null;
  }
}

const RENAME_RETRY = new Set(["EPERM", "EACCES", "EBUSY"]); // Windows, while another process has the file open (as in auth.js)

const LOCK_STALE_MS = 10_000; // a change takes a few milliseconds: a lock this old was left behind
const LOCK_WAIT_MS = 15_000;
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

/** Whether the process that wrote a lock has gone (its text begins with the process id). */
function holderGone(text) {
  const pid = Number.parseInt(text, 10);
  if (!(pid > 0)) return false; // not written yet: its age decides
  try {
    process.kill(pid, 0);
    return false;
  } catch (e) {
    return e?.code === "ESRCH";
  }
}

/** Takes the lock file at `lock`, waiting for whoever has it: { held(), release() }. Throws the file system's error, or one with the code ELOCKED. */
async function takeLock(lock) {
  const mine = `${process.pid} ${randomUUID()}\n`;
  const look = () => {
    try {
      return { text: fs.readFileSync(lock, "utf8"), age: Date.now() - fs.statSync(lock).mtimeMs };
    } catch {
      return null; // it has gone, or cannot be read just now
    }
  };
  for (const until = Date.now() + LOCK_WAIT_MS; ; await pause(5 + Math.random() * 20)) {
    try {
      fs.writeFileSync(lock, mine, { mode: 0o600, flag: "wx" });
      return { held: () => look()?.text === mine, release: () => void (look()?.text === mine && fs.rmSync(lock, { force: true })) };
    } catch (e) {
      if (e?.code !== "EEXIST" && !RENAME_RETRY.has(e?.code)) throw e;
      if (Date.now() > until) throw e.code === "EEXIST" ? Object.assign(new Error("locked"), { code: "ELOCKED" }) : e;
    }
    const other = look();
    if (!other || !(other.age > LOCK_STALE_MS || holderGone(other.text))) continue;
    // Left behind. It is moved away and looked at again, so that a lock someone else has just taken in its place is not lost.
    const aside = `${lock}.${randomUUID()}`;
    try {
      fs.renameSync(lock, aside);
      if (fs.readFileSync(aside, "utf8") !== other.text) fs.linkSync(aside, lock);
    } catch { /* another process was first */ }
    fs.rmSync(aside, { force: true });
  }
}

export function createConnections({ file = connectionsPath(), env = process.env, others = [] } = {}) {
  const UNREADABLE = `The saved connections in ${file} could not be read. Mend the file, or remove it and add them again.`;

  /** What the file holds: { inUse, saved }. Throws ConnectionRefused when it is there and is not one this version can read. */
  function read() {
    let text;
    try {
      const st = fs.statSync(file);
      if (process.platform !== "win32" && (st.mode & 0o077) !== 0) fs.chmodSync(file, 0o600); // copied or edited by hand: only this person reads it
      text = fs.readFileSync(file, "utf8");
    } catch (e) {
      if (e?.code === "ENOENT") return { inUse: null, saved: [] };
      throw new ConnectionRefused(UNREADABLE, "file");
    }
    let raw;
    try {
      raw = JSON.parse(text);
    } catch {
      throw new ConnectionRefused(UNREADABLE, "file"); // the parser's own message would show a piece of the file
    }
    const saved = raw?.version === 1 && Array.isArray(raw.saved) ? raw.saved.map(savedEntry) : [null];
    if (saved.includes(null)) throw new ConnectionRefused(UNREADABLE, "file");
    return { inUse: typeof raw.inUse === "string" ? raw.inUse : null, saved };
  }

  const unsaved = (e) => new ConnectionRefused(e?.code === "ELOCKED" ? "Another Undivided is changing the connections just now. Nothing changed. Try again." : `The connections could not be saved to ${file} (${e?.code ?? "error"}). Nothing changed.`, "file");

  /** The file to replace: where `file` leads when it is a link (a removed key must not stay there), else `file`. */
  function target() {
    try {
      return fs.realpathSync(file);
    } catch {
      try {
        return path.resolve(path.dirname(file), fs.readlinkSync(file)); // a link to a file that is not there yet
      } catch {
        return file;
      }
    }
  }

  async function write(data, real) {
    const tmp = `${real}.${process.pid}.tmp`;
    try {
      fs.rmSync(tmp, { force: true });
      fs.writeFileSync(tmp, `${JSON.stringify({ version: 1, inUse: data.inUse, saved: data.saved }, null, 2)}\n`, { mode: 0o600, flag: "wx" });
      for (let i = 0; ; i++) {
        try {
          fs.renameSync(tmp, real);
          return;
        } catch (e) {
          if (i >= 20 || !RENAME_RETRY.has(e.code)) throw e;
          await pause(10 * (1 + (i >> 2)));
        }
      }
    } catch (e) {
      fs.rmSync(tmp, { force: true });
      throw unsaved(e);
    }
  }

  /** One change on what the file holds now, with no other process changing it in between. */
  async function changeOnce(fn) {
    let real;
    let lock;
    try {
      const dir = path.dirname(file);
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      if (process.platform !== "win32" && (fs.statSync(dir).mode & 0o077) !== 0) fs.chmodSync(dir, 0o700);
      real = target();
      lock = await takeLock(`${real}.lock`);
    } catch (e) {
      throw unsaved(e);
    }
    try {
      const next = fn(read());
      if (!lock.held()) return false; // this process slept so long that the lock was taken for one left behind
      await write(next, real);
      return true;
    } finally {
      lock.release();
    }
  }

  // One change at a time in this process too.
  let turn = Promise.resolve();
  const change = (fn) => {
    const mine = turn.then(async () => {
      while (!(await changeOnce(fn))) { /* again, on what the file holds by now */ }
      return list();
    });
    turn = mine.catch(() => {});
    return mine;
  };

  /** The connections that need no form: the login, and the cloud this environment turns on. */
  function builtIn() {
    // One that the person's own settings turn off again is not on: they win over the environment.
    const own = readUserSettings(env).env;
    const cloud = CLOUDS.find((c) => on(env[c.on]) && on(own[c.on] ?? env[c.on])) ?? null;
    return [{ name: LOGIN, kind: "login" }, ...(cloud ? [{ name: cloud.name, kind: "cloud", provider: cloud.provider }] : [])];
  }
  /** The one a new session uses when nothing is said: the one chosen; else the cloud the environment turns on, as Claude Code would; else the login. */
  const defaultName = (data) => data.inUse ?? builtIn().at(-1).name;
  const find = (data, name) => [...builtIn(), ...data.saved].find((c) => same(c.name, name)) ?? null;
  const problemOf = (c) => (c.keyFrom && !env[c.keyFrom] ? `Its key is read from ${c.keyFrom}, which is not set where Undivided was started.` : null);

  /** Keys that are in the environment, offered in words. They are used only when someone adds them. */
  function offers(data) {
    const taken = new Set(data.saved.map((c) => c.keyFrom).filter(Boolean));
    const out = [];
    const offer = (variable, kind, what, more = {}) => {
      if (env[variable] && !taken.has(variable)) out.push({ variable, kind, ...more, words: `${variable} is set where Undivided was started. It is not used. You can add it as ${what}.` });
    };
    let address = null;
    try {
      if (env.ANTHROPIC_BASE_URL && !isAnthropic(env.ANTHROPIC_BASE_URL)) address = checkAddress(env.ANTHROPIC_BASE_URL).address;
    } catch { /* not an address that could be saved: only the key is offered, for a gateway */ }
    const ownAddress = env.ANTHROPIC_BASE_URL && !isAnthropic(env.ANTHROPIC_BASE_URL);
    if (ownAddress) {
      const what = address ? `a connection to ${hostOf(address)}` : "a gateway";
      offer("ANTHROPIC_AUTH_TOKEN", "gateway", what, { header: "bearer", ...(address ? { address } : {}) });
      offer("ANTHROPIC_API_KEY", "gateway", what, { header: "x-api-key", ...(address ? { address } : {}) });
    } else {
      offer("ANTHROPIC_API_KEY", "anthropic", "an Anthropic API key");
      offer("ANTHROPIC_AUTH_TOKEN", "gateway", "the key of a gateway", { header: "bearer" });
    }
    offer("OPENROUTER_API_KEY", "openrouter", "an OpenRouter connection");
    return out;
  }

  function list() {
    let data = { inUse: null, saved: [] };
    let problem = null;
    try {
      data = read();
    } catch (e) {
      problem = e instanceof ConnectionRefused ? e.message : UNREADABLE;
    }
    const inUse = defaultName(data);
    const connections = [...builtIn(), ...data.saved].map((c) => ({
      name: c.name,
      kind: c.kind,
      words: describeConnection(c),
      perUse: c.kind !== "login",
      builtIn: c.kind === "login" || c.kind === "cloud",
      inUse: same(c.name, inUse),
      problem: problemOf(c),
    }));
    if (!problem && !connections.some((c) => c.inUse)) problem = `The connection in use, ${inUse}, is not set up where Undivided was started. Choose another.`;
    return { connections, inUse, offers: offers(data), problem };
  }

  function resolve(name) {
    if (name != null && same(name, LOGIN)) return builtIn()[0]; // needs nothing from the file
    const data = read();
    const wanted = name ?? defaultName(data);
    const c = find(data, wanted);
    if (!c) throw new ConnectionRefused(name == null ? `The connection in use, ${wanted}, is not set up where Undivided was started. Choose another under Connections.` : "There is no connection of that name any more. Choose another.", "missing");
    const problem = problemOf(c);
    if (problem) throw new ConnectionRefused(`${c.name}: ${problem[0].toLowerCase()}${problem.slice(1)}`, "variable");
    if (c.kind === "login" || c.kind === "cloud") return c;
    const key = c.keyFrom ? checkKey(env[c.keyFrom]) : c.key;
    seen.add(key);
    return { ...c, key };
  }

  // Every key this process has seen in the file. The file is read again only when it is not the one looked at last.
  const seen = new Set();
  let looked = null;
  function keys() {
    try {
      const st = fs.statSync(file);
      const now = `${st.ino} ${st.size} ${st.mtimeMs}`;
      if (now !== looked) {
        for (const c of read().saved) seen.add(c.key ?? env[c.keyFrom]);
        looked = now;
      }
    } catch { /* not there, or not readable now: what was seen stays */ }
    return [...seen];
  }

  const quiet = () => {
    try {
      return read().saved;
    } catch {
      return [];
    }
  };

  return {
    file,
    list,
    resolve,
    /** Saves a connection: { name?, kind, address?, header?, key? | keyFrom?, allowPlain?, use? }. */
    async add(entry = {}) {
      const { kind } = entry;
      if (typeof kind !== "string" || !Object.hasOwn(KIND_NAMES, kind)) throw new ConnectionRefused("Say what kind of connection it is: an Anthropic API key, OpenRouter or another gateway.", "kind");
      const out = { name: "", kind };
      if (kind === "gateway") {
        const { address, plain } = checkAddress(entry.address);
        if (plain && entry.allowPlain !== true) throw new ConnectionRefused("That address is http, not https: anyone on the way there can read the key and everything the session says. Say that you accept this, or use an https address.", "plain");
        Object.assign(out, { address, header: entry.header === "x-api-key" ? "x-api-key" : "bearer" });
      }
      out.name = checkName(entry.name || (kind === "gateway" ? hostOf(out.address).slice(0, 40) : KIND_NAMES[kind]));
      if (entry.keyFrom != null && entry.keyFrom !== "") {
        out.keyFrom = checkVariable(entry.keyFrom, env);
        checkKey(env[out.keyFrom]);
      } else out.key = checkKey(entry.key);
      return change((data) => {
        if (find(data, out.name) || CLOUDS.some((c) => same(c.name, out.name))) throw new ConnectionRefused(`There is already a connection called ${out.name}. Give this one another name, or remove that one first.`, "name");
        return { inUse: entry.use === true ? out.name : data.inUse, saved: [...data.saved, out] };
      });
    },
    async use(name) {
      return change((data) => {
        const c = find(data, name);
        if (!c) throw new ConnectionRefused("There is no connection of that name.", "missing");
        return { ...data, inUse: c.name };
      });
    },
    async remove(name) {
      return change((data) => {
        const c = find(data, name);
        if (!c) throw new ConnectionRefused("There is no connection of that name.", "missing");
        if (!data.saved.includes(c)) throw new ConnectionRefused(`${c.name} is not one that can be removed.`, "builtin");
        return { inUse: data.inUse && same(data.inUse, c.name) ? null : data.inUse, saved: data.saved.filter((x) => x !== c) };
      });
    },
    variables: () => [...new Set([...quiet().map((c) => c.keyFrom).filter(Boolean), ...others.flatMap((o) => o.variables())])],
    redact: (value) => others.reduce((v, o) => o.redact(v), redact(value, keys())),
  };
}

/** The environment of a command the person or the terminal panel runs: this one, without any credential or address of Claude Code's. */
export function plainEnv(env, variables = []) {
  const out = { ...env };
  for (const k of [...CLEARED, ...FOREIGN_KEYS, ...variables]) delete out[k];
  return out;
}

export const CONNECT_USAGE = `usage: undivided connect                    add a connection (the key is not shown as you type it)
       undivided connect --list             the connections, and the one in use
       undivided connect --use NAME         use it for new sessions
       undivided connect --remove NAME      forget it, and its key
from a script, with the key as one line on standard input:
       undivided connect --kind anthropic|openrouter|gateway [--name NAME] [--address URL] [--header bearer|x-api-key] [--allow-http]
       ... --from-env VARIABLE              keep the name of an environment variable instead of a key
`;

/** One visible line from the terminal, or null when it was ended (Ctrl-C, Ctrl-D). */
function askLine(prompt, input, output) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input, output, terminal: true });
    let answered = false;
    const finish = (v) => {
      if (answered) return;
      answered = true;
      rl.close();
      resolve(v);
    };
    rl.on("SIGINT", () => finish(null));
    rl.on("close", () => finish(null));
    rl.question(prompt, (v) => finish(v.trim()));
  });
}

function parseConnect(argv) {
  const VALUES = { "--use": "use", "--remove": "remove", "--kind": "kind", "--name": "name", "--address": "address", "--header": "header", "--from-env": "keyFrom" };
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const eq = argv[i].startsWith("--") ? argv[i].indexOf("=") : -1;
    const flag = eq > 0 ? argv[i].slice(0, eq) : argv[i];
    if (Object.hasOwn(VALUES, flag)) {
      const v = eq > 0 ? argv[i].slice(eq + 1) : argv[++i];
      if (!v) throw new ConnectionRefused(`${flag} needs a value`, "usage");
      out[VALUES[flag]] = v;
    } else if (flag === "--list") out.list = true;
    else if (flag === "--allow-http") out.allowPlain = true;
    else if (flag === "-h" || flag === "--help") out.help = true;
    // Not repeated back: it may be a key, and what is written here can end up in a log.
    else throw new ConnectionRefused("that is not an option of undivided connect. A key is never given as an argument: other programs could read it there", "usage");
  }
  if (out.header && !["bearer", "x-api-key"].includes(out.header)) throw new ConnectionRefused("--header is bearer or x-api-key", "usage");
  if ([out.list, out.use, out.remove, out.kind || out.name || out.address || out.header || out.keyFrom || out.allowPlain].filter(Boolean).length > 1) throw new ConnectionRefused("one thing at a time: --list, --use, --remove, or adding a connection", "usage");
  return out;
}

/** `undivided connect` and its options. Returns the exit code. */
export async function connectCommand(argv, { input = process.stdin, out = process.stdout, err = process.stderr, store = createConnections() } = {}) {
  let a;
  try {
    a = parseConnect(argv);
  } catch (e) {
    err.write(`Undivided: ${e.message}\n${CONNECT_USAGE}`);
    return 2;
  }
  if (a.help) {
    out.write(CONNECT_USAGE);
    return 0;
  }
  const toAdd = (o) => `To do that: undivided connect --kind ${o.kind} --from-env ${o.variable}${o.address ? ` --address ${o.address}` : ""}${o.header === "x-api-key" ? " --header x-api-key" : ""}`;
  const stopped = () => {
    err.write("Undivided: cancelled, nothing changed\n");
    return 1;
  };
  try {
    if (a.list) {
      const { connections, offers, problem } = store.list();
      for (const c of connections) out.write(`${c.inUse ? "*" : " "} ${c.name}\n    ${c.words}${c.problem ? ` ${c.problem}` : ""}\n`);
      out.write("* is used for new sessions.\n");
      for (const o of offers) out.write(`${o.words} ${toAdd(o)}\n`);
      if (problem) err.write(`Undivided: ${problem}\n`);
      return problem ? 1 : 0;
    }
    if (a.use) {
      const { inUse } = await store.use(a.use);
      out.write(`Undivided: new sessions now use ${inUse}. Sessions that are open keep what they started with.\n`);
      return 0;
    }
    if (a.remove) {
      const { inUse } = await store.remove(a.remove);
      out.write(`Undivided: removed. New sessions use ${inUse}.\n`);
      return 0;
    }
    const typed = !!input.isTTY;
    const entry = { ...a };
    if (typed) {
      if (!entry.kind) {
        for (const o of store.list().offers) err.write(`${o.words} ${toAdd(o)}\n`);
        const pick = await askLine("What is the key for?\n  1  Anthropic (an API key from the Claude Console)\n  2  OpenRouter\n  3  another gateway\n1, 2 or 3: ", input, err);
        if (pick === null) return stopped();
        entry.kind = { 1: "anthropic", 2: "openrouter", 3: "gateway" }[pick];
        if (!entry.kind) throw new ConnectionRefused("That was not 1, 2 or 3.");
      }
      if (entry.kind === "gateway") {
        if (!entry.address) {
          entry.address = await askLine("Its address (such as https://gateway.example.com): ", input, err);
          if (entry.address === null) return stopped();
        }
        if (checkAddress(entry.address).plain && !entry.allowPlain) {
          const yes = await askLine("That address is http, not https: anyone on the way there can read the key and everything the session says.\nUse it all the same? [y/N] ", input, err);
          if (!/^y(es)?$/i.test(yes ?? "")) return stopped();
          entry.allowPlain = true;
        }
        if (!entry.header) {
          const how = await askLine("How does it take the key?\n  1  as a bearer token (most gateways)\n  2  as x-api-key\n1 or 2 [1]: ", input, err);
          if (how === null) return stopped();
          entry.header = how === "2" ? "x-api-key" : "bearer";
        }
      }
      if (!entry.name) {
        const name = await askLine("A name for it (or Enter for the usual one): ", input, err);
        if (name === null) return stopped();
        if (name) entry.name = name;
      }
    } else entry.kind ??= entry.address ? "gateway" : "anthropic";
    if (!entry.keyFrom) {
      entry.key = await readSecret("Key (not shown): ", input, err);
      if (entry.key === null || entry.key.trim() === "") {
        err.write("Undivided: no key given, nothing changed\n");
        return 1;
      }
    }
    if (typed) {
      const yes = await askLine("Use it for new sessions from now on? [Y/n] ", input, err);
      if (yes === null) return stopped();
      entry.use = !/^n/i.test(yes);
    }
    const before = new Set(store.list().connections.map((c) => c.name));
    const { connections, inUse } = await store.add(entry);
    const name = connections.find((c) => !before.has(c.name))?.name ?? "the connection";
    out.write(`Undivided: ${name} is saved on this computer. ${inUse === name ? "New sessions use it." : `To use it: undivided connect --use ${JSON.stringify(name)}`}\n`);
    return 0;
  } catch (e) {
    const why = !(e instanceof ConnectionRefused) ? "that did not work." : e.code === "plain" ? "that address is http, not https: anyone on the way there can read the key and everything the session says. To accept this, add --allow-http." : e.message;
    err.write(`Undivided: ${why}${/nothing changed/i.test(why) ? "" : " Nothing changed."}\n`);
    return 1;
  }
}
