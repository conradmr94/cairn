// Shared by the LAN login tests: real servers started from the command line on a port the system picks (--port 0, read
// from the startup output), each with a HOME and state folder of its own, and a plain HTTP client that can say which
// Host and cookie it comes with.
import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import fs from "node:fs";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { tempRoot, waitFor } from "./helpers.js";

export const BIN = path.join(path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."), "undivided.js");
export const LAN = "192.168.1.20";
export const PASSWORD = "correct horse 7";
export const TOKEN_META = /name="undivided-token"/;

/** Kills the background servers whose pids are noted in a run's state folder. */
function reap(dir) {
  const state = path.join(dir, "state");
  let notes = [];
  try { notes = fs.readdirSync(state).filter((f) => /^undivided-\d+\.json$/.test(f)); } catch { /* no state folder */ }
  for (const f of notes) {
    try { process.kill(JSON.parse(fs.readFileSync(path.join(state, f), "utf8")).pid, "SIGKILL"); } catch { /* gone */ }
  }
}

/** A temp folder; whatever a test started with it is killed before it is removed (hooks run in the order added). */
export function tempDir(t) {
  let dir;
  t.after(() => reap(dir));
  dir = tempRoot(t);
  return dir;
}

export function env(dir) {
  const home = path.join(dir, "home");
  fs.mkdirSync(home, { recursive: true });
  const e = { ...process.env, HOME: home, USERPROFILE: home, UNDIVIDED_STATE_DIR: path.join(dir, "state") };
  // A tiny base delay, so tests that send many wrong passwords are not locked out for long; limiter tests set their own.
  e.UNDIVIDED_LOGIN_DELAY_MS ??= "1";
  delete e.HOMEDRIVE;
  delete e.HOMEPATH;
  return e;
}

/** `undivided password` with the password piped in. */
export function setPassword(dir, pw) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [BIN, "password"], { env: env(dir), stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    const timer = setTimeout(() => { child.kill(); reject(new Error("undivided password did not exit")); }, 20000);
    child.on("close", (code) => { clearTimeout(timer); code === 0 ? resolve() : reject(new Error(`undivided password failed: ${out}`)); });
    child.stdin.on("error", () => {});
    child.stdin.end(`${pw}\n`);
  });
}

/** Runs the server in the foreground. `done` resolves with the result on exit; `stop()` kills it. */
export function run(t, dir, args) {
  const child = spawn(process.execPath, [BIN, "--fake", "--no-open", "--foreground", ...args], { stdio: ["ignore", "pipe", "pipe"], env: env(dir) });
  const r = { out: "", err: "", code: undefined, child };
  child.stdout.setEncoding("utf8").on("data", (d) => (r.out += d));
  child.stderr.setEncoding("utf8").on("data", (d) => (r.err += d));
  r.done = new Promise((resolve) => child.on("close", (code) => { r.code = code; resolve(r); }));
  r.stop = async () => { if (r.code === undefined) child.kill("SIGKILL"); await r.done; };
  t.after(() => { if (r.code === undefined) child.kill("SIGKILL"); });
  return r;
}

/** The port in the first URL a server prints. */
export const portOf = (text) => Number(/https?:\/\/[^\s/]+:(\d+)/.exec(text)?.[1]);

/** Waits until a run has printed a URL, and returns its port. */
export async function listening(r) {
  await waitFor(() => r.code !== undefined || portOf(r.out), { timeoutMs: 8000 });
  assert.equal(r.code, undefined, `it keeps running: ${r.out}${r.err}`);
  return portOf(r.out);
}

/** Starts Undivided on 0.0.0.0 (password set first unless `password` is null) and waits for its address. */
export async function startLan(t, { dir = tempDir(t), port = 0, password = PASSWORD, extra = [] } = {}) {
  if (password !== null) await setPassword(dir, password);
  const r = run(t, dir, ["--host", "0.0.0.0", ...extra, "--port", String(port)]);
  return { r, child: r.child, port: await listening(r), dir };
}

/** One request to 127.0.0.1:port saying it is for `hostName`. Resolves status, headers, body and parsed JSON. */
/** A different loopback source address on every call: one client per wrong password, so a test that sends many does not
 *  run into the per-client limit. */
let sourceCounter = 0;
export const freshSource = () => `127.8.${(sourceCounter >> 8) & 255}.${(++sourceCounter & 255) || 1}`;

export function call(port, method, urlPath, { hostName = LAN, headers = {}, json, form, cookie, origin = true, rawBody, from } = {}) {
  return new Promise((resolve, reject) => {
    const host = `${hostName}:${port}`;
    let data = rawBody;
    const h = { Host: host };
    if (origin) h.Origin = `http://${host}`;
    if (json !== undefined) { data = JSON.stringify(json); h["Content-Type"] = "application/json"; }
    if (form !== undefined) { data = new URLSearchParams(form).toString(); h["Content-Type"] = "application/x-www-form-urlencoded"; }
    if (data !== undefined && !headers["Transfer-Encoding"]) h["Content-Length"] = Buffer.byteLength(data);
    if (cookie) h.Cookie = cookie;
    const req = http.request({ host: "127.0.0.1", port, method, path: urlPath, headers: { ...h, ...headers }, ...(from ? { localAddress: from, agent: false } : {}) }, (res) => {
      let body = "";
      res.setEncoding("utf8").on("data", (d) => (body += d)).on("end", () => {
        let parsed = null;
        try { parsed = JSON.parse(body); } catch { /* not JSON */ }
        resolve({ status: res.statusCode, headers: res.headers, body, json: parsed });
      });
    });
    req.on("error", reject);
    if (data !== undefined) req.write(data);
    req.end();
  });
}

/** The cookie a response sets: its full text, `name=value` pair, name and value. */
export function cookieOf(res) {
  const raw = [].concat(res.headers["set-cookie"] ?? [])[0];
  if (!raw) return null;
  const pair = raw.split(";")[0];
  const eq = pair.indexOf("=");
  return { raw, pair, name: pair.slice(0, eq), value: pair.slice(eq + 1) };
}

/** Signs in over `hostName`; resolves the cookie. */
export async function login(port, hostName = LAN, password = PASSWORD) {
  const res = await call(port, "POST", "/login", { hostName, form: { password } });
  assert.equal(res.status, 303, `sign-in succeeds: ${res.status} ${res.body.slice(0, 200)}`);
  const c = cookieOf(res);
  assert.ok(c, "a cookie is set");
  return c;
}

/** Signed in as `cookie`: loads the page, reads the token, and returns helpers that send both. */
export async function member(port, cookie, hostName = LAN) {
  const page = await call(port, "GET", "/", { hostName, cookie: cookie.pair });
  assert.equal(page.status, 200, `the page loads once signed in: ${page.status} ${page.body.slice(0, 200)}`);
  const token = /<meta name="undivided-token" content="([^"]+)">/.exec(page.body)?.[1];
  assert.ok(token, "the page carries the token");
  const headers = { "X-Undivided-Token": token };
  return {
    token,
    get: (p) => call(port, "GET", p, { hostName, cookie: cookie.pair, headers }),
    post: (p, json) => call(port, "POST", p, { hostName, cookie: cookie.pair, headers, json }),
  };
}

/** Opens a session's SSE stream. Resolves once the response starts (or the connection fails), with the status, the text
 *  of every frame so far, and `ended` once the stream is over. */
export function openStream(port, id, { hostName = LAN, cookie } = {}) {
  return new Promise((resolve, reject) => {
    const s = { text: "", status: 0, ended: false, close: () => req.destroy() };
    const host = `${hostName}:${port}`;
    const headers = { Host: host, Origin: `http://${host}`, ...(cookie ? { Cookie: cookie.pair } : {}) };
    const req = http.get({ host: "127.0.0.1", port, path: `/api/sessions/${id}/stream`, headers }, (res) => {
      s.status = res.statusCode;
      res.setEncoding("utf8").on("data", (d) => (s.text += d));
      res.on("end", () => (s.ended = true));
      res.on("close", () => (s.ended = true));
      resolve(s);
    });
    req.on("error", (e) => { s.ended = true; if (e.code === "ECONNRESET") resolve(s); else reject(e); });
  });
}

/** True while the server answers /api/hello. */
export const alive = async (port) => (await call(port, "GET", "/api/hello")).status === 200;
