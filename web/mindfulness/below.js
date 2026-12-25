// Mindfulness: "There is more below", on the line, while some of what stands over it is out of sight. A list, a form or the settings can be longer than the
// window, and what is cut off at the foot can look like the end. Pressed, it goes on by a windowful. It is there only while it is true: the air under the
// last thing does not count. (A request has the kit's own, web/kit/ask.js, which knows its parts.) Its look is overview.css.
import { el } from "../kit/dom.js";

const NEAR = 24; // px: closer to the foot than this, a thing is in the fade and not yet seen

/**
 * @param {HTMLElement} scroller what scrolls. Its children are there already: each is watched for growing.
 * @param {() => void} [atEnd] the last of it has come into sight by a press, and the word is gone: where the cursor goes
 */
export function createBelow(scroller, atEnd = null) {
  const node = el("button", { type: "button", class: "below", hidden: true, text: "There is more below" });
  function check() {
    const foot = scroller.getBoundingClientRect?.().bottom ?? 0;
    const ends = [...scroller.children].map((n) => n.getBoundingClientRect?.()).filter((r) => r?.height > 1).map((r) => r.bottom); // 1: what only a screen reader has
    const more = scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop > 6 && Math.max(...ends, -Infinity) > foot - NEAR;
    if (node.hidden === more) node.hidden = !more;
  }
  node.addEventListener("click", () => {
    scroller.scrollTop += Math.max(80, scroller.clientHeight - 90);
    check();
    if (node.hidden) atEnd?.();
  });
  scroller.addEventListener("scroll", check);
  const Seen = globalThis.ResizeObserver;
  if (Seen) {
    const seen = new Seen(check);
    for (const n of [scroller, ...scroller.children]) seen.observe(n);
  }
  return { node, check };
}
