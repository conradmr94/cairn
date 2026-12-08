// A past session's messages -> SessionEvents. The Claude adapter's `history()` is this over what the
// SDK's own readers return (getSessionMessages, listSubagents, getSubagentMessages), so there is no
// transcript reader of cairn's own (docs/sdk-findings.md, third spike). No SDK import, no I/O of its
// own: the readers are passed in. Reading only: nothing here writes to a transcript.
//
//   historyEvents({ sessionId, sdk }) -> Promise<SessionEvent[]>
//     sdk: { getSessionMessages(id), listSubagents(id), getSubagentMessages(id, agentId) }
//
// The events are those the live mapper (claude-map.js) emits for the same session, because the
// messages are fed through that mapper; so `reduce` over them gives the state the live stream gave.
// What the SDK's messages lack, and what is made up here from them:
// - a user message is a prompt (the live stream marks it with isReplay; history sets that). An image block is read as
//   it is live (`images: [{ mediaType, bytes }]`, never the bytes), and a custom command's XML row as what was typed;
//   the reader's /usage for a typed /cost, and the missing output of a local command, are the SDK's (docs/sdk-findings.md);
// - a subagent's report handed back (a user row holding an <agent-message from="…"> envelope) is not a prompt: it is read as a
//   `prompt` with source "agent-message" and the report alone as its text, in its place, opening no turn and closing none;
// - a turn's end: `turn_end` after the last message before the next prompt, and at the end. It is
//   `ok: false` when the turn stopped on a step with no result (a session that was cut off), and
//   `ok: false, stopped: true` at the harness's "[Request interrupted by user]" row;
// - a subagent: the `Agent` (or `Task`) call's result names it on a line of its own, `agentId: <id>`;
//   the id is used only if the session lists it (listSubagents) and has the shape of an id. Its
//   `spawn` carries the call's own description, type and prompt; its messages follow; its `agent_end`
//   result is the agent's last text. A subagent's own subagents are read the same way, to a depth of 5;
// - a compaction: the reader returns nothing before the boundary, only the summary Claude Code wrote (a user row that
//   begins "This session is being continued from a previous conversation"). That row is not a prompt: it becomes the
//   `compacted` marker (unless the row itself says `isCompactSummary: false`; the SDK's reader drops that flag, so a row
//   that only begins with the sentence cannot be told apart and is read as the summary), with no trigger and no token counts (the reader does not carry them), so the log says that what
//   came before is gone. A session that was compacted loses its task list before the boundary, the numbers of the marker,
//   its cost and its context figure (those are the process's, not the transcript's), and the output of /compact itself;
// - the task list is rebuilt from the TaskCreate, TaskUpdate and TaskList calls the reader returns, as it is live;
// - mode and effort are not in the messages, so no `session` event says them. The model is, per
//   assistant message.
// What is not recovered: a message sent while a turn ran (the transcript has no row for it), the
// `isMeta` rows the SDK leaves out, and subagents a call's result does not name.
import { createMapper, TASK_NOTIFICATION, parseAgentMessage } from "./claude-map.js";

const AGENT_TOOLS = new Set(["Agent", "Task"]);
const AGENT_LINE = /^agentId: ([A-Za-z0-9_-]{1,64})(?=[\s(]|$)/gm; // at the start of a line: the harness indents the agent's own report
const MAX_DEPTH = 5;
const INTERRUPTED = /^\s*\[Request interrupted by user/;
// A row the harness wrote, not the user: Claude Code's notice that a background task finished. Only the
// exact envelope is matched (the SDK's messages carry no marker for who wrote a row, and no recorded
// transcript here holds one): text that merely mentions the tag is still the user's.
const COMPACT_SUMMARY = "This session is being continued from a previous conversation";

const blocksOf = (message) => (Array.isArray(message?.content) ? message.content : []);

/** The text of a user message that is a prompt: a string, or its text blocks joined; null if it holds none. */
function promptText(message) {
  const c = message?.content;
  if (typeof c === "string") return c;
  if (!Array.isArray(c)) return null;
  const texts = c.filter((b) => b?.type === "text" && typeof b.text === "string").map((b) => b.text);
  return texts.length ? texts.join("") : null;
}

const hasToolResult = (message) => blocksOf(message).some((b) => b?.type === "tool_result");
const hasToolUse = (message) => blocksOf(message).some((b) => b?.type === "tool_use");

/** A tool_result's text, as the live mapper reads it. */
function resultText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return null;
  const parts = content.map((c) => (c?.type === "text" && typeof c.text === "string" ? c.text : `[${typeof c?.type === "string" ? c.type : "content"}]`));
  return parts.length ? parts.join("\n") : null;
}

/** tool_use id -> { text, isError, ts } for the results in a list of messages. */
function resultsOf(messages) {
  const out = new Map();
  for (const m of messages) {
    if (m.type !== "user") continue;
    for (const b of blocksOf(m.message)) {
      if (b?.type === "tool_result" && typeof b.tool_use_id === "string") out.set(b.tool_use_id, { text: resultText(b.content) ?? "", isError: b.is_error === true, ts: m.timestamp ?? null });
    }
  }
  return out;
}

/** The last text an agent said, or null. */
function lastText(messages) {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].type !== "assistant") continue;
    const texts = blocksOf(messages[i].message).filter((b) => b?.type === "text" && typeof b.text === "string" && b.text.trim());
    if (texts.length) return texts[texts.length - 1].text;
  }
  return null;
}

/** The agent id a call's result names, or null. The last such line wins: the harness writes it after the report. */
function agentIdOf(text) {
  let id = null;
  for (const m of String(text).matchAll(AGENT_LINE)) id = m[1];
  return id;
}

const idOfListed = (x) => (typeof x === "string" ? x : typeof x?.agentId === "string" ? x.agentId : typeof x?.id === "string" ? x.id : null);

/**
 * Whether a message of the main conversation is a prompt the user typed (what `history` shows as a `prompt` and a fork or a rewind can
 * name): not a tool result, not the notice of a finished background task, not a subagent's report handed back, not the summary a compaction leaves, not the harness's
 * "[Request interrupted by user]" row, not a local command's output.
 */
export function isTypedPrompt(m) {
  if (!m || m.type !== "user" || hasToolResult(m.message)) return false;
  const text = promptText(m.message);
  if (text === null) return true; // an image alone
  if (TASK_NOTIFICATION.test(text)) return false;
  if (parseAgentMessage(text)) return false;
  if (m.isCompactSummary !== false && text.startsWith(COMPACT_SUMMARY)) return false;
  if (INTERRUPTED.test(text)) return false;
  if (text.startsWith("<local-command")) return false;
  return true;
}

export async function historyEvents({ sessionId, sdk }) {
  const main = await sdk.getSessionMessages(sessionId);
  const mapper = createMapper({ sessionId });
  const out = [];
  const first = main.find((m) => m?.timestamp)?.timestamp ?? null;

  // The mapper puts null for what it does not know (cwd, mode); a `session` event here says only what is known.
  const push = (events) => {
    for (const e of events) {
      if (e.kind === "session") for (const k of ["cwd", "mode", "model", "effort"]) if (e[k] == null) delete e[k];
      out.push(e);
    }
  };
  out.push(mapper.event("session", {}, null, { session_id: sessionId, timestamp: first ?? undefined }));

  let listed = null; // the ids the session lists, read once and only if an agent call needs it
  const seen = new Set();
  let turnOpen = false;
  let dangling = false; // the turn's last message leaves a step without its result
  let lastTs = null;

  const closeTurn = (fields = { ok: !dangling }) => {
    if (!turnOpen) return;
    turnOpen = false;
    out.push(mapper.event("turn_end", fields, null, { session_id: sessionId, timestamp: lastTs ?? undefined }));
  };

  async function walk(messages, agentId, depth) {
    const results = resultsOf(messages);
    for (const m of messages) {
      if (!m || (m.type !== "user" && m.type !== "assistant")) continue;
      const ts = typeof m.timestamp === "string" ? m.timestamp : undefined;
      const fed = { type: m.type, message: m.message, session_id: sessionId, timestamp: ts, ...(typeof m.uuid === "string" ? { uuid: m.uuid } : {}), ...(agentId ? { agent_id: agentId } : {}) };
      if (agentId === null && ts) lastTs = ts;

      if (m.type === "user") {
        if (!hasToolResult(m.message)) {
          const text = promptText(m.message);
          if (agentId !== null) continue; // an agent's opening message is its prompt, which `spawn` carries
          if (text !== null && TASK_NOTIFICATION.test(text)) continue; // the live stream never showed it as a prompt
          if (text !== null && parseAgentMessage(text)) {
            // A subagent's report: shown where it came, as a report. It is no prompt of the user's, so it opens no turn and closes none.
            push(mapper.map({ ...fed, isReplay: true }));
            continue;
          }
          if (text !== null && m.isCompactSummary !== false && text.startsWith(COMPACT_SUMMARY)) {
            // Not a turn and not a prompt: what the reader gives where the conversation was compacted.
            push(mapper.map({ type: "system", subtype: "compact_boundary", compact_metadata: {}, session_id: sessionId, timestamp: ts }));
            continue;
          }
          if (text !== null && INTERRUPTED.test(text)) {
            closeTurn({ ok: false, stopped: true });
            continue;
          }
          closeTurn();
          turnOpen = true;
          dangling = false;
          push(mapper.map({ ...fed, isReplay: true }));
          continue;
        }
        if (agentId === null) dangling = false;
        push(mapper.map(fed));
        continue;
      }

      // assistant
      if (agentId === null) {
        turnOpen = true;
        dangling = hasToolUse(m.message);
      }
      // The live stream gives a subagent's steps but not its words: they reach the state as the agent's result.
      const mapped = mapper.map(fed);
      push(agentId === null ? mapped : mapped.filter((e) => !["text", "text_delta", "thinking", "thinking_delta"].includes(e.kind)));
      for (const b of blocksOf(m.message)) {
        if (b?.type !== "tool_use" || !AGENT_TOOLS.has(b.name)) continue;
        const result = results.get(b.id);
        const agent = result ? agentIdOf(result.text) : null;
        if (!agent || seen.has(agent) || depth >= MAX_DEPTH) continue;
        listed ??= new Set((await sdk.listSubagents(sessionId)).map(idOfListed).filter(Boolean));
        if (!listed.has(agent)) continue;
        seen.add(agent);
        const sub = await sdk.getSubagentMessages(sessionId, agent);
        const opening = sub.find((x) => x?.type === "user" && !hasToolResult(x.message));
        push(mapper.map({
          type: "system",
          subtype: "task_started",
          task_id: agent,
          tool_use_id: b.id,
          description: b.input?.description,
          subagent_type: b.input?.subagent_type,
          prompt: typeof b.input?.prompt === "string" ? b.input.prompt : promptText(opening?.message) ?? undefined,
          session_id: sessionId,
          written_at: ts,
        }));
        await walk(sub, agent, depth + 1);
        push(mapper.map({
          type: "system",
          subtype: "task_notification",
          task_id: agent,
          status: result.isError ? "failed" : "completed",
          summary: lastText(sub) ?? result.text,
          session_id: sessionId,
          written_at: result.ts ?? ts,
        }));
      }
    }
  }

  await walk(main, null, 0);
  closeTurn();
  return out;
}
