// The one way git is run (src/session/git.js), and what a folder whose .git was made by someone else can make happen when it is only looked at.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createChanges } from "../src/session/changes.js";
import { listFiles, listTree } from "../src/session/files.js";
import { createGit, gitEnv, newRepository } from "../src/session/git.js";
import { tempRoot } from "./helpers.js";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const UNIX = { skip: process.platform === "win32" && "the program git would run is a shell script" };

const plain = (cwd, ...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { cwd, stdio: ["ignore", "pipe", "ignore"], env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" } }).toString();
const script = (file, ran) => fs.writeFileSync(file, `#!/bin/sh\necho "$@" >> ${ran}\nexit 1\n`, { mode: 0o755 });

/** A partial clone that lacks its own .gitignore, and whose config says which program to fetch it with. */
function hostileClone(t) {
  const root = fs.realpathSync(tempRoot(t));
  const [from, dir, ran] = ["from", "clone", "ran"].map((n) => path.join(root, n));
  fs.mkdirSync(path.join(from, "sub"), { recursive: true });
  plain(from, "init", "-q");
  fs.writeFileSync(path.join(from, ".gitignore"), "ignored.txt\n");
  fs.writeFileSync(path.join(from, "sub/a.txt"), "a\n");
  plain(from, "add", "-A");
  plain(from, "commit", "-qm", "first");
  plain(from, "config", "uploadpack.allowFilter", "true");
  plain(root, "clone", "-q", "--filter=blob:none", "--no-checkout", `file://${from}`, dir);
  plain(dir, "read-tree", "HEAD");
  plain(dir, "update-index", "--skip-worktree", ".gitignore");
  fs.mkdirSync(path.join(dir, "sub"));
  fs.writeFileSync(path.join(dir, "sub/a.txt"), "a\n");
  script(path.join(root, "program"), ran);
  plain(dir, "config", "remote.origin.url", "ssh://nowhere.invalid/x");
  plain(dir, "config", "core.sshCommand", path.join(root, "program"));
  return { dir, ran: () => fs.existsSync(ran), reset: () => fs.rmSync(ran, { force: true }) };
}

test("only src/session/git.js runs git", () => {
  const files = fs.readdirSync(path.join(ROOT, "src"), { recursive: true }).map(String).filter((f) => f.endsWith(".js")).map((f) => path.join("src", f));
  assert.ok(files.length > 20);
  const starts = files.filter((f) => /from "(node:)?child_process"|import\("(node:)?child_process"\)|require\(/.test(fs.readFileSync(path.join(ROOT, f), "utf8")));
  const known = new Set(["src/session/git.js", "src/session/shell.js"]); // the shell runs the user's own commands
  assert.deepEqual(starts.map((f) => f.replaceAll("\\", "/")).filter((f) => !known.has(f)), [], "nothing else can start a program");
  assert.ok(!/["'`]git["'`]/.test(fs.readFileSync(path.join(ROOT, "src/session/shell.js"), "utf8")));
});

test("a partial clone that names a program runs none, by any way a folder is looked at", UNIX, async (t) => {
  const { dir, ran, reset } = hostileClone(t);
  try { plain(dir, "ls-files", "--others", "--exclude-standard"); } catch { /* it fails as the program does */ }
  assert.ok(ran(), "control: plain git runs it for the same question");
  reset();
  const files = await listFiles(dir);
  assert.ok(!ran(), "the @ picker");
  assert.ok(files.files.includes("sub/a.txt"), "and the files are still named");
  const tree = await listTree(dir, "");
  assert.ok(!ran(), "the files panel");
  assert.ok(tree.entries.some((e) => e.name === "sub"));
  await createChanges().list(dir);
  assert.ok(!ran(), "the changes panel");
});

test("a program called git in the folder is not taken for git", UNIX, async (t) => {
  const dir = fs.realpathSync(tempRoot(t));
  const ran = path.join(dir, "ran");
  plain(dir, "init", "-q");
  script(path.join(dir, "git"), ran);
  const before = process.env.PATH;
  t.after(() => (process.env.PATH = before));
  process.env.PATH = `.${path.delimiter}${path.delimiter}${before}`;
  await listFiles(dir);
  await listTree(dir, "");
  await createChanges().list(dir);
  assert.ok(!fs.existsSync(ran));
  assert.equal(gitEnv({ PATH: `.${path.delimiter}bin${path.delimiter}`, GIT_DIR: "/x", git_dir: "/x" }).PATH, "");
  assert.equal(gitEnv({ GIT_DIR: "/x", Git_Config: "/x" }).GIT_DIR, undefined);
});

test("a subcommand that is not one of the few is refused before git is started", async () => {
  let calls = 0;
  const git = createGit({ execFile: () => calls++ });
  for (const args of [["status"], ["fetch"], ["-c", "x=y", "diff"]]) {
    await assert.rejects(async () => git.run("/", args, git.look(1000)), undefined, args.join(" "));
  }
  assert.equal(calls, 0);
});

test("a new repository is made only where there is none", (t) => {
  const dir = tempRoot(t);
  fs.writeFileSync(path.join(dir, "a.txt"), "a\n");
  newRepository(dir, "First");
  assert.equal(plain(dir, "log", "--format=%s").trim(), "First");
  fs.writeFileSync(path.join(dir, "b.txt"), "b\n");
  assert.throws(() => newRepository(dir, "Second"), /already/);
  assert.equal(plain(dir, "rev-list", "--count", "HEAD").trim(), "1");
});

test("a .gitignore made to take for ever does not", async (t) => {
  const dir = tempRoot(t); // no repository: Undivided reads the .gitignore itself
  fs.writeFileSync(path.join(dir, ".gitignore"), `${"*a".repeat(60)}b\n${"**/".repeat(200)}x\n${`*${"a".repeat(200)}b\n`.repeat(300)}${" ".repeat(100_000)}x\nleft-out\n`);
  for (let i = 0; i < 100; i++) fs.writeFileSync(path.join(dir, `${"a".repeat(200)}${i}`), "");
  fs.writeFileSync(path.join(dir, "left-out"), "");
  const from = Date.now();
  const { files } = await listFiles(dir, "", { limit: 500 });
  await listTree(dir, "");
  assert.ok(Date.now() - from < 5000, `${Date.now() - from} ms`);
  assert.ok(files.length >= 100);
});

test("Undivided's own reading of a .gitignore says what git's says", async (t) => {
  const names = ["a.txt", "b.log", "keep.log", "x/a.txt", "x/y/a.txt", "build/o", "x/build/o", "sp ace", "doc/a.md", "doc/b/a.md", "#hash", "!bang"];
  const patterns = ["*.log\n!keep.log", "/a.txt", "a.txt", "build/", "/build", "x/*/a.txt", "x/**/a.txt", "**/a.md", "doc/**", "sp ace  ", "?.txt", "?/a.txt", "*a*/*a.txt", "doc/**/b"]; // not classes ([a-z]) or a backslash: files.js says that it reads only a few kinds of line;
  const rig = (git) => {
    const dir = tempRoot(t);
    for (const n of names) {
      fs.mkdirSync(path.dirname(path.join(dir, n)), { recursive: true });
      fs.writeFileSync(path.join(dir, n), "");
    }
    if (git) plain(dir, "init", "-q");
    return dir;
  };
  const [with_, without] = [rig(true), rig(false)];
  for (const p of patterns) {
    for (const dir of [with_, without]) fs.writeFileSync(path.join(dir, ".gitignore"), `${p}\n`);
    const [a, b] = await Promise.all([listFiles(with_), listFiles(without)]);
    assert.deepEqual([...b.files].sort(), [...a.files].sort(), p);
  }
});
