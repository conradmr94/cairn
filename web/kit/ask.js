// The kit's (web/kit/): how a request looks, the same in every theme: what it wants, the thing itself, the answers, and whether any of it is out
// of sight. What may be pressed and what each answer sends is request.js's; when an answer is taken is guard.js's; the words are plain.js's.
//
//   drawAsk(words)                         -> the nodes that say what a tool request wants, in order
//   drawRest(parts)                        -> what it was given that has no words of its own, by name
//   drawAlways(choices, control)           -> the choices that also save a rule, folded; each says the rule and where it is kept
//   drawAnswers(control, words, byKey)     -> Allow and Deny, side by side, and the line that says no with a reason
//   saidWhy(node)                          -> what is written on that line, or ""
//   watchBelow(document, scroller)         -> { node, check }   "There is more below", there whenever part of the request is out of sight
import { el, put } from "./dom.js";
import { count } from "./format.js";
import { quoted, visible } from "./plain.js";
import { allowAnswer, denyAnswer } from "./request.js";

const FIRST = 20_000; // characters of a command or an input drawn at first; the rest is behind a button that says how much there is
const ROWS = 1200; // lines of a change drawn at first

/** Long text, whole, but not all at once. */
function long(text, props) {
  const pre = el("pre", { tabIndex: 0, ...props, text: text.slice(0, FIRST) });
  if (text.length <= FIRST) return [pre];
  const more = el("button", { type: "button", class: "more", text: `Show the rest (${count(text.length - FIRST)} more characters)` });
  more.addEventListener("click", () => {
    pre.textContent = text;
    more.hidden = true;
    pre.focus();
  });
  return [pre, more];
}

const FADE = 14; // px at the foot of the request that a theme may fade: a line in it cannot be read

const SIGN = { add: "+", remove: "\u2212", same: " ", gap: " " };
const SAID = { add: "Added: ", remove: "Removed: " };
/** A line of code: what it is indented by stands apart, so that a line too long for the window goes on under its own first word. */
export function codeLine(text) {
  const [, before, rest] = /^([ \t]*)([^]*)$/.exec(text);
  return el("span", { class: "code" }, before ? el("span", { class: "in", text: before }) : null, el("span", { class: "tx", text: rest || (before ? "" : " ") }));
}
const row = (r) => el("div", { class: `drow ${r.kind}` }, el("span", { class: "sign", "aria-hidden": "true", text: SIGN[r.kind] }), SAID[r.kind] ? el("span", { class: "sr", text: SAID[r.kind] }) : null, codeLine(visible(r.text)));

/** @param {ReturnType<import("./plain.js").askWords>} words */
export function drawAsk(words) {
  const out = [];
  const note = put(el("p", { class: "note" }), words.place ? el("span", { class: "place", dir: "ltr", text: words.place }) : null, words.place ? " " : null,
    words.outside ? el("strong", { class: "outside", text: words.outside.trim() }) : null, words.outside ? " " : null, el("span", { text: words.note.slice(words.outside.length) }));
  if (words.command !== null) out.push(...long(visible(words.command), { class: "ask-command", role: "region", "aria-label": "The command" }));
  if (words.rows) {
    const box = el("div", { class: "ask-diff", tabIndex: 0, role: "region", "aria-label": "The change, line by line" });
    for (const r of words.rows.slice(0, ROWS)) box.append(row(r));
    out.push(note, box);
    if (words.rows.length > ROWS) {
      const more = el("button", { type: "button", class: "more", text: `Show the rest (${count(words.rows.length - ROWS)} more lines)` });
      more.addEventListener("click", () => {
        for (const r of words.rows.slice(ROWS)) box.append(row(r));
        more.hidden = true;
        box.focus();
      });
      out.push(more);
    }
  } else if (words.command !== null) out.push(note);
  // Its own words about it, marked as its own: Undivided shows them and has not checked them.
  if (words.says) out.push(el("p", { class: "says", title: "This is the agent's own description. Undivided shows it, and has not checked it." }, "It says of it: ", el("span", { class: "said", dir: "auto", text: quoted(visible(words.says)) })));
  for (const text of words.told) out.push(el("p", { class: "says told", title: "These are the words of Claude Code, the program that asks before a tool is used." }, "Claude Code says: ", el("span", { class: "said", dir: "auto", text: quoted(text) })));
  if (words.rest.length) out.push(drawRest(words.rest));
  if (!words.rows && words.command === null) out.push(note);
  return out;
}

/** What has no words of its own, by name. */
export function drawRest(parts) {
  const rest = el("div", { class: "ask-rest" });
  for (const [key, text] of parts) rest.append(el("div", { class: "part" }, el("span", { class: "key", text: key }), ...long(text, { class: "text" })));
  return rest;
}

/**
 * The choices that allow this and also save a rule. Folded, and it looks like what it is: something to open.
 * @param {ReturnType<import("./request.js").suggestionChoices>} choices
 * @param {(c: object) => HTMLButtonElement} control makes the button that sends one
 */
export function drawAlways(choices, control) {
  const group = el("div", { class: "suggestions", role: "group", "aria-labelledby": "suggest-title" }, el("p", { class: "hint", text: "Each of these allows this request, and also saves a rule, so that what the rule covers is not asked about again." }));
  // Where it is kept comes first, on its own line: the rule after it is whole, however long it is.
  for (const c of choices) group.append(el("div", { class: c.broad ? "suggestion broad" : "suggestion" }, el("p", { class: c.broad ? "warn" : "hint", text: c.place }), control(c)));
  return el("details", { class: "always" }, el("summary", { id: "suggest-title", text: "Allow it, and stop asking for this" }), group);
}

/** What is written on the line that says no, in any request drawn here; "" when nothing is, or there is no such line. */
export const saidWhy = (node) => node?.querySelector?.(".ask-why")?.value.trim() ?? "";

/**
 * The two answers, the same size and ink and always at the same place, each with what it does as its tooltip and its description; and under them
 * the line that says no with a reason. Enter on the line moves on to its button: it never sends. Deny takes the reason along when there is one.
 */
export function drawAnswers(control, words, byKey, changed) {
  const answer = (word, key, does, answerOf) => {
    const b = control(word, word.toLowerCase(), answerOf);
    b.title = does;
    if (byKey) {
      b.setAttribute("aria-keyshortcuts", key.toUpperCase());
      b.append(" ", el("kbd", { "aria-hidden": "true", text: key }));
    }
    return b;
  };
  const why = el("input", { type: "text", class: "ask-why", dir: "auto", autocomplete: "off", placeholder: "Say no, and why", "aria-label": "Say no, and why, or what to do instead" });
  const said = () => why.value.trim();
  const no = () => (said() ? { allow: false, message: said() } : denyAnswer());
  const tell = control("Send this no", "tell", () => (said() ? no() : null), () => said() !== "");
  tell.title = "It is told no, with your words, and goes on from there.";
  tell.hidden = true;
  why.addEventListener("input", () => {
    tell.hidden = said() === "";
    changed();
  });
  why.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" || e.isComposing) return;
    e.preventDefault();
    if (!tell.hidden && !tell.disabled) tell.focus();
  });
  return el("div", { class: "actions" }, answer("Allow", "y", words.yes, allowAnswer), answer("Deny", "n", words.no, no), el("span", { class: "ask-no" }, why, tell));
}

/**
 * Says so whenever part of the request is out of sight below: as it is scrolled, as the window changes, and as the request itself grows (a fold
 * that opens, "show the rest"). Pressing it goes a page further down. Nothing here can hide an answer or press one. It is true or it is not
 * there: a cue that is wrong is soon not read. So the page's own words after what is asked (`.req-own`) are not "more" while they are folded.
 */
export function watchBelow(document, scroller) {
  const node = el("button", { type: "button", class: "below", hidden: true, text: "There is more below" });
  const check = () => {
    let more = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight > 6;
    const kids = scroller.children;
    const last = kids[kids.length - 1];
    const asked = last?.classList?.contains("req-own") && !last.querySelector("details")?.open ? kids[kids.length - 2] : null;
    if (more && asked?.getBoundingClientRect) more = asked.getBoundingClientRect().bottom > scroller.getBoundingClientRect().bottom - FADE;
    if (node.hidden === more) node.hidden = !more;
  };
  node.addEventListener("click", () => {
    scroller.scrollTop += Math.max(80, scroller.clientHeight - 60);
    check();
    if (node.hidden) scroller.querySelector("[tabindex]")?.focus({ preventScroll: true }); // it is all seen: the cursor does not go to nothing
  });
  scroller.addEventListener("scroll", check);
  scroller.addEventListener("toggle", () => setTimeout(check, 0), true);
  scroller.addEventListener("click", () => setTimeout(check, 0));
  const Seen = document.defaultView?.ResizeObserver ?? globalThis.ResizeObserver;
  if (Seen) {
    const seen = new Seen(check);
    seen.observe(scroller);
    for (const kid of scroller.children) seen.observe(kid);
  }
  return { node, check };
}
