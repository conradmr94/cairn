// The kit's (web/kit/): what the agent is doing, and what it asks for, in plain words. No DOM, no network.
//
//   doingWords(state)       -> "It is reading 2023-12.txt."       from the step that is open, or what is being written
//   stepWords(tool, about)  -> the same, for a step known only by its tool and its subject
//   stepLine(item)          -> "Ran npm test", "Reading a.js"    one step of the conversation, on its line
//   stepsWords(steps)       -> "3 steps: read 2, ran 1"
//   nowWords(row)           -> the same, for a row of the server's list that says what it is doing (`now`), or null
//   wantsWords(waitingFor)  -> "wants to change slack.ts"         from the list's own words for what waits
//   askWords(request, cwd)  -> { head, place, outside, note, rows, command, says, told, rest, yes, no }   a tool request: what it wants, what to judge
//                              it by, and what each answer does
//   lineDiff(before, after) -> [{ kind: "add" | "remove" | "same", text }]
//
// Only what the request itself says is said. What the agent says of its own request (`says`) is given as its words, never as fact, and what Claude
// Code says of it (`told`) as Claude Code's. Nothing a tool was given is left out: what has no words of its own is in `rest`, by name. Where a path
// leads is Claude Code's to know (`blockedPath`): a link inside the project can lead out of it, and its own path does not show that.
import { displayName } from "./composer.js";
import { inputParts } from "./format.js";

const base = (p) => String(p ?? "").replace(/[\\/]+$/, "").split(/[\\/]/).at(-1) || String(p ?? "");
const cut = (s, max) => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s);
const one = (s) => displayName(String(s ?? "").replace(/\s+/g, " ").trim());
/** Cut in its middle: how a name begins and how it ends are both what it is known by. */
function middle(s, max) {
  const all = [...s]; // whole characters: a cut never leaves half of one
  return all.length > max ? `${all.slice(0, Math.ceil(max * 0.6)).join("").trimEnd()}…${all.slice(-Math.floor(max * 0.4)).join("").trimStart()}` : s;
}
/** Words that are not Undivided's, in a sentence of its own: inside quotation marks, which nothing in them can close. */
export const quoted = (s, max = Infinity) => `“${middle(String(s), max).replace(/[“”„‟"«»]/g, "'")}”`;
const NAME_MAX = 44;
/** A file by its name. A name that could be read as words (it has a space, or a mark that ends a sentence) is set apart from the sentence it is in. */
const file = (x, or) => {
  if (!x) return or;
  const name = base(one(x));
  return /^[\p{L}\p{N}\p{M}_@+~$%&=#()[\].-]+$/u.test(name) && !/\.$/.test(name) ? middle(name, NAME_MAX) : quoted(name, NAME_MAX);
};

/** Text of more than one line as it may be shown: what would hide or turn it around is made visible, line by line. */
export const visible = (text) => String(text ?? "").split("\n").map((l) => l.split("\t").map(displayName).join("\t")).join("\n");

const inside = (p, cwd) => Boolean(cwd) && (p.startsWith(`${cwd}/`) || p.startsWith(`${cwd}\\`)) && !/(^|[\\/])\.\.([\\/]|$)/.test(p);

/** A path as it is read: relative to the session's folder when it is inside it, whole when it is not. */
export function placeWords(path, cwd) {
  const p = String(path ?? "");
  return displayName(inside(p, cwd) ? p.slice(cwd.length + 1) : p);
}

const DOING = {
  Read: (x) => `It is reading ${file(x, "a file")}.`,
  Edit: (x) => `It is changing ${file(x, "a file")}.`,
  MultiEdit: (x) => `It is changing ${file(x, "a file")}.`,
  NotebookEdit: (x) => `It is changing ${file(x, "a notebook")}.`,
  Write: (x) => `It is writing ${file(x, "a file")}.`,
  Bash: () => "It is running a command.",
  Grep: (x) => (x ? `It is looking for ${quoted(one(x), 40)}.` : "It is searching the files."),
  Glob: () => "It is looking through the folders.",
  WebFetch: () => "It is reading a page on the web.",
  WebSearch: () => "It is searching the web.",
  Agent: (x) => (x ? `It has asked a subagent: ${quoted(one(x), 50)}.` : "It is waiting for a subagent."),
  SendUserFile: () => "It is sending a file to claude.ai.",
  Task: (x) => (x ? `It has asked a subagent: ${quoted(one(x), 50)}.` : "It is waiting for a subagent."),
  TodoWrite: () => "It is keeping its list of tasks.",
  TaskCreate: () => "It is keeping its list of tasks.",
  TaskUpdate: () => "It is keeping its list of tasks.",
};
/** A tool by a name that can be read: an MCP server's tool is "search, from github". */
export function toolName(tool) {
  const m = /^mcp__(.+?)__(.+)$/.exec(String(tool ?? ""));
  if (!m) return displayName(cut(String(tool ?? "") || "a tool", 60));
  const name = one(m[2].replace(/_/g, " ")), from = one(m[1]);
  // The server chose these words: more than a few of them are a sentence, and stand apart from ours.
  return `${name.split(" ").length > 3 || name.length > NAME_MAX ? quoted(name, 60) : name}, from ${/\s/.test(from) || from.length > NAME_MAX ? quoted(from, NAME_MAX) : from}`;
}

/** What a step is, as a sentence, from its tool and what it is about. */
export const stepWords = (tool, about = "") => (DOING[tool] ?? (() => `It is using ${toolName(tool)}.`))(about);

// One step on its own line, done and being done.
const LINE = { Read: ["Read", "Reading"], Edit: ["Changed", "Changing"], MultiEdit: ["Changed", "Changing"], NotebookEdit: ["Changed", "Changing"], Write: ["Wrote", "Writing"], Bash: ["Ran", "Running"], Grep: ["Searched for", "Searching for"], Glob: ["Looked for", "Looking for"], WebFetch: ["Read", "Reading"], WebSearch: ["Searched the web for", "Searching the web for"], Agent: ["Asked a subagent:", "Asking a subagent:"], Task: ["Asked a subagent:", "Asking a subagent:"] };
/**
 * One step in words, from its label ("Bash npm test"): what it did, or is doing. One that failed did not do it: it is said as what it was doing.
 * `how`: "unfinished", its turn was over before it was; "denied", you said no to it, here or on claude.ai.
 */
export function stepLine(item, how = null) {
  const [word, ...rest] = one(item.label).split(" ");
  const about = rest.join(" ");
  const say = Object.hasOwn(LINE, word) && about ? LINE[word] : null;
  const words = /^mcp__/.test(word) ? (about ? `${toolName(word)}: ${about}` : toolName(word)) : say ? `${say[item.ok === true ? 0 : 1]} ${about}` : one(item.label);
  const inside = say ? words[0].toLowerCase() + words.slice(1) : words;
  if (how === "denied") return `${item.answeredAt === "claude.ai" ? "Refused on claude.ai" : "You said no"}: ${inside}`;
  if (how === "unfinished") return say ? `Was ${inside}, not finished` : `${words}, not finished`;
  return words;
}

const CUT_SHORT = /\b(interrupt|cancell?ed|abort)/i;
/**
 * What became of a step that did not work, when that is something else than a failure: "unfinished" when its turn ended first (`over`), "denied" when
 * you said no; else null.
 */
export function stepFate(item, over = false) {
  const result = typeof item.result === "string" ? item.result : Array.isArray(item.result) ? item.result.map((r) => r?.text ?? "").join(" ") : "";
  if (over && (item.ok === null || (item.ok === false && CUT_SHORT.test(result.slice(0, 300))))) return "unfinished";
  return item.ok === false && (item.denied === true || result === NO_WORDS) ? "denied" : null;
}
/** What the agent is told when you say no and no more (src/adapter/answers.js). */
export const NO_WORDS = "Denied by the user.";

// What was done, as a verb the count follows ("read 2"), or as words the count comes before ("2 on its list of tasks").
const DID = { TodoWrite: "# on its list of tasks", TaskCreate: "# on its list of tasks", TaskUpdate: "# on its list of tasks", Agent: "# by a subagent", Task: "# by a subagent", Read: "read", Edit: "changed", MultiEdit: "changed", NotebookEdit: "changed", Write: "wrote", Bash: "ran", Grep: "searched", Glob: "searched", WebSearch: "searched", WebFetch: "read" };
/** Steps that are done, counted in one line: "3 steps: read 2, ran 1". A step is known by its tool, or by the first word of its label. */
export function stepsWords(steps) {
  const n = new Map();
  for (const s of steps) {
    const did = DID[s.tool ?? String(s.label ?? "").split(" ")[0]] ?? "";
    n.set(did, (n.get(did) ?? 0) + 1);
  }
  const all = `${steps.length} ${steps.length === 1 ? "step" : "steps"}`;
  if (n.size === 1 && n.has("")) return all; // nothing is known of any
  const [only] = n.size === 1 ? n.keys() : [];
  if (only?.startsWith("# ")) return `${all} ${only.slice(2)}`; // "6 steps on its list of tasks"
  const words = ([did, k]) => (!did ? `${k} other` : did.startsWith("# ") ? `${k} ${did.slice(2)}` : `${did} ${k}`);
  return `${all}: ${[...n].sort((a, b) => (a[0] ? 0 : 1) - (b[0] ? 0 : 1)).map(words).join(", ")}`;
}

/** The step that is open, or null. */
export function openStep(state) {
  const items = state?.items ?? [];
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i];
    if ((it.agentId ?? null) !== null) continue;
    if (it.type === "prompt") return null;
    if (it.type === "step" && it.ok === null) {
      const [word, ...rest] = String(it.label ?? "").split(" ");
      return { tool: it.tool ?? word, about: rest.join(" "), item: it };
    }
  }
  return null;
}

/** What it is doing at this moment. A turn is under way; anything not known is said as "It is working." */
export function doingWords(state) {
  const step = openStep(state);
  if (step) return stepWords(step.tool, step.about);
  if (state?.live?.text) return "It is writing to you.";
  if (state?.live?.thinking) return "It is thinking.";
  return "It is working.";
}

/** The exact words under it, when there are any worth having: the command that runs. */
export function doingExactly(state) {
  const step = openStep(state);
  return step?.tool === "Bash" && typeof step.item.input?.command === "string" ? one(step.item.input.command) : "";
}

/** What a row of the server's list says it is doing (`now`, "Read src/a.ts"), as a sentence; null when the list does not say. */
export function nowWords(row) {
  const s = one(row?.now);
  if (!s) return null;
  const [tool, ...rest] = s.split(" ");
  if (DOING[tool]) return stepWords(tool, rest.join(" "));
  return /^thinking/i.test(s) ? "It is thinking." : /^writing/i.test(s) ? "It is writing to you." : null;
}

/** What a session wants, from the list's words for what waits ("Edit src/tide/slack.ts"): the end of a sentence that starts with a name. */
export function wantsWords(waitingFor) {
  const s = one(waitingFor);
  if (!s) return "is waiting for your answer";
  const [tool, ...rest] = s.split(" ");
  const x = rest.join(" ");
  if (/^(Edit|MultiEdit|NotebookEdit)$/.test(tool)) return `wants to change ${file(x, "a file")}`;
  if (tool === "Write") return `wants to write ${file(x, "a file")}`;
  if (tool === "Bash") return "wants to run a command";
  if (tool === "WebFetch") return "wants to read a page on the web";
  if (tool === "WebSearch") return "wants to search the web";
  if (tool === "SendUserFile") return "wants to send a file to claude.ai";
  if (/^a plan to approve/i.test(s)) return "has a plan for you to read";
  if (/\?$/.test(s)) return "has a question for you";
  return /^mcp__/.test(tool) ? `wants to use ${toolName(tool)}` : "is waiting for your answer";
}

const MOST = 600; // lines compared; past this the whole of both is given: still true, only longer

/** The lines of a change, by longest common subsequence. */
export function lineDiff(before, after) {
  const a = before ? String(before).split("\n") : [], b = after ? String(after).split("\n") : [];
  if (a.length > MOST || b.length > MOST) return [...a.map((text) => ({ kind: "remove", text })), ...b.map((text) => ({ kind: "add", text }))];
  const n = a.length, m = b.length;
  const t = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) t[i][j] = a[i] === b[j] ? t[i + 1][j + 1] + 1 : Math.max(t[i + 1][j], t[i][j + 1]);
  const out = [];
  let i = 0, j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) {
      out.push({ kind: "same", text: a[i] });
      i++;
      j++;
    } else if (i < n && (j >= m || t[i + 1][j] >= t[i][j + 1])) out.push({ kind: "remove", text: a[i++] });
    else out.push({ kind: "add", text: b[j++] });
  }
  return out;
}

const lines = (n, what) => `${n} ${n === 1 ? "line" : "lines"} ${what}`;
/** Everything a tool was given but what is `known`, by name, as it may be shown. */
export const restOf = (input, ...known) => (input && typeof input === "object" && !Array.isArray(input) ? without(input, ...known) : []);
const without = (input, ...known) => inputParts(Object.fromEntries(Object.entries(input).filter(([k]) => !known.includes(k)))).map(([k, v]) => [displayName(k), visible(v)]);

const TOLD = "It is told no, and goes on from there.";

const absolute = (p) => /^([\\/]|[A-Za-z]:)/.test(p);
const leaves = (p, cwd) => !inside(p, cwd) && p !== cwd && (absolute(p) || /(^|[\\/])\.\.([\\/]|$)/.test(p));

/** Where it would act, when that is not inside the project's folder: by the path it was given, or by where Claude Code found that it leads. "" when it is not known to. */
function outsideWords(path, target, cwd) {
  if (target !== null && target !== path && (!cwd || leaves(target, cwd))) return `This leads outside the project's folder, to ${displayName(target)}. `;
  if (path !== null && cwd && leaves(path, cwd)) return "This is outside the project's folder. ";
  return target !== null && cwd && leaves(target, cwd) ? "This is outside the project's folder. " : "";
}

/**
 * What a tool request wants, in words. `rows` and `command` are the thing itself, whole; `rest` is everything else the tool was given, by name.
 * `outside` is the sentence the note begins with when it leads out of the project's folder, or "".
 * @returns {{ kind: "change" | "command" | "other", head: string, place: string | null, outside: string, note: string, rows: object[] | null,
 *             command: string | null, says: string | null, told: string[], rest: Array<[string, string]>, yes: string, no: string }}
 */
export function askWords(request, cwd = null) {
  const words = asked(request, cwd);
  const target = typeof request?.blockedPath === "string" && request.blockedPath ? request.blockedPath : null;
  const outside = outsideWords(pathOf(request?.input), target, cwd);
  // Claude Code's own words, once each, and not where they only repeat what is shown whole: the file's name, or the command.
  const shown = [words.place, words.command, words.says, request?.tool].filter(Boolean).join("\n");
  const told = [...new Set([request?.description, request?.decisionReason].filter((s) => typeof s === "string").map((s) => visible(s.trim())))].filter((s) => s && !shown.includes(s));
  return { ...words, outside, note: outside + words.note, told };
}

const pathOf = (x) => [x?.file_path, x?.notebook_path].find((p) => typeof p === "string") ?? null;

function asked(request, cwd) {
  const x = request?.input && typeof request.input === "object" && !Array.isArray(request.input) ? request.input : null;
  const path = pathOf(x);
  const where = path === null ? null : placeWords(path, cwd);
  const said = typeof x?.description === "string" && one(x.description) ? one(x.description) : null;

  if (x && path !== null && (request.tool === "Edit" || request.tool === "MultiEdit")) {
    const edits = Array.isArray(x.edits) ? x.edits : [x];
    if (edits.length && edits.every((e) => typeof e?.new_string === "string")) {
      const rows = edits.flatMap((e, k) => [...(k ? [{ kind: "gap", text: "" }] : []), ...lineDiff(e.old_string ?? "", e.new_string)]);
      const plus = rows.filter((r) => r.kind === "add").length, minus = rows.filter((r) => r.kind === "remove").length;
      const counted = [plus ? lines(plus, "added") : "", minus ? (plus ? `${minus} removed` : lines(minus, "removed")) : ""].filter(Boolean).join(", ") || "No line differs";
      return {
        kind: "change", head: `The agent wants to change ${file(path)}.`, place: where,
        note: `${counted}${edits.some((e) => e.replace_all) ? ", everywhere this text is in the file" : ""}. Nothing has changed yet.`,
        rows, command: null, says: said, rest: without(x, "file_path", "old_string", "new_string", "replace_all", "edits", "description"),
        yes: "The change is written, and it goes on.", no: `The file stays as it is. ${TOLD}`,
      };
    }
  }
  if (x && path !== null && request.tool === "Write" && typeof x.content === "string") {
    const rows = lineDiff("", x.content);
    if (x.content.endsWith("\n")) rows.pop(); // the end of the last line is no line of its own: the count is the one an editor gives
    return {
      kind: "change", head: `The agent wants to write ${file(path)}.`, place: where,
      note: `${lines(rows.length, "in all")}. If the file is there already, this replaces it. Nothing has been written yet.`,
      rows, command: null, says: said, rest: without(x, "file_path", "content", "description"),
      yes: "The file is written, and it goes on.", no: `Nothing is written. ${TOLD}`,
    };
  }
  if (x && request.tool === "Bash" && typeof x.command === "string") {
    return {
      kind: "command", head: "The agent wants to run a command.", place: null,
      note: `It would run in ${cwd ? displayName(base(cwd)) : "the project's folder"}, as you. It has not run yet.`,
      rows: null, command: x.command, says: said, rest: without(x, "command", "description"),
      yes: "The command runs now, as you, and it goes on.", no: `The command does not run. ${TOLD}`,
    };
  }
  const rest = inputParts(request?.input).map(([k, v]) => [displayName(k), visible(v)]);
  if (request?.tool === "WebFetch" || request?.tool === "WebSearch") {
    const page = request.tool === "WebFetch";
    return {
      kind: "other", head: page ? "The agent wants to read a page on the web." : "The agent wants to search the web.", place: null, note: "Nothing has been sent yet.",
      rows: null, command: null, says: said, rest: x ? without(x, "description") : rest, yes: page ? "The address is opened, and it reads what comes back." : "The search is made, and it reads what comes back.", no: `Nothing is sent. ${TOLD}`,
    };
  }
  // Claude Code has this tool only while the session is on claude.ai, and always asks here first (src/adapter/private-rules.js).
  if (request?.tool === "SendUserFile" && Array.isArray(x?.files) && x.files.length && x.files.every((f) => typeof f === "string")) {
    const one = x.files.length === 1;
    return {
      kind: "other", head: `The agent wants to send ${one ? file(x.files[0]) : `${x.files.length} files`} to claude.ai.`, place: one ? placeWords(x.files[0], cwd) : null, note: "Nothing has been sent yet.",
      rows: null, command: null, says: said, rest: one ? without(x, "files", "description") : without(x, "description"),
      yes: `${one ? "A copy of it is" : "Copies of them are"} stored on claude.ai, and it goes on.`, no: `Nothing is sent. ${TOLD}`,
    };
  }
  return {
    kind: "other", head: request?.tool ? `The agent wants to use ${toolName(request.tool)}.` : "The agent is asking to go on.", place: null, note: "Nothing has been done yet.",
    rows: null, command: null, says: said, rest: x ? without(x, "description") : rest,
    yes: "It is used just as shown, and it goes on.", no: `It is not used. ${TOLD}`,
  };
}
