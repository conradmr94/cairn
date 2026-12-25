// The one way Undivided runs git. Every git call of the server goes through here (changes.js, files.js; test/git.test.js holds the source to
// it), because a folder someone chose can arrive with a .git of its author's making, and git obeys what that says.
//
//   const git = createGit({ git?, execFile? });
//   const look = git.look(timeMs)                 one answer: { deadline, older }. Give the same one to every call the answer takes.
//   git.run(dir, args, look, maxBuffer?, { emptyIsExit1? }?) -> Promise<{ ok, stdout, overflow? } | { fail: reason, code? }>
//        reasons: "no_git", "not_a_work_tree", "too_slow", "git_refused", "git_too_old", "git_failed"
//   newRepository(dir, message)   makes a repository of a folder of Undivided's own (the demo's projects) and commits what is in it: the one
//        thing here that writes, with the same environment. Refused where there is a .git. Throws when there is no git, or it does not do it.
//
// How git is run. Only through execFile (no shell), with fixed arguments and only these subcommands: `rev-parse`, `diff`, `ls-files`,
// and `config` (reads only). Never `status`, `fetch`, `add` or anything that writes: another one is refused here (ONLY).
// Every call has: --no-optional-locks, --no-pager, --no-lazy-fetch (but see "Older git"), --literal-pathspecs, -c core.fsmonitor=false,
// -c core.hooksPath=/dev/null, -c core.quotepath=false, -c color.ui=false. The environment is the process's less every GIT_* variable (none
// can point git at another repository, config or pager), plus GIT_OPTIONAL_LOCKS=0, GIT_NO_LAZY_FETCH=1, GIT_ALLOW_PROTOCOL=<a random word>,
// GIT_TERMINAL_PROMPT=0 and LC_ALL=C. A file name goes after `--` and is never read as a pattern.
// git is the one on the PATH, less the entries that are not whole paths: git is started in the folder, so "." or an empty entry (and on
// Windows the folder itself, which is looked in first) would find a program called git that came with the folder.
// What that keeps a repository from running:
// - the fsmonitor program, hooks, the pager;
// - a lazy fetch from a promisor remote (it would run `core.sshCommand` and the like for an object the repository lacks, such as the
//   .gitignore that `ls-files --exclude-standard` reads): --no-lazy-fetch, and for a git without that option what "Older git" says.
// What only a `diff` can run (an external diff, a text converter, a filter, git inside a submodule) is kept from it in changes.js.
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
import { execFile as nodeExecFile, execFileSync } from "node:child_process";

const MAX_BUFFER = 4 * 1024 * 1024;
const ONLY = new Set(["rev-parse", "diff", "ls-files", "config"]);
const SAFE = ["--no-optional-locks", "--no-pager", "--no-lazy-fetch", "--literal-pathspecs", "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", "-c", "core.quotepath=false", "-c", "color.ui=false"];
const SAFE_OLDER = [...SAFE.filter((a) => a !== "--no-lazy-fetch"), "-c", "core.fsmonitor="]; // for a git without that option, and only as the header says
const CAN_FETCH = "\\.(promisor|partialclonefilter|partialclone)$"; // the names of the settings that make a repository fetch what it lacks
const NO_TRANSPORT = randomUUID(); // a word no repository can name a transport after

/** The environment git is run in: the process's, less every GIT_* variable and every PATH entry that is not a whole path, with the ones that keep it quiet. */
export function gitEnv(from = process.env) {
  const env = {};
  for (const [k, v] of Object.entries(from)) {
    if (v === undefined || k.toUpperCase().startsWith("GIT_")) continue;
    env[k] = k.toUpperCase() === "PATH" ? v.split(path.delimiter).filter((p) => path.isAbsolute(p)).join(path.delimiter) : v;
  }
  return { ...env, GIT_OPTIONAL_LOCKS: "0", GIT_NO_LAZY_FETCH: "1", GIT_ALLOW_PROTOCOL: NO_TRANSPORT, GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" };
}

/** On Windows the folder a program is started in is searched before the PATH, so git is named by its whole path there; "" when it is on none. */
function onWindows(name, env) {
  const PATH = Object.entries(env).find(([k]) => k.toUpperCase() === "PATH")?.[1] ?? "";
  return PATH.split(path.delimiter).map((dir) => path.join(dir, `${name}.exe`)).find((file) => fs.existsSync(file)) ?? "";
}

const program = (git, env) => (process.platform === "win32" && !path.isAbsolute(git) ? onWindows(git, env) : git);

export function newRepository(dir, message) {
  if (fs.existsSync(path.join(dir, ".git"))) throw new Error("there is a repository already");
  const env = gitEnv();
  const file = program("git", env);
  if (!file) throw new Error("git is not there");
  const own = ["-c", "user.name=undivided", "-c", "user.email=undivided@localhost", "-c", "commit.gpgsign=false"];
  // --force: what the person's own git leaves out everywhere is in it too, or a change to it would not show.
  for (const args of [["init", "-q", "--template="], ["add", "--force", "."], ["commit", "-q", "-m", message]]) execFileSync(file, [...SAFE_OLDER, ...own, ...args], { cwd: dir, stdio: "ignore", windowsHide: true, timeout: 10_000, env });
}

export function createGit({ git = "git", execFile = nodeExecFile } = {}) {
  const look = (timeMs) => ({ deadline: Date.now() + timeMs, older: false });

  /**
   * One git call: { ok, stdout, overflow } or { fail: reason }. `maxBuffer` bounds the output; more than that is `overflow` with what
   * was read. A time out, a missing git, or a git that refuses is a `fail` with the reason that says so. `emptyIsExit1`: git's exit code 1
   * means that nothing matched.
   *
   * `asked` is the one answer this call is for (look()). Its `older` is set once git has said it does not know --no-lazy-fetch AND
   * the folder's config has nothing that makes git fetch (see the header); only then is git run without the option.
   */
  async function run(dir, args, asked, maxBuffer = MAX_BUFFER, { emptyIsExit1 = false } = {}) {
    if (!ONLY.has(args[0])) throw new Error("Undivided does not run that git command");
    if (!asked.older) {
      const out = await call(dir, [...SAFE, ...args], asked.deadline, maxBuffer, emptyIsExit1);
      if (out.fail !== "no_such_option") return out;
      const can = await call(dir, [...SAFE_OLDER, "config", "--includes", "--name-only", "--get-regexp", CAN_FETCH], asked.deadline, 64 * 1024, true);
      if (can.fail) return can;
      if (can.overflow || can.stdout !== "") return { fail: "git_too_old" };
      asked.older = true;
    }
    return call(dir, [...SAFE_OLDER, ...args], asked.deadline, maxBuffer, emptyIsExit1);
  }

  function call(dir, args, deadline, maxBuffer, emptyIsExit1) {
    return new Promise((resolve) => {
      const left = deadline - Date.now();
      if (left <= 0) return resolve({ fail: "too_slow" });
      try {
        const env = gitEnv();
        const file = program(git, env);
        if (!file) return resolve({ fail: "no_git" });
        execFile(file, args, { cwd: dir, timeout: Math.max(1, left), maxBuffer, windowsHide: true, encoding: "utf8", env }, (err, stdout, stderr) => {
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

  return { look, run };
}

/** Whole NUL-terminated tokens of git's output (the last, if the output was cut, is dropped). */
export const tokens = (out) => {
  const parts = out.stdout.split("\0");
  parts.pop(); // after the last NUL: empty when whole, a cut token when not
  return parts;
};
