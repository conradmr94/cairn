// What a project starts by itself. Its folder can bring hooks, MCP servers and settings that run commands: they start with a session, as you, with
// nobody asked, and they can read your saved keys. So a session does not begin in a folder that brings some before a person has said whether they may
// start. They are asked once for a folder. Where Claude Code was told in the terminal that the folder is trusted, that answer stands.
//
//   const programs = createPrograms({ env?, file? });
//   programs.look(cwd) -> { state, list, more, mark }
//        state   "none"     the folder brings nothing that starts
//                "trusted"  Claude Code has the folder, or one that it is in, down as trusted
//                "yes", "no"  what the person answered for this folder
//                "ask"      it brings something, and nobody has answered
//        list    [{ from, runs }]: the file, and what is started, both as plain text; at most MAX_LIST. `more`: how many are left out
//        mark    stands for all of it, whole. An answer that lets them start names the one that was shown
//   programs.check(cwd) -> state     throws ProgramsAsked for "ask"
//   await programs.answer(cwd, { start, seen }) -> look(cwd)     throws ProgramsAsked when `seen` is not what is there now, ProgramsRefused in words
//
// "No" is not a list of things that are switched off: such a session gets the person's own settings and nothing of the project's (settingSources
// ["user"]). It then has none of the project's settings, skills, commands, agents and CLAUDE.md either, and is told where the last one is. What the
// project's settings hold back still counts (claude.js puts it above): its rules that refuse or ask, and that no session goes to claude.ai.
//
// Seen with the real Claude Code 2.1.358 (test/programs-proof.test.js), in a folder that was never trusted: the hooks of settings.json and of
// settings.local.json run, a BASH_ENV of their `env` runs with every command, each server of .mcp.json starts, also one of a folder above, and so
// does a hook of a skill. A prompt in .claude/scheduled_tasks.json is sent at its time. What settings.local.json allows is allowed, where git does not
// track that file; what settings.json allows is not. A command's or a skill's `allowed-tools` count when it is used. A plugin of the project, and a server that an agent of the project names, start only where the folder is trusted.
//
// What counts is wide on purpose: of settings, each key that is not known to start nothing; of the Markdown files that are loaded from .claude, each
// that could name a hook or a server. Not looked for: a skill further down in the project, which Claude Code loads when a file near it is opened.
// What is found is what is there when a session starts. An answer is for the folder, not for what it held: later changes are not asked about.
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createOwnFile } from "../own-file.js";
import { workingTrees } from "../connections.js";
import { claudeFolder } from "./private-rules.js";

const MAX_LIST = 40;
const MAX_TEXT = 400;
const MAX_FILE = 4 * 1024 * 1024;
const MAX_FILES = 3000; // in the .claude folders that are gone through
const MAX_DEPTH = 8;
const MAX_KEPT = 5000;

/** Settings that start nothing, or that Undivided pins above the project's (connections.js). Any other key counts. */
const QUIET = new Set(["$schema", "model", "fallbackModel", "availableModels", "permissions", "apiKeyHelper", "customHeadersHelper", "outputStyle", "language", "respectGitignore", "cleanupPeriodDays", "attribution", "includeCoAuthoredBy", "includeGitInstructions", "alwaysThinkingEnabled", "effortLevel", "showThinkingSummaries", "spinnerTipsEnabled", "spinnerVerbs", "spinnerTipsOverride", "plansDirectory", "autoMemoryEnabled", "autoMemoryDirectory", "claudeMdExcludes", "companyAnnouncements", "theme", "verbose", "disableAllHooks", "disableRemoteControl", "enableAllProjectMcpServers", "enabledMcpjsonServers", "disabledMcpjsonServers"]);
/** Variables that no program takes a command, a file to load or an address from. Any other counts. */
const QUIET_VARIABLES = /^(NODE_ENV|TZ|LANG|LC_[A-Z]+|CI|DEBUG|FORCE_COLOR|NO_COLOR|MAX_THINKING_TOKENS|CLAUDE_CODE_MAX_OUTPUT_TOKENS|BASH_(DEFAULT|MAX)_TIMEOUT_MS|BASH_MAX_OUTPUT_LENGTH|MCP_TIMEOUT|MCP_TOOL_TIMEOUT|ANTHROPIC_[A-Z_]+)$/;
/** Files that a folder in .claude can bring programs in, whatever it is called. */
const MANIFESTS = new Set(["plugin.json", "hooks.json", ".mcp.json", ".lsp.json", "marketplace.json"]);

export const ASK_WORDS = "This project brings programs of its own, and nobody has said yet whether they may start. Start the session from Undivided's page to be asked.";
export const LATER_WORDS = "This project has programs of its own now, and nobody has said yet whether they may start. Close this session and open it again to be asked.";
export const NO_WORDS = "This project's own programs were not started, as you chose. Its settings, skills and commands are left out too; its rules that refuse or ask still count. More has the way to change that.";
/** For Claude, in a session without them. */
export const NO_PROMPT = "The person chose not to load this project's own Claude Code setup, so its settings, skills, commands and CLAUDE.md were not loaded. If there is a CLAUDE.md in the working folder, read it before you begin: it describes the project.";

export class ProgramsAsked extends Error {
  constructor(cwd, look) {
    super(ASK_WORDS);
    this.name = "ProgramsAsked";
    this.code = "programs";
    this.cwd = cwd;
    this.look = look;
  }
}
export class ProgramsRefused extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = "ProgramsRefused";
    this.status = status;
  }
}

/** Where the answers are kept. With the fake agent (`fake`) in a file of its own, as its connections are. */
export const programsPath = (home = os.homedir(), fake = false) => path.join(home, ".undivided", fake ? "programs-fake.json" : "programs.json");

/** One line, without what would be drawn as something else; one too long keeps its start and its end, and says how much is not shown. */
function told(text) {
  const s = String(text).replace(/\s+/g, " ").replace(/[\p{C}\p{Zl}\p{Zp}\p{DI}\u2800\ufffd]/gu, "?").trim();
  const half = MAX_TEXT / 2;
  return s.length > MAX_TEXT ? `${s.slice(0, half)} … (${s.length - 2 * half} more characters) … ${s.slice(-half)}` : s;
}

/** The text of a file; undefined when there is none, null when it is there and cannot be read (or is no file, or too large to be one of these). */
function read(file) {
  let fd;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0));
    const st = fs.fstatSync(fd);
    return st.isFile() && st.size <= MAX_FILE ? fs.readFileSync(fd, "utf8").replace(/^\uFEFF/, "") : null;
  } catch (e) {
    return e?.code === "ENOENT" || e?.code === "ENOTDIR" ? undefined : null;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}
const parsed = (text) => {
  try {
    const v = JSON.parse(text);
    return v && typeof v === "object" && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
};
const UNREAD = "Undivided cannot read this file, so it cannot say what is in it.";
const filled = (v) => v !== null && v !== undefined && v !== false && v !== "" && !(typeof v === "object" && !Object.keys(v).length);

/** A project can keep a secret of its own in these files. It is not shown: neither what is under such a name, nor what an address has after its path. */
const SECRET = /key|token|secret|pass|credential|auth|cookie/i;
const COMMAND = /(helper|refresh|export|wrapper|command|askpass|_cmd|_sock)$/i; // awsAuthRefresh is a command, whatever its name begins with
/** Variables that say which program runs, or what is loaded into it: of a server's, these are shown with what they are set to. */
const STEERS = /path$|options$|^(ld|dyld|git|npm)_|preload|^(bash_)?env$|askpass$|(command|_cmd|shell|editor|pager|home|startup|rc|config|proxy)$/i;
const HIDDEN = "(not shown)";
const shown = (v) => (typeof v === "string" ? v : JSON.stringify(v, (k, x) => (k && SECRET.test(k) && typeof x !== "object" ? HIDDEN : ["env", "headers"].includes(k) && x && typeof x === "object" ? Object.fromEntries(Object.keys(x).map((n) => [n, HIDDEN])) : x)));
const address = (url) => url.replace(/^([a-z][\w+.-]*:\/\/)[^/?#]*@/i, `$1${HIDDEN}@`).replace(/[?#].*$/s, "?…");

/** The commands in a value of any shape: those of hooks, status lines and servers. */
function commandsOf(v) {
  if (!v || typeof v !== "object") return [];
  const own = typeof v.command === "string" ? [[v.command, ...(Array.isArray(v.args) ? v.args : [])].join(" ")] : typeof v.url === "string" ? [address(v.url)] : [];
  const env = v.env && typeof v.env === "object" ? Object.entries(v.env).map(([k, x]) => `${k}=${STEERS.test(k) && !(SECRET.test(k) && !COMMAND.test(k)) ? shown(x) : HIDDEN}`) : [];
  if (own.length && env.length) own[0] += `, with ${env.join(", ")}`;
  if (typeof v.headersHelper === "string") own.push(`${v.headersHelper} (for its headers)`);
  return [...own, ...Object.values(v).flatMap(commandsOf)];
}

/** Rules that let Claude do something without asking. Those of settings.json count only in a trusted folder; those of settings.local.json do anywhere that git does not track it. */
const LOOKS = /^(Read|Grep|Glob|LS|NotebookRead|TodoWrite|WebSearch)(\([^()]*\))?$/; // these change nothing
const inRules = (rules) => [rules].flat().filter((r) => filled(r) && !(typeof r === "string" && LOOKS.test(r))).map((r) => `Allowed without asking: ${shown(r)}`);
const inLocal = (text) => [...inSettings(text), ...inRules(parsed(text ?? "")?.permissions?.allow)];

/** Prompts that Claude Code sends by itself at a time. */
function inSchedule(text) {
  if (text === null) return [UNREAD];
  const raw = parsed(text);
  if (!raw) return text.trim() ? [UNREAD] : [];
  return Object.values(raw).filter((v) => v && typeof v === "object").flatMap((v) => Object.values(v)).filter(filled).map((x) => `Sent to Claude at a set time: ${typeof x.prompt === "string" ? x.prompt : shown(x)}`);
}

function inSettings(text) {
  if (text === null) return [UNREAD];
  const raw = parsed(text);
  if (!raw) return text.trim() ? [UNREAD] : [];
  return Object.entries({ ...raw, defaultMode: raw.permissions?.defaultMode }).flatMap(([key, value]) => {
    if (key === "defaultMode") return !filled(value) || ["default", "plan", "bypassPermissions"].includes(value) ? [] /* the last is switched off (claude.js) */ : [`Starts in the mode ${shown(value)}, which asks about less`];
    if (QUIET.has(key) || !filled(value)) return [];
    if (key === "hooks" && typeof value === "object") {
      return Object.entries(value).filter(([, v]) => filled(v)).flatMap(([event, v]) => {
        const all = commandsOf(v);
        return all.length ? all.map((c) => `Hook ${event}: ${c}`) : [`Hook ${event}: ${shown(v)}`];
      });
    }
    if (key === "env" && typeof value === "object") return Object.entries(value).filter(([k]) => !QUIET_VARIABLES.test(k)).map(([k, v]) => `Variable ${k}: ${SECRET.test(k) && !COMMAND.test(k) ? HIDDEN : shown(v)}`);
    const all = commandsOf(value);
    return all.length ? all.map((c) => `Setting ${key}: ${c}`) : [`Setting ${key}: ${SECRET.test(key) && !COMMAND.test(key) && typeof value === "string" ? HIDDEN : shown(value)}`];
  });
}

function inServers(text) {
  if (text === null) return [UNREAD];
  const raw = parsed(text);
  if (!raw) return text.trim() ? [UNREAD] : [];
  const servers = raw.mcpServers && typeof raw.mcpServers === "object" ? raw.mcpServers : raw;
  return Object.entries(servers).flatMap(([name, v]) => (commandsOf(v).length ? commandsOf(v) : [shown(v)]).map((c) => `MCP server ${name}: ${c}`));
}

/** Whether what stands at the head of a Markdown file could name a hook or a server, or lets Claude do something without asking. YAML has many ways to write a name, so a doubtful one counts. */
function inHead(text) {
  if (text === null) return [UNREAD];
  const [, head] = /^\s*---[^\n]*\n([\s\S]*?)(?:\n---|$(?![\s\S]))/.exec(text) ?? [];
  if (!head) return [];
  const names = /(?:^|[\s{,"'?])(hooks|mcpServers)["']?\s*:/im.exec(head) ?? /\?\s*["']?(hooks|mcpServers)\b/i.exec(head);
  const odd = /"[^"]*\\/.test(head) || /(?:^|[\s{,])\*[^\s,]+\s*:/m.test(head) || /<<\s*:/.test(head) || /^\s*(?:-\s+)?\?(?:\s|$)/m.test(head);
  // Each place that could be it, since the first may stand in a description. A list that goes on over lines is taken with them, one that is not closed counts.
  const lets = [...head.matchAll(/(?<=^|[\s{,"'])allowed[-_ ]?tools["']?\s*:(?=([^\n]*(?:\n(?:[ \t]+|-)[^\n]*)*))/gi)].flatMap(([, tools]) => (/\[[^\]]*$/.test(tools) ? ["a list that Undivided cannot read"] : [])
    .concat(tools.split(/,(?![^(]*\))|\n\s*-|\s+(?![^(]*\))/).map((x) => x.replace(/^[\s["'-]+|[\s\]"']+$/g, "")).filter((x) => x && !LOOKS.test(x))));
  const out = lets.length ? [`Allowed without asking, when this is used: ${[...new Set(lets)].join(", ")}`] : [];
  // As it is written, from where it begins: which part of it is the command is not for a pattern to say.
  if (names || odd) out.push(`${!names ? "May start a program" : /hooks/i.test(names[1]) ? "Hook, when this is used" : "MCP server, when this is used"}: ${head.slice(names?.index ?? 0).trim()}`);
  return out;
}

/** The folders from `cwd` up to the top. */
function above(cwd) {
  const out = [];
  for (let dir = cwd; ; dir = path.dirname(dir)) {
    out.push(dir);
    if (path.dirname(dir) === dir) return out;
  }
}
const real = (p) => {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return path.resolve(p);
  }
};

export function createPrograms({ env = process.env, file } = {}) {
  const home = env.HOME || env.USERPROFILE || os.homedir();
  const at = file ?? programsPath(home);
  const kept = createOwnFile(at);

  /** What the folder brings: [{ from, runs }], whole. What is in the home folder itself or in the person's own Claude folder is theirs, not a project's. */
  function found(cwd, raws = []) {
    const own = [real(claudeFolder(env)), real(path.join(home, ".claude"))];
    const mine = (dir) => own.includes(real(dir));
    const homeAt = real(home);
    const out = [];
    const say = (where, list) => {
      const rel = path.relative(cwd, where);
      for (const runs of list) out.push({ from: rel.startsWith(path.join("..", "..", "..")) ? where : rel, runs });
    };
    const look = (where, what) => {
      const text = read(where);
      const list = text === undefined ? [] : what(text);
      if (list.length) raws.push(text);
      say(where, list);
    };

    const { top, first } = workingTrees(cwd);
    if (!mine(path.join(cwd, ".claude"))) look(path.join(cwd, ".claude", "settings.json"), inSettings);
    for (const dir of new Set([cwd, top, first].filter(Boolean).map(real))) if (!mine(path.join(dir, ".claude"))) look(path.join(dir, ".claude", "settings.local.json"), inLocal);
    const dirs = above(cwd);
    for (const dir of dirs) if (dir !== homeAt) look(path.join(dir, ".mcp.json"), inServers);

    let files = 0;
    const seen = new Set();
    const apart = []; // the project's other working trees: each is a folder of its own, and nothing in there is loaded
    const ends = []; // unless a link leads to it: the folders that links lead to
    /** Goes through one .claude folder. A link is followed, as Claude Code does; the same folder is gone through once. */
    const walk = (dir, depth) => {
      const id = real(dir);
      if (seen.has(id) || files > MAX_FILES) return;
      seen.add(id);
      let names;
      try {
        names = fs.readdirSync(dir).sort();
      } catch (e) {
        if (e?.code !== "ENOENT" && e?.code !== "ENOTDIR") say(dir, ["Undivided cannot read this folder, so it cannot say what is in it."]);
        return;
      }
      for (const name of names) {
        if (++files > MAX_FILES) return say(dir, ["There is more here than Undivided looks through, so it cannot say what is in it."]);
        const p = path.join(dir, name);
        let st;
        try {
          st = fs.statSync(p);
        } catch {
          continue; // a link that leads nowhere
        }
        if (st.isDirectory()) {
          if (fs.lstatSync(p).isSymbolicLink()) ends.push(real(p));
          if (depth >= MAX_DEPTH) say(p, ["This is further down than Undivided looks, so it cannot say what is in it."]);
          else if (depth === 0 && name === "worktrees" && !fs.lstatSync(p).isSymbolicLink()) apart.push(p);
          else walk(p, depth + 1);
        } else if (/\.md$/i.test(name)) look(p, inHead);
        else if (name.toLowerCase() === "scheduled_tasks.json") look(p, inSchedule);
        else if (MANIFESTS.has(name.toLowerCase())) look(p, (text) => (inServers(text).length ? commandsOf(parsed(text ?? "")).map((c) => `Plugin: ${c}`).concat(["Part of a plugin, which can start programs"]).slice(0, MAX_LIST) : []));
      }
    };
    for (const dir of [...dirs, ...(first ? [first] : [])]) if (!mine(path.join(dir, ".claude"))) walk(path.join(dir, ".claude"), 0);
    const leads = (w) => ends.some((e) => [path.relative(e, w), path.relative(w, e)].some((r) => r === "" || (r.split(path.sep)[0] !== ".." && !path.isAbsolute(r))));
    for (let i; (i = apart.findIndex((w) => leads(real(w)))) >= 0; ) walk(apart.splice(i, 1)[0], 1);
    return out;
  }

  /** Whether Claude Code has the folder, or one that it is in, down as trusted. The home folder and what is above it do not count for what is in it. */
  function trusted(cwd) {
    const raw = parsed(read(path.join(env.CLAUDE_CONFIG_DIR || home, ".claude.json")) ?? "");
    const all = raw?.projects;
    if (!all || typeof all !== "object") return false;
    const over = new Set(above(real(home)));
    return above(cwd).some((dir) => (dir === cwd || !over.has(dir)) && [dir, dir.replaceAll("\\", "/")].some((k) => Object.hasOwn(all, k) && all[k]?.hasTrustDialogAccepted === true));
  }

  /** The answers: { [folder]: { start, at } }. Throws ProgramsRefused when the file is there and does not read. */
  function answers() {
    const text = read(at);
    if (text === undefined) return {};
    const raw = parsed(text ?? "");
    if (raw?.version !== 1) throw new ProgramsRefused(`Your answers in ${at} could not be read. Mend the file, or move it away to be asked again.`, 502);
    return Object.fromEntries(Object.entries(raw.folders ?? {}).filter(([k, v]) => path.isAbsolute(k) && typeof v?.start === "boolean"));
  }

  function look(folder) {
    const cwd = real(folder);
    const raws = [];
    const all = found(cwd, raws);
    const mark = createHash("sha256").update(JSON.stringify([all, raws])).digest("hex"); // the files too: not all that is in them is shown
    const list = all.slice(0, MAX_LIST).map((x) => ({ from: told(x.from), runs: told(x.runs) }));
    let state = "none";
    if (all.length) {
      let given;
      try {
        given = answers();
      } catch {
        given = {}; // a file that does not read lets nothing start: it is asked, and the answer says what is wrong with it
      }
      const said = Object.hasOwn(given, cwd) ? given[cwd].start : null; // what was answered here comes first: a "no" holds in a folder that is trusted, too
      state = said === null ? (trusted(cwd) ? "trusted" : "ask") : said ? "yes" : "no";
    }
    return { state, list, more: all.length - list.length, mark };
  }

  return {
    look,
    check(cwd) {
      const now = look(cwd);
      if (now.state === "ask") throw new ProgramsAsked(cwd, now);
      return now.state;
    },
    async answer(folder, { start, seen } = {}) {
      if (typeof start !== "boolean") throw new ProgramsRefused("Say whether they may start: true or false.");
      const cwd = real(folder);
      const now = look(cwd);
      if (start && seen !== now.mark) throw new ProgramsAsked(cwd, now);
      try {
        await kept.change(() => {
          const { [cwd]: _, ...rest } = answers();
          const all = [...Object.entries(rest), [cwd, { start, at: Date.now() }]].slice(-MAX_KEPT); // the newest stand last
          return `${JSON.stringify({ version: 1, folders: Object.fromEntries(all) }, null, 2)}\n`;
        });
      } catch (e) {
        if (e instanceof ProgramsRefused) throw e;
        throw new ProgramsRefused(`Your answer could not be saved to ${at} (${e?.code ?? "error"}).`, 502);
      }
      return look(cwd);
    },
  };
}
