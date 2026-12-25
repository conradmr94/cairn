// Mindfulness: answering. While a request waits it has the page: what it wants, large; what to judge it by; and the two answers, just over the line. The
// words, the answers, "There is more below", and the rules that say which key may answer and when are the kit's (web/kit: plain.js, ask.js, request.js,
// guard.js, typing.js). This only gives it the room, the line (which says no with a reason, unless the message box is in use), and the way to read what
// led to it and come back. In a narrow window a panel, or More, lies over the conversation: while one is open the request stands aside in the same way, with
// the way back to it on the line, and nothing answers it. It never answers, binds no key, and takes no word of the request away. Its look is answer.css.
import { el } from "../kit/dom.js";
import { setTextIfChanged } from "../kit/composer.js";

/** @param {import("./view.js").Page} page */
export function createAnswer(page) {
  const { sn, nodes } = page;
  const screen = nodes.sessionScreen;
  const attachments = document.getElementById("attachments");
  const back = el("button", { type: "button", class: "readback", text: "Read the conversation" });
  back.addEventListener("click", () => (aside() ? show() : read(true)));
  const over = globalThis.matchMedia?.("(max-width: 1099.98px)"); // no room for a panel beside the work: it lies over it (session.css)
  over?.addEventListener?.("change", () => place());

  let reading = false; // the conversation was asked for, in place of the request
  const covered = () => Boolean(over?.matches) && Boolean(page.panels?.opened || page.controls?.isOpen);
  const aside = () => screen.hasAttribute("data-reading-back");

  function read(on) {
    reading = on;
    place();
    if (on) sn.log.scrollTop = sn.log.scrollHeight;
  }
  /** The request has the page, or stands aside for what is read or used in its place. */
  function place() {
    const under = !sn.request.hidden && covered();
    const was = aside();
    screen.toggleAttribute("data-reading-back", reading || under);
    if (was && !aside() && !sn.request.hidden) page.session.requestBack(); // a second click on the way back answers nothing
    setTextIfChanged(back, under ? "Show the request" : reading ? "Back to the request" : "Read the conversation");
    line();
  }
  function show() {
    reading = false;
    page.controls.close(false);
    if (over?.matches) page.panels.close(false);
    place();
  }

  /** Whose the line is: the request's no, unless the message box holds something, or has the cursor (that much is the stylesheet's, at once). */
  function line() {
    const asks = !sn.request.hidden && !screen.hasAttribute("data-reading-back") && Boolean(sn.request.querySelector(".ask-no"));
    screen.toggleAttribute("data-no-line", asks && !sn.prompt.value && attachments.hidden);
  }
  sn.prompt.addEventListener("input", line);
  sn.form.addEventListener("focusout", line);

  return {
    /** Whether what is asked is in sight: while the conversation is read in its place, or a panel lies there, nothing answers it. */
    inView: () => !aside(),
    /** Brings it back into sight, from under whatever is over it (Ctrl+. and r). */
    show,
    /** A panel or More has opened or closed: told at once, before the cursor moves. */
    place,
    /** Whether a panel or More lies where the request would be. */
    get covered() {
      return !sn.request.hidden && covered();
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
      if (!asks) reading = false;
      place();
    },
  };
}
