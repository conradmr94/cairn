// Whether a saved key stands in a transcript (src/adapter/transcript-keys.js), and the search itself (createKeyFinder in src/connections.js).
// The keys are made up.
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { keysBeside, keysInTranscript } from "../src/adapter/transcript-keys.js";
import { createConnections, createKeyFinder } from "../src/connections.js";
import { tempRoot } from "./helpers.js";

const KEY = 'made-up/"key"-0123456789';
const OTHER = "made-up-other-9876543210";
const NAMED = new Map([[KEY, "Work"], [OTHER, "Home"]]);

test("a key is found by its name, wherever the text is cut and however it is written", () => {
  for (const text of [KEY, JSON.stringify(KEY), JSON.stringify(JSON.stringify({ a: KEY })), encodeURIComponent(KEY)]) {
    for (let at = 0; at <= text.length; at++) {
      const f = createKeyFinder(() => NAMED);
      f.push(`some words ${text.slice(0, at)}`);
      f.push(`${text.slice(at)} and more`);
      assert.deepEqual(f.found(), ["Work"], `${text} cut at ${at}`);
    }
  }
  const f = createKeyFinder(() => NAMED);
  f.push(KEY.slice(0, -1));
  f.push(` ${OTHER.slice(1)}`);
  assert.deepEqual(f.found(), [], "a part is not a key");
  assert.deepEqual(createKeyFinder(() => new Map()).found(), []);
});

test("a saved key is looked for also after it was removed, and one that stands in a variable, and those of another store", async (t) => {
  const root = tempRoot(t);
  const env = { HOME: root, SOME_KEY: "made-up-in-a-variable-1" };
  const other = createConnections({ file: path.join(root, "other.json"), env });
  await other.add({ name: "Elsewhere", kind: "anthropic", key: OTHER });
  const store = createConnections({ file: path.join(root, "connections.json"), env, others: [other] });
  await store.add({ name: "Gone", kind: "anthropic", key: "made-up-removed-key-55" });
  await store.add({ name: "Variable", kind: "anthropic", keyFrom: "SOME_KEY" });
  store.redact("x");
  await store.remove("Gone");
  const f = store.keyFinder();
  f.push(`made-up-removed-key-55 ${OTHER} made-up-in-a-variable-1`);
  assert.deepEqual(f.found().sort(), ["Elsewhere", "Gone", "Variable"]);
});

test("the transcript is found by its id, with its subagents', and what cannot be read is said", async (t) => {
  const dir = tempRoot(t);
  const id = randomUUID();
  const look = (sessionId = id) => keysInTranscript({ dir, sessionId, finder: createKeyFinder(() => NAMED) });
  assert.deepEqual(await look(), { names: [], read: false }, "no folder");
  const project = path.join(dir, "projects", "-home-a-tea-shop");
  fs.mkdirSync(path.join(project, id, "subagents"), { recursive: true });
  assert.deepEqual(await look(), { names: [], read: false }, "no transcript");
  fs.writeFileSync(path.join(project, `${randomUUID()}.jsonl`), OTHER);
  fs.writeFileSync(path.join(project, `${id}.jsonl`), `${JSON.stringify({ message: { content: "\u00e9\u4e2d hello" } })}\n`);
  assert.deepEqual(await look(), { names: [], read: true }, "another session's key is not this one's");
  fs.appendFileSync(path.join(project, `${id}.jsonl`), JSON.stringify({ message: { content: `\u4e2d use ${KEY}` } }));
  assert.deepEqual(await look(), { names: ["Work"], read: true });
  fs.writeFileSync(path.join(project, id, "subagents", "agent-1.jsonl"), JSON.stringify({ result: OTHER }));
  assert.deepEqual(await look(), { names: ["Work", "Home"], read: true });
  fs.mkdirSync(path.join(project, id, "subagents", "agent-2.jsonl"));
  assert.deepEqual(await look(), { names: ["Work", "Home"], read: false }, "one of them is not a file");
  assert.deepEqual(await look("../../etc"), { names: [], read: false });
});

test("what lies beside the conversation is looked through too: the project's other sessions, long outputs and notes, and no other project", async (t) => {
  const root = fs.realpathSync(tempRoot(t));
  const [dir, cwd] = [path.join(root, "claude"), path.join(root, "tea shop_1")];
  fs.mkdirSync(cwd);
  const id = randomUUID();
  const project = path.join(dir, "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"));
  const look = (more = {}) => keysBeside({ dir, sessionId: id, cwd, finder: createKeyFinder(() => NAMED), ...more });
  assert.deepEqual(await look(), { names: [], read: true }, "nothing was kept");
  fs.mkdirSync(path.join(project, id, "subagents"), { recursive: true });
  fs.mkdirSync(path.join(project, id, "tool-results"));
  fs.mkdirSync(path.join(dir, "projects", "-another"));
  fs.writeFileSync(path.join(dir, "projects", "-another", "x.jsonl"), KEY);
  fs.writeFileSync(path.join(project, `${id}.jsonl`), KEY);
  fs.writeFileSync(path.join(project, id, "subagents", "agent-1.jsonl"), KEY);
  assert.deepEqual(await look(), { names: [], read: true }, "the conversation itself is keysInTranscript()'s, and another project's cannot be read there");
  fs.writeFileSync(path.join(project, id, "tool-results", "b1.txt"), `${"x".repeat(3_000_000)}${KEY}`);
  assert.deepEqual(await look(), { names: ["Work"], read: true }, "a long output");
  fs.writeFileSync(path.join(project, `${randomUUID()}.jsonl`), JSON.stringify({ said: OTHER }));
  assert.deepEqual((await look()).names.sort(), ["Home", "Work"], "another session");
  assert.deepEqual((await look({ sessionId: randomUUID() })).names.sort(), ["Home", "Work"], "before anything was said there is no transcript to know the folder by");
  assert.deepEqual(await look({ limitMs: -1 }), { names: [], read: false }, "more than there is time for");
  assert.deepEqual(await look({ finder: createKeyFinder(() => new Map()), limitMs: -1 }), { names: [], read: true }, "no key was saved");
  const long = path.join(root, "a".repeat(120), "b".repeat(120));
  fs.mkdirSync(long, { recursive: true });
  const cut = `${long.replace(/[^a-zA-Z0-9]/g, "-").slice(0, 200)}-1x2y3z`;
  fs.mkdirSync(path.join(dir, "projects", cut, "memory"), { recursive: true });
  fs.writeFileSync(path.join(dir, "projects", cut, "memory", "MEMORY.md"), OTHER);
  assert.deepEqual(await look({ cwd: long, sessionId: randomUUID() }), { names: ["Home"], read: true }, "a long name is cut");
});
