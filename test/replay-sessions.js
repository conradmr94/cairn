// Test support: the SDK's session readers (listSessions, getSessionMessages, listSubagents,
// getSubagentMessages) over transcripts held in memory. It reads no file and never looks at
// ~/.claude, and it has no writing function at all, so an adapter that reaches for one fails.
//
//   const sdk = createReplaySessions({ sessions: [{
//     sessionId, cwd, rows,            rows: the transcript's rows (the fixtures' transcript.jsonl, parsed)
//     subagents: { [agentId]: rows },  the subagent transcripts
//     lastModified?,                   ms since the epoch; default: the time of the last row
//     customTitle?, summary?          copied into the listing when given
//   }], scramble?, defaultLimit? });
//   const adapter = createAdapter({ query, sessions: sdk, env: {} });
//   sdk.calls  [{ name, args }] in the order the adapter called the readers
//
// What the readers return follows docs/sdk-findings.md ("Third spike", past sessions): the main
// conversation's user and assistant rows without the ones marked isMeta, each as
// { type, uuid, session_id, message, parent_tool_use_id, parent_agent_id, timestamp }; a subagent's
// own rows the same way; the listing newest first, in the SDK's field names. The listing is
// returned oldest first when `scramble` is set, so a test can tell whether the adapter sorts.
// Like the real SDK, listSessions returns at most 300 entries unless it is given a `limit` (the default
// can be changed with `defaultLimit`), and takes `offset` The
// listing has only the fields the real one has: no `entrypoint`, so nothing here says where a session
// was started.
import fs from "node:fs";

/** Parse a transcript fixture (one JSON row per line). */
export function readRows(url) {
  return fs.readFileSync(url, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
}

const textOf = (content) =>
  typeof content === "string" ? content : Array.isArray(content) ? content.filter((b) => b?.type === "text").map((b) => b.text).join("") : "";

function messages(rows) {
  return rows
    .filter((r) => (r.type === "user" || r.type === "assistant") && r.isMeta !== true)
    .map((r) => ({
      type: r.type,
      uuid: r.uuid ?? null,
      session_id: r.sessionId ?? null,
      message: r.message,
      parent_tool_use_id: null,
      parent_agent_id: null,
      timestamp: r.timestamp ?? null,
    }));
}

export function createReplaySessions({ sessions, scramble = false, defaultLimit = 300 }) {
  const byId = new Map(sessions.map((s) => [s.sessionId, s]));
  const calls = [];
  const note = (name, args) => calls.push({ name, args });

  const entryOf = (s) => {
    const firstPrompt = textOf(s.rows.find((r) => r.type === "user" && r.isMeta !== true)?.message?.content);
    const stamps = s.rows.map((r) => Date.parse(r.timestamp)).filter(Number.isFinite);
    return {
      sessionId: s.sessionId,
      summary: s.summary ?? s.customTitle ?? firstPrompt,
      lastModified: s.lastModified ?? Math.max(...stamps),
      fileSize: 1,
      ...(s.customTitle ? { customTitle: s.customTitle } : {}),
      firstPrompt,
      cwd: s.cwd,
    };
  };

  return {
    calls,

    async listSessions(options = {}) {
      note("listSessions", [options]);
      const list = sessions.filter((s) => !options.dir || s.cwd === options.dir).map(entryOf);
      list.sort((a, b) => (scramble ? a.lastModified - b.lastModified : b.lastModified - a.lastModified));
      const offset = options.offset ?? 0;
      return list.slice(offset, offset + (options.limit ?? defaultLimit));
    },

    async getSessionMessages(sessionId, options = {}) {
      note("getSessionMessages", [sessionId, options]);
      const s = byId.get(sessionId);
      return s ? messages(s.rows) : [];
    },

    async listSubagents(sessionId, options = {}) {
      note("listSubagents", [sessionId, options]);
      return Object.keys(byId.get(sessionId)?.subagents ?? {});
    },

    async getSubagentMessages(sessionId, agentId, options = {}) {
      note("getSubagentMessages", [sessionId, agentId, options]);
      const rows = byId.get(sessionId)?.subagents?.[agentId];
      return rows ? messages(rows) : [];
    },
  };
}

/** A transcript built in a test: rows for the given prompts, replies and steps, in the shape the fixtures have. */
export function makeRows({ sessionId, cwd = "/scratch/work", model = "claude-haiku-5-5", start = "2026-12-07T01:00:00.000Z", turns }) {
  const rows = [];
  let n = 0;
  const at = () => new Date(Date.parse(start) + 1000 * ++n).toISOString();
  const base = (type, message, extra = {}) => ({ parentUuid: null, isSidechain: false, type, message, uuid: `${sessionId}-${n}`, timestamp: at(), cwd, sessionId, ...extra });
  for (const t of turns) {
    rows.push(base("user", { role: "user", content: t.prompt }, { rowSource: "local" }));
    for (const step of t.steps ?? []) {
      rows.push(base("assistant", { model, role: "assistant", content: [{ type: "tool_use", id: step.id, name: step.name, input: step.input }] }));
      rows.push(base("user", { role: "user", content: [{ type: "tool_result", tool_use_id: step.id, content: step.result, is_error: false }] }));
    }
    rows.push(base("assistant", { model, role: "assistant", content: [{ type: "text", text: t.reply }] }));
  }
  return rows;
}
