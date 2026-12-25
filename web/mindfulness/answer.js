// Mindfulness: answering. While a request waits it has the page: what it wants, large; what to judge it by; and the two answers, just over the line. The
// words, the answers, "There is more below", and the rules that say which key may answer and when are the kit's (web/kit: plain.js, ask.js, request.js,
// guard.js, typing.js). This only gives it the room, the line (which says no with a reason, unless the message box is in use), and the way to read what
// led to it and come back. It never answers, binds no key, and takes no word of the request away. Its look is answer.css.
import { el } from "../kit/dom.js";

/** @param {import("./view.js").Page} page */
export function createAnswer(page) {
  const { sn, nodes } = page;
  const screen = nodes.sessionScreen;
  const attachments = document.getElementById("attachments");
  const back = el("button", { type: "button", class: "readback", text: "Read the conversation" });
  back.addEventListener("click", () => read(!screen.hasAttribute("data-reading-back")));

  function read(on) {
    if (on) {
      screen.setAttribute("data-reading-back", "");
      sn.log.scrollTop = sn.log.scrollHeight;
    } else screen.removeAttribute("data-reading-back");
    back.textContent = on ? "Back to the request" : "Read the conversation";
    line();
  }

  /** Whose the line is: the request's no, unless the message box holds something, or has the cursor (that much is the stylesheet's, at once). */
  function line() {
    const asks = !sn.request.hidden && !screen.hasAttribute("data-reading-back") && Boolean(sn.request.querySelector(".ask-no"));
    screen.toggleAttribute("data-no-line", asks && !sn.prompt.value && attachments.hidden);
  }
  sn.prompt.addEventListener("input", line);
  sn.form.addEventListener("focusout", line);

  return {
    /** Whether what is asked is in sight: while the conversation is read in its place, nothing answers it. */
    inView: () => !screen.hasAttribute("data-reading-back"),
    /** Brings it back into sight, from under whatever is over it (Ctrl+. and r). */
    show() {
      if (screen.hasAttribute("data-reading-back")) read(false);
      page.controls.close(false);
      if (!globalThis.matchMedia?.("(min-width: 1100px)")?.matches) page.panels.close(false);
    },
    /** With every render inside a project, after the kit has drawn the request. */
    render() {
      const asks = !sn.request.hidden;
      screen.toggleAttribute("data-asking", asks);
      const answers = asks ? sn.request.querySelector(".actions") : null;
      if (answers && back.parentNode !== answers) {
        read(false); // another request: it is what shows
        answers.append(back); // after the reason, which follows the answers at once for Tab
      }
      if (!asks && screen.hasAttribute("data-reading-back")) read(false);
      line();
    },
  };
}
