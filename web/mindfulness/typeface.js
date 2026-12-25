// Mindfulness's typeface setting: three choices, the same everywhere on the page. "Reading" is the default: Lexend, made to be easy to read, with
// Literata for the one large sentence of a screen and for the lines you write yourself. "System" is the system's own face, and "Dyslexia" is
// OpenDyslexic, each for everything. The choice sets data-face on the root, which picks the custom properties for the whole theme's text (--face
// and --face-say, in style.css); code stays monospace in every choice. It is kept in
// localStorage and set again before the first paint by face-early.js. Choosing one moves no focus and answers nothing.
import { choiceOf, settingRow } from "./size.js";

export const FACES = Object.freeze([
  { id: "reading", label: "Lexend, with Literata" },
  { id: "system", label: "This computer's own" },
  { id: "dyslexia", label: "OpenDyslexic" },
]);
export const DEFAULT_FACE = "reading";
export const FACE_KEY = "undivided.typeface";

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
  for (const s of document.querySelectorAll("select.face-choice")) s.value = face;
  return face;
}

/** The setting as a row. Every one on the page shows the same choice. */
export function faceControl(document, storage, changed) {
  const current = document.documentElement.getAttribute("data-face") || savedFace(storage);
  return settingRow("Typeface", choiceOf("Typeface", FACES, current, (id) => {
    setFace(document, storage, id);
    changed?.();
  }, "face-choice"));
}
