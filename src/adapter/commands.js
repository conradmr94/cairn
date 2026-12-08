// Slash commands (E2, PLAN-2026-12-07). Pure: no SDK import, no I/O.
//
//   slashName(text) -> string | null         the command a prompt starts with, lower case, no slash
//   checkCommand(text, known?)               throws CliOnlyCommand for a command the requirements keep in the CLI
//   offeredCommands(rows) -> [{ name, description, argumentHint? }]   the SDK's list (`supportedCommands()`), less those
//   cliOnlyNames(rows?, terminal?) -> Set    the blocked names: the list in cli-only-commands.js, any alias the SDK reports for
//                                            one of them, and `terminal` (what the SDK says is terminal-only, below)
//   terminalCommandsOf(initMessage) -> string[]   the `terminal_slash_commands` of a system/init (or an initialization result),
//                                            cleaned; [] when the field is missing or malformed
//   commandPrompt(text) -> string | null     the SDK's XML for a custom command as what was typed ("/name args")
//
// The list comes from the SDK and only from it; cairn adds no command of its own. A typed name the SDK does not report
// is not blocked and not looked up: it is sent as plain text, as Claude Code itself does with it.
import { CLI_ONLY } from "./cli-only-commands.js";

const STATIC = new Set(CLI_ONLY.flatMap((e) => e.names));
const NAME = /^\s*\/([a-z0-9][a-z0-9:_.-]*)(?=\s|$)/i;

/** A command that stays in the Claude Code CLI was typed or picked. `command` is the name typed, without the slash. */
export class CliOnlyCommand extends Error {
  constructor(command) {
    super(`/${command} stays in the Claude Code terminal, so cairn does not send it. Run it there: start claude in a terminal and type /${command}.`);
    this.name = "CliOnlyCommand";
    this.command = command;
  }
}

export function slashName(text) {
  const m = NAME.exec(typeof text === "string" ? text : "");
  return m ? m[1].toLowerCase() : null;
}

const aliasesOf = (row) => (Array.isArray(row?.aliases) ? row.aliases.filter((a) => typeof a === "string") : []);

/** The blocked names: the static list, plus the name and aliases of every reported command that has a blocked name or alias. */
export function cliOnlyNames(rows = [], terminal = []) {
  const out = new Set(STATIC);
  for (const n of Array.isArray(terminal) ? terminal : []) if (typeof n === "string" && /^[a-z0-9][a-z0-9:_.-]*$/i.test(n)) out.add(n.toLowerCase());
  for (const row of Array.isArray(rows) ? rows : []) {
    const all = [row?.name, ...aliasesOf(row)].filter((n) => typeof n === "string").map((n) => n.toLowerCase());
    if (all.some((n) => STATIC.has(n))) for (const n of all) out.add(n);
  }
  return out;
}

/** The commands the SDK says only work in the terminal: `terminal_slash_commands` of its init, as a list of names (junk dropped). */
export function terminalCommandsOf(init) {
  const list = init?.terminal_slash_commands;
  if (!Array.isArray(list)) return [];
  return list.filter((n) => typeof n === "string" && /^[a-z0-9][a-z0-9:_.-]*$/i.test(n)).map((n) => n.toLowerCase());
}

/** Throws CliOnlyCommand if `text` starts with a command that stays in the CLI. `blocked`: cliOnlyNames(...) if the SDK's list is known. */
export function checkCommand(text, blocked = STATIC) {
  const name = slashName(text);
  if (name !== null && blocked.has(name)) throw new CliOnlyCommand(name);
}

/** The SDK's commands as cairn offers them: those that stay in the CLI left out; only name, description and a non-empty hint. */
export function offeredCommands(rows, terminal = []) {
  if (!Array.isArray(rows)) return [];
  const blocked = cliOnlyNames(rows, terminal);
  const out = [];
  for (const row of rows) {
    if (!row || typeof row.name !== "string" || !row.name) continue;
    if ([row.name, ...aliasesOf(row)].some((n) => blocked.has(n.toLowerCase()))) continue;
    const entry = { name: row.name, description: typeof row.description === "string" ? row.description : "" };
    if (typeof row.argumentHint === "string" && row.argumentHint) entry.argumentHint = row.argumentHint;
    out.push(entry);
  }
  return out;
}

const TAG = /<(command-name|command-message|command-args)>([\s\S]*?)<\/\1>/g;

/**
 * What the SDK writes for a custom command (a user row of `<command-name>`, `<command-message>` and `<command-args>`, in
 * the stream's order or the transcript's, with or without indentation) as what the user typed: "/name args". Null when
 * `text` is anything else, so words that merely mention a tag stay the user's.
 */
export function commandPrompt(text) {
  if (typeof text !== "string" || !text.includes("<command-name>")) return null;
  const found = {};
  const rest = text.replace(TAG, (_, tag, body) => {
    if (found[tag] !== undefined) return "x"; // a tag twice is not the SDK's row
    found[tag] = body;
    return "";
  });
  if (rest.trim() || typeof found["command-name"] !== "string") return null;
  const name = found["command-name"].trim();
  if (!/^\/?\S+$/.test(name)) return null;
  const args = (found["command-args"] ?? "").trim();
  const slashed = name.startsWith("/") ? name : `/${name}`;
  return args ? `${slashed} ${args}` : slashed;
}
