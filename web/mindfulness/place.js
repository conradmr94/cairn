// Where the kit's session parts sit on Mindfulness's page (index.html holds the shell: the overview, and the session's screen with
// its head, its column, its foot, the glow at the edge, its note, and the sheet of controls). Every part is placed; none is left out.
//
//   the banners (an error, a notice, the question before resuming a session another program holds)   over the top of both screens, floating: they never move the page
//   the column (the middle of the screen, scrolling): what the session is (a past or watched one),
//               rename and rewind, the conversation, the queue
//   the foot (always on screen, never covered): what the agent is doing now (the theme's own line), a request, the message box
//   the sheet of controls (one step away): the bar (phase, mode, model, effort, rename, fork, stop, close), the status, Claude
//               Code's rate-limit words
//   the panels (one step away, by the icons in the head; beside the conversation in a wide window): the changes, the subagents
//
// The screen is three rows: the head, the column, the foot. The note and the sheet open over the head and the column only, so they
// can never cover a request or the message box, whatever the window's size (the stylesheet holds them to those rows).

/**
 * @param {Document} document
 * @param {Record<string, HTMLElement>} parts what the kit's buildSession made
 * @returns {{ nowline: HTMLElement, nowPhase: HTMLElement, nowWords: HTMLElement, nowHint: HTMLElement,
 *   runsWarn: HTMLElement, runsWarnWords: HTMLElement, runsWarnHide: HTMLElement }} the theme's own lines, placed among the parts
 */
export function placeSession(document, parts) {
  const $ = (id) => document.getElementById(id);
  $("banners").append(parts.error, parts.notice, parts.heldq);

  // What the agent is doing now, in words, at all times (R1): the kit's phase and its detail, said in the foot, over the request
  // and the message box. The phase is a polite status; the detail changes with every step and is not read out each time.
  const nowline = document.createElement("div");
  nowline.id = "nowline";
  nowline.className = "nowline";
  const nowPhase = document.createElement("p");
  nowPhase.id = "now-phase";
  nowPhase.className = "now-phase";
  nowPhase.setAttribute("role", "status");
  nowPhase.setAttribute("aria-live", "polite");
  const nowWords = document.createElement("p");
  nowWords.id = "now-words";
  nowWords.className = "now-words";
  const nowHint = document.createElement("p");
  nowHint.id = "now-hint";
  nowHint.className = "now-hint";
  nowline.append(nowPhase, nowWords, nowHint);

  // Only when the session runs on something other than what was chosen: said in the foot, where it is seen, until it is put away.
  // What it runs on is always said in the sheet of controls (the kit's own words).
  const runsWarn = document.createElement("div");
  runsWarn.id = "runs-warn";
  runsWarn.className = "runs-warn";
  runsWarn.hidden = true;
  const runsWarnWords = document.createElement("p");
  runsWarnWords.id = "runs-warn-words";
  runsWarnWords.setAttribute("role", "alert");
  const runsWarnHide = document.createElement("button");
  runsWarnHide.id = "runs-warn-hide";
  runsWarnHide.type = "button";
  runsWarnHide.className = "pill";
  runsWarnHide.textContent = "Hide";
  runsWarnHide.setAttribute("aria-label", "Hide this warning. It stays in the session's controls.");
  runsWarn.append(runsWarnWords, runsWarnHide);

  $("column").append(parts.pastBar, parts.watchBar, parts.acts, parts.log, parts.queue);
  $("foot").append(runsWarn, nowline, parts.request, parts.composer, parts.statusSay);
  $("tray-parts").append(parts.bar, parts.limits);
  // The panels beside the conversation: each of the kit's parts that is a panel has its own place there.
  $("side-changes").append(parts.changes);
  // Background tasks are two of the kit's parts: the subagents, and the status (Claude's own task list, the background shell commands
  // with their Stop, the context and the cost).
  $("side-tasks").append(parts.agents, parts.status);
  return { nowline, nowPhase, nowWords, nowHint, runsWarn, runsWarnWords, runsWarnHide };
}
