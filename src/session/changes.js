// What changed in a session's folder: the uncommitted changes of a git work tree, read with git
// and shown file by file. Reading only: nothing here writes to the folder, the index or the repository.
//
//   const changes = createChanges({ git?, execFile?, maxFiles?, maxDiffBytes?, timeMs?, isPrivate? })
//   changes.list(dir)          -> Promise<{ basis, files: [{ path, status, added, removed, from?, untracked?, binary?, partial? }], truncated }
//                                          | { basis, files: [], truncated: false, unavailable, reason }>
//   changes.diff(dir, relPath) -> Promise<{ path, diff, truncated, binary? } | { unavailable, reason }>   throws ChangePathRefused
//
// What is listed: the uncommitted changes against HEAD, staged and unstaged together (`git diff HEAD`, renames detected), plus the
// untracked files git does not ignore (`ls-files --others --exclude-standard`). With no commit yet, HEAD is the empty tree. `status` is
// "modified", "added", "deleted", "renamed" (with `from`) or "unmerged"; an untracked file is "added" with `untracked: true`. Paths are
// relative to `dir` (a session's folder may be inside the work tree: only what is in it is listed), in code-unit order. `binary` marks
// a file git calls binary (a NUL byte in the first 8000), with no counts. `basis` says in words what the list is compared with.
//
// `unavailable` (with a `reason`) says in words why there is no list: "no_git" (git cannot be run), "not_a_work_tree", "folder_gone",
// "too_slow" (the time bound), "git_refused" (git will not read the folder, e.g. another owner), "git_too_old" (the folder is a partial
// clone and git does not know `--no-lazy-fetch`, so it is older than 2.45: see "Older git" below), "repo_filters" (the folder's own git
// config names a `clean` or `process` filter program, so nothing else is run), "git_failed". It is an answer, not an error.
//
// A file's diff: `path` must be one the list names, plain (not absolute, no `..` segment, no NUL, at most 4096 characters), and must
// not lead out of `dir` once links are followed (realpath): ChangePathRefused { status: 400 | 403 | 404 } says which in words (403: one of Undivided's own files that hold a key, private-files.js). An untracked file's
// diff is its content as added lines (a hunk header and `+` lines; no `---` header); a symbolic link is never read, and is refused. A
// binary file gives `binary: true` and no content. The text is cut at `maxDiffBytes` on a line end and `truncated` says so.
//
// Bounds (the defaults; every one can be set when the module is made):
//   time           5 s for one answer in all (`timeMs`); each git call gets what is left, and is killed at that. A list is eight git calls at
//                  most (rev-parse twice, config three times, diff twice, ls-files), ten with an older git; a file's diff is those and one more
//   files          300 listed (`maxFiles`), counted after sorting; `truncated: true` when there were more
//   git output     4 MiB for any list call; more is cut at a whole entry and `truncated: true`
//   a file's diff  256 KiB (`maxDiffBytes`) of text, tracked or untracked
//   untracked      a new file's lines are counted from its first 64 KiB only (`partial: true` on the entry when it was longer), and at
//                  most 8 MiB are read for one list in all (beyond it, `added: 0, partial: true`)
//
// How git is run. Only through execFile (no shell), with fixed arguments and only these subcommands: `rev-parse`, `diff`, `ls-files`,
// and `config` (reads only, below). Never `status`, `fetch`, `add` or anything that writes.
// Every call has: --no-optional-locks, --no-pager, --no-lazy-fetch (but see "Older git"), --literal-pathspecs, -c core.fsmonitor=false,
// -c core.hooksPath=/dev/null, -c core.quotepath=false, -c color.ui=false; every `diff` also --no-ext-diff, --no-textconv, --no-color,
// --ignore-submodules=dirty and --submodule=short. The environment is the process's less every GIT_* variable (none can point git at
// another repository, config or pager), plus GIT_OPTIONAL_LOCKS=0, GIT_NO_LAZY_FETCH=1, GIT_ALLOW_PROTOCOL=<a random word>,
// GIT_TERMINAL_PROMPT=0 and LC_ALL=C. A file name goes after `--` and is never read as a pattern.
// What that keeps a repository from running:
// - an external diff (`diff.external`, `GIT_EXTERNAL_DIFF`), a text converter (`diff.<x>.textconv`), the fsmonitor program, hooks, the pager;
// - a lazy fetch from a promisor remote (it would run `core.sshCommand` and the like for an object the repository lacks): --no-lazy-fetch,
//   and for a git without that option what "Older git" says;
// - git inside a submodule (where the submodule's own config, filters and remotes would apply): --ignore-submodules=dirty, and
//   --submodule=short, without which a repository's `diff.submodule` has git read the submodule's commits (and fetch them) or run a
//   second `git diff` in it that obeys its `diff.external`. A submodule whose commit moved is still listed; one that is only dirty is not.
// - a `filter.<name>.clean` or `.process` driver. git runs one named by a `.gitattributes` for a plain `git diff` (and blocking it
//   would also drop LFS and line-ending handling), so it is not blocked but not allowed to be there: before any diff, one `config` read
//   (`git config --local --includes --name-only --get-regexp ^filter\.`, and the same with --worktree, with the same base arguments and
//   environment) lists the repository's own filter settings, and if any is a `clean` or `process` nothing else is run and the answer is
//   "repo_filters". Filters of the user's own (global or system) config are theirs and are left as they are.
// What it does not claim to stop: a driver the user's own global config defines and a repository's `.gitattributes` names; and a filter
// written into the folder's config in the moment between that read and the diff.
//
// Older git. `--no-lazy-fetch` came with git 2.45. Every answer begins by using it; a git that says it does not know the option has done
// nothing yet, and is then asked one thing without it, before anything else: `git config --includes --name-only --get-regexp` for any
// setting named `extensions.partialClone`, `remote.<name>.promisor` or `remote.<name>.partialclonefilter`. Reading config needs no object,
// so it fetches nothing. git fetches lazily only for a repository with one of those (the same three it looks for itself), and with no
// scope named the read is of all the config git itself would use there: the repository's, a working tree's own, included files (on any
// condition), and the user's. So:
// - one is set, to anything: the answer is "git_too_old" and nothing more is run;
// - none is: git cannot fetch, and the calls are made without the option. Promisor packs, or objects borrowed (`objects/info/alternates`)
//   from a partial clone, do not make git fetch without such a setting: an object that is missing is an error ("git_failed").
// Nothing is remembered from one answer to the next, so a folder that becomes a partial clone, or a git that is updated, is noticed.
// Should the config change between that read and a later call, git would start a fetch, and GIT_ALLOW_PROTOCOL stops that before it
// connects or runs anything (git may by then have written the remote's `partialclonefilter` to the config): it lists the only transports
// allowed, whatever the config says, and the one word in it is made up anew each time Undivided starts. (Not an empty value: git reads that as a transport with an empty name, which the url `::x` and an alias
// `remote-` turn into a program. Not `-c protocol.allow=never`: a repository's `protocol.<name>.allow` wins over it.)
// GIT_NO_LAZY_FETCH stops the fetch too, in the security updates of older versions (2.39.4, 2.43.4 and others), but not in all.
// These calls also have `-c core.fsmonitor=`: before git 2.36 `false` is there the name of a program, looked up and run.
// The oldest git this is tested with is 2.20, the first with `config --worktree`.
//
// Nothing here logs: no file name, no content, no git output leaves in an error message.
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { execFile as nodeExecFile } from "node:child_process";
import { PRIVATE_WORDS } from "./private-files.js";

export const BASIS =
  "Uncommitted changes in this folder, compared with the last commit (HEAD): edits that are staged and edits that are not, and new files that git does not ignore. " +
  "This can include your own edits, and it leaves out anything the session has already committed.";

const MAX_FILES = 300;
const MAX_DIFF_BYTES = 256 * 1024;
const TIME_MS = 5000;
const MAX_LIST_BYTES = 4 * 1024 * 1024;
const COUNT_BYTES = 64 * 1024; // how much of an untracked file is read to count its lines
const COUNT_BUDGET = 8 * 1024 * 1024; // how much of all of them, for one list
const BINARY_PROBE = 8000; // git's own rule: a NUL in the first 8000 bytes
const MAX_PATH = 4096;
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

const SAFE = ["--no-optional-locks", "--no-pager", "--no-lazy-fetch", "--literal-pathspecs", "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", "-c", "core.quotepath=false", "-c", "color.ui=false"];
const SAFE_OLDER = [...SAFE.filter((a) => a !== "--no-lazy-fetch"), "-c", "core.fsmonitor="]; // for a git without that option, and only as the header says
const DIFF_FLAGS = ["--no-ext-diff", "--no-textconv", "--no-color", "--ignore-submodules=dirty", "--submodule=short"];
const CAN_FETCH = "\\.(promisor|partialclonefilter|partialclone)$"; // the names of the settings that make a repository fetch what it lacks
const NO_TRANSPORT = randomUUID(); // a word no repository can name a transport after
const OWN_FILTER = /^filter\.[^]*\.(clean|process)$/i; // whatever the name between: git takes an empty one, and any character but a line end

/** A path asked for is not one this can show. `status` is the HTTP status that fits (400: not a plain path in the folder; 404: not changed). */
export class ChangePathRefused extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = "ChangePathRefused";
    this.status = status;
  }
}

const WORDS = {
  no_git: "Git is not installed or could not be run, so Undivided cannot list what changed in this folder. Everything else works. Install git from https://git-scm.com, then start Undivided again.",
  not_a_work_tree: "This folder is not a git work tree, so there is no list of changes to show.",
  folder_gone: "The session's folder is gone, so there is no list of changes to show.",
  too_slow: "Git took too long to answer, so the list of changes was cut off. Try again, or look in a terminal.",
  git_refused: "Git would not read this folder (it may belong to another user). Look in a terminal.",
  git_too_old: "This folder is set up as a partial clone, so git may fetch what is missing from a remote while it reads the changes. This git is older than 2.45, so Undivided cannot be sure to stop that and does not run it here. Look in a terminal, or update git.",
  repo_filters: "This folder's own git settings name a program to run on its files (a filter), so Undivided does not read its changes. Look in a terminal.",
  git_failed: "Git could not say what changed in this folder.",
};

/** The environment git is run in: the process's, less every GIT_* variable, with the ones that keep it quiet. */
function gitEnv() {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) if (!k.toUpperCase().startsWith("GIT_") && v !== undefined) env[k] = v;
  return { ...env, GIT_OPTIONAL_LOCKS: "0", GIT_NO_LAZY_FETCH: "1", GIT_ALLOW_PROTOCOL: NO_TRANSPORT, GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" };
}

/** A path relative to the folder that leads out of it: a `..` SEGMENT (a name that merely starts with dots does not), or an absolute one. */
const leadsOut = (rel) => rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel);

const byCodeUnits = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** Cuts text to at most `max` bytes on a line end (or at the byte bound if it has none); returns { text, cut }. */
function cutBytes(text, max) {
  if (Buffer.byteLength(text) <= max) return { text, cut: false };
  let buf = Buffer.from(text).subarray(0, max);
  const nl = buf.lastIndexOf(10);
  if (nl > 0) buf = buf.subarray(0, nl + 1);
  return { text: buf.toString("utf8").replace(/�+$/, ""), cut: true };
}

export function createChanges({ git = "git", execFile = nodeExecFile, maxFiles = MAX_FILES, maxDiffBytes = MAX_DIFF_BYTES, timeMs = TIME_MS, isPrivate = () => false } = {}) {
  /**
   * One git call: { ok, stdout, overflow } or { fail: reason }. `maxBuffer` bounds the output; more than that is `overflow` with what
   * was read. A time out, a missing git, or a git that refuses is a `fail` with the reason that says so.
   *
   * `look` is the one answer this call is for: { deadline, older }. `older` is set once git has said it does not know --no-lazy-fetch AND
   * the folder's config has nothing that makes git fetch (see the header); only then is git run without the option.
   */
  async function run(dir, args, look, maxBuffer = MAX_LIST_BYTES, opts = {}) {
    if (!look.older) {
      const out = await call(dir, [...SAFE, ...args], look.deadline, maxBuffer, opts);
      if (out.fail !== "no_such_option") return out;
      const can = await call(dir, [...SAFE_OLDER, "config", "--includes", "--name-only", "--get-regexp", CAN_FETCH], look.deadline, 64 * 1024, { emptyIsExit1: true });
      if (can.fail) return can;
      if (can.overflow || can.stdout !== "") return { fail: "git_too_old" };
      look.older = true;
    }
    return call(dir, [...SAFE_OLDER, ...args], look.deadline, maxBuffer, opts);
  }

  function call(dir, args, deadline, maxBuffer, { emptyIsExit1 = false } = {}) {
    return new Promise((resolve) => {
      const left = deadline - Date.now();
      if (left <= 0) return resolve({ fail: "too_slow" });
      try {
        execFile(git, args, { cwd: dir, timeout: Math.max(1, left), maxBuffer, windowsHide: true, encoding: "utf8", env: gitEnv() }, (err, stdout, stderr) => {
          if (!err) return resolve({ ok: true, stdout: String(stdout ?? "") });
          if (err.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") return resolve({ ok: true, overflow: true, stdout: String(err.stdout ?? stdout ?? "") });
          if (err.killed || err.signal === "SIGTERM") return resolve({ fail: "too_slow" });
          if (err.code === "ENOENT" || err.code === "EACCES") return resolve({ fail: "no_git" });
          if (emptyIsExit1 && err.code === 1) return resolve({ ok: true, stdout: String(stdout ?? "") }); // `git config` with nothing that matches
          const said = String(stderr ?? "");
          if (/unknown option: --no-lazy-fetch/i.test(said)) return resolve({ fail: "no_such_option" });
          if (/not a git repository/i.test(said)) return resolve({ fail: "not_a_work_tree", code: err.code });
          if (/dubious ownership|safe\.directory/i.test(said)) return resolve({ fail: "git_refused" });
          resolve({ fail: "git_failed", code: err.code });
        });
      } catch {
        resolve({ fail: "no_git" });
      }
    });
  }

  const unavailable = (reason) => ({ basis: BASIS, files: [], truncated: false, unavailable: WORDS[reason] ?? WORDS.git_failed, reason });

  /** Whole NUL-terminated tokens of git's output (the last, if the output was cut, is dropped). */
  const tokens = (out) => {
    const parts = out.stdout.split("\0");
    parts.pop(); // after the last NUL: empty when whole, a cut token when not
    return parts;
  };

  /** The folder and the base to compare with, or { fail }. */
  async function prepare(dir, look) {
    let root;
    try {
      root = await fs.promises.realpath(dir);
      if (!(await fs.promises.stat(root)).isDirectory()) return { fail: "folder_gone" };
    } catch {
      return { fail: "folder_gone" };
    }
    const inside = await run(root, ["rev-parse", "--is-inside-work-tree"], look, 4096);
    if (inside.fail) return inside;
    if (inside.stdout.trim() !== "true") return { fail: "not_a_work_tree" };
    const head = await run(root, ["rev-parse", "--verify", "--quiet", "HEAD"], look, 4096);
    if (head.fail === "too_slow" || head.fail === "no_git" || head.fail === "git_too_old") return head;
    // The repository's own config must not name a program git would run on the files (see the header).
    // A per-worktree config exists only with the worktreeConfig extension; without it `--worktree` is `--local` again in a
    // repository with one working tree and an error (128) in one with several, so it is asked for only when the extension is on.
    const ext = await run(root, ["config", "--local", "--type=bool", "--get", "extensions.worktreeConfig"], look, 4096, { emptyIsExit1: true });
    if (ext.fail) return ext;
    // git's own reading of the value (`--type=bool`: "true" or "false"), so Undivided never disagrees with git about whether the file is read.
    const scopes = ext.stdout.trim() === "false" || ext.stdout.trim() === "" ? ["--local"] : ["--local", "--worktree"];
    for (const scope of scopes) {
      const cfg = await run(root, ["config", scope, "--includes", "--name-only", "--get-regexp", "^filter\\."], look, 64 * 1024, { emptyIsExit1: true });
      if (cfg.fail) return cfg;
      if (cfg.overflow || cfg.stdout.split("\n").some((name) => OWN_FILTER.test(name))) return { fail: "repo_filters" };
    }
    return { root, base: head.ok ? "HEAD" : EMPTY_TREE };
  }

  /** The tracked changes: [{ path, status, added, removed, from?, binary? }], and whether git's output was cut. */
  async function tracked(root, base, look) {
    const common = ["diff", base, "-M", ...DIFF_FLAGS, "--relative", "-z"];
    const names = await run(root, [...common, "--name-status"], look);
    if (names.fail) return names;
    const nums = await run(root, [...common, "--numstat"], look);
    if (nums.fail) return nums;
    const counts = new Map(); // path (the new one, for a rename) -> { added, removed, binary }
    const n = tokens(nums);
    for (let i = 0; i < n.length; i++) {
      // `added TAB removed TAB path` (-z: the path as it is, tabs and all, up to the NUL); a rename has an empty path here, then two more tokens.
      const m = /^([^\t]*)\t([^\t]*)\t([\s\S]*)$/.exec(n[i]);
      if (!m) continue;
      const [, a, r, p] = m;
      let file = p;
      if (p === "") {
        file = n[i + 2];
        i += 2;
      }
      if (file === undefined) break;
      counts.set(file, a === "-" || r === "-" ? { added: 0, removed: 0, binary: true } : { added: Number(a) || 0, removed: Number(r) || 0 });
    }
    const files = [];
    const t = tokens(names);
    for (let i = 0; i < t.length; i++) {
      const code = t[i][0];
      let from;
      let file = t[++i];
      if (code === "R" || code === "C") {
        from = file;
        file = t[++i];
      }
      if (file === undefined) break;
      const status = code === "A" || code === "C" ? "added" : code === "D" ? "deleted" : code === "R" ? "renamed" : code === "U" ? "unmerged" : "modified";
      const c = counts.get(file) ?? { added: 0, removed: 0 };
      files.push({ path: file, status, ...(from !== undefined ? { from } : {}), added: c.added, removed: c.removed, ...(c.binary ? { binary: true } : {}) });
    }
    return { files, overflow: Boolean(names.overflow || nums.overflow) };
  }

  /** The untracked, not ignored files' names, and whether the list was cut. */
  async function untracked(root, look) {
    const out = await run(root, ["ls-files", "--others", "--exclude-standard", "-z"], look);
    if (out.fail) return out;
    return { names: tokens(out), overflow: Boolean(out.overflow) };
  }

  /** Reads at most `max` bytes of a regular file, never through a link: { bytes, size } or null. */
  async function readBounded(root, rel, max) {
    const file = path.join(root, rel);
    let handle;
    try {
      const st = await fs.promises.lstat(file);
      if (!st.isFile()) return null; // a link, a folder, a device: never read
      const real = await fs.promises.realpath(file);
      const inside = path.relative(root, real);
      if (!inside || leadsOut(inside)) return null;
      handle = await fs.promises.open(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
      const buf = Buffer.alloc(Math.min(max, st.size));
      const { bytesRead } = await handle.read(buf, 0, buf.length, 0);
      return { bytes: buf.subarray(0, bytesRead), size: st.size };
    } catch {
      return null;
    } finally {
      await handle?.close().catch(() => {});
    }
  }

  const isBinary = (bytes) => bytes.subarray(0, BINARY_PROBE).includes(0);
  const linesOf = (text) => (text === "" ? 0 : text.split("\n").length - (text.endsWith("\n") ? 1 : 0));

  /** The list, with the untracked files' lines counted (within the bounds above). */
  async function build(dir, look) {
    const ready = await prepare(dir, look);
    if (ready.fail) return { fail: ready.fail };
    const { root, base } = ready;
    const t = await tracked(root, base, look);
    if (t.fail) return { fail: t.fail };
    const u = await untracked(root, look);
    if (u.fail) return { fail: u.fail };

    const seen = new Set(t.files.map((f) => f.path));
    const all = [...t.files, ...u.names.filter((n) => !seen.has(n)).map((n) => ({ path: n, status: "added", added: 0, removed: 0, untracked: true }))];
    all.sort((a, b) => byCodeUnits(a.path, b.path));
    const files = all.slice(0, maxFiles);
    let truncated = all.length > files.length || t.overflow || u.overflow;
    let budget = COUNT_BUDGET;
    for (const f of files) {
      if (!f.untracked) continue;
      if (budget <= 0 || Date.now() >= look.deadline) {
        f.partial = true;
        continue;
      }
      const got = await readBounded(root, f.path, Math.min(COUNT_BYTES, budget));
      if (!got) continue; // a link or something that is not a file: no lines
      budget -= got.bytes.length;
      if (isBinary(got.bytes)) {
        f.binary = true;
        continue;
      }
      const text = got.bytes.toString("utf8");
      f.added = got.size > got.bytes.length ? text.split("\n").length - 1 : linesOf(text);
      if (got.size > got.bytes.length) f.partial = true;
    }
    return { root, base, files, truncated };
  }

  return {
    async list(dir) {
      const look = { deadline: Date.now() + timeMs, older: false };
      const built = await build(dir, look);
      if (built.fail) return unavailable(built.fail);
      return { basis: BASIS, files: built.files, truncated: built.truncated };
    },

    async diff(dir, relPath) {
      if (typeof relPath !== "string" || !relPath) throw new ChangePathRefused("path must be the name of a changed file, as the list gives it");
      if (relPath.length > MAX_PATH || relPath.includes("\0")) throw new ChangePathRefused("that is not a file name");
      if (relPath.startsWith("/") || relPath.startsWith("\\") || path.isAbsolute(relPath) || /^[A-Za-z]:/.test(relPath)) throw new ChangePathRefused("path must be relative to the session's folder");
      if (relPath.split(/[\\/]/).includes("..")) throw new ChangePathRefused("path must not leave the session's folder (no .. segment)");

      const look = { deadline: Date.now() + timeMs, older: false };
      const built = await build(dir, look);
      if (built.fail) return { unavailable: WORDS[built.fail] ?? WORDS.git_failed, reason: built.fail };
      const { root, base } = built;
      const entry = built.files.find((f) => f.path === relPath);
      if (!entry) throw new ChangePathRefused("that file is not in the list of changes (it may have changed since: look at the list again)", 404);

      // Inside the folder once links are followed: the file itself, or for a deleted one its folder.
      const full = path.join(root, relPath);
      // Its content now, or in git from before it was removed or renamed: neither is shown.
      const st = await fs.promises.stat(full).catch(() => null);
      if (isPrivate(full, st) || (entry.from && isPrivate(path.join(root, entry.from)))) throw new ChangePathRefused(PRIVATE_WORDS, 403);
      let real = null;
      try {
        real = await fs.promises.realpath(full);
      } catch (e) {
        if (entry.status !== "deleted" && !entry.from && e?.code !== "ENOENT") throw new ChangePathRefused("that file cannot be read", 400);
        try {
          real = path.join(await fs.promises.realpath(path.dirname(full)), path.basename(full));
        } catch {
          real = null; // the folder is gone too: git has the content
        }
      }
      if (real) {
        const inside = path.relative(root, real);
        if (leadsOut(inside)) throw new ChangePathRefused("that file is a link that leads out of the session's folder, so Undivided does not read it", 400);
      }

      if (entry.binary) return { path: relPath, diff: "", truncated: false, binary: true };

      if (entry.untracked) {
        const got = await readBounded(root, relPath, maxDiffBytes + 1);
        if (!got) throw new ChangePathRefused("that file is a link or not a regular file, so Undivided does not read it", 400);
        if (isBinary(got.bytes)) return { path: relPath, diff: "", truncated: false, binary: true };
        const over = got.size > got.bytes.length; // the file is longer than what was read
        let text = got.bytes.toString("utf8");
        if (over) text = text.slice(0, text.lastIndexOf("\n") + 1); // the last line may be cut in half
        const rawLines = text === "" ? [] : text.replace(/\n$/, "").split("\n");
        const lines = [];
        let size = 48; // the hunk header
        let cut = over;
        for (const l of rawLines) {
          const add = Buffer.byteLength(l) + 2;
          if (size + add > maxDiffBytes) {
            cut = true;
            break;
          }
          size += add;
          lines.push(`+${l}`);
        }
        const count = lines.length;
        if (!cut && count && !text.endsWith("\n")) lines.push("\\ No newline at end of file");
        const diff = count ? `@@ -0,0 +1,${count} @@\n${lines.join("\n")}\n` : "";
        return { path: relPath, diff, truncated: cut };
      }

      // A rename is shown from both names, or git would call the new one a new file.
      const specs = entry.from ? [entry.from, relPath] : [relPath];
      const out = await run(root, ["diff", base, "-M", ...DIFF_FLAGS, "--relative", "--", ...specs], look, maxDiffBytes + 1024);
      if (out.fail) return { unavailable: WORDS[out.fail] ?? WORDS.git_failed, reason: out.fail };
      const { text, cut } = cutBytes(out.stdout, maxDiffBytes);
      return { path: relPath, diff: text, truncated: cut || Boolean(out.overflow) };
    },
  };
}
