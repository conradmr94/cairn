// The login limiter on its own, with a fake clock: per-client lockout, bounded table, global lock, address keys.
//
//   U1  per-client: five wrong are free, then locked with a growing, capped wait; succeed() resets
//   U2  table: size() stays bounded, least-recently-failed unlocked clients go first, a locked client stays locked
//   U3  global: over 100 failures in the window lock everyone until the window drops back under the limit
//   U4  keys: an IPv6 /64 is one client, an IPv4-mapped IPv6 address is the IPv4 client
import { test } from "node:test";
import assert from "node:assert/strict";
import { createLoginLimiter } from "../src/session/login-limit.js";

const MAX_WAIT = 900000;

function make(opts = {}) {
  const clock = { t: 1_000_000 };
  const limiter = createLoginLimiter({ delayMs: 1000, now: () => clock.t, ...opts });
  return { limiter, clock, tick: (ms = 1) => (clock.t += ms) };
}

function failN(limiter, addr, n, tick) {
  for (let i = 0; i < n; i++) { limiter.fail(addr); tick?.(); }
}

test("U1 after five failures the next attempt is locked, and the wait grows with each failure", () => {
  const { limiter, clock } = make();
  assert.deepEqual(limiter.check("10.0.0.1"), { ok: true });
  failN(limiter, "10.0.0.1", 4);
  assert.equal(limiter.check("10.0.0.1").ok, true, "four failures: still open");
  limiter.fail("10.0.0.1");
  const first = limiter.check("10.0.0.1");
  assert.equal(first.ok, false, "five failures: locked");
  assert.ok(first.retryAfterMs > 0 && first.retryAfterMs <= MAX_WAIT, `a wait within the cap: ${first.retryAfterMs}`);
  assert.equal(limiter.check("10.0.0.2").ok, true, "another address is open");
  clock.t += first.retryAfterMs;
  assert.equal(limiter.check("10.0.0.1").ok, true, "open again once the wait has passed");
  limiter.fail("10.0.0.1");
  const second = limiter.check("10.0.0.1");
  assert.equal(second.ok, false);
  assert.ok(second.retryAfterMs > first.retryAfterMs, `the wait grows: ${first.retryAfterMs} then ${second.retryAfterMs}`);
});

test("U1 the wait is capped at 15 minutes", () => {
  const { limiter, clock } = make({ delayMs: 3_600_000, globalLimit: 1e9 });
  failN(limiter, "10.0.0.1", 5);
  for (let i = 0; i < 20; i++) {
    const c = limiter.check("10.0.0.1");
    assert.equal(c.ok, false);
    assert.ok(c.retryAfterMs <= MAX_WAIT, `capped: ${c.retryAfterMs}`);
    clock.t += c.retryAfterMs;
    limiter.fail("10.0.0.1");
  }
});

test("U1 succeed() resets the client", () => {
  const { limiter, clock } = make();
  failN(limiter, "10.0.0.1", 5);
  clock.t += limiter.check("10.0.0.1").retryAfterMs;
  limiter.succeed("10.0.0.1");
  failN(limiter, "10.0.0.1", 4);
  assert.equal(limiter.check("10.0.0.1").ok, true, "four failures after a success: not locked");
  limiter.succeed("10.0.0.1");
  assert.equal(limiter.size(), 0, "a reset client leaves no entry");
});

test("U2 size() stays at maxClients however many clients fail", () => {
  const { limiter, tick } = make({ maxClients: 10, globalLimit: 1e9 });
  for (let i = 0; i < 200; i++) { limiter.fail(`10.1.${i >> 8}.${i & 255}`); tick(); }
  assert.ok(limiter.size() <= 10, `bounded: ${limiter.size()}`);
  assert.ok(limiter.size() >= 1);
});

test("U2 the least-recently-failed unlocked client is evicted first", () => {
  const { limiter, tick } = make({ maxClients: 3, globalLimit: 1e9 });
  for (const a of ["10.0.0.1", "10.0.0.2", "10.0.0.3"]) { limiter.fail(a); tick(); }
  limiter.fail("10.0.0.1"); tick(); // refreshed: .2 is now the least recently failed
  limiter.fail("10.0.0.4"); tick(); // evicts .2
  failN(limiter, "10.0.0.2", 4, tick); // fresh again: four failures, not five
  assert.equal(limiter.check("10.0.0.2").ok, true, ".2 was forgotten, so four more failures do not lock it");
  failN(limiter, "10.0.0.1", 3, tick); // 2 + 3 = 5, if it was kept
  assert.equal(limiter.check("10.0.0.1").ok, false, ".1 was kept, so its count carried on");
  assert.ok(limiter.size() <= 3);
});

test("U2 a locked client is not unlocked by other clients' failures", () => {
  const { limiter, clock, tick } = make({ maxClients: 3, globalLimit: 1e9 });
  failN(limiter, "10.0.0.1", 5, tick);
  assert.equal(limiter.check("10.0.0.1").ok, false);
  for (let i = 0; i < 100; i++) { limiter.fail(`10.2.${i >> 8}.${i & 255}`); tick(); }
  const after = limiter.check("10.0.0.1");
  assert.equal(after.ok, false, "still locked after a flood from other addresses");
  assert.ok(after.retryAfterMs > 0);
  assert.ok(limiter.size() <= 3, `bounded: ${limiter.size()}`);
  clock.t += MAX_WAIT + 1;
  assert.equal(limiter.check("10.0.0.1").ok, true, "and open once its own wait is over");
});

test("U3 more than 100 failures in the window lock every client, until the window drops back under the limit", () => {
  const { limiter, clock } = make();
  for (let i = 0; i < 100; i++) limiter.fail(`10.3.${i >> 8}.${i & 255}`);
  assert.equal(limiter.check("10.9.9.9").ok, true, "exactly 100 failures: still open");
  limiter.fail("10.4.0.1");
  const c = limiter.check("10.9.9.9");
  assert.equal(c.ok, false, "101 failures: every client is locked, one that never failed too");
  assert.ok(c.retryAfterMs > 0 && c.retryAfterMs <= 900000, `a wait within the window: ${c.retryAfterMs}`);
  assert.equal(limiter.check("10.3.0.1").ok, false, "a client with a single failure is locked as well");
  clock.t += c.retryAfterMs;
  assert.equal(limiter.check("10.9.9.9").ok, true, "released when the window drops back under the limit");
});

test("U3 failures outside the window do not count", () => {
  const { limiter, clock } = make({ windowMs: 60000 });
  for (let i = 0; i < 100; i++) limiter.fail(`10.3.0.${i + 1}`);
  clock.t += 60001;
  for (let i = 0; i < 100; i++) limiter.fail(`10.5.0.${i + 1}`);
  assert.equal(limiter.check("10.9.9.9").ok, true, "100 old plus 100 new failures: only the new ones count");
});

test("U4 addresses in one IPv6 /64 share a lock", () => {
  const { limiter } = make();
  for (let i = 1; i <= 5; i++) limiter.fail(`2001:db8:0:0:${i}::${i}`);
  assert.equal(limiter.check("2001:db8::99").ok, false, "another address in the same /64 is locked");
  assert.equal(limiter.check("2001:db8:0:1::1").ok, true, "the next /64 is not");
  assert.equal(limiter.check("10.0.0.1").ok, true, "nor is an IPv4 client");
});

test("U4 an IPv4-mapped IPv6 address is the IPv4 client", () => {
  const { limiter } = make();
  failN(limiter, "10.0.0.1", 3);
  failN(limiter, "::ffff:10.0.0.1", 2);
  assert.equal(limiter.check("10.0.0.1").ok, false, "five failures between the two spellings lock both");
  assert.equal(limiter.check("::ffff:10.0.0.1").ok, false);
  assert.equal(limiter.size(), 1, "one entry");
});

test("U5 at the default delay the global lock holds for 15 minutes from the oldest failure and lifts at 15 minutes", () => {
  const clock = { t: 5_000_000 };
  const limiter = createLoginLimiter({ now: () => clock.t });
  for (let i = 0; i < 101; i++) limiter.fail(`10.3.${i >> 8}.${i & 255}`);
  const start = clock.t;
  assert.equal(limiter.check("10.9.9.9").ok, false, "locked at once");
  clock.t = start + 899999;
  assert.equal(limiter.check("10.9.9.9").ok, false, "still locked 1 ms before 15 minutes");
  assert.equal(limiter.check("10.3.0.1").ok, false);
  clock.t = start + 900000;
  assert.equal(limiter.check("10.9.9.9").ok, true, "open again at 15 minutes");
});

test("U5 at the default delay a client that keeps failing reaches a wait of exactly 15 minutes", () => {
  const clock = { t: 5_000_000 };
  const limiter = createLoginLimiter({ globalLimit: 1e9, now: () => clock.t });
  let longest = 0;
  for (let i = 0; i < 5; i++) limiter.fail("10.0.0.1");
  for (let i = 0; i < 30; i++) {
    const c = limiter.check("10.0.0.1");
    assert.equal(c.ok, false);
    longest = Math.max(longest, c.retryAfterMs);
    assert.ok(c.retryAfterMs <= 900000, `never above 15 minutes: ${c.retryAfterMs}`);
    clock.t += c.retryAfterMs;
    limiter.fail("10.0.0.1");
  }
  assert.equal(longest, 900000, "the wait reaches the 15 minute cap");
});

test("U5 the global lock lasts 900 times the base delay", () => {
  for (const delayMs of [10, 100, 2000]) {
    const clock = { t: 5_000_000 };
    const limiter = createLoginLimiter({ delayMs, now: () => clock.t });
    for (let i = 0; i < 101; i++) limiter.fail(`10.3.${i >> 8}.${i & 255}`);
    const start = clock.t;
    clock.t = start + 900 * delayMs - 1;
    assert.equal(limiter.check("10.9.9.9").ok, false, `delay ${delayMs}: locked 1 ms before ${900 * delayMs} ms`);
    clock.t = start + 900 * delayMs;
    assert.equal(limiter.check("10.9.9.9").ok, true, `delay ${delayMs}: open at ${900 * delayMs} ms`);
  }
});
