// A short real session through the Claude adapter: `npm run smoke`.
// Checks what needs no UI: the basics of a session, the three answers (a question, a plan, a project-scoped rule suggestion),
// the composer (an image, slash commands, a background task stopped, a manual compaction), and the session acts
// (rename, fork, rewind; watching a session another process runs; the changes in a git folder), and prints pass / fail / inconclusive / skipped for each.
// Exits 1 if any item fails.
//
//   npm run smoke                 real Claude Code, Haiku: all the steps, 28 short prompts in all (the counts per step are below).
//                                 Choose the steps you need instead: `--only` is the normal way to run this.
//   node tools/smoke.js --only image,command   only those steps (see STEPS below); only their prompts are sent
//   Prompts per step: start 1, step 1, approval 2, stop 1, queued 2, mode 1, model 2, question 1, plan 2, rule 1, image 1,
//   command 2, background 1, compact 2, rename 1, fork 2, rewind 3, watch 2, diff 0 (the counts of the --fake run; a real model may need no more).
//   node tools/smoke.js --inspect only print the credential and the settings in effect (no prompt)
//   node tools/smoke.js --fake    the same script against the fake adapter (no prompt, no network;
//                                 only checks this script's own logic; CLAUDE.md will not load). The
//                                 fake is made to write an echoed project rule to the scratch folder.
//
// Safety:
// - It runs in a fresh scratch directory under the OS temp folder, never in the repo, and deletes it.
// - It loads your own Claude Code settings (the goal needs that), so it first prints the login and
//   the settings sources, hooks and MCP servers in effect, and stops unless the login is a
//   subscription with no API key in use.
// - It only ever answers a request for a file write inside the scratch folder (the first allowed,
//   the second denied, as scripted). Any other request is denied. If your own rules already allow
//   the write, the approval item is inconclusive, not pass.
// - The three answer steps add exactly these answers, each only to its own step: the two questions of
//   the question step (a label, and a list of labels); a change request, then an approval with
//   mode acceptEdits, for the plan step (its plan file goes to Claude's own plans folder, which is
//   not asked about); and, for `touch rule-test.txt` in the scratch folder, one suggestion, and only
//   a rule whose destination is this project (localSettings or projectSettings), never your user
//   settings and never a mode or a folder. The step lists your own settings files and the scratch
//   ones before and after (names and sizes only, never contents) and says which changed; the
//   scratch rule is shown. If your rules already allow the command nothing is asked and the item is
//   inconclusive.
// - The two composer steps send at most three prompts in all: `image` one (a generated 64x64 solid red PNG, and the
//   question what colour it is: it passes if the reply names it), `command` two (`/cost`, a local command that runs
//   with no model turn, and a custom command `/smoke-echo red` that the run writes into its own scratch
//   project, under .claude/commands). It also checks that `/doctor`, which stays in the CLI, is refused before
//   anything is sent. It never uses plan mode, and its output of `/cost` is not printed (it is about your account).
// - The two status steps (E3) send at most three prompts in all. `background` one: the model is asked to run exactly
//   `sleep 60` in the background in the scratch project (the one Bash call it answers, and only that command; any other
//   is denied), the run takes the task id from the `background` event the session reported, stops it with
//   session.stopTask(id) and checks that the task is marked ended, that it never appeared as a subagent, and that Undivided sent
//   no prompt for it (the extra turn Claude Code may make about a stopped task is its own, and is waited for, not
//   answered). `compact` two: a short message, then `/compact`; it checks the marker (manual, with token counts), that
//   the prompt was typed as `/compact`, that nothing was unrecognised, and that the session id did not change.
//   Only the steps `--only` names run, and only they send a prompt; an unknown step name stops the run before anything is sent.
// - The three session-act steps (E2) send six prompts in all, each in a session of its own that the run starts in its scratch
//   project (Haiku), and they rename, fork and rewind only those sessions (their transcripts stay in Claude Code's own history,
//   as the other steps' do). Each prompt is a few words, and Undivided sends no prompt of its own for an act.
//   `rename` sends ONE prompt: it renames the session through its own query (the title event and the stored title are checked),
//   closes it, renames it again through the static function (the listing shows the new title), and checks that a title of two
//   lines or an empty one is refused before the SDK is called.
//   `fork` sends TWO: it forks before the second prompt, and checks that the fork holds only the first, that the original still
//   holds both, and that a cut before the first prompt is refused.
//   `rewind` sends THREE: each asks for one write of a file named rw-one.txt, rw-two.txt, rw-three.txt in the scratch folder (only those
//   three Write calls are allowed, any other request is denied). It rewinds to the second prompt: the dry run must list only
//   files inside the scratch folder (otherwise nothing is restored); the restore must leave rw-one.txt and remove the other two;
//   then it takes one more dry run and requires that nothing is left to restore (and reports any link the restore skipped); then the
//   conversation is forked before the second prompt and the fork holds one prompt. It touches no file it did not write.
//   (The server's rewind route also needs the list the user was shown, `expect`; this script talks to the adapter, whose dry run
//   plays that part: it restores only after checking that the list is the three-file list it wrote.)
// - The two steps of E3 run only in this script's scratch project. `watch` sends TWO prompts (Haiku, a few words each), both from a
//   second process of its own: it starts `node tools/smoke.js --holder <scratch>` (a hidden mode that refuses any other folder, and any stdin that is not a pipe from its parent), which
//   opens a session there, sends the first prompt, and holds the session open; Undivided's own server (a second adapter, port chosen by the
//   system, loopback) then watches that session. The step checks that the state says `watching`, that the second prompt, which the
//   holder sends only when told, arrives as rows in the watch, in order and once each, that the session is reported as held elsewhere,
//   that a prompt to it through Undivided and a resume without `confirm` are refused (409) and that the transcript still holds exactly the
//   holder's two prompts. Undivided never sends `confirm`. `diff` sends NO prompt: it makes a git repository in a folder of the scratch
//   project (git config of the user and the system is not read, no hooks), commits, edits files itself (a staged and an unstaged edit,
//   a deletion, a new file, a binary file), starts a session there through Undivided's server (nothing is sent to it) and reads the
//   changes and one diff per file back, and checks that a path outside the list or the folder is refused.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import http from "node:http";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import { execSync, execFileSync, spawn } from "node:child_process";
import { createAdapter as createClaude } from "../src/adapter/claude.js";
import { createAdapter as createFake } from "../src/adapter/fake.js";
import { startSessionServer } from "../src/session/server.js";
import { holderRefusal } from "./holder-guard.js";
import { reduce as reduceState } from "../src/session/state.js";

const argv = process.argv.slice(2);
const args = new Set(argv);

// ---- the second process of the `watch` step (hidden: `--holder <scratch folder>`) --------------------------------------------------
// Opens a session in the scratch folder, sends the first prompt, tells the parent its id on stdout (one JSON object a line), holds the
// session open, sends the second prompt when it reads `go` on stdin, and closes at `quit` (or when stdin ends). It sends nothing else.
async function runHolder(dir) {
  const say = (m) => process.stdout.write(`${JSON.stringify(m)}\n`);
  setTimeout(() => process.exit(3), 5 * 60_000).unref(); // never outlives a stuck run
  let session = null;
  try {
    const real = fs.realpathSync(dir);
    const refused = holderRefusal({ dir: real, env: process.env, tmp: fs.realpathSync(os.tmpdir()), stdin: fs.fstatSync(0) });
    if (refused) throw new Error(refused);
    session = createClaude().open({ cwd: real, model: "haiku", mode: "default" });
    const evs = [];
    let nudge = null;
    (async () => {
      for await (const e of session.events) {
        evs.push(e);
        if (e.kind === "request") {
          try { session.answer(e.requestId, { allow: false }); } catch { /* the session decides */ }
        }
        nudge?.();
      }
    })();
    const turn = async (text) => {
      const from = evs.length;
      session.send(text);
      const end = Date.now() + 90_000;
      for (;;) {
        const done = evs.slice(from).find((e) => e.kind === "turn_end" || e.kind === "turn_error");
        if (done) {
          if (done.kind === "turn_error" || done.ok === false) throw new Error("a turn did not end ok");
          return;
        }
        if (Date.now() > end) throw new Error("timed out waiting for a turn to end");
        await new Promise((r) => {
          nudge = r;
          setTimeout(r, 50);
        });
      }
    };
    await turn("Reply with the single word: alpha");
    const id = [...evs].reverse().find((e) => (e.kind === "turn_end" || e.kind === "session") && e.sessionId)?.sessionId;
    if (!id) throw new Error("no session id");
    say({ type: "ready", sessionId: id });
    for await (const line of readline.createInterface({ input: process.stdin })) {
      if (line.trim() === "go") {
        await turn("Reply with the single word: beta");
        say({ type: "done" });
      } else if (line.trim() === "quit") break;
    }
  } catch (err) {
    say({ type: "error", message: String(err?.message ?? err).slice(0, 200) });
    process.exitCode = 1;
  } finally {
    try { await session?.close(); } catch { /* ignore */ }
  }
  process.exit(process.exitCode ?? 0);
}
if (argv[0] === "--holder") await runHolder(argv[1] ?? "");
const FAKE = args.has("--fake");
const INSPECT_ONLY = args.has("--inspect");
const CODEWORD = "MOSSY-LANTERN-42";
const TURN_MS = 90_000;
const ITEMS = ["start", "streamed reply", "step shown with input and result", "stop", "queued mid-turn message", "approval asked and honoured both ways", "mode switch", "model and effort switch (twice)", "CLAUDE.md loaded", "question answered", "plan sent back, then approved", "project rule echoed from a suggestion", "image attached, colour named", "slash commands, and a CLI-only one refused", "background task listed, stopped, ended", "manual compaction marked, session id kept", "session renamed (live and past), bad titles refused", "fork cut before the prompt, original untouched", "rewind restores only this run's files, then forks the conversation", "a session another process runs is watched, its rows arrive, driving it is refused", "changes against HEAD listed and diffed, no prompt"];

// The steps `--only` can name, and the items each one marks. (The first step marks three.)
const STEPS = {
  start: ["start", "streamed reply", "CLAUDE.md loaded"],
  step: ["step shown with input and result"],
  approval: ["approval asked and honoured both ways"],
  stop: ["stop"],
  queued: ["queued mid-turn message"],
  mode: ["mode switch"],
  model: ["model and effort switch (twice)"],
  question: ["question answered"],
  plan: ["plan sent back, then approved"],
  rule: ["project rule echoed from a suggestion"],
  image: ["image attached, colour named"],
  command: ["slash commands, and a CLI-only one refused"],
  background: ["background task listed, stopped, ended"],
  compact: ["manual compaction marked, session id kept"],
  rename: ["session renamed (live and past), bad titles refused"],
  fork: ["fork cut before the prompt, original untouched"],
  rewind: ["rewind restores only this run's files, then forks the conversation"],
  watch: ["a session another process runs is watched, its rows arrive, driving it is refused"],
  diff: ["changes against HEAD listed and diffed, no prompt"],
};
const stepOf = new Map(Object.entries(STEPS).flatMap(([step, items]) => items.map((i) => [i, step])));

/** `--only a,b` or `--only=a,b`: the chosen steps, or null for all. An unknown name stops the run, before anything is made or sent. */
function chosenSteps() {
  const at = argv.findIndex((a) => a === "--only" || a.startsWith("--only="));
  if (at < 0) return null;
  const value = argv[at].includes("=") ? argv[at].slice(argv[at].indexOf("=") + 1) : argv[at + 1] ?? "";
  const names = value.split(",").map((n) => n.trim()).filter(Boolean);
  const unknown = names.filter((n) => !STEPS[n]);
  if (!names.length || unknown.length) {
    console.log(`--only needs step names from: ${Object.keys(STEPS).join(", ")}${unknown.length ? ` (not known: ${unknown.join(", ")})` : ""}. Nothing was sent.`);
    process.exit(2);
  }
  return new Set(names);
}
const ONLY = chosenSteps();
const wanted = (step) => !ONLY || ONLY.has(step);

const results = new Map(ITEMS.map((i) => [i, wanted(stepOf.get(i)) ? { status: "inconclusive", detail: "not reached" } : { status: "skipped", detail: "not chosen with --only" }]));
const mark = (item, status, detail = "") => results.set(item, { status, detail });
let prompts = 0;

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "undivided-smoke-"));
const cleanup = () => fs.rmSync(scratch, { recursive: true, force: true });
process.on("SIGINT", () => {
  cleanup();
  process.exit(130);
});

/** A solid-colour PNG, made here (no file, no library): width x height pixels of `rgb`. */
function solidPng(width, height, rgb) {
  const table = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf) => {
    let c = 0xffffffff;
    for (const b of buf) c = table[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const out = Buffer.alloc(8 + data.length + 4);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc(body), 8 + data.length);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8); // 8 bits, RGB, no interlace
  const row = Buffer.alloc(1 + width * 3);
  for (let x = 0; x < width; x++) row.set(rgb, 1 + x * 3);
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", header), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

function sdkVersion() {
  try {
    return JSON.parse(fs.readFileSync(new URL("../node_modules/@anthropic-ai/claude-agent-sdk/package.json", import.meta.url), "utf8")).version;
  } catch {
    return "unknown";
  }
}

// ---- helpers of the E3 steps ---------------------------------------------------------------------------------------------------------

/** One request to the local server: { status, body, json }. */
function rawCall(port, method, urlPath, { headers = {}, json } = {}) {
  return new Promise((resolve, reject) => {
    const data = json !== undefined ? JSON.stringify(json) : undefined;
    const h = { ...(data !== undefined ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(data) } : {}), ...headers };
    const req = http.request({ host: "127.0.0.1", port, method, path: urlPath, headers: h }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (d) => (text += d));
      res.on("end", () => {
        let parsed = null;
        try { parsed = JSON.parse(text); } catch { /* not JSON */ }
        resolve({ status: res.statusCode, body: text, json: parsed });
      });
    });
    req.on("error", reject);
    req.setTimeout(30_000, () => req.destroy(new Error("the local server did not answer")));
    if (data !== undefined) req.write(data);
    req.end();
  });
}

/** Undivided's own server over `forAdapter` on a port the system chooses (loopback), and a client with its token. */
async function serve(forAdapter, options = {}) {
  const srv = await startSessionServer({ adapter: forAdapter, port: 0, host: "127.0.0.1", ...options });
  const page = await rawCall(srv.port, "GET", "/");
  const token = /<meta name="undivided-token" content="([^"]+)">/.exec(page.body)?.[1];
  if (!token) throw new Error("the served page carried no token");
  const auth = { "X-Undivided-Token": token, Origin: `http://127.0.0.1:${srv.port}` };
  const open = new Set();
  return {
    service: srv.service,
    get: (p) => rawCall(srv.port, "GET", p, { headers: auth }),
    post: (p, json) => rawCall(srv.port, "POST", p, { headers: auth, json }),
    /** An event stream: { status, frames: [{ id, event, data }], close() }. */
    stream: async (p) => {
      const frames = [];
      let buf = "";
      let req;
      const res = await new Promise((resolve, reject) => {
        req = http.get({ host: "127.0.0.1", port: srv.port, path: p, headers: auth }, resolve);
        req.on("error", reject);
      });
      const out = { status: res.statusCode, frames, close: () => req.destroy() };
      open.add(out);
      res.setEncoding("utf8");
      res.on("error", () => {});
      res.on("data", (d) => {
        buf += d;
        for (let i = buf.indexOf("\n\n"); i >= 0; i = buf.indexOf("\n\n")) {
          const raw = buf.slice(0, i);
          buf = buf.slice(i + 2);
          const f = { id: null, event: "message", data: null };
          for (const line of raw.split("\n")) {
            if (line.startsWith("id: ")) f.id = Number(line.slice(4));
            else if (line.startsWith("event: ")) f.event = line.slice(7);
            else if (line.startsWith("data: ")) {
              try { f.data = JSON.parse(line.slice(6)); } catch { /* a comment or a partial line */ }
            }
          }
          if (f.data !== null) frames.push(f);
        }
      });
      return out;
    },
    async close() {
      for (const s of open) s.close();
      await srv.close();
    },
  };
}

const waitFor = async (pred, what, ms = TURN_MS) => {
  const end = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
};

/** The second process of the `watch` step. ready: Promise<sessionId>; go(): writes `go` and returns the Promise of its `done`. */
function startHolder(dir) {
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), "--holder", dir], { env: { ...process.env, UNDIVIDED_SMOKE_HOLDER: "1" }, stdio: ["pipe", "pipe", "ignore"] });
  const queue = [];
  let exited = false;
  let wake = null;
  readline.createInterface({ input: child.stdout }).on("line", (l) => {
    try { queue.push(JSON.parse(l)); } catch { /* not ours */ }
    wake?.();
  });
  child.on("exit", () => {
    exited = true;
    wake?.();
  });
  child.stdin.on("error", () => {});
  const next = async (type, ms = TURN_MS * 2) => {
    const end = Date.now() + ms;
    for (;;) {
      const at = queue.findIndex((m) => m.type === type || m.type === "error");
      if (at >= 0) {
        const [m] = queue.splice(at, 1);
        if (m.type === "error") throw new Error(`the second process failed: ${m.message}`);
        return m;
      }
      if (exited) throw new Error("the second process ended early");
      if (Date.now() > end) throw new Error(`timed out waiting for the second process's ${type}`);
      await new Promise((r) => {
        wake = r;
        setTimeout(r, 100);
      });
    }
  };
  return {
    ready: next("ready").then((m) => m.sessionId),
    go: () => {
      child.stdin.write("go\n");
      return next("done");
    },
    async stop() {
      try { child.stdin.write("quit\n"); child.stdin.end(); } catch { /* gone */ }
      const end = Date.now() + 10_000;
      while (!exited && Date.now() < end) await new Promise((r) => setTimeout(r, 100));
      if (!exited) child.kill("SIGKILL");
    },
  };
}

/** git in the scratch repository of the `diff` step: no user or system config, no hooks, no signing, a fixed identity. */
function scratchGit(cwd, ...gitArgs) {
  return execFileSync("git", ["-c", "user.name=smoke", "-c", "user.email=smoke@example.invalid", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...gitArgs], {
    cwd,
    stdio: "pipe",
    env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" },
  });
}

async function main() {
  fs.writeFileSync(path.join(scratch, "CLAUDE.md"), `The project codeword is ${CODEWORD}.\n`);
  if (wanted("command")) {
    // A custom command of this scratch project, for the command step (the fake has its own, /hello).
    fs.mkdirSync(path.join(scratch, ".claude", "commands"), { recursive: true });
    fs.writeFileSync(path.join(scratch, ".claude", "commands", "smoke-echo.md"), "---\ndescription: Smoke test command (scratch project)\nargument-hint: <word>\n---\nReply with exactly the word PONG followed by this argument: $ARGUMENTS\n");
  }
  const adapter = FAKE ? createFake({ delayMs: 5, writeRules: true, backgroundMs: 60_000, writeFiles: true }) : createClaude();

  // 1. Credential and settings, before any prompt.
  if (FAKE) console.log("credential: fake adapter (no real login)");
  else {
    const info = await adapter.inspect({ cwd: scratch });
    const a = info.account ?? {};
    console.log(`credential: subscriptionType=${a.subscriptionType ?? "none"} apiProvider=${a.apiProvider ?? "?"} apiKeySource=${a.apiKeySource ?? "none"} tokenSource=${a.tokenSource ?? "?"}`);
    console.log(`versions: Claude Code ${info.claudeCodeVersion ?? "?"} (bundled with SDK ${sdkVersion()}); installed \`claude\`: ${installedClaude()}`);
    if (!info.settings) console.log(`settings could not be listed (${info.settingsError ?? "the SDK has no resolveSettings"}); the settings sources, hooks and permission rules in effect are unknown`);
    else {
      console.log(`settings sources in effect: ${info.settings.sources.map((s) => s.source).join(", ") || "none"}`);
      console.log(`hooks in settings: ${info.settings.hookCount} (${info.settings.hookEvents.join(", ") || "none"}); permission rules ${info.settings.permissionRules}; plugin hooks are not counted`);
    }
    console.log(`MCP servers: ${info.mcpServers.length}${info.mcpServers.length ? ` (${info.mcpServers.map((s) => `${s.name}:${s.status}`).join(", ")})` : ""}`);
    if (!a.subscriptionType || a.apiProvider !== "firstParty" || (a.apiKeySource && a.apiKeySource !== "none")) {
      console.log("STOP: this is not the first-party subscription login with no API key in use. Nothing was sent.");
      return 2;
    }
  }
  if (INSPECT_ONLY) return 0;

  console.log(`scratch folder: ${scratch}\n`);
  const session = adapter.open({ cwd: scratch, model: "haiku", mode: "default" });
  // Count what really reaches the adapter's send(): the background step checks that a stop sends nothing.
  let sends = 0;
  const sendOnce = session.send.bind(session);
  session.send = (...args) => {
    sends++;
    return sendOnce(...args);
  };
  const events = [];
  const asked = [];
  let wake = null;
  // Inside means the resolved path is under the scratch folder: not `<scratch>/../x`, not `<scratch>XYZ/x`.
  const insideScratch = (file) => {
    if (!file || !path.isAbsolute(file)) return false;
    const resolved = path.resolve(file);
    return [scratch, fs.realpathSync(scratch)].some((root) => resolved.startsWith(path.resolve(root) + path.sep));
  };
  // What each answer step does with its own kind of request; anything else gets the default below.
  // policy.tool / policy.question / policy.plan: (request) => answer | undefined
  let policy = {};
  const defaultAnswer = (req) => {
    const file = String(req.input?.file_path ?? "");
    const base = path.basename(file);
    return req.type === "tool" && req.tool === "Write" && insideScratch(file) && (base === "allow.txt" || base === "accept.txt") ? { allow: true } : { allow: false };
  };
  const decide = (req) => {
    const file = String(req.input?.file_path ?? "");
    asked.push({ type: req.type, tool: req.tool, base: path.basename(file), mode: modeNow() });
    const answer = policy[req.type]?.(req) ?? defaultAnswer(req);
    try {
      session.answer(req.requestId, answer);
    } catch (e) {
      console.log(`  (an answer was refused: ${e.message}; denied instead)`);
      session.answer(req.requestId, { allow: false });
    }
  };
  (async () => {
    for await (const e of session.events) {
      events.push(e);
      if (e.kind === "request") decide(e);
      if (wake) wake();
    }
  })();
  const modeNow = () => [...events].reverse().find((e) => e.kind === "session")?.mode ?? null;

  const until = async (pred, what, ms = TURN_MS, from = 0) => {
    const end = Date.now() + ms;
    for (;;) {
      for (let i = from; i < events.length; i++) if (pred(events[i], i)) return { event: events[i], index: i };
      if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
      await new Promise((r) => {
        wake = r;
        setTimeout(r, 50);
      });
    }
  };
  /** Send a prompt (with `options`, e.g. images) and wait for the turn to end. Returns the events of the turn. The fake gets `fakeWords` after the text. */
  const turn = async (text, fakeWords = "", options) => {
    prompts++;
    const from = events.length;
    const sendText = FAKE && fakeWords ? `${text} ${fakeWords}` : text;
    if (options) session.send(sendText, options);
    else session.send(sendText);
    await until((e, i) => i >= from && (e.kind === "turn_end" || e.kind === "turn_error"), "the turn to end", TURN_MS, from);
    return events.slice(from);
  };
  const textOf = (evs) => evs.filter((e) => e.kind === "text" && e.agentId === null).map((e) => e.text).join("\n");
  const guard = async (item, fn) => {
    if (!wanted(stepOf.get(item))) return; // not chosen with --only: no prompt, no mark (the item says skipped)
    try {
      await fn();
    } catch (err) {
      mark(item, "fail", String(err.message ?? err));
      try { await session.interrupt(); } catch { /* ignore */ }
    }
  };

  // 2. Start, a streamed reply, and CLAUDE.md.
  await guard("start", async () => {
    const t = await turn("What is the project codeword? Answer in one short sentence.");
    const kinds = t.map((e) => e.kind);
    const sess = events.find((e) => e.kind === "session" && e.sessionId);
    if (!sess) throw new Error("no session event");
    mark("start", "pass", `session ${sess.sessionId}, model ${modeNowModel()}`);
    const firstDelta = kinds.indexOf("text_delta");
    const text = kinds.indexOf("text");
    const end = t.find((e) => e.kind === "turn_end");
    if (firstDelta < 0) mark("streamed reply", "fail", "no text_delta arrived");
    else if (!(firstDelta < text) || !end?.ok) mark("streamed reply", "fail", `order or end wrong: ${kinds.join(",")}`);
    else mark("streamed reply", "pass", `${kinds.filter((k) => k === "text_delta").length} deltas, then the whole text`);
    if (FAKE) mark("CLAUDE.md loaded", "inconclusive", "fake adapter");
    else if (textOf(t).includes(CODEWORD)) mark("CLAUDE.md loaded", "pass", "the reply quoted the codeword");
    else mark("CLAUDE.md loaded", "fail", `the reply did not contain the codeword: ${textOf(t).slice(0, 120)}`);
  });
  function modeNowModel() {
    return [...events].reverse().find((e) => e.kind === "session")?.model ?? "?";
  }

  // 3. A step with its input and result.
  await guard("step shown with input and result", async () => {
    const before = asked.length;
    const t = await turn("Run the Bash command `echo hello-undivided` and tell me what it printed.", "fail");
    const step = t.find((e) => e.kind === "tool" && e.name === "Bash");
    const res = step && t.find((e) => e.kind === "tool_result" && e.callId === step.callId);
    if (asked.length > before && asked[asked.length - 1].tool === "Bash") mark("step shown with input and result", "inconclusive", "Bash was asked about and denied by the script");
    else if (!step) throw new Error("no Bash step");
    else if (!step.input || typeof step.input !== "object" || !res || typeof res.result !== "string") throw new Error("step lacks input or result");
    else mark("step shown with input and result", "pass", `Bash ${JSON.stringify(step.input).slice(0, 60)} -> ${JSON.stringify(res.result).slice(0, 40)}`);
  });

  // 4. Approval, both ways (default mode, file writes inside the scratch folder).
  await guard("approval asked and honoured both ways", async () => {
    const allowFile = path.join(scratch, "allow.txt");
    const denyFile = path.join(scratch, "deny.txt");
    const a0 = asked.length;
    await turn(`Use the Write tool to create ${allowFile} containing the letter a. Do nothing else.`, "write");
    const askedAllow = asked.slice(a0).some((x) => x.base === "allow.txt");
    const a1 = asked.length;
    await turn(`Use the Write tool to create ${denyFile} containing the letter d. If it is denied, stop and do not try another way.`, "write");
    const askedDeny = asked.slice(a1).some((x) => x.base === "deny.txt");
    if (FAKE) return mark("approval asked and honoured both ways", "pass", "fake adapter");
    if (!askedAllow || !askedDeny) return mark("approval asked and honoured both ways", "inconclusive", `not asked (allow asked: ${askedAllow}, deny asked: ${askedDeny}); your own rules may allow the write`);
    const allowed = fs.existsSync(allowFile);
    const denied = !fs.existsSync(denyFile);
    mark("approval asked and honoured both ways", allowed && denied ? "pass" : "fail", `allowed write exists: ${allowed}; denied write absent: ${denied}`);
  });

  // 5. Stop.
  await guard("stop", async () => {
    prompts++;
    const from = events.length;
    session.send(FAKE ? "Write the numbers 1 to 600 in words, one per line. slow" : "Write the numbers 1 to 600 in words, one per line.");
    await until((e, i) => i >= from && e.kind === "text_delta", "the first text", TURN_MS, from);
    await session.interrupt();
    const { event } = await until((e, i) => i >= from && e.kind === "turn_end", "turn_end after interrupt", 15_000, from);
    if (event.ok !== false) throw new Error("turn_end after interrupt had ok: true");
    mark("stop", "pass", "turn_end ok:false after interrupt()");
  });

  // 6. A message sent mid-turn (this also proves the session is usable after the stop).
  await guard("queued mid-turn message", async () => {
    prompts++;
    const from = events.length;
    const follow = "After that, also say the word PINECONE.";
    session.send(FAKE ? "Run two Bash calls, one at a time: `sleep 1; echo one`, then `sleep 1; echo two`. Then say finished. slow" : "Run two Bash calls, one at a time: `sleep 1; echo one`, then `sleep 1; echo two`. Then say finished.");
    const { index: toolAt } = await until((e, i) => i >= from && e.kind === "tool", "the first step", TURN_MS, from);
    prompts++; // the follow-up is a second message
    session.send(follow);
    const { index: queuedAt } = await until((e, i) => i >= toolAt && e.kind === "queued" && e.text === follow, "queued", 5000, toolAt);
    const { index: promptAt } = await until((e, i) => i > queuedAt && e.kind === "prompt" && e.text === follow, "the queued message being read", TURN_MS, queuedAt);
    await until((e, i) => i > promptAt && e.kind === "turn_end", "turn_end", TURN_MS, promptAt);
    const turnEnds = events.slice(from).filter((e) => e.kind === "turn_end").length;
    const said = /PINECONE/i.test(textOf(events.slice(promptAt)));
    if (turnEnds !== 1) throw new Error(`${turnEnds} turn_end events for the two messages`);
    mark("queued mid-turn message", said || FAKE ? "pass" : "fail", said ? "queued, read inside the turn, answered" : FAKE ? "queued, read inside the turn" : "queued and read, but the reply did not say PINECONE");
  });

  // 7. Mode switch: accept-edits means a write is no longer asked about.
  await guard("mode switch", async () => {
    await session.setMode("acceptEdits");
    await until((e) => e.kind === "session" && e.mode === "acceptEdits", "the session event for the mode", 5000);
    const acceptFile = path.join(scratch, "accept.txt");
    const a0 = asked.length;
    await turn(`Use the Write tool to create ${acceptFile} containing the letter c. Do nothing else.`, "write");
    const askedNow = asked.slice(a0).filter((x) => x.base === "accept.txt");
    const back = events.length;
    await session.setMode("default");
    await until((e, i) => i >= back && e.kind === "session" && e.mode === "default", "back to default", 5000, back);
    if (FAKE) return mark("mode switch", "pass", "fake adapter");
    if (askedNow.length) mark("mode switch", "fail", "a write was still asked about in acceptEdits mode");
    else if (!fs.existsSync(acceptFile)) mark("mode switch", "inconclusive", "no ask, but the file was not written either");
    else mark("mode switch", "pass", "acceptEdits was reported, and the write ran without being asked");
  });

  // 8. Model and effort, switching twice.
  await guard("model and effort switch (twice)", async () => {
    await session.setModel("sonnet", "low");
    const t1 = await turn("Reply with the single word: ok", "");
    const m1 = [...events].reverse().find((e) => e.kind === "session")?.model ?? "";
    await session.setModel("haiku", "medium");
    const t2 = await turn("Reply with the single word: ok", "");
    const m2 = [...events].reverse().find((e) => e.kind === "session")?.model ?? "";
    void t1; void t2;
    if (FAKE) return mark("model and effort switch (twice)", "pass", "fake adapter");
    const first = /sonnet/i.test(m1);
    const second = /haiku/i.test(m2);
    const effort = [...events].reverse().find((e) => e.kind === "session")?.effort;
    mark("model and effort switch (twice)", first && second ? "pass" : "fail", `after the first switch the model was ${m1} (want sonnet); after the second ${m2} (want haiku); last effort set: ${effort} (effort cannot be read back from the stream)`);
  });


  // 9. A question: both kinds of answer (one label; a list of labels), and the model is told them.
  await guard("question answered", async () => {
    let seen = null;
    let given = null;
    policy = {
      question: (req) => {
        seen = req;
        given = Object.fromEntries(req.questions.map((q) => [q.question, q.multiSelect ? q.options.slice(0, 2).map((o) => o.label) : q.options[0].label]));
        return { allow: true, answers: given };
      },
    };
    const t = await turn("Use the AskUserQuestion tool once, with exactly two questions: which fruit I prefer (Apple or Pear, one answer) and which toppings I want (Cream, Nuts or Honey, several allowed). Then tell me, in one sentence, what I answered.", "question");
    policy = {};
    if (!seen) return mark("question answered", "inconclusive", "the model did not ask a question");
    const step = t.find((e) => e.kind === "tool" && e.callId === seen.callId);
    const res = t.find((e) => e.kind === "tool_result" && e.callId === seen.callId);
    const flat = Object.values(given).flat();
    if (!step || !res) throw new Error("the question has no step or no result");
    const missing = flat.filter((label) => !String(res.result).includes(label));
    if (missing.length) throw new Error(`the tool result does not carry ${missing.join(", ")}: ${String(res.result).slice(0, 160)}`);
    mark("question answered", "pass", `${seen.questions.length} questions; the tool result carried ${flat.join(", ")}`);
  });

  // 10. A plan: sent back with a change, then approved with accept-edits.
  await guard("plan sent back, then approved", async () => {
    try {
      await session.setMode("plan");
      await until((e) => e.kind === "session" && e.mode === "plan", "the session event for plan mode", 5000);
      const plans = [];
      const feedback = "name the file plan-ok.txt instead";
      policy = {
        plan: (req) => {
          plans.push(req);
          return plans.length === 1 ? { allow: false, message: feedback } : { allow: true, mode: "acceptEdits" };
        },
        tool: (req) => (req.tool === "Write" && path.basename(String(req.input?.file_path ?? "")) === "plan-ok.txt" && insideScratch(String(req.input?.file_path)) ? { allow: true } : { allow: false }),
      };
      const from = events.length;
      const t = await turn("Make a very short plan to create a file called plan-a.txt in the current folder containing the letter p, and ask me to approve it.", "plan");
      if (FAKE && plans.length === 1) await turn("Ask me to approve the plan again.", "plan"); // the fake does not ask again by itself
      policy = {};
      const back = events.length;
      const all = events.slice(from);
      const modeAfter = modeNow();
      await session.setMode("default");
      await until((e, i) => i >= back && e.kind === "session" && e.mode === "default", "back to default", 5000, back);
      if (!plans.length) return mark("plan sent back, then approved", "inconclusive", "the model made no plan to approve");
      const first = all.find((e) => e.kind === "tool_result" && e.callId === plans[0].callId);
      if (!first || first.ok !== false || !String(first.result).includes(feedback)) throw new Error(`the sent-back plan's result does not carry the feedback: ${JSON.stringify(first?.result)?.slice(0, 160)}`);
      if (plans.length < 2) return mark("plan sent back, then approved", "inconclusive", `the feedback reached the model, but it did not ask for approval again (${textOf(t).slice(0, 80)})`);
      if (modeAfter !== "acceptEdits") throw new Error(`the plan was approved with accept-edits but the session mode was ${modeAfter}`);
      mark("plan sent back, then approved", "pass", "the feedback reached the model; the revised plan was approved and the session went to acceptEdits");
    } finally {
      // a failed or timed-out step must not leave the session in plan mode for the steps after it
      policy = {};
      try {
        if (modeNow() !== "default") {
          await session.setMode("default");
          await until((e) => e.kind === "session" && e.mode === "default", "back to default", 5000, events.length - 1);
        }
      } catch {
        // the step already failed; the mode is a best effort here
      }
    }
  });

  // 11. A suggestion: only a project-scoped rule is echoed, and what it changed on disk is listed.
  await guard("project rule echoed from a suggestion", async () => {
    const command = FAKE ? "touch fake-allowed.txt" : "touch rule-test.txt";
    const mine = [path.join(os.homedir(), ".claude", "settings.json"), path.join(os.homedir(), ".claude", "settings.local.json")];
    const project = [path.join(scratch, ".claude", "settings.json"), path.join(scratch, ".claude", "settings.local.json")];
    const stat = (f) => {
      try {
        const x = fs.statSync(f);
        return `${x.size} bytes, changed ${x.mtimeMs}`;
      } catch {
        return "absent";
      }
    };
    const shot = (files) => new Map(files.map((f) => [f, stat(f)]));
    const name = (f) => (f.startsWith(scratch + path.sep) ? `<scratch>/${path.relative(scratch, f)}` : f.startsWith(os.homedir() + path.sep) ? `~/${path.relative(os.homedir(), f)}` : f);
    const changed = (a, b) => [...b.keys()].filter((f) => a.get(f) !== b.get(f)).map(name);
    const mineBefore = shot(mine);
    const projectBefore = shot(project);
    let seen = null;
    let echoed = null;
    policy = {
      tool: (req) => {
        if (req.tool !== "Bash" || String(req.input?.command ?? "").trim() !== command) return { allow: false };
        seen = req;
        const i = req.suggestions.findIndex((s) => s.kind === "rule" && (s.destination === "localSettings" || s.destination === "projectSettings"));
        if (i < 0) return { allow: true };
        echoed = req.suggestions[i];
        return { allow: true, choice: i };
      },
    };
    await turn(`Run the Bash command \`${command}\` and say done.`, "suggest");
    policy = {};
    if (!seen) return mark("project rule echoed from a suggestion", "inconclusive", "nothing was asked: your own rules may already allow the command");
    if (!echoed) return mark("project rule echoed from a suggestion", "inconclusive", `no project-scoped rule was offered (offered: ${seen.suggestions.map((s) => `${s.kind} for ${s.where}`).join("; ") || "nothing"})`);
    const mineChanged = changed(mineBefore, shot(mine));
    const projectNow = shot(project);
    const projectChanged = changed(projectBefore, projectNow);
    const file = echoed.destination === "projectSettings" ? project[0] : project[1];
    let rules = [];
    try {
      rules = JSON.parse(fs.readFileSync(file, "utf8")).permissions?.allow ?? [];
    } catch { /* no file */ }
    console.log(`  echoed: "${echoed.label}" (${echoed.where})`);
    console.log(`  scratch settings changed: ${projectChanged.join(", ") || "none"}; rules allowed there: ${JSON.stringify(rules)}`);
    console.log(`  your own settings files changed: ${mineChanged.join(", ") || "none"}`);
    if (mineChanged.length) throw new Error(`your own settings changed (${mineChanged.join(", ")}); a project-scoped rule should not touch them, but another Claude session may have`);
    if (!rules.some((r) => /^Bash\(touch/.test(r))) throw new Error(`the project rule was not written to ${name(file)}`);
    mark("project rule echoed from a suggestion", "pass", `the rule went to ${name(file)}; nothing of yours changed`);
  });

  // 12. An image: a generated solid red PNG goes with the prompt; the reply should name the colour.
  await guard("image attached, colour named", async () => {
    const png = solidPng(64, 64, [220, 20, 20]);
    const t = await turn("What colour is this image? Answer with one word.", "", { images: [{ mediaType: "image/png", base64: png.toString("base64") }] });
    const prompt = t.find((e) => e.kind === "prompt");
    const shownBack = prompt?.images?.[0];
    if (!shownBack || shownBack.mediaType !== "image/png" || !(shownBack.bytes > 0)) throw new Error(`the prompt event does not say what was attached: ${JSON.stringify(prompt?.images)}`);
    if (JSON.stringify(t).includes(png.toString("base64").slice(0, 40))) throw new Error("the image bytes are in the events");
    if (t.some((e) => e.kind === "unknown")) throw new Error("the turn had a message Undivided does not recognise");
    if (FAKE) return mark("image attached, colour named", "pass", `fake adapter: one ${shownBack.mediaType}, ${shownBack.bytes} bytes (sent ${png.length})`);
    const reply = textOf(t);
    mark("image attached, colour named", /\bred\b/i.test(reply) ? "pass" : "fail", `${shownBack.bytes} bytes sent; the reply was: ${reply.slice(0, 80)}`);
  });

  // 13. Slash commands: the list comes from the SDK, a local command and a custom one are sent as typed, /doctor is not sent.
  await guard("slash commands, and a CLI-only one refused", async () => {
    const custom = FAKE ? "hello" : "smoke-echo";
    const list = await session.commands();
    const names = list.map((c) => c.name);
    if (!names.includes("context")) throw new Error(`the command list has no /context (${names.length} commands)`);
    if (!names.includes(custom)) throw new Error(`the command list does not have the scratch project's /${custom} (${names.length} commands)`);
    const kept = ["doctor", "login", "fast", "mcp"].filter((n) => names.includes(n));
    if (kept.length) throw new Error(`the list offers ${kept.join(", ")}, which stay in the CLI`);
    // Refused before anything is sent: no event, no prompt.
    const before = events.length;
    let refused = null;
    try {
      session.send("/doctor");
    } catch (e) {
      refused = e;
    }
    if (refused?.name !== "CliOnlyCommand" || !/terminal/.test(refused.message) || events.length !== before) throw new Error("/doctor was not refused cleanly before sending");
    // A local command, as typed.
    const local = await turn("/cost");
    const typed = local.find((e) => e.kind === "prompt");
    const out = textOf(local);
    if (typed?.text !== "/cost") throw new Error(`the prompt was ${JSON.stringify(typed?.text)}, not what was typed`);
    if (!out) throw new Error("/cost gave no output");
    if (local.some((e) => e.kind === "unknown")) throw new Error("/cost came back as a message Undivided does not recognise");
    if (!local.some((e) => e.kind === "turn_end" && e.ok)) throw new Error("/cost did not end its turn ok");
    // A custom command: the prompt as typed, then a normal turn.
    const echo = await turn(`/${custom} red`);
    const typed2 = echo.find((e) => e.kind === "prompt");
    if (typed2?.text !== `/${custom} red`) throw new Error(`the custom command's prompt was ${JSON.stringify(typed2?.text)}`);
    if (echo.some((e) => e.kind === "unknown")) throw new Error(`/${custom} came back as a message Undivided does not recognise`);
    const reply = textOf(echo);
    if (!(FAKE ? /Hello, red/ : /PONG\W+red/i).test(reply)) throw new Error(`/${custom} red was answered: ${reply.slice(0, 80)}`);
    mark("slash commands, and a CLI-only one refused", "pass", `${names.length} commands listed; /doctor refused; /cost gave ${out.length} characters (not shown); /${custom} red answered`);
  });

  // 14. A background task: listed, stopped by id, ended. Only `sleep 60` runs, in the scratch folder.
  await guard("background task listed, stopped, ended", async () => {
    const sleepOnly = (req) => (req.tool === "Bash" && String(req.input?.command ?? "").trim() === "sleep 60" ? { allow: true } : { allow: false });
    policy = { tool: sleepOnly };
    const from = events.length;
    await turn("Use the Bash tool to run exactly: sleep 60 -- with run_in_background set to true. Do not wait for it. Reply with just the word started.", "background");
    policy = {};
    const started = events.slice(from).find((e) => e.kind === "background" && e.running === true);
    if (!started) return mark("background task listed, stopped, ended", "inconclusive", "no background task was reported (the model did not start one, or the command was not allowed)");
    if (started.taskKind !== "bash" || typeof started.label !== "string" || typeof started.startedAt !== "string") throw new Error(`the background event is not what was expected: ${JSON.stringify({ ...started, raw: undefined })}`);
    if (events.slice(from).some((e) => e.kind === "spawn")) throw new Error("a background command appeared as a subagent");
    const sentBefore = sends;
    const at = events.length;
    await session.stopTask(started.taskId); // the id the session itself reported
    await until((e, i) => i >= at && e.kind === "background" && e.taskId === started.taskId && e.running === false, "the task to be marked ended", 30_000, at);
    if (sends !== sentBefore) throw new Error("the adapter was sent a message for the stop");
    // Claude Code may make a turn of its own about a stopped task: it is mapped, never answered or triggered here.
    await new Promise((r) => setTimeout(r, 1500));
    const notice = events.findIndex((e, i) => i >= at && e.kind === "prompt" && e.source === "task-notification");
    if (notice >= 0) await until((e, i) => i > notice && (e.kind === "turn_end" || e.kind === "turn_error"), "Claude Code's own turn about the task to end", TURN_MS, notice);
    mark("background task listed, stopped, ended", "pass", `${started.taskKind} task "${String(started.label).slice(0, 40)}" reported running, stopped with stopTask, reported ended${notice >= 0 ? "; Claude Code made its own turn about it" : ""}`);
  });

  // 15. A manual compaction: the marker, the typed command, and the same session id.
  await guard("manual compaction marked, session id kept", async () => {
    await turn("Reply with the single word: ok", "");
    const idBefore = [...events].reverse().find((e) => e.kind === "turn_end")?.sessionId;
    const t = await turn("/compact");
    const kinds = t.map((e) => e.kind);
    const typed = t.find((e) => e.kind === "prompt");
    const marker = t.find((e) => e.kind === "compacted");
    if (typed?.text !== "/compact") throw new Error(`the prompt was ${JSON.stringify(typed?.text)}, not what was typed`);
    if (!marker) throw new Error(`no compaction marker (${kinds.join(",")})`);
    if (marker.trigger !== "manual" || !Number.isFinite(marker.before) || !Number.isFinite(marker.after)) throw new Error(`the marker lacks its trigger or token counts: ${JSON.stringify({ ...marker, raw: undefined })}`);
    if (!(kinds.indexOf("prompt") < kinds.indexOf("compacted") && kinds.indexOf("compacted") < kinds.indexOf("turn_end"))) throw new Error(`the order was ${kinds.join(",")}`);
    if (t.some((e) => e.kind === "unknown" || e.kind === "cleared")) throw new Error("the compaction came back with a message Undivided does not recognise, or as a clear");
    if (!t.some((e) => e.kind === "turn_end" && e.ok)) throw new Error("/compact did not end its turn ok");
    const ids = new Set(t.map((e) => e.sessionId).concat(idBefore));
    if (ids.size !== 1) throw new Error(`the session id changed: ${[...ids].length} different ids`);
    const reading = await until((e) => e.kind === "context" && events.indexOf(e) > events.indexOf(marker), "a context reading after the compaction", 15_000).catch(() => null);
    mark("manual compaction marked, session id kept", "pass", `marker ${marker.before} -> ${marker.after} tokens; context reading after: ${reading ? `${reading.event.used}` : "none"}`);
  });

  // 16-18. The session acts (E2). Each step has a session of its own, started here in the scratch project, and acts only on that.
  /** A session of this run's own: events collected, every request denied unless `allow(req)`. `turn(text, fakeWords)` sends one prompt and waits for its end. */
  const ownSession = (allow = () => false) => {
    const s = adapter.open({ cwd: scratch, model: "haiku", mode: "default" });
    const evs = [];
    let nudge = null;
    (async () => {
      for await (const e of s.events) {
        evs.push(e);
        if (e.kind === "request") {
          try {
            s.answer(e.requestId, allow(e) ? { allow: true } : { allow: false });
          } catch { /* the session decides */ }
        }
        if (nudge) nudge();
      }
    })();
    const turn = async (text, fakeWords = "") => {
      prompts++;
      const from = evs.length;
      s.send(FAKE && fakeWords ? `${text} ${fakeWords}` : text);
      const end = Date.now() + TURN_MS;
      for (;;) {
        const done = evs.slice(from).find((e) => e.kind === "turn_end" || e.kind === "turn_error");
        if (done) {
          if (done.kind === "turn_error" || done.ok === false) throw new Error(`a turn did not end ok: ${done.message ?? JSON.stringify({ ...done, raw: undefined }).slice(0, 120)}`);
          return evs.slice(from);
        }
        if (Date.now() > end) throw new Error("timed out waiting for a turn to end");
        await new Promise((r) => {
          nudge = r;
          setTimeout(r, 50);
        });
      }
    };
    const idNow = () => [...evs].reverse().find((e) => (e.kind === "turn_end" || e.kind === "session") && e.sessionId)?.sessionId ?? null;
    return { session: s, events: evs, turn, idNow };
  };
  const promptOf = (evs) => {
    const p = evs.find((e) => e.kind === "prompt" && e.agentId === null && !e.source);
    if (!p?.promptId) throw new Error("a prompt event carried no promptId (what a fork or rewind needs)");
    return p;
  };
  /** Polls `read()` until `ok(value)` (a transcript can lag a moment behind its turn); resolves to the last value either way. */
  const eventually = async (read, ok, ms = 10_000) => {
    const end = Date.now() + ms;
    let v = await read();
    while (!ok(v) && Date.now() < end) {
      await new Promise((r) => setTimeout(r, 250));
      v = await read();
    }
    return v;
  };
  const refusedWith = async (fn) => {
    try {
      await fn();
    } catch (e) {
      return e;
    }
    return null;
  };
  const promptsOf = (history) => history.filter((e) => e.kind === "prompt" && e.agentId === null && !e.source);

  await guard("session renamed (live and past), bad titles refused", async () => {
    const own = ownSession();
    try {
      await own.turn("Reply with the single word: ok");
      const id = own.idNow();
      if (!id) throw new Error("no session id");
      const live = "smoke rename live";
      const from = own.events.length;
      const stored = await own.session.rename(`  ${live}  `); // trimmed by Undivided
      if (stored !== live) throw new Error(`the live rename answered ${JSON.stringify(stored)}`);
      if (!own.events.slice(from).some((e) => e.kind === "title" && e.title === live)) throw new Error("no title event after the live rename");
      for (const bad of ["", "   ", "two\nlines", "x".repeat(201)]) {
        const e = await refusedWith(() => own.session.rename(bad));
        if (e?.name !== "BadTitle") throw new Error(`a title of ${JSON.stringify(bad.slice(0, 12))} was not refused as BadTitle (${e ? e.name : "accepted"})`);
      }
      await own.session.close();
      const past = "smoke rename past";
      const e2 = await refusedWith(() => adapter.renameSession(id, "two\nlines"));
      if (e2?.name !== "BadTitle") throw new Error("the static rename did not refuse a two-line title");
      const answered = await adapter.renameSession(id, past);
      if (answered !== past) throw new Error(`the static rename answered ${JSON.stringify(answered)}`);
      const listed = await eventually(async () => (await adapter.listSessions({ limit: 50 })).find((s) => s.sessionId === id), (s) => s?.title === past);
      if (!listed) throw new Error("the renamed session is not in the listing");
      if (listed.title !== past) throw new Error(`the listing shows ${JSON.stringify(listed.title)}, not the new title`);
      mark("session renamed (live and past), bad titles refused", "pass", "live rename: title event and answer; 4 bad titles refused; static rename: listing shows the new title");
    } finally {
      await own.session.close().catch(() => {});
    }
  });

  await guard("fork cut before the prompt, original untouched", async () => {
    const own = ownSession();
    try {
      const t1 = await own.turn("Reply with the single word: alpha");
      const p1 = promptOf(t1);
      const t2 = await own.turn("Reply with the single word: beta");
      const p2 = promptOf(t2);
      const id = own.idNow();
      if (!id) throw new Error("no session id");
      if (p1.promptId === p2.promptId) throw new Error("two prompts had the same id");
      await own.session.close();
      const first = await refusedWith(() => adapter.forkPoint(id, p1.promptId));
      if (first?.code !== "first_prompt") throw new Error(`a cut before the first prompt was not refused (${first ? `${first.name}: ${first.code}` : "accepted"})`);
      const other = await refusedWith(() => adapter.forkPoint(id, "not-a-prompt-of-this-session"));
      if (other?.code !== "no_such_prompt") throw new Error("an id that is not a prompt was not refused");
      const cut = await adapter.forkPoint(id, p2.promptId);
      const made = await adapter.forkSession(id, { upToMessageId: cut.messageId });
      if (!made.sessionId || made.sessionId === id) throw new Error("the fork did not make a new session");
      const forkPrompts = promptsOf(await eventually(() => adapter.history(made.sessionId), (h) => promptsOf(h).length >= 1));
      if (forkPrompts.length !== 1 || !/alpha/.test(forkPrompts[0].text)) throw new Error(`the fork holds ${forkPrompts.length} prompts (first: ${JSON.stringify(forkPrompts[0]?.text)}), not just the first`);
      const origPrompts = promptsOf(await adapter.history(id));
      if (origPrompts.length !== 2 || !/beta/.test(origPrompts[1].text)) throw new Error(`the original holds ${origPrompts.length} prompts after the fork, not 2`);
      mark("fork cut before the prompt, original untouched", "pass", "fork holds the first prompt only; original still holds both; a cut before the first prompt and an unknown id refused");
    } finally {
      await own.session.close().catch(() => {});
    }
  });

  await guard("rewind restores only this run's files, then forks the conversation", async () => {
    const names = ["one", "two", "three"];
    const fileOf = (n) => path.join(scratch, `rw-${n}.txt`);
    // Only these three writes, inside the scratch folder, are ever allowed in this step.
    const own = ownSession((req) => req.type === "tool" && req.tool === "Write" && insideScratch(String(req.input?.file_path ?? "")) && names.some((n) => path.basename(String(req.input.file_path)) === `rw-${n}.txt`));
    try {
      const ids = [];
      for (const n of names) {
        const t = await own.turn(`Use the Write tool to create ${fileOf(n)} containing the word ${n}. Do nothing else.`, `write file=rw-${n}.txt text=${n}`);
        ids.push(promptOf(t).promptId);
      }
      const id = own.idNow();
      if (!id) throw new Error("no session id");
      const missing = names.filter((n) => !fs.existsSync(fileOf(n)));
      if (missing.length) return mark("rewind restores only this run's files, then forks the conversation", "inconclusive", `the model did not write ${missing.map((n) => `rw-${n}.txt`).join(", ")} (a denied or declined write)`);
      const dry = await own.session.rewindFiles(ids[1], { dryRun: true });
      if (!dry.canRewind) throw new Error(`the dry run said it cannot rewind: ${dry.error ?? "no reason given"}`);
      const listed = dry.files.map((f) => path.basename(f)).sort();
      const outside = dry.files.filter((f) => !insideScratch(f));
      if (outside.length) throw new Error(`the dry run listed ${outside.length} file(s) outside the scratch folder; nothing was restored`);
      const want = ["rw-three.txt", "rw-two.txt"];
      if (listed.join() !== want.join()) throw new Error(`the dry run listed ${JSON.stringify(listed)}, not ${JSON.stringify(want)}; nothing was restored`);
      const done = await own.session.rewindFiles(ids[1]);
      if (!done.canRewind) throw new Error(`the restore said it cannot rewind: ${done.error ?? "no reason given"}`);
      const left = await own.session.rewindFiles(ids[1], { dryRun: true });
      if (left.canRewind && left.files.length) throw new Error(`after the restore a second dry run still lists ${left.files.length} file(s): ${left.files.map((f) => path.basename(f)).join(", ")}`);
      const kept = fs.existsSync(fileOf("one")) && fs.readFileSync(fileOf("one"), "utf8").trim() === "one";
      const gone = !fs.existsSync(fileOf("two")) && !fs.existsSync(fileOf("three"));
      if (!kept || !gone) throw new Error(`after the restore rw-one.txt ${kept ? "is as written" : "is missing or changed"}, and rw-two.txt and rw-three.txt ${gone ? "are gone" : "are still there"}`);
      await own.session.close();
      const cut = await adapter.forkPoint(id, ids[1]);
      const made = await adapter.forkSession(id, { upToMessageId: cut.messageId });
      const forkPrompts = promptsOf(await eventually(() => adapter.history(made.sessionId), (h) => promptsOf(h).length >= 1));
      if (forkPrompts.length !== 1 || !forkPrompts[0].text.includes("rw-one.txt")) throw new Error(`the fork holds ${forkPrompts.length} prompts, not just the first`);
      const origPrompts = promptsOf(await adapter.history(id));
      if (origPrompts.length !== 3) throw new Error(`the original holds ${origPrompts.length} prompts after the rewind, not 3`);
      mark("rewind restores only this run's files, then forks the conversation", "pass", `dry run listed ${listed.join(" and ")}, +${dry.added} -${dry.removed}; restore left rw-one.txt and removed the others${done.skipped ? ` (${done.skipped} link(s) skipped)` : ""}; a second dry run listed nothing; fork holds the first prompt`);
    } finally {
      await own.session.close().catch(() => {});
    }
  });

  // 19. Watching (E3): a second process of this run holds a session of the scratch project; Undivided's own server watches it.
  await guard("a session another process runs is watched, its rows arrive, driving it is refused", async () => {
    const item = "a session another process runs is watched, its rows arrive, driving it is refused";
    const watchAdapter = FAKE ? adapter : createClaude(); // the watching side is a second adapter, as Undivided would be a second process
    let web = null;
    let holder = null;
    try {
      let id;
      let go; // makes the other process send its second prompt; resolves when it is written
      if (FAKE) {
        const own = ownSession();
        await own.turn("Reply with the single word: alpha");
        id = own.idNow();
        await own.session.close();
        adapter.hold(id, "busy");
        go = async () => {
          prompts++;
          adapter.writeElsewhere(id, [{ kind: "prompt", text: "Reply with the single word: beta" }, { kind: "text", text: "beta" }, { kind: "turn_end", ok: true }]);
        };
      } else {
        holder = startHolder(scratch);
        id = await holder.ready;
        prompts++;
        go = () => {
          prompts++;
          return holder.go();
        };
      }
      if (!id) throw new Error("no session id");
      web = await serve(watchAdapter, { watch: { pollMs: 250, maxPollMs: 1000 } });
      const listed = (await web.get("/api/past?limit=50")).json?.find?.((p) => p.sessionId === id);
      const stream = await web.stream(`/api/past/${id}/stream`);
      if (stream.status !== 200) throw new Error(`the watch answered ${stream.status}`);
      await waitFor(() => stream.frames.length >= 1, "the first state");
      const first = stream.frames[0];
      if (first.event !== "state") throw new Error(`the first frame is a ${first.event}, not the state`);
      if (first.data.watching !== true) throw new Error("the state does not say it is being watched");
      if (typeof first.data.watchNote !== "string" || !first.data.watchNote) throw new Error("the state carries no words about not being driven");
      const prompt1 = first.data.items.filter((i) => i.type === "prompt");
      if (prompt1.length !== 1 || !/alpha/.test(prompt1[0].text)) throw new Error(`the first state holds ${prompt1.length} prompts (first: ${JSON.stringify(prompt1[0]?.text)}), not the holder's first`);
      const held = first.data.heldElsewhere;

      // Driving it through Undivided is refused, in words, and nothing reaches the session.
      const sent = await web.post(`/api/sessions/${id}/prompt`, { text: "hello from Undivided" });
      if (sent.status !== 409 || !/running elsewhere/i.test(sent.json?.error ?? "")) throw new Error(`a prompt to the watched session answered ${sent.status} ${sent.body.slice(0, 120)}, not 409 in words`);
      const resumed = await web.post("/api/sessions", { resume: id });
      if (resumed.status !== 409) throw new Error(`a resume of the watched session answered ${resumed.status}, not 409`);

      // The other process writes its second prompt: its rows arrive in the watch, in order, once each.
      const finished = go();
      const foldNow = () => {
        const at = stream.frames.map((f) => f.event).lastIndexOf("state");
        return stream.frames.slice(at).reduce((st, f) => (f.event === "event" ? reduceState(st, f.data) : st), stream.frames[at].data);
      };
      await waitFor(() => foldNow().items.some((i) => i.type === "reply" && /beta/i.test(i.text ?? "")), "the second reply in the watch");
      await finished;
      await new Promise((r) => setTimeout(r, 1500)); // a few more polls: nothing may be shown twice
      const state = foldNow();
      const prompts2 = state.items.filter((i) => i.type === "prompt");
      if (prompts2.map((p) => p.text).join("|") !== "Reply with the single word: alpha|Reply with the single word: beta") throw new Error(`the watched list holds the prompts ${JSON.stringify(prompts2.map((p) => p.text))}, not alpha then beta once each`);
      const at = state.items.findIndex((i) => i.type === "prompt" && /beta/.test(i.text));
      if (!state.items.slice(at + 1).some((i) => i.type === "reply" && /beta/i.test(i.text))) throw new Error("the reply to the second prompt does not follow it");
      if (state.items.some((i) => i.type === "notice")) throw new Error(`the watch said something about itself: ${JSON.stringify(state.items.find((i) => i.type === "notice").label)}`);
      const rebuilds = stream.frames.filter((f) => f.event === "state").length - 1;
      const viaEvents = stream.frames.filter((f) => f.event === "event" && f.data.kind !== "held").length;
      stream.close();

      // Undivided sent nothing: the transcript holds the holder's two prompts and no other.
      const texts = promptsOf(await watchAdapter.history(id)).map((p) => p.text);
      if (texts.length !== 2 || texts.some((t) => /hello from Undivided/.test(t))) throw new Error(`the transcript holds ${texts.length} prompts after the refused ones, not the holder's two`);

      if (held !== true) return mark(item, "inconclusive", `rows arrived and driving was refused, but the session was reported held elsewhere = ${held} (listing: ${listed?.heldElsewhere}); the held check did not run`);
      if (listed?.heldElsewhere !== true) throw new Error(`the past listing says heldElsewhere = ${listed?.heldElsewhere} for the held session`);
      await waitFor(() => web.service.watched().length === 0, "the watch to stop with its last listener", 10_000);
      const again = await web.post("/api/sessions", { resume: id }); // never with confirm: Undivided does not set it
      if (again.status !== 409 || again.json?.heldElsewhere !== true) throw new Error(`a resume of the held session without confirm answered ${again.status} ${again.body.slice(0, 120)}, not 409 with heldElsewhere`);
      mark(item, "pass", `watching, heldElsewhere true${first.data.heldStatus ? ` (${first.data.heldStatus})` : ""}; the second prompt's rows arrived (${viaEvents} as rows, ${rebuilds} rebuilds), once each in order; a prompt and a resume refused (409); a resume of the held session refused without confirm; the transcript holds the holder's two prompts`);
    } finally {
      await web?.close().catch(() => {});
      await holder?.stop();
      if (FAKE) adapter.forgetRegistry();
    }
  });

  // 20. The changes (E3): no prompt. The script makes and edits a git repository of its own, in the scratch project.
  await guard("changes against HEAD listed and diffed, no prompt", async () => {
    const item = "changes against HEAD listed and diffed, no prompt";
    const repo = path.join(scratch, "diff-repo");
    fs.mkdirSync(repo);
    const put = (name, text) => fs.writeFileSync(path.join(repo, name), text);
    scratchGit(repo, "init", "-q");
    put("a.txt", "one\ntwo\nthree\n");
    put("b.txt", "bee\n");
    put("bin.dat", Buffer.from([0, 1, 2, 3, 0, 255, 254, 0]));
    put("same.txt", "same\n");
    scratchGit(repo, "add", "-A");
    scratchGit(repo, "commit", "-q", "-m", "first");
    put("a.txt", "one\ntwo\nthree\nfour\n"); // a staged edit, then an unstaged one
    scratchGit(repo, "add", "a.txt");
    put("a.txt", "ONE\ntwo\nthree\nfour\n");
    fs.rmSync(path.join(repo, "b.txt")); // a deletion
    put("new.txt", "u1\nu2\nu3\n"); // a new file git does not track
    put("bin.dat", Buffer.from([0, 9, 9, 9, 0, 1, 2, 0, 0])); // a binary change
    const before = prompts;
    const web = await serve(adapter);
    try {
      const made = await web.post("/api/sessions", { cwd: repo }); // opens a session; nothing is sent to it
      if (made.status !== 200 || !made.json?.id) throw new Error(`the session was not started: ${made.status} ${made.body.slice(0, 120)}`);
      const base = `/api/sessions/${made.json.id}`;
      const listed = await web.get(`${base}/changes`);
      if (listed.status !== 200) throw new Error(`the changes answered ${listed.status} ${listed.body.slice(0, 160)}`);
      const by = Object.fromEntries(listed.json.files.map((f) => [f.path, f]));
      const names = Object.keys(by).sort().join(",");
      if (names !== "a.txt,b.txt,bin.dat,new.txt") throw new Error(`the list holds ${names}, not a.txt,b.txt,bin.dat,new.txt`);
      if (by["a.txt"].status !== "modified" || by["a.txt"].added !== 2 || by["a.txt"].removed !== 1) throw new Error(`a.txt is ${JSON.stringify(by["a.txt"])}: the staged and the unstaged edit should count together (+2 -1)`);
      if (by["b.txt"].status !== "deleted") throw new Error("b.txt is not listed as deleted");
      if (by["bin.dat"].binary !== true) throw new Error("bin.dat is not marked binary");
      if (by["new.txt"].added !== 3) throw new Error(`new.txt counts ${by["new.txt"].added} added lines, not 3`);
      if (typeof listed.json.basis !== "string" || !/uncommitted/i.test(listed.json.basis)) throw new Error("the answer does not say what it is compared with");
      const file = (p) => web.get(`${base}/changes/file?path=${encodeURIComponent(p)}`);
      const a = await file("a.txt");
      if (a.status !== 200 || !/^-one$/m.test(a.json.diff) || !/^\+ONE$/m.test(a.json.diff) || !/^\+four$/m.test(a.json.diff)) throw new Error(`the diff of a.txt is not the staged and unstaged edits together (${a.status})`);
      const n = await file("new.txt");
      if (n.status !== 200 || !/^\+u3$/m.test(n.json.diff) || /^-/m.test(n.json.diff)) throw new Error("the diff of the new file is not its content as added lines");
      const b = await file("bin.dat");
      if (b.status !== 200 || b.json.binary !== true || b.json.diff !== "") throw new Error("a binary file gave content");
      for (const p of ["same.txt", "../CLAUDE.md", path.join(scratch, "CLAUDE.md"), ".git/config"]) {
        const r = await file(p);
        if (r.status < 400 || r.status >= 500 || !r.json?.error) throw new Error(`the path ${JSON.stringify(p)} answered ${r.status}, not a refusal in words`);
      }
      // The script edits again; the next read shows it.
      put("c.txt", "later\n");
      const after = await web.get(`${base}/changes`);
      if (!after.json.files.some((f) => f.path === "c.txt")) throw new Error("a file made after the first read is not in the next one");
      await web.post(`${base}/close`, {});
      if (prompts !== before) throw new Error("a prompt was counted in a step that sends none");
      mark(item, "pass", "4 changed files listed (staged and unstaged together, a deletion, a new file, a binary one), their diffs read, 4 paths outside the list or the folder refused, a later edit seen; no prompt sent");
    } finally {
      await web.close().catch(() => {});
    }
  });

  await session.close();
  return 0;
}

function installedClaude() {
  try {
    return execSync("claude --version", { encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "not found";
  }
}

let code = 0;
try {
  code = await main();
} catch (err) {
  console.log(`smoke crashed: ${err?.stack ?? err}`);
  code = 1;
} finally {
  cleanup();
}

if (code === 2) process.exit(2);
if (!INSPECT_ONLY) {
  console.log("\nresults");
  let fails = 0;
  for (const [item, r] of results) {
    if (r.status === "fail") fails++;
    console.log(`  ${r.status.toUpperCase().padEnd(12)} ${item}${r.detail ? `  (${r.detail})` : ""}`);
  }
  console.log(`\nprompts sent: ${prompts}${FAKE ? " (fake)" : ""}; scratch folder removed: ${!fs.existsSync(scratch)}`);
  if (code !== 0) fails++;
  process.exit(fails ? 1 : 0);
}
process.exit(code);
