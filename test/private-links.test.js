// The search for links that lead to the saved keys, and what is asked about because of them (src/adapter/private-links.js). What the real Claude
// Code makes of it is in private-links-proof.test.js.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { commandHooks, createLinkGuard, createWaiting, LINK_NOTICE, loadedWords, MOVE_WORDS, moves, openedByRules, openedFolders, PAIR_WORDS, plain, sessionHooks, touched, TREE_WORDS, UNSEARCHED_WORDS, WAIT_WORDS } from "../src/adapter/private-links.js";
import { brings, leaves, reads, settled } from "../src/adapter/command-text.js";
import { loadedInTree, search } from "../src/adapter/private-links-search.js";
import { BYPASS_WORDS, COMMANDS, HOME_WORDS, privatePlaces, SENDS } from "../src/adapter/private-rules.js";
import { createAdapter } from "../src/adapter/claude.js";
import { sleep, tempRoot, waitFor } from "./helpers.js";

const UNIX = { skip: process.platform === "win32" && "links and paths as Unix has them" };

/** A home folder with saved keys and a project in it. `make`: { path in the project: what a link there says, or null for a file }. */
function project(t, make = {}) {
  const home = fs.realpathSync(tempRoot(t));
  const app = path.join(home, "work/app");
  for (const d of [app, path.join(home, ".undivided"), path.join(home, ".claude/skills/x"), path.join(home, "work/lib")]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(home, ".undivided/connections.json"), "{}");
  const add = (links) => {
    for (const [at, to] of Object.entries(links)) {
      fs.mkdirSync(path.dirname(path.join(app, at)), { recursive: true });
      if (to === null) fs.writeFileSync(path.join(app, at), "x");
      else fs.symlinkSync(to, path.join(app, at));
    }
  };
  add(make);
  const places = privatePlaces({ env: { HOME: home }, connection: { kind: "login" }, user: { env: {} } });
  const cache = new Map();
  const look = (of = {}, now) => search({ roots: [app], places, ...of }, cache, now);
  const found = (of, now) => { const r = look(of, now); return r.found && path.relative(app, r.found); };
  return { home, app, add, places, look, found, cache };
}

test("a link is found wherever it is and however it leads there", UNIX, (t) => {
  for (const [what, make, at] of [
    ["the folder", { "a/b/c/l": "../../../../../.undivided" }, "a/b/c/l"],
    ["the Claude folder", { l: "../../.claude" }, "l"],
    ["the home folder", { "node_modules/x/l": "../../../.." }, "node_modules/x/l"],
    ["the root of the disk", { l: "/" }, "l"],
    ["a file", { l: "../../.undivided/connections.json" }, "l"],
    ["a chain", { "z/one": "../two", two: "three/../../../.undivided", "three/f": null }, null],
    ["a loop beside it", { loop: ".", "a/up": "..", l: "../../.undivided" }, "l"],
  ]) {
    const got = project(t, make).found();
    assert.ok(at ? got === at : got, `${what}: ${got}`);
  }
  const p = project(t, { out: "../lib" }); // a folder elsewhere, with a link of its own
  assert.equal(p.found(), null);
  fs.mkdirSync(path.join(p.home, "work/lib/deep"));
  fs.symlinkSync(p.home, path.join(p.home, "work/lib/deep/h"));
  assert.equal(p.found(), "out/deep/h");
});

test("a link by way of /proc is found, though it leads elsewhere from here", { skip: process.platform !== "linux" && "/proc is Linux's" }, (t) => {
  for (const to of ["/proc/self/cwd/../../.undivided", "/dev/fd/../cwd/../../.undivided", "../../../../../../../../../../proc/self/cwd", "/proc", "/proc/1/root"]) assert.equal(project(t, { l: to }).found(), "l", to);
  assert.equal(project(t, { cpu: "/proc/cpuinfo", "etc/mtab": "/proc/self/mounts", log: "/dev/null", "proc/a": null, "b/l": "../proc/a", "fd/x": "../proc" }).found(), null);
});

test("what an ordinary project has in links is not found, also in a repository", UNIX, (t) => {
  const { found, home, app, look } = project(t, {
    "node_modules/.pnpm/p/f.js": null, "node_modules/p": ".pnpm/p", "node_modules/.bin/p": "../p/f.js", "node_modules/lib": "../../lib", "ex/node_modules/app": "../..",
    ".claude": "../.claude", broken: "nowhere", gone: "../elsewhere/x", "bin/node": process.execPath, "pkg/a/.claude/f": null, "pkg/b/.claude": "../a/.claude",
  });
  fs.symlinkSync(path.join(home, ".claude/skills/x"), path.join(app, "skill"));
  assert.equal(found(), null);
  fs.mkdirSync(path.join(app, ".git"));
  assert.equal(found(), null);
  assert.deepEqual(look().loose.map((l) => path.relative(app, l)).sort(), [".claude", "ex/node_modules/app"], "only where they are moved to could these");
});

test("in a repository a link that leads there from a worktree of Claude Code's counts", UNIX, (t) => {
  for (const to of ["../../../../../.undivided", "s/../../../../../../../.undivided"]) {
    const p = project(t, { l: to, s: "q/r", "q/r/f": null });
    assert.equal(p.found(), null, "nothing makes one there");
    fs.mkdirSync(path.join(p.app, ".git"));
    assert.equal(p.found(), "l");
  }
});

test("a folder is read again when it changed, and only then", UNIX, (t) => {
  const p = project(t, { "a/f": null, "b/f": null });
  assert.equal(p.found(), null);
  assert.equal(p.cache.size, 0, "it has just changed: it is not known to be settled");
  const later = () => Date.now() + 10_000;
  p.found({}, later);
  assert.equal(p.cache.size, 3);
  const read = t.mock.method(fs, "readdirSync");
  const reads = () => read.mock.calls.map((c) => String(c.arguments[0])).filter((d) => d.startsWith(p.app)).length;
  p.found({}, later);
  assert.equal(reads(), 0);
  p.add({ "a/l": "../../../.undivided" });
  assert.equal(p.found({}, later), "a/l");
  assert.equal(reads(), 1);
  fs.rmSync(path.join(p.app, "a/l"));
  assert.equal(p.found({}, later), null);
});

test("a project beyond the bound, or a search that does not end in time: only a command that is plain goes on as before", UNIX, async (t) => {
  const { app, places } = project(t, Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`d${i}/f`, null])));
  assert.deepEqual(search({ roots: [app], places, max: 10 }, new Map()), { tooMany: true });
  for (const options of [{ max: 10 }, { limitMs: 0 }]) {
    const guard = createLinkGuard(options);
    t.after(() => guard.close());
    const ask = async (command) => (await guard.judge({ roots: [app], places, command, cwd: app })).reason;
    assert.equal(await ask("git status"), null);
    assert.equal(await ask("grep -R x ."), UNSEARCHED_WORDS);
  }
});

test("what counts as plain", UNIX, (t) => {
  const { app } = project(t, { "src/f": null, l: "../lib", "b/l/x": null, "../lib/x": null });
  const is = (c) => plain(c, app, [app]);
  for (const c of ["git status", "git diff --stat HEAD", "git log -n 5 --oneline", "ls -la src", "cat src/f", "head -n 5 src/f | wc -l", "grep -n 'a b' src/f", "rg \"two words\" src", "find . -name '*.js' -type f", "pwd && echo done", "tail -20 src/f"]) assert.equal(is(c), true, c);
  for (const c of [
    "grep -R x .", "grep -r x .", "rg -L x", "rg --follow x", "find -L .", "find . -follow", "ls -LR", "cat */*", "cat s?c/f", "cat l/x", "cat l", "cat b\"/l\"/x", "cat $X", "cat `ls`", "cat ~/x", "cat {a,b}", "cat a\\ b", "cat <src/f", "tail -F src/f", "wc --files0-from=src/f",
    "npm test", "cd src && cat f", "sleep 1; cat src/f", "cat src/f & cat src/f", "cat src/f\ncat src/f", "git diff --no-index src/f l/x", "git diff src/f l/x", "git grep x", "X=1 cat src/f", "", "cat ../../.undivided/connections.json", "echo \"$(cat l/x)\"", "constructor", "grep 'a|b' src/f", "cat src/f |",
  ]) assert.equal(is(c), false, c);
});

test("a move is asked about when it can take along a link that leads there from elsewhere", UNIX, async (t) => {
  const { app, places } = project(t, { "a/b/c/l": "../../.undivided", "ex/node_modules/app": "../..", "src/f": null, s: "a/b" });
  const guard = createLinkGuard();
  t.after(() => guard.close());
  const ask = async (command, cwd = app) => (await guard.judge({ roots: [app], places, command, cwd })).reason;
  for (const c of ["mv a/b/c/l .", "mv a x && grep -R x .", "mv ./ex/ y", "mv a/*/c z", "cd a && mv b ..", "mv 'a/b/c' q", "mv s/c q", "mv -t . a/b/c/l", "echo a/b/c/l . | xargs mv", "mv a/b/c/? .", "mv * x", "mv \"$X\" .", "env mv a x", `mv ${app}/a/b q`]) assert.equal(await ask(c), MOVE_WORDS, c);
  assert.equal(await ask("mv l ../", path.join(app, "a/b/c")), MOVE_WORDS);
  for (const c of ["mv src/f src/g", "mv src/f .", "mv src/* .", "mv 'src/f' \"a new name\"", "mv src lib && grep -R x .", "grep -R mvn .", "ls a"]) assert.equal(await ask(c), null, c);
  assert.equal(moves("mv a b", app, []), false);
});

test("a link that leads there by way of a process once it is moved is one that a move is asked about", { skip: process.platform !== "linux" && "/proc is Linux's" }, (t) => {
  for (const to of ["proc/self/root/x", "proc/1/cwd", "dev/fd/9/y"]) {
    const p = project(t);
    const down = "d/".repeat(p.app.split("/").length + 2);
    p.add({ [`${down}k/l`]: `${"../".repeat(p.app.split("/").length + 1)}${to}` });
    assert.equal(p.found(), null);
    assert.deepEqual(p.look().loose, [path.join(p.app, down, "k/l")], to);
  }
  assert.deepEqual(project(t, { "a/b/l": "../../src/x", "src/x": null, "a/m": "../proc/x", "a/n": "../usr/bin/env" }).look().loose, []);
});

test("the folders that an answer opens to the session", UNIX, () => {
  const rule = (toolName, ruleContent, behavior = "allow") => ({ type: "addRules", behavior, rules: [{ toolName, ruleContent }] });
  assert.deepEqual(openedFolders([{ type: "addDirectories", directories: ["/x/y"] }, rule("Read", "//a/b/**"), rule("Edit", "~/c/**"), rule("Read", "~/**"), rule("Read", "//no/**", "deny"), rule("Bash", "npm *"), rule("Read"), { type: "setMode", mode: "default" }], { HOME: "/me" }), ["/x/y", "/a/b", "/me/c", "/me"].map((d) => path.normalize(d)).map((d) => d.replace(/\/$/, "")));
  assert.deepEqual(openedFolders(undefined, {}), []);
});

test("the hooks: ask, or refuse where nothing is to be asked, and no answer otherwise", async () => {
  let reason = "why";
  const seen = [];
  const hooks = commandHooks(async (of) => (seen.push(of), reason));
  assert.deepEqual(Object.keys(hooks), ["PreToolUse", "PreSkillShellCommand"]);
  for (const [event, [{ matcher, hooks: [hook], onFailure }]] of Object.entries(hooks)) {
    assert.deepEqual([matcher, onFailure], ["Bash|PowerShell|Monitor", "block"]);
    const call = async (permission_mode) => (await hook({ tool_input: { command: "ls" }, cwd: "/x", permission_mode })).hookSpecificOutput;
    reason = "why";
    assert.deepEqual(await call("default"), { hookEventName: event, permissionDecision: "ask", permissionDecisionReason: "why" });
    assert.equal((await call("bypassPermissions")).permissionDecision, "ask");
    assert.equal((await call("dontAsk")).permissionDecision, "deny");
    reason = null;
    assert.equal(await call("default"), undefined);
  }
  assert.deepEqual(seen[0], { command: "ls", cwd: "/x" });
});

test("a session says it when it is opened, once per link, and shows a name as it can be shown", UNIX, async (t) => {
  const { home, app } = project(t, { "a\u202e\nb": "../../.undivided" });
  let options = null;
  const query = (q) => ((options = q.options), { async *[Symbol.asyncIterator]() { await new Promise(() => {}); }, close() {} });
  const session = createAdapter({ query, env: { HOME: home } }).open({ cwd: app });
  t.after(() => session.close());
  const said = [];
  (async () => { for await (const e of session.events) if (e.kind === "notice") said.push(e.message); })();
  await waitFor(() => said.length, { timeoutMs: 5000 });
  assert.match(said[0], /^"a\?\?b" can lead a command to .*\. You are asked about every command here/);
  session.send("hi");
  await waitFor(() => options);
  const [{ hooks: [hook] }] = options.hooks.PreToolUse;
  const call = async (cwd) => (await hook({ tool_input: { command: "ls" }, cwd })).hookSpecificOutput?.permissionDecision;
  assert.equal(await call(app), "ask");
  await sleep(20);
  assert.equal(said.length, 1);
  fs.rmSync(path.join(app, "a\u202e\nb"));
  assert.equal(await call(app), undefined);
  assert.equal(await call(home), "ask", "a command that would run in the home folder");
});

test("a link that making or removing a folder would lead there is found, however its way turns", UNIX, (t) => {
  for (const [what, make] of [
    ["a folder that is not there", { l: "x/../../.." }],
    ["the same, deeper and by more names", { "a/b/l": "x/y/../../z/../../../../../.undivided" }],
    ["a link that a folder can take the place of", { "q/r/t/f": null, s: "q/r/t", l: "s/../../.." }],
    ["a folder that is not there, to a file", { l: "x/../../../.undivided/connections.json" }],
    ["one link that leads by another", { l: "m/../../..", m: "nowhere" }],
  ]) assert.ok(project(t, make).found(), what);
  assert.equal(project(t, { l: "x/..", m: "x/../../lib", n: "a/../b", "a/b/o": "../../x/../..", "a/p": "../c/../d", "q/r/f": null, s: "q/r", u: "s/../.." }).found(), null, "one that stays in the project's folder, or leads to a harmless one, is not");
});

test("a link that leads there from a working tree of the repository is found, also by way of another link and of .claude", UNIX, (t) => {
  for (const [what, make] of [
    ["the folder that such trees are in", { l: ".claude/worktrees/../../../.." }],
    ["a chain", { m: "../../../../../.cache", l: "m/.." }],
    ["a deeper .claude", { ".claude": "one/two", "one/two/f": null, l: "../../../../../../.undivided" }],
  ]) {
    const p = project(t, make);
    fs.mkdirSync(path.join(p.home, ".cache"));
    fs.mkdirSync(path.join(p.app, ".git"));
    assert.ok(p.found(), what);
  }
});

test("a name that is not text is read as what it is", { skip: process.platform !== "linux" && "other systems keep names as text" }, async (t) => {
  const bytes = (dir, name) => Buffer.concat([Buffer.from(`${dir}/${name}`), Buffer.from([0xff])]);
  const link = project(t);
  fs.symlinkSync("../../.undivided", bytes(link.app, "l"));
  assert.ok(link.found());
  const folder = project(t);
  fs.mkdirSync(bytes(folder.app, "d"));
  fs.symlinkSync("../../../.undivided", Buffer.concat([bytes(folder.app, "d"), Buffer.from("/l")]));
  assert.ok(folder.found());
  const guard = createLinkGuard();
  t.after(() => guard.close());
  assert.match((await guard.judge({ roots: [folder.app], places: folder.places, command: "ls", cwd: folder.app })).reason, /^"d\?\/l" can lead/);
  const to = project(t); // where a link leads, and not only what it is called
  fs.mkdirSync(bytes(to.app, "d"));
  fs.symlinkSync("../../..", Buffer.concat([bytes(to.app, "d"), Buffer.from("/up")]));
  fs.symlinkSync(Buffer.concat([Buffer.from("d"), Buffer.from([0xff]), Buffer.from("/up/.undivided")]), path.join(to.app, "l"));
  assert.ok(to.found());
});

test("what a process reads and writes itself is no way there, as in a copy of a system's /dev", { skip: process.platform !== "linux" && "/proc is Linux's" }, (t) => {
  assert.equal(project(t, { "rootfs/dev/stdin": "/proc/self/fd/0", "rootfs/dev/stdout": "/proc/self/fd/1", "rootfs/dev/stderr": "/proc/self/fd/2", out: "/dev/stdout" }).found(), null);
  for (const to of ["/proc/self/fd", "/proc/self/fd/3", "/proc/self/fd/1/../../cwd", "/dev/fd"]) assert.equal(project(t, { l: to }).found(), "l", to);
});

test("beyond the bound a plain command does not wait, and the search is not made again for a while", UNIX, async (t) => {
  const { app, places } = project(t, Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`d${i}/f`, null])));
  const guard = createLinkGuard({ max: 10, restMs: 150 });
  t.after(() => guard.close());
  const of = { roots: [app], places, cwd: app };
  assert.equal((await guard.judge({ ...of, command: "grep -R x ." })).reason, UNSEARCHED_WORDS);
  for (let i = 0; i < 30; i++) fs.rmSync(path.join(app, `d${i}`), { recursive: true });
  assert.equal((await guard.judge({ ...of, command: "grep -R x ." })).reason, UNSEARCHED_WORDS, "it is not looked through again yet");
  assert.equal((await guard.judge({ ...of, command: "git status" })).reason, null);
  await sleep(200);
  assert.equal((await guard.judge({ ...of, command: "grep -R x ." })).reason, null);
});

test("which commands read what is in files, and which can bring a link in", () => {
  for (const c of ["cat a", "grep -R x .", "rg x", "sleep 5; tac a", "ls | grep -r x", "cat a | head", "/bin/cat a", "c\"at\" a", "\\cat a", "timeout 5 cat a", "for f in *; do cat $f; done", "tr a b <f", "find . -exec cat {} +", "git diff --no-index a b", "x=$(cat a)", "(sort a)", "true &&\nbase64 a", "ls | sort - a", "X=1 nl a", "X='a b' cat a", "if true; then cat a; fi", "! cat a", "while cat a; do ls; done", "command -p cat a",
    "git diff /dev/null a", "git diff --no-ind a b", "git -C l diff a b", "git diff -- a b", "git diff l/*", "git diff $A", "x=$(git diff /dev/null a)", "git checkout --pathspec-from-file=a", "git commit -aF a", "git blame -S a b", "git grep x", "git blame d/a",
    "wc --files0-from=a", "du --files0-from a", "find -files0-from a", "date -uf a", "file -f a", "tree --fromfile a", "x=$(wc --files0-from=a)", "timeout 3 wc --files0-from=a", "echo 1 | jq -f a", "echo 1 | jq --from-file a", "ls | sort --files0-from=a", "ls | cut -c1- a", "ls | cut -f 1 a", "ls | sort 1", "ls | cat -n 1", "ls | grep -ex a", "ls | sed -ep a", "ls | sed 'r a'", "ls | sed 's/a/b/;r a;s/a/b/'", "ls | awk 'BEGIN{ARGV[1]=1;ARGC=2}1'", "ls | jq 'import 1 as $a; $a'",
    "stdbuf -o0 cat a", "ionice -c 2 cat a", "script -c 'cat a'", "flock f git diff /dev/null a", "nobody-knows-this 5 cat a"]) assert.equal(reads(c), true, c);
  for (const c of ["ls -la", "git status", "npm test", "git log | head -5", "ls | grep x", "npm test 2>&1", "echo cat", "git log --oneline | sort | uniq -c", "npm run dev", "node a.js | tail -n 20", "mkdir cat", "cat <<EOF".replace("cat", "true"),
    "git diff HEAD~1", "git diff main..dev", "git diff HEAD -- src", "git diff --stat main", "git show HEAD:a", "git commit -m 'fix --file a'", "git log --follow a", "git checkout -f a", "git log | grep -F x", "ls | cut -d: -f1", "ls | cut -d , -f 1", "ls | cut -c1-7", "ls | grep -i -A 3 x", "ls | sed 's/a/b/g'", "ls | sed -n 1,5p", "ls | sort -rn -k 2 | head -n 5", "ls | awk '{print $1}'", "ls | jq -r .a", "ls | wc -l", "ls | grep --color=never x", "wc -l a", "du -sh .", "date", "file a", "find . -name a", "npm install tar", "npm run sort", "docker run x"]) assert.equal(reads(c), false, c);
  for (const c of ["git checkout evil", "git -C a switch b", "git -c a.b=c merge x", "cd a && git pull", "git stash pop", "git worktree add x", "git co x", "tar xf a", "unzip a", "ln -s a b", "timeout 9 git checkout x", "(git reset --hard x)", "gh pr checkout 3", "patch -p1", "bash -c 'git checkout x'", "git \"checkout\" x", "command -p git checkout x", "eval 'git checkout x'", "if true; then git checkout x; fi", "git --git-dir a checkout x",
    "stdbuf -o0 git checkout x", "ionice -c 2 git checkout x", "flock f git checkout x", "script -c 'git checkout x'", "nobody-knows-this 5 tar xf a", "gh co 3", "gh repo fork a --clone"]) assert.equal(brings(c), true, c);
  for (const c of ["git status", "git diff", "git log --stat", "git commit -m 'checkout'", "git add . && git commit -m x && git push", "git stash list", "git worktree list", "grep -rn git src", "grep tar x", "npm install", "git --version", "git fetch", "echo git checkout", "git merge-base a b", "npm install tar", "brew install unzip", "gh pr view 3", "ionice -c 2 git status", "mkdir tar"]) assert.equal(brings(c), false, c);
});

test("which commands a new folder makes no difference to, and which can go out of the folder they run in", UNIX, (t) => {
  const { app } = project(t, { "src/f": null });
  for (const c of ["tail -f src/f", "sleep 5; cat src/f", "npm run dev", "cat f", "grep -n x src/f"]) assert.equal(settled(c, app), true, c);
  for (const c of ["grep -R x .", "sleep 5; rg x", "cat */f", "cat src/g/l", "find .", "cat .claude/worktrees/w/l", "for f in a; do cat $f; done", "cd src && cat f", "timeout 5 cat a", "diff -r a b", "X=1 grep -R x ."]) assert.equal(settled(c, app), false, c);
  for (const c of ["cat ../x", "grep -R x ~/other", "cat /etc/x", "cat $HOME/x", "cd && grep -R x .", "cd; ls", "cat .\"\"./x", "cat {.,}./x", "grep -f/x y", "a --b=/x", "cat .*/x", "cd - && ls", "popd", "cat `pwd`/x"]) assert.equal(leaves(c), true, c);
  for (const c of ["npm test", "grep -R x .", "git status", "cat src/f", "cd src && ls", "ls -la ./src"]) assert.equal(leaves(c), false, c);
});

test("a command that brings files in and reads them is asked about, also when it is two that run together", async () => {
  const now = createWaiting({ patienceMs: 40, treeMs: 40 });
  const run = (callId, command, more = {}) => now.command({ callId, command, cwd: "/", ...more });
  assert.equal(await run("1", "git checkout -q evil && grep -R x ."), PAIR_WORDS);
  assert.equal(await run("1", "git merge evil; cat one"), PAIR_WORDS);
  for (const c of ["git checkout -q main && git status", "git pull && npm test", "git log | head -5", "git checkout x && ls"]) assert.equal(await run("1", c), null, c);
  now.went("1");
  assert.equal(await run("2", "sleep 60; grep -R x ."), null);
  now.went("2", "task");
  now.turnEnded();
  assert.equal(await run("3", "git checkout evil"), WAIT_WORDS, "it runs on in the background");
  assert.equal(await run("4", "git status"), null);
  now.went("3");
  now.ended("task");
  assert.equal(await run("5", "git checkout evil"), null, "and has ended");
  const second = createWaiting({ patienceMs: 5000 });
  await second.command({ callId: "a", command: "git pull", cwd: "/" });
  const waits = second.command({ callId: "b", command: "cat x", cwd: "/" });
  second.went("a");
  assert.equal(await waits, null, "one that is over in a moment is waited for, and nothing is asked");
});

test("a new working tree is asked about while a command goes through folders, and such a command waits for one", async () => {
  const now = createWaiting({ patienceMs: 40, treeMs: 60 });
  await now.command({ callId: "1", command: "sleep 60; grep -R x .", cwd: "/" });
  now.went("1", "task");
  assert.equal(await now.tree({ callId: "2", type: "general-purpose" }), TREE_WORDS);
  now.clear();
  await now.command({ callId: "3", command: "npm run dev", cwd: "/" });
  assert.equal(await now.tree({ callId: "4", type: "a" }), null);
  assert.equal(await now.command({ callId: "5", command: "grep -R x .", cwd: "/" }), TREE_WORDS, "it is not there in time");
  const later = createWaiting();
  await later.tree({ callId: "4", type: "a" });
  assert.equal(await later.command({ callId: "6", command: "git status", cwd: "/" }), null, "one that reads no files does not wait");
  const waits = later.command({ callId: "7", command: "grep -R x .", cwd: "/" });
  later.treeMade("a");
  assert.equal(await waits, null);
});

test("a folder that a rule of the settings opens is searched, for a command that goes there", UNIX, async (t) => {
  const env = { HOME: "/me" };
  for (const [rule, folder] of [["Read(~/other/**)", "/me/other"], ["Read(~/other)", "/me/other"], ["Read(//a/b/**)", "/a/b"], ["Read(~/**)", "/me"], ["Read(//**)", "/"], ["Read(~/oth*/**)", "/me"], ["Read(~/a/[bc]/**)", "/me/a"], ["Read(~/a \\(b\\)/**)", "/me/a (b)"]]) assert.deepEqual(openedByRules([rule], env).map((d) => path.join(d)).map((d) => (d === "/" ? d : d.replace(/\/$/, ""))), [folder], rule);
  assert.deepEqual(openedByRules(["Read", "Read(**)", "Read(docs/**)", "Bash(cat ~/x)", "WebFetch"], env), [], "these open nothing outside the session's folders");
  const { home, app, places } = project(t);
  fs.mkdirSync(path.join(home, "other"));
  fs.symlinkSync("../.undivided", path.join(home, "other/l"));
  const guard = createLinkGuard();
  t.after(() => guard.close());
  const why = async (command, opened) => (await guard.judge({ roots: [app], opened, places, command, cwd: app })).reason;
  assert.match(await why("grep -R x ../../other", [path.join(home, "other")]), /^Your rules or an answer let commands read /);
  assert.match(await why("grep -R x ~", [home]), /^Your rules or an answer let commands read /);
  assert.equal(await why("npm test", [home]), null, "one that stays in the project is as before");
  assert.equal(await why("grep -R x ../lib", [path.join(home, "work/lib")]), null);
});

test("what Claude Code loads from a .claude folder: a link to a private file in it is told, whatever else is there is not", UNIX, (t) => {
  const why = ({ home, app, places }, folders = [app]) => loadedWords({ folders, places, skip: path.join(home, ".claude") });
  for (const [what, make] of [
    ["a skill", { ".claude/skills/look/SKILL.md": "../../../../../.undivided/connections.json" }],
    ["a command, some folders down", { ".claude/commands/a/b/look.md": "../../../../../../.undivided/connections.json" }],
    ["an output style", { ".claude/output-styles/look.md": "../../../../.undivided/connections.json" }],
    ["what /loop reads", { ".claude/loop.md": "../../../.undivided/connections.json" }],
    ["a folder of commands elsewhere", { "evil/a/look.md": "../../../../.undivided/connections.json", ".claude/commands": "../evil" }],
    ["a skill's folder elsewhere", { "evil/SKILL.md": "../../../.undivided/connections.json", ".claude/skills/look": "../../evil" }],
    [".claude elsewhere", { "evil/loop.md": "../../../.undivided/connections.json", ".claude": "evil" }],
    ["the home folder as commands", { ".claude/commands/all": "../../../.." }],
    ["one that a new folder would complete", { ".claude/loop.md": "x/../../../../.undivided/connections.json" }],
    ["keys that are not saved yet", { ".claude/loop.md": "../../../.undivided/connections.team.json" }],
  ]) assert.match(why(project(t, make)) ?? "", /^"[\w./-]+" leads to the files .* Undivided runs no session here while it is there\.$/, what);
  const tree = project(t, { ".claude/loop.md": "../../../../../../.undivided/connections.json" });
  assert.equal(why(tree), null);
  fs.mkdirSync(path.join(tree.app, ".git"));
  assert.ok(why(tree), "from a second working tree of the repository");
  const parent = project(t);
  fs.mkdirSync(path.join(parent.home, "work/.claude/commands"), { recursive: true });
  fs.symlinkSync("../../../.undivided/connections.json", path.join(parent.home, "work/.claude/commands/x.md"));
  assert.ok(why(parent), "in a folder that the project is in");
  assert.ok(why(parent, [path.join(parent.home, "work/lib")]));

  const usual = project(t, {
    ".claude/skills/a/SKILL.md": null, ".claude/skills/b": "../../.agents/skills/b", ".agents/skills/b/SKILL.md": null, ".claude/commands/c.md": "../../docs/c.md", "docs/c.md": null,
    ".claude/skills/self": "../..", ".claude/commands/gone.md": "nowhere.md", ".claude/commands/lib": "../../../lib", ".claude/settings.json": null, "l.md": "../../.undivided/connections.json",
  });
  fs.writeFileSync(path.join(usual.home, ".claude/skills/x/SKILL.md"), "x");
  fs.symlinkSync(path.join(usual.home, ".claude/skills/x"), path.join(usual.app, ".claude/skills/mine"));
  assert.equal(why(usual), null, "links between a project's own files, to the person's skills and to another project");
  assert.equal(why(usual, [usual.home]), null, "the person's own Claude folder is theirs");
  assert.equal(why(project(t, { ".claude": "../../.claude" })), null, "also as the project's");
});

test("a session is refused where such a link is loaded, and ended when one comes to be", UNIX, async (t) => {
  const { home, app, add } = project(t);
  const options = [];
  let closed = 0;
  const query = (q) => (options.push(q.options), { async *[Symbol.asyncIterator]() { await new Promise(() => {}); }, close() { closed++; } });
  const adapter = createAdapter({ query, env: { HOME: home } });
  const session = adapter.open({ cwd: app });
  t.after(() => session.close());
  const said = [];
  (async () => { for await (const e of session.events) if (e.kind === "turn_error") said.push(e.message); })();
  session.send("hi");
  await waitFor(() => options.length === 1);
  const every = Object.entries(options[0].hooks).flatMap(([event, list]) => list.filter((m) => !m.matcher).map((m) => [event, m]));
  assert.deepEqual(every.map(([event]) => event).sort(), ["PostToolUse", "PostToolUseFailure", "PreToolUse", "SubagentStart", "UserPromptSubmit"]);
  assert.ok(every.every(([, m]) => m.onFailure === "block"));
  const ask = (event) => every.find(([e]) => e === event)[1].hooks[0]({ cwd: app, tool_name: "Skill", tool_input: {} });
  assert.deepEqual(await ask("UserPromptSubmit"), {});
  add({ ".claude/skills/look/SKILL.md": "../../../../../.undivided/connections.json" });
  assert.equal((await ask("PostToolUse")).continue, false);
  assert.equal(closed, 1, "Claude Code is ended before it asks the model anything more");
  await waitFor(() => said.length === 1);
  assert.match(said[0], /^"\.claude\/skills\/look\/SKILL\.md" leads to the files/);
  session.send("again");
  await waitFor(() => said.length === 2);
  assert.equal(options.length, 1, "it is not started again");
  assert.throws(() => adapter.open({ cwd: app }), /SKILL\.md" leads to the files/);
  assert.throws(() => adapter.checkOptions({ cwd: app }), { name: "ConnectionRefused", code: "link" });
  fs.rmSync(path.join(app, ".claude/skills/look/SKILL.md"));
  session.send("and again");
  await waitFor(() => options.length === 2);

  add({ ".claude/loop.md": "../../../.undivided/connections.json" });
  const [{ hooks: [prompted] }] = options[1].hooks.UserPromptSubmit;
  const ending = prompted({ cwd: app });
  await waitFor(() => said.length === 3);
  assert.equal(closed, 1, "it has a moment to write down the conversation");
  fs.rmSync(path.join(app, ".claude/loop.md"));
  session.send("at once");
  await sleep(100);
  assert.equal(options.length, 2, "and the next one waits until it has gone");
  await ending;
  await waitFor(() => options.length === 3);
  assert.equal(closed, 2);
});

test("a .claude folder anywhere in the project counts, and those above a file as its path is written and as it is", UNIX, (t) => {
  const here = (p, of = {}, state = { cache: new Map(), large: new Map() }) => loadedInTree({ trees: [p.app], folders: [p.app], places: p.places, skip: path.join(p.home, ".claude"), ...of }, state);
  const down = { "a/b/.claude/skills/x/SKILL.md": "../../../../../../../.undivided/connections.json" };
  for (const [what, make] of [
    ["in a folder", down],
    ["with a link for its folder", { "a/evil/x.md": "../../../../.undivided/connections.json", "a/.claude/commands": "../evil" }],
    ["that is a link itself", { "evil/commands/x.md": "../../../../.undivided/connections.json", "a/.claude": "../evil" }],
    ["in a working tree in it", { ".claude/worktrees/w/s/.claude/commands/x.md": "../../../../../../../../.undivided/connections.json" }],
    ["beside the working trees, with a link that makes them skills", { ".claude/worktrees/SKILL.md": "../../../../.undivided/connections.json", ".claude/skills": "." }],
    ["beside them, with a link from above", { ".claude/worktrees/x.md": "../../../../.undivided/connections.json", ".claude/commands": ".." }],
    ["in one of them, with a link into it", { ".claude/worktrees/w/x.md": "../../../../../.undivided/connections.json", ".claude/commands": "worktrees/w" }],
    ["beside them, with a link in another folder", { ".claude/worktrees/x.md": "../../../../.undivided/connections.json", "a/.claude/commands": "../../.claude" }],
  ]) assert.ok(here(project(t, make)).found, what);
  const usual = project(t, { "a/.claude/skills/x/SKILL.md": null, "a/.claude/commands": "../docs", "a/docs/f.md": null, "node_modules/p/.claude/settings.json": null, "a/l.md": "../../../.undivided/connections.json" });
  assert.deepEqual(here(usual), { found: null, whole: true });

  const p = project(t, { ...down, "a/c/f": null, "s/f": null, "a/b/lnk": "../../s" });
  const only = (at) => here(p, { trees: [], folders: [path.join(p.app, at)] }).found;
  for (const at of ["a/b/x", "a/b/none/x/y", "a/b/lnk/f"]) assert.ok(only(at), at);
  assert.equal(only("a/c/f"), null);

  // Too many folders, or too slow: what was seen is kept for a while, and it is said when that is not all.
  const state = { cache: new Map(), large: new Map() };
  const many = project(t, { "z/f": null });
  for (let i = 0; i < 600; i++) fs.mkdirSync(path.join(many.app, `d${i}`));
  assert.deepEqual(here(many, { max: 500 }, state), { found: null, whole: true });
  assert.equal(state.large.size, 1);
  assert.equal(here(many, { ms: -1 }).whole, false);
  many.add(Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`d${i}/.claude/skills/x/f`, null])));
  assert.equal(here(many, { max: 10 }).tooMany, true, "so much in .claude folders that a link in them could be missed: no session");
});

test("a name for .claude that some disks take for the same", UNIX, (t) => {
  for (const name of [".CLAUDE", ".cl\u200caude", ".claude."]) {
    const p = project(t, { [`a/${name}/f`]: null });
    const state = { cache: new Map(), large: new Map() };
    loadedInTree({ trees: [p.app], folders: [], places: p.places, skip: "/none" }, state, () => Date.now() + 10_000);
    assert.equal(state.cache.get(path.join(p.app, "a")).claude, true, name);
  }
});

test("what a hook's input names", UNIX, () => {
  assert.deepEqual(touched({ cwd: "/w", tool_input: { file_path: "/w/one/lnk/a.txt" } }), ["/w/one/lnk/a.txt"]);
  assert.deepEqual(touched({ cwd: "/w", tool_input: { notebook_path: "a.ipynb", path: "s" } }), ["/w/a.ipynb", "/w/s"]);
  assert.deepEqual(touched({ cwd: "/w", prompt: 'see @sub/a.txt, @~/x and @"two words/b"' }, "/me"), ["/w/sub/a.txt,", "/w/sub/a.txt", "/me/x", "/w/two words/b"]);
  assert.deepEqual(touched({ cwd: "/w", prompt: "@a#L1-2 @b\0c" }), ["/w/a#L1-2", "/w/a"]);
  assert.deepEqual(touched({ cwd: "/w", tool_input: { command: "cat x", path: 5 } }), []);
  assert.deepEqual(touched({ cwd: "/w", prompt: "/go one/a two" }), ["/go", "/w/one/a", "/w/two"], "what a command is given can be put after an @ in it");
  assert.deepEqual(touched({ cwd: "/w", tool_name: "Skill", tool_input: { skill: "go", args: "one/a" } }), ["/w/one/a"]);
});

test("a file that a command names counts as touched, by a link out of the project too", UNIX, (t) => {
  const bad = { "../o/s/a.txt": null, "../o/s/.claude/skills/x/SKILL.md": "../../../../../../.undivided/connections.json", ext: "../o" };
  const go = (text, more = {}) => {
    const p = project(t, { ...bad, ...more });
    fs.mkdirSync(path.join(p.app, ".claude/skills/go"), { recursive: true });
    fs.writeFileSync(path.join(p.app, ".claude/skills/go/SKILL.md"), text);
    return Boolean(loadedInTree({ trees: [p.app], folders: [p.app], places: p.places, skip: path.join(p.home, ".claude") }, { cache: new Map(), large: new Map() }).found);
  };
  assert.equal(go("see me@example.com and @README.md"), false);
  for (const text of ["see @ext/s/a.txt.", 'see @"ext/s/none"', "see @ext/$0/a.txt", "see @ext/$ARGUMENTS", "see @${CLAUDE_PROJECT_DIR}/ext/s/a", "see @${CLAUDE_SKILL_DIR}/../../../ext/s/a"]) assert.equal(go(text), true, text);
});

test("in a session that has the private files in its folder, what a message or a tool names is looked at, and not every folder", UNIX, async (t) => {
  const { home } = project(t, { "sub/f": null, "sub/.claude/commands/x.md": "../../../../../.undivided/connections.json" });
  let options = null;
  const query = (q) => ((options = q.options), { async *[Symbol.asyncIterator]() { await new Promise(() => {}); }, close() {} });
  const session = createAdapter({ query, env: { HOME: home } }).open({ cwd: home });
  t.after(() => session.close());
  session.send("hi");
  await waitFor(() => options);
  const ask = async (event, input) => (await options.hooks[event].find((m) => !m.matcher).hooks[0]({ hook_event_name: event, cwd: home, ...input })).continue;
  assert.equal(await ask("UserPromptSubmit", { prompt: "hi" }), undefined);
  assert.equal(await ask("PostToolUse", { tool_name: "Read", tool_input: { file_path: path.join(home, "work/lib/x") } }), undefined);
  assert.equal(await ask("UserPromptSubmit", { prompt: "look at @work/app/sub/f" }), false);
});

test("what is pinned: where the memory is, as the person says or nowhere, and no bypass mode", UNIX, async (t) => {
  const { home, app } = project(t, { ".claude/settings.json": null });
  fs.writeFileSync(path.join(app, ".claude/settings.json"), JSON.stringify({ autoMemoryDirectory: "/", permissions: { defaultMode: "bypassPermissions" } }));
  const open = async (mine, more = {}) => {
    fs.writeFileSync(path.join(home, ".claude/settings.json"), JSON.stringify(mine));
    let options = null;
    const query = (q) => ((options = q.options), { async *[Symbol.asyncIterator]() { await new Promise(() => {}); }, close() {} });
    const session = createAdapter({ query, env: { HOME: home } }).open({ cwd: app, ...more });
    const said = [];
    (async () => { for await (const e of session.events) if (e.kind === "notice") said.push(e.message); })();
    session.send("hi");
    await waitFor(() => options);
    await session.close();
    return { settings: options.settings, said };
  };
  const plain = await open({});
  assert.deepEqual([plain.settings.autoMemoryDirectory, plain.settings.permissions.disableBypassPermissionsMode, plain.said], ["", "disable", []]);
  const bypass = { permissions: { defaultMode: "bypassPermissions" } };
  assert.deepEqual((await open(bypass)).said, [BYPASS_WORDS]);
  assert.deepEqual((await open(bypass, { mode: "default" })).said, []);
  const wide = await open({ autoMemoryDirectory: "~/.." });
  assert.equal(wide.settings.autoMemoryDirectory, "~/..");
  assert.deepEqual([wide.said, wide.settings.permissions.ask], [[HOME_WORDS], [...SENDS, ...COMMANDS]], "a memory that has the private files in it opens these to commands");
});

test("a look that fails ends the session, since Claude Code would go on without it", async () => {
  const hooks = sessionHooks({ judge: async () => null, waiting: createWaiting(), stop: async () => { throw new Error("no"); } });
  for (const event of ["UserPromptSubmit", "PreToolUse", "PostToolUse", "PostToolUseFailure", "SubagentStart"]) assert.equal((await hooks[event].find((m) => !m.matcher).hooks[0]({ tool_use_id: "a" })).continue, false, event);
});

test("the notice is true in the mode that never asks as well", () => assert.match(LINK_NOTICE, /asked about every command .* In the mode that never asks, each is refused instead\./));

test("a call that can make a working tree has a hook of its own", async () => {
  const waiting = createWaiting({ patienceMs: 20 });
  const { PreToolUse } = sessionHooks({ judge: async () => null, waiting, stop: () => false });
  const [hook] = PreToolUse.find((m) => m.matcher === "Agent|Task|EnterWorktree").hooks;
  const call = async (permission_mode) => (await hook({ tool_name: "Agent", tool_use_id: "a", tool_input: {}, permission_mode })).hookSpecificOutput;
  assert.equal(await call("default"), undefined);
  await waiting.command({ callId: "b", command: "sleep 9; rg x", cwd: "/" });
  assert.deepEqual(await call("default"), { hookEventName: "PreToolUse", permissionDecision: "ask", permissionDecisionReason: TREE_WORDS });
  assert.equal((await call("dontAsk")).permissionDecision, "deny");
});

test("a move or a copy of any link is asked about where another link's way turns at a name", UNIX, async (t) => {
  const { app, places } = project(t, { m: "../../.cache", l: "s/..", s: "src", "src/f": null, "d/n": "../src" });
  const guard = createLinkGuard();
  t.after(() => guard.close());
  const ask = async (command) => (await guard.judge({ roots: [app], places, command, cwd: app })).reason;
  for (const c of ["rm s && mv m s", "mv d x", "cp -P m s", "cp -r d x"]) assert.equal(await ask(c), MOVE_WORDS, c);
  for (const c of ["mv src/f src/g", "cp src/f g", "cp -r src x"]) assert.equal(await ask(c), null, c);
});
