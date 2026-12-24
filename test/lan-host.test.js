// LAN host mode, the no-auth path: `undivided --host ADDR --no-auth` serves another device on the network; plain `undivided` does not.
//
//   S1  default unchanged: 127.0.0.1 only, an IP-literal Host is refused
//   S2  full remote flow over a LAN Host: page, token, new session, prompt, live stream, continue
//   S3  LAN Host rules: unknown names refused, this machine's names accepted, Origin must match Host
//   S4  guard rails: no login and no --no-auth refuses to start, --no-auth alone is a usage error, the warning and the
//       URLs are printed, `undivided status` and `undivided stop` find an instance started with --host
//
// Every run passes --fake and --no-open, and its HOME and state folder are temp dirs of its own.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createAdapter } from "../src/adapter/fake.js";
import { startSessionServer } from "../src/session/server.js";
import { tempRoot, waitFor } from "./helpers.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BIN = path.join(ROOT, "undivided.js");
const FAKE_LAN = "192.168.1.20";
const ip = realLanIp();

/** This machine's first non-loopback IPv4 address, or null where it has none. */
function realLanIp() {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list ?? []) if ((a.family === "IPv4" || a.family === 4) && !a.internal) return a.address;
  }
  return null;
}

/** Kills the background servers whose pids are noted in a run's state folder. */
function reap(dir) {
  const state = path.join(dir, "state");
  let notes = [];
  try { notes = fs.readdirSync(state).filter((f) => /^undivided-\d+\.json$/.test(f)); } catch { /* no state folder */ }
  for (const f of notes) {
    try { process.kill(JSON.parse(fs.readFileSync(path.join(state, f), "utf8")).pid, "SIGKILL"); } catch { /* gone, or not readable */ }
  }
}

// Whatever a test does, nothing it started outlives it. The hooks run in the order they were added, so this one goes
// in before the folder's removal, which would take the notes with it.
function tempDir(t) {
  let dir;
  t.after(() => reap(dir));
  dir = tempRoot(t);
  return dir;
}

async function freePort() {
  const s = net.createServer();
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  const { port } = s.address();
  await new Promise((r) => s.close(r));
  return port;
}

/** Why a test that needs IPv6 cannot run here (a container or a system with it turned off has no ::1 to listen on), or false when it can. */
const noIPv6 = await new Promise((resolve) => {
  const s = net.createServer();
  s.once("error", (e) => resolve(`this machine has no IPv6 (listening on ::1: ${e.code})`));
  s.listen(0, "::1", () => s.close(() => resolve(false)));
});

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

/** Runs the command with a home and a state folder of its own. `done` resolves with { code, out, err } on exit. */
function run(t, dir, args, { foreground = true } = {}) {
  const home = path.join(dir, "home");
  fs.mkdirSync(home, { recursive: true });
  const env = { ...process.env, HOME: home, USERPROFILE: home, UNDIVIDED_STATE_DIR: path.join(dir, "state") };
  const child = spawn(process.execPath, [BIN, "--fake", "--no-open", ...(foreground ? ["--foreground"] : []), ...args], { stdio: ["ignore", "pipe", "pipe"], env });
  const r = { out: "", err: "", code: undefined, child };
  child.stdout.setEncoding("utf8").on("data", (d) => (r.out += d));
  child.stderr.setEncoding("utf8").on("data", (d) => (r.err += d));
  r.done = new Promise((resolve) => child.on("close", (code) => { r.code = code; resolve(r); }));
  t.after(() => { if (r.code === undefined) child.kill("SIGKILL"); });
  return r;
}

/** The hosts of the http URLs in some output. */
const urlHosts = (text) => [...text.matchAll(/https?:\/\/[^\s/]+/g)].map((m) => new URL(m[0]).hostname);
/** An unspecified (wildcard) address in any spelling: the URL parser canonicalises an IPv6 host. */
const isWildcard = (h) => h === "0.0.0.0" || h === "[::]";

/** One request to 127.0.0.1:port with whatever Host the test says. */
function call(port, method, urlPath, { headers = {}, json, host = "127.0.0.1" } = {}) {
  return new Promise((resolve, reject) => {
    const data = json !== undefined ? JSON.stringify(json) : undefined;
    const h = { ...(data !== undefined ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(data) } : {}), ...headers };
    const req = http.request({ host, port, method, path: urlPath, headers: h }, (res) => {
      let body = "";
      res.setEncoding("utf8").on("data", (d) => (body += d)).on("end", () => {
        let parsed = null;
        try { parsed = JSON.parse(body); } catch { /* not JSON */ }
        resolve({ status: res.statusCode, body, json: parsed });
      });
    });
    req.on("error", reject);
    if (data !== undefined) req.write(data);
    req.end();
  });
}

/** Starts Undivided in the foreground with --host and --no-auth on a free port, and waits until it answers. */
async function startLan(t, extra = ["--host", "0.0.0.0", "--no-auth"]) {
  const dir = tempDir(t);
  const port = await freePort();
  const r = run(t, dir, [...extra, "--port", String(port)]);
  await waitFor(() => r.code !== undefined || /http:\/\//.test(r.out), { timeoutMs: 8000 });
  assert.equal(r.code, undefined, `it keeps running: ${r.out}${r.err}`);
  return { r, port, dir };
}

/** A client of the LAN instance that says it is `hostName`, with the page's token and a matching Origin. */
async function client(port, hostName) {
  const host = `${hostName}:${port}`;
  const origin = `http://${host}`;
  const page = await call(port, "GET", "/", { host: "127.0.0.1", headers: { Host: host, Origin: origin } });
  assert.equal(page.status, 200, `the page loads for Host ${host}: ${page.body.slice(0, 200)}`);
  const token = /<meta name="undivided-token" content="([^"]+)">/.exec(page.body)?.[1];
  assert.ok(token, "the page carries the token");
  const headers = { Host: host, Origin: origin, "X-Undivided-Token": token };
  return {
    host, origin, token, headers,
    get: (p) => call(port, "GET", p, { headers }),
    post: (p, json) => call(port, "POST", p, { headers, json }),
  };
}

/** Opens a session's SSE stream as a client of that Host, keeping the text of every frame. */
function openStream(port, c, id) {
  return new Promise((resolve, reject) => {
    const s = { text: "", status: 0, close: () => req.destroy() };
    const req = http.get({ host: "127.0.0.1", port, path: `/api/sessions/${id}/stream`, headers: c.headers }, (res) => {
      s.status = res.statusCode;
      res.setEncoding("utf8").on("data", (d) => (s.text += d));
      resolve(s);
    });
    req.on("error", (e) => (e.code === "ECONNRESET" ? undefined : reject(e)));
  });
}

test("S1 default unchanged: a plain start listens on 127.0.0.1 only and refuses an IP-literal Host", async (t) => {
  const dir = tempDir(t);
  const port = await freePort();
  const r = run(t, dir, ["--port", String(port)]);
  await waitFor(() => /http:\/\/127\.0\.0\.1:\d+\//.test(r.out), { timeoutMs: 8000 });
  assert.equal((await call(port, "GET", "/api/hello")).status, 200, "loopback answers");
  assert.equal((await call(port, "GET", "/api/hello", { headers: { Host: `${FAKE_LAN}:${port}` } })).status, 403, "an IP-literal Host is refused");
  assert.equal((await call(port, "GET", "/", { headers: { Host: `${FAKE_LAN}:${port}`, Origin: `http://${FAKE_LAN}:${port}` } })).status, 403, "the page too");
  assert.doesNotMatch(r.out + r.err, /anyone/i, "no LAN warning");
  const ip = realLanIp();
  if (ip) {
    await assert.rejects(call(port, "GET", "/api/hello", { host: ip, headers: { Host: `${ip}:${port}` } }), "nothing answers on the machine's LAN address");
  }
});

test("S2 full remote flow over a LAN Host with --host 0.0.0.0 --no-auth", async (t) => {
  const { port } = await startLan(t);
  const names = [FAKE_LAN];
  const ip = realLanIp();
  for (const name of names) {
    await t.test(`as Host ${name}`, async (st) => {
      const c = await client(port, name);
      assert.equal((await c.get("/api/hello")).status, 200);
      const made = await c.post("/api/sessions", { cwd: tempDir(st) });
      assert.equal(made.status, 200, made.body);
      const id = made.json.id;
      assert.ok(id, "a session id");
      const stream = await openStream(port, c, id);
      st.after(() => stream.close());
      await waitFor(() => stream.status === 200, { timeoutMs: 3000 });
      const first = `first prompt from ${name}`;
      assert.equal((await c.post(`/api/sessions/${id}/prompt`, { text: first })).status, 200);
      await waitFor(() => stream.text.includes(first), { timeoutMs: 5000 });
      const again = `second prompt from ${name}`;
      assert.equal((await c.post(`/api/sessions/${id}/prompt`, { text: again })).status, 200, "the session continues");
      await waitFor(() => stream.text.includes(again), { timeoutMs: 5000 });
      const list = await c.get("/api/sessions");
      assert.equal(list.status, 200);
      assert.ok(list.json.some((s) => s.id === id), "the list shows the session");
    });
  }
  if (ip) {
    await t.test(`over the machine's real address ${ip}`, async (st) => {
      const host = `${ip}:${port}`;
      const origin = `http://${host}`;
      const page = await call(port, "GET", "/", { host: ip, headers: { Host: host, Origin: origin } });
      assert.equal(page.status, 200, "reachable on the real address");
      const token = /<meta name="undivided-token" content="([^"]+)">/.exec(page.body)?.[1];
      assert.ok(token);
      const made = await call(port, "POST", "/api/sessions", { host: ip, headers: { Host: host, Origin: origin, "X-Undivided-Token": token }, json: { cwd: tempDir(st) } });
      assert.equal(made.status, 200, made.body);
    });
  }
});

test("S3 LAN Host rules: names, and Origin must equal http://<Host>", async (t) => {
  const { port } = await startLan(t);
  const page = (hostHeader, origin) => call(port, "GET", "/", { headers: { Host: hostHeader, ...(origin ? { Origin: origin } : {}) } });
  assert.equal((await page(`evil.example:${port}`, `http://evil.example:${port}`)).status, 403, "an unknown name is refused (DNS rebinding)");
  assert.equal((await call(port, "GET", "/api/hello", { headers: { Host: `evil.example:${port}` } })).status, 403, "hello too");
  const hn = os.hostname();
  assert.equal((await page(`${hn}:${port}`, `http://${hn}:${port}`)).status, 200, "this machine's hostname");
  assert.equal((await page(`${hn}.local:${port}`, `http://${hn}.local:${port}`)).status, 200, "its .local name");
  assert.equal((await page(`[::1]:${port}`, `http://[::1]:${port}`)).status, 200, "an IPv6 literal");
  assert.equal((await page(`localhost:${port}`)).status, 200, "loopback names still work");
  assert.equal((await page(`${FAKE_LAN}`)).status, 403, "a Host without the listening port is refused");
  assert.equal((await page(`${FAKE_LAN}:${port + 1}`)).status, 403, "a Host with another port is refused");

  const c = await client(port, FAKE_LAN);
  const wrong = [`http://127.0.0.1:${port}`, `http://evil.example:${port}`, `https://${FAKE_LAN}:${port}`, `http://${FAKE_LAN}`, "null"];
  for (const origin of wrong) {
    const r = await call(port, "POST", "/api/sessions", { headers: { ...c.headers, Origin: origin }, json: { cwd: tempDir(t) } });
    assert.equal(r.status, 403, `a POST with Origin ${origin} is refused`);
  }
  const noOrigin = { ...c.headers };
  delete noOrigin.Origin;
  assert.equal((await call(port, "POST", "/api/sessions", { headers: noOrigin, json: { cwd: tempDir(t) } })).status, 403, "a POST without an Origin is refused");
  const noToken = { ...c.headers };
  delete noToken["X-Undivided-Token"];
  assert.equal((await call(port, "POST", "/api/sessions", { headers: noToken, json: { cwd: tempDir(t) } })).status, 403, "the token is still required");
  assert.equal((await call(port, "GET", "/api/hello", { headers: { Host: c.host, "Sec-Fetch-Site": "cross-site" } })).status, 403, "cross-site is still refused");
  assert.equal((await c.post("/api/sessions", { cwd: tempDir(t) })).status, 200, "the matching Origin is accepted");
});

test("S4 guard rails", async (t) => {
  await t.test("--host 0.0.0.0 without a login or --no-auth refuses to start", async (st) => {
    const dir = tempDir(st);
    const port = await freePort();
    const r = await run(st, dir, ["--host", "0.0.0.0", "--port", String(port)]).done;
    assert.notEqual(r.code, 0);
    const said = r.out + r.err;
    assert.match(said, /undivided password/, "it says how to set a password");
    assert.match(said, /--no-auth/, "and the other way");
    await assert.rejects(call(port, "GET", "/api/hello"), "nothing listens");
  });

  await t.test("--no-auth without a non-loopback --host is a usage error", async (st) => {
    for (const extra of [[], ["--host", "127.0.0.1"], ["--host", "localhost"]]) {
      const dir = tempDir(st);
      const port = await freePort();
      const r = await run(st, dir, [...extra, "--no-auth", "--port", String(port)]).done;
      assert.equal(r.code, 2, `exit 2 for ${extra.join(" ") || "no --host"}: ${r.out}${r.err}`);
      assert.match(r.err, /--no-auth|--host/);
      await assert.rejects(call(port, "GET", "/api/hello"), "nothing listens");
    }
  });

  await t.test("a --no-auth start warns and prints the URLs", async (st) => {
    const { r, port } = await startLan(st);
    const ip = realLanIp();
    // The warning is on stderr and the network line follows the first line of stdout: wait for what is asserted on.
    await waitFor(() => /anyone/i.test(r.err) && (!ip || r.out.includes(ip)), { timeoutMs: 5000 }).catch(() => {});
    const said = r.out + r.err;
    assert.match(said, /anyone/i, "the warning");
    assert.match(said, /network|LAN/i);
    assert.match(said, /command/i, "that they can run commands");
    assert.match(said, /login|password|auth/i, "it says whether a login is required");
    const urls = [...said.matchAll(/http:\/\/(\[[0-9a-f:]+\]|[0-9.]+):(\d+)/gi)].filter((m) => Number(m[2]) === port).map((m) => m[1]);
    assert.ok(urls.length > 0, `it prints a URL with the port: ${said}`);
    assert.ok(!urlHosts(said).some(isWildcard), "and not the wildcard itself");
    if (ip) assert.ok(urls.includes(ip), `it lists ${ip}: ${said}`);
  });

  await t.test("status and stop find an instance started with --host 0.0.0.0", async (st) => {
    const dir = tempDir(st);
    const port = await freePort();
    const started = await run(st, dir, ["--host", "0.0.0.0", "--no-auth", "--port", String(port)], { foreground: false }).done;
    assert.equal(started.code, 0, `the command returns: ${started.out}${started.err}`);
    let pid;
    try { pid = JSON.parse(fs.readFileSync(path.join(dir, "state", `undivided-${port}.json`), "utf8")).pid; } catch { /* asserted below */ }
    st.after(() => { if (pid && alive(pid)) process.kill(pid, "SIGKILL"); });
    assert.ok(pid, "it noted its process");
    assert.equal((await call(port, "GET", "/api/hello")).status, 200, "the server stays");
    const status = await run(st, dir, ["status", "--port", String(port)], { foreground: false }).done;
    assert.equal(status.code, 0, `status finds it: ${status.out}${status.err}`);
    assert.ok(status.out.includes(`process ${pid}`), status.out);
    if (process.platform === "win32") return; // the repo's stop test is skipped here too: no SIGTERM
    const stopped = await run(st, dir, ["stop", "--port", String(port)], { foreground: false }).done;
    assert.equal(stopped.code, 0, `stop ends it: ${stopped.out}${stopped.err}`);
    assert.match(stopped.out, /Undivided stopped/);
    await waitFor(() => !alive(pid), { timeoutMs: 5000 });
    await assert.rejects(call(port, "GET", "/api/hello"), "nothing answers on the port");
  });
});

// Edges: a specific --host address, bad --host values, the library guard, and the routes that run commands.
function callAt(host, port, method, urlPath, { headers = {}, json } = {}) {
  return new Promise((resolve, reject) => {
    const data = json !== undefined ? JSON.stringify(json) : undefined;
    const h = { ...(data !== undefined ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(data) } : {}), ...headers };
    const req = http.request({ host, port, method, path: urlPath, headers: h }, (res) => {
      let body = "";
      res.setEncoding("utf8").on("data", (d) => (body += d)).on("end", () => {
        let parsed = null;
        try { parsed = JSON.parse(body); } catch { /* not JSON */ }
        resolve({ status: res.statusCode, body, json: parsed });
      });
    });
    req.on("error", reject);
    if (data !== undefined) req.write(data);
    req.end();
  });
}


test("--host with this machine's own address (not a wildcard) starts and serves on that address", { skip: !ip && "no LAN address" }, async (t) => {
  const dir = tempDir(t);
  const port = await freePort();
  const r = run(t, dir, ["--host", ip, "--no-auth", "--port", String(port)]);
  await waitFor(() => r.code !== undefined || r.out.includes("http://"), { timeoutMs: 8000 });
  assert.equal(r.code, undefined, `it starts: ${r.out}${r.err}`);
  assert.ok(r.out.includes(`http://${ip}:${port}/`), `it prints the URL to use: ${r.out}`);
  const host = `${ip}:${port}`;
  assert.equal((await callAt(ip, port, "GET", "/api/hello", { headers: { Host: host } })).status, 200, "it answers on that address");
  await assert.rejects(callAt("127.0.0.1", port, "GET", "/api/hello"), "and not on loopback, which it was not asked to bind");
});

test("status and stop find an instance started with --host <specific address>", { skip: !ip && "no LAN address" }, async (t) => {
  const dir = tempDir(t);
  const port = await freePort();
  const started = await run(t, dir, ["--host", ip, "--no-auth", "--port", String(port)], { foreground: false }).done;
  assert.equal(started.code, 0, `${started.out}${started.err}`);
  let pid;
  try { pid = JSON.parse(fs.readFileSync(path.join(dir, "state", `undivided-${port}.json`), "utf8")).pid; } catch { /* asserted */ }
  t.after(() => { if (pid) try { process.kill(pid, "SIGKILL"); } catch { /* gone */ } });
  assert.ok(pid, "it noted its process");
  const status = await run(t, dir, ["status", "--port", String(port), "--host", ip], { foreground: false }).done;
  assert.equal(status.code, 0, `${status.out}${status.err}`);
  assert.match(status.out, /running|process/);
});

test("an address that is not an address is a usage error that says so, not 'something else is using the port'", async (t) => {
  for (const bad of ["not an ip!", "999.1.1.1"]) {
    const dir = tempDir(t);
    const port = await freePort();
    const r = await run(t, dir, ["--host", bad, "--no-auth", "--port", String(port)]).done;
    assert.notEqual(r.code, 0);
    assert.doesNotMatch(r.err, /another program/i, `--host ${bad}: ${r.err}`);
    assert.match(r.err, /--host/, "it names the option");
  }
});

test("--host :: (IPv6 wildcard) starts, answers on [::1], and prints no wildcard URL", { skip: noIPv6 }, async (t) => {
  const dir = tempDir(t);
  const port = await freePort();
  const r = run(t, dir, ["--host", "::", "--no-auth", "--port", String(port)]);
  await waitFor(() => r.code !== undefined || r.out.includes("http://"), { timeoutMs: 8000 });
  assert.equal(r.code, undefined, `${r.out}${r.err}`);
  assert.equal((await callAt("::1", port, "GET", "/api/hello", { headers: { Host: `[::1]:${port}` } })).status, 200);
  assert.doesNotMatch(r.out, /http:\/\/\[::\]/, "the wildcard is not a URL to give another device");
});

test("the library refuses a non-loopback host unless noAuth is passed", async () => {
  for (const host of ["0.0.0.0", "::", ip ?? "192.168.1.20"]) {
    let srv;
    try {
      srv = await startSessionServer({ adapter: createAdapter({ delayMs: 1 }), port: 0, host });
      assert.fail(`startSessionServer({ host: "${host}" }) started without noAuth`);
    } catch (e) {
      assert.notEqual(e.code, "ERR_ASSERTION", e.message);
    } finally {
      await srv?.close();
    }
  }
  const ok = await startSessionServer({ adapter: createAdapter({ delayMs: 1 }), port: 0, host: "127.0.0.1" });
  await ok.close();
});

test("the shell route over a LAN Host: refused for a foreign Host, and for a mismatched Origin, and runs nothing", async (t) => {
  const dir = tempDir(t);
  const port = await freePort();
  const r = run(t, dir, ["--host", "0.0.0.0", "--no-auth", "--port", String(port)]);
  await waitFor(() => r.code !== undefined || r.out.includes("http://"), { timeoutMs: 8000 });
  assert.equal(r.code, undefined, `${r.out}${r.err}`);
  const host = `192.168.1.20:${port}`;
  const page = await callAt("127.0.0.1", port, "GET", "/", { headers: { Host: host, Origin: `http://${host}` } });
  const token = /<meta name="undivided-token" content="([^"]+)">/.exec(page.body)?.[1];
  assert.ok(token);
  const good = { Host: host, Origin: `http://${host}`, "X-Undivided-Token": token };
  const made = await callAt("127.0.0.1", port, "POST", "/api/sessions", { headers: good, json: { cwd: dir } });
  assert.equal(made.status, 200, made.body);
  const id = made.json.id;
  const marker = path.join(dir, "ran-marker");
  const command = `node -e "require('fs').writeFileSync(process.argv[1],'x')" "${marker}"`;
  for (const headers of [{ ...good, Host: `evil.example:${port}`, Origin: `http://evil.example:${port}` }, { ...good, Origin: `http://127.0.0.1:${port}` }]) {
    const bad = await callAt("127.0.0.1", port, "POST", `/api/sessions/${id}/shell`, { headers, json: { command } });
    assert.equal(bad.status, 403, bad.body);
  }
  const stream = await callAt("127.0.0.1", port, "GET", `/api/sessions/${id}/stream`, { headers: { Host: `evil.example:${port}` } });
  assert.equal(stream.status, 403, "the live stream too");
  await new Promise((res) => setTimeout(res, 300)); // a refused command must not appear late
  assert.ok(!fs.existsSync(marker), "nothing was run");
});

test("--host takes an IP literal or localhost only: other spellings are a usage error naming --host", async (t) => {
  for (const bad of ["0", "127.1", "0x7f.1", "00.0.0.0", "1.2.3.4.5", "0.0.0.0/8", "fe80::1%eth0", "not an ip!", "example.com"]) {
    const dir = tempDir(t);
    const port = await freePort();
    const r = await run(t, dir, ["--host", bad, "--no-auth", "--port", String(port)]).done;
    assert.equal(r.code, 2, `--host ${bad}: ${r.out}${r.err}`);
    assert.match(r.err, /--host/);
    await assert.rejects(callAt("127.0.0.1", port, "GET", "/api/hello"), "nothing listens");
  }
});

test("--host with an address that is not this machine's fails and says so, not 'something else is using the port'", async (t) => {
  const dir = tempDir(t);
  const port = await freePort();
  const r = await run(t, dir, ["--host", "192.0.2.77", "--no-auth", "--port", String(port)]).done;
  assert.notEqual(r.code, 0);
  assert.doesNotMatch(r.err, /another program/i, r.err);
  assert.ok(r.err.includes("192.0.2.77"), `it names the address: ${r.err}`);
});

test("every spelling of the wildcard starts, and no wildcard is printed as a URL", async (t) => {
  for (const spelling of ["0.0.0.0", "::", "::0", "0:0:0:0:0:0:0:0", "[::]", "[::0]"]) {
    await t.test(`--host ${spelling}`, { skip: spelling.includes(":") && noIPv6 }, async (t) => {
      const dir = tempDir(t);
      const port = await freePort();
      const r = run(t, dir, ["--host", spelling, "--no-auth", "--port", String(port)]);
      await waitFor(() => r.code !== undefined || r.out.includes("http://"), { timeoutMs: 8000 });
      assert.equal(r.code, undefined, `--host ${spelling}: ${r.out}${r.err}`);
      const lan = realLanIp();
      await waitFor(() => /anyone/i.test(r.err) && (!lan || r.out.includes(lan)), { timeoutMs: 5000 }).catch(() => {});
      const hosts = urlHosts(r.out + r.err);
      assert.ok(hosts.length > 0, `it prints a URL: ${r.out}`);
      assert.deepEqual(hosts.filter(isWildcard), [], `--host ${spelling} prints no wildcard URL, in any spelling: ${r.out}`);
      assert.doesNotMatch(r.out + r.err, /\[::0|\[0:0/, `nor an uncanonical one: ${r.out}`);
      r.child.kill("SIGKILL");
      await r.done;
    });
  }
});

test("the --no-auth warning is on stderr, and plain output is only the address", async (t) => {
  const dir = tempDir(t);
  const port = await freePort();
  const r = run(t, dir, ["--host", "0.0.0.0", "--no-auth", "--port", String(port)]);
  await waitFor(() => r.code !== undefined || r.out.includes("http://"), { timeoutMs: 8000 });
  await waitFor(() => /anyone/i.test(r.err), { timeoutMs: 3000 });
  assert.doesNotMatch(r.out, /anyone/i, "stdout carries no warning");
  const plainDir = tempDir(t);
  const plainPort = await freePort();
  const p = run(t, plainDir, ["--port", String(plainPort)]);
  await waitFor(() => p.out.includes("http://"), { timeoutMs: 8000 });
  assert.equal(p.out.trim().split("\n").length, 1, `a plain start prints one line: ${p.out}`);
  assert.equal(p.err, "");
});

test("--host 127.0.0.2 serves on that loopback address and accepts it as Host and Origin", async (t) => {
  const dir = tempDir(t);
  const port = await freePort();
  const r = run(t, dir, ["--host", "127.0.0.2", "--port", String(port)]);
  await waitFor(() => r.code !== undefined || r.out.includes("http://"), { timeoutMs: 8000 });
  assert.equal(r.code, undefined, `${r.out}${r.err}`);
  const host = `127.0.0.2:${port}`;
  const page = await callAt("127.0.0.2", port, "GET", "/", { headers: { Host: host, Origin: `http://${host}` } });
  assert.equal(page.status, 200);
  const token = /<meta name="undivided-token" content="([^"]+)">/.exec(page.body)?.[1];
  const made = await callAt("127.0.0.2", port, "POST", "/api/sessions", { headers: { Host: host, Origin: `http://${host}`, "X-Undivided-Token": token }, json: { cwd: dir } });
  assert.equal(made.status, 200, made.body);
  assert.equal((await callAt("127.0.0.2", port, "GET", "/api/hello", { headers: { Host: `192.168.1.20:${port}` } })).status, 403, "other IP literals still refused: it is not LAN mode");
});

test("a run-state note left by another version or a dead LAN run does not upset a plain start, status or stop", async (t) => {
  const cases = {
    "a dead LAN run on an address that is gone": { host: "192.0.2.55" },
    "a dead run of the pre-host version (no host field)": {},
    "a note with a junk host": { host: { x: 1 } },
  };
  for (const [name, extra] of Object.entries(cases)) {
    await t.test(name, async (st) => {
      const dir = tempDir(st);
      const port = await freePort();
      const state = path.join(dir, "state");
      fs.mkdirSync(state, { recursive: true });
      fs.writeFileSync(path.join(state, `undivided-${port}.json`), JSON.stringify({ pid: 2147483000, port, instance: "old-run", startedAt: "2026-01-01T00:00:00.000Z", log: null, ...extra }));
      const status = await run(st, dir, ["status", "--port", String(port)], { foreground: false }).done;
      assert.equal(status.code, 1, `status: nothing is running: ${status.out}${status.err}`);
      assert.match(status.out + status.err, /not running/);
      const stop = await run(st, dir, ["stop", "--port", String(port)], { foreground: false }).done;
      assert.equal(stop.code, 0, `stop: ${stop.out}${stop.err}`);
      const started = await run(st, dir, ["--port", String(port)], { foreground: false }).done;
      assert.equal(started.code, 0, `${started.out}${started.err}`);
      let pid;
      try { pid = JSON.parse(fs.readFileSync(path.join(state, `undivided-${port}.json`), "utf8")).pid; } catch { /* asserted */ }
      st.after(() => { if (pid) try { process.kill(pid, "SIGKILL"); } catch { /* gone */ } });
      assert.ok(pid && pid !== 2147483000, "the new run replaced the stale note");
      assert.equal((await callAt("127.0.0.1", port, "GET", "/api/hello")).status, 200);
      const again = await run(st, dir, ["status", "--port", String(port)], { foreground: false }).done;
      assert.equal(again.code, 0, `${again.out}${again.err}`);
    });
  }
});

test("--host X while a plain one holds the port exits 1 and says to stop it first; the plain one is untouched", async (t) => {
  const dir = tempDir(t);
  const port = await freePort();
  const first = await run(t, dir, ["--port", String(port)], { foreground: false }).done;
  assert.equal(first.code, 0, `${first.out}${first.err}`);
  let pid;
  try { pid = JSON.parse(fs.readFileSync(path.join(dir, "state", `undivided-${port}.json`), "utf8")).pid; } catch { /* asserted */ }
  t.after(() => { if (pid) try { process.kill(pid, "SIGKILL"); } catch { /* gone */ } });
  const second = await run(t, dir, ["--host", "0.0.0.0", "--no-auth", "--port", String(port)], { foreground: false }).done;
  assert.equal(second.code, 1, `${second.out}${second.err}`);
  assert.match(second.err, /stop/i);
  assert.match(second.err, new RegExp(`undivided stop --port ${port}`));
  assert.equal((await callAt("127.0.0.1", port, "GET", "/api/hello")).status, 200, "the first is untouched");
  assert.ok(fs.existsSync(path.join(dir, "state", `undivided-${port}.json`)), "and its note stays");
});

test("--host <this machine's address> against a running 0.0.0.0 instance reuses it, with the LAN URLs and the warning", { skip: !ip && "no LAN address" }, async (t) => {
  const dir = tempDir(t);
  const port = await freePort();
  const first = await run(t, dir, ["--host", "0.0.0.0", "--no-auth", "--port", String(port)], { foreground: false }).done;
  assert.equal(first.code, 0, `${first.out}${first.err}`);
  const second = await run(t, dir, ["--host", ip, "--no-auth", "--port", String(port)], { foreground: false }).done;
  assert.equal(second.code, 0, `${second.out}${second.err}`);
  assert.match(second.out, /already running/);
  assert.ok(second.out.includes(`http://${ip}:${port}/`), `it prints the LAN URL: ${second.out}`);
  assert.match(second.err, /anyone/i, "and the no-auth warning");
  assert.equal((await callAt("127.0.0.1", port, "GET", "/api/hello")).status, 200, "the first is untouched");
});

test("--host with an address that is not this machine's exits 1 at once", async (t) => {
  const dir = tempDir(t);
  const port = await freePort();
  const t0 = Date.now();
  const r = await run(t, dir, ["--host", "192.0.2.78", "--no-auth", "--port", String(port)]).done;
  assert.equal(r.code, 1, `${r.out}${r.err}`);
  assert.ok(Date.now() - t0 < 3000, `it fails at once, not after a probe timeout: ${Date.now() - t0}ms`);
  assert.ok(r.err.includes("192.0.2.78"));
});

test("status and stop with a --host this machine doesn't have answer at once and name the address", async (t) => {
  const addr = "192.0.2.77";
  for (const cmd of ["status", "stop"]) {
    const dir = tempDir(t);
    const port = await freePort();
    const t0 = Date.now();
    const r = await run(t, dir, [cmd, "--host", addr, "--port", String(port)], { foreground: false }).done;
    const said = r.out + r.err;
    assert.ok(Date.now() - t0 < 2500, `${cmd} answers at once: ${Date.now() - t0}ms`);
    assert.ok(said.includes(addr), `${cmd} names the address: ${said}`);
    assert.doesNotMatch(said, /another program/i, `${cmd} does not blame another program: ${said}`);
  }
});

test("--host ::ffff:<this machine's IPv4> is a usage error that names the spelling and asks for the plain IPv4 address", { skip: !ip && "no non-loopback IPv4 address" }, async (t) => {
  const spelled = `::ffff:${ip}`;
  const dir = tempDir(t);
  const port = await freePort();
  const r = await run(t, dir, ["--host", spelled, "--no-auth", "--port", String(port)]).done;
  const said = r.out + r.err;
  assert.equal(r.code, 2, `a usage error: ${said}`);
  assert.doesNotMatch(said, /not an address of this machine/i, said);
  // The usage text names --host for every usage error, so the check is on what was typed and on the ask for a plain IPv4 address.
  assert.ok(r.err.includes(spelled), `it names the spelling as typed: ${r.err}`);
  assert.match(r.err, /plain IPv4/i, `and asks for the plain IPv4 address: ${r.err}`);
  await assert.rejects(call(port, "GET", "/api/hello"), "nothing listens");
});

test("a plain start while a --host 0.0.0.0 --no-auth instance holds the port reuses it and starts nothing new", async (t) => {
  const dir = tempDir(t);
  const port = await freePort();
  const first = await run(t, dir, ["--host", "0.0.0.0", "--no-auth", "--port", String(port)], { foreground: false }).done;
  assert.equal(first.code, 0, `${first.out}${first.err}`);
  const notes = () => fs.readdirSync(path.join(dir, "state")).filter((f) => /^undivided-\d+\.json$/.test(f));
  const before = notes();
  const second = await run(t, dir, ["--port", String(port)], { foreground: false }).done;
  assert.equal(second.code, 0, `it reuses the instance: ${second.out}${second.err}`);
  assert.match(second.out + second.err, /already running/i);
  assert.deepEqual(notes(), before, "no new instance noted");
  assert.equal((await call(port, "GET", "/api/hello")).status, 200, "the first is untouched");
});
