// Session state: the one thing interface code reads (requirements U5, U6).
//
// `reduce(state, event)` is pure. It does no I/O, imports nothing, never changes what it is given, and
// the same file is served to the browser. The server and the browser both fold the same SessionEvents
// into the same SessionState. Event kinds are those of events.js.

/**
 * @typedef {"idle" | "working" | "waiting" | "failed" | "finished"} Phase
 *
 * @typedef {Object} PromptItem
 * @property {string} id
 * @property {"prompt"} type
 * @property {string | null} agentId
 * @property {string} text
 * @property {{ mediaType: string, bytes: number }[]} [images]   Only when the prompt had images: the type and size of each, never the bytes.
 * @property {string} [source]     Only when the user did not type it: "task-notification", Claude Code telling the model that a background task ended;
 *           "agent-message", a report a subagent handed back (`text` is the report alone).
 * @property {string} [from]       With source "agent-message": the id of the subagent that sent it.
 * @property {"claude.ai" | "session"} [sentFrom]   Only when it was not sent from here, while the session was connected to claude.ai: written there, or by
 *           another Claude session. They are words like any others: a fork and a rewind take them.
 * @property {string} [promptId]   Only when the adapter gave one: the id of this prompt that a fork or a rewind names
 *           (Claude Code's own id of the message). A prompt that was read mid-turn from the queue has none.
 * @property {string | null} ts
 *
 * @typedef {Object} ReplyItem
 * @property {string} id
 * @property {"reply"} type
 * @property {string | null} agentId
 * @property {string} text         The whole text, never cut.
 * @property {string | null} ts
 *
 * @typedef {Object} StepItem
 * @property {string} id           The tool call's id.
 * @property {"step"} type
 * @property {string | null} agentId   The agent that made the call (null: the main agent).
 * @property {string} tool         Tool name, e.g. "Write".
 * @property {string} label        Short and plain, e.g. "Read token.ts".
 * @property {*} input             What the tool was given, as the adapter sent it.
 * @property {*} result            What came back, or null until it does.
 * @property {boolean | null} ok   null while the step runs.
 * @property {true} [denied]       Only when it was asked about and refused, here or on claude.ai: it did not fail.
 * @property {"claude.ai"} [answeredAt]   Only when its request was answered there and not here.
 * @property {string | null} ts
 *
 * @typedef {Object} ThinkingItem  A block of the model's thinking that ended with text (an empty one is not kept).
 * @property {string} id
 * @property {"thinking"} type
 * @property {string | null} agentId
 * @property {string} label        "Thinking"
 * @property {string} text         The whole text.
 * @property {string | null} ts
 *
 * @typedef {Object} NoticeItem    Something that is not a prompt, reply or step but must stay visible.
 * @property {string} id
 * @property {"error" | "unknown" | "stopped"} type
 * @property {string | null} agentId
 * @property {string} label
 * @property {string} [message]    error: the message. A "stopped" notice (the user stopped the turn) has a label only.
 * @property {string} [kind]       unknown: the event kind that was not understood.
 * @property {*} [raw]             unknown: the raw message, or the whole event for an unrecognised kind.
 * @property {string | null} ts
 *
 * @typedef {Object} MarkerItem    The conversation was compacted or cleared, or the files were rewound (the log keeps what came before).
 * @property {string} id
 * @property {"compacted" | "cleared" | "rewound"} type
 * @property {null} agentId
 * @property {string} label
 * @property {string | null} [trigger]   compacted: "manual" or "auto"; null when not known (a reloaded session).
 * @property {number | null} [before]    compacted: tokens before, as Claude Code reported; null when not known.
 * @property {number | null} [after]     compacted: tokens after; null when not known.
 * @property {string} [to]               rewound: the id of the prompt the files were put back to (as before it).
 * @property {string[]} [files]          rewound: the files that were restored, relative to the session's folder where inside it.
 * @property {number} [added]            rewound: lines added by the restore, as Claude Code counted them in its dry run.
 * @property {number} [removed]          rewound: lines removed.
 * @property {string | null} ts
 *
 * @typedef {PromptItem | ReplyItem | StepItem | ThinkingItem | NoticeItem | MarkerItem} Item
 *
 * @typedef {Object} Request       Something waiting on the user.
 * @property {string} requestId
 * @property {"tool" | "question" | "plan" | string} type
 * @property {string | null} tool
 * @property {*} input
 * @property {string | null} title
 * @property {string | null} description        Claude Code's own words for the call; what the agent says of it is in `input`.
 * @property {string | null} blockedPath        The path Claude Code asks because of, as it found it: where a link, or a command, really leads.
 * @property {string | null} decisionReason     Why Claude Code asks, in its words; null when it does not say.
 * @property {string | null} decisionReasonType What kind of reason that is, when it says.
 * @property {Array<{ kind: string, label: string, destination: string, where: string }>} suggestions
 *           The "always allow" choices, in plain words; an answer picks one by its index (`choice`).
 * @property {Array<{ question: string, header: string, options: Array<{ label: string, description: string }>, multiSelect: boolean }> | null} questions
 *           For type "question"; null otherwise.
 * @property {string | null} plan         For type "plan": the whole plan, as markdown; null otherwise.
 * @property {string | null} agentId
 * @property {string | null} callId       The tool call it asks about: the id of its step.
 * @property {string | null} ts
 *
 * @typedef {Object} Agent         A subagent.
 * @property {string} id
 * @property {string | null} parentAgentId
 * @property {string | null} callId  The tool call that started it.
 * @property {string | null} name
 * @property {string | null} task    Short description of its task.
 * @property {string | null} prompt  What it was asked, whole (from `spawn`); null when not known.
 * @property {"running" | "done" | "failed"} status
 * @property {boolean | null} ok
 * @property {*} result
 *
 * @typedef {Object} Task         One entry of the agent's own task list (its TaskCreate and TaskUpdate calls, folded).
 * @property {string} id
 * @property {string} text
 * @property {"pending" | "in_progress" | "completed"} status
 *
 * @typedef {Object} BackgroundTask   A shell command or agent that runs on after the turn that started it.
 * @property {string} id            The id Claude Code gave it; the only thing stopTask accepts.
 * @property {string} kind          "bash", "agent", or the task type Claude Code named, without its "local_".
 * @property {string} label
 * @property {boolean} running      false once it ended, however it ended; it stays in the list.
 * @property {string | null} startedAt   ISO time, when Claude Code said.
 * @property {string} [note]        Only when Undivided lost track of it (Claude Code stopped while it ran): in words, not a result.
 *
 * @typedef {Object} SessionState
 * @property {string | null} id
 * @property {string | null} title        The first prompt, shortened; or the title the session was given (a `title` event), whole.
 * @property {{ sessionId: string, at: string | null } | undefined} [forkedFrom]
 *           Only on a session that Undivided forked in this run (initialState's `forkedFrom`): the session it is a fork of and the prompt
 *           it was cut before (null: the whole conversation). A reload from history does not know this: the transcript does not say it.
 * @property {string | null} cwd
 * @property {Phase} phase
 * @property {string | null} mode
 * @property {string | null} model
 * @property {string | null} effort
 * @property {Item[]} items               In the order they happened, subagents' included (each carries its agentId).
 * @property {{ text: string, thinking: string } | null} live   Text still arriving, for the main agent.
 * @property {Request[]} requests
 * @property {Agent[]} agents
 * @property {string[]} queue             Messages sent mid-turn and not yet read.
 * @property {Array<string | null>} queueIds   The adapter's id for each queued message, same order as `queue`.
 * @property {string | null} now          What the agent is doing at this moment, in plain words.
 * @property {number | null} contextUsed  Always null (the number is `context.used`).
 * @property {boolean | null} turnOk      How the latest turn ended (null while it runs or before any).
 * @property {string | null} turnStartedAt   ISO time: when the latest turn began, which is when its first message was sent. A message read while it
 *           runs does not begin another. null before any, and when the transcript does not say.
 * @property {string | null} turnEndedAt     ISO time: when it ended; null while it runs.
 * @property {"ok" | "stopped" | "failed" | null} turnEnd   How it ended, in one word: "stopped" is by the user. null while it runs.
 * @property {Task[]} tasks               The agent's task list; empty when it keeps none.
 * @property {BackgroundTask[]} background   Background tasks the session reported, running or ended, in the order they started.
 * @property {{ used: number, max: number | null, percent?: number } | null} context
 *           How full the context is, as the SDK reported it at the end of the last turn; `percent` only when it gave one.
 * @property {{ costUsd: number, turns: number } | null} usage
 *           The SDK's cost estimate so far (cumulative; restarts at /clear) and the model turns it covers. null until a turn ends.
 * @property {{ plan: string } | null} account   The plan name (the account's subscription type) and nothing else about the account.
 * @property {{ name: string, words: string, differs: string | null, perUse: boolean } | null} connection   What the session runs on: the name of
 *           the connection it was started with, what Claude Code reports, in words, a sentence when the two differ, and whether it is billed by use.
 * @property {{ text: string } | null} limits    A rate-limit status that is not the normal one, in plain text; null otherwise.
 * @property {{ stands: "connecting" | "connected" | "reconnecting" | "lost", url: string | null, why: string | null } | null} claudeAi
 *           The session's connection to claude.ai, as Claude Code reported it. null: it has none (off). `url` is where it is there. `why` is a
 *           sentence for a loss that has a reason of its own, else null. Never kept on disk, and never what a past session has.
 * @property {string} [claudeAiRefused]   Only while it is off: why the last try to connect it came to nothing, for a page that did not ask itself.
 * @property {true} [watching]            Only on a past session Undivided is watching: another program runs it, Undivided only reads it,
 *           and nothing can be sent to it from here.
 * @property {string} [watchNote]         Only with `watching`: that, in a sentence.
 * @property {boolean} [heldElsewhere]    Only when it is known whether another program has this session open (a past session or a watched one).
 * @property {string} [heldStatus]        Only with `heldElsewhere: true` and when the other program says it: "busy", "waiting" or "idle".
 *
 * A `notice` item ({ id, type: "notice", agentId: null, label, ts }) is a sentence Undivided adds to the log of a watched session,
 * e.g. when another program branched the transcript and the list was rebuilt.
 */

const TITLE_MAX = 60;

/**
 * @param {{ id?: string | null, title?: string | null, cwd?: string | null, mode?: string | null, model?: string | null, effort?: string | null, forkedFrom?: { sessionId: string, at: string | null } | null, watching?: boolean, watchNote?: string, heldElsewhere?: boolean | null, heldStatus?: string | null }} [info]
 * @returns {SessionState}
 */
export function initialState(info = {}) {
  const i = info ?? {};
  return {
    id: i.id ?? null,
    title: i.title ?? null,
    ...(i.forkedFrom ? { forkedFrom: { sessionId: i.forkedFrom.sessionId, at: i.forkedFrom.at ?? null } } : {}),
    ...(i.watching ? { watching: true, ...(typeof i.watchNote === "string" ? { watchNote: i.watchNote } : {}) } : {}),
    ...(typeof i.heldElsewhere === "boolean" ? { heldElsewhere: i.heldElsewhere, ...(i.heldElsewhere && typeof i.heldStatus === "string" ? { heldStatus: i.heldStatus } : {}) } : {}),
    cwd: i.cwd ?? null,
    phase: "idle",
    mode: i.mode ?? null,
    model: i.model ?? null,
    effort: i.effort ?? null,
    items: [],
    live: null,
    requests: [],
    agents: [],
    queue: [],
    queueIds: [],
    now: null,
    contextUsed: null,
    turnOk: null,
    turnStartedAt: null,
    turnEndedAt: null,
    turnEnd: null,
    tasks: [],
    background: [],
    context: null,
    usage: null,
    account: null,
    connection: null,
    limits: null,
    claudeAi: null,
  };
}

/**
 * Fold one event into the state. Returns a new state, or the same object when the event changes nothing.
 * @param {SessionState} state
 * @param {Object} event  A SessionEvent.
 * @returns {SessionState}
 */
export function reduce(state, event) {
  if (!event || typeof event.kind !== "string") return state;
  const next = apply(state, event);
  return next === state ? state : withNow(next);
}

/**
 * Fold many events into the state in one pass: the result is what folding them one at a time with `reduce`
 * gives, but the log is copied once, not once per event, so a long history costs time in proportion to its
 * length. The state it is given is not changed. An event the reducer cannot fold is skipped (a past session
 * is not stopped for one). Used to read a past session and to seed a resumed one.
 * @param {SessionState} state
 * @param {Object[]} events
 * @returns {SessionState}
 */
export function reduceAll(state, events) {
  let cur = { ...state, items: state.items.slice() };
  const own = { items: cur.items, steps: new Map() };
  own.items.forEach((item, i) => item.type === "step" && own.steps.set(item.id, i));
  let changed = false;
  batch = own;
  try {
    for (const event of events) {
      if (!event || typeof event.kind !== "string") continue;
      let next;
      try {
        next = apply(cur, event);
      } catch {
        continue;
      }
      if (next !== cur) {
        cur = next;
        changed = true;
      }
    }
  } finally {
    batch = null;
  }
  // `now` is worked out from the rest of the state, so once at the end gives what working it out each time gave.
  return changed ? withNow(cur) : state;
}

// While reduceAll runs, the log it owns is added to and changed in place (see `append`, `setAt`, `findStep`).
let batch = null;

/** `items` with `item` at the end: a new list, or the owned one itself during reduceAll. */
function append(items, item) {
  if (batch && items === batch.items) {
    if (item.type === "step") batch.steps.set(item.id, items.length);
    items.push(item);
    return items;
  }
  return [...items, item];
}

/** `items` with entry `at` replaced: a new list, or the owned one itself during reduceAll. */
function setAt(items, at, value) {
  if (batch && items === batch.items) {
    items[at] = value;
    return items;
  }
  return items.map((v, i) => (i === at ? value : v));
}

// ---- events -----------------------------------------------------------------------------------

function apply(state, e) {
  const agentId = e.agentId ?? null;
  const ts = e.ts ?? null;
  switch (e.kind) {
    case "session": {
      const patch = {};
      for (const k of ["cwd", "mode", "model", "effort"]) if (e[k] !== undefined) patch[k] = e[k];
      if (e.sessionId) patch.id = e.sessionId;
      if (e.plan !== undefined) patch.account = typeof e.plan === "string" && e.plan ? { plan: e.plan } : null;
      return { ...state, ...patch };
    }

    case "prompt": {
      const text = str(e.text);
      const images = imagesOf(e.images);
      const source = typeof e.source === "string" && e.source ? e.source : null;
      const promptId = typeof e.promptId === "string" && e.promptId ? e.promptId : null;
      const from = source === "agent-message" && typeof e.from === "string" && e.from ? e.from : null;
      const sentFrom = SENT_FROM.has(e.sentFrom) ? e.sentFrom : null;
      const shape = (id) => ({ id, type: "prompt", agentId, text, ...(images ? { images } : {}), ...(source ? { source } : {}), ...(from ? { from } : {}), ...(sentFrom ? { sentFrom } : {}), ...(promptId && agentId === null ? { promptId } : {}), ts });
      if (agentId !== null) return { ...state, items: append(state.items, shape(nextId(state, "p"))) };
      const closed = closeLive(state);
      // By id when the adapter gave one (null: this prompt was never queued), else by text. One that was not sent from here was never queued
      // here, whatever its words are.
      const i = sentFrom ? -1 : e.queueId === undefined ? state.queue.indexOf(text) : e.queueId === null ? -1 : state.queueIds.indexOf(e.queueId);
      const { queue, queueIds } = dequeue(state, i);
      // The message was shown when it was sent (`sending`): this is Claude Code saying it has read it. The same row, now with its id.
      const shown = typeof e.sendId === "string" ? closed.items.findLastIndex((i) => i.sending === true && i.sendId === e.sendId) : -1;
      const items = shown >= 0 ? setAt(closed.items, shown, shape(closed.items[shown].id)) : append(closed.items, shape(nextId(closed, "p")));
      return {
        ...closed,
        items,
        queue,
        queueIds,
        title: state.title ?? (source ? null : shorten(text || (images ? "(image)" : ""))),
        phase: state.requests.length ? "waiting" : "working",
        ...turnBegins(state, ts),
      };
    }

    case "title": {
      // A name the session was given (a rename, by Undivided or elsewhere): it replaces the first prompt as the title, whole.
      if (typeof e.title !== "string" || !e.title.trim()) return state;
      return e.title === state.title ? state : { ...state, title: e.title };
    }

    case "rewound": {
      // The files were put back. A transcript does not record it, so a reload does not show this.
      // The marker says what was done and no more: `left` are the files a second look found still differing, `skipped` the
      // links the restore did not follow, `failed` a restore that stopped partway, `unchecked` that the second look failed.
      const count = (v) => (Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);
      const names = (v) => (Array.isArray(v) ? v.filter((f) => typeof f === "string") : []);
      const files = names(e.files);
      const left = names(e.left);
      const outside = names(e.outside);
      const more = count(e.more);
      const skipped = count(e.skipped);
      const failed = e.failed === true;
      const unchecked = e.unchecked === true;
      const total = files.length + more;
      let label = failed
        ? "The restore failed partway; the files may have changed"
        : left.length
          ? `Some files could not be put back (${left.length} still differ)`
          : total
            ? `Files were put back (${total})`
            : "Files were put back";
      if (unchecked && !failed) label += "; it could not be checked that all were put back";
      if (skipped) label += `; ${skipped} ${skipped === 1 ? "link was" : "links were"} skipped`;
      const marker = {
        id: nextId(state, "k"),
        type: "rewound",
        agentId: null,
        label,
        to: typeof e.to === "string" ? e.to : null,
        files,
        added: Number.isFinite(e.added) ? e.added : 0,
        removed: Number.isFinite(e.removed) ? e.removed : 0,
        ...(more ? { more } : {}),
        ...(outside.length ? { outside } : {}),
        ...(skipped ? { skipped } : {}),
        ...(left.length ? { left } : {}),
        ...(unchecked ? { unchecked: true } : {}),
        ...(failed ? { failed: true } : {}),
        ts,
      };
      return { ...state, items: append(state.items, marker) };
    }

    case "held": {
      // Whether another program has this session open changed (E3). Only a watched or a past session's state carries it.
      if (typeof e.heldElsewhere !== "boolean") return state;
      const status = e.heldElsewhere && typeof e.heldStatus === "string" ? e.heldStatus : undefined;
      if (state.heldElsewhere === e.heldElsewhere && state.heldStatus === status) return state;
      const { heldStatus: _drop, ...rest } = state;
      return { ...rest, heldElsewhere: e.heldElsewhere, ...(status ? { heldStatus: status } : {}) };
    }

    case "notice": {
      // A sentence of Undivided's own in the log (E3): what happened to the list of a watched session. Shown as it is.
      if (typeof e.message !== "string" || !e.message) return state;
      return { ...state, items: append(state.items, { id: nextId(state, "n"), type: "notice", agentId: null, label: e.message, ts }) };
    }

    case "sending": {
      // A message sent while no turn ran: it is in the conversation at once, before Claude Code has started up and read it
      // (which can take seconds). The `prompt` that follows with the same `sendId` takes this row's place.
      if (agentId !== null) return state;
      const text = str(e.text);
      const images = imagesOf(e.images);
      const closed = closeLive(state);
      const item = { id: nextId(closed, "p"), type: "prompt", agentId: null, text, ...(images ? { images } : {}), sending: true, sendId: str(e.sendId), ts };
      return { ...closed, items: append(closed.items, item), title: state.title ?? shorten(text || (images ? "(image)" : "")), phase: state.requests.length ? "waiting" : "working", ...turnBegins(state, ts) };
    }

    case "queued":
      return { ...state, queue: [...state.queue, str(e.text)], queueIds: [...state.queueIds, e.queueId ?? null] };

    case "unqueued": {
      // A queued message that will not be read. It leaves the queue and stays visible as "not sent".
      const text = str(e.text);
      const i = e.queueId != null ? state.queueIds.indexOf(e.queueId) : state.queue.indexOf(text);
      const { queue, queueIds } = dequeue(state, i);
      const notice = {
        id: nextId(state, "e"),
        type: "error",
        agentId,
        label: "A queued message was not sent",
        message: `${text}${e.reason ? ` (${str(e.reason)})` : ""}`,
        ts,
      };
      return { ...state, queue, queueIds, items: append(state.items, notice) };
    }

    case "text_delta":
    case "thinking_delta": {
      if (agentId !== null) return state; // only the main agent streams into `live`; its blocks arrive whole
      const key = e.kind === "text_delta" ? "text" : "thinking";
      const live = state.live ?? { text: "", thinking: "" };
      return { ...state, live: { ...live, [key]: live[key] + str(e.text) } };
    }

    case "thinking": {
      // A block that ended. With text it is kept in the log; an empty one (a signature only) leaves nothing.
      const text = str(e.text);
      const kept = text.trim() !== "";
      const items = kept ? append(state.items, { id: nextId(state, "t"), type: "thinking", agentId, label: "Thinking", text, ts }) : state.items;
      let live = state.live;
      if (agentId === null && live) {
        live = { ...live, thinking: "" };
        if (!live.text) live = null;
      }
      return live === state.live && !kept ? state : { ...state, items, live };
    }

    case "text": {
      const text = str(e.text);
      const items = text ? append(state.items, { id: nextId(state, "r"), type: "reply", agentId, text, ts }) : state.items;
      let live = state.live;
      if (agentId === null && live) {
        live = { ...live, text: "" };
        if (!live.thinking) live = null;
      }
      return { ...state, items, live };
    }

    case "tool": {
      const at = findStep(state.items, e.callId);
      if (at >= 0) {
        const old = state.items[at];
        const filled = { ...old, input: old.input ?? e.input ?? null, label: old.label || labelOf(e.name, e.detail) };
        return { ...state, items: setAt(state.items, at, filled) };
      }
      const step = {
        id: e.callId ?? nextId(state, "s"),
        type: "step",
        agentId,
        tool: e.name ?? "tool",
        label: labelOf(e.name, e.detail),
        input: e.input ?? null,
        result: null,
        ok: null,
        ts,
      };
      return { ...state, items: append(state.items, step) };
    }

    case "tool_result": {
      const ok = typeof e.ok === "boolean" ? e.ok : null;
      const at = findStep(state.items, e.callId);
      // Its request was answered on claude.ai: only now is it known how. One that was allowed there and went wrong did fail.
      const there = e.answeredAt === "claude.ai" ? { answeredAt: e.answeredAt, ...(e.allowed === false ? { denied: true } : {}) } : {};
      let items;
      if (at >= 0) {
        const { denied, ...step } = state.items[at];
        // A yes from there that Claude Code took before a no from here: it was not refused.
        items = setAt(state.items, at, { ...(denied && !there.answeredAt ? state.items[at] : step), result: e.result ?? null, ok, ...there });
      } else {
        // A result with no step before it: keep it visible rather than drop it.
        const orphan = {
          id: e.callId ?? nextId(state, "s"),
          type: "step",
          agentId,
          tool: "result",
          label: "A result with no step",
          input: null,
          result: e.result ?? null,
          ok,
          ...there,
          ts,
        };
        items = append(state.items, orphan);
      }
      const next = { ...state, items };
      return isActive(state.phase) ? { ...next, phase: activePhase(next) } : next;
    }

    case "request": {
      const request = {
        requestId: e.requestId,
        type: e.type ?? "tool",
        tool: e.tool ?? null,
        input: e.input ?? null,
        title: e.title ?? null,
        description: e.description ?? null,
        blockedPath: e.blockedPath ?? null,
        decisionReason: e.decisionReason ?? null,
        decisionReasonType: e.decisionReasonType ?? null,
        suggestions: Array.isArray(e.suggestions) ? e.suggestions : [],
        questions: Array.isArray(e.questions) ? e.questions : null,
        plan: typeof e.plan === "string" ? e.plan : null,
        agentId,
        callId: typeof e.callId === "string" ? e.callId : null,
        ts,
      };
      const rest = state.requests.filter((r) => r.requestId !== e.requestId);
      return { ...state, requests: [...rest, request], phase: "waiting" };
    }

    case "request_closed": {
      const closed = state.requests.find((r) => r.requestId === e.requestId);
      if (!closed) return state;
      // A step that was refused did not fail: it is marked, so that it can be said as what it is. `allowed: null` is a request that went away
      // without an answer from here (answered on claude.ai, or not asked any more): nothing is claimed until its result says it.
      const step = e.allowed === false && closed.callId !== null ? findStep(state.items, closed.callId) : -1;
      const next = { ...state, requests: state.requests.filter((r) => r.requestId !== e.requestId), ...(step >= 0 ? { items: setAt(state.items, step, { ...state.items[step], denied: true }) } : {}) };
      return state.phase === "waiting" ? { ...next, phase: activePhase(next) } : next;
    }

    case "spawn": {
      const id = e.agentId;
      const parentAgentId = e.parentAgentId ?? null;
      const agent = {
        id,
        parentAgentId,
        callId: e.callId ?? null,
        name: e.name ?? null,
        task: e.detail ?? null,
        prompt: typeof e.prompt === "string" ? e.prompt : null,
        status: "running",
        ok: null,
        result: null,
      };
      const agents = upsert(state.agents, (a) => a.id === id, agent);
      let items = state.items;
      if (findStep(items, e.callId) < 0) {
        // The tool call that started the agent normally arrives first; if it did not, show it now.
        items = append(items, {
          id: e.callId ?? nextId(state, "s"),
          type: "step",
          agentId: parentAgentId,
          tool: e.name ?? "Agent",
          label: labelOf(e.name ?? "Agent", e.detail),
          input: null,
          result: null,
          ok: null,
          ts,
        });
      }
      return { ...state, agents, items };
    }

    case "agent_end": {
      const id = e.agentId;
      const done = { status: e.ok === false ? "failed" : "done", ok: typeof e.ok === "boolean" ? e.ok : null, result: e.result ?? null };
      const known = state.agents.find((a) => a.id === id);
      const agent = known
        ? { ...known, ...done }
        : { id, parentAgentId: e.parentAgentId ?? null, callId: null, name: null, task: null, prompt: null, ...done };
      return { ...state, agents: upsert(state.agents, (a) => a.id === id, agent) };
    }

    case "turn_end": {
      const closed = closeLive(state);
      // A turn the user stopped is marked in the log, where a later message cannot hide it.
      const items = e.stopped === true ? append(closed.items, { id: nextId(closed, "x"), type: "stopped", agentId: null, label: "You stopped this turn", ts }) : closed.items;
      const usage = usageOf(e.usage) ?? closed.usage;
      return { ...closed, items, usage, phase: "finished", turnOk: e.ok !== false, turnEndedAt: ts, turnEnd: e.stopped === true ? "stopped" : e.ok === false ? "failed" : "ok" };
    }

    case "tasks": {
      if (!Array.isArray(e.tasks)) return state;
      return { ...state, tasks: tasksOf(e.tasks) };
    }

    case "background": {
      if (typeof e.taskId !== "string" || !e.taskId) return state;
      const old = state.background.find((b) => b.id === e.taskId);
      const next = {
        id: e.taskId,
        kind: typeof e.taskKind === "string" && e.taskKind ? e.taskKind : old?.kind ?? "task",
        label: typeof e.label === "string" ? e.label : old?.label ?? "",
        running: typeof e.running === "boolean" ? e.running : old?.running ?? true,
        startedAt: e.startedAt !== undefined ? (typeof e.startedAt === "string" ? e.startedAt : null) : old?.startedAt ?? null,
      };
      const note = typeof e.note === "string" && e.note ? e.note : old?.note;
      if (note) next.note = note;
      if (old && old.kind === next.kind && old.label === next.label && old.running === next.running && old.startedAt === next.startedAt && old.note === next.note) return state;
      return { ...state, background: upsert(state.background, (b) => b.id === e.taskId, next) };
    }

    case "context": {
      if (!Number.isFinite(e.used)) return state;
      const context = { used: e.used, max: Number.isFinite(e.max) ? e.max : null, ...(Number.isFinite(e.percent) ? { percent: e.percent } : {}) };
      return { ...state, context };
    }

    case "connection": {
      if (typeof e.name !== "string" || typeof e.words !== "string") return state;
      return { ...state, connection: { name: e.name, words: e.words, differs: typeof e.differs === "string" && e.differs ? e.differs : null, perUse: e.perUse === true } };
    }

    case "claude_ai": {
      const { claudeAiRefused, ...rest } = state;
      if (e.stands === "off") return state.claudeAi === null ? state : { ...rest, claudeAi: null, ...(typeof e.why === "string" && e.why ? { claudeAiRefused: e.why } : {}) };
      if (!CLAUDE_AI_STANDS.has(e.stands)) return state;
      const old = state.claudeAi ?? null;
      const url = typeof e.url === "string" && e.url ? e.url : e.stands === "connecting" || e.url === null ? null : old?.url ?? null; // it is said once, when it connects
      const why = typeof e.why === "string" && e.why ? e.why : null;
      if (old && old.stands === e.stands && old.url === url && old.why === why) return state;
      return { ...rest, claudeAi: { stands: e.stands, url, why } };
    }

    case "limits":
      return { ...state, limits: typeof e.text === "string" && e.text ? { text: e.text } : null };

    case "compacted": {
      const count = (v) => (Number.isFinite(v) ? v : null);
      const marker = { id: nextId(state, "k"), type: "compacted", agentId: null, label: "The conversation was compacted", trigger: typeof e.trigger === "string" ? e.trigger : null, before: count(e.before), after: count(e.after), ts };
      return { ...state, items: append(state.items, marker) };
    }

    case "cleared": {
      // A new conversation: what the old one had running or listed is not part of it. The log keeps what was said.
      const closed = closeLive(state);
      const marker = { id: nextId(closed, "k"), type: "cleared", agentId: null, label: "The conversation was cleared", ts };
      // The /clear that was sent while a turn ran is spent (it ran): it leaves the queue without a notice. An agent that
      // was still running is not part of the new conversation, and nothing says how it ended.
      const { queue, queueIds } = e.queueId != null ? dequeue(closed, closed.queueIds.indexOf(e.queueId)) : closed;
      const lost = { status: "failed", ok: false, result: "Ended when the conversation was cleared; Undivided lost track of how it finished." };
      const agents = closed.agents.some((a) => a.status === "running") ? closed.agents.map((a) => (a.status === "running" ? { ...a, ...lost } : a)) : closed.agents;
      return { ...closed, items: append(closed.items, marker), queue, queueIds, agents, tasks: [], background: [], context: null, usage: null };
    }

    case "turn_error": {
      const closed = closeLive(state);
      const notice = { id: nextId(closed, "e"), type: "error", agentId, label: "The turn stopped with an error", message: str(e.message), ts };
      return { ...closed, items: append(closed.items, notice), phase: "failed", turnOk: false, turnEndedAt: ts, turnEnd: "failed" };
    }

    case "unknown": {
      const notice = { id: nextId(state, "u"), type: "unknown", agentId, label: "A message Undivided does not recognise", kind: "unknown", raw: e.raw ?? null, ts };
      return { ...state, items: append(state.items, notice) };
    }

    default: {
      // N18: an event kind this version has never heard of stays visible, whole.
      const notice = { id: nextId(state, "u"), type: "unknown", agentId, label: `A message Undivided does not recognise (${e.kind})`, kind: e.kind, raw: e, ts };
      return { ...state, items: append(state.items, notice) };
    }
  }
}

const SENT_FROM = new Set(["claude.ai", "session"]);
const CLAUDE_AI_STANDS = new Set(["connecting", "connected", "reconnecting", "lost"]);

// ---- derived pieces ---------------------------------------------------------------------------

const isActive = (phase) => phase === "working" || phase === "waiting" || phase === "failed";

/** What a message of the main conversation says about the turn: it begins one, or is read in the one that runs. */
const turnBegins = (state, ts) => ({ turnOk: null, turnStartedAt: isActive(state.phase) && state.turnOk === null ? state.turnStartedAt ?? ts : ts, turnEndedAt: null, turnEnd: null });

/** The phase while a turn runs: a pending request first, then a step that failed and has not been followed by one that worked. */
function activePhase(state) {
  if (state.requests.length) return "waiting";
  return latestStepFailed(state.items) ? "failed" : "working";
}

/** Whether the most recent finished step of the current turn failed. */
function latestStepFailed(items) {
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if (item.type === "prompt" && item.agentId === null) return false;
    if (item.type === "error") return false;
    if (item.type === "step" && item.ok !== null) return item.ok === false;
  }
  return false;
}

/** `now`, in plain words, worked out from the rest of the state. */
function withNow(state) {
  const now = describeNow(state);
  return now === state.now ? state : { ...state, now };
}

function describeNow(state) {
  if (state.phase === "idle" || state.phase === "finished" || state.turnOk !== null) return null;
  if (state.requests.length) {
    const r = state.requests[state.requests.length - 1];
    return `Waiting for you: ${r.title ?? r.tool ?? "a question"}`;
  }
  for (let i = state.items.length - 1; i >= 0; i--) {
    const item = state.items[i];
    if (item.type === "prompt" && item.agentId === null) break;
    if (item.type === "step" && item.ok === null) return item.label;
  }
  if (state.live?.text) return "Writing a reply";
  if (state.live?.thinking) return "Thinking";
  return "Working";
}

// ---- small helpers ----------------------------------------------------------------------------

/** If text was still arriving when a turn ended, keep what was shown as a reply rather than lose it. */
function closeLive(state) {
  const live = state.live;
  if (!live) return state;
  if (!live.text) return { ...state, live: null };
  const reply = { id: nextId(state, "r"), type: "reply", agentId: null, text: live.text, ts: null };
  return { ...state, items: append(state.items, reply), live: null };
}

/** The queue without entry `i` (nothing removed when `i` is negative). */
function dequeue(state, i) {
  if (i < 0) return { queue: state.queue, queueIds: state.queueIds };
  return { queue: [...state.queue.slice(0, i), ...state.queue.slice(i + 1)], queueIds: [...state.queueIds.slice(0, i), ...state.queueIds.slice(i + 1)] };
}

// Items are only ever appended, so the count makes a unique id.
const nextId = (state, prefix) => `${prefix}${state.items.length}`;

const str = (v) => (typeof v === "string" ? v : v == null ? "" : String(v));

function labelOf(name, detail) {
  const n = str(name) || "tool";
  const d = str(detail);
  return d ? `${n} ${d}` : n;
}

/** An event's images as the state keeps them: [{ mediaType, bytes }] and nothing else, or null for none. */
function imagesOf(list) {
  if (!Array.isArray(list)) return null;
  const out = list.filter((i) => i && typeof i.mediaType === "string").map((i) => ({ mediaType: i.mediaType, bytes: Number.isFinite(i.bytes) ? i.bytes : 0 }));
  return out.length ? out : null;
}

/** The first prompt as a title: whitespace collapsed, cut at TITLE_MAX characters. */
function shorten(text) {
  const s = text.replace(/\s+/g, " ").trim();
  if (!s) return null;
  if (s.length <= TITLE_MAX) return s;
  const cut = s.slice(0, TITLE_MAX - 1).trimEnd();
  return `${cut}…`;
}

function findStep(items, callId) {
  if (callId == null) return -1;
  if (batch && items === batch.items) return batch.steps.get(callId) ?? -1;
  for (let i = items.length - 1; i >= 0; i--) if (items[i].type === "step" && items[i].id === callId) return i;
  return -1;
}

const TASK_STATUS = new Set(["pending", "in_progress", "completed"]);

/** An event's tasks as the state keeps them: [{ id, text, status }]; an entry without an id or a text is left out. */
function tasksOf(list) {
  const out = [];
  for (const t of list) {
    if (!t || typeof t !== "object" || typeof t.text !== "string") continue;
    if (!(typeof t.id === "string" && t.id) && !Number.isFinite(t.id)) continue;
    out.push({ id: String(t.id), text: t.text, status: TASK_STATUS.has(t.status) ? t.status : "pending" });
  }
  return out;
}

/** A turn's usage as the state keeps it, or null when the event had none. */
function usageOf(u) {
  if (!u || typeof u !== "object" || !Number.isFinite(u.costUsd)) return null;
  return { costUsd: u.costUsd, turns: Number.isFinite(u.turns) ? u.turns : 0 };
}

const replaceAt = (list, at, value) => list.map((v, i) => (i === at ? value : v)); // `upsert`'s: agents are few

function upsert(list, match, value) {
  const at = list.findIndex(match);
  return at < 0 ? [...list, value] : replaceAt(list, at, value);
}
