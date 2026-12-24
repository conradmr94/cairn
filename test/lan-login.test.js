// LAN login: with a password set, `undivided --host ADDR` signs a visitor in once and then gates every route.
//
//   L1  locked out: a table of routes, from loopback and a LAN Host, answers 401 or the login page, never the token
//   L2  sign in: wrong password refused, right one sets an HttpOnly SameSite=Strict cookie, the full flow then works
//   L3  sign-outs: a restart, a new `undivided password`, or a made-up cookie value
//   L4  startup: starts with a password, says a login is required, refuses without one, --no-auth and loopback unchanged
//
// Every run passes --fake and --no-open; its HOME and state folder are temp dirs of its own, and whatever it starts is
// killed when its test ends.
import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import fs from "node:fs";
import { waitFor } from "./helpers.js";
import { LAN, PASSWORD, TOKEN_META, tempDir, setPassword, run, listening, startLan, call, cookieOf, login, member, openStream, freshSource } from "./login-helpers.js";

const STATIC_FILE = "/web/kit/start.js";

/** A page answer that is the login page or a redirect to it: no token, nothing of the app. */
function assertLoginOrRedirect(res, label) {
  assert.doesNotMatch(res.body, TOKEN_META, `${label}: no token`);
  if (res.status >= 300 && res.status < 400) {
    assert.match(String(res.headers.location ?? ""), /\/login/, `${label}: redirects to the login page`);
  } else {
    assert.ok(res.status === 200 || res.status === 401, `${label}: login page, got ${res.status}`);
    assert.match(res.body, /<form[^>]*>/i, `${label}: shows a form`);
    assert.match(res.body, /name=["']password["']/i, `${label}: with a password field`);
  }
}

/** The representative routes, as [label, method, path, kind]. `{id}` is a real session's id. */
const ROUTES = [
  ["page /", "GET", "/", "page"],
  ["page /?s=1", "GET", "/?s=1", "page"],
  ["page /index.html", "GET", "/index.html", "page"],
  ["an address with no page", "GET", "/t/mindfulness/", "page"],
  ["an address with no page, without its slash", "GET", "/t/mindfulness", "page"],
  ["static file", "GET", STATIC_FILE, "file"],
  ["static file, dotted path", "GET", "/web/kit/../kit/start.js", "file"],
  ["session list", "GET", "/api/sessions", "api"],
  ["capabilities", "GET", "/api/capabilities", "api"],
  ["session state", "GET", "/api/sessions/{id}", "api"],
  ["session stream (SSE)", "GET", "/api/sessions/{id}/stream", "api"],
  ["stream of an unknown session", "GET", "/api/sessions/nope/stream", "api"],
  ["create a session", "POST", "/api/sessions", "api"],
  ["send a prompt", "POST", "/api/sessions/{id}/prompt", "api"],
  ["run a shell command", "POST", "/api/sessions/{id}/shell", "api"],
  ["a POST to an unknown route", "POST", "/api/nope", "api"],
];

test("L1 locked out: with a password set, every route but /api/hello and the login page needs the cookie", async (t) => {
  const { port, dir } = await startLan(t);
  const cookie = await login(port);
  const admin = await member(port, cookie);
  const made = await admin.post("/api/sessions", { cwd: tempDir(t) });
  assert.equal(made.status, 200, made.body);
  const id = made.json.id;
  assert.ok(id);
  const marker = "LOCKED-OUT-MARKER";
  const shellProof = path.join(dir, "shell-ran.txt");
  // From here on, nothing sends the cookie.
  for (const hostName of [LAN, "127.0.0.1", "localhost"]) {
    await t.test(`as Host ${hostName}`, async (st) => {
      for (const [label, method, tmpl, kind] of ROUTES) {
        const p = tmpl.replace("{id}", id);
        const body = method === "POST" ? { text: marker, command: `echo ${marker} > "${shellProof.replace(/\\/g, "/")}"`, cwd: dir } : undefined;
        const tokenHeaders = method === "POST" ? { "X-Undivided-Token": "0".repeat(64) } : {};
        const res = await call(port, method, p, { hostName, json: body, headers: tokenHeaders });
        const what = `${label} (${method} ${p})`;
        assert.doesNotMatch(res.body, TOKEN_META, `${what}: leaks no token`);
        assert.doesNotMatch(res.body, /LOCKED-OUT-MARKER/, `${what}: echoes nothing`);
        if (kind === "page") assertLoginOrRedirect(res, what);
        else if (kind === "file" && res.status >= 300 && res.status < 400) assert.match(String(res.headers.location ?? ""), /\/login/, what);
        else assert.equal(res.status, 401, `${what}: 401, got ${res.status} ${res.body.slice(0, 120)}`);
        assert.ok(!/text\/event-stream/.test(String(res.headers["content-type"] ?? "")), `${what}: not a stream`);
      }
      const stream = await openStream(port, id, { hostName });
      st.after(() => stream.close());
      assert.equal(stream.status, 401, "the real session's stream refuses without the cookie");
      assert.equal(stream.text.includes(marker), false);
      assert.equal(fs.existsSync(shellProof), false, "no shell command ran");
    });
  }
  await t.test("what was refused changed nothing", async () => {
    const list = await admin.get("/api/sessions");
    assert.equal(list.status, 200);
    assert.equal(list.json.length, 1, "no session was created by an unauthenticated POST");
  });
  await t.test("/api/hello still answers, and the login page is reachable and has no token", async () => {
    for (const hostName of [LAN, "127.0.0.1"]) {
      assert.equal((await call(port, "GET", "/api/hello", { hostName })).status, 200);
      const page = await call(port, "GET", "/login", { hostName });
      assert.equal(page.status, 200);
      assert.doesNotMatch(page.body, TOKEN_META);
      assert.match(page.body, /<form[^>]*method=["']?post/i, "a plain form post, no script needed");
      assert.match(page.body, /<input[^>]*name=["']password["']/i);
      assert.match(page.headers["content-type"] ?? "", /text\/html/);
    }
  });
  await t.test("Host rules still apply before the login: an unknown name gets 403", async () => {
    assert.equal((await call(port, "GET", "/login", { hostName: "evil.example" })).status, 403);
    assert.equal((await call(port, "POST", "/login", { hostName: "evil.example", form: { password: PASSWORD } })).status, 403);
  });
  await t.test("made-up cookie values are refused", async () => {
    const { name } = cookieOf(await call(port, "POST", "/login", { form: { password: PASSWORD } }));
    for (const v of ["", "0", "undefined", "null", "admin", "a".repeat(64), "../etc/passwd", "%00"]) {
      const res = await call(port, "GET", "/api/sessions", { cookie: `${name}=${v}` });
      assert.equal(res.status, 401, `cookie value ${JSON.stringify(v)} is refused`);
    }
  });
});

test("L2 sign in: wrong password refused with no cookie; the right one gives a strict HttpOnly cookie and full use", async (t) => {
  const { port } = await startLan(t);
  await t.test("wrong passwords are refused, with the page again and no cookie", async () => {
    for (const pw of ["wrong", "", PASSWORD + " ", PASSWORD.toUpperCase(), PASSWORD.slice(0, -1), "x".repeat(10000)]) {
      const res = await call(port, "POST", "/login", { form: { password: pw }, from: freshSource() });
      assert.equal(res.status, 401, `password ${JSON.stringify(pw.slice(0, 20))} refused`);
      assert.equal(cookieOf(res), null, "no cookie on a failure");
      assert.match(res.body, /<form[^>]*>/i, "the login page again");
      assert.doesNotMatch(res.body, TOKEN_META);
      assert.ok(!res.body.includes(PASSWORD), "the password is never echoed");
    }
    const noField = await call(port, "POST", "/login", { form: { other: PASSWORD }, from: freshSource() });
    assert.equal(noField.status, 401);
    assert.equal(cookieOf(noField), null);
    const junk = await call(port, "POST", "/login", { json: { password: PASSWORD } });
    assert.equal(cookieOf(junk), null, "a JSON body is not a login");
    assert.equal((await call(port, "GET", "/api/sessions")).status, 401, "still locked out");
  });
  await t.test("POST /login obeys the Origin rule like any POST", async () => {
    const noOrigin = await call(port, "POST", "/login", { origin: false, form: { password: PASSWORD } });
    assert.equal(noOrigin.status, 403, "no Origin");
    assert.equal(cookieOf(noOrigin), null);
    const foreign = await call(port, "POST", "/login", { headers: { Origin: "http://evil.example" }, form: { password: PASSWORD } });
    assert.equal(foreign.status, 403, "foreign Origin");
    assert.equal(cookieOf(foreign), null);
    const crossSite = await call(port, "POST", "/login", { headers: { "Sec-Fetch-Site": "cross-site" }, form: { password: PASSWORD } });
    assert.equal(crossSite.status, 403, "cross-site");
    assert.equal(cookieOf(crossSite), null);
  });
  await t.test("the right password: 303 to /, an HttpOnly SameSite=Strict Path=/ cookie with a long random id", async () => {
    const a = await call(port, "POST", "/login", { form: { password: PASSWORD } });
    assert.equal(a.status, 303);
    assert.equal(new URL(a.headers.location, "http://x").pathname, "/");
    const c = cookieOf(a);
    assert.ok(c, "Set-Cookie");
    assert.match(c.raw, /;\s*HttpOnly/i);
    assert.match(c.raw, /;\s*SameSite=Strict/i);
    assert.match(c.raw, /;\s*Path=\//i);
    assert.doesNotMatch(c.raw, /;\s*Secure/i, "plain HTTP: no Secure flag");
    assert.ok(c.value.length >= 43, `at least 256 bits of id: ${c.value.length} chars`);
    const b = cookieOf(await call(port, "POST", "/login", { form: { password: PASSWORD } }));
    assert.notEqual(b.value, c.value, "each sign-in gets its own id");
  });
  for (const hostName of [LAN, "127.0.0.1"]) {
    await t.test(`full flow with the cookie over Host ${hostName}`, async (st) => {
      const cookie = await login(port, hostName);
      const c = await member(port, cookie, hostName);
      assert.equal((await call(port, "GET", "/api/capabilities", { hostName, cookie: cookie.pair })).status, 200);
      assert.equal((await call(port, "GET", STATIC_FILE, { hostName, cookie: cookie.pair })).status, 200, "static files too");
      assert.equal((await call(port, "GET", "/", { hostName, cookie: cookie.pair })).status, 200, "the page too");
      const made = await c.post("/api/sessions", { cwd: tempDir(st) });
      assert.equal(made.status, 200, made.body);
      const id = made.json.id;
      const stream = await openStream(port, id, { hostName, cookie });
      st.after(() => stream.close());
      await waitFor(() => stream.status === 200, { timeoutMs: 3000 });
      const first = `first prompt via ${hostName}`;
      assert.equal((await c.post(`/api/sessions/${id}/prompt`, { text: first })).status, 200);
      await waitFor(() => stream.text.includes(first), { timeoutMs: 5000 });
      const again = `second prompt via ${hostName}`;
      assert.equal((await c.post(`/api/sessions/${id}/prompt`, { text: again })).status, 200, "the session continues");
      await waitFor(() => stream.text.includes(again), { timeoutMs: 5000 });
      assert.ok((await c.get("/api/sessions")).json.some((s) => s.id === id));
    });
  }
  await t.test("the cookie alone is not enough for a POST: the launch token and Origin rules still hold", async (st) => {
    const cookie = await login(port);
    const noToken = await call(port, "POST", "/api/sessions", { cookie: cookie.pair, json: { cwd: tempDir(st) } });
    assert.equal(noToken.status, 403, "no X-Undivided-Token");
    const c = await member(port, cookie);
    const foreign = await call(port, "POST", "/api/sessions", { cookie: cookie.pair, headers: { "X-Undivided-Token": c.token, Origin: "http://evil.example" }, json: { cwd: tempDir(st) } });
    assert.equal(foreign.status, 403, "foreign Origin");
  });
});

test("L3 sign-outs: a restart, a new password, and a made-up cookie all drop the old cookie", async (t) => {
  await t.test("after the server restarts the old cookie is refused", async (st) => {
    const dir = tempDir(st);
    const first = await startLan(st, { dir });
    const cookie = await login(first.port);
    assert.equal((await call(first.port, "GET", "/api/sessions", { cookie: cookie.pair })).status, 200, "valid before the restart");
    await first.r.stop();
    const second = await startLan(st, { dir, port: first.port, password: null });
    assert.equal((await call(second.port, "GET", "/api/sessions", { cookie: cookie.pair })).status, 401, "the old cookie no longer works");
    assertLoginOrRedirect(await call(second.port, "GET", "/", { cookie: cookie.pair }), "page with the old cookie");
    assert.ok(await login(second.port), "the same password signs in again");
    await second.r.stop();
  });
  await t.test("`undivided password` while it runs signs everyone out, and only the new password works", async (st) => {
    const { port, dir } = await startLan(st);
    const cookie = await login(port);
    const other = await login(port, "127.0.0.1");
    assert.equal((await call(port, "GET", "/api/sessions", { cookie: cookie.pair })).status, 200);
    await setPassword(dir, "battery staple 9");
    for (const c of [cookie, other]) {
      assert.equal((await call(port, "GET", "/api/sessions", { cookie: c.pair })).status, 401, "the old cookie is signed out");
    }
    assertLoginOrRedirect(await call(port, "GET", "/", { cookie: cookie.pair }), "page with the old cookie");
    const oldPw = await call(port, "POST", "/login", { form: { password: PASSWORD } });
    assert.equal(oldPw.status, 401, "the old password is refused");
    assert.equal(cookieOf(oldPw), null);
    const fresh = await login(port, LAN, "battery staple 9");
    assert.equal((await call(port, "GET", "/api/sessions", { cookie: fresh.pair })).status, 200, "the new password signs in");
  });
  await t.test("a made-up cookie never works, nor a tampered real one", async (st) => {
    const { port } = await startLan(st);
    const real = await login(port);
    const { name, value } = real;
    const flipped = value.slice(0, -1) + (value.endsWith("A") ? "B" : "A");
    const bad = [`${name}=${flipped}`, `${name}=${value}x`, `${name}=${value.slice(1)}`, `${name}=${"f".repeat(value.length)}`, `other=${value}`];
    for (const cookie of bad) {
      assert.equal((await call(port, "GET", "/api/sessions", { cookie })).status, 401, `cookie ${cookie.slice(0, 40)} is refused`);
    }
    assert.equal((await call(port, "GET", "/api/sessions", { cookie: real.pair })).status, 200, "the real one still works");
  });
});

test("L4 startup: a password lets --host start and says a login is required; no password still refuses", async (t) => {
  await t.test("with a password, --host 0.0.0.0 starts and says a login is required", async (st) => {
    const { r, port } = await startLan(st);
    // The notice is several lines: wait for the one that says a login is needed, not just the first URL.
    await waitFor(() => /login|password|sign in/i.test(r.out + r.err), { timeoutMs: 5000 });
    const said = r.out + r.err;
    assert.match(said, /http:\/\//, "lists a URL");
    assert.doesNotMatch(said, /anyone on the network/i, "no --no-auth warning");
    assert.ok(!said.includes(PASSWORD), "never prints the password");
    assert.equal((await call(port, "GET", "/api/hello")).status, 200);
  });
  await t.test("without a password and without --no-auth it refuses and names `undivided password`", async (st) => {
    const dir = tempDir(st);
    const r = await run(st, dir, ["--host", "0.0.0.0", "--port", "0"]).done;
    assert.notEqual(r.code, 0);
    assert.match(r.out + r.err, /undivided password/);
    assert.doesNotMatch(r.out + r.err, /https?:\/\/[^\s/]+:\d+/, "no address was announced");
  });
  await t.test("--no-auth skips the login even when a password is set", async (st) => {
    const { port } = await startLan(st, { extra: ["--no-auth"] });
    for (const hostName of [LAN, "127.0.0.1"]) {
      const c = await member(port, { pair: "" }, hostName);
      assert.equal((await c.get("/api/sessions")).status, 200);
      assert.equal((await call(port, "GET", "/api/capabilities", { hostName })).status, 200);
    }
  });
  await t.test("a plain `undivided` (loopback) never asks for a login, even with a password set", async (st) => {
    const dir = tempDir(st);
    await setPassword(dir, PASSWORD);
    const r = run(st, dir, ["--port", "0"]);
    const port = await listening(r);
    const plain = { hostName: "127.0.0.1", origin: false };
    const page = await call(port, "GET", "/", plain);
    assert.equal(page.status, 200);
    assert.match(page.body, TOKEN_META, "the page carries the token as before");
    assert.equal((await call(port, "GET", "/api/sessions", plain)).status, 200);
    assert.equal((await call(port, "GET", "/api/capabilities", plain)).status, 200);
    assert.equal((await call(port, "GET", STATIC_FILE, plain)).status, 200);
    const token = /<meta name="undivided-token" content="([^"]+)">/.exec(page.body)[1];
    const made = await call(port, "POST", "/api/sessions", { hostName: "127.0.0.1", headers: { "X-Undivided-Token": token }, json: { cwd: tempDir(st) } });
    assert.equal(made.status, 200, made.body);
    assert.doesNotMatch(r.out + r.err, /login/i, "says nothing of a login");
  });
});
