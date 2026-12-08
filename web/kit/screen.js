// The kit's (web/kit/): the session screen's own keys, and whether its message box is shut. No DOM, no network, so it is all
// tested without a page (test/web-view.test.js); web/plain/sessions.js passes them on under their old names.

const plain = (e) => !(e.ctrlKey || e.metaKey || e.altKey || e.isComposing);

/** What a key does on a session's screen, live or past: "to-agents" (a), "to-sessions" (s: to the list beside it); or null. */
export function screenKey(e, { inField, inSession, hasAgents }) {
  if (inField || !inSession || !plain(e) || e.shiftKey || e.repeat) return null;
  if (e.key === "a" && hasAgents) return "to-agents";
  if (e.key === "s") return "to-sessions";
  return null;
}

/**
 * Whether the message box is shut (a past session, an ended one, one that is gone), and what it says then.
 * The view applies this before it moves the focus into the box: a disabled box cannot take focus.
 * @param {{ reading?: string|null, connection?: string }} meta
 * @returns {{ closed: boolean, placeholder: string }}
 */
export function promptState(meta) {
  const reading = Boolean(meta?.reading);
  const connection = meta?.connection;
  const closed = reading || connection === "ended" || connection === "gone";
  const placeholder = !closed ? "" : reading ? "" : connection === "gone" ? "This session is not running." : "This session has ended.";
  return { closed, placeholder };
}
