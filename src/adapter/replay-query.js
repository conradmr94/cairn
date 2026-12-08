// A stand-in for the SDK's `query()` that replays a recorded stream. Test support: the Claude
// adapter takes `query` as an option, so tests (and demos) can feed it a recording instead of
// starting Claude Code. It never imports the SDK.
//
//   const rows = parseStream(fs.readFileSync("stream.jsonl", "utf8"));   // [{t, m}] -> m[]
//   const query = createReplayQuery({ rows });
//   const adapter = createAdapter({ query });                            // src/adapter/claude.js
//
// How it plays:
// - The recording is cut into turns at each `result`. A turn starts when the prompt text sent to
//   the query equals the first replayed user message of a recorded turn (the same prompt can be
//   replayed again). An unrecorded prompt gets a short made-up reply.
// - Rows are emitted one event-loop turn apart, not at their recorded times.
// - A recorded `Write` tool call calls `options.canUseTool` and holds the recorded tool result
//   until the answer comes. An answer that differs from the recorded one gets a made-up result.
//   If the options carry no `canUseTool`, the recorded outcome stands.
// - With `requests` (the recording's requests.jsonl, see parseRequests) every tool call of any agent
//   that the recording asked about (matched by tool_use id) calls `options.canUseTool`, with the
//   options the SDK was recorded giving (suggestions, agentID, ...) plus a signal. Its tool result is
//   held until the answer comes, then follows the answer:
//     deny   the result is an error carrying the answer's message
//     allow  AskUserQuestion: the SDK's own words about the answers given; any other tool: the
//            recorded result (a made-up one if the recording was refused)
//   A permission-mode `system/status` the recording has between the call and its result is dropped;
//   an approved ExitPlanMode puts one back ("default", or the mode of a setMode update in the
//   answer), and so does any allow that carries a setMode update. A refusal puts none.
// - A second user message recorded inside a turn (sent mid-turn) is emitted when a message is
//   waiting in the input; until then the turn is held.
// - A recorded interrupted turn holds before the interrupted rows until `interrupt()` is called.
//   `interrupt()` on any other running turn ends it with an interrupted result.
// - `setPermissionMode` and `setModel` echo what the real stream does (a `system/status`, a
//   replayed `<local-command-stdout>` user message).
//
// - A recorded turn is found by what the user typed. A custom command's recorded row is the SDK's XML
//   (`<command-name>`...), so its key is "/name args" as it was sent; a local command (`/context`, `/cost`) has no
//   user row, only an assistant row with `local_command_run` and a result with `local_command`, so its keys are
//   "/<local_command>" and "/<local_command_run.command>" (what was typed, and what the SDK resolved it to), and with
//   `commands` the aliases of that command too.
//
// - Session acts (PLAN-2026-12-07-2, E2): `renameSession(title, sessionId)` and `rewindFiles(promptId, { dryRun })` as the SDK's
//   query has them. A rename calls `onRename(title, sessionId)` (a test's SDK double stores it) and emits the
//   `system/session_title_changed` row at once; `renameThrows` makes it throw a TypeError after that (as the SDK was seen to,
//   docs/sdk-findings.md), `renameRefuses` makes it throw before anything is written. A dry run answers from `rewinds`, a map of prompt id to
//   the recorded answer ({ canRewind, filesChanged, insertions, deletions }); a prompt id not in it gets the SDK's own "No file
//   checkpoint found for this message." (canRewind false; a real restore of it throws). A real restore answers the way the SDK did
//   ({ canRewind: true, skippedLinks: 0 }) and remembers it: a dry run for that prompt after it lists no file.
//
// Options: { rows, requests, extra, failAfterInterrupt, models, commands, rewinds, onRename, renameThrows, renameRefuses, trace }
//   trace: (entry) called with "rewindFiles:dry" / "rewindFiles:real" / "renameSession" as they happen, so a test can order them
//          against its other doubles
//   commands: the list `supportedCommands()` answers, as the SDK gives it ([{ name, description, argumentHint, aliases? }])
//   requests: parseRequests(text)  see above; without it only the recorded Write asks
//   extra: [{ afterPrompt: text, message }]  emit `message` right after that turn's prompt row
//   failAfterInterrupt: n  the first n queries throw from the iterator after an interrupted turn
//                          (as the real one did when its input was closed afterwards)
// The returned function has `.calls`: [{ options, prompt, query }] and each query has `.log`:
// { interrupt, setPermissionMode: [], setModel: [], applyFlagSettings: [], canUseTool: [], sent: [], renameSession: [], rewindFiles: [] }.
// `log.renameSession` lists [title, sessionId]; `log.rewindFiles` lists { id, options }.
// `log.sent` lists every message pushed on the input, whole, in order.
// `log.canUseTool` lists what canUseTool answered, as { tool, input, options, result }, in the order
// the answers came back.
import { createChannel } from "./channel.js";
import { commandPrompt } from "./commands.js";

/** Parse the `stream.jsonl` fixture text ({t, m} per line) into the list of messages. */
export function parseStream(text) {
  return text.split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l).m);
}

/** Parse the `requests.jsonl` fixture text: one { tool, input, options, result } per recorded request. */
export function parseRequests(text) {
  return text.split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l));
}

/** What Claude Code tells the model once a question is answered (as recorded). */
function answeredText(input) {
  const pairs = Object.entries(input?.answers ?? {}).map(([q, a]) => `"${q}"="${a}"`);
  return pairs.length === 1
    ? `Your questions have been answered: ${pairs[0]}. You can now continue with these answers in mind.`
    : `The user answered: ${pairs.join(", ")}. Read the answers carefully \u2014 they may request clarification, changes, or that you not proceed \u2014 and follow what they actually say.`;
}

const MADE_UP = {
  ExitPlanMode: "User has approved your plan. You can now start coding.",
  Write: "The file has been written successfully.",
  Bash: "(Bash completed with no output)",
};

const isReplayUser = (m) => m.type === "user" && m.isReplay === true && !m.parent_tool_use_id;
const isLocalCommand = (m) => typeof textOf(m) === "string" && textOf(m).startsWith("<local-command");

function textOf(m) {
  const c = m.message?.content;
  if (typeof c === "string") return c;
  if (Array.isArray(c)) return c.filter((b) => b?.type === "text").map((b) => b.text).join("");
  return null;
}

/** What a recorded turn was started by, as the text that was sent: its keys. */
function keysOf(rows, commands) {
  const first = rows.find((r) => isReplayUser(r) && !isLocalCommand(r));
  if (first) {
    const text = textOf(first);
    return [commandPrompt(text) ?? text];
  }
  const keys = [];
  const ran = rows.find((r) => r.type === "assistant" && typeof r.local_command_run?.command === "string")?.local_command_run;
  const typed = rows.find((r) => r.type === "result" && typeof r.local_command === "string")?.local_command;
  for (const name of [typed, ran?.command]) if (name) keys.push(`/${name}`);
  const row = (commands ?? []).find((c) => c.name === ran?.command || (c.aliases ?? []).includes(ran?.command));
  for (const name of [row?.name, ...(row?.aliases ?? [])]) if (name) keys.push(`/${name}`);
  return keys.length ? [...new Set(keys)] : [null];
}

function splitTurns(rows, commands) {
  const turns = [];
  let cur = [];
  for (const m of rows) {
    cur.push(m);
    if (m.type === "result") {
      const keys = keysOf(cur, commands);
      turns.push({ rows: cur, prompt: keys[0], keys, interrupted: m.subtype === "error_during_execution" });
      cur = [];
    }
  }
  return turns;
}

const tick = () => new Promise((r) => setImmediate(r));

const NO_CHECKPOINT = "No file checkpoint found for this message.";

export function createReplayQuery({ rows, requests, extra = [], failAfterInterrupt = 0, models, commands, rewinds, onRename, renameThrows = false, renameRefuses = false, trace } = {}) {
  const restored = new Set(); // prompt ids a real restore was made to
  const turns = splitTurns(rows, commands);
  const byPrompt = new Map();
  for (const t of turns) for (const key of t.keys) if (key != null && !byPrompt.has(key)) byPrompt.set(key, t);
  const recordedSession = rows.find((m) => m.session_id)?.session_id ?? "replay-session";
  const calls = [];
  const recorded = new Map((requests ?? []).map((r) => [r.options?.toolUseID, r]));

  function query({ prompt, options = {} }) {
    const index = calls.length;
    const channel = createChannel();
    const log = { interrupt: 0, setPermissionMode: [], setModel: [], applyFlagSettings: [], canUseTool: [], sent: [], renameSession: [], rewindFiles: [] };
    const pending = [];
    let inputEnded = false;
    let closed = false;
    let interrupted = false;
    let abort = new AbortController();
    let waiter = null;
    const notify = () => {
      const w = waiter;
      waiter = null;
      if (w) w();
    };
    const until = async (cond) => {
      while (!cond() && !closed) await new Promise((r) => (waiter = r));
    };
    const emit = (m) => channel.push(m);

    // Read the prompt input in the background.
    (async () => {
      if (typeof prompt === "string") pending.push(prompt);
      else {
        try {
          for await (const m of prompt) {
            log.sent.push(m);
            pending.push(textOf(m) ?? "");
            notify();
          }
        } catch {
          /* input failed: treat as ended */
        }
      }
      inputEnded = true;
      notify();
    })();

    const interruptRows = () => [
      { type: "user", message: { role: "user", content: [{ type: "text", text: "[Request interrupted by user]" }] }, parent_tool_use_id: null, session_id: recordedSession },
      { type: "result", subtype: "error_during_execution", is_error: true, errors: ["interrupted"], terminal_reason: "aborted_streaming", session_id: recordedSession },
    ];

    async function playTurn(text) {
      interrupted = false;
      abort = new AbortController();
      const turn = byPrompt.get(text) ?? (/^\s*\//.test(text) ? byPrompt.get(text.trim()) : undefined) ?? { // a command is found without its surrounding spaces, as Claude Code reads it

        interrupted: false,
        rows: [
          { type: "user", message: { role: "user", content: text }, parent_tool_use_id: null, session_id: recordedSession, isReplay: true },
          { type: "assistant", message: { model: "replay", role: "assistant", content: [{ type: "text", text: "(no recorded reply for this prompt)" }] }, parent_tool_use_id: null, session_id: recordedSession },
          { type: "result", subtype: "success", is_error: false, session_id: recordedSession },
        ],
      };
      const decisions = new Map();
      const open = new Set(); // asked about, result not yet emitted (only with `requests`)
      let promptSeen = false;
      for (const m of turn.rows) {
        if (closed) return;
        if (interrupted && !turn.interrupted) {
          for (const r of interruptRows()) emit(r);
          return endedByInterrupt();
        }
        if (isReplayUser(m) && !isLocalCommand(m)) {
          if (promptSeen) {
            await until(() => pending.length > 0 || interrupted);
            if (interrupted && !turn.interrupted) continue; // handled at the top of the next row
            if (pending.length) pending.shift();
          }
        }
        if (turn.interrupted && (m.aborted || /^\[Request interrupted/.test(textOf(m) ?? ""))) {
          await until(() => interrupted);
          if (closed) return;
        }
        // A mode the recording changed while a request was open is the answer's doing, not the recording's.
        if (open.size && m.type === "system" && m.subtype === "status" && m.permissionMode != null) continue;
        // A held tool result waits for its decision.
        const resultBlock = m.type === "user" && Array.isArray(m.message?.content) ? m.message.content.find((b) => b?.type === "tool_result" && decisions.has(b.tool_use_id)) : null;
        if (resultBlock) {
          const d = decisions.get(resultBlock.tool_use_id);
          await until(() => d.done || interrupted);
          if (interrupted && !turn.interrupted) continue;
          open.delete(resultBlock.tool_use_id);
          if (!d.result) emit(m);
          else if (requests) emitDecided(m, resultBlock, d);
          else {
            const denied = d.result?.behavior === "deny";
            const recordedDenied = resultBlock.is_error === true;
            if (denied === recordedDenied) emit(m);
            else {
              const content = denied ? d.result.message || "Denied by the user." : "The file has been written successfully.";
              emit({ ...m, message: { ...m.message, content: [{ type: "tool_result", tool_use_id: resultBlock.tool_use_id, content, is_error: denied }] }, tool_use_result: denied ? `Error: ${content}` : undefined });
            }
          }
          await tick();
          continue;
        }
        emit(m);
        if (isReplayUser(m) && !promptSeen && !isLocalCommand(m)) {
          promptSeen = true;
          for (const x of extra) if (x.afterPrompt === text) emit(x.message);
        }
        // A recorded request asks the caller's canUseTool (with `requests`); else only a recorded Write does.
        if (m.type === "assistant" && typeof options.canUseTool === "function") {
          for (const b of m.message?.content ?? []) {
            if (b?.type !== "tool_use" || decisions.has(b.id)) continue;
            let asked;
            let input = b.input;
            if (requests) {
              const rec = recorded.get(b.id);
              if (!rec) continue;
              asked = { ...rec.options };
              input = rec.input ?? b.input; // what the SDK was recorded giving canUseTool
            } else {
              if (m.parent_tool_use_id || b.name !== "Write") continue;
              asked = { toolUseID: b.id, title: `Claude wants to write ${b.input?.file_path ?? "a file"}`, displayName: "Write", suggestions: [{ type: "setMode", mode: "acceptEdits", destination: "session" }] };
            }
            const d = { done: false, result: null, tool: b.name };
            decisions.set(b.id, d);
            if (requests) open.add(b.id);
            Promise.resolve()
              .then(() => options.canUseTool(b.name, input, { ...asked, signal: abort.signal }))
              .then(
                (r) => {
                  log.canUseTool.push({ tool: b.name, input, options: asked, result: r });
                  d.result = r;
                },
                () => (d.result = { behavior: "deny", message: "aborted" }),
              )
              .finally(() => {
                d.done = true;
                notify();
              });
          }
        }
        await tick();
      }
      if (turn.interrupted) endedByInterrupt();
    }

    /** The tool result a decided request ends in: the recorded one only where the answer agrees with it. */
    function emitDecided(m, block, d) {
      const r = d.result;
      const id = block.tool_use_id;
      const say = (content, isError, detail) =>
        emit({ ...m, message: { ...m.message, content: [{ type: "tool_result", tool_use_id: id, content, ...(isError ? { is_error: true } : {}) }] }, tool_use_result: detail });
      if (r.behavior === "deny") {
        const content = r.message || "Denied by the user.";
        return say(content, true, `Error: ${content}`);
      }
      const mode = r.updatedPermissions?.find((u) => u.type === "setMode")?.mode ?? (d.tool === "ExitPlanMode" ? "default" : null);
      if (mode) emit({ type: "system", subtype: "status", status: null, permissionMode: mode, session_id: recordedSession });
      if (d.tool === "AskUserQuestion") return say(answeredText(r.updatedInput), false, { questions: r.updatedInput?.questions, answers: r.updatedInput?.answers });
      if (block.is_error !== true) return emit(m);
      return say(MADE_UP[d.tool] ?? "Done.", false, undefined);
    }

    function endedByInterrupt() {
      if (index < failAfterInterrupt) {
        channel.fail(new Error("Claude Code returned an error result: [ede_diagnostic] result_type=user last_content_type=n/a stop_reason=null"));
        closed = true;
      }
    }

    (async () => {
      while (!closed) {
        await until(() => pending.length > 0 || inputEnded);
        if (closed || !pending.length) break;
        await playTurn(pending.shift());
      }
      channel.end();
    })();

    const modelList = models ?? ["haiku", "sonnet", "opus"].map((value) => ({ value, displayName: value[0].toUpperCase() + value.slice(1), description: "", supportsEffort: true, supportedEffortLevels: ["low", "medium", "high", "xhigh", "max"] }));
    const it = channel[Symbol.asyncIterator]();
    const q = {
      log,
      next: () => it.next(),
      return: () => it.return(),
      throw: (e) => Promise.reject(e),
      [Symbol.asyncIterator]() {
        return q;
      },
      async interrupt() {
        log.interrupt++;
        interrupted = true;
        abort.abort();
        notify();
        return {};
      },
      async setPermissionMode(mode) {
        log.setPermissionMode.push(mode);
        emit({ type: "system", subtype: "status", status: null, permissionMode: mode, session_id: recordedSession });
        return { mode };
      },
      async setModel(model) {
        log.setModel.push(model);
        emit({ type: "user", message: { role: "user", content: `<local-command-stdout>Set model to ${model}</local-command-stdout>` }, parent_tool_use_id: null, session_id: recordedSession, isReplay: true });
      },
      async applyFlagSettings(s) {
        log.applyFlagSettings.push(s);
      },
      async renameSession(title, sessionId) {
        log.renameSession.push([title, sessionId]);
        trace?.("renameSession");
        if (renameRefuses) throw new Error("Claude Code refused the title");
        onRename?.(title, sessionId);
        emit({ type: "system", subtype: "session_title_changed", title, session_id: sessionId ?? recordedSession });
        if (renameThrows) throw new TypeError("Cannot read properties of undefined (reading 'length')");
      },
      async rewindFiles(id, opts = {}) {
        log.rewindFiles.push({ id, options: opts });
        const dry = opts?.dryRun === true;
        trace?.(dry ? "rewindFiles:dry" : "rewindFiles:real");
        const known = rewinds?.[id];
        if (!known) {
          if (dry) return { canRewind: false, error: NO_CHECKPOINT };
          throw new Error(NO_CHECKPOINT);
        }
        if (dry) return restored.has(id) ? { ...known, filesChanged: [], insertions: 0, deletions: 0 } : { ...known, filesChanged: [...known.filesChanged] };
        restored.add(id);
        return { canRewind: true, skippedLinks: 0 };
      },
      async supportedModels() {
        return modelList;
      },
      async supportedCommands() {
        return (commands ?? []).map((c) => ({ ...c }));
      },
      async accountInfo() {
        return { subscriptionType: "replay", apiProvider: "firstParty" };
      },
      async initializationResult() {
        return { commands: (commands ?? []).map((c) => ({ ...c })), agents: [], models: modelList, account: await q.accountInfo(), claude_code_version: "replay" };
      },
      async mcpServerStatus() {
        return [];
      },
      async streamInput() {},
      close() {
        closed = true;
        channel.end();
        notify();
      },
    };
    calls.push({ options, prompt, query: q });
    return q;
  }
  query.calls = calls;
  return query;
}
