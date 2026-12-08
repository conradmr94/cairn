// The common event every parser emits. See docs/plans/PLAN-2026-12-04.md (E1).
//
// Event = {
//   source: "claude" | "codex", sessionId, agentId, parentAgentId | null, ts,
//   kind: "prompt" | "tool" | "tool_result" | "text" | "spawn" | "agent_end" | "turn_end",
//   name | null, detail | null, ok: boolean | null, callId | null,
//   input | null, inputCut,    // prompt, tool, spawn: the full text, capped (see capText)
//   result | null, resultCut   // tool_result: the result text, capped
// }

export const KINDS = ["prompt", "tool", "tool_result", "text", "spawn", "agent_end", "turn_end"];

export function makeEvent(source, ctx, ts, kind, fields = {}) {
  return {
    source,
    sessionId: ctx.sessionId,
    agentId: ctx.agentId ?? "main",
    parentAgentId: ctx.parentAgentId ?? null,
    ts: ts ?? null,
    kind,
    name: fields.name ?? null,
    detail: fields.detail ?? null,
    ok: fields.ok ?? null,
    callId: fields.callId ?? null,
    input: fields.input ?? null,
    inputCut: fields.inputCut ?? false,
    result: fields.result ?? null,
    resultCut: fields.resultCut ?? false,
  };
}

/** The most characters of a step's input or result kept (4 KB for ASCII). */
export const MAX_TEXT = 4096;

/** Cap `text` to MAX_TEXT characters. Returns { text, cut } with text null when there is nothing to keep. */
export function capText(text, max = MAX_TEXT) {
  if (typeof text !== "string" || text === "") return { text: null, cut: false };
  if (text.length <= max) return { text, cut: false };
  let end = max;
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end--; // do not split a surrogate pair
  return { text: text.slice(0, end), cut: true };
}

/** `{ input, inputCut }` fields for an event, from the full text. */
export const inputOf = (text) => {
  const { text: input, cut } = capText(text);
  return { input, inputCut: cut };
};

/** `{ result, resultCut }` fields for an event, from the full text. */
export const resultOf = (text) => {
  const { text: result, cut } = capText(text);
  return { result, resultCut: cut };
};

/** Collapse whitespace and cut to n characters. */
export function clip(text, n = 80) {
  if (typeof text !== "string") return null;
  const s = text.replace(/\s+/g, " ").trim();
  return s ? s.slice(0, n) : null;
}

export function basename(p) {
  if (typeof p !== "string" || !p) return null;
  const parts = p.split(/[\\/]/).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : null;
}

export function firstWord(cmd) {
  if (typeof cmd !== "string") return null;
  const w = cmd.trim().split(/\s+/)[0];
  return w ? basename(w) : null;
}

/**
 * The program a shell command really runs: skips leading `cd …`, env assignments and
 * wrappers (npx, sudo, env, time), and keeps the subcommand for npx/npm/pnpm/yarn/git/cargo/go.
 */
export function commandWord(cmd) {
  if (typeof cmd !== "string") return null;
  const segments = cmd.split(/&&|\|\||;|\n/).map((s) => s.trim()).filter(Boolean);
  const pick = segments.find((s) => !/^(cd|pushd|export|source|set)\b/.test(s)) ?? segments[0];
  if (!pick) return null;
  const words = pick.split(/\s+/).filter((w) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(w));
  while (words.length > 1 && /^(sudo|env|time|nice|exec)$/.test(words[0])) words.shift();
  const head = basename(words[0]);
  if (!head) return null;
  const withSub = new Set(["npx", "npm", "pnpm", "yarn", "bunx", "git", "cargo", "go", "uv", "docker", "gh", "xcrun", "swift"]);
  return withSub.has(head) && words[1] && !words[1].startsWith("-") ? `${head} ${words[1]}` : head;
}

export function safeJson(line) {
  if (typeof line !== "string" || !line.trim()) return null;
  try {
    const v = JSON.parse(line);
    return v && typeof v === "object" ? v : null;
  } catch {
    return null;
  }
}
