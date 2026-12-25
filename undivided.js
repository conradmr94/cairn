#!/usr/bin/env node
// Undivided: the interactive session service. It drives Claude Code through the Agent SDK.
//
//   undivided [--host ADDR [--no-auth]] [--port N] [--fake | --demo] [--no-open] [--foreground]      (the `undivided` bin; or: node undivided.js ...)
//   undivided status [--port N] [--host ADDR]
//   undivided stop [--port N] [--host ADDR]
//   undivided password
//   undivided connect [--list | --use NAME | --remove NAME]
//   undivided --version          (and --help, or help)
//
// It runs in the background: `undivided` starts the server as a process of its own, waits until it answers, prints its address,
// opens the browser and returns, so the terminal can be closed. What the server writes goes to a log under ~/.undivided/run/
// (src/run-state.js), and the server notes its process there so that `undivided stop` can end it (sessions are closed cleanly, as
// on Ctrl-C) and `undivided status` can say where it is. On Windows `stop` ends the process at once, without the clean close.
//
//   --foreground  serve from this process and stay attached to the terminal; Ctrl-C stops it.
//   --port N    listen on this port (default 4378; 0 picks a free one).
//   --host ADDR listen on this address instead of 127.0.0.1 (0.0.0.0 or :: for every network interface, or one address of this machine),
//               so another device on the network can use Undivided. That is LAN mode; see lanAccess() below for who may start it.
//   --no-auth   LAN mode without a login. Anyone who can reach the port can run commands on this machine. Needs a non-loopback --host.
//   --fake      use the fake agent (no Claude Code, no network) to try the interface by hand. It has a list of connections of its own, and
//               is never taken for the real one, nor the other way round: a start of one says that the other has the port. Nor for --demo.
//   --demo      the fake agent with made-up projects and sessions under way (src/adapter/demo.js), to look around. Their folders are made under
//               ~/.undivided/demo. Everything said of --fake is so for it too.
//   --no-open   do not open the browser.
//
// If Undivided is already running on the port (it answers GET /api/hello), nothing is started: the running one's address is
// printed and the browser is opened on it. If something else holds the port, that is said and nothing is started. An older version, from
// before it was called Undivided, is named as one: a start says to stop it first, `status` says it is there, and `stop` stops it
// (src/migrate.js, which also moves the login password to its new place, once).
//
// What a first start can trip over is said here, in a sentence, before anything is started: a Node that is too old, a folder given as an
// argument, parts that were not installed, a port that is taken or not allowed, and a home folder that cannot be written to.
import http from "node:http";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { execFile, spawn } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

// Node first, before a module of Undivided's own is loaded: an old Node cannot read them, and would answer with a stack of its own.
const NODE_NEEDED = 20; // as package.json's "engines" says
if (Number(process.versions.node.split(".")[0]) < NODE_NEEDED) {
  process.stderr.write(`Undivided needs Node ${NODE_NEEDED} or newer, and this is Node ${process.versions.node}. Install a newer one from https://nodejs.org, then run undivided again.\n`);
  process.exit(1);
}
// The folder it was started in may be gone (deleted, or on a disk that was taken out). Nothing here depends on it, but Node does.
try {
  process.cwd();
} catch {
  process.chdir(os.homedir());
}

const { passwordCommand, readPasswordRecord } = await import("./src/auth.js");
const { connectCommand, connectionsPath, createConnections } = await import("./src/connections.js");
const { dropOldPassword, isOldHello, movePassword, oldNotes, OLD_INSTANCE_HEADER, olderVersion, readOldState } = await import("./src/migrate.js");
const { clearState, ensureStateDir, isAlive, readState, stateDir, writeState } = await import("./src/run-state.js");
const { isLoopbackHost, isWildcardHost, loopbackFor, startSessionServer } = await import("./src/session/server.js");

const USAGE = "usage: undivided [--host ADDR [--no-auth]] [--port N] [--fake | --demo] [--no-open] [--foreground]\n       undivided status [--port N] [--host ADDR]\n       undivided stop [--port N] [--host ADDR]\n       undivided password\n       undivided connect [--list | --use NAME | --remove NAME]\n       undivided --version\n";
/** What --help says: the same, and a line for each command and option. */
const HELP = `${USAGE}
Undivided is a calm interface for building with Claude Code. It opens in your browser.

commands:
  undivided            start it in the background and open it, or open the one
                       that is running
  undivided status     say whether it is running, and where its log is
  undivided stop       close its sessions cleanly and stop it
  undivided password   set the password that --host needs
  undivided connect    add an API key or a gateway for sessions to run on, or
                       see, choose and remove them

options:
  --demo         look around first, with made-up projects and a made-up agent:
                 needs no login, and sends nothing to Claude
  --fake         the made-up agent without the projects
  --port N       use this port (default 4378; 0 picks a free one)
  --no-open      do not open the browser
  --foreground   stay in this terminal; Ctrl-C stops it
  --host ADDR    let other devices on your network in, at this address of yours
                 (0.0.0.0 for all). Needs a password. The way there is plain HTTP
  --no-auth      with --host: no password. Anyone who can reach the port can
                 then run commands on this computer
  --version      print the version
  --help         print this
`;

const PROBE_CONNECT_MS = 5000; // a refused connection to a non-loopback address of this machine can take 2 s on Windows
const PROBE_ANSWER_MS = 1500; // once connected, how long the hello may take

/** --host as the address Undivided uses: an IP literal (IPv6 canonical, without brackets, so every spelling of :: is ::) or localhost. Throws a usage error. */
function normalizeHost(v) {
  const h = v.toLowerCase();
  if (h === "localhost") return h;
  const bare = h.startsWith("[") && h.endsWith("]") ? h.slice(1, -1) : h;
  if (net.isIPv4(bare)) return bare;
  if (net.isIPv6(bare)) {
    let canon = null;
    try {
      canon = new URL(`http://[${bare}]`).hostname.slice(1, -1);
    } catch {
      // falls through: an address with a zone id is not one Undivided takes
    }
    // An IPv4-mapped address is the machine's IPv4 address under another name; a server bound to it, a note and a probe would each see a different spelling, so only the plain one is taken.
    if (canon && /^::ffff:/.test(canon)) throw new Error(`--host ${JSON.stringify(v)} is an IPv4-mapped IPv6 address; give the plain IPv4 address instead`);
    if (canon) return canon;
  }
  throw new Error(`--host needs an IP address (such as 0.0.0.0, :: or 192.168.1.20) or localhost, not ${JSON.stringify(v)}`);
}
const portFlag = (port) => (port === 4378 ? "" : ` --port ${port}`);
/** How a URL names an address: an IPv6 literal needs brackets. */
const inUrl = (addr) => (net.isIPv6(addr) ? `[${addr}]` : addr);

/**
 * Is this port Undivided's? { kind: "undivided", instance, addr } (it says hello at `addr`; `instance` is which run it is, or null when it does
 * not say), { kind: "older", instance, addr } (an older version, from before the name; src/migrate.js), { kind: "free" } (nothing listens) or
 * { kind: "other" } (anything else, including no answer).
 *
 * Loopback decides first. Only when nothing answers there is another address tried: the one asked for with --host, or else the one the
 * note of a live process says it listens on (a LAN instance). A stale note, or an address the machine no longer answers on, changes
 * nothing. With --host an answer on that address is the answer even if it is not Undivided's. An older version on another address of the
 * port is found by its note with or without --host: it has to be stopped first, wherever it listens.
 */
async function probe(port) {
  const first = await probeAt(port, "127.0.0.1");
  if (first.kind !== "free") return first;
  if (args.host) {
    const asked = await probeAt(port, loopbackFor(args.host));
    if (asked.kind !== "free") return asked;
  }
  const notes = [["older", readOldState(port)]];
  if (!args.host) notes.unshift(["undivided", readState(port)]);
  for (const [kind, st] of notes) {
    if (!st?.host || isLoopbackHost(st.host) || !isAlive(st.pid)) continue;
    const noted = await probeAt(port, loopbackFor(st.host));
    if (noted.kind === kind) return noted;
  }
  return first;
}

function probeAt(port, addr) {
  return new Promise((resolve) => {
    const req = http.get({ host: addr, port, path: "/api/hello" }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (d) => { if ((body += d).length > 1024) res.destroy(); });
      res.on("error", () => resolve({ kind: "other" }));
      res.on("end", () => {
        try {
          const h = JSON.parse(body);
          const said = (name) => (typeof res.headers[name] === "string" && res.headers[name] ? res.headers[name] : null);
          if (res.statusCode !== 200) return resolve({ kind: "other" });
          if (isOldHello(h)) return resolve({ kind: "older", instance: said(OLD_INSTANCE_HEADER), addr });
          if (h.undivided !== true || typeof h.version !== "string" || Object.keys(h).length !== 2) return resolve({ kind: "other" });
          resolve({ kind: "undivided", instance: said("x-undivided-instance"), addr });
        } catch {
          resolve({ kind: "other" });
        }
      });
    });
    // The connect gets longer than the answer: a refusal from a non-loopback address is slow on Windows and must stay "free".
    req.on("socket", (s) => {
      s.setTimeout(PROBE_CONNECT_MS);
      s.once("connect", () => s.setTimeout(PROBE_ANSWER_MS));
      s.once("timeout", () => { req.destroy(); resolve({ kind: "other" }); });
    });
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
  if (args.open && !(await openBrowser(url))) process.stderr.write(`Undivided: could not open a browser; open ${url} yourself\n`);
}

function parseArgs(argv) {
  const out = { command: "start", host: null, noAuth: false, port: 4378, fake: false, demo: false, open: true, foreground: false, logFile: null };
  if (argv[0] === "stop" || argv[0] === "status") {
    out.command = argv[0];
    argv = argv.slice(1);
  }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--fake") out.fake = true;
    else if (a === "--demo") out.fake = out.demo = true;
    else if (a === "--foreground") out.foreground = true;
    else if (a === "--log-file") out.logFile = argv[++i] ?? null; // not in the usage: the background start tells the server where its log is
    else if (a === "--no-open") out.open = false;
    else if (a === "--no-auth") out.noAuth = true;
    else if ((a === "status" || a === "stop") && out.command === "start") out.command = a; // after the options too: undivided --host ADDR status
    else if (a === "--host" || a.startsWith("--host=")) {
      const v = a === "--host" ? argv[++i] : a.slice(7);
      if (!v || v.startsWith("-")) throw new Error("--host needs an address, such as 0.0.0.0 or 192.168.1.20");
      out.host = normalizeHost(v);
    }
    else if (a === "--port" || a.startsWith("--port=")) {
      const v = a === "--port" ? argv[++i] : a.slice(7);
      if (!/^\d{1,5}$/.test(v ?? "") || Number(v) > 65535) throw new Error(`--port needs a number from 0 to 65535, not ${v}`);
      out.port = Number(v);
    } else if (a === "-h" || a === "--help" || (a === "help" && argv.length === 1)) out.help = true;
    else if (a === "--version" || a === "-v") out.version = true;
    else if (!a.startsWith("-") && (/[\\/]/.test(a) || a === "." || a === ".." || fs.existsSync(a))) {
      const e = new Error("Undivided takes no folder here: it opens every project from its page. Run undivided by itself, then choose the folder there.");
      e.plain = true; // the usage under it would only hide it
      throw e;
    } else throw new Error(`unknown argument: ${a}${USAGE.includes(`--${a} `) || USAGE.includes(`--${a}]`) ? `. Did you mean --${a}?` : ""}`);
  }
  if (out.noAuth && (out.command !== "start" || !out.host || isLoopbackHost(out.host))) throw new Error("--no-auth only applies when --host is an address other than loopback, such as --host 0.0.0.0");
  if (out.command !== "start" && out.port === 0) throw new Error(`undivided ${out.command} needs the port Undivided is on: --port <number>`);
  return out;
}

/** Where older versions run, on any port: [{ port, url }]. Each noted process is asked, since its id may be another program's by now. */
async function olderRunning() {
  const asked = await Promise.all(oldNotes().map(async ({ port, host }) => {
    const { kind, addr } = await probeAt(port, loopbackFor(host ?? "127.0.0.1")).catch(() => ({ kind: "other" })); // a note with no real address in it
    return kind === "older" ? { port, url: `http://${inUrl(addr)}:${port}/` } : null;
  }));
  return asked.filter(Boolean);
}

/**
 * Brings the older version's login password to its new place, once (src/migrate.js), and says so, or says why it could not. When it could
 * not, there is no password: lanAccess() refuses a start that needs one, and `undivided password` sets a new one. An older version that
 * still runs, on another port, keeps its own copy, so nobody signed in there is cut off.
 */
async function bringPassword() {
  const older = await olderRunning();
  const { moved, problem } = movePassword({ keepOld: older.length > 0 });
  if (moved) process.stderr.write(`Undivided: the login password of the older version was ${older.length ? "copied" : "moved"} to its new place, and works as before\n`);
  if (problem) process.stderr.write(`Undivided: ${problem}\n`);
}

/** After a new password was set: the older version's goes, unless one still runs. Then it is said that the new password is not for that one. */
async function retireOldPassword() {
  const older = await olderRunning();
  for (const { port, url } of older) process.stderr.write(`${olderVersion(url)}, and keeps its own password. To stop it: undivided stop${portFlag(port)}\n`);
  const problem = older.length ? null : dropOldPassword();
  if (problem) process.stderr.write(`Undivided: ${problem}\n`);
}

// `undivided password` sets the login password for LAN mode (src/auth.js); it takes no options.
if (process.argv[2] === "password") {
  const rest = process.argv.slice(3);
  if (rest.length === 1 && (rest[0] === "-h" || rest[0] === "--help")) {
    process.stdout.write(HELP);
    process.exit(0);
  }
  if (rest.length) {
    process.stderr.write(`unknown argument: ${rest[0]}\n${USAGE}`);
    process.exit(2);
  }
  const code = await passwordCommand();
  if (code === 0) await retireOldPassword();
  process.exit(code);
}

// `undivided connect` adds, lists, chooses and removes what sessions can run on (src/connections.js). A key is never an argument.
if (process.argv[2] === "connect") process.exit(await connectCommand(process.argv.slice(3)));

let args;
try {
  args = parseArgs(process.argv.slice(2));
} catch (e) {
  process.stderr.write(`${e.message}\n${e.plain ? "" : USAGE}`);
  process.exit(2);
}
if (args.help) {
  process.stdout.write(HELP);
  process.exit(0);
}

if (args.version) {
  process.stdout.write(`undivided ${createRequire(import.meta.url)("./package.json").version}\n`);
  process.exit(0);
}

/** Another port to try when `port` is taken: the next one, so the command can be copied as it is. */
const otherPort = (port) => (port >= 1024 && port < 65535 ? port + 1 : 4379);
const NOT_UNDIVIDED = (port) => `Another program is using port ${port}, so Undivided did not start. Stop it, or use another port: undivided${flagOf(args)} --port ${otherPort(port)}\n`;
/** What answers there, when it is not Claude Code: `of` is a note (src/run-state.js) or the arguments. */
const withFake = (of) => (of?.demo ? " with made-up projects and a fake agent (--demo): nothing in it reaches Claude Code" : of?.fake ? " with the fake agent (--fake): nothing in it reaches Claude Code" : "");
const flagOf = (of) => (of.demo ? " --demo" : of.fake ? " --fake" : "");

/** Undivided is already on `port` (`found`, from probe): say so and open it. Exits 0, or 1 when it cannot be reached as was asked for. */
async function useRunning(port, found) {
  const origin = `http://${inUrl(found.addr)}:${port}`;
  const note = noteOf(port, found);
  if (args.host && !isLoopbackHost(args.host) && !serves(note?.host, args.host)) {
    // Asked for the network, but what runs is not on it (or cannot say): saying "already running" would be a lie of omission.
    process.stderr.write(`Undivided is already running at ${origin}/, but it is not listening on ${args.host}, so other devices cannot reach it. Stop it first: undivided stop${portFlag(port)}\n`);
    process.exit(1);
  }
  if (note && flagOf(note) !== flagOf(args)) {
    // One of them only pretends, or has no projects to look around in. Opening it in place of the other would mislead, whichever way round.
    process.stderr.write(`${note.fake ? `Undivided is running at ${origin}/${withFake(note)}. It` : `The real Undivided is running at ${origin}/, not the fake agent. It`} has to be stopped first: undivided stop${portFlag(port)}\nOr use another port: undivided${flagOf(args)} --port ${otherPort(port)}\n`);
    process.exit(1);
  }
  process.stdout.write(`Undivided is already running at ${origin}/${withFake(args)}\n`);
  if (note?.host) announceLan(port, note.host, note.noAuth);
  await show(`${origin}/`);
  process.exit(0);
}

/** An older version is on `port` (`found`, from probe), and two cannot share it: say that it has to be stopped first. Exits 1. */
function olderFirst(port, found) {
  process.stderr.write(`${olderVersion(`http://${inUrl(found.addr)}:${port}/`)}, so Undivided did not start. Stop it first: undivided stop${portFlag(port)}\n`);
  process.exit(1);
}

/**
 * LAN mode (--host is not loopback): may this start go ahead? The one place that decides it. Returns null to go ahead, or the message
 * to refuse with. Without --no-auth it needs a password (`undivided password`); with one set the server asks for it.
 */
function lanAccess(a) {
  if (!a.host || isLoopbackHost(a.host)) return null;
  if (a.noAuth || readPasswordRecord()) return null;
  return `Undivided: --host ${a.host} lets other devices on the network reach Undivided, which needs a login. Set a password with: undivided password\nTo serve without any login instead (anyone who can reach this machine can then run commands on it), add --no-auth.\n`;
}

/** Does one noted as listening on `noted` serve `wanted`? The same address, or a wildcard of its family (:: also covers IPv4). */
function serves(noted, wanted) {
  if (!noted) return false;
  if (noted === wanted) return true;
  return (noted === "::" && net.isIP(wanted) !== 0) || (noted === "0.0.0.0" && net.isIPv4(wanted));
}

/** Is `host` (a specific IP) an address of this machine? */
const isOwnAddress = (host) => Object.values(os.networkInterfaces()).some((list) => (list ?? []).some((i) => i.address === host));

/** What a start in LAN mode tells the user (the warning on stderr, the rest on stdout): where other devices can reach Undivided, and whether there is a login. "" for loopback. */
function announceLan(port, host, noAuth, lead = "") {
  if (!host || isLoopbackHost(host)) return void (lead && process.stdout.write(lead));
  const urls = [];
  if (isWildcardHost(host)) {
    for (const list of Object.values(os.networkInterfaces())) {
      for (const i of list ?? []) {
        if (i.internal || (host === "0.0.0.0" && i.family !== "IPv4" && i.family !== 4) || i.address.startsWith("fe80:")) continue;
        urls.push(`http://${inUrl(i.address)}:${port}/`);
      }
    }
  } else urls.push(`http://${inUrl(host)}:${port}/`);
  let out = `${lead}Other devices on the network can open: ${urls.join("  ") || "(no network address found; use this machine's address)"}\n`;
  if (noAuth) process.stderr.write("Undivided: WARNING: --no-auth: there is no login. Anyone on the network who can reach this port can run commands on this machine.\n");
  else out += "A login is required.\n";
  process.stdout.write(out); // one write, so a reader of a pipe gets the whole notice at once
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The note of the one answering on `port` (`found`, from probe; an older version has a note of its own), or null: a note of another run, or of a process that has gone, is not its note. */
function noteOf(port, found) {
  const st = found.kind === "older" ? readOldState(port) : readState(port);
  return st && found.instance && st.instance === found.instance && isAlive(st.pid) ? st : null;
}

/** `undivided status`: says whether Undivided is on the port, and where its process and log are. Exits 0 if it is running, 1 if not (an older version does not count as it). */
async function status() {
  const found = await probe(args.port);
  if (found.kind === "free") {
    process.stdout.write(`Undivided is not running on port ${args.port}\n`);
    process.exit(1);
  }
  if (found.kind === "other") {
    process.stderr.write(`Undivided is not running on port ${args.port}: another program is using it\n`);
    process.exit(1);
  }
  const st = noteOf(args.port, found);
  const at = `http://${inUrl(found.addr)}:${args.port}/`;
  const older = found.kind === "older";
  process.stdout.write(older ? `${olderVersion(at)}\nTo stop it: undivided stop${portFlag(args.port)}\n` : `Undivided is running at ${at}${withFake(st)}\n`);
  if (st) process.stdout.write(`process ${st.pid}${st.startedAt ? `, started ${st.startedAt}` : ""}\n${st.log ? `log: ${st.log}\n` : "in the foreground of the terminal that started it\n"}`);
  process.exit(older ? 1 : 0);
}

/** `undivided stop`: asks what runs on the port (Undivided, or an older version) to stop and waits until its process has gone, which is after it has closed its sessions. */
async function stop() {
  const found = await probe(args.port);
  if (found.kind === "free") {
    process.stdout.write(`Undivided is not running on port ${args.port}\n`);
    process.exit(0);
  }
  if (found.kind === "other") {
    process.stderr.write(`Another program, not Undivided, is using port ${args.port}; nothing was stopped\n`);
    process.exit(1);
  }
  const older = found.kind === "older";
  const name = older ? "The older version" : "Undivided";
  const st = noteOf(args.port, found);
  if (!st) {
    const at = `http://${inUrl(found.addr)}:${args.port}/`;
    process.stderr.write(`${older ? olderVersion(at) : `Undivided is running at ${at}`}, but it left no note of its process, so it was not stopped. Stop it in the terminal that started it.\n`);
    process.exit(1);
  }
  try {
    process.kill(st.pid, "SIGTERM");
  } catch (e) {
    process.stderr.write(`Undivided could not stop process ${st.pid}: ${e.message}\n`);
    process.exit(1);
  }
  for (const until = Date.now() + 30_000; Date.now() < until; await sleep(150)) {
    if (!isAlive(st.pid)) {
      process.stdout.write(`${name} stopped\n`);
      process.exit(0);
    }
  }
  process.stderr.write(`${name} (process ${st.pid}) was asked to stop but is still there after 30 seconds; it may still be closing sessions\n`);
  process.exit(1);
}

if (args.host && !isLoopbackHost(args.host) && !isWildcardHost(args.host) && !isOwnAddress(args.host)) {
  // Failing here names the address; waiting for a connect to an address nothing has would end in a misleading "another program".
  process.stderr.write(`Undivided: --host ${args.host} is not an address of this machine\n`);
  process.exit(1);
}
if (args.command === "status") await status();
if (args.command === "stop") await stop();

/**
 * What Undivided needs to run Claude Code and did not come with it, in words, or null. It is the Agent SDK, and the Claude Code program
 * for this kind of computer, which npm installs beside it as an optional part. Without them the page would open and every session fail.
 */
function missingParts() {
  const root = path.dirname(fileURLToPath(import.meta.url));
  const require = createRequire(import.meta.url);
  const there = (name) => (require.resolve.paths(name) ?? []).some((dir) => fs.existsSync(path.join(dir, name, "package.json")));
  const sdk = "@anthropic-ai/claude-agent-sdk";
  const here = `${process.platform}-${process.arch}`;
  const kinds = process.platform === "linux" || process.platform === "android" ? [`linux-${process.arch}`, `linux-${process.arch}-musl`, `linux-${process.arch}-android`] : [here];
  const fix = root.split(path.sep).includes("node_modules") ? "Install Undivided again with npm, without leaving out optional packages." : `Run npm install in ${root}, then start again.`;
  if (!there(sdk)) return `Undivided is not fully installed: the Claude Agent SDK is missing. ${fix}\n`;
  if (!kinds.some((k) => there(`${sdk}-${k}`))) return `Undivided is not fully installed: Claude Code for this computer (${here}) is missing. ${fix}\n`;
  return null;
}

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
 * browser and exits 0. If it ends before that: another start may have taken the port in the meantime (then that one is used), or it failed
 * (then the end of the log is shown).
 */
async function startInBackground() {
  let dir;
  let logFile;
  let child;
  try {
    dir = ensureStateDir();
    logFile = path.join(dir, args.port === 0 ? `undivided-auto-${process.pid}.log` : `undivided-${args.port}.log`);
    if (fs.existsSync(logFile) && fs.statSync(logFile).size > 1024 * 1024) fs.truncateSync(logFile); // the log does not grow for ever
    const log = fs.openSync(logFile, "a", 0o600);
    const serve = [fileURLToPath(import.meta.url), "--foreground", "--no-open", "--port", String(args.port), "--log-file", logFile, ...(args.demo ? ["--demo"] : args.fake ? ["--fake"] : []), ...(args.host ? ["--host", args.host] : []), ...(args.noAuth ? ["--no-auth"] : [])];
    child = spawn(process.execPath, serve, { detached: true, stdio: ["ignore", log, log, "ipc"], windowsHide: true });
    fs.closeSync(log);
  } catch (e) {
    const why = dir === undefined ? `it keeps its notes in ${stateDir()}, and could not make or use that folder (${e.code ?? e.message}). Make sure that it, and the folder it is in, are folders you can write to` : e.message;
    process.stderr.write(`Undivided could not start in the background: ${why}\nTo run it in this terminal instead: undivided --foreground\n`);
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
    const port = Number(new URL(result.origin).port) || 80; // an address on port 80 does not say it
    process.stdout.write(`Undivided is running in the background at ${result.origin}/${withFake(args)}\nYou can close this terminal. To stop Undivided: undivided stop${portFlag(port)}\n`);
    announceLan(port, args.host, args.noAuth);
    await show(`${result.origin}/`);
    process.exit(0);
  }
  if (result.slow) {
    child.kill("SIGTERM");
    process.stderr.write(`Undivided did not start within 20 seconds and was stopped. Its log is ${logFile}\n`);
    process.exit(1);
  }
  if (args.port !== 0) {
    // Another start may have been first, between the look and the listen: then that one is the one to use.
    const again = await probe(args.port);
    if (again.kind === "undivided") await useRunning(args.port, again);
    if (again.kind === "older") olderFirst(args.port, again);
    if (again.kind === "other") {
      process.stderr.write(NOT_UNDIVIDED(args.port));
      process.exit(1);
    }
  }
  const tail = result.error ? result.error.message : logTail(logFile);
  process.stderr.write(`Undivided could not start in the background.${tail ? `\n${tail}` : ""}\nIts log is ${logFile}\n`);
  process.exit(1);
}

const found = args.port === 0 ? { kind: "free" } : await probe(args.port);
if (found.kind === "older") olderFirst(args.port, found);
await bringPassword();
const refused = lanAccess(args);
if (refused) {
  process.stderr.write(refused);
  process.exit(1);
}
if (found.kind === "other") {
  process.stderr.write(NOT_UNDIVIDED(args.port));
  process.exit(1);
}
if (found.kind === "undivided") await useRunning(args.port, found);

const missing = args.fake ? null : missingParts();
if (missing) {
  process.stderr.write(missing);
  process.exit(1);
}

if (!args.foreground) await startInBackground();

// From here on this process is the server (--foreground, or the process the background start made).
const { createAdapter } = await import(args.fake ? "./src/adapter/fake.js" : "./src/adapter/claude.js");
// For tests, like UNDIVIDED_STATE_DIR: the first wait after 5 wrong passwords. Anything but a number above 0 means the default.
const loginDelayMs = Number(process.env.UNDIVIDED_LOGIN_DELAY_MS);
// What is tried with the fake agent changes nothing for real sessions: it keeps its connections in a file of its own. (The real ones are
// known to it only so that their keys are taken out of what the terminal panel prints.)
const connections = args.fake ? createConnections({ file: path.join(path.dirname(connectionsPath()), "connections-fake.json"), others: [createConnections()] }) : createConnections();
const { createPrograms, programsPath } = await import("./src/adapter/programs.js");
const programs = args.demo ? null : createPrograms(args.fake ? { file: programsPath(undefined, true) } : {}); // the demo's projects are made up here
let srv;
let demo = null;
let demoRoot = null;
try {
  if (args.demo) {
    demo = await import("./src/adapter/demo.js");
    demoRoot = demo.demoFolders(process.env.UNDIVIDED_DEMO_DIR || path.join(path.dirname(connectionsPath()), "demo"));
  }
  if (demo) await demo.demoLines(demoRoot);
  srv = await startSessionServer({ adapter: createAdapter({ connections, ...(programs ? { programs } : {}), ...(demo ? { demo: demo.demoTurn, past: demo.demoPast(demoRoot) } : {}) }), connections, fake: args.fake, port: args.port, host: args.host ?? "127.0.0.1", noAuth: args.noAuth, delayMs: loginDelayMs, login: !args.noAuth && !!args.host && !isLoopbackHost(args.host), onWarning: (m) => process.stderr.write(`Undivided: ${m}\n`) });
} catch (e) {
  if (e?.code === "EADDRINUSE") {
    // Another start was first, between the look and the listen, or something else took the port.
    const again = await probe(args.port);
    if (again.kind === "undivided") await useRunning(args.port, again);
    if (again.kind === "older") olderFirst(args.port, again);
    process.stderr.write(NOT_UNDIVIDED(args.port));
    process.exit(1);
  }
  if (e?.code === "EACCES") {
    process.stderr.write(`This account may not use port ${args.port}, so Undivided did not start. Use another port: undivided${flagOf(args)} --port ${otherPort(args.port)}\n`);
    process.exit(1);
  }
  process.stderr.write(`Undivided could not start: ${e.message}\n`);
  process.exit(1);
}
demo?.startDemo(srv.service, demoRoot);
announceLan(srv.port, args.host, args.noAuth, `Undivided (${args.fake ? "fake agent" : "Claude Code"}) at ${srv.origin}/\n`);
try {
  writeState(srv.port, { pid: process.pid, instance: srv.instance, startedAt: new Date().toISOString(), log: args.logFile, host: args.host, noAuth: args.noAuth, fake: args.fake, demo: args.demo });
} catch (e) {
  process.stderr.write(`Undivided: could not note its process for \`undivided stop\` (${e.message}); stop it from here instead\n`);
}
// Started in the background: tell the command that is waiting where Undivided is, then let go of it.
if (process.send) process.send({ origin: srv.origin }, () => { if (process.connected) process.disconnect(); });
void show(`${srv.origin}/`); // does not hold up the signal handlers below

// If Undivided stops, running sessions are closed cleanly so they can be resumed (N13).
let stopping = false;
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.on(sig, async () => {
    if (stopping) {
      clearState(srv.port, process.pid);
      process.exit(130);
    }
    stopping = true;
    process.stdout.write("\nUndivided is stopping: closing sessions\n");
    await srv.close().catch(() => {});
    clearState(srv.port, process.pid);
    process.exit(0);
  });
}
