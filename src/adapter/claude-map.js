// SDK messages -> SessionEvents. Pure: no SDK import, no I/O, so the browser and other tasks'
// tests (E3's T12) can import it. The Claude adapter (claude.js) is the only other user.
//
// Export (documented here because another task imports it):
//
//   createMapper({ sessionId?, cwd?, tasks?, now? }) -> {
//     map(sdkMessage) -> SessionEvent[]     // 0 or more events; never throws on odd input
//     note({ mode?, model?, effort?, plan? }) -> SessionEvent[]   // the caller changed these: a `session` event
//     event(kind, fields?, agentId?) -> SessionEvent        // a stamped event of the adapter's own
//     lost(note?) -> SessionEvent[]         // the query is gone: running background tasks are marked ended, with a `note`
//     state -> { sessionId, cwd, mode, model, effort }      // what is in effect now
//   `tasks` seeds the task list of a resumed session (what its history gave), so a new call continues it.
//   }
//
// A mapper keeps state across messages (which subagent a tool call belongs to, the mode and model
// last announced), so make one per session and feed it every message in order.
//
// The events are a contract: every event has
// sessionId, agentId (null = the main agent, else the subagent's task id), parentAgentId (the agent
// that spawned that agent; null for the main agent and for its direct children), ts and kind.
//
//   session {cwd, mode, model, effort?, plan?}  at the first system/init, and when any of them changes;
//                                        `effort` is present only once Undivided has set one; `plan` is the account's plan
//                                        name (subscriptionType) once the adapter has asked, and nothing else about the
//                                        account. When Claude Code reports a different session id than the one already
//                                        announced (after /clear), a `session` event carries the new id.
//   prompt {text, images?}               a user message the SDK has read (replayed user message). `images` is
//                                        [{mediaType, bytes}] when it carried images: never the bytes themselves.
//                                        A custom slash command is the text as typed ("/name args"), not the SDK's XML.
//                                        A local command (/context, /cost) has no user row in the stream; its output
//                                        row says which command ran, so this gives a prompt `{text: "/context", local: true}`
//                                        first and then the output as `text`. The adapter replaces the text with what the
//                                        user typed (the SDK says /usage for /cost) and drops `local`.
//   text_delta {text} / thinking_delta {text}   partial output; then text {text} / thinking {text}
//   tool {callId, name, input, detail}   tool_result {callId, ok, result}
//   spawn {callId, name, detail, prompt} agent_end {ok, result}     (agentId = the subagent; sent once,
//                                        on task_notification, else when the Agent call's result arrives)
//   turn_end {ok, stopped?, usage?}   turn_error {message}   unknown {raw}     (stopped: true when the user interrupted the turn)
//                                        usage {costUsd, turns}: the result's total_cost_usd (cumulative, the SDK's own) and the
//                                        model turns counted so far (a local command such as /compact is not one; /clear restarts both)
//
// Status:
//   tasks {tasks: [{id, text, status}]}  the agent's own task list after one of its TaskCreate, TaskUpdate or TaskList calls
//                                        changed it (a failed call changes nothing; the whole list each time)
//   background {taskId, taskKind, label, running, startedAt, note?}   a background shell command (or backgrounded agent) started,
//                                        or ended (running: false). taskKind "bash" or "agent". Not a subagent: no spawn.
//   compacted {trigger, before, after}   the conversation was compacted: "manual" or "auto", token counts as Claude Code gave them.
//                                        A manual one comes after its `prompt` ("/compact", local) and before the turn_end.
//   cleared {queueId?}                   /clear: a new conversation. It carries the old session id; the new id arrives with the
//                                        next `session` event. The mapper forgets its task list and background tasks.
//   limits {text | null}                 a rate-limit status that is not the normal one, as plain text built from the event's own
//                                        fields; null when it is back to normal (a shown one is withdrawn)
//   context {used, max, percent?}        made by the adapter after a turn ends (getContextUsage), not by the mapper
//   prompt {text, source: "task-notification"}   the notice Claude Code gives the model when a background task ends, as the
//                                        task's own summary; it starts an automatic turn that Undivided did not send
//   prompt {text, source: "agent-message", from}   a report a subagent handed back, which Claude Code gives the model as a user-role
//                                        message in an <agent-message from="…"> envelope. `text` is the report alone (the envelope, the
//                                        harness's frame line and the indent are gone) and `from` the sender's id. Only the replayed
//                                        delivery makes one; any other copy of the message (a live one, one inside a subagent) makes none.
//
// Additions to the plan's list: `spawn.prompt` (the subagent's task text). The subagent's own
// first user message is not turned into a `prompt` event; `spawn.prompt` carries it. The Agent
// tool call itself is also a `tool` step, so its result has something to attach to.
//
// While the session is connected to claude.ai (claude-ai.js):
//   claude_ai {stands, why?}             how the connection stands, as Claude Code says: "connected", "reconnecting" or "lost". The adapter puts
//                                        the link to it, and says "connecting" and "off" itself
//   session {setFrom: "claude.ai"}       when a mode, a model or an effort was set there, also when `status` has told of the mode already
// Two things of a message are the adapter's to read, which takes them off again: `origin` on a `prompt` ("human" or "peer": it was not said here)
// and `decision` on a `tool_result` ({allowed, by}: what the request for the call was answered with).
//
// Dropped on purpose (known noise): command_lifecycle, system status without a mode change, hook_*, thinking_tokens,
// commands_changed, task_progress, task_summary and post_turn_summary (Claude Code
// 2.1.337 sends one per step and one per turn; the steps themselves already show), rate_limit_event while it says "allowed", the SDK's echo of a slash
// command (`<local-command-stdout>`), and "[Request interrupted by user]". Everything else the
// mapping does not recognise becomes `unknown` with the raw message (N18): that includes assistant
// content blocks other than text, thinking, redacted_thinking (dropped: bookkeeping) and tool_use (the block is `raw`), and user messages that
// hold nothing but blocks it cannot read (an image is read: it is a prompt with `images`). A tool result's non-text parts read as "[image]" etc.
// The structured data a local command's row carries (`context_usage`, `usage_report`) is left alone here: the adapter asks the SDK for the numbers.
import { basename, clip, commandWord } from "../events.js";
import { base64Bytes } from "./images.js";
import { bridgeEvent } from "./claude-ai.js";
import { commandPrompt } from "./commands.js";

const QUIET_SYSTEM = new Set(["hook_started", "hook_progress", "hook_response", "thinking_tokens", "commands_changed", "task_progress", "task_summary", "post_turn_summary"]);
/** The id of a prompt a fork or a rewind names: the row's own uuid, which is also its id in the transcript. */
const promptIdOf = (m) => (typeof m.uuid === "string" && m.uuid ? { promptId: m.uuid } : {});
/** Who said a message that was not said here: a person on claude.ai, or another session. */
const originOf = (m) => (m.origin?.kind === "human" || m.origin?.kind === "peer" ? { origin: m.origin.kind } : {});
/** What a request for permission was answered with, by whomever. Nothing when the call was not asked about, or the turn was stopped first. */
function decisionOf(m, callId) {
  const said = (Array.isArray(m.tool_result_meta) ? m.tool_result_meta : []).find((x) => x?.id === callId)?.permission_decision;
  return said?.decision === "accept" || said?.decision === "reject" ? { decision: { allowed: said.decision === "accept", by: said.source ?? null } } : {};
}
const INTERRUPTED = /^\s*\[Request interrupted by user/;
const SUMMARY_PREFIX = "This session is being continued from a previous conversation";
/** Claude Code's notice that a background task ended, as a whole: only this exact envelope is the harness's, not text that mentions the tag. */
export const TASK_NOTIFICATION = /^\s*<task-notification>[\s\S]*<\/task-notification>\s*$/;
/**
 * A report a subagent handed back, as Claude Code gives it to the model: an <agent-message from="…"> envelope, alone, inside a
 * system-reminder, or after the line "Another Claude session sent a message:". Only these shapes are the harness's; text that
 * merely mentions the tag, or has the envelope in the middle of something the user wrote, is the user's own.
 */
const AGENT_BARE = /^\s*(?:<system-reminder\b[^>]*>[\s\S]{0,4000}?)?<agent-message\s+from="([^"]*)"[^>]*>([\s\S]*)<\/agent-message>\s*(?:<\/system-reminder>\s*)?$/;
const AGENT_LINED = /^\s*Another Claude session sent a message:\s*<agent-message\s+from="([^"]*)"[^>]*>([\s\S]*)<\/agent-message>/;
const HANDBACK_FRAME = /^\[Subagent hand-back\][^\n]*\n/;
/** The sender and the report of an agent message, or null when the text is not one. The frame line and the two-space indent the harness adds are taken off. */
export function parseAgentMessage(text) {
  if (typeof text !== "string" || !text.includes("<agent-message")) return null;
  const found = AGENT_BARE.exec(text) ?? AGENT_LINED.exec(text);
  if (!found) return null;
  let body = found[2].replace(/^\r?\n/, "");
  if (HANDBACK_FRAME.test(body)) body = body.replace(HANDBACK_FRAME, "").split("\n").map((l) => l.replace(/^ {1,2}/, "")).join("\n");
  return { from: found[1], report: body.trim() };
}
const LIMIT_MAX = 300;
const TASK_TOOLS = new Set(["TaskCreate", "TaskUpdate", "TaskList"]);
const TASK_STATUS = new Set(["pending", "in_progress", "completed"]);
const ENDED_STATUS = new Set(["completed", "failed", "killed", "stopped", "cancelled", "canceled", "error", "aborted"]);

/** The short label for a step, as the older parser made it. */
export function detailOf(name, input) {
  if (!input || typeof input !== "object") return null;
  switch (name) {
    case "Read": case "Edit": case "Write": case "MultiEdit": case "NotebookEdit":
      return basename(input.file_path ?? input.notebook_path);
    case "Bash":
      return commandWord(input.command);
    case "Grep": case "Glob":
      return clip(input.pattern, 40);
    case "WebFetch":
      try { return new URL(input.url).hostname; } catch { return null; }
    case "WebSearch":
      return clip(input.query, 40);
    case "Agent": case "Task":
      return clip(input.description, 60);
    case "Skill":
      return input.skill ?? null;
    default:
      return null;
  }
}

/** A tool_result's content is a string or an array of blocks; text blocks give their text, others a placeholder such as "[image]". */
function resultText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return null;
  const parts = content.map((c) => (c?.type === "text" && typeof c.text === "string" ? c.text : `[${typeof c?.type === "string" ? c.type : "content"}]`));
  return parts.length ? parts.join("\n") : null;
}

const isoOf = (ms) => (Number.isFinite(ms) ? new Date(ms).toISOString() : null);
const sameTasks = (a, b) => a.length === b.length && a.every((t, i) => t.id === b[i].id && t.text === b[i].text && t.status === b[i].status);

/** "local_bash" -> "bash", "local_agent" -> "agent"; a task type this does not know is kept as it is, without "local_". */
const kindOf = (type) => (typeof type === "string" && type ? type.replace(/^local_/, "") : "task");

/** The kind of a rate-limit event (its own name for it), and its own words: only fields it has, no advice. */
function limitKind(info) {
  return typeof info.rateLimitType === "string" && info.rateLimitType ? info.rateLimitType : "rate limit";
}
function limitsText(info) {
  const parts = [`${limitKind(info)}: ${typeof info.status === "string" && info.status ? info.status : "no status given"}`];
  if (info.isUsingOverage === true) parts.push("using overage");
  if (Number.isFinite(info.utilization)) parts.push(`utilization ${info.utilization}`);
  if (Number.isFinite(info.resetsAt)) parts.push(`resets ${new Date(info.resetsAt * 1000).toISOString()}`);
  return parts.join(", ");
}
/** The normal event, as recorded: allowed, and not running on overage. (An overage that is merely refused is in every normal one.) */
const isNormalLimit = (info) => info.status === "allowed" && info.isUsingOverage !== true;

// Claude Code's own error messages carry a made-up model such as "<synthetic>"; never adopt it.
const isRealModel = (model) => typeof model === "string" && /^[a-z0-9]/i.test(model);

export function createMapper({ sessionId = null, cwd = null, tasks: seedTasks = [], now = () => new Date().toISOString() } = {}) {
  const state = { sessionId, cwd, mode: null, model: null, effort: null, plan: null, reported: false }; // reported: Claude Code has named the session
  let announced = null; // the last { cwd, mode, model, effort, plan, id } sent as a `session` event
  const taskByToolUse = new Map(); // tool_use_id of an Agent call -> the subagent's task id
  const parentOfAgent = new Map(); // task id -> the agent that spawned it (null = main)
  const ownerOfCall = new Map(); // tool_use_id -> the agent that made the call
  const endedTasks = new Set(); // subagents whose agent_end was sent (it is sent once)
  const nonAgent = new Set(); // task ids that are shell commands and the like: never a subagent
  const bg = new Map(); // background task id -> { kind, label, running, startedAt }
  const taskCalls = new Map(); // tool_use_id of a TaskCreate, TaskUpdate or TaskList call -> { name, input }
  // The agent's task list as last announced; a resumed session starts from the list its history gave.
  let tasks = (Array.isArray(seedTasks) ? seedTasks : []).filter((t) => t && typeof t.id === "string" && typeof t.text === "string").map((t) => ({ id: t.id, text: t.text, status: TASK_STATUS.has(t.status) ? t.status : "pending" }));
  let heldCompact = null; // a manual compaction waits for its /compact row, so the marker follows what was typed
  let turns = 0; // model turns so far, for turn_end.usage
  const limitTexts = new Map(); // rate-limit kind -> the text shown for it, until that kind is plainly normal again

  const tsOf = (m) => (typeof m?.timestamp === "string" ? m.timestamp : typeof m?.written_at === "string" ? m.written_at : now());

  function event(kind, fields = {}, agentId = null, msg = null) {
    if (typeof msg?.session_id === "string") {
      state.sessionId = msg.session_id;
      state.reported = true;
    }
    return { sessionId: state.sessionId, agentId, parentAgentId: agentId == null ? null : parentOfAgent.get(agentId) ?? null, ts: tsOf(msg), kind, ...fields };
  }

  function agentOf(m) {
    if (typeof m.agent_id === "string" && m.agent_id) return m.agent_id;
    if (m.parent_tool_use_id) return taskByToolUse.get(m.parent_tool_use_id) ?? m.parent_tool_use_id;
    return null;
  }

  function sessionEvents(msg, setFrom = null) {
    const now_ = { cwd: state.cwd, mode: state.mode, model: state.model, effort: state.effort, plan: state.plan };
    // A session id Claude Code already named that changes (a /clear began a new one) is announced too.
    const idMoved = announced !== null && state.reported && announced.id !== state.sessionId;
    if (!setFrom && announced && !idMoved && announced.cwd === now_.cwd && announced.mode === now_.mode && announced.model === now_.model && announced.effort === now_.effort && announced.plan === now_.plan) return [];
    const fields = { cwd: now_.cwd, mode: now_.mode, model: now_.model };
    if (now_.effort != null) fields.effort = now_.effort; // only once Undivided has set one
    if (now_.plan != null) fields.plan = now_.plan;
    if (setFrom) fields.setFrom = setFrom;
    const out = event("session", fields, null, msg);
    announced = { ...now_, id: state.sessionId };
    return [out];
  }

  /** Records a change to a background task and says so; nothing when it changes nothing. */
  function bgSet(id, patch, msg) {
    const old = bg.get(id);
    const next = {
      kind: patch.kind ?? old?.kind ?? "task",
      label: patch.label ?? old?.label ?? "",
      running: patch.running ?? old?.running ?? true,
      startedAt: old?.startedAt ?? patch.startedAt ?? null,
      note: patch.note ?? old?.note ?? null,
    };
    if (old && old.kind === next.kind && old.label === next.label && old.running === next.running && old.startedAt === next.startedAt && old.note === next.note) return [];
    bg.set(id, next);
    return [event("background", { taskId: id, taskKind: next.kind, label: next.label, running: next.running, startedAt: next.startedAt, ...(next.note ? { note: next.note } : {}) }, null, msg)];
  }

  /** The task list after a successful TaskCreate, TaskUpdate or TaskList call; null when it did not change. */
  function foldTaskCall(call, m, block) {
    const text = resultText(block.content) ?? "";
    const input = call.input && typeof call.input === "object" ? call.input : {};
    let next = tasks;
    if (call.name === "TaskCreate") {
      const made = m.tool_use_result?.task?.id;
      const id = made != null ? String(made) : /Task #(\S+) created/.exec(text)?.[1];
      if (!id || typeof input.subject !== "string") return null;
      const entry = { id, text: input.subject, status: "pending" };
      next = tasks.some((t) => t.id === id) ? tasks.map((t) => (t.id === id ? entry : t)) : [...tasks, entry];
    } else if (call.name === "TaskUpdate") {
      const id = input.taskId != null ? String(input.taskId) : null;
      const known = tasks.find((t) => t.id === id);
      if (!known) return null;
      if (input.status === "deleted") next = tasks.filter((t) => t.id !== id);
      else next = tasks.map((t) => (t.id === id ? { ...t, status: TASK_STATUS.has(input.status) ? input.status : t.status, text: typeof input.subject === "string" && input.subject ? input.subject : t.text } : t));
    } else if (call.name === "TaskList") {
      const found = [];
      for (const line of text.split("\n")) {
        const hit = /^#(\S+) \[(\w+)\] (.*)$/.exec(line.trim());
        if (hit) found.push({ id: hit[1], text: hit[3], status: TASK_STATUS.has(hit[2]) ? hit[2] : "pending" });
      }
      if (found.length) next = found;
      else if (!text.trim() || /^no tasks/i.test(text.trim())) next = [];
    }
    if (sameTasks(tasks, next)) return null;
    tasks = next;
    return next.map((t) => ({ ...t }));
  }

  /** The compaction marker that was waiting for its /compact row (or for the turn's end), if any. */
  function flushCompact() {
    if (!heldCompact) return [];
    const { msg, ...fields } = heldCompact;
    heldCompact = null;
    return [event("compacted", fields, null, msg)];
  }

  /** A local command's row says which command ran: what was typed, as a `prompt`; a compaction's marker follows it. */
  function localRun(m) {
    const ran = m.local_command_run;
    if (typeof ran?.command !== "string" || !ran.command) return [];
    const args = typeof ran.args === "string" ? ran.args.trim() : "";
    return [event("prompt", { text: `/${ran.command}${args ? ` ${args}` : ""}`, local: true }, null, m), ...(ran.command === "compact" ? flushCompact() : [])];
  }

  function mapAssistant(m) {
    const agentId = agentOf(m);
    const out = [];
    if (agentId === null && isRealModel(m.message?.model) && m.message.model !== state.model) {
      state.model = m.message.model;
      out.push(...sessionEvents(m));
    }
    // A local command's output: the SDK sends no user row for it, only this one, which names the command.
    if (agentId === null) out.push(...localRun(m));
    for (const b of Array.isArray(m.message?.content) ? m.message.content : []) {
      if (b?.type === "text" && typeof b.text === "string" && b.text) out.push(event("text", { text: b.text }, agentId, m));
      else if (b?.type === "thinking" && typeof b.thinking === "string" && b.thinking) out.push(event("thinking", { text: b.thinking }, agentId, m));
      else if (b?.type === "tool_use") {
        ownerOfCall.set(b.id, agentId);
        if (agentId === null && TASK_TOOLS.has(b.name) && typeof b.id === "string") taskCalls.set(b.id, { name: b.name, input: b.input });
        out.push(event("tool", { callId: b.id ?? null, name: b.name ?? "tool", input: b.input ?? null, detail: detailOf(b.name, b.input) }, agentId, m));
      } else if (!(b?.type === "text" || b?.type === "thinking" || b?.type === "redacted_thinking")) out.push(event("unknown", { raw: b }, agentId, m));
    }
    return out;
  }

  function mapUser(m) {
    const agentId = agentOf(m);
    const content = m.message?.content;
    const plain = typeof content === "string" ? content : Array.isArray(content) ? content.filter((b) => b?.type === "text" && typeof b.text === "string").map((b) => b.text).join("\n") : "";
    // A subagent's report, handed back: the replayed delivery is shown as what it is; every other copy of it shows nothing.
    const agentSaid = parseAgentMessage(plain);
    if (agentSaid) return m.isReplay === true && agentId === null ? [event("prompt", { text: agentSaid.report, source: "agent-message", from: agentSaid.from }, null, m)] : [];
    if (agentId === null) {
      // A local command's output row (/compact): what was typed, then the marker. The output itself is the SDK's echo.
      if (m.local_command_run) {
        const out = localRun(m);
        if (out.length) return out;
      }
      // Claude Code's own account of a compaction, written as a user message: it is not something anyone typed.
      if (plain.startsWith(SUMMARY_PREFIX) && (m.isSynthetic === true || m.isCompactSummary === true)) return [];
      // The notice that a background task ended: shown as what it is, with the task's own summary.
      if (m.origin?.kind === "task-notification" || TASK_NOTIFICATION.test(plain)) {
        const said = /<summary>([\s\S]*?)<\/summary>/.exec(plain)?.[1]?.trim();
        return [event("prompt", { text: said || "A background task ended", source: "task-notification" }, null, m)];
      }
    }
    if (typeof content === "string") {
      if (m.isReplay && agentId === null) {
        if (content.startsWith("<local-command")) return [];
        return [event("prompt", { text: commandPrompt(content) ?? content, ...promptIdOf(m), ...originOf(m) }, null, m)];
      }
      return [event("unknown", { raw: m }, null, m)];
    }
    if (!Array.isArray(content)) return [event("unknown", { raw: m }, null, m)];
    const out = [];
    const texts = [];
    const images = [];
    for (const b of content) {
      if (b?.type === "tool_result") {
        const ok = b.is_error !== true;
        const result = resultText(b.content);
        out.push(event("tool_result", { callId: b.tool_use_id ?? null, ok, result, ...decisionOf(m, b.tool_use_id) }, agentId, m));
        const call = taskCalls.get(b.tool_use_id);
        if (call) {
          taskCalls.delete(b.tool_use_id);
          const list = ok ? foldTaskCall(call, m, b) : null; // a failed call changed nothing
          if (list) out.push(event("tasks", { tasks: list }, null, m));
        }
        // Fallback: the Agent call's result ends its subagent if no task_notification did.
        const task = taskByToolUse.get(b.tool_use_id);
        if (task && !endedTasks.has(task)) {
          endedTasks.add(task);
          out.push(event("agent_end", { ok, result }, task, m));
        }
      } else if (b?.type === "text" && typeof b.text === "string") texts.push(b.text);
      else if (b?.type === "image" && b.source?.type === "base64" && typeof b.source.media_type === "string") images.push({ mediaType: b.source.media_type, bytes: base64Bytes(b.source.data) });
    }
    const text = texts.join("\n");
    if (!texts.length && !images.length && !out.length && agentId === null) return [event("unknown", { raw: m }, null, m)];
    if ((texts.length || images.length) && !INTERRUPTED.test(text)) {
      if (m.isReplay && agentId === null) {
        if (!text.startsWith("<local-command")) out.push(event("prompt", { text: commandPrompt(text) ?? text, ...(images.length ? { images } : {}), ...promptIdOf(m), ...originOf(m) }, null, m));
      } else if (agentId === null) {
        out.push(event("unknown", { raw: m }, null, m));
      } // else: a subagent's own task text, carried by `spawn.prompt`
    }
    return out;
  }

  function mapStream(m) {
    const e = m.event;
    if (e?.type !== "content_block_delta") return [];
    const d = e.delta;
    const agentId = agentOf(m);
    if (d?.type === "text_delta" && d.text) return [event("text_delta", { text: d.text }, agentId, m)];
    if (d?.type === "thinking_delta" && d.thinking) return [event("thinking_delta", { text: d.thinking }, agentId, m)];
    return [];
  }

  function mapResult(m) {
    const ok = m.subtype === "success" && m.is_error !== true;
    // Claude Code ends a turn the user interrupted with terminal_reason "aborted_streaming", or "aborted_tools" when a tool was running.
    const stopped = !ok && (m.terminal_reason === "aborted_streaming" || m.terminal_reason === "aborted_tools");
    const fields = stopped ? { ok, stopped: true } : { ok };
    if (!m.local_command) turns++; // /compact and /clear are not model turns
    if (Number.isFinite(m.total_cost_usd)) fields.usage = { costUsd: m.total_cost_usd, turns };
    const out = [...flushCompact(), event("turn_end", fields, null, m)];
    if (!ok && !stopped) {
      const message = (typeof m.result === "string" && m.result) || (Array.isArray(m.errors) && m.errors.join("; ")) || m.subtype || "the turn failed";
      out.push(event("turn_error", { message }, null, m));
    }
    return out;
  }

  function mapSystem(m) {
    switch (m.subtype) {
      case "init":
        if (typeof m.cwd === "string") state.cwd = m.cwd;
        if (isRealModel(m.model)) state.model = m.model;
        if (typeof m.permissionMode === "string") state.mode = m.permissionMode;
        if (typeof m.session_id === "string") {
          state.sessionId = m.session_id;
          state.reported = true; // Claude Code has named the session, so a later change of its id is announced
        }
        return sessionEvents(m);
      case "status":
        if (typeof m.permissionMode === "string" && m.permissionMode !== state.mode) {
          state.mode = m.permissionMode;
          return sessionEvents(m);
        }
        return [];
      case "bridge_state": {
        const said = bridgeEvent(m);
        return said ? [event("claude_ai", { stands: said.stands, ...(said.why ? { why: said.why } : {}) }, null, m)] : [];
      }
      case "session_metadata": {
        // Claude Code says this only of what was set on claude.ai. (It follows the `status` that tells of a mode, whoever set it.)
        const { permission_mode: mode, model, effort_level: effort } = m.metadata ?? {};
        if (typeof mode === "string" && mode) state.mode = mode;
        if (isRealModel(model)) state.model = model;
        if (typeof effort === "string" && effort) state.effort = effort;
        return mode || model || effort ? sessionEvents(m, "claude.ai") : [];
      }
      case "task_started": {
        const id = m.task_id;
        if (typeof id !== "string") return [event("unknown", { raw: m }, null, m)];
        // A shell command that runs on in the background is not a subagent: it is listed, not spawned.
        if (typeof m.task_type === "string" && m.task_type !== "local_agent" && !m.subagent_type) {
          nonAgent.add(id);
          return bgSet(id, { kind: kindOf(m.task_type), label: clip(m.description, 200) ?? "", running: true, startedAt: typeof m.written_at === "string" ? m.written_at : now() }, m);
        }
        taskByToolUse.set(m.tool_use_id, id);
        parentOfAgent.set(id, ownerOfCall.get(m.tool_use_id) ?? null);
        const listed = m.is_backgrounded === true ? bgSet(id, { kind: "agent", label: clip(m.description, 200) ?? "", running: true, startedAt: typeof m.written_at === "string" ? m.written_at : now() }, m) : [];
        return [...listed, event("spawn", { callId: m.tool_use_id ?? null, name: m.subagent_type ?? "agent", detail: clip(m.description, 60), prompt: typeof m.prompt === "string" ? m.prompt : null }, id, m)];
      }
      case "task_updated": {
        const id = m.task_id;
        const status = m.patch?.status;
        return typeof id === "string" && bg.has(id) && typeof status === "string" && ENDED_STATUS.has(status) ? bgSet(id, { running: false }, m) : [];
      }
      case "background_tasks_changed": {
        const list = Array.isArray(m.tasks) ? m.tasks : [];
        const out = [];
        const listed = new Set();
        for (const t of list) {
          if (!t || typeof t.task_id !== "string") continue;
          listed.add(t.task_id);
          if (typeof t.task_type !== "string" || t.task_type === "local_agent" || bg.get(t.task_id)?.running === false) continue; // agents have spawn and agent_end; an ended one stays ended
          nonAgent.add(t.task_id);
          out.push(...bgSet(t.task_id, { kind: kindOf(t.task_type), label: clip(t.description, 200) ?? "", running: true, startedAt: isoOf(t.start_time) }, m));
        }
        // Claude Code's list is what runs: a shell command it no longer lists has ended.
        for (const [id, b] of [...bg]) if (b.running && b.kind !== "agent" && !listed.has(id)) out.push(...bgSet(id, { running: false }, m));
        return out;
      }
      case "compact_boundary": {
        const meta = m.compact_metadata && typeof m.compact_metadata === "object" ? m.compact_metadata : {};
        const count = (v) => (Number.isFinite(v) ? v : null);
        const fields = { trigger: typeof meta.trigger === "string" ? meta.trigger : null, before: count(meta.pre_tokens), after: count(meta.post_tokens) };
        if (fields.trigger === "manual") {
          heldCompact = { ...fields, msg: m };
          return [];
        }
        return [event("compacted", fields, null, m)];
      }
      case "session_title_changed":
        // The session was named (a rename, here or by another process: Claude Code says so at once). Nothing else is read from the row.
        return typeof m.title === "string" && m.title.trim() ? [event("title", { title: m.title }, null, m)] : [];
      case "task_notification": {
        const id = m.task_id;
        if (typeof id !== "string") return [event("unknown", { raw: m }, null, m)];
        const ended = bg.has(id) ? bgSet(id, { running: false }, m) : [];
        if (nonAgent.has(id) || endedTasks.has(id)) return ended;
        endedTasks.add(id);
        return [event("agent_end", { ok: m.status === "completed", result: typeof m.summary === "string" ? m.summary : null }, id, m), ...ended];
      }
      default:
        return QUIET_SYSTEM.has(m.subtype) ? [] : [event("unknown", { raw: m }, null, m)];
    }
  }

  function mapLimit(m) {
    const info = m.rate_limit_info;
    if (!info || typeof info !== "object") return [];
    const kind = limitKind(info);
    const before = [...limitTexts.values()].join("; ");
    if (isNormalLimit(info)) limitTexts.delete(kind); // only that kind is withdrawn
    else limitTexts.set(kind, limitsText(info));
    const text = [...limitTexts.values()].join("; ");
    if (text === before) return [];
    return [event("limits", { text: text ? text.slice(0, LIMIT_MAX) : null }, null, m)];
  }

  /** /clear: a new conversation. What the mapper kept about the old one goes with it. */
  function mapReset(m) {
    tasks = [];
    bg.clear();
    taskCalls.clear();
    heldCompact = null;
    turns = 0;
    return [event("cleared", {}, null, m)];
  }

  return {
    state,
    event,
    /** The query behind the session is gone: what ran in the background is marked ended, in words that say Undivided lost track of it. */
    lost(note = "Claude Code stopped while this was running; Undivided lost track of how it ended.") {
      const out = [];
      for (const [id, b] of [...bg]) if (b.running) out.push(...bgSet(id, { running: false, note }, null));
      return out;
    },
    note(change = {}) {
      for (const k of ["mode", "model", "effort", "plan"]) if (k in change) state[k] = change[k];
      return sessionEvents(null);
    },
    map(m) {
      if (!m || typeof m !== "object") return [event("unknown", { raw: m }, null, null)];
      try {
        switch (m.type) {
          case "stream_event": return mapStream(m);
          case "assistant": return mapAssistant(m);
          case "user": return mapUser(m);
          case "result": return mapResult(m);
          case "system": return mapSystem(m);
          case "rate_limit_event": return mapLimit(m);
          case "conversation_reset": return mapReset(m);
          case "command_lifecycle": return [];
          default: return [event("unknown", { raw: m }, null, m)];
        }
      } catch {
        return [event("unknown", { raw: m }, null, m)];
      }
    },
  };
}
