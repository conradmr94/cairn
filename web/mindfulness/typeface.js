// Mindfulness's typeface setting: three choices, the same everywhere on the page. "Reading" (Lexend, made to be easy to read) is the
// default; "System" is the system's own face; "Dyslexia" is OpenDyslexic. The choice sets data-face on the root, which picks one
// custom property for the whole theme's text (--face, in style.css); code stays monospace in every choice. It is kept in
// localStorage and set again before the first paint by face-early.js. Choosing one moves no focus and answers nothing.
import { el } from "../kit/dom.js";

export const FACES = Object.freeze([
  { id: "reading", label: "Reading", note: "Lexend, made to be easy to read" },
  { id: "system", label: "System", note: "your system's own face" },
  { id: "dyslexia", label: "Dyslexia", note: "OpenDyslexic" },
]);
export const DEFAULT_FACE = "reading";
export const FACE_KEY = "cairn.mindfulness.typeface";

const known = (id) => FACES.some((f) => f.id === id);

/** The face kept from last time, or the default. */
export function savedFace(storage) {
  try {
    const v = storage?.getItem(FACE_KEY);
    return known(v) ? v : DEFAULT_FACE;
  } catch {
    return DEFAULT_FACE;
  }
}

/** Sets the face on the page and keeps it. An unknown id is the default. */
export function setFace(document, storage, id) {
  const face = known(id) ? id : DEFAULT_FACE;
  document.documentElement.setAttribute("data-face", face);
  try {
    storage?.setItem(FACE_KEY, face);
  } catch {
    // Storage refused: the face holds for this page only.
  }
  for (const r of document.querySelectorAll("input.face-choice")) r.checked = r.value === face;
  return face;
}

let groups = 0;

/**
 * The control: a fieldset of three radios, "Typeface". Every control on the page shows the same choice.
 * @param {Document} document
 * @param {Storage | null} storage
 */
export function faceControl(document, storage) {
  const name = `face-${++groups}`;
  const current = document.documentElement.getAttribute("data-face") || savedFace(storage);
  const set = el("fieldset", { class: "faces" }, el("legend", { text: "Typeface" }));
  for (const f of FACES) {
    const input = el("input", { type: "radio", name, value: f.id, class: "face-choice" });
    input.checked = f.id === current;
    input.addEventListener("change", () => {
      if (input.checked) setFace(document, storage, f.id);
    });
    const label = el("label", { class: "face", title: f.note }, input, el("span", { text: f.label }));
    label.dataset.face = f.id;
    set.append(label);
  }
  return set;
}
