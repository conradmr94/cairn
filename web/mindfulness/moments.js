// Mindfulness: the frame of a moment. Arriving, waiting, reading, beginning again, leaving and closing the day are each one page with the same
// three places as every other screen, so that only the words change:
//
//   above    one sentence, large; what it rests on, small, and only what is known
//   sill     one thing to write, or one word to press. It stands on the horizon, where the message box stands
//   under    what is so, and the other ways on
//
// A moment has the whole stage. The screen under it is out of sight and out of reach, so nothing pressed here can answer a request, stop a turn or
// send a word to the agent: keys that a moment does not use end in it (keys.js). Which one shows, and when, is its own file's: arrive.js, wait.js,
// read.js, again.js, leave.js, day.js. This draws them and hands back what was pressed or written. Its look is style.css's (the three
// places) and moments.css's.
//
//   show({ kind, say, mine?, lead?, lines?, body?, write?, press?, long?, whole?, shut?, tell?, under?, buttons?, enter?, escape?, key?, land?, focus? })
//     kind       its name, on the page as body[data-moment]
//     say        the sentence. `mine`: it is a line you wrote
//     lead       one line under it
//     lines      [{ label?, text, mine? }]
//     body       more nodes, after the lines
//     write      { label, placeholder, value, changed? }: the box on the sill. `changed(text)` with every change of it
//     press      the word on the sill: beside the box, or alone
//     long       "There is more below" is said while some of it is out of sight
//     whole      that too, and the press takes nothing before the last of what stands over it has been in sight, and nothing in its first half second
//     shut       the press takes nothing
//     tell       a screen reader is told when the line under the sentence changes
//     under      words, or [words and nodes]
//     buttons    [{ text, title, key?, node?, run(text) }], or a node of your own
//     enter(text), escape(text)   what Enter on the sill (or its word) and Esc do
//     key(e)     any other plain key pressed outside a box; true when it was used
//     typing(e)  a key that begins or changes text (a paste, an accent, another way of writing): true when the page has given way, and the browser does the rest
//     gone(next) it shows no more: closed, by whatever closed it, or `next` (what show() was given) took its place
//     land       whether the project's skyline stands on the horizon (default true)
//     focus      where the cursor goes: a node; without it, the box, else the word, else the sentence
//   update(words)       say, lead, lines and under again, while it shows. Nothing moves the cursor
//   close(back = true)  the screen under it again. `back`: the cursor goes to the work, or to a request that waits
//   kind                the one that shows, or null
//   foot                while you only wait: how far down the words over the horizon go (the light is free under them, scene.js); else null
import { el } from "../kit/dom.js";
import { setTextIfChanged } from "../kit/composer.js";
import { createAnswerGuard } from "../kit/guard.js";
import { createBelow } from "./below.js";
import { LINE_MAX } from "./lines.js";
import { plainKey, saySentence } from "./common.js";

/** @param {import("./view.js").Page} page */
export function createMoments(page) {
  const { nodes } = page;
  const node = document.getElementById("moment");
  const say = el("h1", { id: "moment-say", class: "say", tabIndex: -1, dir: "auto" });
  const lead = el("p", { id: "moment-lead", class: "lead", dir: "auto" });
  const lines = el("div", { id: "moment-lines", class: "lines" });
  const body = el("div", { class: "moment-body" });
  const above = el("div", { class: "above" }, say, lead, lines, body);
  const label = el("label", { class: "sr" });
  label.setAttribute("for", "moment-write");
  const write = el("input", { id: "moment-write", class: "mine", type: "text", dir: "auto", autocomplete: "off", maxLength: LINE_MAX });
  write.setAttribute("aria-describedby", "moment-lead"); // the cursor begins in the box: what it is for is said with it
  const press = el("button", { id: "moment-press", type: "button", class: "press" });
  const sill = el("form", { class: "sill" }, label, write, press);
  const underSay = el("p", { id: "moment-under", class: "under-say", role: "status" }); // what changes here while the page is open is said once: that something needs you
  const underDo = el("div", { class: "under-do" });
  node.append(above, sill, el("div", { class: "under" }, underSay, underDo));

  // What has to be read before the press takes anything: there is more below, on the line, until the end of it was in sight.
  const guard = createAnswerGuard();
  const below = createBelow(above, () => say.focus({ preventScroll: true })); // the end stays in sight, and the press is one Tab away
  let nth = 0;
  let read = false;
  let arming = null;
  const bottom = (n) => n.getBoundingClientRect?.().bottom ?? 0;
  function open() {
    if (!shown?.whole) return;
    if (!read) {
      below.check();
      const last = Math.max(...[...above.children].filter((n) => !n.hidden && n.textContent).map(bottom));
      read = below.node.hidden && last <= bottom(node) + 2; // in the lowest window the whole page scrolls, not only the words
    }
    press.disabled = !(read && guard.ready(nth));
  }
  above.addEventListener("scroll", open);
  node.addEventListener("scroll", open);
  globalThis.addEventListener?.("resize", open);

  let shown = null;
  const lit = () => queueMicrotask(() => page.lit()); // after the render this may be part of
  // On a phone a box that has the cursor brings up the keyboard, over half of the page. There you begin with the words, and touch the line to write.
  const touch = () => Boolean(globalThis.matchMedia?.("(hover: none) and (pointer: coarse)")?.matches);
  sill.addEventListener("submit", (e) => {
    e.preventDefault();
    shown?.enter?.(write.value);
  });
  press.addEventListener("click", () => {
    if (shown?.shut || (shown?.whole && !(read && guard.take(nth)))) return;
    shown?.enter?.(shown.write ? write.value : "");
  });
  write.addEventListener("input", () => shown?.write?.changed?.(write.value));

  function fill(box, list) {
    box.textContent = "";
    for (const x of list) if (x) box.append(x);
  }
  function draw(m) {
    saySentence(say, m.say ?? "");
    say.classList.toggle("long", (m.say ?? "").length > 70);
    say.classList.toggle("mine", Boolean(m.mine));
    setTextIfChanged(lead, m.lead ?? "");
    lead.hidden = !m.lead;
    const sig = JSON.stringify(m.lines ?? []);
    if (lines.dataset.sig !== sig) {
      lines.dataset.sig = sig;
      fill(lines, (m.lines ?? []).map((l) => el("p", { dir: "auto" }, l.label ? el("span", { class: "of", text: l.label }) : null, el("span", { class: l.mine ? "mine" : "", text: l.text }))));
    }
    if (typeof m.under !== "object") setTextIfChanged(underSay, m.under ?? "");
  }
  function button(b) {
    if (b.nodeType) return b;
    const n = el("button", { type: "button", text: b.text, title: b.title ?? "" });
    if (b.key) n.setAttribute("aria-keyshortcuts", b.key);
    n.addEventListener("click", () => b.run(write.value));
    return n;
  }

  return {
    node,
    show(m) {
      const was = shown;
      shown = m;
      was?.gone?.(m);
      page.panels.close(false);
      page.controls.close(false);
      page.elsewhere.close();
      page.settings.close(false);
      node.dataset.kind = m.kind;
      document.body.dataset.moment = m.kind;
      draw(m);
      fill(body, m.body ?? []);
      write.hidden = !m.write;
      press.hidden = !m.press;
      sill.classList.toggle("bare", !m.write && !m.press);
      if (m.write) {
        label.textContent = m.write.label;
        write.placeholder = m.write.placeholder ?? "";
        write.value = m.write.value ?? "";
      }
      press.textContent = m.press ?? "";
      press.disabled = Boolean(m.shut || m.whole);
      if (m.whole) press.setAttribute("aria-describedby", "moment-lines"); // what has to be read is said with it, to one who goes straight to it
      else press.removeAttribute("aria-describedby");
      below.node.remove();
      clearTimeout(arming);
      guard.show(m.whole ? ++nth : null);
      read = false;
      if (m.tell) lead.setAttribute("role", "status");
      else lead.removeAttribute("role");
      if (typeof m.under === "object") fill(underSay, m.under ?? []);
      fill(underDo, (m.buttons ?? []).filter(Boolean).map(button));
      node.hidden = false;
      above.scrollTop = 0;
      page.reach();
      const at = m.focus ?? (m.write ? write : m.press ? press : say);
      (touch() && at.tagName === "INPUT" ? say : at).focus({ preventScroll: above.contains(at) }); // the sentence stays in sight: it is what is new
      if (m.long || m.whole) {
        sill.append(below.node);
        below.check();
      }
      if (m.whole) {
        open();
        arming = setTimeout(open, guard.armMs + 10);
      }
      lit();
    },
    update(words) {
      if (shown) draw(Object.assign(shown, words));
    },
    close(back = true) {
      if (!shown) return;
      const was = shown;
      shown = null;
      was.gone?.(null);
      below.node.remove();
      clearTimeout(arming);
      node.hidden = true;
      delete node.dataset.kind;
      delete document.body.dataset.moment;
      page.reach();
      lit();
      if (!back) return;
      if (document.body.dataset.screen !== "session") return page.pages.fresh.isOpen ? page.pages.fresh.focus() : page.overview.focus();
      if (!page.sn.request.hidden) page.sn.request.focus();
      else page.box.focusWork();
    },
    escape: () => shown?.escape?.(write.value),
    /** A key pressed while one shows (keys.js): true when it goes no further. Tab, and what a button or a box does with a key, stay the browser's. */
    key(e, inField) {
      if (!shown || (!inField && shown.typing?.(e))) return false;
      if (!plainKey(e) || inField || e.key === "Escape") return false;
      if (shown.key?.(e)) return true;
      return e.key.length === 1 && e.key !== " ";
    },
    get kind() {
      return shown?.kind ?? null;
    },
    get foot() {
      if (shown?.kind !== "wait") return null;
      const last = [lines, lead, say].find((n) => !n.hidden && n.textContent);
      return last?.getBoundingClientRect?.().bottom ?? null;
    },
    /** Whether the project's skyline is on the horizon now. */
    get land() {
      return shown !== null && shown.land !== false;
    },
  };
}
