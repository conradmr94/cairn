// Whether a session could start (src/session/ready.js, GET /api/ready): what is said, and that nothing is spent or leaked to find out.
// The signed-out answers are stand-ins, shaped as Claude Code's own account report (accountInfo()) is: a machine these tests run on may or may
// not have a login, and none is looked for here.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { SIGNED_OUT, createReady, signedOut } from "../src/session/ready.js";
import { ConnectionRefused } from "../src/connections.js";
import { createAdapter } from "../src/adapter/fake.js";
import { startSessionServer } from "../src/session/server.js";
import { waitFor } from "./helpers.js";

const listOf = (inUse, connections, problem = null) => ({ list: () => ({ inUse, problem, connections: connections.map((c) => ({ problem: null, inUse: c.name === inUse, ...c })) }) });
const LOGIN = { name: "Claude login", kind: "login" };

test("signed out only when Claude Code says so", () => {
  assert.equal(signedOut({ apiProvider: "firstParty", tokenSource: "none" }), true);
  assert.equal(signedOut({ tokenSource: "none" }), true);
  assert.equal(signedOut({ apiProvider: "firstParty", subscriptionType: "A plan" }), false, "a subscription names no token source");
  assert.equal(signedOut({ tokenSource: "none", apiKeySource: "A_VARIABLE" }), false, "a key will do");
  assert.equal(signedOut({ apiProvider: "bedrock", tokenSource: "none" }), false, "a cloud has its own sign-in");
  for (const unclear of [{}, { apiProvider: "firstParty" }, null, "x"]) assert.equal(signedOut(unclear), null, "not said: not guessed");
});

test("the login is asked once for many, kept when it is there, and asked again soon when it is not", async () => {
  let at = 0;
  let account = { tokenSource: "none", email: "someone@example.com" };
  const asked = [];
  const ready = createReady({ adapter: { inspect: async (o) => (asked.push(o), { account }) }, home: "/the/home", now: () => at });
  const [a, b] = await Promise.all([ready(), ready()]);
  assert.deepEqual([a, b], [{ state: "signed_out", words: SIGNED_OUT }, a]);
  assert.deepEqual(asked, [{ cwd: "/the/home" }], "one question, about the home folder");
  assert.ok(!JSON.stringify(a).includes("someone"), "nothing about the account is passed on");
  account = { subscriptionType: "A plan" };
  assert.equal((await ready()).state, "signed_out");
  at += 3001;
  assert.deepEqual(await ready(), { state: "ready", words: null }, "signed in meanwhile: found out");
  at += 9 * 60_000;
  await ready();
  assert.equal(asked.length, 2, "kept");
});

test("what cannot be told is not said, and a refusal is said in its own words", async () => {
  const with_ = (inspect, more = {}) => createReady({ adapter: { inspect }, ...more })();
  assert.deepEqual(await with_(async () => { throw new Error("spawn failed /secret/path"); }), { state: "unknown", words: null });
  assert.deepEqual(await with_(() => new Promise(() => {}), { waitMs: 20 }), { state: "unknown", words: null });
  assert.deepEqual(await with_(async () => { throw new ConnectionRefused("Your settings send this to a gateway.", "login"); }), { state: "refused", words: "Your settings send this to a gateway." });
  assert.deepEqual(await createReady({ adapter: {} })(), { state: "unknown", words: null });
});

test("a key is taken as saved, a problem is said, and only the login in use is asked about", async () => {
  let asked = 0;
  const adapter = { inspect: async () => (asked++, { account: { tokenSource: "none" } }) };
  const key = { name: "Key", kind: "key" };
  const ready = createReady({ adapter, connections: listOf("Key", [LOGIN, key, { name: "Bad", kind: "gateway", problem: "Its address is not one." }]) });
  assert.equal((await ready()).state, "ready");
  assert.deepEqual(await ready("Bad"), { state: "refused", words: "Its address is not one." });
  assert.equal((await ready("Gone")).state, "refused");
  assert.equal((await ready("Claude login")).state, "unknown");
  assert.equal(asked, 0);
  assert.equal((await createReady({ adapter, connections: listOf("Claude login", [LOGIN]) })()).state, "signed_out");
});

const get = (port, path, headers = {}) => new Promise((resolve, reject) => {
  http.get({ host: "127.0.0.1", port, path, headers }, (res) => {
    let body = "";
    res.setEncoding("utf8").on("data", (d) => (body += d)).on("end", () => resolve({ status: res.statusCode, body }));
  }).on("error", reject);
});

test("GET /api/ready needs the token, starts no session, and a signed-out session says so and does not finish well", async (t) => {
  const adapter = createAdapter({ delayMs: 1, signedIn: false });
  const srv = await startSessionServer({ adapter, port: 0 });
  t.after(() => srv.close());
  assert.equal((await get(srv.port, "/api/ready")).status, 403);
  const token = { "x-undivided-token": srv.token };
  const r = await get(srv.port, "/api/ready", token);
  assert.deepEqual([r.status, JSON.parse(r.body)], [200, { state: "signed_out", words: SIGNED_OUT }]);
  assert.equal((await get(srv.port, "/api/sessions", token)).body, "[]", "nothing was started to find out");
  const live = srv.service.create({ cwd: process.cwd() });
  const sent = await fetch(`${srv.origin}/api/sessions/${encodeURIComponent(live.id)}/prompt`, { method: "POST", headers: { ...token, origin: srv.origin, "content-type": "application/json" }, body: JSON.stringify({ text: "hello" }) });
  assert.equal(sent.status, 200);
  await waitFor(() => srv.service.list()[0].turnOk === false);
  assert.match(JSON.stringify(live.state.items), /Not logged in/);
});

test("on port 80 the address a browser sends has no port in it, and is let in", async (t) => {
  let srv;
  try {
    srv = await startSessionServer({ adapter: createAdapter(), port: 80 });
  } catch (e) {
    return t.skip(`this account cannot use port 80 here (${e.code})`);
  }
  t.after(() => srv.close());
  for (const host of ["127.0.0.1", "localhost", "127.0.0.1:80"]) assert.equal((await get(80, "/api/hello", { host })).status, 200, host);
  for (const host of ["127.0.0.1:81", "evil.example"]) assert.equal((await get(80, "/api/hello", { host })).status, 403, host);
});
