// The kit's (web/kit/), shared by every theme; web/plain/agents.js passes it on under its old name.
// The subagent list (F22) as plain data: what each was asked, its steps, whether it is running, what it
// returned, and how many are out now. No DOM, no network; the view draws it (tested in test/web-view.test.js).
//
// The list is made from `state.agents` and the steps in `state.items` that carry an agent's id, in one pass
// over the items. `live` says whether the session is still running: for a past session, or one that ended, a
// subagent that never finished is "unfinished", not "running", and nothing is "out now".
import { toText, firstLine } from "./format.js";

const MAX_DEPTH = 3;

/**
 * @param {{ agents?: Array<Object>, items?: Array<Object> }} state
 * @param {{ live?: boolean }} [opts]
 */
export function agentList(state, { live = true } = {}) {
  const agents = state?.agents ?? [];
  if (!agents.length) return [];
  const stepsOf = new Map();
  for (const item of state.items ?? []) {
    if (item.type !== "step" || item.agentId === null || item.agentId === undefined) continue;
    const list = stepsOf.get(item.agentId) ?? [];
    list.push(item);
    stepsOf.set(item.agentId, list);
  }
  const byId = new Map(agents.map((a) => [a.id, a]));
  const depthOf = (a) => {
    let depth = 1;
    for (let at = a.parentAgentId; at !== null && at !== undefined && depth < MAX_DEPTH; depth++) {
      if (!byId.has(at)) break;
      at = byId.get(at).parentAgentId;
    }
    return depth;
  };

  return agents.map((a) => {
    const running = live && a.status === "running";
    const status = a.status === "running" && !live ? "unfinished" : a.status;
    const steps = (stepsOf.get(a.id) ?? []).map((s) => {
      const stepStatus = s.ok === null ? (live ? "running" : "unfinished") : s.ok ? "ok" : "failed";
      return { id: s.id, label: s.label, status: stepStatus, why: s.ok === false && s.result ? firstLine(toText(s.result)) : null };
    });
    const doing = running ? (steps.find((s) => s.status === "running")?.label ?? "Working") : null;
    return {
      id: a.id,
      name: a.name || "subagent",
      task: a.task ?? null,
      prompt: typeof a.prompt === "string" && a.prompt ? a.prompt : null,
      status,
      running,
      words: WORDS[status] ?? status,
      ok: a.ok,
      result: toText(a.result),
      parentAgentId: a.parentAgentId ?? null,
      depth: depthOf(a),
      steps,
      doing,
    };
  });
}

const WORDS = {
  running: "Running",
  done: "Finished",
  failed: "Failed",
  unfinished: "Unfinished: no result was recorded",
};

/** How many are out now. */
export const outNow = (list) => list.filter((a) => a.running).length;

/** "2 subagents are out now", or "" when none is. */
export function outWords(list) {
  const n = outNow(list);
  return n === 0 ? "" : n === 1 ? "1 subagent is out now" : `${n} subagents are out now`;
}

/** The line over the list: "Subagents: 3, 2 out now". Empty when there are none. */
export function agentsHeading(list) {
  if (!list.length) return "";
  const n = outNow(list);
  return `Subagents: ${list.length}${n ? `, ${n} out now` : ""}`;
}
