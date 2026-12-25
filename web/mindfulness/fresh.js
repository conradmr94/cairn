// Mindfulness's new-session page: a session before it exists. One question, the line to answer it on, and one sentence of choices under that. It opens in
// one of two ways. "New session": the project is a word in the question, picked from a list of yours (or an empty folder, or another folder). "New
// project": a folder is browsed to (or typed), and its first session begins there. Nothing is started until Begin: then the session is made with what
// was chosen, the first message (if any) is sent to it, and the page goes into it. The message box is the kit's own (composer-ui.js), as in a session:
// `/` lists the commands, `@` the files of the folder chosen, and an image or any other file can be attached, pasted or dropped. With no folder,
// Undivided makes an empty scratch folder for it (the server's POST /api/scratch).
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
import { modeLabel, modelName, effortLabel } from "../kit/format.js";
import { displayName, setTextIfChanged } from "../kit/composer.js";
import { folderInside, folderSteps, isWholePath } from "../kit/portfolio.js";
import { createComposer } from "../kit/composer-ui.js";

const COMMANDS_DELAY_MS = 500; // how long a typed or browsed-to folder must be still before its commands are asked for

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
  const back = el("button", { type: "button", text: "Back", title: "Back to projects (Esc)" });
  const title = el("h1", { id: "fresh-title", class: "say", tabIndex: -1 });
  const path = el("input", { id: "fresh-path", type: "text", autocomplete: "off", autocapitalize: "off", spellcheck: false, placeholder: "/path/to/the/folder" });
  path.setAttribute("aria-label", "Folder");
  const browse = el("button", { type: "button", text: "Look through the folders" });
  browse.setAttribute("aria-expanded", "false");
  const project = el("select", { id: "fresh-project" });
  project.setAttribute("aria-label", "Project");
  const pathRow = el("div", { class: "row", hidden: true }, path, browse);
  const whereSay = el("p", { class: "hint", role: "status" });

  const crumbs = el("p", { class: "crumbs" });
  const list = el("ul", { class: "dirlist" });
  list.setAttribute("aria-label", "Folders here");
  const use = el("button", { type: "button", class: "press", text: "Use this folder" });
  const hiddenBox = el("input", { type: "checkbox", id: "fresh-hidden" });
  const browserSay = el("p", { class: "hint", role: "status" });
  const browser = el("div", { class: "browser", hidden: true }, crumbs, el("div", { class: "row" }, use, el("label", { class: "check" }, hiddenBox, el("span", { text: "Show hidden folders" }))), list, browserSay);

  const model = el("select", { id: "fresh-model" });
  const mode = el("select", { id: "fresh-mode" });
  const effort = el("select", { id: "fresh-effort" });
  model.setAttribute("aria-label", "Model");
  mode.setAttribute("aria-label", "Mode");
  effort.setAttribute("aria-label", "Effort");
  const runs = el("select", { id: "fresh-runs" });
  runs.setAttribute("aria-label", "Runs on");
  runs.setAttribute("aria-describedby", "fresh-runs-say");
  const MORE = "more connections"; // no connection's name: opens the page where they are added
  const runsSay = el("p", { id: "fresh-runs-say", class: "hint", role: "status" });
  // Said before Start is pressed: nobody is signed in, or the connection cannot be used (GET /api/ready). Start stays: only the person knows.
  const runsNeed = el("p", { id: "fresh-runs-need", class: "problem", role: "status" });
  const runsPart = el("span", { class: "whole", hidden: true }, "on ", runs, ".");
  const runsJoin = el("span", { text: "." }); // what stands before it: a comma, or the end when it is not there
  const modelId = el("input", { id: "fresh-model-id", type: "text", autocomplete: "off", autocapitalize: "off", spellcheck: false, placeholder: "The model's id" });
  modelId.setAttribute("aria-label", "The model's id");
  modelId.setAttribute("aria-describedby", "fresh-model-say");
  const modelPart = el("div", { class: "fresh-model", hidden: true }, el("div", { class: "row" }, modelId),
    el("p", { id: "fresh-model-say", class: "hint", text: "The id as the connection knows it. Claude Code does not support models other than Claude through a gateway: they may fail or behave oddly." }));
  const opts = el("p", { class: "sentence" }, el("span", { class: "clause does" }, "The agent ", mode, el("span", { text: "," })), " ", el("span", { class: "clause" }, "uses ", model, " at ", el("span", { class: "whole" }, effort, runsJoin), " ", runsPart));

  const text = el("textarea", { id: "fresh-text", rows: 1, dir: "auto", placeholder: "Say what you want done, or begin with nothing" });
  text.setAttribute("aria-label", "First message");
  text.setAttribute("aria-controls", "fresh-picker-list");
  text.setAttribute("aria-autocomplete", "list");
  const send = el("button", { type: "submit", class: "press", text: "Begin" });
  const pickerWordsNode = el("p", { class: "hint", role: "status" });
  const pickerList = el("ul", { id: "fresh-picker-list", class: "picklist", role: "listbox" });
  const picker = el("div", { class: "picker", hidden: true }, pickerWordsNode, pickerList);
  const chips = el("ul", { class: "attachments", hidden: true });
  chips.setAttribute("aria-label", "Images attached to the first message");
  const attach = el("button", { type: "button", text: "Attach", title: "Attach an image, or drop a file on the page" });
  const attachInput = el("input", { type: "file", accept: "image/png,image/jpeg,image/gif,image/webp", multiple: true, hidden: true });
  const problem = el("p", { class: "problem", role: "alert", hidden: true });
  const form = el("form", { class: "fresh-form" }, picker, chips, problem, el("div", { class: "sill" }, text, attachInput, send));
  const about = el("span", {});
  const mark = el("span", {});
  title.append(about, el("span", { class: "tail" }, project, mark));
  // What there is to know of the choices stands over the line, by what is written: under it there is room for the sentence and no more. In a window too
  // short for all of it, the question goes up out of sight before what was just said does.
  const above = el("div", { class: "above" }, title, pathRow, whereSay, browser, modelPart, runsSay, runsNeed);
  const near = () => void (browser.hidden && (above.scrollTop = above.scrollHeight));
  const node = el("section", { id: "fresh", class: "pane fresh", hidden: true },
    above, form,
    el("div", { class: "under" }, el("div", { class: "under-say" }, opts), el("div", { class: "under-do" }, attach, back)));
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
  const say = (words) => {
    if (words && words === runsSay.textContent) runsSay.textContent = ""; // the same trouble is said once
    composer.showProblem(words);
  };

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
  let typedPath = 0; // how often the box for the folder was typed in
  let at = null; // the folder the browser shows: { path, parent, home, dirs }
  let busy = false;
  let seq = 0;

  /** A name as it fits in the question, which is large: what is too long gives way in its middle, as its end often tells two apart. */
  function fitting(name) {
    const size = parseFloat(globalThis.getComputedStyle?.(title)?.fontSize ?? "");
    const room = size && title.clientWidth ? Math.max(12, Math.floor(title.clientWidth / (size * 0.52)) - 1) : Infinity;
    return name.length <= room ? name : `${name.slice(0, Math.ceil(room / 2) - 1)}\u2026${name.slice(-Math.floor(room / 2))}`;
  }

  /** The list of projects, newest first as the overview has them, then no project, then any other folder. */
  function fillProjects(cwd) {
    const option = (at, name) => el("option", { value: at, title: at, text: fitting(displayName(name)) });
    const all = (actions.projects?.() ?? []).filter((x) => x?.cwd);
    const names = new Map();
    for (const x of all) names.set(x.name, (names.get(x.name) ?? 0) + 1);
    project.textContent = "";
    if (cwd && !all.some((x) => x.cwd === cwd)) project.append(option(cwd, cwd));
    for (const x of all) project.append(option(x.cwd, names.get(x.name) > 1 ? x.cwd : x.name)); // two of one name: by the whole path
    project.append(el("option", { value: NONE, text: "an empty folder" }), el("option", { value: OTHER, text: "another folder" }));
    project.value = cwd ?? all[0]?.cwd ?? NONE;
  }

  /** What shows for the way the folder is chosen now. */
  function where() {
    project.hidden = kind === "project";
    about.textContent = kind === "project" ? "Which folder is the work in?" : "What do you want to do in ";
    mark.textContent = kind === "project" ? "" : "?";
    pathRow.hidden = !typed();
    if (!typed()) showBrowser(false);
    whereSay.textContent = noFolder() ? "An empty scratch folder is made for it." : "";
  }

  function showBrowser(on) {
    browser.hidden = !on;
    browse.setAttribute("aria-expanded", on ? "true" : "false");
    browse.textContent = on ? "Hide the folders" : "Look through the folders";
  }

  /** Shows a folder in the browser. `walked`: the person went there (a click), so it may be the folder chosen; opening the browser is not. */
  async function go(to, walked = false) {
    const mine = ++seq;
    const typed = typedPath;
    browserSay.textContent = "Reading the folder.";
    const r = await actions.dirs(to, { hidden: hiddenBox.checked });
    if (mine !== seq) return;
    if (!r.ok) return void (browserSay.textContent = r.error);
    at = r;
    if (typed === typedPath) {
      // Never over what was typed meanwhile; and chosen, so that typing a path replaces it.
      path.value = r.path;
      if (document.activeElement === path) path.select?.();
    }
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
    runsPart.hidden = !conns;
    runsJoin.textContent = conns ? "," : ".";
    if (!conns) {
      // The session then takes the one in use, whichever it is, and says so.
      connection = null;
      return void (runsSay.textContent = r.error);
    }
    runs.textContent = "";
    for (const c of conns) runs.append(el("option", { value: c.name, text: displayName(c.name) }));
    runs.append(el("option", { value: MORE, text: "another connection" }));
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
    near();
  }

  async function chooseConnection(name, problem = null) {
    const mine = ++connSeq;
    const c = conns.find((x) => x.name === name);
    connection = c?.name ?? null;
    runs.value = connection ?? "";
    runs.title = displayName(c?.words ?? "");
    runsSay.textContent = displayName(problem ?? c?.problem ?? (c && !c.builtIn ? c.words : null) ?? ""); // what it is and what it bills, unless it is the login
    near();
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
    if (!ownModel) model.append(el("option", { value: "", text: "the usual model" }));
    for (const m of models) model.append(el("option", { value: m.id, text: modelName(m.id, models) ?? m.id }));
    model.append(el("option", { value: OTHER_MODEL, text: "another model" }));
    model.value = keepModel === OTHER_MODEL || models.some((m) => m.id === keepModel) ? keepModel : ownModel ? "default" : "";
    mode.textContent = "";
    if (!ownMode) mode.append(el("option", { value: "", text: "asks as usual" }));
    for (const m of modes) mode.append(el("option", { value: m, text: modeLabel(m) }));
    mode.value = modes.includes(keepMode) ? keepMode : ownMode ? "default" : "";
    fillEffort();
  }

  function fillEffort() {
    modelPart.hidden = model.value !== OTHER_MODEL;
    const efforts = (caps()?.models ?? []).find((m) => m.id === model.value)?.efforts ?? [];
    const keep = effort.value;
    effort.textContent = "";
    effort.append(el("option", { value: "", text: "its usual effort" }));
    for (const e of efforts) effort.append(el("option", { value: e, text: effortLabel(e) }));
    effort.value = efforts.includes(keep) ? keep : "";
    effort.disabled = !efforts.length;
    effort.title = efforts.length ? "" : "This model has no other efforts to choose from.";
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
  path.addEventListener("input", () => {
    typedPath++;
    wantCommands(COMMANDS_DELAY_MS);
  });
  model.addEventListener("change", () => {
    fillEffort();
    near();
    if (!modelPart.hidden) modelId.focus({ preventScroll: true });
  });
  // Enter in the box for the model's id goes on to the message; it never starts the session.
  modelId.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" || e.isComposing) return;
    e.preventDefault();
    text.focus();
  });
  runs.addEventListener("change", () => {
    if (runs.value !== MORE) return chooseConnection(runs.value);
    runs.value = connection ?? "";
    actions.openConnections?.();
  });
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
  // The box grows with what is typed, up from the line.
  const grow = () => {
    if (typeof text.style?.setProperty !== "function" || typeof text.scrollHeight !== "number") return;
    node.style.setProperty("--box-h", "0px");
    node.style.setProperty("--box-h", `${text.scrollHeight}px`);
  };
  text.addEventListener("input", grow);
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    submit();
  });

  async function submit() {
    if (busy) return;
    say("");
    let cwd = folderNow();
    if (!noFolder() && !cwd) {
      say("Choose a folder first.");
      return void path.focus();
    }
    const otherModel = model.value === OTHER_MODEL;
    if (otherModel && !modelId.value.trim()) {
      say("Type the model's id, or choose a model from the list.");
      return void modelId.focus();
    }
    busy = true;
    send.disabled = true;
    send.textContent = "Beginning"; // Claude Code can take some seconds to start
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
      send.textContent = "Begin";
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
      node.hidden = false; // first, so that what is put in it can be measured
      say("");
      path.value = "";
      if (kind === "session") fillProjects(cwd);
      showBrowser(false);
      where();
      connCaps = null;
      fillOptions();
      wantConnections();
      commandsFor = null; // a window that was open before asks again: its list may have changed, and the built-in one shows meanwhile
      wantCommands();
      grow();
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
      runs.focus();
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
    focus: () => text.focus(),
    /** The first message, as far as it is written: over a reload it is put back, and stands there when the window is opened again. */
    written: () => text.value,
    restore(first) {
      if (typeof first === "string" && !text.value) text.value = first;
    },
  };
}
