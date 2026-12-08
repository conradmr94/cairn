#!/usr/bin/env node
// cairn next: the interactive session service. It drives Claude Code through the Agent SDK.
//
//   cairn [--port N] [--theme NAME] [--fake] [--no-open] [--foreground]      (the `cairn` bin; or: node cairn-next.js ...)
//   cairn status [--port N]
//   cairn stop [--port N]
//
// cairn runs in the background: `cairn` starts the server as a process of its own, waits until it answers, prints its address,
// opens the browser and returns, so the terminal can be closed. What the server writes goes to a log under ~/.cairn/run/
// (src/run-state.js), and the server notes its process there so that `cairn stop` can end it (sessions are closed cleanly, as
// on Ctrl-C) and `cairn status` can say where it is. On Windows `stop` ends the process at once, without the clean close.
//
//   --foreground  serve from this process and stay attached to the terminal, as cairn did before; Ctrl-C stops it.
//   --port N    listen on this port (default 4378; 0 picks a free one). Always 127.0.0.1.
//   --theme X   the theme the page at / shows (default mindfulness). Every theme is also at /t/<name>/. A name cairn does not have is
//               refused at start-up, with the names it has.
//   --fake      use the fake adapter (no Claude Code, no network) to try the interface by hand.
//   --no-open   do not open the browser.
//
// If cairn is already running on the port (it answers GET /api/hello), nothing is started: the running one's address is
// printed and the browser is opened on it. With --theme X the address is /t/X/ on it, if the running cairn has that theme (its hello
// lists them); if it does not, or is too old to say, that is said and nothing is opened. The flag is never dropped without a word. If something else holds the port, that is said and nothing is started.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { execFile, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { clearState, ensureStateDir, isAlive, readState, writeState } from "./src/run-state.js";
import { startSessionServer, THEMES } from "./src/session/server.js";

const USAGE = "usage: cairn [--port N] [--theme NAME] [--fake] [--no-open] [--foreground]\n       cairn status [--port N]\n       cairn stop [--port N]\n";

const THEME_NAME = /^[a-z][a-z0-9-]*$/;

/**
 * Is this port cairn's? { kind: "cairn", themes, instance } (it says hello; `instance` is which run it is, or null from an older cairn; `themes` is the names it lists, or null when it does not list
 * any, as an older cairn does), { kind: "free" } (nothing listens) or { kind: "other" } (anything else, including no answer).
 */
function probe(port) {
  return new Promise((resolve) => {
    const req = http.get({ host: "127.0.0.1", port, path: "/api/hello", timeout: 1500 }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (d) => { if ((body += d).length > 1024) res.destroy(); });
      res.on("error", () => resolve({ kind: "other" }));
      res.on("end", () => {
        try {
          const h = JSON.parse(body);
          const keys = Object.keys(h).sort().join();
          if (res.statusCode !== 200 || h.cairn !== true || typeof h.version !== "string" || (keys !== "cairn,version" && keys !== "cairn,themes,version")) return resolve({ kind: "other" });
          // A list that holds anything but theme names is not trusted: it is as if there were none.
          const themes = Array.isArray(h.themes) && h.themes.every((n) => typeof n === "string" && THEME_NAME.test(n)) ? h.themes : null;
          const instance = res.headers["x-cairn-instance"];
          resolve({ kind: "cairn", themes, instance: typeof instance === "string" && instance ? instance : null });
        } catch {
          resolve({ kind: "other" });
        }
      });
    });
    req.on("timeout", () => { req.destroy(); resolve({ kind: "other" }); });
    req.on("error", (e) => resolve({ kind: e.code === "ECONNREFUSED" ? "free" : "other" }));
  });
}

/** Opens the default browser on `url`: a fixed command and the url as one argument, never a shell string. Resolves true if it ran. */
function openBrowser(url, platform = process.platform) {
  const [cmd, ...fixed] = platform === "darwin" ? ["open"] : platform === "win32" ? ["rundll32", "url.dll,FileProtocolHandler"] : ["xdg-open"];
  return new Promise((resolve) => {
    try {
      execFile(cmd, [...fixed, url], { timeout: 10_000, windowsHide: true }, (err) => resolve(!err));
    } catch {
      resolve(false);
    }
  });
}

async function show(url) {
  if (args.open && !(await openBrowser(url))) process.stderr.write(`cairn: could not open a browser; open ${url} yourself\n`);
}

function parseArgs(argv) {
  const out = { command: "start", port: 4378, theme: "mindfulness", themeGiven: false, fake: false, open: true, foreground: false, logFile: null };
  if (argv[0] === "stop" || argv[0] === "status") {
    out.command = argv[0];
    argv = argv.slice(1);
  }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--fake") out.fake = true;
    else if (a === "--foreground") out.foreground = true;
    else if (a === "--log-file") out.logFile = argv[++i] ?? null; // not in the usage: the background start tells the server where its log is
    else if (a === "--no-open") out.open = false;
    else if (a === "--port" || a.startsWith("--port=")) {
      const v = a === "--port" ? argv[++i] : a.slice(7);
      if (!/^\d{1,5}$/.test(v ?? "") || Number(v) > 65535) throw new Error(`--port needs a number from 0 to 65535, not ${v}`);
      out.port = Number(v);
    } else if (a === "--theme" || a.startsWith("--theme=")) {
      const v = a === "--theme" ? argv[++i] : a.slice(8);
      if (!THEMES.includes(v ?? "")) throw new Error(`--theme needs the name of a theme. The themes are: ${THEMES.join(", ")}. Not ${v === undefined ? "nothing" : JSON.stringify(v)}.`);
      out.theme = v;
      out.themeGiven = true;
    } else if (a === "-h" || a === "--help") out.help = true;
    else throw new Error(`unknown argument: ${a}`);
  }
  if (out.command !== "start" && out.port === 0) throw new Error(`cairn ${out.command} needs the port cairn is on: --port <number>`);
  return out;
}

let args;
try {
  args = parseArgs(process.argv.slice(2));
} catch (e) {
  process.stderr.write(`${e.message}\n${USAGE}`);
  process.exit(2);
}
if (args.help) {
  process.stdout.write(USAGE);
  process.exit(0);
}

const NOT_CAIRN = (port) => `cairn: something that is not cairn is using port ${port}, so cairn did not start. Stop it, or use another port: cairn --port <number>\n`;
const RUNNING = (origin) => `cairn is already running at ${origin}/\n`;

/**
 * cairn is already on `port` (`found`, from probe): say so and open it, on the theme asked for with --theme if there was one.
 * Exits: 0 when it was opened, 1 when the running cairn does not have the theme (or cannot say which it has).
 */
async function useRunning(port, found) {
  const origin = `http://127.0.0.1:${port}`;
  if (!args.themeGiven) {
    process.stdout.write(RUNNING(origin));
    await show(`${origin}/`);
    process.exit(0);
  }
  if (found.themes === null) {
    process.stderr.write(`cairn is already running at ${origin}/, but it does not say which themes it has (it may be an older cairn), so --theme ${args.theme} was not used and nothing was opened. Stop it and run cairn again, or run cairn without --theme.\n`);
    process.exit(1);
  }
  if (!found.themes.includes(args.theme)) {
    process.stderr.write(`cairn is already running at ${origin}/, but it does not have a theme called ${args.theme}. Its themes are: ${found.themes.join(", ") || "none"}. Nothing was opened.\n`);
    process.exit(1);
  }
  process.stdout.write(`cairn is already running at ${origin}/t/${args.theme}/\n`);
  await show(`${origin}/t/${args.theme}/`);
  process.exit(0);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const portFlag = (port) => (port === 4378 ? "" : ` --port ${port}`);

/** The note of the cairn answering on `port` (`found`, from probe), or null: a note of another run, or of a process that has gone, is not its note. */
function noteOf(port, found) {
  const st = readState(port);
  return st && found.instance && st.instance === found.instance && isAlive(st.pid) ? st : null;
}

/** `cairn status`: says whether cairn is on the port, and where its process and log are. Exits 0 if it is running, 1 if not. */
async function status() {
  const found = await probe(args.port);
  if (found.kind === "free") {
    process.stdout.write(`cairn is not running on port ${args.port}\n`);
    process.exit(1);
  }
  if (found.kind === "other") {
    process.stderr.write(`cairn is not running on port ${args.port}: something that is not cairn is using it\n`);
    process.exit(1);
  }
  const st = noteOf(args.port, found);
  process.stdout.write(`cairn is running at http://127.0.0.1:${args.port}/\n`);
  if (st) process.stdout.write(`process ${st.pid}${st.startedAt ? `, started ${st.startedAt}` : ""}\n${st.log ? `log: ${st.log}\n` : "in the foreground of the terminal that started it\n"}`);
  process.exit(0);
}

/** `cairn stop`: asks the cairn on the port to stop and waits until its process has gone, which is after it has closed its sessions. */
async function stop() {
  const found = await probe(args.port);
  if (found.kind === "free") {
    process.stdout.write(`cairn is not running on port ${args.port}\n`);
    process.exit(0);
  }
  if (found.kind === "other") {
    process.stderr.write(`cairn: something that is not cairn is using port ${args.port}; nothing was stopped\n`);
    process.exit(1);
  }
  const st = noteOf(args.port, found);
  if (!st) {
    process.stderr.write(`cairn is running at http://127.0.0.1:${args.port}/, but it left no note of its process (it may be an older cairn), so it was not stopped. Stop it in the terminal that started it.\n`);
    process.exit(1);
  }
  try {
    process.kill(st.pid, "SIGTERM");
  } catch (e) {
    process.stderr.write(`cairn could not stop process ${st.pid}: ${e.message}\n`);
    process.exit(1);
  }
  for (const until = Date.now() + 30_000; Date.now() < until; await sleep(150)) {
    if (!isAlive(st.pid)) {
      process.stdout.write("cairn stopped\n");
      process.exit(0);
    }
  }
  process.stderr.write(`cairn (process ${st.pid}) was asked to stop but is still there after 30 seconds; it may still be closing sessions\n`);
  process.exit(1);
}

if (args.command === "status") await status();
if (args.command === "stop") await stop();

/** The last few lines of the log, for when the background server did not come up. */
function logTail(file) {
  try {
    return fs.readFileSync(file, "utf8").trimEnd().split("\n").slice(-10).join("\n");
  } catch {
    return "";
  }
}

/**
 * Starts the server as a process of its own (this file again, with --foreground), detached from this terminal and writing to a
 * log. Waits for it to say it is listening (one message over the channel node gives a child), then prints the address, opens the
 * browser and exits 0. If it ends before that: cairn may have taken the port in the meantime (then that one is used), or it failed
 * (then the end of the log is shown).
 */
async function startInBackground() {
  let dir;
  let logFile;
  let child;
  try {
    dir = ensureStateDir();
    logFile = path.join(dir, args.port === 0 ? `cairn-auto-${process.pid}.log` : `cairn-${args.port}.log`);
    if (fs.existsSync(logFile) && fs.statSync(logFile).size > 1024 * 1024) fs.truncateSync(logFile); // the log does not grow for ever
    const log = fs.openSync(logFile, "a", 0o600);
    const serve = [fileURLToPath(import.meta.url), "--foreground", "--no-open", "--port", String(args.port), "--theme", args.theme, "--log-file", logFile, ...(args.fake ? ["--fake"] : [])];
    child = spawn(process.execPath, serve, { detached: true, stdio: ["ignore", log, log, "ipc"], windowsHide: true });
    fs.closeSync(log);
  } catch (e) {
    process.stderr.write(`cairn could not start in the background: ${e.message}\nTo run it in this terminal instead: cairn --foreground\n`);
    process.exit(1);
  }
  // Ctrl-C while waiting stops the start: no server is left running that nobody was told about.
  const giveUp = () => {
    child.kill("SIGTERM");
    process.exit(130);
  };
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, giveUp);
  const result = await new Promise((resolve) => {
    const timer = setTimeout(() => resolve({ slow: true }), 20_000);
    const settle = (r) => { clearTimeout(timer); resolve(r); };
    child.once("message", (m) => settle({ origin: m?.origin }));
    child.once("exit", (code) => settle({ code }));
    child.once("error", (e) => settle({ error: e }));
  });
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.off(sig, giveUp);
  if (typeof result.origin === "string") {
    if (child.connected) child.disconnect();
    child.unref();
    const port = Number(new URL(result.origin).port);
    process.stdout.write(`cairn is running in the background at ${result.origin}/\nYou can close this terminal. To stop cairn: cairn stop${portFlag(port)}\n`);
    await show(`${result.origin}/`);
    process.exit(0);
  }
  if (result.slow) {
    child.kill("SIGTERM");
    process.stderr.write(`cairn did not start within 20 seconds and was stopped. Its log is ${logFile}\n`);
    process.exit(1);
  }
  if (args.port !== 0) {
    // Another cairn may have started between the look and the listen: then that one is the one to use.
    const again = await probe(args.port);
    if (again.kind === "cairn") await useRunning(args.port, again);
    if (again.kind === "other") {
      process.stderr.write(NOT_CAIRN(args.port));
      process.exit(1);
    }
  }
  const tail = result.error ? result.error.message : logTail(logFile);
  process.stderr.write(`cairn could not start in the background.${tail ? `\n${tail}` : ""}\nIts log is ${logFile}\n`);
  process.exit(1);
}

if (args.port !== 0) {
  const found = await probe(args.port);
  if (found.kind === "other") {
    process.stderr.write(NOT_CAIRN(args.port));
    process.exit(1);
  }
  if (found.kind === "cairn") await useRunning(args.port, found);
}

if (!args.foreground) await startInBackground();

// From here on this process is the server (--foreground, or the process the background start made).
const { createAdapter } = await import(args.fake ? "./src/adapter/fake.js" : "./src/adapter/claude.js");
let srv;
try {
  srv = await startSessionServer({ adapter: createAdapter(), port: args.port, host: "127.0.0.1", theme: args.theme, onWarning: (m) => process.stderr.write(`cairn: ${m}\n`) });
} catch (e) {
  if (e?.code === "EADDRINUSE") {
    // Another cairn started between the look and the listen, or something else took the port.
    const again = await probe(args.port);
    if (again.kind === "cairn") await useRunning(args.port, again);
    process.stderr.write(NOT_CAIRN(args.port));
    process.exit(1);
  }
  process.stderr.write(`cairn could not start: ${e.message}\n`);
  process.exit(1);
}
process.stdout.write(`cairn next (${args.fake ? "fake adapter" : "Claude Code"}) at ${srv.origin}/\n`);
try {
  writeState(srv.port, { pid: process.pid, instance: srv.instance, startedAt: new Date().toISOString(), log: args.logFile });
} catch (e) {
  process.stderr.write(`cairn: could not note its process for \`cairn stop\` (${e.message}); stop it from here instead\n`);
}
// Started in the background: tell the command that is waiting where cairn is, then let go of it.
if (process.send) process.send({ origin: srv.origin }, () => { if (process.connected) process.disconnect(); });
void show(`${srv.origin}/`); // does not hold up the signal handlers below

// If cairn stops, running sessions are closed cleanly so they can be resumed (N13).
let stopping = false;
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.on(sig, async () => {
    if (stopping) {
      clearState(srv.port, process.pid);
      process.exit(130);
    }
    stopping = true;
    process.stdout.write("\ncairn stopping: closing sessions\n");
    await srv.close().catch(() => {});
    clearState(srv.port, process.pid);
    process.exit(0);
  });
}
