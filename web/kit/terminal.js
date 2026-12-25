// The kit's (web/kit/), shared by every theme: the terminal panel's part. One command at a time, run in the
// session's folder, with its output below. NOT a terminal: no keys reach a running command, so a program that waits for input, or draws
// on the screen (vim, top, a prompt), cannot be used here; a long-running command holds the panel until it is stopped. It ships no look:
// a theme places `node` and styles it by the ids and classes below.
//
// Everything the command printed, and the command itself, reaches the page as text (createTextNode / textContent), never as HTML: a
// command's output is whatever a program or a file chose to print, and a page that made elements of it could run a command with no
// approval. Colour and cursor codes (ANSI escape sequences) are taken out first, and so are other control characters; a carriage
// return that rewrites a line (a progress bar) keeps only the last rewrite; bidi controls are shown as a placeholder.
//
//   const part = createTerminalPart(document, { run, stop, load? })
//     run(command)  -> Promise<{ ok, error? }>    store.commands.shellRun: starts the command; `error` is the server's words
//     stop()        -> Promise<{ ok, error? }>    store.commands.shellStop: stops the run; `error` says why it was not
//     load()        -> Promise<any>               store.commands.shellLoad, optional: called each time the part is opened, so a page that was
//                                                 reloaded finds the run the session kept (its output comes back through update)
//   part.node       the part's element (`#terminal`), hidden until open()
//   part.open()     shows it and puts the focus in the input line (on the output while a run is going: the line waits). Resolves when `load` has.
//   part.session(id)  says which session the page shows (any string; the store's `meta.handle`). The earlier commands Up and Down go through belong
//                   to it, and a session that was not shown before starts with none. Changing it clears the line being typed and, when the part
//                   is open, calls `load` again so the run that session kept, and whether it is still running, are read (they come back through
//                   update). Call it before update when the session changes. The same id again does nothing; while closed nothing is read (open does).
//   part.close()    hides it. What was run, its output and this session's earlier commands are kept for the next open. Returning the focus is
//                   the caller's.
//   part.update(shell)  draws store.meta.shell: { running, command, output: [{ kind: "out" | "err", text }], exit: { code, signal, truncated } | null,
//                   error? } or null. Call it from a meta subscription; it may be called while closed.
//
// Keys: Enter in the input line runs it; Up and Down go through this session's earlier commands (what was being typed comes back after
// the newest); Ctrl+C stops the run (not when text is selected: that is Copy). One command at a time: while one runs the line is off and
// Stop is on.
//
// What is in it (ids and classes are fixed: a page holds one terminal part):
//   #terminal            section, aria-labelledby=terminal-title
//     .terminal-head       #terminal-title (h2, tabindex -1), #terminal-stop (button, off unless a run is going), #terminal-close (button)
//     #terminal-note       p: "Claude does not see what you run here." (the one line the panel says about itself)
//     #terminal-command    p, hidden until something has run: the last command, as text, with .terminal-prompt ("$") before it
//     #terminal-output     pre, role=log, tabindex 0: span.terminal-out and span.terminal-err for what came on each stream, in order
//     #terminal-status     p, role=status: "Running...", "Finished.", "Exited with code 3.", "Stopped (SIGTERM).", why a run could not start or be read. Why
//                          a command was refused stays, whatever is drawn meanwhile, until the next command (sent from here, or a run that starts).
//                          Why a run was not stopped stays until it is over, or Stop is pressed again
//     #terminal-form       form: label.terminal-label (for #terminal-input), #terminal-input (input), #terminal-run (button, type submit)
import { displayName, setTextIfChanged } from "./composer.js";

// ESC ] ... (BEL or ESC \): a title, a link. ESC [ ... final: colour, cursor, erase. ESC and one or two more bytes: charset, keypad. The
// 8-bit forms of the same (0x9B is CSI, 0x9D OSC). Written as <XXXX> (a code point) and turned into escapes below, so no control
// character sits in this file.
const rx = (source) => new RegExp(source.replace(/<([0-9A-F]{4})>/g, (_, hex) => `${String.fromCharCode(92)}u${hex}`), "g");
// An OSC is cut at OSC_MAX characters and never runs past a line feed: one that is never closed hides a little, not the rest of the output.
const OSC_MAX = 1024;
const OSC = rx(`(?:<001B>\\]|<009D>)[^<0007><001B><009C><000A>]{0,${OSC_MAX}}(?:<0007>|<001B>\\\\|<009C>)?`);
const CSI = rx("(?:<001B>\\[|<009B>)[0-?]*[ -/]*[@-~]");
const ESCAPE = rx("<001B>[ -/]*[0-~]?");
const CONTROLS = rx("[<0000>-<0008><000B>-<001F><007F>-<009F>]"); // all but tab and line feed

/** What a command printed, made safe to show: no escape sequences, no control characters (but line breaks and tabs), no bidi controls. */
export function cleanOutput(text) {
  if (typeof text !== "string" || text === "") return "";
  const plain = text.replace(OSC, "").replace(CSI, "").replace(ESCAPE, "").replace(/\r\n/g, "\n");
  // A carriage return rewinds to the start of the line: of what was written over it, only the last write shows.
  const lines = plain.split("\n").map((line) => (line.includes("\r") ? line.slice(line.lastIndexOf("\r") + 1) : line));
  return lines.join("\n").replace(/\t/g, "    ").replace(CONTROLS, "").split("\n").map(displayName).join("\n");
}

/** The words for how a run ended; "" while it has not. */
export function exitWords(shell) {
  if (!shell) return "";
  if (typeof shell.error === "string" && shell.error) return cleanOutput(shell.error);
  if (shell.running) return "Running...";
  const exit = shell.exit;
  if (!exit) return "";
  const cut = exit.truncated === true ? " The command printed more than is kept, so the start of its output is gone." : "";
  if (typeof exit.signal === "string" && exit.signal) return `Stopped (${cleanOutput(exit.signal)}).${cut}`;
  if (exit.code === 0) return `Finished.${cut}`;
  return `Exited with code ${Number.isInteger(exit.code) ? exit.code : "unknown"}.${cut}`;
}

export function createTerminalPart(document, { run, stop, load }) {
  const el = (tag, attrs = {}, ...kids) => {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) if (v !== false && v !== null && v !== undefined) node.setAttribute(k, v === true ? "" : String(v));
    for (const kid of kids) if (kid !== null && kid !== undefined && kid !== false) node.append(typeof kid === "object" ? kid : document.createTextNode(String(kid)));
    return node;
  };

  const title = el("h2", { id: "terminal-title", tabindex: "-1" }, "Terminal");
  const stopButton = el("button", { id: "terminal-stop", type: "button", disabled: true }, "Stop");
  const closeButton = el("button", { id: "terminal-close", type: "button" }, "Close the terminal");
  const note = el("p", { id: "terminal-note", class: "terminal-note" }, "Claude does not see what you run here.");
  const prompt = el("span", { class: "terminal-prompt" }, "$");
  const commandText = document.createTextNode("");
  const command = el("p", { id: "terminal-command", class: "terminal-command", hidden: true }, prompt, " ", commandText);
  const output = el("pre", { id: "terminal-output", class: "terminal-output", role: "log", tabindex: "0", "aria-label": "Output of the command" });
  const status = el("p", { id: "terminal-status", class: "terminal-status", role: "status" });
  const label = el("label", { class: "terminal-label", for: "terminal-input" }, "Command");
  const input = el("input", { id: "terminal-input", type: "text", autocomplete: "off", autocapitalize: "off", spellcheck: "false", "aria-describedby": "terminal-note" });
  const runButton = el("button", { id: "terminal-run", type: "submit" }, "Run");
  const form = el("form", { id: "terminal-form", class: "line terminal-form" }, label, input, runButton);
  const node = el("section", { id: "terminal", class: "terminal", "aria-labelledby": "terminal-title", hidden: true },
    el("div", { class: "line terminal-head" }, title, stopButton, closeButton), command, output, status, form, note);

  let isOpen = false;
  let running = false;
  let last = null; // the shell record last drawn
  let submitting = false;
  let refused = ""; // why the last command did not start, until the next one: a redraw (there is one with every change on the page) does not take it away
  let unstopped = ""; // why the run that goes on was not stopped, when that was asked
  let runs = 0; // how many runs were seen to start: the answer to a stop is about the one it was asked of
  const histories = new Map(); // session id -> that session's earlier commands, oldest first
  let sessionId = null;
  let history = [];
  histories.set(sessionId, history);
  let at = -1; // where Up and Down are in the history; -1 is the line being typed
  let draft = "";

  const remember = (text) => {
    if (typeof text === "string" && text.trim() && history.at(-1) !== text) history.push(text);
  };

  function draw(shell) {
    const entries = Array.isArray(shell?.output) ? shell.output : [];
    const nearBottom = output.scrollTop + output.clientHeight >= output.scrollHeight - 4;
    const spans = [];
    for (const entry of entries) {
      if (!entry || typeof entry.text !== "string") continue;
      const text = cleanOutput(entry.text);
      if (!text) continue;
      spans.push(el("span", { class: entry.kind === "err" ? "terminal-err" : "terminal-out" }, text));
    }
    output.replaceChildren(...spans);
    if (nearBottom) output.scrollTop = output.scrollHeight;
  }

  function update(shell) {
    const was = running;
    last = shell && typeof shell === "object" ? shell : null;
    running = last?.running === true;
    if (running) refused = ""; // a run is going now: that is what there is to say
    if (running && !was) runs++;
    if (running !== was) unstopped = "";
    if (last && typeof last.command === "string") {
      commandText.data = cleanOutput(last.command.replace(/\n/g, " ⏎ "));
      command.hidden = false;
      remember(last.command);
    } else {
      commandText.data = "";
      command.hidden = true;
    }
    draw(last);
    setTextIfChanged(status, refused || unstopped || exitWords(last));
    input.readOnly = running; // not disabled: a shut box drops the cursor on nothing, and an Esc from there is about the turn
    runButton.disabled = running;
    stopButton.disabled = !running;
    // The line was the cursor's place until a run took it; when the run is over it is the cursor's again, unless it went elsewhere.
    if (was && !running && isOpen) {
      const active = document.activeElement;
      if (!active || active === document.body || active === stopButton || active === runButton) input.focus();
    }
  }

  async function submit() {
    if (running || submitting) return;
    const text = input.value;
    if (!text.trim()) return refuse("Type a command first.");
    const asked = { id: sessionId, history };
    if (refused) refuse(""); // the same words, if they come again, are news again
    submitting = true;
    let result;
    try {
      result = await run(text);
    } catch (e) {
      result = { ok: false, error: `The command could not be started: ${e?.message ?? e}` };
    }
    submitting = false;
    if (asked.id !== sessionId) {
      // Another session is shown by now: its line and its words are not touched.
      if (result?.ok && asked.history.at(-1) !== text) asked.history.push(text);
      return;
    }
    if (result?.ok) {
      remember(text);
      at = -1;
      draft = "";
      input.value = "";
    } else {
      refuse(cleanOutput(typeof result?.error === "string" && result.error ? result.error : "The command could not be started."));
    }
  }

  function refuse(words) {
    refused = words;
    setTextIfChanged(status, words);
  }

  /** Stop, by the button or by Ctrl+C. A run that was not stopped goes on as before, so that is said: else a press would seem to have done nothing. */
  async function halt() {
    const asked = [sessionId, runs];
    if (unstopped) setTextIfChanged(status, exitWords(last)); // the same words, if they come again, are news again
    unstopped = "";
    let result;
    try {
      result = await stop();
    } catch (e) {
      result = { ok: false, error: String(e?.message ?? e) };
    }
    if (result?.ok !== false || !running || asked[0] !== sessionId || asked[1] !== runs) return; // stopped, or over by itself, or not the run shown
    unstopped = `The command was not stopped.${typeof result.error === "string" && result.error ? ` ${cleanOutput(result.error)}` : ""}`;
    setTextIfChanged(status, unstopped);
  }

  function older(by) {
    if (!history.length) return;
    if (at === -1) {
      if (by > 0) return;
      draft = input.value;
      at = history.length - 1;
    } else {
      at += by < 0 ? -1 : 1;
      if (at < 0) at = 0;
      if (at >= history.length) {
        at = -1;
        input.value = draft;
        return;
      }
    }
    input.value = history[at];
  }

  form.addEventListener("submit", (e) => {
    e.preventDefault?.();
    submit();
  });
  input.addEventListener("keydown", (e) => {
    if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault?.();
      older(e.key === "ArrowUp" ? -1 : 1);
    }
  });
  node.addEventListener("keydown", (e) => {
    if (!e.ctrlKey || e.metaKey || e.altKey || String(e.key).toLowerCase() !== "c") return;
    if (!running) return;
    if (String(document.getSelection?.() ?? "") !== "") return; // text is selected: this is Copy
    e.preventDefault?.();
    halt();
  });
  stopButton.addEventListener("click", halt);
  closeButton.addEventListener("click", () => part.close());

  /** What the folder it runs in is called: said on the line itself, before anything is typed. */
  function place(name) {
    const words = name ? `A command to run in ${name}` : "A command to run";
    if (input.getAttribute("placeholder") !== words) input.setAttribute("placeholder", words);
  }

  async function session(id) {
    const next = typeof id === "string" && id ? id : null;
    if (next === sessionId) return;
    sessionId = next;
    if (!histories.has(next)) histories.set(next, []);
    history = histories.get(next);
    at = -1;
    draft = "";
    refused = "";
    unstopped = "";
    input.value = "";
    if (isOpen && typeof load === "function") await load();
  }

  const part = {
    node,
    session,
    place,
    async open() {
      isOpen = true;
      node.hidden = false;
      (running ? output : input).focus();
      if (typeof load === "function") await load();
    },
    close() {
      isOpen = false;
      node.hidden = true;
    },
    update,
  };
  return part;
}
