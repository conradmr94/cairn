// Mindfulness: something to read while you wait. Four short pieces (library.js), reached from the quiet view and opened only by choice: nothing
// suggests one, counts them, or remembers which was read. When the work needs you or is done, a line says so and the page stays: it is you who goes
// back. Built with createElement and textContent. Its look is read.css.
import { el } from "../kit/dom.js";
import { PIECES } from "./library.js";

/** @param {import("./view.js").Page} page */
export function createRead(page) {
  let calls = false; // the work needs you, or is done: said once, and it stays said
  const nodeOf = (piece, i) => {
    const b = el("button", { type: "button", text: piece.title });
    b.addEventListener("click", () => show(i));
    return el("li", {}, b);
  };
  const back = () => {
    if (calls || !page.wait.open()) page.moments.close();
  };
  const under = () => {
    if (!calls) return "The work goes on. A line here says when it needs you, or is done.";
    return (page.state?.requests?.length ?? 0) > 0 ? "It needs you now. It will wait until you have finished the page." : "It is done. It will wait until you have finished the page.";
  };

  function list() {
    calls = false;
    const items = el("ul", { class: "pieces" }, ...PIECES.map(nodeOf));
    page.moments.show({
      kind: "read", say: "Something to read", lead: "On attention, and on working with an agent. A minute or two each.", body: [items], under: under(),
      buttons: [{ text: "Back", title: "Back to waiting (Esc)", run: back }], escape: back, focus: items.querySelector("button"),
    });
  }
  function show(i) {
    const piece = PIECES[i];
    page.moments.show({
      kind: "read", say: piece.title, body: [el("div", { class: "piece" }, ...piece.text.map((text) => el("p", { text })))], under: under(),
      buttons: [{ text: "Back to the work", title: "Esc", run: back }, { text: "The other pieces", run: list }], escape: back,
    });
  }

  return {
    open: list,
    /** With every render while it shows. `over`: there is nothing to wait for any more. */
    render(over) {
      if (over === calls) return;
      calls = over;
      page.moments.update({ under: under() });
    },
  };
}
