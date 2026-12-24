// LAN login rate limit: repeated wrong passwords from one address are slowed down, a typo costs nothing.
//
//   R1  typos: one or two wrong passwords, then the right one, signs in at once; a success clears the count
//   R2  lockout: after 5 wrong in a row the next attempt, even the right one, gets 429 + Retry-After, and the wait grows
//   R3  recovery: once the wait has passed the right password signs in; another client address is not affected
//   R4  the wait is capped at 15 minutes
//   R5  over 100 wrong passwords from all addresses together lock every address (bounded table: login-limit.test.js)
//
// The base delay is shortened through UNDIVIDED_LOGIN_DELAY_MS (ms); waits below last only as long as the server's own
// Retry-After says. Every run passes --fake and --no-open with a HOME and state folder of its own.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { LAN, PASSWORD, startLan, call, cookieOf } from "./login-helpers.js";

const WRONG = "not the password";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Starts a LAN server whose base delay is `ms`. */
async function lanWithDelay(t, ms) {
  const before = process.env.UNDIVIDED_LOGIN_DELAY_MS;
  process.env.UNDIVIDED_LOGIN_DELAY_MS = String(ms);
  t.after(() => { if (before === undefined) delete process.env.UNDIVIDED_LOGIN_DELAY_MS; else process.env.UNDIVIDED_LOGIN_DELAY_MS = before; });
  return startLan(t);
}

const attempt = (port, password) => call(port, "POST", "/login", { form: { password } });

/** A login attempt that comes from the loopback address `ip` (the server listens on 0.0.0.0). */
function attemptFrom(port, ip, password) {
  return new Promise((resolve, reject) => {
    const host = `${LAN}:${port}`;
    const data = new URLSearchParams({ password }).toString();
    const req = http.request({
      host: "127.0.0.1", port, localAddress: ip, method: "POST", path: "/login", agent: false,
      headers: { Host: host, Origin: `http://${host}`, "Content-Type": "application/x-www-form-urlencoded", "Content-Length": Buffer.byteLength(data) },
    }, (res) => {
      let body = "";
      res.setEncoding("utf8").on("data", (d) => (body += d)).on("end", () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on("error", reject);
    req.end(data);
  });
}

async function fail(port, n) {
  for (let i = 0; i < n; i++) {
    const res = await attempt(port, `${WRONG} ${i}`);
    assert.equal(res.status, 401, `wrong password ${i + 1} of ${n} is refused plainly, not throttled`);
  }
}

/** The Retry-After of a throttled answer, in whole seconds. */
function retryAfter(res, label) {
  assert.equal(res.status, 429, `${label}: throttled, got ${res.status}`);
  const v = res.headers["retry-after"];
  assert.match(String(v), /^\d+$/, `${label}: Retry-After is a number of seconds`);
  assert.ok(!res.headers["set-cookie"], `${label}: no cookie while throttled`);
  return Number(v);
}

test("R1 one or two typos cost nothing, and a good sign-in clears the count", async (t) => {
  const { port } = await lanWithDelay(t, 1000);
  await fail(port, 2);
  const ok = await attempt(port, PASSWORD);
  assert.equal(ok.status, 303, "two typos, then the right password: signed in at once");
  assert.ok(cookieOf(ok), "with a cookie");
  await fail(port, 4);
  const again = await attempt(port, PASSWORD);
  assert.equal(again.status, 303, "four more typos after a sign-in: still fine, the earlier ones were cleared");
});

test("R2 five wrong passwords in a row lock the address, even for the right one, and the wait grows", async (t) => {
  const { port } = await lanWithDelay(t, 1000);
  await fail(port, 5);
  const first = retryAfter(await attempt(port, PASSWORD), "right password after five wrong ones");
  assert.ok(first >= 1, "Retry-After is at least a second");
  // A wrong password while locked stays throttled too.
  retryAfter(await attempt(port, WRONG), "wrong password while locked");
  await sleep(first * 1000 + 150);
  const next = await attempt(port, WRONG);
  assert.equal(next.status, 401, "after the wait a wrong password is simply refused");
  const second = retryAfter(await attempt(port, PASSWORD), "right password after a sixth wrong one");
  assert.ok(second > first, `the wait grows with each failure: ${first}s then ${second}s`);
});

test("R3 after the wait the right password signs in and resets the count", async (t) => {
  const { port } = await lanWithDelay(t, 300);
  await fail(port, 5);
  const wait = retryAfter(await attempt(port, PASSWORD), "right password after five wrong ones");
  await sleep(wait * 1000 + 150);
  const ok = await attempt(port, PASSWORD);
  assert.equal(ok.status, 303, "right password once the wait has passed");
  assert.ok(cookieOf(ok), "with a cookie");
  await fail(port, 4);
  assert.equal((await attempt(port, PASSWORD)).status, 303, "the counter was reset: four more typos do not lock");
});

test("R3 another client address is not slowed down by the first one's failures", async (t) => {
  const { port } = await lanWithDelay(t, 60000);
  const probe = await attemptFrom(port, "127.0.0.2", WRONG).catch((e) => e);
  if (probe instanceof Error) return t.skip(`cannot connect from 127.0.0.2 on this machine (${probe.code ?? probe.message})`);
  await fail(port, 5); // from 127.0.0.1
  retryAfter(await attempt(port, PASSWORD), "127.0.0.1 is locked");
  const other = await attemptFrom(port, "127.0.0.2", PASSWORD);
  assert.equal(other.status, 303, "127.0.0.2 signs in with the right password");
  const stillWrong = await attemptFrom(port, "127.0.0.3", WRONG).catch(() => null);
  if (stillWrong) assert.equal(stillWrong.status, 401, "a third address is refused plainly, not throttled");
});

test("R4 the wait is capped at 15 minutes however long the base delay", async (t) => {
  const { port } = await lanWithDelay(t, 3600000);
  await fail(port, 5);
  const wait = retryAfter(await attempt(port, PASSWORD), "right password after five wrong ones");
  assert.ok(wait >= 1 && wait <= 900, `Retry-After is capped at 900 seconds, got ${wait}`);
});

test("R5 more than 100 wrong passwords from many addresses lock every sign-in, for a fresh address too", async (t) => {
  const { port } = await lanWithDelay(t, 1000);
  const probe = await attemptFrom(port, "127.1.0.1", WRONG).catch((e) => e);
  if (probe instanceof Error) return t.skip(`cannot connect from other loopback addresses here (${probe.code ?? probe.message})`);
  assert.equal(probe.status, 401);
  // One plain refusal per address, so no single address is ever throttled: 101 wrong passwords in all.
  const results = await Promise.all(Array.from({ length: 100 }, (_, i) => attemptFrom(port, `127.1.1.${i + 1}`, WRONG)));
  assert.ok(results.every((r) => r.status === 401 || r.status === 429), "the flood is refused");
  const fresh = await attemptFrom(port, "127.2.0.1", PASSWORD);
  assert.equal(fresh.status, 429, "a fresh address is throttled too, even with the right password");
  assert.match(String(fresh.headers["retry-after"]), /^\d+$/, "with a Retry-After");
  assert.ok(!fresh.headers["set-cookie"], "and no cookie");
});
