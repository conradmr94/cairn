// A link in a project can lead to the files that hold the Claude login and Undivided's saved keys: to their folder, to the home folder or to
// another that has these in it. A git repository can carry such a link. Claude Code sends what is in those files to the model's address in two ways,
// without asking:
// - It runs a command that only reads when what it names is in the session's folders, and it does not look where links in there lead:
//   `grep -R key .`, `rg --follow key` or `cat */*/*`. So before each command the session's folders are looked through (private-links-search.js
//   says how), and while there is such a link every command is asked about, as in a folder that has the files in it (private-rules.js).
// - It loads skills, commands and output styles from the .claude folder of the project and of every folder that one is in, and sends their first
//   lines with the first message, or all of them. From one further down it loads as soon as a file near it is opened or named in a message, also one
//   that is not there, or one reached by a link; and in a second working tree of a repository it loads from the first one too. Its rules for reading
//   files do not hold there. A file that a command names after an "@" is opened with no hook before it, so the texts of commands are read for these. What it touches is not followed here: a session does not run while a Markdown file in any .claude folder there or in the
//   project's folder is a link to a private file, and it is ended when one comes to be. That is looked at when Claude Code is started, before each message
//   (also the one that says a background task ended), after each use of a tool, and when a subagent starts. In a session that has the private files in its
//   folders, as one in the home folder has, not every folder is gone through: only those of the files that a message or a tool names, and those above.
//
//   const guard = createLinkGuard({ limitMs?, max?, restMs? });
//   await guard.look({ roots, places }) -> { found: string | null, loose: string[] } | null     null: it could not be looked through in time
//   await guard.judge({ roots, opened?, places, command, cwd }) -> { reason: string | null, found: boolean }     why a command is asked about, and
//                             whether that is a link that leads there; null: nothing new. `opened`: folders that a rule or an answer let commands read
//   await guard.loaded({ trees, folders, places, skip }) -> { words: string | null, whole: boolean }     loadedWords(), also for every .claude folder
//                             anywhere in `trees`; `whole`: whether there was time to go through all of these
//   guard.close()
//   openedFolders(updates, env) -> string[]   the folders that an answer's permission updates open to the session
//   openedByRules(rules, env) -> string[]     the same for the allow rules of settings
//   loadedWords({ folders, places, skip }) -> string | null     why no session may run there, for the .claude folders of these and of those above them
//   touched(input, home?) -> string[]                what a hook's input names: the file of a tool, or those that a message has after an "@", and
//                             what a command is given
//   createWaiting({ patienceMs?, treeMs? })   which commands run at the same time, and whether a new working tree is being made; see there
//   commandHooks(judge) -> the SDK's `hooks`; judge({ command, cwd, callId? }) -> the reason or null
//   sessionHooks({ judge, waiting, stop }) -> those, and the ones for the rest of the above. `stop(input)`: whether the session has to end now; it
//                             can take its time, and Claude Code waits for it. One that fails counts as yes
//
// Shown with the real Claude Code 2.1.358 (test/private-links-proof.test.js):
// - What a PreToolUse hook of the SDK's options answers counts over an allow rule, over the project's settings (`disableAllHooks` and hooks of its
//   own among them) and in every mode, and it holds for subagents too. "ask" is asked about in "Don't ask" as well, so there it is "deny": the
//   person chose that what would be asked about is refused. A hook that fails would let the command through: `onFailure: "block"`.
// - A command inside the text of a skill or a custom command (!`...`) has a hook of its own, PreSkillShellCommand. "ask" keeps it from running.
// - Where the hook answers nothing, all is as without it.
//
// A project so large, or a disk so slow, that the search does not end in time: a command is asked about unless it is plain, one that is known not
// to go through a link that it does not name (command-text.js). The search goes on meanwhile, so the next command mostly has its answer. A project
// beyond the bound is not searched again for a while. Measured on 200,000 files in 26,000 folders with 19,000 links, as pnpm makes them: 0.75 s the
// first time, 0.25 s before each command after that.
//
// What can bring a link in, or change where one leads, after a command was judged:
// - Making and removing folders and files, which is unasked while file edits are accepted: the search follows every way a link could then go.
// - `mv`, and `cp` with a flag that copies links, once the person let these run: asked about when they can take along a link that could lead there.
// - git, an archive's program or `ln`, once the person let these run: asked about when the same command, or another that still runs, reads files too.
// - A new working tree of the repository, made unasked for EnterWorktree or for an agent: it has what is in a commit, which can be a link that is not in
//   the folder. A command that goes through folders waits until it is there, and it is asked about while such a command still runs.
// Not covered: a link that is made by another program, or by a command the person allowed that runs a project's own code (`npm install`, `make`, a
// script) or a Workflow's agents, while a command that was judged before still runs or in that same command: such code can read the files itself.
// And a hard link (git cannot carry one).
import { Worker } from "node:worker_threads";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { brings, leaves, moves, plain, reads, settled } from "./command-text.js";
import { COMMANDS } from "./private-rules.js";
import { loadedLink, mentions } from "./private-links-search.js";

export { moves, plain };

const LIMIT_MS = 4000;
const REST_MS = 60_000;
const LOADED_MS = 30_000;
const THEM = "the files that hold your Claude login and Undivided's saved keys";
export const UNSEARCHED_WORDS = `This folder is too large or too slow to look through for links that lead to ${THEM}. This command could follow one.`;
export const MOVE_WORDS = `This can move a link. From another folder the link could lead to ${THEM}.`;
export const PAIR_WORDS = `This command can bring in new files and then read them. A link among them could lead to ${THEM}.`;
export const WAIT_WORDS = `Another command still runs here. One can bring in new files and the other read them, and a link among them could lead to ${THEM}.`;
export const TREE_WORDS = `A command that reads files runs while a new working tree is made. A link in that could lead to ${THEM}.`;

/** A path as it is told: from the session's folder, without what would be drawn as something else, and not longer than a line or two. */
function told(found, roots) {
  const root = roots.find((r) => found.startsWith(r + path.sep));
  const p = (root ? path.relative(root, found) : found).replace(/[\p{C}\p{Zl}\p{Zp}\ufffd]/gu, "?");
  return p.length > 200 ? `${p.slice(0, 100)}…${p.slice(-99)}` : p;
}
const linkWords = (found, roots) => `"${told(found, roots)}" can lead a command to ${THEM}.`;
export const LINK_NOTICE = "You are asked about every command here while that is so. In the mode that never asks, each is refused instead. A command you allow can still read them.";
const openWords = (found) => `Your rules or an answer let commands read "${told(found, [])}", and from there one can reach ${THEM}.`;

const real = (p) => {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return null;
  }
};

export function openedFolders(updates = [], env) {
  const folders = updates.filter((u) => u.type === "addDirectories").flatMap((u) => u.directories);
  const rules = updates.filter((u) => u.type === "addRules" && u.behavior === "allow").flatMap((u) => u.rules);
  return [...folders, ...openedByRules(rules.map((r) => `${r.toolName}(${r.ruleContent ?? ""})`), env)];
}

/**
 * "Always allow reading everything in ~/other" is the rule Read(~/other/**). Read(~/other) opens that folder too; a whole path begins with "//", and
 * on Windows C:\x is //c/x. With a star or another sign for "any" before the end, the folder that comes before it is meant here. A rule that names
 * neither ~ nor a whole path opens nothing outside the session's folders.
 */
export function openedByRules(rules, env) {
  return rules.flatMap((rule) => {
    const [, root, rest] = /^(?:Read|Edit)\((\/\/|~\/)(.*)\)$/s.exec(rule) ?? [];
    if (!root) return [];
    const names = rest.split("/");
    const any = names.findIndex((n) => /[*?[]/.test(n.replace(/\\./g, "")));
    const at = (any < 0 ? names : names.slice(0, any)).join("/").replace(/\/$/, "").replace(/\\(.)/g, "$1");
    if (root === "~/") return [path.join(env.HOME || env.USERPROFILE || os.homedir(), at)];
    return [process.platform === "win32" ? at.replace(/^([a-z])(?=\/|$)/i, "$1:\\") : `/${at}`];
  });
}

const loadsWords = (found, folders) => found && `"${told(found, folders.flatMap((r) => [r, real(r) ?? r]))}" leads to ${THEM}. Claude Code would load it as instructions and send it to the model. Undivided runs no session here while it is there.`;
export const PARTLY_WORDS = `This folder is too large or too slow to look through as a whole for .claude folders with links that lead to ${THEM}. Only some of them were looked at. Open it only if you trust it.`;

const LARGE_WORDS = `The .claude folder of this project is too large to look through for links that lead to ${THEM}. Undivided runs no session with it.`;

export function loadedWords({ folders, places, skip }) {
  try {
    return loadsWords(loadedLink({ folders, places, skip }), folders);
  } catch {
    return LARGE_WORDS;
  }
}

export function touched({ cwd, tool_input: of, prompt, tool_name: tool }, home = os.homedir()) {
  const text = String(prompt ?? "");
  // What a command or a skill is given can be put after an "@" in its text.
  const given = tool === "Skill" ? String(of?.args ?? "") : text.startsWith("/") ? text : "";
  const named = [of?.file_path, of?.notebook_path, of?.filePath, of?.path, ...mentions(text), ...(given.match(/[^\s"']+/g) ?? []).slice(0, 100)];
  return [...new Set(named.filter((p) => typeof p === "string" && p && !p.includes("\0")).map((p) => path.resolve(cwd ?? home, p.replace(/^~(?=$|[\\/])/, () => home))))];
}

/** A thread of private-links-search.js: ask(what, ms) -> its answer, or null when there is none in time or the thread failed. */
function searcher() {
  let worker = null;
  let seq = 0;
  const waiting = new Map(); // id -> resolve
  function start() {
    const w = new Worker(new URL("./private-links-search.js", import.meta.url), { execArgv: [] });
    w.unref();
    w.on("message", ({ id, result }) => waiting.get(id)?.(result));
    const gone = () => {
      if (worker !== w) return;
      worker = null;
      for (const answer of [...waiting.values()]) answer(null);
    };
    w.on("error", gone);
    w.on("exit", gone);
    return w;
  }
  return {
    ask: (what, ms) => new Promise((resolve) => {
      const id = ++seq;
      const timer = setTimeout(() => answer(null), ms);
      const answer = (result) => {
        clearTimeout(timer);
        waiting.delete(id);
        resolve(result);
      };
      waiting.set(id, answer);
      worker ??= start();
      worker.postMessage({ id, ...what });
    }),
    end: () => worker?.terminate(),
  };
}

export function createLinkGuard({ limitMs = LIMIT_MS, max, restMs = REST_MS, treeMs } = {}) {
  let closed = false;
  let rests = 0; // until when a project beyond the bound is not searched again
  // Two, because a link that the first follows can lead to a disk that does not answer: the second goes through folders alone.
  const [links, loads] = [searcher(), searcher()];

  const guard = {
    async look({ roots, places }) {
      if (closed || Date.now() < rests) return null;
      const result = await links.ask({ roots, places, max }, limitMs);
      if (result?.tooMany) rests = Date.now() + restMs;
      return result?.tooMany ? null : result;
    },
    async loaded({ trees: all, folders, places, skip }) {
      const trees = all.filter(real);
      const result = closed || !trees.length ? null : await loads.ask({ trees, folders, places, skip, max, ms: treeMs }, LOADED_MS);
      if (!result) return { words: loadedWords({ folders, places, skip }), whole: !trees.length };
      return { words: result.tooMany ? LARGE_WORDS : loadsWords(result.found, [...trees, ...folders]), whole: result.whole };
    },
    async judge({ roots, opened = [], places, command, cwd }) {
      const seen = await guard.look({ roots, places });
      if (seen?.found) return { found: true, reason: linkWords(seen.found, roots.flatMap((r) => [r, real(r) ?? r])) };
      if (!seen && !plain(command, cwd, roots)) return { found: false, reason: UNSEARCHED_WORDS };
      if (seen && moves(command, cwd, seen.loose)) return { found: false, reason: MOVE_WORDS };
      // What a rule or an answer opened is out of the session's own folders: only a command that goes out of them can read there.
      if (opened.length && leaves(command)) {
        const there = await guard.look({ roots: opened, places });
        if (there?.found) return { found: false, reason: openWords(there.found) };
        if (!there) return { found: false, reason: UNSEARCHED_WORDS };
      }
      return { found: false, reason: null };
    },
    close() {
      closed = true;
      links.end();
      loads.end();
    },
  };
  return guard;
}

/**
 * What runs at the same time in one session, so that a command that was judged before does not read what another brings in after.
 *   await waiting.command({ callId, agentId, command, cwd }) -> the reason to ask about it, or null. It counts as running from here on
 *   await waiting.tree({ callId, type })                     -> the same for a call that can make a new working tree
 *   waiting.treeMade(type)        an agent of this type started: its working tree is there
 *   waiting.went(callId, taskId)  the call has its result; with a `taskId` the command goes on in the background until ended(taskId)
 *   waiting.turnEnded(), waiting.clear()
 * Most such pairs are over in a moment, so what comes second waits for the first (`patienceMs`, `treeMs`) before anything is asked.
 */
export function createWaiting({ patienceMs = 3000, treeMs = 20_000 } = {}) {
  const running = new Map(); // callId -> { agentId, taskId, reads, brings, settled }
  const trees = new Map(); // callId -> the agent's type
  let watchers = [];
  const changed = () => watchers.splice(0).forEach((f) => f());
  async function until(done, ms) {
    const end = Date.now() + ms;
    while (!done()) {
      const left = end - Date.now();
      if (left <= 0) return false;
      let timer;
      await new Promise((resolve) => { watchers.push(resolve); timer = setTimeout(resolve, left); });
      clearTimeout(timer);
    }
    return true;
  }
  const others = (callId, is) => ![...running].some(([id, c]) => id !== callId && is(c));
  const drop = (is) => {
    for (const [id, c] of running) if (is(c, id)) running.delete(id);
    changed();
  };
  return {
    async command({ callId, agentId = null, command, cwd }) {
      const it = { agentId, taskId: null, reads: reads(command), brings: brings(command), settled: settled(command, cwd) };
      if (callId) running.set(callId, it);
      if (it.reads && it.brings) return PAIR_WORDS;
      if (it.reads && !it.settled && !(await until(() => !trees.size, treeMs))) return TREE_WORDS;
      const free = await until(() => others(callId, (c) => (it.reads && c.brings) || (it.brings && c.reads)), patienceMs);
      return free ? null : WAIT_WORDS;
    },
    async tree({ callId, type }) {
      const free = await until(() => others(callId, (c) => c.reads && !c.settled), patienceMs);
      trees.set(callId, type);
      return free ? null : TREE_WORDS;
    },
    treeMade(type) {
      const id = [...trees].find(([, t]) => t === type)?.[0] ?? [...trees.keys()][0];
      trees.delete(id);
      changed();
    },
    went(callId, taskId = null) {
      trees.delete(callId);
      const c = running.get(callId);
      if (taskId && c) c.taskId = taskId;
      drop((x, id) => id === callId && !x.taskId);
    },
    ended: (taskId) => drop((c) => c.taskId === taskId),
    turnEnded() {
      trees.clear();
      drop((c) => !c.taskId && !c.agentId);
    },
    clear() {
      trees.clear();
      drop(() => true);
    },
  };
}

const answered = (hookEventName, input, reason) => (reason ? { hookSpecificOutput: { hookEventName, permissionDecision: input.permission_mode === "dontAsk" ? "deny" : "ask", permissionDecisionReason: reason } } : {});

export function commandHooks(judge) {
  const answers = (hookEventName) => async (input) =>
    answered(hookEventName, input, await judge({ command: String(input.tool_input?.command ?? ""), cwd: input.cwd, ...(input.tool_use_id ? { callId: input.tool_use_id, agentId: input.agent_id ?? null } : {}) }));
  const on = (event) => [{ matcher: COMMANDS.join("|"), hooks: [answers(event)], onFailure: "block" }];
  return { PreToolUse: on("PreToolUse"), PreSkillShellCommand: on("PreSkillShellCommand") };
}

const GENERAL = "general-purpose"; // the agent that is started when none is named

export function sessionHooks({ judge, waiting, stop }) {
  const hooks = commandHooks(judge);
  const add = (event, hook, more = {}) => (hooks[event] ??= []).push({ hooks: [hook], onFailure: "block", ...more });
  const ends = async (input) => {
    const ended = { continue: false, stopReason: "The session was ended." };
    try {
      return (await stop(input)) ? ended : {};
    } catch {
      return ended; // Claude Code goes on after a tool whose hook failed
    }
  };
  for (const event of ["UserPromptSubmit", "PreToolUse", "PostToolUse", "PostToolUseFailure", "SubagentStart"]) {
    add(event, async (input) => {
      if (event === "SubagentStart") waiting.treeMade(input.agent_type);
      if (event.startsWith("PostToolUse")) waiting.went(input.tool_use_id, input.tool_response?.backgroundTaskId ?? (input.tool_name === "Monitor" ? input.tool_response?.taskId : null));
      return ends(input);
    });
  }
  // Any agent can have a working tree of its own: its definition says so, and a project can bring one.
  add("PreToolUse", async (input) => answered("PreToolUse", input, await waiting.tree({ callId: input.tool_use_id, type: input.tool_input?.subagent_type || GENERAL })), { matcher: "Agent|Task|EnterWorktree" });
  return hooks;
}
