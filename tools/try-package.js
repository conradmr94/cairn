// Tries the npm package as a person would: `npm run try-package`. Packs it, installs the tarball into an empty folder and runs the
// installed command there with --fake: it starts in the background, says hello, serves its page, `undivided status` finds it and
// `undivided stop` ends it. Exits 0 when all of that is so, 1 with the reason when not.
//
//   node tools/try-package.js [--light] [--keep]
//
//   --light   leave out Claude Code itself (about 400 MB, which npm installs with the Agent SDK); --fake does not need it
//   --keep    leave the folder there, and say where it is
//
// Everything is in one new folder under the OS temp folder: the tarball, the install, and the home folder of the command, so nothing of the
// person's own (~/.undivided, a running Undivided) is read or changed. npm uses its usual cache and registry. No prompt is sent.
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WINDOWS = process.platform === "win32";
const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version;

const unknown = process.argv.slice(2).find((a) => a !== "--light" && a !== "--keep");
if (unknown) {
  process.stderr.write(`unknown argument: ${unknown}\nusage: node tools/try-package.js [--light] [--keep]\n`);
  process.exit(2);
}
const light = process.argv.includes("--light");
const keep = process.argv.includes("--keep");

const base = fs.mkdtempSync(path.join(os.tmpdir(), "undivided-package-"));
const folder = (name) => { const dir = path.join(base, name); fs.mkdirSync(dir); return dir; };
const packed = folder("packed");
const app = folder("app");
const home = folder("home");

/** Runs a program to its end and returns what it wrote. On Windows npm and an installed command are .cmd files, which need a shell. Throws unless it exits 0. */
function run(what, command, args, { cwd, env = process.env, timeout = 60_000 }) {
  const quoted = (a) => (/[^\w:\\/.=-]/.test(a) ? `"${a}"` : a);
  const r = WINDOWS
    ? spawnSync([command, ...args].map(quoted).join(" "), { cwd, env, timeout, encoding: "utf8", shell: true, windowsHide: true })
    : spawnSync(command, args, { cwd, env, timeout, encoding: "utf8" });
  const said = `${r.stdout ?? ""}${r.stderr ?? ""}`.trim();
  if (r.error || r.status !== 0) throw new Error(`${what} failed (${r.error?.message ?? `exit code ${r.status}`})\n${said}`);
  return r.stdout;
}

/** A port nothing listens on just now. */
async function freePort() {
  const s = net.createServer();
  await new Promise((resolve, reject) => { s.once("error", reject); s.listen(0, "127.0.0.1", resolve); });
  const { port } = s.address();
  await new Promise((resolve) => s.close(resolve));
  return port;
}

/** What the server answers at `urlPath`: { status, body }. */
function get(port, urlPath) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: "127.0.0.1", port, path: urlPath, timeout: 10_000 }, (res) => {
      let body = "";
      res.setEncoding("utf8").on("data", (d) => (body += d)).on("end", () => resolve({ status: res.statusCode, body }));
    });
    req.on("timeout", () => req.destroy(new Error(`no answer at ${urlPath}`)));
    req.on("error", reject);
  });
}

const check = (ok, message) => { if (!ok) throw new Error(message); };
const step = (message) => process.stdout.write(`${message}\n`);

const command = path.join(app, "node_modules", ".bin", WINDOWS ? "undivided.cmd" : "undivided");
const env = { ...process.env, HOME: home, USERPROFILE: home };
delete env.UNDIVIDED_STATE_DIR;
let port = null;
let failed = null;
try {
  run("npm pack", "npm", ["pack", "--ignore-scripts", "--pack-destination", packed], { cwd: ROOT });
  const tarball = fs.readdirSync(packed).find((f) => f.endsWith(".tgz"));
  check(tarball, "npm pack made no tarball");
  step(`packed      ${tarball}, ${Math.round(fs.statSync(path.join(packed, tarball)).size / 1024)} KB`);

  // A package.json of its own, or npm would look for one in the folders above.
  fs.writeFileSync(path.join(app, "package.json"), '{ "name": "try", "version": "1.0.0", "private": true }\n');
  run("npm install", "npm", ["install", "--no-audit", "--no-fund", ...(light ? ["--omit=optional"] : []), path.join(packed, tarball)], { cwd: app, timeout: 600_000 });
  step("installed   into an empty folder");

  port = await freePort();
  const at = ["--port", String(port)];
  const started = run("undivided", command, ["--fake", "--no-open", ...at], { cwd: app, env });
  check(started.includes(`http://127.0.0.1:${port}/`), `the start does not say where Undivided is:\n${started}`);
  step(`started     at http://127.0.0.1:${port}/`);

  const hello = await get(port, "/api/hello");
  check(hello.status === 200 && hello.body === JSON.stringify({ undivided: true, version: VERSION }), `hello answered ${hello.status} ${hello.body}`);
  const page = await get(port, "/");
  check(page.status === 200 && page.body.includes("/web/mindfulness/main.js"), `the page answered ${page.status}, without its script`);
  step(`answered    hello from version ${VERSION}, and the page`);

  const status = run("undivided status", command, ["status", ...at], { cwd: app, env });
  check(/Undivided is running/.test(status) && status.includes(path.join(home, ".undivided")), `status does not find it, or not in the new home folder:\n${status}`);
  step("status      found it");

  const stopped = run("undivided stop", command, ["stop", ...at], { cwd: app, env });
  check(/Undivided stopped/.test(stopped), `stop did not end it:\n${stopped}`);
  check(await get(port, "/api/hello").then(() => false, () => true), "something still answers after the stop");
  port = null;
  step("stopped     and nothing answers there any more");
} catch (e) {
  failed = e;
}

// Whatever went wrong, nothing that was started stays.
if (port !== null) {
  try { run("undivided stop", command, ["stop", "--port", String(port)], { cwd: app, env }); } catch { /* it had not started, or cannot be stopped: the reason above is the one to read */ }
}
if (keep) step(`the folder is ${base}`);
else {
  try { fs.rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch (e) { process.stderr.write(`could not remove ${base}: ${e.message}\n`); }
}
if (failed) {
  process.stderr.write(`The package does not work: ${failed.message}\n`);
  process.exit(1);
}
