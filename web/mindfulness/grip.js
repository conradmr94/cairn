// Mindfulness: the width of the panel beside the conversation. A handle on the panel's left edge is dragged, or moved with the arrow
// keys; the width is kept in localStorage. It moves no focus and sends nothing. In a narrow window the panel lies over the
// conversation and has no handle (the stylesheet hides it).

/** Where the chosen width is kept. */
export const SIDE_KEY = "cairn.mindfulness.side";
/** The narrowest the panel goes, in CSS pixels, and how far one press of an arrow key moves it. */
export const SIDE_MIN = 320;
export const SIDE_STEP = 32;
/** The most of the session's width the panel takes. */
export const SIDE_SHARE = 0.72;

/** The widest the panel goes in a session `total` pixels wide. */
export const sideMax = (total) => Math.max(SIDE_MIN, Math.round(total * SIDE_SHARE));

/** A width the panel may have: whole pixels, between the narrowest and the widest. Null for what is not a number. */
export function clampSide(px, total) {
  if (!Number.isFinite(px) || !Number.isFinite(total)) return null;
  return Math.min(sideMax(total), Math.max(SIDE_MIN, Math.round(px)));
}

/** The width after a key on the handle, or null when the key is not one of its keys. Left widens (the handle is on the left edge). */
export function gripKey(key, px, total) {
  if (key === "ArrowLeft") return clampSide(px + SIDE_STEP, total);
  if (key === "ArrowRight") return clampSide(px - SIDE_STEP, total);
  if (key === "Home") return sideMax(total);
  if (key === "End") return SIDE_MIN;
  return null;
}

/** The width kept from last time, or null. */
export function savedSide(storage) {
  try {
    const v = Number(storage?.getItem(SIDE_KEY));
    return Number.isFinite(v) && v >= SIDE_MIN ? Math.round(v) : null;
  } catch {
    return null;
  }
}

/**
 * Wires the handle. `session` carries the width (the custom property --side-w and data-side-w, which the stylesheet reads);
 * `side` is the panel, `grip` the handle. A double click, or Delete on the handle, goes back to the width the theme gives.
 */
export function wireGrip(storage, { session, side, grip }) {
  const total = () => session.clientWidth || 0;
  const now = () => Math.round(side.getBoundingClientRect?.().width ?? 0);
  const says = (px) => {
    grip.setAttribute("aria-valuemin", String(SIDE_MIN));
    grip.setAttribute("aria-valuemax", String(sideMax(total())));
    grip.setAttribute("aria-valuenow", String(px));
    grip.setAttribute("aria-valuetext", `${px} pixels wide`);
  };
  const set = (px, keep) => {
    const w = clampSide(px, total() || px);
    if (w === null) return;
    session.style.setProperty("--side-w", `${w}px`);
    session.dataset.sideW = "set";
    says(w);
    if (keep) {
      try {
        storage?.setItem(SIDE_KEY, String(w));
      } catch {
        /* not kept: the width still holds for this page */
      }
    }
  };
  const reset = () => {
    session.style.removeProperty("--side-w");
    delete session.dataset.sideW;
    try {
      storage?.removeItem(SIDE_KEY);
    } catch {
      /* nothing was kept */
    }
    says(now());
  };

  const saved = savedSide(storage);
  if (saved !== null) set(saved, false);

  let dragging = false;
  grip.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    dragging = true;
    grip.setPointerCapture?.(event.pointerId);
    session.dataset.sizing = "true";
    event.preventDefault();
  });
  grip.addEventListener("pointermove", (event) => {
    if (!dragging) return;
    set(side.getBoundingClientRect().right - event.clientX, false);
  });
  const end = (event) => {
    if (!dragging) return;
    dragging = false;
    grip.releasePointerCapture?.(event.pointerId);
    delete session.dataset.sizing;
    set(now(), true);
  };
  grip.addEventListener("pointerup", end);
  grip.addEventListener("pointercancel", end);
  grip.addEventListener("dblclick", reset);
  grip.addEventListener("keydown", (event) => {
    if (event.key === "Delete" || event.key === "Backspace") {
      event.preventDefault();
      reset();
      return;
    }
    const w = gripKey(event.key, now(), total());
    if (w === null) return;
    event.preventDefault();
    event.stopPropagation();
    set(w, true);
  });
  return { set, reset };
}
