// Mindfulness: the panels beside the conversation (changes, files, terminal, tasks), one word or one key away. The words stand under the line at all
// times; where there is no room for them (a phone) they stand first in More.
// A panel is a place for one of the kit's parts; what the part does is the kit's. One is open at a time. Opening one sends
// nothing to the session; the changes are read from git when asked for. In a wide window a panel lies beside the work and its
// width can be dragged (grip.js); in a narrow one it lies over the conversation, never over the foot. Its look is panels.css.
import { setTextIfChanged } from "../kit/composer.js";
import { createFilesPart } from "../kit/files.js";
import { createTerminalPart } from "../kit/terminal.js";
import { wireGrip } from "./grip.js";
import { pageStorage, projectName } from "./common.js";

/** Each panel's title, its key, and whether a past session (which is only read) has it too. */
const PANELS = {
  changes: { title: "Changes", key: "d", past: true },
  files: { title: "Files", key: "f", past: true },
  terminal: { title: "Terminal", key: "x", past: false },
  tasks: { title: "Tasks and context", key: "a", past: false },
};
const NARROW = "(max-width: 44rem)";

/** @param {import("./view.js").Page} page */
export function createPanels(page) {
  const $ = (id) => document.getElementById(id);
  const { actions, sn } = page;
  const { side, tray } = page.nodes;
  const sideTitle = $("side-title");
  const sideTasksNone = $("side-tasks-none");
  const tasksCount = $("panel-tasks-count");

  const terminalPart = createTerminalPart(document, { run: (c) => actions.shellRun(c), stop: () => actions.shellStop(), load: () => actions.shellLoad() });
  $("side-terminal").append(terminalPart.node);
  const filesPart = createFilesPart(document, { tree: (p) => actions.tree(p), file: (p) => actions.file(p) });
  $("side-files").append(filesPart.node);
  // What acts on a whole panel stands beside Close: reading it again, for the two that are read from the folder; Stop, for a command that runs.
  const again = { changes: sn.changesRefresh, files: $("files-refresh"), terminal: $("terminal-stop") };
  for (const b of Object.values(again)) $("side-close").parentNode.insertBefore(b, $("side-close"));
  const panelBtn = (name) => $(`panel-${name}`);
  const panelBody = (name) => $(`side-${name}`);
  // One set of buttons, in one of two places: under the line, or first in More.
  const buttons = $("panel-buttons");
  const narrow = globalThis.matchMedia?.(NARROW);
  const under = buttons.parentNode;
  const putButtons = () => (narrow?.matches ? $("tray-panels").append(buttons) : under.insertBefore(buttons, under.children[0] ?? null));
  if (narrow?.matches) putButtons();
  narrow?.addEventListener?.("change", putButtons);
  let sideOpen = null;
  let sideFrom = null; // where the cursor was, so closing puts it back
  const panelOffered = (name) => Boolean(PANELS[name] && panelBtn(name) && !panelBtn(name).hidden);

  function openSide(name, focusIn = true) {
    if (!panelOffered(name)) return false;
    if (sideOpen === name) return true;
    if (sideOpen) shutPanel(sideOpen);
    else {
      // Where the cursor was, unless that is in the sheet of controls, which closes now: then the panel's own button.
      const at = document.activeElement;
      sideFrom = at instanceof HTMLElement && at !== document.body && !side.contains(at) && !tray.contains(at) ? at : null;
    }
    page.controls.close(false);
    sideOpen = name;
    side.hidden = false;
    side.dataset.panel = name;
    for (const [n, b] of Object.entries(again)) b.hidden = n !== name;
    for (const n of Object.keys(PANELS)) {
      if (panelBody(n)) panelBody(n).hidden = n !== name;
      panelBtn(n)?.setAttribute("aria-expanded", String(n === name));
    }
    setTextIfChanged(sideTitle, PANELS[name].title);
    if (name === "changes" && sn.changes.hidden) sn.changesOpen.click();
    if (name === "tasks") {
      sn.agents.open = true;
      sn.status.open = true;
    }
    syncSide();
    page.answer.place(); // in a narrow window a request that waits stands aside for it
    page.lightChanged(); // the column is narrower: the light stands at its edge
    if (focusIn) sideTitle.focus();
    // The terminal takes the cursor to its own line: that is where you type.
    if (name === "terminal") terminalPart.open();
    // The files are read when the panel opens; the part would take the cursor to its own title, which is not shown here.
    if (name === "files") filesPart.open().then(() => sideOpen === "files" && focusIn && side.contains(document.activeElement) && document.activeElement?.id === "files-title" && sideTitle.focus());
    return true;
  }
  /** What a panel's part needs when its panel goes away. */
  function shutPanel(name) {
    if (name === "changes" && !sn.changes.hidden) sn.changesClose.click();
    if (name === "files") filesPart.close();
    if (name === "terminal") terminalPart.close();
  }
  function closeSide(back) {
    if (!sideOpen) return;
    const had = side.contains(document.activeElement);
    const name = sideOpen;
    sideOpen = null;
    shutPanel(name);
    side.hidden = true;
    delete side.dataset.panel;
    for (const n of Object.keys(PANELS)) panelBtn(n)?.setAttribute("aria-expanded", "false");
    const to = sideFrom && sideFrom.isConnected && !sideFrom.hidden ? sideFrom : narrow?.matches ? $("tray-toggle") : panelBtn(name);
    sideFrom = null;
    page.answer.place();
    page.lightChanged();
    // The cursor never falls to the page: from there Esc would be the kit's, and could stop a turn.
    if (!had) return;
    if (back || document.body.dataset.screen === "session") (to && !to.hidden ? to : sn.log).focus();
  }
  function syncSide() {
    const { state, meta } = page;
    const reading = Boolean(meta?.reading);
    for (const [name, p] of Object.entries(PANELS)) {
      const b = panelBtn(name);
      if (b) b.hidden = reading && !p.past;
    }
    const live = Boolean(meta?.handle);
    const out = live ? (state?.agents ?? []).filter((a) => a.status === "running").length + (state?.background ?? []).filter((b) => b.running === true).length : 0;
    setTextIfChanged(tasksCount, out ? String(out) : "");
    sideTasksNone.hidden = out > 0 || (state?.agents ?? []).length > 0 || (state?.background ?? []).length > 0;
    // A run that is going shows by the word Terminal, whichever panel is open; the part draws what the store holds.
    terminalPart.session(meta?.handle ?? ""); // its own history of commands per session, and a run the session kept
    terminalPart.update(meta?.shell ?? null);
    terminalPart.place(projectName(state?.cwd ?? null));
    setTextIfChanged($("panel-terminal-on"), meta?.shell?.running ? "running" : "");
    if (sideOpen && !panelOffered(sideOpen)) return closeSide(false);
    // The kit closed the changes itself (another session came): its panel goes with it.
    if (sideOpen === "changes" && sn.changes.hidden) closeSide(false);
    if (sideOpen === "tasks" && !sn.agents.open) sn.agents.open = true;
    if (sideOpen === "tasks" && !sn.status.open) sn.status.open = true;
  }
  const toggle = (name) => (sideOpen === name ? closeSide(true) : openSide(name));
  for (const name of Object.keys(PANELS)) panelBtn(name)?.addEventListener("click", () => toggle(name));
  $("side-close").addEventListener("click", () => closeSide(true));
  if ($("side-grip")) wireGrip(pageStorage(), { session: page.nodes.sessionScreen, side, grip: $("side-grip") });

  return {
    /** Opens a panel by its name (`focusIn`: with the cursor in it). False when this session does not offer it. */
    open: openSide,
    /** Closes the one that is open. `back`: the cursor, if it was in there, goes back to where it was. */
    close: closeSide,
    toggle,
    /** With every render inside a project: which panels this session offers, the count of tasks out, and the line a panel says when it is empty. */
    sync: syncSide,
    /** The name of the panel this key opens, when this session offers it; else null. */
    forKey(key) {
      const name = Object.keys(PANELS).find((n) => PANELS[n].key === key);
      return name && panelOffered(name) ? name : null;
    },
    /** The name of the panel that is open, or null. */
    get opened() {
      return sideOpen;
    },
  };
}
