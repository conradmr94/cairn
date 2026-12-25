// The kit's (web/kit/): every theme answers through this guard.
// The guard on answering a request. Allow and Deny, by key or by click, both go through it.
//
// A request that has just appeared cannot be answered for `armMs`: a key still on its way, or a click
// meant for the request before it, must not answer one you have not seen. The same holds when it comes back into sight (again): the second click of a
// double click on the way back to it lands where Allow is. After one answer is taken, no
// second can be, until the answer fails (release) or a different request is shown. It knows nothing of
// the page, so it can be tested without one.
export function createAnswerGuard({ now = () => performance.now(), armMs = 500 } = {}) {
  let shown = null; // the requestId on screen
  let armedAt = 0;
  let answering = false;

  const ready = (requestId) => shown !== null && requestId === shown && !answering && now() >= armedAt;

  return {
    /** The request now on screen (null: none). A request that was already shown keeps its state. */
    show(requestId) {
      const id = requestId ?? null;
      if (id === shown) return;
      shown = id;
      answering = false;
      armedAt = id === null ? 0 : now() + armMs;
    },
    /** The request has come back into sight from under something: it is as if it had just appeared. */
    again() {
      if (shown !== null) armedAt = now() + armMs;
    },
    /** Whether an answer for this request would be taken now. */
    ready,
    /** Takes the right to answer: true once, for the request on screen, after it has been armed. */
    take(requestId) {
      if (!ready(requestId)) return false;
      answering = true;
      return true;
    },
    /** The answer did not go through: let the user try again. */
    release(requestId) {
      if (requestId === shown) answering = false;
    },
    get answering() {
      return answering;
    },
    armMs,
  };
}
