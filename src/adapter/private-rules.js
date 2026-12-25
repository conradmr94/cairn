// What keeps the agent from reading the files that hold a credential: the Claude login as Claude Code stores it, Undivided's saved keys, its
// password's record, and the lines the person wrote for themselves. Claude Code reads a file inside a session's folder without asking, and
// the home folder is one a session can be started in: a model behind a gateway could then have asked for the login, or for the key of
// another connection, and been sent it, with no request shown.
//
//   privateRules({ env, cwd, connection, user, folders?, file? }) -> { deny: string[], ask: string[] }
//        permission rules for the settings Undivided pins above every other file (claude.js). Rules of all files add up, a refusal wins over
//        any allowance and a question over an allowance, so neither the project's settings nor an "always allow" takes them away.
//        `user` is readUserSettings(), `folders` those that settings add to the session's own, `file` the connections file in use.
//   holdsPrivate({ env, cwd, ... }) -> boolean     whether the session's folders have one of these files in them
//   HOME_WORDS                                     what the person is told then
//   BYPASS_WORDS                                   what they are told when their settings name the mode that asks about nothing
//   sessionFolders({ env, cwd, folders? }) -> string[]            the session's folders, as whole paths
//   privatePlaces(of) -> [folder, pattern][]                      where these files are, and a regular expression for their names there
//   claudeFolder(env) -> string                    the person's own Claude folder
//   COMMANDS                                       the tools that run a command
//   SENDS                                          the tools that send a file of the folder to claude.ai
//
// - deny: Read and Edit of each file, and of what stands beside it with its name in its own (a copy being written, a backup). Claude Code holds
//   to that in its own tools and in the commands it can read a file name in (`cat`, `sed`, a redirect), by whatever link leads there. Edit too:
//   one who can write the connections can send a key to another address.
// - ask: a command that names no such file can still print one (`cat .undivided/*`, `grep -r token .`), and Claude Code runs it unasked when all
//   it reads is inside the session's folders. So when one of those has these files in it every command is asked about. Elsewhere such a command
//   leads out of the folder, and Claude Code asks by itself.
// - A link in the project that leads to one of these folders takes a command there that goes through everything (`grep -R x .`), and Claude Code
//   runs that unasked. No rule can say it: private-links.js looks for such a link before each command. Nor do these rules hold for what Claude Code
//   loads from a .claude folder as instructions (skills, commands, output styles): it looks at those too.
// - ask, in every session: SendUserFile. Claude Code has it only while a session is connected to claude.ai, and uploads a file of the folder with it
//   without a question, also when a setting allows it (test/claude-ai-proof.test.js).
// Shown with the real Claude Code in test/connections-proof.test.js. Not covered: a command the person allows, by a rule of theirs or an answer,
// reads what they can read (in such a folder their rules do not count, and each is asked about); and a hard link, which git cannot carry.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { connectionsPath, holdsCredential } from "../connections.js";
import { oldAuthPath } from "../migrate.js";

export const HOME_WORDS = "This session can reach the files that hold your Claude login and Undivided's saved keys. The agent may not open them, and you are asked about every command here. In the mode that never asks, each is refused instead. A command you allow can still read them.";

export const BYPASS_WORDS = "Your Claude Code settings start sessions in bypass mode, which asks about nothing. Undivided does not use that mode, so this session asks as usual.";

export const COMMANDS = ["Bash", "PowerShell", "Monitor"]; // the tools that run one
export const SENDS = ["SendUserFile"];

const homeOf = (env) => env.HOME || env.USERPROFILE || os.homedir();
/** The person's own Claude folder, where Claude Code keeps its login. */
export const claudeFolder = (env) => env.CLAUDE_CONFIG_DIR || path.join(homeOf(env), ".claude");
const real = (p) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return p;
  }
};

/** Part of a path, with what would mean something in a pattern or in a rule escaped. */
const escaped = (p) => p.replace(/[[\]!#?*]/g, "\\$&").replace(/[\\()]/g, "\\$&");

/** The files, each as [folder, name, begins?]; a name can have a star in it. `begins`: the plain text that it is, where it was escaped. */
function privateFiles({ env, connection, user, file }) {
  const home = homeOf(env);
  const claude = claudeFolder(env);
  const files = [[claude, ".credentials.json*"], [home, ".claude.json*"], [claude, ".claude.json*"], [path.join(claude, "backups"), "**"]];
  for (const dir of new Set([path.join(home, path.basename(path.dirname(connectionsPath()))), ...(file ? [path.dirname(file)] : [])])) {
    for (const name of ["connections*.json*", "auth.json*", "lines*.json*", "programs*.json*"]) files.push([dir, name]);
  }
  files.push([path.join(home, path.relative(os.homedir(), path.dirname(oldAuthPath()))), "auth.json*"]);
  // A link (a folder of settings kept elsewhere): the file it leads to is the one that holds the keys.
  for (const [dir, name] of [...files]) {
    if (name === "**") continue;
    const plain = path.join(dir, name.replaceAll("*", ""));
    const to = real(plain);
    if (to !== plain && to !== path.join(real(dir), path.basename(plain))) files.push([path.dirname(to), `${escaped(path.basename(to))}*`, path.basename(to)]);
  }
  // With the login the person's settings are the session's own; to a saved connection's address a credential in them does not belong.
  if (!["login", "cloud"].includes(connection?.kind) && holdsCredential(user)) files.push([claude, "settings.json"]);
  return files.flatMap(([dir, ...name]) => [...new Set([dir, real(dir)])].map((d) => [d, ...name]));
}

const literal = (s) => s.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
export const privatePlaces = (of) => privateFiles(of).map(([dir, name, begins]) => [dir, begins ? `^${literal(begins)}` : `^${name.split(/\*+/).map(literal).join(".*")}$`]);

const within = (dir, of) => {
  const rel = path.relative(of, dir);
  return rel === "" || (!path.isAbsolute(rel) && rel.split(path.sep)[0] !== "..");
};

/** A path as a permission rule has it: from the home folder where it is in it, else whole. */
function rulePath(dir, name, home) {
  const written = (p) => p.split(path.sep).map(escaped).join("/");
  if (within(dir, home)) return `~/${[written(path.relative(home, dir)), name].filter(Boolean).join("/")}`;
  const drive = /^([a-z]):/i.exec(dir); // Windows: C:\x is //c/x
  return `/${written(drive ? `/${drive[1].toLowerCase()}${dir.slice(2)}` : dir).replace(/\/$/, "")}/${name}`;
}

/** A project's own rules that refuse or ask (connections.js, `limits`), for settings that are not the project's: { deny, ask }. */
export function limitRules(project, env) {
  const all = project.map((s) => s.limits).filter(Boolean);
  const whole = (root) => (rule) => rule.replace(/^(\w+)\(\/(?!\/)(.*)\)$/s, (r, tool, rest) => (["Read", "Edit", "Write", "NotebookEdit", "Glob", "Grep"].includes(tool) ? `${tool}(${rulePath(root, rest, homeOf(env))})` : r));
  return { deny: all.flatMap((l) => l.deny.map(whole(l.root))), ask: all.flatMap((l) => l.ask.map(whole(l.root))) };
}

export const sessionFolders = ({ env, cwd, folders = [] }) => [cwd, ...folders.map((d) => path.resolve(cwd, d.replace(/^~(?=$|[\\/])/, () => homeOf(env))))];

export function holdsPrivate({ cwd, folders, ...of }) {
  if (!cwd) return false;
  const here = sessionFolders({ env: of.env, cwd, folders }).flatMap((d) => [d, real(d)]);
  return privateFiles(of).some(([dir]) => here.some((c) => within(dir, c)));
}

export function privateRules({ cwd, ...of }) {
  const home = homeOf(of.env);
  const paths = [...new Set(privateFiles(of).map(([dir, name]) => rulePath(dir, name, home)))];
  return { deny: paths.flatMap((p) => [`Read(${p})`, `Edit(${p})`]), ask: [...SENDS, ...(holdsPrivate({ cwd, ...of }) ? COMMANDS : [])] };
}
