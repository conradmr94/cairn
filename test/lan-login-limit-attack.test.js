// Attacks on the login rate limit through POST /login: spoofed client headers, bursts that race the counter, pipelined
// sockets, the cost of a locked guess, the 429 answer itself, dual-stack binds, and loopback mode.
//
//   X1  spoofed X-Forwarded-For / Forwarded / X-Real-IP neither dodge a lock nor move it
//   X2  a burst of wrong passwords on parallel connections lets at most 5 reach the password check
//   X3  the same on one pipelined keep-alive socket
//   X4  a locked guess is answered without hashing (fast), and right and wrong look the same
//   X5  the 429 carries no cookie, token, or echoed password; a signed-in cookie keeps working
//   X6  the lock follows the address, not the Host header; --host :: limits too
//   X7  a flood from many addresses leaves the server answering, and a locked address stays locked
//   X8  loopback mode never rate-limits anything
import { test } from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import { PASSWORD, LAN, TOKEN_META, tempDir, setPassword, run, listening, startLan, call, login, freshSource } from "./login-helpers.js";

const WRONG = "not the password";

async function lan(t, delayMs = 60000) {
  const before = process.env.UNDIVIDED_LOGIN_DELAY_MS;
  process.env.UNDIVIDED_LOGIN_DELAY_MS = String(delayMs);
  t.after(() => { if (before === undefined) delete process.env.UNDIVIDED_LOGIN_DELAY_MS; else process.env.UNDIVIDED_LOGIN_DELAY_MS = before; });
  return startLan(t);
}

const wrong = (port, opts = {}) => call(port, "POST", "/login", { form: { password: WRONG }, ...opts });
const right = (port, opts = {}) => call(port, "POST", "/login", { form: { password: PASSWORD }, ...opts });

async function lock(port, opts = {}) {
  for (let i = 0; i < 5; i++) assert.equal((await wrong(port, opts)).status, 401, `wrong password ${i + 1} is refused plainly`);
}

test("X1 spoofed client-address headers neither dodge a lock nor lock someone else", async (t) => {
  const { port } = await lan(t);
  const spoofs = [{ "X-Forwarded-For": "10.9.9.9" }, { "X-Real-IP": "10.9.9.8" }, { Forwarded: "for=10.9.9.7" }, { "X-Forwarded-For": "::ffff:10.9.9.6, 10.9.9.5" }, { "X-Client-IP": "10.9.9.4" }];
  // Five wrong guesses, each claiming another address, still lock the one real address.
  for (let i = 0; i < 5; i++) assert.equal((await wrong(port, { headers: spoofs[i] })).status, 401);
  for (const h of spoofs) assert.equal((await right(port, { headers: h })).status, 429, `locked despite ${JSON.stringify(h)}`);
  assert.equal((await right(port)).status, 429);
});

test("X1 a spoofed address does not hand a locked client a fresh count", async (t) => {
  const { port } = await lan(t);
  await lock(port);
  const res = await wrong(port, { headers: { "X-Forwarded-For": "10.1.1.1" } });
  assert.equal(res.status, 429, "a guess that claims to be someone else is still throttled");
});

test("X2 a burst of parallel wrong passwords lets at most five reach the password check", async (t) => {
  const { port } = await lan(t);
  const results = await Promise.all(Array.from({ length: 40 }, () => wrong(port, { from: "127.0.0.1" })));
  const checked = results.filter((r) => r.status === 401).length;
  assert.ok(results.every((r) => r.status === 401 || r.status === 429), `only 401 or 429: ${[...new Set(results.map((r) => r.status))]}`);
  assert.ok(checked <= 5, `${checked} guesses of 40 parallel ones were hashed, at most 5 allowed`);
  assert.equal((await right(port)).status, 429, "and the address is locked afterwards");
});

/** Sends `n` pipelined wrong-password POSTs on one socket; resolves the status lines seen. */
function pipelined(port, n) {
  return new Promise((resolve, reject) => {
    const body = `password=${encodeURIComponent(WRONG)}`;
    const one = `POST /login HTTP/1.1\r\nHost: ${LAN}:${port}\r\nOrigin: http://${LAN}:${port}\r\nContent-Type: application/x-www-form-urlencoded\r\nContent-Length: ${body.length}\r\n\r\n${body}`;
    const sock = net.connect(port, "127.0.0.1");
    let text = "";
    let timer;
    const finish = () => { clearTimeout(timer); sock.destroy(); resolve([...text.matchAll(/HTTP\/1\.1 (\d{3})/g)].map((m) => Number(m[1]))); };
    sock.setEncoding("utf8").on("data", (d) => { text += d; if ([...text.matchAll(/HTTP\/1\.1 \d{3}/g)].length >= n) finish(); });
    sock.on("error", reject);
    timer = setTimeout(finish, 8000);
    sock.write(one.repeat(n));
  });
}

test("X3 twenty pipelined wrong passwords on one socket let at most five reach the password check", async (t) => {
  const { port } = await lan(t);
  const statuses = await pipelined(port, 20);
  assert.ok(statuses.length >= 6, `the server answered the pipeline: ${statuses}`);
  assert.ok(statuses.filter((s) => s === 401).length <= 5, `at most 5 hashed: ${statuses}`);
  assert.ok(statuses.includes(429), `the sixth on is throttled: ${statuses}`);
});

test("X4 a locked guess is answered without a password hash, and right and wrong look the same", async (t) => {
  const { port } = await lan(t);
  const times = [];
  for (let i = 0; i < 5; i++) { const s = performance.now(); await wrong(port, { from: freshSource() }); times.push(performance.now() - s); }
  await lock(port);
  const lockedTimes = [];
  const answers = [];
  for (let i = 0; i < 20; i++) {
    const s = performance.now();
    const res = i % 2 ? await right(port) : await wrong(port);
    lockedTimes.push(performance.now() - s);
    answers.push(res);
  }
  const median = (a) => [...a].sort((x, y) => x - y)[a.length >> 1];
  assert.ok(answers.every((r) => r.status === 429), "all throttled");
  assert.ok(median(lockedTimes) < median(times) * 0.6, `a locked guess is much cheaper than a checked one: ${median(lockedTimes).toFixed(1)}ms vs ${median(times).toFixed(1)}ms`);
  const shape = (r) => `${r.status} ${Object.keys(r.headers).filter((h) => !["date", "retry-after", "content-length"].includes(h)).sort()}`;
  assert.equal(shape(answers[0]), shape(answers[1]), "right and wrong password get the same kind of answer");
});

test("X5 the 429 has no cookie, no token and no echoed password, and a signed-in cookie keeps working", async (t) => {
  const { port } = await lan(t);
  const cookie = await login(port);
  await lock(port);
  const res = await right(port);
  assert.equal(res.status, 429);
  assert.match(String(res.headers["retry-after"]), /^[1-9]\d*$/, "Retry-After is a positive whole number of seconds");
  assert.ok(Number(res.headers["retry-after"]) <= 900);
  assert.ok(!res.headers["set-cookie"], "no cookie");
  assert.doesNotMatch(res.body, TOKEN_META, "no token");
  assert.ok(!res.body.includes(PASSWORD) && !res.body.includes(WRONG), "no password echoed");
  assert.ok(!res.headers.location, "no redirect");
  const api = await call(port, "GET", "/api/sessions", { cookie: cookie.pair });
  assert.equal(api.status, 200, "someone already signed in is not locked out of the app");
});

test("X6 the lock follows the address, not the Host header or a cookie", async (t) => {
  const { port } = await lan(t);
  await lock(port);
  assert.equal((await right(port, { hostName: "127.0.0.1" })).status, 429, "another Host name, same address");
  assert.equal((await right(port, { hostName: "localhost" })).status, 429);
  assert.equal((await right(port, { cookie: "undivided_session=abc" })).status, 429, "a made-up cookie changes nothing");
});

test("X6 a server bound to :: limits too (IPv4 clients arrive as IPv4-mapped addresses)", async (t) => {
  const dir = tempDir(t);
  await setPassword(dir, PASSWORD);
  const before = process.env.UNDIVIDED_LOGIN_DELAY_MS;
  process.env.UNDIVIDED_LOGIN_DELAY_MS = "60000";
  t.after(() => { if (before === undefined) delete process.env.UNDIVIDED_LOGIN_DELAY_MS; else process.env.UNDIVIDED_LOGIN_DELAY_MS = before; });
  const r = run(t, dir, ["--host", "::", "--port", "0"]);
  await new Promise((res) => setTimeout(res, 0));
  let port;
  try { port = await listening(r); } catch (e) { return t.skip(`cannot bind :: here (${e.message.slice(0, 80)})`); }
  await lock(port);
  assert.equal((await right(port)).status, 429);
});

test("X7 a flood from many addresses leaves the server answering, and a locked address stays locked", async (t) => {
  const { port } = await lan(t);
  const probe = await wrong(port, { from: "127.5.0.1" }).catch((e) => e);
  if (probe instanceof Error) return t.skip(`cannot connect from other loopback addresses here (${probe.code ?? probe.message})`);
  await lock(port, { from: "127.5.0.2" });
  const flood = await Promise.all(Array.from({ length: 300 }, (_, i) => wrong(port, { from: `127.6.${i >> 8}.${(i & 255) || 1}` }).catch(() => ({ status: 0 }))));
  assert.ok(flood.every((r) => [0, 401, 429].includes(r.status)), "only 401 or 429");
  assert.equal((await right(port, { from: "127.5.0.2" })).status, 429, "the locked address is still locked");
  assert.equal((await call(port, "GET", "/api/hello")).status, 200, "the server still answers");
});

test("X8 loopback mode never rate-limits anything", async (t) => {
  const dir = tempDir(t);
  const r = run(t, dir, ["--port", "0"]);
  const port = await listening(r);
  const statuses = [];
  for (let i = 0; i < 25; i++) statuses.push((await call(port, "POST", "/login", { hostName: "127.0.0.1", form: { password: WRONG } })).status);
  for (let i = 0; i < 25; i++) statuses.push((await call(port, "GET", "/api/hello", { hostName: "127.0.0.1" })).status);
  assert.ok(!statuses.includes(429), `no 429 in loopback mode: ${[...new Set(statuses)]}`);
  assert.equal((await call(port, "GET", "/api/hello", { hostName: "127.0.0.1" })).status, 200);
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test("X9 over 101 parallel wrong passwords from distinct addresses: at most 101 are checked, then a fresh address is locked out", async (t) => {
  const { port } = await lan(t);
  const probe = await wrong(port, { from: freshSource() }).catch((e) => e);
  if (probe instanceof Error) return t.skip(`cannot connect from other loopback addresses here (${probe.code ?? probe.message})`);
  const results = await Promise.all(Array.from({ length: 200 }, () => wrong(port, { from: freshSource() }).catch(() => ({ status: 0 }))));
  const checked = results.filter((r) => r.status === 401).length + 1; // the probe was checked too
  assert.ok(results.every((r) => [0, 401, 429].includes(r.status)), "only 401 or 429");
  assert.ok(checked <= 101, `${checked} guesses were checked, at most 101 allowed`);
  const fresh = await right(port, { from: freshSource() });
  assert.equal(fresh.status, 429, "a fresh address is locked out after the burst");
  assert.match(String(fresh.headers["retry-after"]), /^[1-9]\d*$/);
});

test("X10 once a locked client's wait has passed, a parallel burst from it gets exactly one attempt checked", async (t) => {
  const { port } = await lan(t, 1000);
  await lock(port);
  const first = await right(port);
  assert.equal(first.status, 429);
  await sleep(Number(first.headers["retry-after"]) * 1000 + 150);
  const burst = await Promise.all(Array.from({ length: 20 }, () => wrong(port, { from: "127.0.0.1" })));
  const checked = burst.filter((r) => r.status === 401).length;
  assert.equal(checked, 1, `exactly one attempt is checked: ${burst.map((r) => r.status)}`);
  assert.ok(burst.filter((r) => r.status !== 401).every((r) => r.status === 429));
});

test("X11 a refused in-flight slot is 429 with Retry-After 1, and the client gets in once the burst ends", async (t) => {
  const { port } = await lan(t, 1000);
  const burst = await Promise.all(Array.from({ length: 40 }, () => right(port, { from: "127.0.0.1" })));
  const ok = burst.filter((r) => r.status === 303);
  const refused = burst.filter((r) => r.status === 429);
  // Each success clears the client, so later arrivals can be admitted too: no upper bound on the sign-ins.
  assert.ok(ok.length >= 1, `some sign in: ${ok.length}`);
  assert.equal(ok.length + refused.length, 40, `only 303 or 429: ${[...new Set(burst.map((r) => r.status))]}`);
  for (const r of refused) {
    assert.equal(r.headers["retry-after"], "1", "a refusal caused only by in-flight attempts says to retry in 1 second");
    assert.ok(!r.headers["set-cookie"]);
  }
  assert.equal((await right(port)).status, 303, "once the burst has ended the client signs in");
  // The successes cleared the count: four typos afterwards do not lock.
  for (let i = 0; i < 4; i++) assert.equal((await wrong(port)).status, 401);
  assert.equal((await right(port)).status, 303, "so the right password still signs in");
});

for (const value of ["0", "-5", "NaN", "Infinity", "-Infinity", "abc", "", "1e999"]) {
  test(`X12 UNDIVIDED_LOGIN_DELAY_MS=${JSON.stringify(value)} behaves as the default 1000 ms base`, async (t) => {
    const { port } = await lan(t, value);
    await lock(port);
    const res = await right(port);
    assert.equal(res.status, 429);
    assert.equal(res.headers["retry-after"], "1", "a one second base, not zero and not the 15 minute cap");
    await sleep(250);
    assert.equal((await right(port)).status, 429, "still locked a quarter second later, so the base is not tiny");
  });
}
