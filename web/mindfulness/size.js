// Mindfulness's look: light or dark, text size, width and density. Four settings, each a few choices, the same everywhere on the page. Light is as the
// computer is set, unless it is chosen here. Text size sets data-size on the root, and every size of type is multiplied by it; the parts and the gaps
// stay. Width is how wide the work is, in a session and on every page; density is how much air there is between lines and turns. Each is an attribute
// on the root (data-light, data-size, data-width, data-density, read by style.css), kept in localStorage, and set again before the first paint by
// face-early.js. Choosing one moves no focus and answers nothing.
import { el } from "../kit/dom.js";

export const SETTINGS = Object.freeze([
  Object.freeze({
    name: "light", legend: "Light", key: "undivided.light", fallback: "auto",
    choices: Object.freeze([{ id: "auto", label: "As this computer" }, { id: "dark", label: "Dark" }, { id: "day", label: "Daylight" }]),
  }),
  Object.freeze({
    name: "size", legend: "Text size", key: "undivided.size", fallback: "medium",
    choices: Object.freeze([{ id: "small", label: "Small" }, { id: "medium", label: "Medium" }, { id: "large", label: "Large" }, { id: "larger", label: "Larger" }]),
  }),
  Object.freeze({
    name: "width", legend: "Width", key: "undivided.width", fallback: "medium",
    choices: Object.freeze([{ id: "narrow", label: "Narrow" }, { id: "medium", label: "Medium" }, { id: "wide", label: "Wide" }, { id: "full", label: "Full" }]),
  }),
  Object.freeze({
    name: "density", legend: "Density", key: "undivided.density", fallback: "comfortable",
    choices: Object.freeze([{ id: "compact", label: "Compact" }, { id: "comfortable", label: "Comfortable" }, { id: "spacious", label: "Spacious" }]),
  }),
]);

const known = (setting, id) => setting.choices.some((c) => c.id === id);

/** The choice kept from last time, or the setting's default. */
export function savedChoice(storage, setting) {
  try {
    const v = storage?.getItem(setting.key);
    return known(setting, v) ? v : setting.fallback;
  } catch {
    return setting.fallback;
  }
}

/** Sets the choice on the page and keeps it. An unknown id is the default. Every control of the setting shows it. */
export function setChoice(document, storage, setting, id) {
  const choice = known(setting, id) ? id : setting.fallback;
  document.documentElement.setAttribute(`data-${setting.name}`, choice);
  try {
    storage?.setItem(setting.key, choice);
  } catch {
    // Storage refused: the choice holds for this page only.
  }
  for (const s of document.querySelectorAll(`select.set-${setting.name}`)) s.value = choice;
  return choice;
}

/** A row of the settings: what it is, and what it is set to. */
export const settingRow = (label, ...control) => el("div", { class: "setrow" }, el("span", { class: "setname", text: label }), el("span", { class: "setvalue" }, ...control));

/** A choice as a real select: `choices` are { id, label }. */
export function choiceOf(label, choices, value, changed, cls = "") {
  const select = el("select", { class: cls }, ...choices.map((c) => el("option", { value: c.id, text: c.label })));
  select.setAttribute("aria-label", label);
  select.value = value;
  select.addEventListener("change", () => changed(select.value));
  return select;
}

/**
 * One setting as a row.
 * @param {Document} document
 * @param {Storage | null} storage
 * @param {(typeof SETTINGS)[number]} setting
 * @param {() => void} [changed] called after a choice is applied
 */
export function settingControl(document, storage, setting, changed) {
  const current = document.documentElement.getAttribute(`data-${setting.name}`) || savedChoice(storage, setting);
  return settingRow(setting.legend, choiceOf(setting.legend, setting.choices, current, (id) => {
    setChoice(document, storage, setting, id);
    changed?.();
  }, `set-${setting.name}`));
}
