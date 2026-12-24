// Mindfulness: the settings, behind the button by the search: the connections, the typeface, text size, width and density, and the
// overview's keys. The same choices of look are in the sheet of controls inside a project. Each choice is its own file's (typeface.js,
// size.js); this puts them in their two places and opens and closes the sheet. Its look is settings.css.
import { el, put } from "../kit/dom.js";
import { faceControl } from "./typeface.js";
import { SETTINGS, settingControl } from "./size.js";
import { pageStorage } from "./common.js";

/** @param {import("./view.js").Page} page */
export function createSettings(page) {
  const $ = (id) => document.getElementById(id);
  const ovFoot = $("ov-foot");
  const menu = $("ov-menu");

  const storage = pageStorage();
  // Changing one changes how tall a line is, so the message box is measured again.
  const sized = () => requestAnimationFrame(() => page.box.size());
  const connsButton = el("button", { id: "open-connections", type: "button", class: "pill", text: "Connections", title: "What sessions run on: your Claude login, an API key, or a gateway" });
  connsButton.addEventListener("click", () => page.pages.openConnections());
  ovFoot.append(el("p", { class: "ov-conns" }, connsButton));
  ovFoot.append(put(el("div", { class: "settings" }), faceControl(document, storage), ...SETTINGS.map((s) => settingControl(document, storage, s, sized))));
  ovFoot.append(ovFoot.querySelector(".ov-keys")); // the keys last, to the eye and to Tab
  $("tray-face").append(faceControl(document, storage));
  for (const s of SETTINGS) $(`tray-${s.name}`)?.append(settingControl(document, storage, s, sized));

  function closeMenu(back) {
    if (ovFoot.hidden) return;
    ovFoot.hidden = true;
    menu.setAttribute("aria-expanded", "false");
    if (back) menu.focus();
  }
  menu.addEventListener("click", () => {
    if (!ovFoot.hidden) return closeMenu(false);
    ovFoot.hidden = false;
    menu.setAttribute("aria-expanded", "true");
  });
  document.addEventListener("pointerdown", (e) => {
    if (ovFoot.hidden || ovFoot.contains(e.target) || menu.contains(e.target)) return;
    closeMenu(false);
  });
  for (const n of [ovFoot, menu]) n.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || ovFoot.hidden) return;
    e.stopPropagation();
    closeMenu(true);
  });

  return {
    /** The button that opens them: where the cursor goes back to from what was opened there. */
    button: menu,
    /** Closes them. `back`: the cursor goes to their button. */
    close: closeMenu,
  };
}
