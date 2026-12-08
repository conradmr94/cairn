// The kit's (web/kit/), shared by every theme; web/plain/layout.js passes it on under its old name.
// How a waiting request is laid out: what can be long (its heading, subject and details) scrolls in a body, and the
// buttons that answer it are a footer outside that scroll area, so they never cover what is being allowed. A pure split
// of the children the request was drawn with; view.js puts the two parts into the panel.

/**
 * @template T
 * @param {T[] | undefined} children the panel's own children, in order
 * @param {(child: T) => boolean} isActions whether a child is a row of answer buttons
 * @returns {{ body: T[], foot: T[] }}
 */
export function splitActions(children, isActions) {
  const body = [];
  const foot = [];
  for (const child of Array.isArray(children) ? children : []) (isActions(child) ? foot : body).push(child);
  return { body, foot };
}
