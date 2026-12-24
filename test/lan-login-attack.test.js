// Attacks on the LAN login gate: path and method tricks, cookie tricks, leaks, hostile bodies, and sessions that
// outlive a password change. Every server is started with its own temp HOME and killed when its test ends.
import { test } from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import path from "node:path";
import fs from "node:fs";
import { waitFor, tempRoot } from "./helpers.js";
import { setPassword as storePassword, readPasswordRecord } from "../src/auth.js";
import { LAN, PASSWORD, TOKEN_META, tempDir, setPassword, startLan, call, cookieOf, login, member, openStream, alive, freshSource } from "./login-helpers.js";
import { createAdapter } from "../src/adapter/fake.js";
import { startSessionServer } from "../src/session/server.js";

test("A1 path tricks never reach data without the cookie", async (t) => {
  const { port } = await startLan(t);
  const owner = await login(port);
  const m = await member(port, owner);
  const made = await m.post("/api/sessions", { cwd: tempDir(t) });
  const id = made.json ?? JSON.parse(made.body);
  const sid = id.id;
  const paths = [
    "/api/hello/../sessions", "//api/sessions", "/%2e%2e/api/sessions", "/API/sessions", "/Api/Sessions", "/api/sessions/", "/api/sessions?x=1",
    "/api/sessions%00", "/api/sessions%20", "/api/sessions;x", "/api/./sessions", "/api//sessions", "/api/hello/../capabilities",
    "/login/../api/sessions", "/login/../", "/login/..%2fapi/sessions", "/login%2f..%2fapi%2fsessions", "/api%2fsessions", "/api/hello%2f..%2fsessions",
    "/api/hello?/../sessions", "/%2fapi/sessions", "/t/mindfulness/../../api/sessions", "/%61pi/sessions", "/api/%73essions",
    `/api/sessions/${sid}/`, `/api/sessions/${sid}/stream/`, `/api/sessions/${sid}/%2e%2e/`, "/web/../package.json", "/web/%2e%2e/package.json", "/web/..%2fpackage.json",
    "/web/../src/session/server.js", "/web/kit/%2e%2e/%2e%2e/package.json", "/web//kit/start.js", "/WEB/kit/start.js", "/web/kit/start.js/", "/web/kit/start.js%00",
    "/index.html", "/login/", "/Login", "/t/mindfulness/", "/t/MINDFULNESS/", "/%2e/", "/.", "/..", "/./", "/?/login",
  ];
  const legit = (res) => /^\{"?\w*/.test(res.body) && /"ok"|hello|version/i.test(res.body) && res.body.length < 400;
  for (const p of paths) {
    const res = await call(port, "GET", p);
    const what = `GET ${p} -> ${res.status}`;
    assert.doesNotMatch(res.body, TOKEN_META, `${what}: token leaked`);
    assert.ok(!res.body.includes(sid), `${what}: session id leaked`);
    assert.doesNotMatch(res.body, /"name"\s*:\s*"undivided|createAdapter|startSessionServer|import\s+\{/, `${what}: source or package leaked`);
    if (res.status === 200) {
      const isLoginPage = /name=["']password["']/i.test(res.body) && !TOKEN_META.test(res.body);
      assert.ok(isLoginPage || legit(res), `${what}: 200 must be the login page or hello, got ${res.body.slice(0, 100)}`);
    }
  }
  // The raw request line, for paths a client library would normalise or refuse.
  for (const raw of ["GET /api/sessions HTTP/1.1", "GET http://192.168.1.20/api/sessions HTTP/1.1", "GET http://192.168.1.20:" + port + "/api/sessions HTTP/1.1", "GET *  HTTP/1.1"]) {
    const reply = await new Promise((resolve) => {
      const s = net.connect(port, "127.0.0.1", () => s.write(`${raw}\r\nHost: ${LAN}:${port}\r\nOrigin: http://${LAN}:${port}\r\nConnection: close\r\n\r\n`));
      let buf = "";
      s.on("data", (d) => (buf += d));
      s.on("close", () => resolve(buf));
      s.on("error", () => resolve(buf));
      setTimeout(() => { s.destroy(); resolve(buf); }, 2000);
    });
    assert.ok(!/HTTP\/1\.1 200/.test(reply) || !reply.includes(sid), `raw ${raw}: no data: ${reply.slice(0, 200)}`);
    assert.ok(!reply.includes(sid), `raw ${raw}: session id leaked`);
  }
  assert.ok(await alive(port));
});

test("A2 other methods are gated too", async (t) => {
  const { port } = await startLan(t);
  const owner = await login(port);
  const m = await member(port, owner);
  const sid = JSON.parse((await m.post("/api/sessions", { cwd: tempDir(t) })).body).id;
  for (const method of ["HEAD", "OPTIONS", "PUT", "DELETE", "PATCH", "POST", "TRACE", "CONNECT", "PROPFIND", "get"]) {
    for (const p of ["/api/sessions", `/api/sessions/${sid}`, `/api/sessions/${sid}/prompt`, `/api/sessions/${sid}/shell`, "/api/capabilities"]) {
      let res;
      try { res = await call(port, method, p, { headers: { "X-Undivided-Token": m.token }, json: method === "POST" || method === "PUT" ? { text: "x", command: "echo hi" } : undefined }); } catch { continue; }
      assert.notEqual(res.status, 200, `${method} ${p} must not succeed without the cookie`);
      assert.ok(res.status === 401 || res.status === 403 || res.status === 404 || res.status === 405 || (res.status >= 300 && res.status < 400) || res.status === 400 || res.status === 501, `${method} ${p}: ${res.status}`);
      assert.doesNotMatch(res.body, TOKEN_META);
    }
  }
  assert.equal((await call(port, "POST", "/api/sessions", { headers: { "X-Undivided-Token": m.token }, json: { cwd: tempDir(t) } })).status, 401, "a valid token without the cookie is not enough");
  assert.equal((await call(port, "GET", "/api/sessions", { headers: { "X-Undivided-Token": m.token } })).status, 401);
  assert.equal((await call(port, "GET", "/api/sessions", { headers: { Authorization: "Basic " + Buffer.from(`x:${PASSWORD}`).toString("base64") } })).status, 401, "HTTP basic auth is not a login");
  assert.equal((await call(port, "GET", `/api/sessions?password=${encodeURIComponent(PASSWORD)}`)).status, 401, "no password in the query");
});

test("A3 cookie tricks: fixation, foreign cookies, other servers, header spoofing", async (t) => {
  const { port } = await startLan(t);
  const first = await login(port);
  const fixed = `${first.name}=attackerchosen0123456789abcdefghijklmnopqrstuvwxyz0123`;
  const withFixed = await call(port, "POST", "/login", { cookie: fixed, form: { password: PASSWORD } });
  assert.equal(withFixed.status, 303);
  const fresh = cookieOf(withFixed);
  assert.ok(fresh, "a new cookie is issued at login");
  assert.notEqual(fresh.pair, fixed, "the pre-login cookie is not adopted");
  assert.equal((await call(port, "GET", "/api/sessions", { cookie: fixed })).status, 401, "a pre-login cookie does not become valid");
  assert.equal((await call(port, "GET", "/api/sessions", { cookie: fresh.pair })).status, 200);
  // A bad cookie alongside a good one in the same header must not make the bad one valid.
  assert.equal((await call(port, "GET", "/api/sessions", { cookie: `${first.name}=zzz` })).status, 401);
  // Spoofed client-address headers change nothing.
  for (const h of [{ "X-Forwarded-For": "127.0.0.1" }, { "X-Real-IP": "127.0.0.1" }, { Forwarded: "for=127.0.0.1" }, { "X-Forwarded-Host": "127.0.0.1" }, { "X-Forwarded-Proto": "https" }, { "X-Original-URL": "/login" }, { "X-Rewrite-URL": "/api/hello" }, { "X-HTTP-Method-Override": "OPTIONS" }]) {
    assert.equal((await call(port, "GET", "/api/sessions", { headers: h })).status, 401, JSON.stringify(h));
    assert.equal((await call(port, "POST", "/login", { headers: h, form: { password: "wrong" }, from: freshSource() })).status, 401, JSON.stringify(h));
    assert.doesNotMatch((await call(port, "GET", "/", { headers: h })).body, TOKEN_META, JSON.stringify(h));
  }
  // Another server with the same password does not honour this server's cookie.
  const other = await startLan(t);
  assert.equal((await call(other.port, "GET", "/api/sessions", { cookie: fresh.pair })).status, 401, "cookies are per server");
});

test("A4 the login pages leak nothing of the app", async (t) => {
  const { port, dir } = await startLan(t);
  const owner = await login(port);
  const m = await member(port, owner);
  const cwd = path.join(dir, "secret-project-folder");
  fs.mkdirSync(cwd);
  const made = JSON.parse((await m.post("/api/sessions", { cwd })).body);
  await m.post(`/api/sessions/${made.id}/prompt`, { text: "SECRET-PROMPT" });
  const pages = [await call(port, "GET", "/login"), await call(port, "POST", "/login", { form: { password: "nope" } }), await call(port, "GET", "/"), await call(port, "GET", "/api/sessions")];
  for (const p of pages) {
    for (const needle of [m.token, made.id, "secret-project-folder", "SECRET-PROMPT", owner.value, process.env.USERNAME ?? "\u0000none", dir]) {
      assert.ok(!p.body.includes(needle), `a refused answer leaks ${needle.slice(0, 20)}`);
      assert.ok(!JSON.stringify(p.headers).includes(needle), `headers leak ${needle.slice(0, 20)}`);
    }
  }
  const hello = await call(port, "GET", "/api/hello");
  assert.ok(!hello.body.includes(made.id) && !hello.body.includes(m.token), "hello leaks no session or token");
});

test("A5 hostile login bodies: giant, slow, chunked, malformed", async (t) => {
  const { port } = await startLan(t);
  const big = await call(port, "POST", "/login", { form: { password: "x".repeat(6 * 1024 * 1024) } }).catch((e) => ({ status: 0, err: e.code }));
  assert.ok([0, 400, 401, 413].includes(big.status), `a 6 MB body is refused, got ${big.status}`);
  assert.ok(await alive(port), "still alive after a giant body");
  // A half-sent body must not block other requests.
  const slow = net.connect(port, "127.0.0.1");
  t.after(() => slow.destroy());
  slow.on("error", () => {});
  slow.write(`POST /login HTTP/1.1\r\nHost: ${LAN}:${port}\r\nOrigin: http://${LAN}:${port}\r\nContent-Type: application/x-www-form-urlencoded\r\nContent-Length: 100\r\n\r\npassword=`);
  assert.ok(await alive(port), "a stalled login does not block the server");
  const chunked = await call(port, "POST", "/login", { headers: { "Transfer-Encoding": "chunked", "Content-Type": "application/x-www-form-urlencoded" }, rawBody: "password=wrong", from: freshSource() });
  assert.equal(chunked.status, 401);
  assert.equal(cookieOf(chunked), null);
  for (const body of ["password", "password=%", "password[]=a&password[]=b", "password=a&password=" + encodeURIComponent(PASSWORD), "&&&", "password=%00", "\u0000"]) {
    const res = await call(port, "POST", "/login", { headers: { "Content-Type": "application/x-www-form-urlencoded" }, rawBody: body, from: freshSource() });
    assert.notEqual(res.status, 500, `body ${JSON.stringify(body)} does not crash the handler`);
    assert.ok(res.status === 401 || res.status === 400 || (res.status === 303 && body.startsWith("password=a&password=")), `body ${JSON.stringify(body)}: ${res.status}`);
    if (res.status !== 303) assert.equal(cookieOf(res), null);
  }
  assert.ok(await alive(port));
});

// Each sign-in comes from its own client address: one address may not have more than a few attempts in flight.
test("A6 concurrent logins each get a distinct cookie, and sign nobody out", async (t) => {
  const { port } = await startLan(t);
  const owner = await login(port);
  const batch = await Promise.all(Array.from({ length: 40 }, () => call(port, "POST", "/login", { form: { password: PASSWORD }, from: freshSource() })));
  const cookies = batch.map(cookieOf);
  assert.ok(batch.every((r) => r.status === 303), `all concurrent logins succeed: ${batch.map((r) => r.status).join(",")}`);
  assert.equal(new Set(cookies.map((c) => c.value)).size, 40, "distinct ids");
  assert.equal((await call(port, "GET", "/api/sessions", { cookie: owner.pair })).status, 200, "the first user stays signed in");
});

test("A7 an open stream does not keep serving after the password changes", async (t) => {
  const { port, dir } = await startLan(t);
  const owner = await login(port);
  const m = await member(port, owner);
  const sid = JSON.parse((await m.post("/api/sessions", { cwd: tempDir(t) })).body).id;
  const stream = await openStream(port, sid, { cookie: owner });
  t.after(() => stream.close());
  await waitFor(() => stream.status === 200, { timeoutMs: 3000 });
  await setPassword(dir, "battery staple 9");
  const fresh = await login(port, LAN, "battery staple 9");
  const m2 = await member(port, fresh);
  const marker = "AFTER-PASSWORD-CHANGE";
  assert.equal((await m2.post(`/api/sessions/${sid}/prompt`, { text: marker })).status, 200);
  await new Promise((r) => setTimeout(r, 1000)); // a leak would show within a moment; there is nothing to wait for otherwise
  assert.equal(stream.text.includes(marker), false, "the signed-out browser's stream still received session data");
});

test("A8 an open stream is dropped when the server restarts", async (t) => {
  const first = await startLan(t);
  const owner = await login(first.port);
  const m = await member(first.port, owner);
  const sid = JSON.parse((await m.post("/api/sessions", { cwd: tempDir(t) })).body).id;
  const stream = await openStream(first.port, sid, { cookie: owner });
  t.after(() => stream.close());
  await waitFor(() => stream.status === 200, { timeoutMs: 3000 });
  first.child.kill("SIGKILL");
  await waitFor(() => stream.ended, { timeoutMs: 5000 });
  const second = await startLan(t, { dir: first.dir, port: first.port, password: null });
  assert.equal((await call(second.port, "GET", `/api/sessions/${sid}/stream`, { cookie: owner.pair })).status, 401, "the old cookie is dead after the restart");
});

test("A9 loopback and --no-auth stay unchanged beside a password", async (t) => {
  const { port } = await startLan(t, { extra: ["--no-auth"] });
  const page = await call(port, "GET", "/");
  assert.match(page.body, TOKEN_META, "--no-auth serves the app with no cookie");
  assert.equal((await call(port, "GET", "/api/sessions")).status, 200);
  // A stray cookie or a visit to /login must not break an open instance.
  assert.equal((await call(port, "GET", "/api/sessions", { cookie: "x=y" })).status, 200);
  const l = await call(port, "GET", "/login");
  assert.ok(l.status < 500, `/login under --no-auth: ${l.status}`);
});

test("A10 the right password with a NUL byte appended is not the right password", async (t) => {
  const { port } = await startLan(t);
  for (const suffix of ["%00", "%00junk", "%00%00"]) {
    const res = await call(port, "POST", "/login", { headers: { "Content-Type": "application/x-www-form-urlencoded" }, rawBody: `password=${encodeURIComponent(PASSWORD)}${suffix}` });
    assert.equal(res.status, 401, `password + ${suffix} is refused, got ${res.status}`);
    assert.equal(cookieOf(res), null);
  }
});

test("B1 the login page lets a same-origin form post carry its Origin; Origin: null stays refused", async (t) => {
  const { port } = await startLan(t);
  const page = await call(port, "GET", "/login");
  const policy = String(page.headers["referrer-policy"] ?? "") + " " + (/<meta[^>]+name=["']referrer["'][^>]*content=["']([^"']+)/i.exec(page.body)?.[1] ?? "");
  assert.doesNotMatch(policy, /no-referrer(?!-when)/, `a no-referrer policy makes browsers send Origin: null on the form post: "${policy}"`);
  assert.match(policy, /same-origin|origin|strict-origin/, `the page sets a policy that keeps the Origin: "${policy}"`);
  for (const origin of ["null", "", "file://"]) {
    const res = await call(port, "POST", "/login", { origin: false, headers: { Origin: origin }, form: { password: PASSWORD } });
    assert.equal(res.status, 403, `Origin ${JSON.stringify(origin)} is refused`);
    assert.equal(cookieOf(res), null);
  }
  assert.equal((await call(port, "POST", "/login", { form: { password: PASSWORD } })).status, 303, "the matching Origin works");
});

test("B2 streams of signed-out sessions end promptly after `undivided password`; a new sign-in's stream works", async (t) => {
  const { port, dir } = await startLan(t);
  const a = await login(port);
  const b = await login(port, "127.0.0.1");
  const sid = JSON.parse((await (await member(port, a)).post("/api/sessions", { cwd: tempDir(t) })).body).id;
  const sa = await openStream(port, sid, { cookie: a });
  const sb = await openStream(port, sid, { cookie: b });
  t.after(() => { sa.close(); sb.close(); });
  await waitFor(() => sa.status === 200 && sb.status === 200, { timeoutMs: 3000 }).catch(() => assert.fail(`both streams open (${sa.status}, ${sb.status})`));
  await setPassword(dir, "battery staple 9");
  await waitFor(() => sa.ended && sb.ended, { timeoutMs: 3000 }).catch(() => assert.fail(`both old streams end within 3s of the password change, with no further request (ended: ${sa.ended}, ${sb.ended})`));
  const fresh = await login(port, LAN, "battery staple 9");
  const m = await member(port, fresh);
  const s2 = await openStream(port, sid, { cookie: fresh });
  t.after(() => s2.close());
  await waitFor(() => s2.status === 200, { timeoutMs: 3000 });
  assert.equal((await m.post(`/api/sessions/${sid}/prompt`, { text: "fresh-stream" })).status, 200);
  await waitFor(() => s2.text.includes("fresh-stream"), { timeoutMs: 5000 });
  assert.equal(s2.ended, false, "the new sign-in's stream stays open");
  assert.equal(sa.text.includes("fresh-stream"), false);
});

test("B3 the library refuses noAuth together with a login", async () => {
  for (const host of ["0.0.0.0", "127.0.0.1"]) {
    let srv;
    try {
      srv = await startSessionServer({ adapter: createAdapter({ delayMs: 1 }), port: 0, host, noAuth: true, login: true });
      assert.fail(`started with noAuth and login on ${host}`);
    } catch (e) {
      assert.notEqual(e.code, "ERR_ASSERTION", e.message);
    } finally {
      await srv?.close();
    }
  }
});

test("B4 two servers on different ports share one cookie jar without signing each other out", async (t) => {
  const one = await startLan(t);
  const two = await startLan(t);
  const c1 = await login(one.port);
  const c2 = await login(two.port);
  assert.notEqual(c1.name, c2.name, "the cookie name differs per port");
  const jar = `${c1.pair}; ${c2.pair}`;
  for (const p of [one.port, two.port]) {
    assert.equal((await call(p, "GET", "/api/sessions", { cookie: jar })).status, 200, `the shared jar works on ${p}`);
  }
  await login(one.port);
  assert.equal((await call(two.port, "GET", "/api/sessions", { cookie: jar })).status, 200);
  assert.equal((await call(one.port, "GET", "/api/sessions", { cookie: jar })).status, 200);
  assert.equal((await call(two.port, "GET", "/api/sessions", { cookie: c1.pair })).status, 401, "one's cookie alone does not open two");
});

test("B5 a stream admitted while the password record is replaced is refused or ended, and never gets the new owner's prompt", async (t) => {
  const dir = tempRoot(t);
  const fileA = path.join(dir, "a.json");
  const fileB = path.join(dir, "b.json");
  await storePassword("correct horse 7", fileA);
  await storePassword("battery staple 9", fileB);
  // The record changes on the second look at it during the armed request: after the gate let it in, before the stream
  // registered, which is the moment a real `undivided password` rename could land.
  let current = fileA;
  let armed = false;
  let looks = 0;
  const file = () => { if (armed && ++looks === 2) current = fileB; return current; };
  const srv = await startSessionServer({ adapter: createAdapter(), port: 0, host: "127.0.0.1", login: true, pingMs: 60000, loginOptions: { file, readRecord: () => readPasswordRecord(current) } });
  t.after(() => srv.close());
  const send = (method, p, o = {}) => call(srv.port, method, p, { hostName: "127.0.0.1", ...o });
  const signIn = async (password) => cookieOf(await send("POST", "/login", { form: { password } })).pair;
  const old = await signIn("correct horse 7");
  const tokenOf = async (cookie) => /name="undivided-token" content="([^"]+)"/.exec((await send("GET", "/", { cookie })).body)[1];
  const id = JSON.parse((await send("POST", "/api/sessions", { cookie: old, headers: { "X-Undivided-Token": await tokenOf(old) }, json: { cwd: tempDir(t) } })).body).id;
  armed = true;
  const stream = await openStream(srv.port, id, { hostName: "127.0.0.1", cookie: { pair: old } });
  t.after(() => stream.close());
  await waitFor(() => stream.status !== 0, { timeoutMs: 3000 });
  armed = false;
  assert.equal(current, fileB, "the record changed during the stream request");
  assert.equal((await send("GET", "/api/sessions", { cookie: old })).status, 401, "the old cookie is signed out now");
  const fresh = await signIn("battery staple 9");
  const prompt = await send("POST", `/api/sessions/${id}/prompt`, { cookie: fresh, headers: { "X-Undivided-Token": await tokenOf(fresh) }, json: { text: "NEW-OWNER-PROMPT" } });
  assert.equal(prompt.status, 200);
  await send("GET", "/login"); // any request: a stream that is going to be cut is cut by now
  await waitFor(() => stream.status === 401 || stream.ended, { timeoutMs: 3000 }).catch(() => assert.fail("the stream admitted during the change is neither refused nor ended"));
  assert.equal(stream.text.includes("NEW-OWNER-PROMPT"), false, "the old sign-in's stream received the new owner's prompt");
});
