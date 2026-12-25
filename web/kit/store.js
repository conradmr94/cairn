// The kit's (web/kit/): what a theme is handed of the store. The same state, meta, claudeAi and commands as web/store.js, less the one
// that answers a request: only the kit's request part answers, through the answer rules (request.js, typing.js, guard.js).
// Nothing here leads to the launch token: the store keeps it to itself, and this hands on only the store's functions and its
// meta, never the store object.

/**
 * The store as a theme gets it: `subscribe`, `getState`, `meta`, `claudeAi`, `close`, and every command but `answer`. Frozen, so the
 * missing command cannot be put back.
 * @param {ReturnType<import("../store.js").createStore>} store
 */
export function forTheme(store) {
  const commands = {};
  for (const [name, fn] of Object.entries(store.commands)) {
    if (name === "answer" || typeof fn !== "function") continue;
    commands[name] = (...args) => fn(...args);
  }
  return Object.freeze({
    subscribe: (fn) => store.subscribe(fn),
    getState: () => store.getState(),
    commands: Object.freeze(commands),
    claudeAi: Object.freeze({ ...store.claudeAi }),
    meta: Object.freeze({ ...store.meta }),
    close: () => store.close(),
  });
}
