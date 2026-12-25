// Answers to what an agent asks of the user: the one place that decides what an answer may say and
// what the SDK is given back. Both adapters (claude.js, fake.js) and the session server's checks use
// it, so a refusal reads the same wherever it is made. Pure: no I/O, no imports, browser-safe.
//
//   describeSuggestions(sdkList) -> { shown, raw }
//       shown: [{ kind, label, destination, where }]   what a page is told, in plain words
//       raw:   the SDK's own objects, same order       what stays server-side and is echoed on a pick
//     Only suggestions Undivided can describe are offered: addRules, addDirectories, and setMode to
//     default, acceptEdits or plan, each with a known destination. A bypass mode, another kind of
//     change, another mode, an unknown destination or junk is left out, so indexes follow `shown`.
//   normalizeQuestions(input) -> [{ question, header, options: [{ label, description }], multiSelect }]
//   resolveAnswer(spec, answer) -> the SDK's permission result, or throws AnswerRefused
//       spec: { type: "tool" | "question" | "plan", input, questions, suggestions (the raw list) }
//       answer: { allow: true, answers?, choice?, mode? } | { allow: false, message? }
//   cleanAnswer(answer) -> the same answer with only the fields that can mean something
//
// The rules:
// - A question is allowed only with an answer for every question: text, or for a multi-select a
//   list of text (joined with ", "). Free text is any text. An answer for a question nobody asked is refused.
// - `choice` is an index into the request's suggestions; exactly that raw suggestion is returned as
//   `updatedPermissions`. Anything that is not such an index is refused. With no `choice` nothing is
//   ever returned for a tool, whatever else the answer carries.
// - `mode` ("acceptEdits" only) is for approving a plan: it becomes a setMode update for the session. A plan approved with none goes on in the
//   mode that asks before it acts: left alone, Claude Code would go back to the mode from before the plan, and that may write without asking.
// - A refusal may carry a message and nothing else. For a plan the message is framed the way the
//   model was seen to follow; it is a plain deny, never an interrupt.
// - An answer that is refused changes nothing: the request stays open.

export class AnswerRefused extends Error {
  constructor(message) {
    super(message);
    this.name = "AnswerRefused";
  }
}

const refuse = (message) => new AnswerRefused(message);

const WHERE = {
  session: "this session only",
  cliArg: "this session only",
  localSettings: "this project, only for you (.claude/settings.local.json)",
  projectSettings: "this project, shared with the team (.claude/settings.json)",
  userSettings: "all your projects (your user settings)",
};

const VERB = { allow: "Always allow", deny: "Always refuse", ask: "Always ask before using" };
const MODE_LABEL = { acceptEdits: "Accept file edits without asking", plan: "Switch to plan mode", default: "Ask before acting" };

const isText = (v) => typeof v === "string";

const STAR = /(?<!\\)\*/; // a star that stands for anything; one after a backslash is only a star

/** What a rule for commands lets through. Claude Code writes "npm test *" (before: "npm test:*") for every command that begins with npm test. */
function commandWords(content) {
  if (/^:?\*$/.test(content)) return "any command";
  const start = /^(.*\S)(?::\*| \*)$/s.exec(content)?.[1];
  if (start && !STAR.test(start)) return `commands starting with "${start}"`;
  return STAR.test(content) ? `commands that match "${content}", where * stands for anything` : `the command "${content}"`;
}

// Not a command: what Claude Code (from 2.1.340) offers for `mv` while edits are accepted. It lets every later `mv` inside the session's folders through,
// and only in that mode; one that leads out of them or to a protected file is asked about as before.
const MOVES = "mv files and folders in Accept edits this session";

/** What a rule about a tool allows, in words that are as wide as the rule is; null for one that names no tool. */
function ruleWords(rule, destination) {
  const tool = isText(rule?.toolName) && rule.toolName ? rule.toolName : null;
  if (!tool) return null;
  const content = isText(rule.ruleContent) && rule.ruleContent ? rule.ruleContent : null;
  if (tool === "Bash" && content === MOVES && destination === "session") return "moving and renaming files in this session's folders (mv), while file edits are accepted without asking";
  if (tool === "Bash" || tool === "PowerShell") return commandWords(content ?? "*");
  if (!content) return tool;
  const folder = tool === "Read" || tool === "Edit" ? /^(?:\/(\/.*)|(~.*))\/\*\*$/.exec(content) : null; // "//" begins a whole path
  if (folder && !STAR.test(folder[1] ?? folder[2])) return `${tool === "Read" ? "reading" : "changing"} everything in ${folder[1] ?? folder[2]}`;
  if (tool === "WebFetch" && content.startsWith("domain:")) return `fetching from ${content.slice(7)}`;
  return `${tool} (${content})`;
}

function describeOne(s) {
  if (!s || typeof s !== "object" || !isText(s.destination) || !Object.hasOwn(WHERE, s.destination)) return null;
  const destination = s.destination;
  const where = WHERE[destination];
  switch (s.type) {
    case "addRules": {
      const verb = isText(s.behavior) && Object.hasOwn(VERB, s.behavior) ? VERB[s.behavior] : null;
      const words = Array.isArray(s.rules) ? s.rules.map((r) => ruleWords(r, destination)) : [];
      if (!verb || !words.length || words.some((w) => !w)) return null;
      return { kind: "rule", label: `${verb} ${words.join(" and ")}`, destination, where };
    }
    case "addDirectories": {
      const dirs = Array.isArray(s.directories) ? s.directories : [];
      if (!dirs.length || !dirs.every((d) => isText(d) && d)) return null;
      return { kind: "directory", label: `Allow access to the ${dirs.length === 1 ? "folder" : "folders"} ${dirs.join(", ")}`, destination, where };
    }
    case "setMode": {
      const label = isText(s.mode) && Object.hasOwn(MODE_LABEL, s.mode) ? MODE_LABEL[s.mode] : null;
      return label ? { kind: "mode", label, destination, where } : null; // bypass and every other mode: never offered
    }
    default:
      return null;
  }
}

export function describeSuggestions(list) {
  const shown = [];
  const raw = [];
  for (const s of Array.isArray(list) ? list : []) {
    const d = describeOne(s);
    if (!d) continue;
    shown.push(d);
    raw.push(s);
  }
  return { shown, raw };
}

export function normalizeQuestions(input) {
  const list = Array.isArray(input?.questions) ? input.questions : [];
  return list
    .filter((q) => q && isText(q.question) && q.question)
    .map((q) => ({
      question: q.question,
      header: isText(q.header) ? q.header : "",
      options: (Array.isArray(q.options) ? q.options : [])
        .filter((o) => o && isText(o.label))
        .map((o) => ({ label: o.label, description: isText(o.description) ? o.description : "" })),
      multiSelect: q.multiSelect === true,
    }));
}

const has = (answer, key) => answer[key] !== undefined && answer[key] !== null;

/** The answers for a question, one text per question, in the order asked. */
function checkAnswers(questions, answers) {
  if (!questions.length) throw refuse("This question has nothing to answer; decline it instead.");
  if (answers === undefined || answers === null) throw refuse(`Answer every question: "${questions[0].question}" has no answer.`);
  if (!answers || typeof answers !== "object" || Array.isArray(answers)) throw refuse("answers must be an object with one answer for each question.");
  const known = new Set(questions.map((q) => q.question));
  for (const key of Object.keys(answers)) if (!known.has(key)) throw refuse(`"${key}" is not one of the questions.`);
  const out = {};
  for (const q of questions) {
    const v = answers[q.question];
    const missing = () => refuse(`Answer every question: "${q.question}" has no answer.`);
    if (v === undefined || v === null) throw missing();
    if (isText(v)) {
      if (!v.trim()) throw missing();
      out[q.question] = v.trim();
    } else if (Array.isArray(v)) {
      if (!v.length) throw missing();
      if (!v.every(isText)) throw refuse(`The answer to "${q.question}" must be text or a list of text.`);
      const picks = v.map((x) => x.trim());
      if (picks.some((x) => !x)) throw missing();
      if (picks.length > 1 && !q.multiSelect) throw refuse(`"${q.question}" takes one answer, not several.`);
      out[q.question] = picks.join(", ");
    } else {
      throw refuse(`The answer to "${q.question}" must be text or a list of text.`);
    }
  }
  return out;
}

/** The plan's change request in the words the model was seen to follow. */
function framePlanChanges(message) {
  const m = message.trim();
  return `The user wants changes to the plan before approving it. Their feedback: ${/[.!?]$/.test(m) ? m : `${m}.`} Revise the plan and ask for approval again.`;
}

function denyMessage(type, message) {
  const m = isText(message) ? message.trim() : "";
  if (type === "plan") return m ? framePlanChanges(m) : "The user did not approve this plan. Make no changes, and wait for the user to say what to do next.";
  if (type === "question") return m || "The user chose not to answer this question.";
  return m || "Denied by the user.";
}

export function resolveAnswer(spec, answer) {
  if (!answer || typeof answer !== "object" || typeof answer.allow !== "boolean") throw refuse("An answer must say allow: true or allow: false.");
  if (answer.message !== undefined && answer.message !== null && !isText(answer.message)) throw refuse("message must be text.");
  const type = spec.type === "question" || spec.type === "plan" ? spec.type : "tool";

  if (!answer.allow) {
    for (const k of ["answers", "choice", "mode"]) if (has(answer, k)) throw refuse(`A refusal cannot carry ${k}.`);
    return { behavior: "deny", message: denyMessage(type, answer.message) };
  }

  if (has(answer, "answers") && type !== "question") throw refuse("answers are only for questions.");
  if (has(answer, "mode") && type !== "plan") throw refuse("A mode can only be chosen when approving a plan.");

  let updatedInput = spec.input;
  if (type === "question") updatedInput = { ...spec.input, answers: checkAnswers(spec.questions ?? [], answer.answers) };

  const result = { behavior: "allow", updatedInput };

  if (has(answer, "choice")) {
    const offered = Array.isArray(spec.suggestions) ? spec.suggestions : [];
    const i = answer.choice;
    if (!Number.isInteger(i) || i < 0 || i >= offered.length) {
      throw refuse(offered.length ? `choice must be the number of one of the ${offered.length} suggestions (0 to ${offered.length - 1}).` : "This request offers no suggestion to choose.");
    }
    result.updatedPermissions = [offered[i]];
  }

  if (has(answer, "mode")) {
    if (answer.mode !== "acceptEdits") throw refuse('A plan can be approved with mode "acceptEdits" or with no mode.');
    result.updatedPermissions = [{ type: "setMode", mode: "acceptEdits", destination: "session" }];
  } else if (type === "plan") result.updatedPermissions = [{ type: "setMode", mode: "default", destination: "session" }];
  return result;
}

/** Only the fields that mean something for this answer; used where an answer is passed on. */
export function cleanAnswer(answer) {
  if (!answer || typeof answer !== "object") return answer;
  if (!answer.allow) return { allow: false, ...(isText(answer.message) && answer.message ? { message: answer.message } : {}) };
  const out = { allow: true };
  for (const k of ["answers", "choice", "mode"]) if (has(answer, k)) out[k] = answer[k];
  return out;
}
