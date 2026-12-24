// Mindfulness's new-session window: an empty session before it exists. It opens in one of two ways. "New session": the project
// the session belongs to is picked from a list of your projects (or no project, or another folder). "New project": a folder is
// browsed to (or typed), and its first session begins there. Either way the model, the mode and the effort are chosen and the
// first message is written. Nothing is started until Start: then the session is made
// with what was chosen, the first message (if any) is sent to it, and the page goes into it. The message box is the kit's own
// (composer-ui.js), as in a session: `/` lists the commands, `@` the files of the folder chosen, and an image or any other file
// can be attached, pasted or dropped. With no folder, Undivided makes an empty
// scratch folder for it (the server's POST /api/scratch).
//
// Commands of the folder: until a session exists the page only knows the built-in commands (capabilities). So when the window opens with
// a folder, and whenever the folder chosen changes, it asks `actions.commandsIn(folder)` (GET /api/commands) for what a session started
// there would offer (user and project skills, custom commands, plugins) and gives that list to the message box in place of the built-in
// one; the built-in list shows until it arrives, and again if it cannot be read (nothing is said: it is a convenience). A folder picked
// from the list or by "Use this folder" is asked at once; a path that is typed, or arrived at by clicking through folders, only once it has been still
// for COMMANDS_DELAY_MS, so a Claude Code process is not started for every key or every folder passed. No folder asks nothing. An answer for a
// folder that is no longer the one chosen is dropped.
//
// What it runs on: the connection is chosen here (the one in use, unless another is picked) and the session keeps it. The lists of models
// and efforts are those of the connection chosen (GET /api/capabilities?connection=); a model that is not listed can be typed in by its id.
// "Connections" opens the page where they are added and removed, and coming back finds this window as it was.
//
// Everything is built with createElement and textContent.
import { el, put } from "../kit/dom.js";
import { modeLabel, modelName } from "../kit/format.js";

/** The modes in the words Claude Code's own app uses; one this page does not know keeps the kit's words. */
const MODE_WORDS = { default: "Ask permissions", acceptEdits: "Accept edits", plan: "Plan mode", auto: "Auto mode", dontAsk: "Don't ask" };
const modeWords = (m) => MODE_WORDS[m] ?? modeLabel(m);
const capital = (s) => s.charAt(0).toUpperCase() + s.slice(1);
import { displayName, setTextIfChanged } from "../kit/composer.js";
import { folderInside, folderSteps, isWholePath } from "../kit/portfolio.js";
import { createComposer } from "../kit/composer-ui.js";

const COMMANDS_DELAY_MS = 500; // how long a typed or browsed-to folder must be still before its commands are asked for

const BACK = "M11.5 5 6.5 10l5 5";

function icon(document, d) {
  const NS = "http://www.w3.org/2000/svg";
  if (typeof document.createElementNS !== "function") return null;
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", "0 0 20 20");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  const p = document.createElementNS(NS, "path");
  p.setAttribute("d", d);
  svg.append(p);
  return svg;
}

/** A round Back button with a label for screen readers. */
export function backButton(document, label) {
  const b = el("button", { type: "button", class: "round small" }, icon(document, BACK));
  b.setAttribute("aria-label", label);
  return b;
}

/**
 * @param {Document} document
 * @param {{ dirs: (path?: string, opts?: { hidden?: boolean }) => Promise<object>, scratch: () => Promise<object>,
 *   start: (cwd: string, opts: { model?: string, mode?: string, effort?: string, text?: string, images?: object[] }) => Promise<{ ok: boolean, error?: string }>,
 *   drop: (cwd: string, name: string, base64: string) => Promise<object>, files: (cwd: string, query: string) => Promise<object>,
 *   capabilities: () => ({ modes?: string[], models?: Array<{ id: string, efforts?: string[] }> } | null), close: () => void,
 *   commandsIn?: (cwd: string) => Promise<{ ok: boolean, commands?: Array<{ name: string, description?: string, argumentHint?: string }>, error?: string }>,
 *   projects?: () => Array<{ name: string, cwd: string }>, connections?: () => Promise<object>,
 *   ready?: (name: string) => Promise<{ ok: boolean, state?: string, words?: string | null }>,
 *   capabilitiesOf?: (name: string) => Promise<{ ok: boolean, capabilities?: object, error?: string }>, openConnections?: () => void }} actions
 */
export function createFresh(document, actions) {
  const back = backButton(document, "Back to projects (Esc)");
  const title = el("h1", { id: "fresh-title", tabIndex: -1, text: "New session" });
  const path = el("input", { id: "fresh-path", type: "text", autocomplete: "off", autocapitalize: "off", spellcheck: false, placeholder: "/path/to/the/folder" });
  path.setAttribute("aria-label", "Folder");
  const browse = el("button", { type: "button", class: "pill", text: "Browse" });
  browse.setAttribute("aria-expanded", "false");
  const project = el("select", { id: "fresh-project" });
  project.setAttribute("aria-label", "Project");
  const pathRow = el("div", { class: "row", hidden: true }, path, browse);
  const whereHead = el("h2", { text: "Project" });
  const whereSay = el("p", { class: "hint fresh-say", role: "status" });

  const crumbs = el("p", { class: "crumbs" });
  const list = el("ul", { class: "dirlist" });
  list.setAttribute("aria-label", "Folders here");
  const use = el("button", { type: "button", class: "pill go", text: "Use this folder" });
  const hiddenBox = el("input", { type: "checkbox", id: "fresh-hidden" });
  const browserSay = el("p", { class: "hint", role: "status" });
  const browser = el("div", { class: "browser", hidden: true }, crumbs, list, browserSay, el("div", { class: "row" }, use, el("label", { class: "check" }, hiddenBox, el("span", { text: "Show hidden folders" }))));

  const model = el("select", { id: "fresh-model" });
  const mode = el("select", { id: "fresh-mode" });
  const effort = el("select", { id: "fresh-effort" });
  model.setAttribute("aria-label", "Model");
  mode.setAttribute("aria-label", "Mode");
  effort.setAttribute("aria-label", "Effort");
  const runs = el("select", { id: "fresh-runs" });
  runs.setAttribute("aria-label", "Runs on");
  runs.setAttribute("aria-describedby", "fresh-runs-say");
  const runsMore = el("button", { id: "fresh-connections", type: "button", class: "pill quiet", text: "Connections", title: "Add, choose or remove what sessions run on" });
  const runsSay = el("p", { id: "fresh-runs-say", class: "hint", role: "status" });
  // Said before Start is pressed: nobody is signed in, or the connection cannot be used (GET /api/ready). Start stays: only the person knows.
  const runsNeed = el("p", { id: "fresh-runs-need", class: "problem", role: "status" });
  const runsPart = el("div", { class: "fresh-where", hidden: true }, el("h2", { text: "Runs on" }), el("div", { class: "row" }, runs, runsMore), runsSay, runsNeed);
  const modelId = el("input", { id: "fresh-model-id", type: "text", autocomplete: "off", autocapitalize: "off", spellcheck: false, placeholder: "The model's id" });
  modelId.setAttribute("aria-label", "The model's id");
  modelId.setAttribute("aria-describedby", "fresh-model-say");
  const modelPart = el("div", { class: "fresh-where", hidden: true }, el("div", { class: "row" }, modelId),
    el("p", { id: "fresh-model-say", class: "hint", text: "The id as the connection knows it. Claude Code does not support models other than Claude through a gateway: they may fail or behave oddly." }));
  const opts = el("div", { class: "fresh-opts" }, el("label", {}, el("span", { text: "Model" }), model), el("label", {}, el("span", { text: "Mode" }), mode), el("label", {}, el("span", { text: "Effort" }), effort));

  const text = el("textarea", { id: "fresh-text", rows: 3, dir: "auto", placeholder: "Say something (or leave empty and start)" });
  text.setAttribute("aria-label", "First message");
  text.setAttribute("aria-controls", "fresh-picker-list");
  text.setAttribute("aria-autocomplete", "list");
  const send = el("button", { type: "submit", class: "pill go", text: "Start" });
  const pickerWordsNode = el("p", { class: "hint", role: "status" });
  const pickerList = el("ul", { id: "fresh-picker-list", class: "picklist", role: "listbox" });
  const picker = el("div", { class: "picker", hidden: true }, pickerWordsNode, pickerList);
  const chips = el("ul", { class: "attachments", hidden: true });
  chips.setAttribute("aria-label", "Images attached to the first message");
  const attach = el("button", { type: "button", class: "fresh-attach", title: "Attach an image" });
  const attachInput = el("input", { type: "file", accept: "image/png,image/jpeg,image/gif,image/webp", multiple: true, hidden: true });
  const problem = el("p", { class: "problem", role: "alert", hidden: true });
  const form = el("form", { class: "fresh-form" }, picker, chips, el("div", { class: "fresh-box" }, attach, attachInput, text, send), problem);
  const node = el("section", { id: "fresh", class: "pane fresh", hidden: true },
    el("header", { class: "pane-head" }, back, title),
    el("div", { class: "pane-col" },
      el("div", { class: "fresh-where" }, whereHead, project, pathRow, whereSay, browser),
      runsPart, opts, modelPart, form));
  node.setAttribute("aria-labelledby", "fresh-title");

  let folderCommands = null; // the commands of `commandsFor`, once they have come
  let commandsFor = null; // the folder `folderCommands` is, or will be, the list of
  let commandsSeq = 0;
  let commandsTimer = null;

  let connection = null; // the connection chosen, once the list of them has come
  let conns = null; // that list: [{ name, words, inUse, problem }]
  let connCaps = null; // what a session on `connection` offers, once it has come: until then the page's own list shows
  let connSeq = 0;
  const caps = () => connCaps ?? actions.capabilities();

  const OTHER_MODEL = "another model"; // no model's id: an id has no space
  const NONE = "none"; // values no folder's path can be (a path is absolute)
  const OTHER = "other";
  let kind = "session"; // "session": a project is picked from the list. "project": a folder is browsed to.
  const noFolder = () => kind === "session" && project.value === NONE;
  const typed = () => kind === "project" || project.value === OTHER;
  /** The folder the session would start in as things stand ("" when none is chosen, or none is wanted). */
  const folderNow = () => (typed() ? path.value.trim() : noFolder() ? "" : project.value);
  const composer = createComposer({
    nodes: { prompt: text, form, picker, pickerWords: pickerWordsNode, pickerList, attachments: chips, attach, attachInput, problem },
    actions: {
      files: (q) => actions.files(folderNow(), q),
      drop: (name, base64) => actions.drop(folderNow(), name, base64),
      loadCommands() {},
    },
    // `sessionCommands` is the list a folder's own commands come in (null until they do: the built-in list, capabilities', shows then).
    meta: () => ({ capabilities: caps(), sessionCommands: folderCommands, handle: null }),
  });
  const say = (words) => composer.showProblem(words);

  /**
   * The folder chosen may have changed: ask for its commands (after `delay` ms, if it is still the one chosen by then). Nothing is
   * asked for the folder already asked for, for no folder, or for a path that is not absolute; and the built-in list is back at once.
   */
  function wantCommands(delay = 0) {
    const cwd = folderNow();
    if (cwd === commandsFor) return;
    commandsFor = cwd;
    commandsSeq++;
    clearTimeout(commandsTimer);
    if (folderCommands !== null) {
      folderCommands = null;
      composer.redraw();
    }
    if (!isWholePath(cwd) || typeof actions.commandsIn !== "function") return;
    const mine = commandsSeq;
    const ask = async () => {
      const r = await actions.commandsIn(cwd);
      if (mine !== commandsSeq || !r?.ok || !Array.isArray(r.commands)) return; // no longer the folder chosen, or it could not be read
      folderCommands = r.commands;
      composer.redraw();
    };
    if (delay > 0) commandsTimer = setTimeout(ask, delay);
    else ask();
  }
  let at = null; // the folder the browser shows: { path, parent, home, dirs }
  let busy = false;
  let seq = 0;

  /** The list of projects, newest first as the overview has them, then no project, then any other folder. */
  function fillProjects(cwd) {
    const all = (actions.projects?.() ?? []).filter((x) => x?.cwd);
    const names = new Map();
    for (const x of all) names.set(x.name, (names.get(x.name) ?? 0) + 1);
    project.textContent = "";
    if (cwd && !all.some((x) => x.cwd === cwd)) project.append(el("option", { value: cwd, text: displayName(cwd) }));
    for (const x of all) project.append(el("option", { value: x.cwd, text: displayName(names.get(x.name) > 1 ? `${x.name} (${x.cwd})` : x.name) }));
    project.append(el("option", { value: NONE, text: "No project" }), el("option", { value: OTHER, text: "Another folder…" }));
    project.value = cwd ?? all[0]?.cwd ?? NONE;
  }

  /** What shows for the way the folder is chosen now. */
  function where() {
    project.hidden = kind === "project";
    pathRow.hidden = !typed();
    if (!typed()) showBrowser(false);
    whereSay.textContent = noFolder() ? "An empty scratch folder is made for it." : "";
  }

  function showBrowser(on) {
    browser.hidden = !on;
    browse.setAttribute("aria-expanded", on ? "true" : "false");
    browse.textContent = on ? "Close the browser" : "Browse";
  }

  /** Shows a folder in the browser. `walked`: the person went there (a click), so it may be the folder chosen; opening the browser is not. */
  async function go(to, walked = false) {
    const mine = ++seq;
    browserSay.textContent = "Reading the folder.";
    const r = await actions.dirs(to, { hidden: hiddenBox.checked });
    if (mine !== seq) return;
    if (!r.ok) return void (browserSay.textContent = r.error);
    at = r;
    path.value = r.path;
    if (walked) wantCommands(COMMANDS_DELAY_MS);
    browserSay.textContent = r.dirs.length ? (r.truncated ? "Only the first 500 folders are listed." : "") : "No folders inside this one.";
    crumbs.textContent = "";
    // The way here, each part a step back up.
    const steps = folderSteps(r.path);
    const step = (label, target) => {
      const b = el("button", { type: "button", class: "crumb", text: label });
      b.addEventListener("click", () => go(target, true));
      return b;
    };
    steps.forEach((s, i) => {
      if (i > 1) crumbs.append(" / ");
      crumbs.append(step(displayName(s.name), s.path));
    });
    list.textContent = "";
    if (r.home && r.path !== r.home) list.append(el("li", {}, dirButton("Home", r.home, "up")));
    if (r.parent) list.append(el("li", {}, dirButton("Up one folder", r.parent, "up")));
    for (const name of r.dirs) list.append(el("li", {}, dirButton(displayName(name), folderInside(r.path, name))));
  }

  function dirButton(label, target, kind = "") {
    const b = el("button", { type: "button", class: `dir ${kind}`.trim(), text: label });
    b.addEventListener("click", () => go(target, true));
    return b;
  }

  /** A choice to pass on: nothing for the blank entry or Claude Code's own "default". */
  const given = (v) => (v && v !== "default" ? v : undefined);

  /** Reads what sessions can run on. `keep`: the connection that was chosen stays chosen, if it is still there. */
  async function wantConnections(keep = false) {
    if (typeof actions.connections !== "function") return;
    const mine = ++connSeq;
    const before = keep ? connection : null;
    const r = await actions.connections();
    if (mine !== connSeq) return;
    conns = r.ok ? r.connections : null;
    runsPart.hidden = false;
    if (!conns) {
      // The session then takes the one in use, whichever it is, and says so.
      connection = null;
      runs.hidden = true;
      return void (runsSay.textContent = r.error);
    }
    runs.hidden = false;
    runs.textContent = "";
    for (const c of conns) runs.append(el("option", { value: c.name, text: displayName(c.name) }));
    chooseConnection(conns.find((c) => c.name === before)?.name ?? r.inUse, r.problem);
  }

  let readySeq = 0;
  async function wantReady() {
    const mine = ++readySeq;
    const which = connection;
    const has = conns?.find((x) => x.name === which);
    if (!has || has.problem || typeof actions.ready !== "function") return void setTextIfChanged(runsNeed, ""); // its problem is said already
    const r = await actions.ready(which);
    if (mine !== readySeq) return;
    setTextIfChanged(runsNeed, r.ok && (r.state === "signed_out" || r.state === "refused") ? displayName(r.words ?? "") : "");
  }

  async function chooseConnection(name, problem = null) {
    const mine = ++connSeq;
    const c = conns.find((x) => x.name === name);
    connection = c?.name ?? null;
    runs.value = connection ?? "";
    runsSay.textContent = displayName(problem ?? c?.problem ?? c?.words ?? "");
    connCaps = null;
    wantReady();
    if (!connection || c.problem || typeof actions.capabilitiesOf !== "function") return fillOptions();
    const r = await actions.capabilitiesOf(connection);
    if (mine !== connSeq) return;
    if (r.ok) connCaps = r.capabilities;
    else runsSay.textContent = displayName(r.error);
    fillOptions();
    composer.redraw();
  }

  function fillOptions() {
    const has = caps();
    const models = has?.models ?? [];
    const modes = has?.modes ?? [];
    const keepModel = model.value;
    const keepMode = mode.value;
    model.textContent = "";
    // Claude Code's own list usually has a "default" entry; our blank one is only for when it does not.
    const ownModel = models.some((m) => m.id === "default");
    const ownMode = modes.includes("default");
    if (!ownModel) model.append(el("option", { value: "", text: "Default model" }));
    for (const m of models) model.append(el("option", { value: m.id, text: modelName(m.id, models) ?? m.id }));
    model.append(el("option", { value: OTHER_MODEL, text: "Another model, by its id…" }));
    model.value = keepModel === OTHER_MODEL || models.some((m) => m.id === keepModel) ? keepModel : ownModel ? "default" : "";
    mode.textContent = "";
    if (!ownMode) mode.append(el("option", { value: "", text: "Default mode" }));
    for (const m of modes) mode.append(el("option", { value: m, text: modeWords(m) }));
    mode.value = modes.includes(keepMode) ? keepMode : ownMode ? "default" : "";
    fillEffort();
  }

  function fillEffort() {
    modelPart.hidden = model.value !== OTHER_MODEL;
    const efforts = (caps()?.models ?? []).find((m) => m.id === model.value)?.efforts ?? [];
    const keep = effort.value;
    effort.textContent = "";
    effort.append(el("option", { value: "", text: "Default effort" }));
    for (const e of efforts) effort.append(el("option", { value: e, text: e === "xhigh" ? "Extra high" : capital(e) }));
    effort.value = efforts.includes(keep) ? keep : "";
    effort.disabled = !efforts.length;
  }

  browse.addEventListener("click", () => {
    if (!browser.hidden) return showBrowser(false);
    showBrowser(true);
    go(path.value.trim() || undefined);
  });
  project.addEventListener("change", () => {
    where();
    wantCommands();
    if (project.value !== OTHER) return;
    showBrowser(true);
    go(path.value.trim() || undefined);
  });
  hiddenBox.addEventListener("change", () => at && go(at.path));
  use.addEventListener("click", () => {
    if (at) path.value = at.path;
    wantCommands();
    showBrowser(false);
    text.focus();
  });
  path.addEventListener("input", () => wantCommands(COMMANDS_DELAY_MS));
  model.addEventListener("change", () => {
    fillEffort();
    if (!modelPart.hidden) modelId.focus();
  });
  // Enter in the box for the model's id goes on to the message; it never starts the session.
  modelId.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" || e.isComposing) return;
    e.preventDefault();
    text.focus();
  });
  runs.addEventListener("change", () => chooseConnection(runs.value));
  runsMore.addEventListener("click", () => actions.openConnections?.());
  back.addEventListener("click", () => actions.close());
  // Enter in the folder box looks the folder up when the browser is open; it never starts the session.
  path.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" || e.isComposing) return;
    e.preventDefault();
    if (!browser.hidden) go(path.value.trim() || undefined);
  });
  // Enter in the message starts (Shift+Enter is a new line), as Enter sends in a session.
  // The picker's keys come first (Up, Down, Enter or Tab to take a choice, Esc to close it, which does not close the window).
  text.addEventListener("keydown", (e) => {
    const act = composer.keydown(e);
    if (act === true) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (e.key !== "Enter" || e.shiftKey || e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
    e.preventDefault();
    if (!e.repeat) submit();
  });
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    submit();
  });

  async function submit() {
    if (busy) return;
    say("");
    let cwd = folderNow();
    if (!noFolder() && !cwd) {
      say("Choose a folder.");
      return void path.focus();
    }
    const otherModel = model.value === OTHER_MODEL;
    if (otherModel && !modelId.value.trim()) {
      say("Type the model's id, or choose a model from the list.");
      return void modelId.focus();
    }
    busy = true;
    send.disabled = true;
    try {
      let taken;
      try {
        taken = await composer.takeImages();
      } catch (e) {
        return void say(e.message);
      }
      if (noFolder()) {
        const s = await actions.scratch();
        if (!s.ok) return void say(s.error);
        cwd = s.cwd;
      }
      const r = await actions.start(cwd, { connection: connection ?? undefined, model: otherModel ? modelId.value.trim() : given(model.value), mode: given(mode.value), effort: effort.value || undefined, text: text.value, images: taken.images });
      if (!r.ok) return void say(r.error ?? "The session could not be started.");
      text.value = "";
      composer.reset();
    } finally {
      busy = false;
      send.disabled = false;
    }
  }

  return {
    node,
    /**
     * Opens the window. `as`: "session" (a project is picked from the list; `cwd` is the one already chosen, if any) or "project"
     * (a folder is browsed to). The cursor goes to the message, or to the folder when one has still to be chosen.
     */
    open(cwd = null, as = "session") {
      kind = as === "project" ? "project" : "session";
      say("");
      title.textContent = kind === "project" ? "New project" : "New session";
      whereHead.textContent = kind === "project" ? "Folder" : "Project";
      path.value = "";
      if (kind === "session") fillProjects(cwd);
      showBrowser(false);
      where();
      connCaps = null;
      fillOptions();
      wantConnections();
      commandsFor = null; // a window that was open before asks again: its list may have changed, and the built-in one shows meanwhile
      wantCommands();
      node.hidden = false;
      if (kind === "project") {
        showBrowser(true);
        go(undefined);
        path.focus();
      } else (project.value === NONE && !cwd ? project : text).focus();
    },
    /** Out of sight while the connections are looked at, with everything as it was; `resume` is the way back. */
    pause() {
      node.hidden = true;
    },
    resume() {
      node.hidden = false;
      wantConnections(true);
      runsMore.focus();
    },
    close() {
      seq++;
      connSeq++;
      readySeq++;
      commandsSeq++;
      clearTimeout(commandsTimer);
      node.hidden = true;
    },
    /** Back in this window, perhaps from signing in in a terminal: what was missing is asked for again. */
    returned() {
      if (!node.hidden && runsNeed.textContent) wantReady();
    },
    /** The lists of models and modes have come (or changed). */
    refresh() {
      if (!node.hidden) fillOptions();
    },
    get isOpen() {
      return !node.hidden;
    },
  };
}
