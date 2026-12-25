// The kit's (web/kit/): a session's parts as elements, made with createElement, detached, for a theme to place where it likes.
// A part is one element; the theme puts it anywhere on its page and styles it by its id and classes, which are fixed (a page holds
// one session). What each part does is createSessionView's (session.js), not the theme's. The kit ships no look: the only
// attribute here that changes what is seen is `hidden`, on what has nothing to show yet.
//
// Elements are made as the page's HTML would make them: every attribute is an attribute, and a line break stands between two
// elements, as it does between two tags in a page, so inline controls are spaced as they would be there.

/** The element maker for `doc`: h(tag, attributes, ...kids), kids being elements or text. `true` is an attribute with no value. */
function maker(doc) {
  return function h(tag, attrs = {}, ...kids) {
    const node = doc.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v === false || v === null || v === undefined) continue;
      node.setAttribute(k, v === true ? "" : String(v));
    }
    let lastWasElement = false;
    for (const kid of kids) {
      if (kid === null || kid === undefined || kid === false) continue;
      const isElement = typeof kid === "object";
      if (isElement && lastWasElement) node.append(doc.createTextNode("\n"));
      node.append(isElement ? kid : doc.createTextNode(String(kid)));
      lastWasElement = isElement;
    }
    return node;
  };
}

// ---- the bar: what the session is doing, its name, and its controls ---------------------------------------------------------

function bar(h) {
  return h("header", { id: "bar" },
    h("div", { class: "line status" },
      h("strong", { id: "phase", class: "phase", role: "status", "aria-live": "polite" }),
      h("span", { id: "now", class: "now" }),
      h("span", { id: "name", class: "name" })),
    h("p", { id: "conn", class: "conn", role: "status", hidden: true }),
    h("div", { id: "runs", class: "runs", hidden: true },
      h("p", { id: "runs-words" }),
      h("p", { id: "runs-differs", class: "runs-differs", hidden: true }),
      h("p", { id: "runs-cost", class: "hint", hidden: true })),
    h("div", { class: "line controls" },
      h("span", { id: "where", class: "where" }),
      h("span", { id: "pastmodel", class: "pastmodel", hidden: true }),
      h("label", { class: "live-only" }, "Mode ", h("select", { id: "mode" })),
      h("label", { class: "live-only" }, "Model ", h("select", { id: "model" })),
      h("label", { class: "live-only" }, "Effort ", h("select", { id: "effort" })),
      h("button", { id: "rename", type: "button", title: "Give this session a name" }, "Rename"),
      h("button", { id: "fork", type: "button", title: "Make a new session from this one; this one is kept" }, "Fork"),
      h("button", { id: "changes-open", type: "button", title: "What changed in this session's folder, read from git" }, "Changes"),
      h("button", { id: "stop", type: "button", class: "live-only" }, "Stop (Esc)"),
      h("button", { id: "close", type: "button", class: "live-only" }, "Close session")),
    h("div", { id: "agents-line", class: "line", hidden: true },
      h("button", { id: "agents-count", type: "button", class: "agents-count" })),
    h("div", { id: "close-confirm", class: "closeconfirm", role: "alert", hidden: true },
      h("p", { id: "close-why" }),
      h("button", { id: "close-yes", type: "button" }, "Close it anyway"),
      h("button", { id: "close-no", type: "button" }, "Keep it open")));
}

// ---- the conversation -------------------------------------------------------------------------------------------------------

const EMPTY_WORDS = "Nothing has been said yet. Type a message below. Enter sends, Shift+Enter starts a new line, Esc stops the turn. Start with / for a command, or type @ for a file.";

/** The log and the button that jumps to its end, in one wrapper (the log scrolls inside it). */
function log(h) {
  return h("div", { class: "logwrap" },
    h("div", { id: "log", class: "log", tabindex: "0", role: "log", "aria-label": "Conversation" },
      h("button", { id: "earlier", type: "button", class: "earlier", hidden: true }),
      h("p", { id: "empty", class: "hint" }, EMPTY_WORDS),
      h("div", { id: "items" }),
      h("section", { id: "live-thinking", class: "item live thinking", hidden: true },
        h("span", { class: "tag" }, "Thinking"),
        h("div", { class: "text", dir: "auto" })),
      h("section", { id: "live-text", class: "item live reply", hidden: true },
        h("span", { class: "tag" }, "Claude"),
        h("div", { class: "text" }))),
    h("button", { id: "jump", type: "button", hidden: true }, "Jump to latest"));
}

// ---- a request waiting on the user: drawn by the view when one arrives --------------------------------------------------------

function request(h) {
  return h("section", { id: "request", class: "request", tabindex: "-1", "aria-live": "assertive", hidden: true });
}

// ---- the message box, its pickers and attachments, and the queue --------------------------------------------------------------

function queue(h) {
  return h("section", { id: "queue", class: "queue live-only", "aria-label": "Queued messages", hidden: true },
    h("h2", {}, "Queued: sent, not yet read by Claude"),
    h("ol", { id: "queue-list" }));
}

function composer(h) {
  return h("form", { id: "promptform", class: "promptform live-only" },
    h("label", { for: "prompt" }, "Message"),
    h("div", { id: "picker", class: "picker", hidden: true },
      h("p", { id: "picker-words", class: "hint", role: "status" }),
      h("ul", { id: "picker-list", class: "picklist", role: "listbox" })),
    h("textarea", { id: "prompt", rows: "3", dir: "auto", autocomplete: "off", "aria-controls": "picker-list", "aria-autocomplete": "list", "aria-describedby": "prompt-help" }),
    h("ul", { id: "attachments", class: "attachments", "aria-label": "Images attached to the next message", hidden: true }),
    h("p", { id: "prompt-problem", class: "problem", role: "alert", hidden: true }),
    h("p", { id: "request-hint", class: "request-hint", role: "status", hidden: true }),
    h("div", { class: "row" },
      h("button", { id: "send", type: "submit", "aria-label": "Send" }, "Send (Enter)"),
      h("button", { id: "attach", type: "button" }, "Attach image"),
      h("input", { id: "attach-input", type: "file", accept: "image/png,image/jpeg,image/gif,image/webp", multiple: true, hidden: true }),
      h("span", { id: "prompt-help", class: "hint" }, "Shift+Enter: new line. Esc: stop. /: jump to this box. In the box: / first for a command, @ for a file, or paste or drop an image.")));
}

// ---- the status and the subagents -------------------------------------------------------------------------------------------

function agents(h) {
  return h("details", { id: "agents", class: "agents", hidden: true },
    h("summary", { id: "agents-summary" }),
    h("div", { id: "agents-list" }));
}

function status(h) {
  return h("details", { id: "statuspanel", class: "statuspanel", hidden: true },
    h("summary", { id: "status-summary" }),
    h("div", { id: "status-body" }));
}

/** Where a question in the status is said once, to a screen reader. */
function statusSay(h) {
  return h("p", { id: "status-say", class: "sr", role: "alert" });
}

/** Claude Code's rate-limit message, as given, when it has sent one. */
function limits(h) {
  return h("p", { id: "limits", class: "limits", role: "status", hidden: true },
    h("strong", {}, "Usage:"),
    h("span", { id: "limits-text", class: "limits-text" }));
}

// ---- rename, fork and rewind ------------------------------------------------------------------------------------------------

function acts(h) {
  return h("section", { id: "acts", class: "actspanel", "aria-label": "Rename, fork and rewind", hidden: true },
    h("p", { id: "acts-say", class: "actssay", role: "status" }),
    h("form", { id: "renameform", class: "renameform", hidden: true },
      h("label", { for: "name-input" }, "Name for this session"),
      h("div", { class: "row" },
        h("input", { id: "name-input", type: "text", dir: "auto", autocomplete: "off", spellcheck: "false" }),
        h("button", { id: "rename-save", type: "submit" }, "Save name"),
        h("button", { id: "rename-cancel", type: "button" }, "Cancel")),
      h("p", { id: "rename-problem", class: "problem", role: "alert", hidden: true })),
    h("div", { id: "rewind-q", class: "rewindq", role: "group", "aria-labelledby": "rewind-title", tabindex: "-1", hidden: true }),
    h("div", { class: "actsproblem" },
      h("p", { id: "acts-problem", class: "problem", role: "alert", hidden: true }),
      h("button", { id: "acts-dismiss", type: "button", hidden: true }, "Dismiss")));
}

// ---- what changed in the folder ---------------------------------------------------------------------------------------------

function changes(h) {
  return h("section", { id: "changes", class: "changes", "aria-labelledby": "changes-title", hidden: true },
    h("div", { class: "chhead" },
      h("h2", { id: "changes-title", tabindex: "-1" }, "Changes in this folder"),
      h("button", { id: "changes-refresh", type: "button" }, "Refresh"),
      h("button", { id: "changes-close", type: "button" }, "Close the changes")),
    h("p", { id: "changes-basis", class: "chbasis" }),
    h("p", { id: "changes-summary", class: "chsummary", role: "status" }),
    h("ul", { id: "changes-list", class: "chlist", "aria-label": "Changed files" }),
    h("div", { id: "changes-diff", class: "chdiff", hidden: true }));
}

// ---- the banners: an error, a notice, and the question before resuming a session another program holds ------------------------

function error(h) {
  return h("div", { id: "error", class: "banner error", role: "alert", hidden: true },
    h("span", { id: "error-text" }),
    h("button", { id: "error-dismiss", type: "button" }, "Dismiss"));
}

function notice(h) {
  return h("div", { id: "notice", class: "banner notice", role: "status", hidden: true },
    h("span", { id: "notice-text" }),
    h("button", { id: "notice-dismiss", type: "button" }, "Dismiss"));
}

function heldq(h) {
  return h("section", { id: "heldq", class: "heldq", role: "alertdialog", "aria-labelledby": "heldq-head", "aria-describedby": "heldq-body", tabindex: "-1", hidden: true },
    h("div", { class: "heldq-body" },
      h("h2", { id: "heldq-head" }),
      h("p", { id: "heldq-body" }),
      h("p", { id: "heldq-server", class: "heldq-server", hidden: true }),
      h("p", { id: "heldq-why", class: "problem", role: "status", hidden: true })),
    h("div", { class: "heldq-foot" },
      h("button", { id: "heldq-no", type: "button" }),
      h("button", { id: "heldq-yes", type: "button" })));
}

// ---- the bars over a past session, and over one another program runs ----------------------------------------------------------

function pastBar(h) {
  return h("section", { id: "pastbar", class: "pastbar", "aria-label": "This is a past session", hidden: true },
    h("p", {}, h("strong", {}, "A past session."), " You are reading it; nothing here can be sent, and nothing runs."),
    h("div", { class: "row" },
      h("button", { id: "resume", type: "button" }, "Resume it"),
      h("span", { id: "resume-why", class: "hint" })),
    h("p", { class: "hint" }, "Resuming makes it a live session whose log starts with this history. Undivided cannot tell whether it is also running in a terminal, so resume only one you have finished with there. Forking makes a new live session from it and keeps this one. A rewind needs the session live: resume it first."));
}

function watchBar(h) {
  return h("section", { id: "watchbar", class: "watchbar", "aria-label": "This session is running in another program", hidden: true },
    h("p", { role: "status" }, h("strong", { id: "watch-head" })),
    h("p", { id: "watch-words" }),
    h("p", { id: "watch-held", class: "hint" }),
    h("div", { class: "row" },
      h("button", { id: "watch-read", type: "button" }, "Read it as it is now"),
      h("button", { id: "watch-resume", type: "button" }, "Resume it here"),
      h("button", { id: "watch-back", type: "button" }, "Back to all sessions")));
}

const BUILDERS = { error, notice, heldq, bar, pastBar, watchBar, agents, status, statusSay, limits, acts, changes, log, queue, request, composer };

/**
 * A session's parts, detached, for the theme to place: each an element with the ids and classes the view (createSessionView) and
 * the theme's style know it by.
 * @param {Document} doc
 */
export function buildSession(doc) {
  const h = maker(doc);
  const parts = {};
  for (const [name, build] of Object.entries(BUILDERS)) parts[name] = build(h);
  return parts;
}
