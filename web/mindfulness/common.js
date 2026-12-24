// Mindfulness: the few small things that several of the page's files use. Nothing here keeps anything or draws anything.

/** A key pressed on its own (Shift aside), not a shortcut and not part of a character being composed. */
export const plainKey = (e) => !(e.ctrlKey || e.metaKey || e.altKey || e.isComposing);
/** Ctrl+Shift+`letter` (a capital), once however long it is held. */
export const chord = (e, letter) => e.ctrlKey && e.shiftKey && !e.metaKey && !e.altKey && !e.repeat && !e.isComposing && (e.code === `Key${letter}` || e.key === letter || e.key === letter.toLowerCase());
/** Whether the person has asked their system for less motion. Asked for when needed. */
export const stillAsked = () => Boolean(globalThis.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches);

export const setProp = (node, name, value) => node?.style?.setProperty?.(name, value);
export const dropProp = (node, name) => node?.style?.removeProperty?.(name);

/** The page's localStorage, or null where there is none (or it is refused). Asked for when needed. */
export function pageStorage() {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}
