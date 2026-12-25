// The npm package: what `npm pack` would put in it, and that this is enough to run.
//
//   P1  it holds what runs, the licences and the documents for the person who uses it, and nothing else
//   P2  every module the command can load is in it, and every package it names is a dependency
//   P3  the server runs from those files alone, and every file the page asks for is there
//   P4  package.json says what npm needs to know
//   P5  a document in it links to nothing that is not in it, unless by a whole address
//
// `npm pack --dry-run` lists the files and writes no tarball. Nothing is installed or sent. The real tarball, installed and run, is `npm run try-package`.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { builtinModules } from "node:module";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { tempRoot } from "./helpers.js";
import { linksOf } from "./doc-links.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PKG = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));

/** What npm would pack: [{ path, size }], with forward slashes (asked once). npm's cache is a temp folder, so the person's own is not touched. */
let listed = null;
function packList(t) {
  if (listed) return listed;
  const args = ["pack", "--dry-run", "--json", "--ignore-scripts"];
  const options = { cwd: ROOT, encoding: "utf8", windowsHide: true, env: { ...process.env, npm_config_cache: tempRoot(t), npm_config_loglevel: "error" } };
  // Under `npm test` npm says where it is; otherwise it is on the PATH, and on Windows that is a .cmd file, which needs a shell.
  const own = process.env.npm_execpath;
  const r = own && /\.c?js$/.test(own) ? spawnSync(process.execPath, [own, ...args], options)
    : process.platform === "win32" ? spawnSync(["npm", ...args].join(" "), { ...options, shell: true })
      : spawnSync("npm", args, options);
  assert.equal(r.status, 0, `npm pack ran: ${r.error?.message ?? ""}${r.stdout ?? ""}${r.stderr ?? ""}`);
  const [{ files }] = JSON.parse(r.stdout);
  return (listed = files.map((f) => ({ path: f.path.replaceAll("\\", "/"), size: f.size })));
}

const strip = (src) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
/** The modules a script names: in an import or export, in import("..."), or as a "./x.js" text (an import() that chooses between two). */
const named = (src) => [...strip(src).matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)["']([\w@.:/-]+)["']|["'](\.{1,2}\/[\w./-]+\.js)["']/g)].map((m) => m[1] ?? m[2]);

/** One GET: { status, body, type }. */
const get = (port, urlPath) => new Promise((resolve, reject) => {
  http.get({ host: "127.0.0.1", port, path: urlPath }, (res) => {
    let body = "";
    res.setEncoding("utf8").on("data", (d) => (body += d)).on("end", () => resolve({ status: res.statusCode, body, type: res.headers["content-type"] ?? "" }));
  }).on("error", reject);
});

test("the package holds what runs, the licences and the documents, and nothing else", (t) => {
  const files = packList(t);
  const names = files.map((f) => f.path);
  const allowed = [/^(package\.json|LICENSE|(README|SECURITY|CHANGELOG)\.md|undivided\.js|docs\/(guide|mindful-development|references)\.md)$/, /^src\/[\w/-]+\.js$/, /^web\/[\w/-]+\.(js|css|html)$/, /^web\/mindfulness\/fonts\/[\w-]+\.(ttf|woff2|txt)$/];
  assert.deepEqual(names.filter((n) => !allowed.some((re) => re.test(n))), [], "nothing that is not known to belong there");
  // Said once more by name, so that widening the list above does not let these in unseen.
  for (const re of [/(^|\/)tests?\//, /\.test\.js$/, /fixtures/, /\.(png|jpe?g|gif|mp4|tgz|log|jsonl)$/, /^docs\/(plans|assets)\//, /^tools\//, /(^|\/)\./, /CLAUDE\.md$/, /auth\.json$/]) {
    assert.deepEqual(names.filter((n) => re.test(n)), [], `nothing that matches ${re}`);
  }
  for (const n of ["package.json", "LICENSE", "README.md", "SECURITY.md", "CHANGELOG.md", "docs/guide.md", "docs/mindful-development.md", "docs/references.md", "undivided.js"]) assert.ok(names.includes(n), `${n} is in it`);
  const fonts = names.filter((n) => /\.(ttf|woff2)$/.test(n));
  assert.ok(fonts.length > 0, "the fonts are in it");
  for (const f of fonts) {
    const licence = f.replace(/[^/]+$/, (base) => `${base.split("-")[0]}-OFL.txt`);
    assert.ok(names.includes(licence), `${f} comes with its licence, ${licence}`);
  }
  const total = files.reduce((sum, f) => sum + f.size, 0);
  assert.ok(total < 3 * 1024 * 1024, `it stays small: ${total} bytes`);
});

test("every module the command can load is in the package, and every package it names is a dependency", (t) => {
  const names = new Set(packList(t).map((f) => f.path));
  const seen = new Set();
  const queue = ["undivided.js"];
  while (queue.length) {
    const file = queue.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    assert.ok(names.has(file), `${file} is loaded, and is in the package`);
    for (const spec of named(fs.readFileSync(path.join(ROOT, file), "utf8"))) {
      if (spec.startsWith(".")) queue.push(path.posix.join(path.posix.dirname(file), spec));
      else if (!spec.startsWith("node:") && !builtinModules.includes(spec)) {
        const name = spec.split("/").slice(0, spec.startsWith("@") ? 2 : 1).join("/");
        assert.ok(PKG.dependencies[name], `${file} loads ${name}, which is a dependency`);
      }
    }
  }
  for (const f of ["src/adapter/claude.js", "src/adapter/fake.js", "src/session/server.js"]) assert.ok(seen.has(f), `the walk reached ${f}`);
});

test("the server runs from the packed files alone, and every file the page asks for is there", async (t) => {
  const names = packList(t).map((f) => f.path);
  const dir = tempRoot(t);
  for (const n of names) {
    fs.mkdirSync(path.dirname(path.join(dir, n)), { recursive: true });
    fs.copyFileSync(path.join(ROOT, n), path.join(dir, n));
  }
  const load = (file) => import(pathToFileURL(path.join(dir, file)).href);
  const { startSessionServer } = await load("src/session/server.js");
  const { createAdapter } = await load("src/adapter/fake.js");
  const srv = await startSessionServer({ adapter: createAdapter({ delayMs: 1 }), port: 0, host: "127.0.0.1" });
  t.after(() => srv.close());

  assert.deepEqual(JSON.parse((await get(srv.port, "/api/hello")).body), { undivided: true, version: PKG.version }, "it knows its version");
  const seen = new Map(); // path -> content type
  const queue = ["/"];
  while (queue.length) {
    const at = queue.pop();
    if (seen.has(at)) continue;
    const r = await get(srv.port, at);
    assert.equal(r.status, 200, `the page asks for ${at}`);
    seen.set(at, r.type);
    const go = (ref) => queue.push(new URL(ref, `http://x${at}`).pathname);
    if (r.type.startsWith("text/html")) for (const m of r.body.matchAll(/(?:src|href)="(?!data:)([^"#]+)"/g)) go(m[1]);
    else if (r.type.startsWith("text/javascript")) {
      named(r.body).forEach(go);
      // The fonts are named on their own, and their folder beside them (web/mindfulness/face-early.js).
      for (const m of strip(r.body).matchAll(/["']([\w-]+\.(?:ttf|woff2))["']/g)) go(`/web/mindfulness/fonts/${m[1]}`);
    } else if (r.type.startsWith("text/css")) for (const m of r.body.matchAll(/url\(\s*["']?([^"')#][^"')]*)["']?\s*\)/g)) if (!m[1].startsWith("data:")) go(m[1]);
  }
  for (const f of ["/web/mindfulness/main.js", "/web/mindfulness/view.js", "/web/store.js", "/src/session/state.js"]) assert.ok(seen.has(f), `the walk reached ${f}`);
  const fonts = names.filter((n) => /\.(ttf|woff2)$/.test(n)).map((n) => `/${n}`);
  assert.deepEqual([...seen.keys()].filter((p) => /\.(ttf|woff2)$/.test(p)).sort(), fonts.sort(), "the fonts the page uses are the ones that ship");
});

test("the links in the packaged documents work in an installed copy", (t) => {
  const names = packList(t).map((f) => f.path);
  const there = (file) => names.includes(file) || names.some((n) => n.startsWith(`${file.replace(/\/$/, "")}/`));
  const documents = names.filter((n) => n.endsWith(".md"));
  // A picture is left out: npm's page and GitHub show it from the repository, and docs.test.js sees that it is there.
  const lost = documents.flatMap((from) => linksOf(from, fs.readFileSync(path.join(ROOT, from), "utf8")).filter((l) => !l.picture && !there(l.file)).map((l) => `${from}: ${l.href}`));
  assert.deepEqual(lost, [], "each is in the package, or is linked by its address on GitHub");
});

test("package.json says what npm needs to know", () => {
  assert.equal(PKG.name, "undivided");
  assert.ok(!PKG.private, "npm refuses to publish a private package");
  assert.equal(PKG.license, "Apache-2.0");
  assert.match(fs.readFileSync(path.join(ROOT, "LICENSE"), "utf8"), new RegExp(`Copyright \\d{4} ${PKG.author}`), "the author is who the licence names");
  assert.match(PKG.repository.url, /^git\+https:\/\/github\.com\/[\w-]+\/[\w-]+\.git$/, "npm turns the readme's links into links to this repository");
  assert.equal(PKG.engines.node, ">=20");
  assert.deepEqual(Object.keys(PKG.dependencies), ["@anthropic-ai/claude-agent-sdk"], "one dependency");
  assert.match(PKG.dependencies["@anthropic-ai/claude-agent-sdk"], /^\d+\.\d+\.\d+$/, "at one exact version");
  for (const [name, command] of Object.entries(PKG.scripts)) assert.doesNotMatch(command, /[*$'"\\]/, `npm run ${name} means the same in every shell`);
  const lock = JSON.parse(fs.readFileSync(path.join(ROOT, "package-lock.json"), "utf8"));
  assert.equal(lock.version, PKG.version);
  assert.deepEqual(lock.packages[""].dependencies, PKG.dependencies, "the lock file is of this package.json");
});
