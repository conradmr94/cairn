// Mindfulness: the settings, a page of plain rows: what each thing is, and what it is set to. They stand over the line in place of the list of projects;
// the look is also in More, inside a project. Each choice is its own file's (typeface.js, size.js, bell.js, leave.js, again.js); this puts them in their
// places. The picture that could be chosen for a project in earlier versions has no row any more; what was saved for it is left as it is. Its look is
// settings.css.
import { el } from "../kit/dom.js";
import { faceControl } from "./typeface.js";
import { SETTINGS, choiceOf, settingControl, settingRow } from "./size.js";
import { PAUSES } from "./leave.js";
import { AGAIN } from "./again.js";
import { displayName } from "../kit/composer.js";
import { createBelow } from "./below.js";
import { pageStorage } from "./common.js";

/** @param {import("./view.js").Page} page */
export function createSettings(page) {
  const $ = (id) => document.getElementById(id);
  const sheet = $("ov-foot");
  const menu = $("ov-menu");
  const storage = pageStorage();
  // The width of the text or the light of the page has changed: the light is drawn again where it now stands, and the message box is measured again.
  const looked = () => requestAnimationFrame(() => {
    page.box.size();
    page.lightChanged();
  });
  const look = () => [...SETTINGS.filter((s) => s.name === "light"), null, ...SETTINGS.filter((s) => s.name !== "light")].map((s) => (s ? settingControl(document, storage, s, looked) : faceControl(document, storage, looked)));

  const connections = el("button", { id: "open-connections", type: "button", title: "Your Claude login, an API key, or a gateway: choose one, or add one" });
  /** What new sessions run on, by its name; before that is known, or when it cannot be, the name of the page that says it. */
  function runsOn(name = null) {
    connections.textContent = name ? displayName(name) : "Connections";
    connections.setAttribute("aria-label", name ? `What new sessions run on: ${displayName(name)}. Opens the connections` : "Connections: what new sessions run on");
  }
  let asked = 0;
  async function askRunsOn() {
    const mine = ++asked;
    const r = await page.actions.connections?.();
    if (mine === asked) runsOn(r?.ok ? r.inUse : null);
  }
  runsOn();
  connections.addEventListener("click", () => page.pages.openConnections());
  const rows = el("div", { class: "settings" },
    ...look(),
    settingRow("When a session needs you", page.bell.control()),
    settingRow("When you leave a project", choiceOf("When you leave a project", [{ id: "pause", label: "Pause for a line" }, { id: "through", label: "Go straight through" }], PAUSES.read(), PAUSES.keep)),
    settingRow("After ten minutes away", choiceOf("After ten minutes away", [{ id: "on", label: "Begin again" }, { id: "off", label: "Show the work as it is" }], AGAIN.read(), AGAIN.keep)),
    settingRow("Connection for new sessions", connections),
    settingRow("Keys", $("ov-keys")),
    settingRow("This window", $("full-ov")));
  sheet.append(rows);
  const below = createBelow(sheet, () => menu.focus());
  below.node.classList.add("on-line");
  $("filter").parentNode.append(below.node);
  $("tray-face").append(...look());

  function close(back) {
    if (sheet.hidden) return;
    sheet.hidden = true;
    asked++;
    below.check();
    menu.setAttribute("aria-expanded", "false");
    menu.textContent = "Settings";
    menu.title = "";
    page.lit();
    if (back) menu.focus();
  }
  function open() {
    sheet.hidden = false;
    sheet.scrollTop = 0;
    menu.setAttribute("aria-expanded", "true");
    menu.textContent = "Back";
    menu.title = "Back to the projects (Esc)";
    askRunsOn();
    page.lit();
    below.check();
    sheet.querySelector("select")?.focus();
  }
  menu.addEventListener("click", () => (sheet.hidden ? open() : close(false)));
  for (const n of [sheet, menu]) n.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || sheet.hidden) return;
    e.stopPropagation();
    close(true);
  });

  return {
    /** The button that opens them: where the cursor goes back to from what was opened there. */
    button: menu,
    /** Closes them. `back`: the cursor goes to their button. */
    close,
    get isOpen() {
      return !sheet.hidden;
    },
  };
}
