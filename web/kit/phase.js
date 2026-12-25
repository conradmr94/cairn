// A session's phase in words, the same in every theme: whether a turn is under way, the words for the phase of the session
// shown (the bar's), and the words for a session in the list of live sessions. No DOM, no network.

/** Whether a turn is under way (so Stop means something). */
export function turnActive(state) {
  return state.phase === "working" || state.phase === "waiting" || (state.phase === "failed" && state.turnOk === null);
}

/**
 * The phase in words (U4): working, waiting on you, failed step, finished, stopped.
 * @returns {{ word: string, detail: string }}
 */
export function phaseWords(state) {
  switch (state.phase) {
    case "working":
      return { word: "Working", detail: state.now === "Working" ? "" : state.now ?? "" }; // never "Working Working"
    case "waiting":
      return { word: "Waiting on you", detail: state.now ?? "" };
    case "failed":
      return state.turnOk === false
        ? { word: "Stopped by an error", detail: "The turn did not finish. You can send another message." }
        : { word: "Failed step", detail: `${state.now ? `${state.now}. ` : ""}A step failed; the turn is still running.` };
    case "finished":
      return state.turnOk === false
        ? { word: "Stopped", detail: "The turn was stopped. You can send another message." }
        : { word: "Finished", detail: "Waiting for your next message." };
    default:
      return { word: "Ready", detail: "No message has been sent yet." };
  }
}

/** The words for a session's phase in the list of live sessions (summaries carry phase, turnOk, waiting, ended). */
export function summaryWords(s) {
  if (s.ended) return "ended";
  const { word } = phaseWords({ phase: s.phase, turnOk: s.turnOk ?? null, now: null });
  return s.waiting ? `${word} (${s.waiting} request${s.waiting === 1 ? "" : "s"} waiting)` : word;
}
