// Mindfulness's text size, width and density: three settings, each a few choices, the same everywhere on the page. Text size sets data-size
// on the root, which sets the root's font size: the whole page is measured in rem, so the type and the parts change together.
// Width sets data-width: how wide the work is, in a session and on the page of projects. Density sets data-density: how large
// replies are and how much air is between turns (style.css). Each is
// kept in localStorage and set again before the first paint by face-early.js. Choosing one moves no focus and answers nothing.
import { el } from "../kit/dom.js";

export const SETTINGS = Object.freeze([
  Object.freeze({
    name: "size", legend: "Text size", key: "cairn.mindfulness.size", fallback: "medium",
    choices: Object.freeze([{ id: "small", label: "Small" }, { id: "medium", label: "Medium" }, { id: "large", label: "Large" }, { id: "larger", label: "Larger" }]),
  }),
  Object.freeze({
    name: "width", legend: "Width", key: "cairn.mindfulness.width", fallback: "medium",
    choices: Object.freeze([{ id: "narrow", label: "Narrow" }, { id: "medium", label: "Medium" }, { id: "wide", label: "Wide" }, { id: "full", label: "Full" }]),
  }),
  Object.freeze({
    name: "density", legend: "Density", key: "cairn.mindfulness.density", fallback: "comfortable",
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
  for (const r of document.querySelectorAll(`input.set-${setting.name}`)) r.checked = r.value === choice;
  return choice;
}

let groups = 0;

/**
 * The control: a fieldset of radios under the setting's name.
 * @param {Document} document
 * @param {Storage | null} storage
 * @param {(typeof SETTINGS)[number]} setting
 * @param {() => void} [changed] called after a choice is applied
 */
export function settingControl(document, storage, setting, changed) {
  const name = `${setting.name}-${++groups}`;
  const current = document.documentElement.getAttribute(`data-${setting.name}`) || savedChoice(storage, setting);
  const set = el("fieldset", { class: "faces" }, el("legend", { text: setting.legend }));
  for (const c of setting.choices) {
    const input = el("input", { type: "radio", name, value: c.id, class: `set-${setting.name}` });
    input.checked = c.id === current;
    input.addEventListener("change", () => {
      if (!input.checked) return;
      setChoice(document, storage, setting, c.id);
      changed?.();
    });
    set.append(el("label", { class: "face" }, input, el("span", { text: c.label })));
  }
  return set;
}
