// Mindfulness: the overview's large sentence and the project it speaks of are in sight together. In large words, in a low window or with long names the
// sentence could fill the screen and leave no project on it. So it is set smaller, by one step at a time, until the first project of the list (the one that
// waits, when one does) stands whole above the fade at the foot. The last steps say less, since the rows say it too: only the first sentence, then that
// one without its names. The very last, for a low window in large words, takes the air over the sentence and most of the fades as well. Where there is room
// nothing is changed. It is measured, because how many lines a name takes depends on the face, the size, the width and the name. All of it happens
// before the page is painted, so nothing is seen to jump. The sizes are overview.css's ([data-fit]).

export const STEPS = 6;
const SHORT = 5; // from this step on the sentence is in its shortest form

/**
 * @param {{ scroller: HTMLElement, title: HTMLElement, first: () => HTMLElement | null, say?: (short: boolean) => void, settle?: () => void, still?: () => boolean }} parts
 *   `first`: what has to be in sight, as the element whose children are its words; `say`: writes the sentence, whole or in its shortest form; `settle`: called after each step, for what else changes with it;
 *   `still`: true while the sentence keeps the size it has (someone is typing to find a project, and the first row is another with every letter)
 */
export function createFit({ scroller, title, first, say = () => {}, settle = () => {}, still = () => false }) {
  /** How far under the last clear line of the screen the row's words end, in px; null when there is nothing to measure. */
  function over() {
    const row = first();
    const box = scroller.getBoundingClientRect?.();
    if (!row || !box?.height) return null;
    const words = Math.max(...[...row.children].map((n) => n.getBoundingClientRect().bottom));
    const fade = parseFloat(globalThis.getComputedStyle?.(scroller)?.paddingBottom ?? "") || 0;
    return words + scroller.scrollTop - (box.bottom - fade);
  }
  function fit() {
    if (still() || over() === null) {
      // Nothing to measure now. With no project at all there is nothing to make room for either.
      if (!first() && !still()) delete title.dataset.fit;
      say(Number(title.dataset.fit ?? 0) >= SHORT);
      return void settle();
    }
    for (let step = 0; step <= STEPS; step++) {
      if (step) title.dataset.fit = String(step);
      else delete title.dataset.fit;
      say(step >= SHORT);
      settle();
      if (over() <= 0) return;
    }
  }
  const Seen = globalThis.ResizeObserver;
  if (Seen) {
    const seen = new Seen(fit); // the window, the face, the size of the words, the air between rows, or the page is shown again
    for (const n of [scroller, ...scroller.children]) seen.observe(n);
  }
  return { fit };
}
