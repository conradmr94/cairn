// The kit's (web/kit/): what the agent is doing, and what it asks for, in plain words. No DOM, no network.
//
//   doingWords(state)       -> "It is reading 2023-12.txt."       from the step that is open, or what is being written
//   stepWords(tool, about)  -> the same, for a step known only by its tool and its subject
//   stepLine(item)          -> "Ran npm test", "Reading a.js"    one step of the conversation, on its line
//   stepsWords(steps)       -> "3 steps: read 2, ran 1"
//   nowWords(row)           -> the same, for a row of the server's list that says what it is doing (`now`), or null
//   wantsWords(waitingFor)  -> "wants to change slack.ts"         from the list's own words for what waits
//   askWords(request, cwd)  -> { head, place, note, rows, command, says, rest, yes, no }   a tool request: what it wants, what to judge it by, and what
//                              each answer does
//   lineDiff(before, after) -> [{ kind: "add" | "remove" | "same", text }]
//
// Only what the request itself says is said. What the agent says of its own request (`says`) is given as its words, never as fact. Nothing a tool
// was given is left out: what has no words of its own is in `rest`, by name.
import { displayName } from "./composer.js";
import { inputParts } from "./format.js";

const base = (p) => String(p ?? "").replace(/[\\/]+$/, "").split(/[\\/]/).at(-1) || String(p ?? "");
const cut = (s, max) => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s);
const one = (s) => displayName(String(s ?? "").replace(/\s+/g, " ").trim());
const file = (x, or) => (x ? displayName(base(one(x))) : or);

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
  Grep: (x) => (x ? `It is looking for “${cut(one(x), 40)}”.` : "It is searching the files."),
  Glob: () => "It is looking through the folders.",
  WebFetch: () => "It is reading a page on the web.",
  WebSearch: () => "It is searching the web.",
  Agent: (x) => (x ? `It has asked a subagent: ${cut(one(x), 50)}.` : "It is waiting for a subagent."),
  Task: (x) => (x ? `It has asked a subagent: ${cut(one(x), 50)}.` : "It is waiting for a subagent."),
  TodoWrite: () => "It is keeping its list of tasks.",
  TaskCreate: () => "It is keeping its list of tasks.",
  TaskUpdate: () => "It is keeping its list of tasks.",
};
/** A tool by a name that can be read: an MCP server's tool is "search, from github". */
export function toolName(tool) {
  const m = /^mcp__(.+?)__(.+)$/.exec(String(tool ?? ""));
  return displayName(m ? `${m[2].replace(/_/g, " ")}, from ${m[1]}` : String(tool ?? "") || "a tool");
}

/** What a step is, as a sentence, from its tool and what it is about. */
export const stepWords = (tool, about = "") => (DOING[tool] ?? (() => `It is using ${toolName(tool)}.`))(about);

// One step on its own line, done and being done.
const LINE = { Read: ["Read", "Reading"], Edit: ["Changed", "Changing"], MultiEdit: ["Changed", "Changing"], NotebookEdit: ["Changed", "Changing"], Write: ["Wrote", "Writing"], Bash: ["Ran", "Running"], Grep: ["Searched for", "Searching for"], Glob: ["Looked for", "Looking for"], WebFetch: ["Read", "Reading"], WebSearch: ["Searched the web for", "Searching the web for"], Agent: ["Asked a subagent:", "Asking a subagent:"], Task: ["Asked a subagent:", "Asking a subagent:"] };
/** One step in words, from its label ("Bash npm test"): what it did, or is doing. One that failed did not do it: it is said as what it was doing. */
export function stepLine(item) {
  const [word, ...rest] = one(item.label).split(" ");
  const about = rest.join(" ");
  if (/^mcp__/.test(word)) return about ? `${toolName(word)}: ${about}` : toolName(word);
  const say = Object.hasOwn(LINE, word) && about ? LINE[word] : null;
  return say ? `${say[item.ok === true ? 0 : 1]} ${about}` : one(item.label);
}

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
const without = (input, ...known) => inputParts(Object.fromEntries(Object.entries(input).filter(([k]) => !known.includes(k)))).map(([k, v]) => [displayName(k), visible(v)]);

const TOLD = "It is told no, and goes on from there.";

/**
 * What a tool request wants, in words. `rows` and `command` are the thing itself, whole; `rest` is everything else the tool was given, by name.
 * @returns {{ kind: "change" | "command" | "other", head: string, place: string | null, note: string, rows: object[] | null, command: string | null,
 *             says: string | null, rest: Array<[string, string]>, yes: string, no: string }}
 */
export function askWords(request, cwd = null) {
  const x = request?.input && typeof request.input === "object" && !Array.isArray(request.input) ? request.input : null;
  const path = typeof x?.file_path === "string" ? x.file_path : typeof x?.notebook_path === "string" ? x.notebook_path : null;
  const where = path === null ? null : placeWords(path, cwd);
  const outside = path !== null && Boolean(cwd) && !inside(path, cwd) && /^([\\/]|[A-Za-z]:)|\.\./.test(path) ? "This is outside the project's folder. " : "";
  const said = typeof x?.description === "string" && one(x.description) ? one(x.description) : null;

  if (x && path !== null && (request.tool === "Edit" || request.tool === "MultiEdit")) {
    const edits = Array.isArray(x.edits) ? x.edits : [x];
    if (edits.length && edits.every((e) => typeof e?.new_string === "string")) {
      const rows = edits.flatMap((e, k) => [...(k ? [{ kind: "gap", text: "" }] : []), ...lineDiff(e.old_string ?? "", e.new_string)]);
      const plus = rows.filter((r) => r.kind === "add").length, minus = rows.filter((r) => r.kind === "remove").length;
      const counted = [plus ? lines(plus, "added") : "", minus ? (plus ? `${minus} removed` : lines(minus, "removed")) : ""].filter(Boolean).join(", ") || "No line differs";
      return {
        kind: "change", head: `It wants to change ${file(path)}.`, place: where,
        note: `${counted}${edits.some((e) => e.replace_all) ? ", everywhere this text is in the file" : ""}. ${outside}Nothing has changed yet.`,
        rows, command: null, says: said, rest: without(x, "file_path", "old_string", "new_string", "replace_all", "edits", "description"),
        yes: "The change is written, and it goes on.", no: `The file stays as it is. ${TOLD}`,
      };
    }
  }
  if (x && path !== null && request.tool === "Write" && typeof x.content === "string") {
    const rows = lineDiff("", x.content);
    return {
      kind: "change", head: `It wants to write ${file(path)}.`, place: where,
      note: `${lines(rows.length, "in all")}. If the file is there already, this replaces it. ${outside}Nothing has been written yet.`,
      rows, command: null, says: said, rest: without(x, "file_path", "content", "description"),
      yes: "The file is written, and it goes on.", no: `Nothing is written. ${TOLD}`,
    };
  }
  if (x && request.tool === "Bash" && typeof x.command === "string") {
    return {
      kind: "command", head: "It wants to run a command.", place: null,
      note: `It would run in ${cwd ? displayName(base(cwd)) : "the project's folder"}, as you. It has not run yet.`,
      rows: null, command: x.command, says: said, rest: without(x, "command", "description"),
      yes: "The command runs now, as you, and it goes on.", no: `The command does not run. ${TOLD}`,
    };
  }
  const rest = inputParts(request?.input).map(([k, v]) => [displayName(k), visible(v)]);
  if (request?.tool === "WebFetch" || request?.tool === "WebSearch") {
    const page = request.tool === "WebFetch";
    return {
      kind: "other", head: page ? "It wants to read a page on the web." : "It wants to search the web.", place: null, note: "Nothing has been sent yet.",
      rows: null, command: null, says: null, rest, yes: page ? "The address is opened, and it reads what comes back." : "The search is made, and it reads what comes back.", no: `Nothing is sent. ${TOLD}`,
    };
  }
  return {
    kind: "other", head: request?.tool ? `It wants to use ${toolName(request.tool)}.` : "It is asking to go on.", place: null, note: "Nothing has been done yet.",
    rows: null, command: null, says: typeof request?.description === "string" && one(request.description) ? one(request.description) : null, rest,
    yes: "It is used just as shown, and it goes on.", no: `It is not used. ${TOLD}`,
  };
}
