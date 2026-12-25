// The composer, through adapter, state and server. T1 to T5, against the fake adapter
// and the recordings in test/fixtures/claude-daily/ (`image` and `commands`, E1's fourth spike):
//   T1 an image goes with the prompt            T2 a bad image is refused
//   T3 commands come from the SDK               T4 file names stay inside the folder
//   T5 CLI-only commands are not sent
// Nothing here starts the SDK or a real Claude Code.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { execFileSync } from "node:child_process";
import { createAdapter as createClaude } from "../src/adapter/claude.js";
import { createAdapter as createFake } from "../src/adapter/fake.js";
import { createReplayQuery, parseStream } from "../src/adapter/replay-query.js";
import { ImageRefused, checkImages, MAX_IMAGE_BASE64, MAX_IMAGES, MAX_TOTAL_IMAGE_BASE64 } from "../src/adapter/images.js";
import { CliOnlyCommand, cliOnlyNames } from "../src/adapter/commands.js";
import { CLI_ONLY } from "../src/adapter/cli-only-commands.js";
import { listFiles } from "../src/session/files.js";
import { initialState, reduce } from "../src/session/state.js";
import { createSessionService } from "../src/session/service.js";
import { startSessionServer } from "../src/session/server.js";
import { createReplaySessions, readRows } from "./replay-sessions.js";
import { tempRoot, waitFor } from "./helpers.js";

// ---- the recordings -----------------------------------------------------------------------------

const daily = (name, file) => new URL(`./fixtures/claude-daily/${name}/${file}`, import.meta.url);
const imageRows = parseStream(fs.readFileSync(daily("image", "stream.jsonl"), "utf8"));
const commandRows = parseStream(fs.readFileSync(daily("commands", "stream.jsonl"), "utf8"));
const commandList = JSON.parse(fs.readFileSync(daily("commands", "commands.json"), "utf8"));

// The recorded user message: the image block, then the text block.
const imageUser = imageRows.find((m) => m.type === "user" && m.isReplay === true);
const IMAGE = imageUser.message.content.find((b) => b.type === "image").source;
const IMAGE_TEXT = imageUser.message.content.find((b) => b.type === "text").text;
const IMAGE_BYTES = Buffer.from(IMAGE.data, "base64").length;
const GOOD = { mediaType: IMAGE.media_type, base64: IMAGE.data };
const CWD = "/scratch/work";

/** Reads a session's events into a list as they arrive. */
function watch(session) {
  const events = [];
  let wake = null;
  (async () => {
    for await (const e of session.events) {
      events.push(e);
      if (wake) wake();
    }
  })();
  return {
    events,
    async until(pred, { from = 0, ms = 3000, what = "event" } = {}) {
      const end = Date.now() + ms;
      for (;;) {
        for (let i = from; i < events.length; i++) if (pred(events[i], i)) return { event: events[i], index: i };
        if (Date.now() > end) throw new Error(`timed out waiting for ${what}; saw: ${events.map((e) => e.kind).join(", ")}`);
        await new Promise((r) => {
          wake = r;
          setTimeout(r, 25);
        });
      }
    },
    kind(k, opts = {}) {
      return this.until((e) => e.kind === k, { what: k, ...opts });
    },
  };
}

const fold = (events) => events.reduce(reduce, initialState());

// ---- T1 -----------------------------------------------------------------------------------------

test("an image goes with the prompt", async (t) => {
  // The Claude adapter: the SDK is given the shape E1 recorded, the state says one image was attached.
  const query = createReplayQuery({ rows: imageRows });
  const adapter = createClaude({ query, env: {} });
  const session = adapter.open({ cwd: CWD });
  t.after(() => session.close());
  const w = watch(session);
  session.send(IMAGE_TEXT, { images: [GOOD] });
  await w.kind("turn_end");

  const [{ uuid, ...first }, ...more] = query.calls[0].query.log.sent;
  assert.match(uuid, /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/, "it is known again by its uuid");
  assert.deepEqual([first, ...more], [{ type: "user", message: imageUser.message, parent_tool_use_id: null }], "the image block, then the text block, as recorded");
  const prompt = w.events.find((e) => e.kind === "prompt");
  assert.equal(prompt.text, IMAGE_TEXT);
  assert.deepEqual(prompt.images, [{ mediaType: "image/png", bytes: IMAGE_BYTES }]);
  assert.ok(!w.events.some((e) => e.kind === "unknown"), "an image prompt is not an unrecognised message");
  assert.equal(w.events.find((e) => e.kind === "text").text, "Red");

  const state = fold(w.events);
  const item = state.items.find((i) => i.type === "prompt");
  assert.deepEqual(item.images, [{ mediaType: "image/png", bytes: IMAGE_BYTES }], "the item carries the type and the size of each image");
  assert.equal(item.text, IMAGE_TEXT);
  assert.ok(!JSON.stringify(state).includes(IMAGE.data.slice(0, 48)), "never the bytes");
  assert.ok(!JSON.stringify(w.events).includes(IMAGE.data.slice(0, 48)), "not in the events either");
});

test("an image goes with the prompt: several images come first, in order, and a blank text is left out", async (t) => {
  const query = createReplayQuery({ rows: imageRows });
  const session = createClaude({ query, env: {} }).open({ cwd: CWD });
  t.after(() => session.close());
  const w = watch(session);
  const second = { mediaType: "image/jpeg", base64: "/9j/4AAQSkZJRgABAQ==" };
  session.send("   ", { images: [GOOD, second] });
  await w.kind("turn_end");
  const [sent] = query.calls[0].query.log.sent;
  assert.deepEqual(sent.message.content, [
    { type: "image", source: { type: "base64", media_type: "image/png", data: GOOD.base64 } },
    { type: "image", source: { type: "base64", media_type: "image/jpeg", data: second.base64 } },
  ]);
  assert.equal(sent.parent_tool_use_id, null);

  // No images: the prompt is sent as it always was, a plain string.
  const plain = createReplayQuery({ rows: imageRows });
  const s2 = createClaude({ query: plain, env: {} }).open({ cwd: CWD });
  t.after(() => s2.close());
  const w2 = watch(s2);
  s2.send("just words");
  await w2.kind("turn_end");
  assert.equal(plain.calls[0].query.log.sent[0].message.content, "just words");
});

test("an image goes with the prompt: the fake takes it too, and a reload shows the same item", async (t) => {
  const session = createFake({ delayMs: 1 }).open({ cwd: CWD });
  t.after(() => session.close());
  const w = watch(session);
  session.send("what is this", { images: [GOOD] });
  await w.kind("turn_end");
  const prompt = w.events.find((e) => e.kind === "prompt");
  assert.deepEqual(prompt.images, [{ mediaType: "image/png", bytes: IMAGE_BYTES }]);
  assert.ok(!JSON.stringify(w.events).includes(IMAGE.data.slice(0, 48)));

  // History: the SDK's reader returns the image block whole; the item is the same one the live stream gave.
  const rows = readRows(daily("image", "transcript.jsonl"));
  const sdk = createReplaySessions({ sessions: [{ sessionId: rows[0].sessionId, cwd: CWD, rows }] });
  const past = await createClaude({ env: {}, query: createReplayQuery({ rows: imageRows }), sessions: sdk }).history(rows[0].sessionId);
  const item = fold(past).items.find((i) => i.type === "prompt");
  assert.deepEqual(item.images, [{ mediaType: "image/png", bytes: IMAGE_BYTES }]);
  assert.equal(item.text, IMAGE_TEXT);
  assert.ok(!past.some((e) => e.kind === "unknown"));
  assert.ok(!JSON.stringify(past).includes(IMAGE.data.slice(0, 48)));
});

// ---- T2 -----------------------------------------------------------------------------------------

const BAD_IMAGES = [
  ["a type the SDK does not take (svg)", { mediaType: "image/svg+xml", base64: IMAGE.data }, /image\/svg\+xml|type/i],
  ["a type the SDK does not take (pdf)", { mediaType: "application/pdf", base64: IMAGE.data }, /application\/pdf|type/i],
  ["a type the SDK does not take (bmp)", { mediaType: "image/bmp", base64: IMAGE.data }, /image\/bmp|type/i],
  ["no type", { base64: IMAGE.data }, /type/i],
  ["a type that is not text", { mediaType: 5, base64: IMAGE.data }, /type/i],
  ["no data", { mediaType: "image/png", base64: "" }, /base64|data|empty/i],
  ["data that is not base64", { mediaType: "image/png", base64: "this is not base64!" }, /base64/i],
  ["a data: URL", { mediaType: "image/png", base64: `data:image/png;base64,${IMAGE.data}` }, /base64/i],
  ["base64 with a character missing", { mediaType: "image/png", base64: IMAGE.data.slice(0, -1) }, /base64/i],
  ["an image over the limit", { mediaType: "image/png", base64: "A".repeat(MAX_IMAGE_BASE64 + 4) }, /too large|over|limit|MiB/i],
  ["an entry that is not an object", "image.png", /image/i],
];

test("a bad image is refused", async (t) => {
  const query = createReplayQuery({ rows: imageRows });
  const claude = createClaude({ query, env: {} }).open({ cwd: CWD });
  const fake = createFake({ delayMs: 1 }).open({ cwd: CWD });
  t.after(() => Promise.all([claude.close(), fake.close()]));
  const cw = watch(claude);
  const fw = watch(fake);
  for (const [name, bad, why] of BAD_IMAGES) {
    for (const [who, session] of [["claude", claude], ["fake", fake]]) {
      assert.throws(
        () => session.send("look at this", { images: [GOOD, bad] }),
        (e) => e instanceof ImageRefused && e.message.length > 10 && why.test(e.message),
        `${who}: ${name}`,
      );
    }
  }
  for (const [name, images] of [["images that are not a list", "nope"], ["more images than a prompt may have", Array.from({ length: MAX_IMAGES + 1 }, () => GOOD)]]) {
    for (const session of [claude, fake]) assert.throws(() => session.send("look", { images }), (e) => e instanceof ImageRefused && e.message.length > 10, name);
  }
  // Nothing was sent: the SDK was not even started, and no prompt reached either stream.
  assert.equal(query.calls.length, 0);
  assert.ok(!cw.events.some((e) => ["prompt", "queued", "turn_end"].includes(e.kind)));
  assert.ok(!fw.events.some((e) => ["prompt", "queued", "turn_end"].includes(e.kind)));

  // And the session is still usable afterwards.
  claude.send(IMAGE_TEXT, { images: [GOOD] });
  await cw.kind("turn_end");
  assert.equal(query.calls.length, 1);
});

test("a bad image is refused: the limits are exact, and a legal one passes", () => {
  assert.equal(MAX_IMAGE_BASE64, 5 * 1024 * 1024, "the binary's maxBase64Size");
  assert.ok(MAX_IMAGES >= 1 && MAX_IMAGES <= 20);
  const max = { mediaType: "image/png", base64: "A".repeat(MAX_IMAGE_BASE64) };
  assert.doesNotThrow(() => checkImages([max]));
  assert.throws(() => checkImages([{ mediaType: "image/png", base64: "A".repeat(MAX_IMAGE_BASE64 + 4) }]), ImageRefused);
  for (const type of ["image/png", "image/jpeg", "image/gif", "image/webp"]) assert.doesNotThrow(() => checkImages([{ mediaType: type, base64: "AAAA" }]), type);
  assert.doesNotThrow(() => checkImages(Array.from({ length: MAX_IMAGES }, () => GOOD)));
  assert.throws(() => checkImages(Array.from({ length: MAX_IMAGES + 1 }, () => GOOD)), ImageRefused);
  assert.doesNotThrow(() => checkImages([]));
  assert.doesNotThrow(() => checkImages(undefined));
  // The total is bounded as well, so the body of a prompt is.
  const per = Math.floor(MAX_TOTAL_IMAGE_BASE64 / MAX_IMAGE_BASE64);
  assert.throws(() => checkImages(Array.from({ length: per + 1 }, () => max)), ImageRefused, "the sum of the images is bounded");
});

// ---- servers ------------------------------------------------------------------------------------

/** A fake adapter that notes every call that reaches its sessions. */
function spy(inner) {
  const calls = [];
  return {
    calls,
    capabilities: (...a) => inner.capabilities(...a),
    commandsIn: (...a) => (calls.push(["commandsIn", ...a]), inner.commandsIn(...a)),
    open(opts) {
      const s = inner.open(opts);
      return {
        events: s.events,
        get sessionId() {
          return s.sessionId;
        },
        commands: (...a) => s.commands?.(...a),
        send: (...a) => (calls.push(["send", ...a]), s.send(...a)),
        interrupt: (...a) => s.interrupt(...a),
        answer: (...a) => s.answer(...a),
        setMode: (...a) => s.setMode(...a),
        setModel: (...a) => s.setModel(...a),
        close: (...a) => s.close(...a),
      };
    },
  };
}

function call(port, method, urlPath, { headers = {}, json, body } = {}) {
  return new Promise((resolve, reject) => {
    const data = json !== undefined ? JSON.stringify(json) : body;
    const h = { ...(json !== undefined ? { "Content-Type": "application/json" } : {}), ...headers };
    if (data !== undefined) h["Content-Length"] = Buffer.byteLength(data);
    const req = http.request({ host: "127.0.0.1", port, method, path: urlPath, headers: h }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (d) => (text += d));
      res.on("end", () => {
        let parsed = null;
        try { parsed = JSON.parse(text); } catch { /* not JSON */ }
        resolve({ status: res.statusCode, headers: res.headers, body: text, json: parsed });
      });
    });
    req.on("error", reject);
    if (data !== undefined) req.write(data);
    req.end();
  });
}

async function startServer(t, opts = {}) {
  const adapter = spy(createFake({ delayMs: 1 }));
  const srv = await startSessionServer({ adapter, port: 0, host: "127.0.0.1", ...opts });
  t.after(() => srv.close());
  const page = await call(srv.port, "GET", "/");
  const token = /<meta name="undivided-token" content="([^"]+)">/.exec(page.body)?.[1];
  assert.ok(token);
  const auth = { "X-Undivided-Token": token, Origin: srv.origin };
  const cwd = opts.cwd ?? tempRoot(t);
  const post = (p, json, headers = auth) => call(srv.port, "POST", p, { headers, json });
  const created = await post("/api/sessions", { cwd });
  assert.equal(created.status, 200, created.body);
  const id = created.json.id;
  return { srv, adapter, auth, cwd, id, post, get: (p, headers = {}) => call(srv.port, "GET", p, { headers }), state: () => srv.service.get(id).state };
}

test("an image goes with the prompt: over HTTP, one legal image fits the body limit and the state has no bytes", async (t) => {
  const ctx = await startServer(t);
  const max = { mediaType: "image/png", base64: "A".repeat(MAX_IMAGE_BASE64) };
  const r = await ctx.post(`/api/sessions/${ctx.id}/prompt`, { text: "what is this", images: [max, GOOD] });
  assert.equal(r.status, 200, r.body);
  await waitFor(() => ctx.state().items.some((i) => i.type === "prompt"));
  const item = ctx.state().items.find((i) => i.type === "prompt");
  assert.deepEqual(item.images, [{ mediaType: "image/png", bytes: (MAX_IMAGE_BASE64 / 4) * 3 }, { mediaType: "image/png", bytes: IMAGE_BYTES }]);
  assert.ok(!JSON.stringify(ctx.state()).includes("AAAAAAAAAAAAAAAA"), "no bytes in the state");
  // An image alone is a prompt; no text and no image is not.
  assert.equal((await ctx.post(`/api/sessions/${ctx.id}/prompt`, { text: "", images: [GOOD] })).status, 200);
  assert.equal((await ctx.post(`/api/sessions/${ctx.id}/prompt`, { text: "" })).status, 400);
  assert.equal((await ctx.post(`/api/sessions/${ctx.id}/prompt`, { text: "x", images: "nope" })).status, 400);
});

test("a bad image is refused: over HTTP, with a reason, and the adapter is never reached", async (t) => {
  const ctx = await startServer(t);
  const p = `/api/sessions/${ctx.id}/prompt`;
  for (const [name, bad, why] of BAD_IMAGES) {
    const r = await ctx.post(p, { text: "look", images: [bad] });
    assert.ok(r.status === 400 || r.status === 413, `${name}: ${r.status}`);
    assert.match(r.json.error, why, name);
  }
  assert.equal((await ctx.post(p, { text: "look", images: Array.from({ length: MAX_IMAGES + 1 }, () => GOOD) })).status, 400);
  assert.equal(ctx.adapter.calls.length, 0, "nothing was sent to the session");
  assert.equal(ctx.state().items.length, 0);

  // The body is bounded: a prompt route allows an image, not anything.
  const huge = JSON.stringify({ text: "x".repeat(17 * 1024 * 1024) });
  assert.equal((await call(ctx.srv.port, "POST", p, { headers: { ...ctx.auth, "Content-Type": "application/json" }, body: huge })).status, 413);
  // Other routes keep the small limit.
  const big = JSON.stringify({ mode: "x".repeat(2 * 1024 * 1024) });
  assert.equal((await call(ctx.srv.port, "POST", `/api/sessions/${ctx.id}/mode`, { headers: { ...ctx.auth, "Content-Type": "application/json" }, body: big })).status, 413);
  assert.equal(ctx.adapter.calls.length, 0);
});

// ---- T3 -----------------------------------------------------------------------------------------

// The rows of the recorded list that stay in the Claude Code CLI.
const KEPT_IN_CLI = ["doctor", "fast", "mcp"];
const offered = commandList
  .filter((c) => !KEPT_IN_CLI.includes(c.name))
  .map((c) => ({ name: c.name, description: c.description, ...(typeof c.argumentHint === "string" && c.argumentHint ? { argumentHint: c.argumentHint } : {}) }));

test("commands come from the SDK", async (t) => {
  assert.equal(commandList.length, 62);
  assert.equal(offered.length, 59);
  const query = createReplayQuery({ rows: commandRows, commands: commandList });
  const adapter = createClaude({ query, env: {} });

  // The list is the SDK's, less the commands the requirements keep in the CLI, and nothing else.
  const caps = await adapter.capabilities();
  assert.deepEqual(caps.commands, offered);
  assert.ok(caps.commands.every((c) => commandList.some((r) => r.name === c.name)), "no command the SDK did not report");
  assert.ok(caps.commands.every((c) => Object.keys(c).every((k) => ["name", "description", "argumentHint"].includes(k))));
  assert.deepEqual(caps.commands.find((c) => c.name === "hello-spike"), { name: "hello-spike", description: "Spike command that echoes its argument (project)", argumentHint: "<word>" });
  assert.ok(!("argumentHint" in caps.commands.find((c) => c.name === "context")), "an empty hint is left out");
  assert.ok(!caps.commands.some((c) => ["doctor", "checkup", "fast"].includes(c.name)));
  assert.ok(caps.modes.includes("default") && caps.models.length > 0, "the rest of the capabilities are as they were");

  // A session asks for its own list (a project's custom commands are in it).
  const session = adapter.open({ cwd: CWD });
  t.after(() => session.close());
  assert.deepEqual(await session.commands(), offered);

  // The fake keeps to the same shape and has a command that is kept in the CLI, which is not offered.
  const fakeCaps = await createFake().capabilities();
  assert.ok(fakeCaps.commands.length >= 3);
  assert.ok(fakeCaps.commands.every((c) => typeof c.name === "string" && typeof c.description === "string"));
  assert.ok(!fakeCaps.commands.some((c) => c.name === "doctor"));
  assert.ok(fakeCaps.commands.some((c) => c.name === "context"));
});

test("commands come from the SDK: a slash command shows as what was typed, with its output as a reply", async (t) => {
  const query = createReplayQuery({ rows: commandRows, commands: commandList });
  const session = createClaude({ query, env: {} }).open({ cwd: CWD });
  t.after(() => session.close());
  const w = watch(session);

  const kinds = (events, deltas = true) => events.map((e) => e.kind).filter((k) => k !== "session" && k !== "connection" && (deltas || k !== "text_delta")); // a model turn streams deltas; a local command's output does not
  const run = async (text) => {
    const from = w.events.length;
    session.send(text);
    const { index } = await w.until((e, i) => i >= from && e.kind === "turn_end", { what: `the end of ${text}` });
    return w.events.slice(from, index + 1);
  };

  // A local command: the stream has no user row at all (the SDK does not echo it), only the output.
  const context = await run("/context");
  assert.deepEqual(kinds(context), ["prompt", "text", "turn_end"]);
  assert.equal(context.find((e) => e.kind === "prompt").text, "/context");
  assert.equal(context.find((e) => e.kind === "prompt").queueId, null);
  assert.match(context.find((e) => e.kind === "text").text, /^## Context Usage/);
  assert.equal(context.at(-1).ok, true);

  // The user typed /cost, which the SDK resolves to /usage: the prompt is what was typed.
  const cost = await run("/cost");
  assert.deepEqual(kinds(cost), ["prompt", "text", "turn_end"]);
  assert.equal(cost.find((e) => e.kind === "prompt").text, "/cost");
  assert.match(cost.find((e) => e.kind === "text").text, /subscription/);

  // A custom command: the SDK echoes it as XML; the prompt is what was typed, and a normal turn follows.
  const hello = await run("/hello-spike red");
  assert.deepEqual(kinds(hello, false), ["prompt", "text", "turn_end"]);
  assert.equal(hello.find((e) => e.kind === "prompt").text, "/hello-spike red");
  assert.equal(hello.find((e) => e.kind === "text").text, "PONG red");

  assert.ok(!w.events.some((e) => e.kind === "unknown"), "no message Undivided does not recognise");
  const state = fold(w.events);
  assert.deepEqual(state.items.filter((i) => ["prompt", "reply"].includes(i.type)).map((i) => i.type), ["prompt", "reply", "prompt", "reply", "prompt", "reply"]);
  assert.ok(!state.items.some((i) => i.type === "unknown"));
  assert.deepEqual(query.calls[0].query.log.sent.map((m) => m.message.content), ["/context", "/cost", "/hello-spike red"], "sent as typed, as plain text");
});

test("commands come from the SDK: a past session reads the same, minus the output the SDK does not keep", async () => {
  const rows = readRows(daily("commands", "transcript.jsonl"));
  const sdk = createReplaySessions({ sessions: [{ sessionId: rows[0].sessionId, cwd: CWD, rows }] });
  const events = await createClaude({ env: {}, query: createReplayQuery({ rows: commandRows }), sessions: sdk }).history(rows[0].sessionId);
  assert.ok(!events.some((e) => e.kind === "unknown"), "no message Undivided does not recognise");
  const state = fold(events);
  assert.deepEqual(
    state.items.filter((i) => i.type === "prompt").map((i) => i.text),
    ["/context", "/usage", "/hello-spike red", "/definitely-not-a-command"],
    "each as typed (the SDK's reader says /usage for /cost), the custom one without its XML",
  );
  assert.ok(state.items.some((i) => i.type === "reply" && i.text === "PONG red"));
});

test("commands come from the SDK: the fake handles a local command without looking at keywords", async (t) => {
  const session = createFake({ delayMs: 1 }).open({ cwd: CWD });
  t.after(() => session.close());
  const w = watch(session);
  // The fake's script is chosen by words in the prompt; a command's arguments never choose one.
  session.send("/context think agent question write plan unknown");
  await w.kind("turn_end");
  assert.deepEqual(w.events.map((e) => e.kind).filter((k) => k !== "session"), ["prompt", "text", "turn_end"]);
  assert.equal(w.events.find((e) => e.kind === "prompt").text, "/context think agent question write plan unknown");
  assert.match(w.events.find((e) => e.kind === "text").text, /context/i);

  const from = w.events.length;
  session.send("/cost");
  await w.until((e, i) => i >= from && e.kind === "turn_end");
  assert.deepEqual(w.events.slice(from).map((e) => e.kind), ["prompt", "text", "turn_end"]);

  const at = w.events.length;
  session.send("/hello think");
  await w.until((e, i) => i >= at && e.kind === "turn_end");
  assert.deepEqual(w.events.slice(at).map((e) => e.kind), ["prompt", "text", "turn_end"], "a custom command is a normal turn, keyword-free too");
  assert.ok(!w.events.some((e) => e.kind === "unknown" || e.kind === "thinking"));
});

test("commands come from the SDK: the server hands a session its list, and needs the token for it", async (t) => {
  const ctx = await startServer(t);
  const r = await ctx.get(`/api/sessions/${ctx.id}/commands`, { "X-Undivided-Token": ctx.auth["X-Undivided-Token"] });
  assert.equal(r.status, 200, r.body);
  assert.deepEqual(r.json.commands, (await createFake().capabilities()).commands);
  assert.equal((await ctx.get(`/api/sessions/${ctx.id}/commands`)).status, 403);
  assert.equal((await ctx.get("/api/sessions/nope/commands", { "X-Undivided-Token": ctx.auth["X-Undivided-Token"] })).status, 404);
  const caps = await ctx.get("/api/capabilities");
  assert.deepEqual(caps.json.commands, (await createFake().capabilities()).commands);
});

// ---- T4 -----------------------------------------------------------------------------------------

const SECRET = "SECRET-FILE-CONTENT-7f3a";

function haveGit() {
  try {
    execFileSync("git", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

/** A project folder with source files, ignored files, dot folders and links that point outside it. */
function makeProject(t, { git }) {
  const base = tempRoot(t);
  const root = path.join(base, "project");
  const outside = path.join(base, "outside");
  fs.mkdirSync(path.join(outside, "deep"), { recursive: true });
  fs.writeFileSync(path.join(outside, "outside-secret.txt"), SECRET);
  fs.writeFileSync(path.join(outside, "deep", "also-outside.txt"), SECRET);
  const put = (rel, text = "content") => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  };
  fs.mkdirSync(root);
  for (const rel of ["src/app.js", "src/util.js", "src/deep/nested/widget.js", "README.md", "notes.txt"]) put(rel, SECRET);
  put(".gitignore", "ignored.txt\nbuild/\n*.log\n");
  put("ignored.txt", SECRET);
  put("build/out.js", SECRET);
  put("debug.log", SECRET);
  put(".hidden/inner.txt", SECRET);
  put("node_modules/pkg/index.js", SECRET);
  for (let i = 0; i < 120; i++) put(`many/f${String(i).padStart(3, "0")}.txt`);
  fs.symlinkSync(outside, path.join(root, "link-out"));
  fs.symlinkSync(path.join(outside, "outside-secret.txt"), path.join(root, "link-file"));
  fs.symlinkSync(path.join(outside, "deep"), path.join(root, "src", "link-up"));
  fs.symlinkSync(path.join(base, "does-not-exist"), path.join(root, "link-dangling"));
  if (git) execFileSync("git", ["init", "-q"], { cwd: root });
  return { root, outside };
}

const names = (r) => r.json.files;

test("file names stay inside the folder", async (t) => {
  for (const git of haveGit() ? [true, false] : [false]) {
    const { root } = makeProject(t, { git });
    const ctx = await startServer(t, { cwd: root });
    const tok = { "X-Undivided-Token": ctx.auth["X-Undivided-Token"] };
    const url = (q) => `/api/sessions/${ctx.id}/files?q=${encodeURIComponent(q)}`;
    const label = git ? "a git work tree" : "a plain folder";

    // It needs the token, as the past routes do; nothing is listed without it.
    assert.equal((await ctx.get(url(""))).status, 403, label);
    assert.equal((await ctx.get(url(""), { ...tok, Origin: "http://evil.example" })).status, 403, label);

    const all = await ctx.get(url(""), tok);
    assert.equal(all.status, 200, `${label}: ${all.body}`);
    assert.ok(Array.isArray(names(all)) && names(all).length > 0 && names(all).length <= 50, `${label}: up to 50`);
    assert.ok(!all.body.includes(SECRET), "file names only, never contents");

    const app = await ctx.get(url("app"), tok);
    assert.deepEqual(names(app), ["src/app.js"], `${label}: a match, relative to the folder`);
    assert.deepEqual(names(await ctx.get(url("WIDGET"), tok)), ["src/deep/nested/widget.js"], `${label}: case does not matter`);
    assert.deepEqual(names(await ctx.get(url("readme"), tok)), ["README.md"]);

    // Nothing through a link that points out of the folder, and nothing ignored.
    for (const q of ["", "secret", "outside", "link", "deep", "inner", "ignored", "out.js", "debug", "pkg", "index"]) {
      const r = await ctx.get(url(q), tok);
      assert.equal(r.status, 200, q);
      for (const f of names(r)) {
        assert.ok(!/^link-|\/link-|outside|^\.\.|^\//.test(f), `${label}: "${f}" for q=${JSON.stringify(q)}`);
        assert.ok(!["ignored.txt", "build/out.js", "debug.log"].includes(f), `${label}: ignored file ${f}`);
      }
    }
    if (!git) {
      for (const q of ["", "inner", "pkg", "index"]) assert.ok(!names(await ctx.get(url(q), tok)).some((f) => /node_modules|\.hidden/.test(f)), `a plain folder skips dot folders and node_modules (q=${q})`);
    }

    // At most 50, and q is a filter, not a path.
    const many = await ctx.get(url("f0"), tok);
    assert.equal(names(many).length, 50, label);
    assert.ok(names(many).every((f) => f.startsWith("many/f0")));
    assert.equal((await ctx.get(url("../outside"), tok)).status, 400, `${label}: .. is refused`);
    assert.equal((await ctx.get(url("src/../../x"), tok)).status, 400);
    assert.equal((await ctx.get(url("a\u0000b"), tok)).status, 400);
    assert.equal((await ctx.get(url("x".repeat(201)), tok)).status, 400, "q has a length cap");
    assert.equal((await ctx.get(url("x".repeat(200)), tok)).status, 200);
    assert.equal((await ctx.get(`/api/sessions/nope/files?q=a`, tok)).status, 404);
    assert.equal(ctx.adapter.calls.length, 0, "the route never reaches the session");
  }
});

test("file names stay inside the folder: a folder that is gone, and the bounds", async (t) => {
  const { root } = makeProject(t, { git: false });
  const ctx = await startServer(t, { cwd: root });
  const tok = { "X-Undivided-Token": ctx.auth["X-Undivided-Token"] };
  fs.rmSync(root, { recursive: true, force: true });
  const gone = await ctx.get(`/api/sessions/${ctx.id}/files?q=a`, tok);
  assert.equal(gone.status, 404);
  assert.match(gone.json.error, /folder/);

  // listFiles itself is bounded in count and time.
  const dir = tempRoot(t);
  for (let i = 0; i < 300; i++) fs.writeFileSync(path.join(dir, `file-${i}.txt`), "x");
  const capped = await listFiles(dir, "", { maxScan: 100 });
  assert.equal(capped.truncated, true, "stopped scanning at the bound");
  assert.ok(capped.files.length <= 50);
  const timed = await listFiles(dir, "", { timeMs: 0 });
  assert.equal(timed.truncated, true, "stopped at the time bound");
  const full = await listFiles(dir, "file-29.");
  assert.equal(full.truncated, false);
  assert.deepEqual(full.files, ["file-29.txt"]);
  await assert.rejects(listFiles(dir, "..", {}), /\.\./);
});

// ---- T5 -----------------------------------------------------------------------------------------

const CLI_ONLY_TYPED = ["/doctor", "/doctor now", "/DOCTOR", "  /doctor", "/checkup", "/login", "/logout", "/bug", "/btw what is this", "/plugin install x", "/ide", "/fast", "/vim", "/theme dark", "/keybindings", "/bg", "/worktree new", "/mcp"];

test("CLI-only commands are not sent", async (t) => {
  // The service: the Claude adapter over the recording, and the fake.
  const query = createReplayQuery({ rows: commandRows, commands: commandList });
  const harness = [
    ["claude", createClaude({ query, env: {} })],
    ["fake", createFake({ delayMs: 1 })],
  ];
  for (const [who, adapter] of harness) {
    const service = createSessionService({ adapter });
    t.after(() => service.shutdown());
    const live = service.create({ cwd: CWD });
    const before = live.seq;
    for (const text of CLI_ONLY_TYPED) {
      assert.throws(
        () => live.send(text),
        (e) => {
          if (!(e instanceof CliOnlyCommand)) return false;
          const name = text.trim().split(/\s+/)[0].toLowerCase();
          return e.message.includes("terminal") && e.message.includes(name) && e.command === name.slice(1);
        },
        `${who}: ${text}`,
      );
    }
    assert.equal(live.seq, before, `${who}: nothing reached the session, so nothing happened in it`);
    assert.equal(live.state.items.length, 0);
  }
  assert.equal(query.calls.length, 0, "the SDK was never started for any of them");

  // Directly at the adapters too: the last gate before the SDK.
  const direct = createClaude({ query, env: {} }).open({ cwd: CWD });
  t.after(() => direct.close());
  assert.throws(() => direct.send("/doctor"), CliOnlyCommand);
  assert.equal(query.calls.length, 0);
});

test("CLI-only commands are not sent: over HTTP the answer says what to run in the terminal", async (t) => {
  const ctx = await startServer(t);
  const p = `/api/sessions/${ctx.id}/prompt`;
  for (const text of ["/doctor", "/login", "/fast on"]) {
    const r = await ctx.post(p, { text });
    assert.equal(r.status, 400, text);
    assert.match(r.json.error, /terminal/, "it says where to run it");
    assert.ok(r.json.error.includes(text.split(" ")[0]), "and which command");
    assert.equal(r.json.command, text.split(" ")[0].slice(1));
  }
  assert.equal(ctx.adapter.calls.length, 0);
  assert.equal(ctx.state().items.length, 0, "nothing was added to the session");
  // A command that is not kept in the CLI goes through, and so does one nobody reported.
  assert.equal((await ctx.post(p, { text: "/context" })).status, 200);
  await waitFor(() => ctx.state().phase === "finished");
  assert.equal((await ctx.post(p, { text: "/not-reported-anywhere please" })).status, 200);
  await waitFor(() => ctx.state().items.filter((i) => i.type === "prompt").length === 2 && ctx.state().phase === "finished");
  assert.deepEqual(ctx.adapter.calls.map((c) => c[1]), ["/context", "/not-reported-anywhere please"]);
});

test("CLI-only commands are not sent: a name the SDK does not report is sent as plain text", async (t) => {
  const query = createReplayQuery({ rows: commandRows, commands: commandList });
  const session = createClaude({ query, env: {} }).open({ cwd: CWD });
  t.after(() => session.close());
  const w = watch(session);
  assert.ok(!commandList.some((c) => c.name === "definitely-not-a-command"));
  session.send("/definitely-not-a-command");
  await w.kind("turn_end");
  assert.equal(query.calls[0].query.log.sent[0].message.content, "/definitely-not-a-command", "as Claude Code itself does");
  assert.equal(w.events.find((e) => e.kind === "prompt").text, "/definitely-not-a-command");
  assert.match(w.events.find((e) => e.kind === "text").text, /no command by that name/);
  assert.ok(!w.events.some((e) => e.kind === "unknown"));
});

test("CLI-only commands are not sent: each name is listed once, with why it stays in the CLI", () => {
  assert.ok(CLI_ONLY.length >= 8);
  const seen = new Set();
  for (const entry of CLI_ONLY) {
    assert.ok(entry.names.length > 0 && entry.names.every((n) => /^[a-z][a-z0-9:-]*$/.test(n)), JSON.stringify(entry));
    assert.ok(typeof entry.requirement === "string" && entry.requirement.trim(), JSON.stringify(entry));
    for (const n of entry.names) {
      assert.ok(!seen.has(n), `${n} is listed once`);
      seen.add(n);
    }
  }
  for (const n of ["login", "logout", "doctor", "bug", "btw", "fast", "ide", "vim", "keybindings", "theme"]) assert.ok(seen.has(n), n);
  // What E1's own smoke relies on is never blocked.
  for (const n of ["context", "cost", "usage", "compact", "clear", "hello-spike"]) assert.ok(!seen.has(n), n);
});

// ---- fix round 1 --------------------------------------------------------------------------------

test("a command typed with spaces around it leaves nothing stale, queued or not", async (t) => {
  const query = createReplayQuery({ rows: commandRows, commands: commandList });
  const session = createClaude({ query, env: {} }).open({ cwd: CWD });
  t.after(() => session.close());
  const w = watch(session);
  session.send(" /context"); // the SDK reads it as /context; what was sent has a space in front
  session.send("/cost "); // sent while the first runs: queued
  await w.until((e) => e.kind === "turn_end" && w.events.filter((x) => x.kind === "prompt").length === 2 && w.events.filter((x) => x.kind === "turn_end").length >= 2, { what: "both commands" });
  const prompts = w.events.filter((e) => e.kind === "prompt");
  assert.deepEqual(prompts.map((p) => p.text), ["/context", "/cost"], "each shown as typed, not under the first one's name");
  assert.equal(prompts[1].queueId, "q1", "the queued one is matched to its queue item");
  assert.deepEqual(fold(w.events).queue, [], "no queue item is left behind");

  const from = w.events.length;
  session.send("/context  ");
  await w.until((e, i) => i >= from && e.kind === "turn_end", { from, what: "a third command" });
  assert.equal(w.events.slice(from).find((e) => e.kind === "prompt").text, "/context");
  assert.equal(w.events.slice(from).find((e) => e.kind === "prompt").queueId, null);
});

test("commands the SDK itself calls terminal-only are not offered or sent", async (t) => {
  const init = commandRows.find((m) => m.type === "system" && m.subtype === "init");
  assert.deepEqual(init.terminal_slash_commands, ["doctor", "send-to-project", "color", "focus", "reload-plugins"]);
  const query = createReplayQuery({ rows: commandRows, commands: commandList });
  const session = createClaude({ query, env: {} }).open({ cwd: CWD });
  t.after(() => session.close());
  const w = watch(session);
  assert.ok((await session.commands()).some((c) => c.name === "color"), "before the session reports its init, only the static list applies");
  session.send("/context");
  await w.kind("turn_end");
  const after = (await session.commands()).map((c) => c.name);
  for (const n of ["send-to-project", "color", "focus", "reload-plugins", "doctor", "fast", "mcp"]) assert.ok(!after.includes(n), `${n} is not offered`);
  assert.ok(after.includes("context") && after.includes("hello-spike"));
  const calls = query.calls[0].query.log.sent.length;
  for (const text of ["/color red", "/focus", "/send-to-project x", "/reload-plugins"]) {
    assert.throws(() => session.send(text), (e) => e instanceof CliOnlyCommand && /terminal/.test(e.message) && e.message.includes(text.split(" ")[0]), text);
  }
  assert.equal(query.calls[0].query.log.sent.length, calls, "nothing was sent");

  // The field missing or malformed is no reason to fail: the static list stands.
  assert.deepEqual([...cliOnlyNames([], undefined)].sort(), [...cliOnlyNames()].sort());
  for (const bad of [null, "doctor", 5, {}, [1, null, "", "Has Space", "../x", { a: 1 }]]) assert.doesNotThrow(() => cliOnlyNames([], bad), JSON.stringify(bad));
  assert.deepEqual([...cliOnlyNames([], bad0())].sort(), [...cliOnlyNames()].sort(), "junk entries add nothing");
  assert.ok(cliOnlyNames([], ["Color", "x-y"]).has("color"));
  function bad0() {
    return [1, null, "", "Has Space", "../x", { a: 1 }];
  }
});

test("file names: a match past the scan bound of git's list is still found", async (t) => {
  if (!haveGit()) return t.skip("no git");
  const dir = tempRoot(t);
  execFileSync("git", ["init", "-q"], { cwd: dir });
  for (let i = 0; i < 150; i++) fs.writeFileSync(path.join(dir, `a${String(i).padStart(3, "0")}.txt`), "x");
  fs.writeFileSync(path.join(dir, "zzz-target.txt"), "x");
  const found = await listFiles(dir, "zzz-target", { maxScan: 100 });
  assert.deepEqual(found.files, ["zzz-target.txt"], "git's whole list is filtered before anything is cut");
  const some = await listFiles(dir, "a1", { maxScan: 100 });
  assert.ok(some.files.length > 0 && some.files.length <= 50);
});

// ---- notes from use (2026-12-08): a message shows when it is sent, and any file can be dropped ---------------------

test("a message sent while idle is in the conversation at once, and Claude Code's echo takes the same row", async (t) => {
  const query = createReplayQuery({ rows: imageRows });
  const session = createClaude({ query, env: {} }).open({ cwd: CWD });
  t.after(() => session.close());
  const w = watch(session);
  session.send(IMAGE_TEXT, { images: [GOOD] });
  await w.kind("turn_end");
  const kinds = w.events.map((e) => e.kind);
  const sending = w.events.find((e) => e.kind === "sending");
  const prompt = w.events.find((e) => e.kind === "prompt");
  assert.ok(sending, "said when it was sent");
  assert.ok(kinds.indexOf("sending") < kinds.indexOf("prompt"));
  assert.equal(sending.text, IMAGE_TEXT);
  assert.deepEqual(sending.images, [{ mediaType: "image/png", bytes: IMAGE_BYTES }], "the size, never the bytes");
  assert.equal(prompt.sendId, sending.sendId);

  // Before the echo: one row, the session working. After it: still one row, now with its id.
  const before = fold(w.events.slice(0, kinds.indexOf("sending") + 1));
  assert.deepEqual(before.items.map((i) => [i.type, i.text, i.sending]), [["prompt", IMAGE_TEXT, true]]);
  assert.equal(before.phase, "working");
  const after = fold(w.events);
  const rows = after.items.filter((i) => i.type === "prompt");
  assert.equal(rows.length, 1, "not shown twice");
  assert.equal(rows[0].id, before.items[0].id);
  assert.equal(rows[0].sending, undefined);
  assert.equal(typeof rows[0].promptId, "string");
  assert.equal(after.items.indexOf(rows[0]), 0, "where it was put");
});

test("a dropped file: the one in the session's folder is named, anything else is kept as a copy", async (t) => {
  const { placeDrop, dropName, dropsRoot, MAX_DROP_BYTES } = await import("../src/session/drops.js");
  const cwd = tempRoot(t);
  const home = tempRoot(t);
  fs.mkdirSync(path.join(cwd, "docs"));
  fs.writeFileSync(path.join(cwd, "docs", "notes.md"), "the real notes");
  fs.writeFileSync(path.join(cwd, "notes.md"), "other notes of the same name");

  assert.deepEqual(await placeDrop(cwd, "notes.md", Buffer.from("the real notes"), { home }), { path: "docs/notes.md", original: true });
  assert.ok(!fs.existsSync(dropsRoot(home)), "nothing was copied for a file that is already there");

  const copy = await placeDrop(cwd, "notes.md", Buffer.from("different words"), { home });
  assert.equal(copy.original, false);
  assert.ok(copy.path.startsWith(dropsRoot(home) + path.sep));
  assert.equal(path.basename(copy.path), "notes.md");
  assert.equal(fs.readFileSync(copy.path, "utf8"), "different words");
  if (process.platform !== "win32") assert.equal(fs.statSync(copy.path).mode & 0o077, 0, "only the user can read it");

  // The name is a name only.
  const sly = await placeDrop(cwd, "../../etc/passwd", Buffer.from("x"), { home });
  assert.equal(path.basename(sly.path), "passwd");
  assert.ok(sly.path.startsWith(dropsRoot(home) + path.sep));
  assert.equal(dropName(".."), "file");
  assert.equal(dropName("a\u0000b\nc.txt"), "abc.txt");
  await assert.rejects(placeDrop(cwd, "big.bin", Buffer.alloc(MAX_DROP_BYTES + 1), { home }), /over/);

  // Old copies go when a new one is made.
  const old = path.dirname(copy.path);
  const longAgo = new Date(Date.now() - 8 * 86_400_000);
  fs.utimesSync(old, longAgo, longAgo);
  await placeDrop(cwd, "new.txt", Buffer.from("n"), { home });
  assert.ok(!fs.existsSync(old));
});

test("a dropped file: over HTTP, with the token, and nothing is sent to the session", async (t) => {
  const home = tempRoot(t);
  const ctx = await startServer(t, { home });
  fs.writeFileSync(path.join(ctx.cwd, "plan.txt"), "the plan");
  const p = `/api/sessions/${ctx.id}/drop`;
  const b64 = (s) => Buffer.from(s).toString("base64");
  const here = await ctx.post(p, { name: "plan.txt", base64: b64("the plan") });
  assert.equal(here.status, 200, here.body);
  assert.deepEqual(here.json, { path: "plan.txt", original: true });
  const copy = await ctx.post(p, { name: "report.pdf", base64: b64("%PDF-1.4 not really") });
  assert.equal(copy.status, 200, copy.body);
  assert.equal(copy.json.original, false);
  assert.ok(copy.json.path.startsWith(home));
  assert.equal(fs.readFileSync(copy.json.path, "utf8"), "%PDF-1.4 not really");
  assert.equal((await ctx.post(p, { name: "x.txt" })).status, 400);
  assert.equal((await ctx.post(p, { name: "x.txt", base64: "not base64!" })).status, 400);
  assert.equal((await ctx.post(p, { name: "x.txt", base64: b64("x") }, { Origin: ctx.auth.Origin })).status, 403, "the token is needed");
  assert.equal(ctx.adapter.calls.length, 0, "nothing was sent to the session");
  assert.equal(ctx.state().items.length, 0);
});

test("a dropped file: what goes in the message box", async () => {
  const C = await import("../web/kit/composer.js");
  assert.equal(C.dropWords("docs/notes.md", true), "@docs/notes.md");
  assert.equal(C.dropWords("my docs/notes.md", true), '"my docs/notes.md"');
  assert.equal(C.dropWords("/home/u/.undivided/drops/d/report.pdf", false), "/home/u/.undivided/drops/d/report.pdf");
  assert.deepEqual(C.insertAtCursor("", 0, "@a.md"), { text: "@a.md ", cursor: 6 });
  assert.deepEqual(C.insertAtCursor("look at", 7, "@a.md"), { text: "look at @a.md ", cursor: 14 });
  assert.deepEqual(C.insertAtCursor("look at  and fix", 8, "@a.md"), { text: "look at @a.md and fix", cursor: 14 });
  assert.equal(C.isImageFile({ type: "image/png" }), true);
  assert.equal(C.isImageFile({ type: "application/pdf" }), false);
  assert.equal(C.isImageFile({ type: "" }), false);
});

test("before a session exists: a dropped file and the file names go by the folder it will start in", async (t) => {
  const home = tempRoot(t);
  const ctx = await startServer(t, { home });
  const dir = tempRoot(t);
  const real = fs.realpathSync(dir);
  fs.writeFileSync(path.join(dir, "plan.txt"), "the plan");
  const b64 = (s) => Buffer.from(s).toString("base64");
  const here = await ctx.post("/api/drop", { cwd: dir, name: "plan.txt", base64: b64("the plan") });
  assert.deepEqual(here.json, { path: "plan.txt", original: true }, here.body);
  const none = await ctx.post("/api/drop", { name: "plan.txt", base64: b64("the plan") });
  assert.equal(none.json.original, false, "no folder chosen: a copy");
  assert.ok(none.json.path.startsWith(home));
  assert.equal((await ctx.post("/api/drop", { cwd: path.join(dir, "gone"), name: "a", base64: b64("a") })).status, 400);
  assert.equal((await ctx.post("/api/drop", { name: "a", base64: b64("a") }, { Origin: ctx.auth.Origin })).status, 403);

  const list = await ctx.get(`/api/files?cwd=${encodeURIComponent(dir)}&q=plan`, ctx.auth);
  assert.equal(list.status, 200, list.body);
  assert.deepEqual(list.json.files, ["plan.txt"]);
  assert.equal((await ctx.get(`/api/files?cwd=${encodeURIComponent(real)}&q=plan`)).status, 403, "the token is needed");
  assert.equal((await ctx.get("/api/files?cwd=relative&q=", ctx.auth)).status, 400);
  assert.equal(ctx.adapter.calls.length, 0);
});

// ---- the commands of a folder, before a session exists (GET /api/commands?cwd=) ----------------------------------

test("GET /api/commands?cwd= says what a session in that folder would offer, guarded as the other lookups are", async (t) => {
  const ctx = await startServer(t);
  const dir = tempRoot(t);
  const real = fs.realpathSync(dir);
  const asked = () => ctx.adapter.calls.filter((c) => c[0] === "commandsIn");
  const url = `/api/commands?cwd=${encodeURIComponent(dir)}`;

  const ok = await ctx.get(url, ctx.auth);
  assert.equal(ok.status, 200, ok.body);
  const names = ok.json.commands.map((c) => c.name);
  assert.ok(names.includes("hello") && !names.includes("doctor"), "the adapter's commands, less those that stay in the CLI");
  assert.ok(names.some((n) => n.startsWith("project-")), "and the one the fake adds for the folder");
  assert.deepEqual(asked(), [["commandsIn", real]], "the adapter was asked about the real path of the folder");

  const before = asked().length;
  assert.equal((await ctx.get(url)).status, 403, "the token is needed");
  assert.equal((await ctx.get(url, { "X-Undivided-Token": ctx.auth["X-Undivided-Token"], Origin: "http://evil.example" })).status, 403, "an Origin that is not the server's");
  assert.equal((await ctx.get(url, { ...ctx.auth, Host: "evil.example" })).status, 403, "a Host that is not the server's");
  assert.equal((await ctx.get(url, { ...ctx.auth, "Sec-Fetch-Site": "cross-site" })).status, 403, "a request from another site");
  assert.equal(asked().length, before, "nothing was asked of the adapter by a refused request");

  for (const bad of ["", "?cwd=", "?cwd=relative/dir", `?cwd=${encodeURIComponent(path.join(dir, "gone"))}`]) {
    const r = await ctx.get(`/api/commands${bad}`, ctx.auth);
    assert.equal(r.status, 400, `${bad || "(no cwd)"}: ${r.body}`);
  }
  const file = path.join(dir, "a.txt");
  fs.writeFileSync(file, "x");
  assert.equal((await ctx.get(`/api/commands?cwd=${encodeURIComponent(file)}`, ctx.auth)).status, 400, "a file is not a folder");
  assert.equal(asked().length, before, "nor did a bad cwd reach the adapter");
});

test("GET /api/commands?cwd= is a 502 when the adapter cannot say", async (t) => {
  const dir = tempRoot(t);
  const adapter = { ...createFake({ delayMs: 1 }), commandsIn: async () => { throw new Error("no login"); } };
  const srv = await startSessionServer({ adapter, port: 0, host: "127.0.0.1" });
  t.after(() => srv.close());
  const page = await call(srv.port, "GET", "/");
  const token = /<meta name="undivided-token" content="([^"]+)">/.exec(page.body)?.[1];
  const r = await call(srv.port, "GET", `/api/commands?cwd=${encodeURIComponent(dir)}`, { headers: { "X-Undivided-Token": token } });
  assert.equal(r.status, 502, r.body);
  assert.equal(typeof r.json.error, "string");
});

test("the service falls back to the capabilities' commands for an adapter that has no commandsIn", async () => {
  const caps = { modes: ["default"], models: [], commands: [{ name: "x", description: "" }] };
  const service = createSessionService({ adapter: { capabilities: async () => caps, open() { throw new Error("not here"); } } });
  assert.deepEqual(await service.commandsIn("/anywhere"), caps.commands);
});
