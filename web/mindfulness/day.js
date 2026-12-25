// Mindfulness: the end of the day. Every project you were in today, where each stands, and a line for next time under any of them. Closing it stops
// nothing and sends nothing: it is for you, and it opens only when you ask. Built with createElement and textContent. Its look is day.css.
import { el } from "../kit/dom.js";
import { displayName, setTextIfChanged } from "../kit/composer.js";
import { behindWords, projectBehind, projectStands, standsWords } from "../kit/stands.js";
import { isAside, namesOf } from "./words.js";
import { isUnheard } from "./wait.js";
import { LINE_MAX } from "./lines.js";

const FIRST = ["working", "waiting"]; // the last of these stands first

/** @param {import("./view.js").Page} page */
export function createDay(page) {
  let rows = []; // [{ cwd, name, say }] the lines of the page, as drawn
  let unread = false; // it was drawn before both lists had come

  document.getElementById("close-day").addEventListener("click", () => open());

  /** Today's: open here, or active since midnight, or gone into since then. */
  function today() {
    const from = new Date().setHours(0, 0, 0, 0);
    return page.overview.all
      .filter((p) => p.cwd && !isAside(p.cwd) && (p.sessions.some((r) => (r.live && !r.ended) || (r.updatedAt ?? 0) >= from) || (page.lines.lastHere(p.cwd) ?? 0) >= from))
      .map((p) => ({ cwd: p.cwd, name: displayName(p.name), stands: projectStands(p.sessions), behind: projectBehind(p.sessions) }))
      .sort((a, b) => FIRST.indexOf(b.stands) - FIRST.indexOf(a.stands)); // what waits for you, then what is at work, then the rest as the list has them
  }
  const ends = { closed: "Nothing is running." };
  const wordsOf = ({ stands, behind }) => (behind && stands === "closed" ? behindWords(behind) : `${ends[stands] ?? standsWords(stands).say} ${stands === "working" || stands === "waiting" ? "" : behindWords(behind)}`.trim());

  /** One project of the page: what it is called, where it stands, and the box for its line. */
  function rowOf(r) {
    const { lines } = page;
    const say = el("span", { class: "day-stands", text: wordsOf(r) });
    say.dataset.stands = r.stands;
    const box = el("input", { type: "text", class: "mine", dir: "auto", autocomplete: "off", maxLength: LINE_MAX, placeholder: "Next time", value: lines.next(r.cwd) });
    box.setAttribute("aria-label", `A line for next time in ${r.name}`);
    box.addEventListener("input", () => lines.setNext(r.cwd, box.value));
    box.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" || e.isComposing) return;
      e.preventDefault();
      (rows[rows.findIndex((x) => x.box === box) + 1]?.box ?? document.getElementById("moment-press")).focus();
    });
    return { ...r, say, box, node: el("li", {}, el("span", { class: "name", text: r.name, title: r.name }), say, box) };
  }

  function open() {
    draw();
    page.actions.readSessions(); // the list may be from a moment before the last message was sent: what it says now is put in its place (render)
  }
  function draw() {
    const all = today();
    const { lines, moments, meta } = page;
    unread = meta.sessions === null || (meta.past === null && !meta.pastError); // a list has not come: that is not the same as nothing
    rows = all.map(rowOf);
    moments.show({
      kind: "day",
      land: false,
      say: all.length ? "Close the day." : unread ? "Today is not known yet." : "Nothing was worked on today.",
      lead: lead(all.length > 0) || (unread ? "Undivided has not said yet which projects there are. Come back here in a moment." : ""),
      body: all.length ? [el("ul", { class: "day-list" }, ...rows.map((r) => r.node))] : [],
      press: all.length ? "That is all" : "Back to the projects",
      under: all.length ? `Closing the day stops nothing and sends nothing.\n${lines.where(true)}` : "",
      buttons: all.length ? [{ text: "Not yet", title: "Back to the projects (Esc)", run: () => moments.close() }] : [],
      enter: () => (all.length ? closed() : moments.close()),
      escape: () => moments.close(),
      focus: rows[0]?.box,
    });
  }

  /** What is over the list: where each stands, or that it is only what was last heard. */
  const lead = (some) => (!some ? "" : isUnheard(page.meta) ? "Undivided is not answering, so this is where each thing stood when it last did." : "Where each thing stands. Leave a line where one would help.");

  function closed() {
    const { lines, moments } = page;
    lines.flush();
    rows = [];
    const all = today();
    const of = (stands) => all.filter((r) => r.stands === stands).map((r) => r.name);
    const waiting = of("waiting"), working = of("working");
    const behind = all.filter((r) => r.behind && r.stands !== "waiting" && r.stands !== "working").map((r) => r.name);
    const running = [
      waiting.length ? `${namesOf(waiting, 3)} still ${waiting.length === 1 ? "needs" : "need"} an answer, and will wait as long as Undivided is running.` : "",
      working.length ? `${namesOf(working, 3)} ${working.length === 1 ? "is" : "are"} still at work, and ${working.length === 1 ? "goes" : "go"} on without you.` : "",
      behind.length ? `${namesOf(behind, 3)} still ${behind.length === 1 ? "has" : "have"} a background task running.` : "",
    ].filter(Boolean).join("\n");
    const there = page.overview.all.filter((p) => p.sessions.some((r) => r.claudeAi)).map((p) => displayName(p.name)); // wherever it is, not only today's
    const still = there.length ? `${namesOf(there, 3)} ${there.length === 1 ? "is" : "are"} still on claude.ai.` : "";
    moments.show({
      kind: "day-over",
      land: false,
      say: "That is all for today.",
      lead: isUnheard(page.meta) ? "Undivided is not answering, so whether anything still runs is not known." : [running || "Nothing is running, and nothing needs you.", still].filter(Boolean).join("\n"),
      press: "Back to the projects",
      under: "You can close this window.",
      enter: () => moments.close(),
      escape: () => moments.close(),
    });
  }

  return {
    open,
    /** With every render: what a project is doing may change while the page is open. Only its words change; what the lists had not said yet when it
        was opened comes when they do, under what is there. */
    render() {
      if (page.moments.kind !== "day") return;
      const { meta } = page;
      const all = today();
      const read = meta.sessions !== null && (meta.past !== null || Boolean(meta.pastError));
      if (unread && !rows.length && (all.length || read)) return draw();
      if (unread && rows.length) {
        for (const r of all.filter((x) => !rows.some((y) => y.cwd === x.cwd)).map(rowOf)) {
          rows[0].node.parentNode.append(r.node);
          rows.push(r);
        }
        unread = !read;
      }
      if (rows.length) page.moments.update({ lead: lead(true) });
      const now = new Map(all.map((r) => [r.cwd, r]));
      for (const r of rows) {
        const as = now.get(r.cwd);
        if (!as) continue;
        r.stands = as.stands;
        setTextIfChanged(r.say, wordsOf(as));
        r.say.dataset.stands = as.stands;
      }
    },
  };
}
