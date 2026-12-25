// Where the kit's session parts sit on Mindfulness's page (index.html holds the shell). Every part is placed; none is left out.
//
//   the banners   (an error, a notice, the question before resuming a session another program holds)   over the top of both screens
//   the column    over the horizon, scrolling: what the session is (a past or watched one), rename and rewind, the conversation, the queue
//   the foot      always there, and never covered: a request, the message box, which is the horizon, and under it what the agent is doing and the row of
//                 small words
//   More          (the sheet of controls) the bar (mode, model, effort, rename, fork, stop, close), Claude Code's rate-limit words
//   the panels    beside the conversation in a wide window, over it in a narrow one: the changes, the subagents and the background tasks
//
// The sheet and the panels never cover the foot, so they can never hide a request or the message box, whatever the window's size.
import { el } from "../kit/dom.js";

/**
 * @param {Document} document
 * @param {Record<string, HTMLElement>} parts what the kit's buildSession made
 * @returns {{ nowSay: HTMLElement, nowWords: HTMLElement, nowExact: HTMLElement, nowHint: HTMLElement, nowResume: HTMLElement,
 *   runsWarn: HTMLElement, runsWarnWords: HTMLElement, runsWarnHide: HTMLElement }} the theme's own lines, placed among the parts
 */
export function placeSession(document, parts) {
  const $ = (id) => document.getElementById(id);
  $("banners").append(parts.error, parts.notice, parts.heldq);

  // What the agent is doing now, in words, at all times. How it stands is a polite status; what it does changes with every step, and is not read
  // out each time.
  const nowSay = el("p", { id: "now-say", role: "status" });
  const nowWords = el("p", { id: "now-words" });
  const nowExact = el("p", { id: "now-exact" });
  const nowHint = el("p", { id: "now-hint" });
  const nowResume = el("button", { id: "now-resume", type: "button", class: "go", text: "Resume it", title: "Open this session again, with what was said in it", hidden: true });
  $("under").prepend(el("div", { id: "nowline", class: "under-say nowline" }, nowSay, nowWords, nowExact, nowHint, nowResume));

  // Only when the session runs on something other than what was chosen: said over the line, where it is seen, until it is put away. What it runs on
  // is always said in More (the kit's own words).
  const runsWarnWords = el("p", { id: "runs-warn-words", role: "alert" });
  const runsWarnHide = el("button", { id: "runs-warn-hide", type: "button", text: "Hide", "aria-label": "Hide this warning. It stays under More." });
  const runsWarn = el("div", { id: "runs-warn", class: "runs-warn", hidden: true }, runsWarnWords, runsWarnHide);

  $("column").append(parts.pastBar, parts.watchBar, parts.acts, parts.log, parts.queue);
  for (const n of [runsWarn, parts.request, parts.composer, parts.statusSay]) $("foot").insertBefore(n, $("under"));
  $("tray-parts").append(parts.bar, parts.limits);
  $("side-changes").append(parts.changes);
  $("side-tasks").append(parts.agents, parts.status);
  return { nowSay, nowWords, nowExact, nowHint, nowResume, runsWarn, runsWarnWords, runsWarnHide };
}
