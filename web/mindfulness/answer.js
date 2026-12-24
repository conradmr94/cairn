// Mindfulness: answering. The card of a request that waits here is the kit's, complete (R3), and so are the rules that say which key may
// answer it and when (web/kit/request.js, guard.js, session.js). This only makes the card calmer once it is drawn, and never
// answers, binds a key, or removes a word of it. Its look is answer.css.
import { el } from "../kit/dom.js";

/** @param {import("./view.js").Page} page */
export function createAnswer(page) {
  const { sn } = page;

  /**
   * A calmer card: the kit's long paragraph of key help is put behind a small "Keys" disclosure in the same card (closed, reached by
   * Tab, read by a screen reader once opened). The kit's element is moved, not changed or removed; the same keys work either way.
   */
  function tidyRequest() {
    const help = sn.request.querySelector("p.hint.keys");
    if (!help || help.parentNode?.localName === "details") return;
    const box = el("details", { class: "req-keys" }, el("summary", { text: "Keys" }));
    help.parentNode.insertBefore(box, help);
    help.remove();
    box.append(help);
  }

  return {
    /** With every render inside a project, after the kit has drawn the request. */
    render: tidyRequest,
  };
}
