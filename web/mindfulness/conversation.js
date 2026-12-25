// Mindfulness: the conversation is what was said. The kit draws it (web/kit/session.js); here the steps that are done are folded, each run of them to one
// line that says what they were ("3 steps: read 2, ran 1") and opens them. A step that failed is never folded, and the one that runs is said under the
// line in a sentence, so it is not said twice. The kit's own nodes are only marked, never changed or removed. Its look is conversation.css.
import { el } from "../kit/dom.js";
import { stepsWords } from "../kit/plain.js";

/** @param {import("./view.js").Page} page */
export function createConversation(page) {
  const { items } = page.sn;
  const opened = new WeakSet(); // the first node of each run that was opened by hand
  let sig = "";
  let folds = [];

  const is = (n, name) => n.classList.contains(name);
  const done = (n) => is(n, "step") && n.dataset.status === "ok" && !is(n, "sub");
  const quiet = (n) => done(n) || (is(n, "thought") && !is(n, "sub"));
  const stepOf = (n) => ({ label: n.querySelector(".label")?.title ?? "" }); // the label as the agent gave it, which begins with the tool

  let read = null; // the items as they were last looked at, and how many nodes there were: words that stream in change neither
  let nodes = -1;
  function render() {
    if (page.state?.items === read && items.children.length === nodes) return;
    look();
    read = page.state?.items ?? null;
    nodes = items.children.length;
  }

  function look() {
    const all = [...items.children].filter((n) => !is(n, "fold"));
    const running = all.filter((n) => n.dataset.status === "running");
    const last = all.at(-1);
    const said = running.length === 1 && running[0] === last && is(last, "step") && !is(last, "sub") ? last : null; // under the line already
    const now = `${page.which} ${all.length} ${all.map((n) => (quiet(n) ? "q" : n === said ? "s" : ".")).join("")}`;
    if (now === sig && folds.every((f) => f.parentNode === items)) return;
    sig = now;
    for (const f of folds) f.remove();
    folds = [];
    let run = [];
    const close = () => {
      if (run.length) fold(run);
      run = [];
    };
    for (const n of all) {
      if (quiet(n) || n === said) run.push(n);
      else {
        n.classList.remove("folded");
        close();
      }
    }
    close();
  }

  function fold(run) {
    const steps = run.filter(done);
    const first = run[0];
    const set = (open) => run.forEach((n) => n.classList.toggle("folded", !open && (steps.length > 1 || !done(n))));
    set(opened.has(first));
    if (steps.length < 2) return;
    const line = el("button", { type: "button", class: "fold", text: stepsWords(steps.map(stepOf)) });
    line.setAttribute("aria-expanded", String(opened.has(first)));
    line.addEventListener("click", () => {
      const open = !opened.has(first);
      if (open) opened.add(first);
      else opened.delete(first);
      set(open);
      line.setAttribute("aria-expanded", String(open));
    });
    items.insertBefore(line, first);
    folds.push(line);
  }

  return { render };
}
