// Full screen: the page takes the whole screen, with nothing of the browser around it. The round buttons with the class
// `full-toggle` (one in each screen's head) turn it on and off; the browser's own way out works too.
//
// A browser in full screen keeps Esc for itself (it leaves full screen), and Esc here stops a turn. Where the browser lets a
// page ask for the key (the Keyboard Lock API), Esc stays the page's while it is full screen: a short press does what it
// always did, and holding it leaves full screen.
const GROW = "M4 8V4h4M16 8V4h-4M4 12v4h4M16 12v4h-4";
const SHRINK = "M8 4v4H4M12 4v4h4M8 16v-4H4M12 16v-4h4";

/** @param {Document} document */
export function fullScreen(document) {
  const root = document.documentElement;
  const buttons = [...document.querySelectorAll("button.full-toggle")];
  if (!document.fullscreenEnabled || typeof root.requestFullscreen !== "function") return; // the buttons stay hidden
  const on = () => Boolean(document.fullscreenElement);

  function draw() {
    const full = on();
    for (const b of buttons) {
      b.hidden = false;
      b.setAttribute("aria-pressed", String(full));
      b.setAttribute("aria-label", full ? "Leave full screen" : "Full screen");
      b.title = full ? "Leave full screen" : "Full screen";
      b.querySelector("path")?.setAttribute("d", full ? SHRINK : GROW);
    }
  }

  async function toggle() {
    try {
      if (on()) await document.exitFullscreen();
      else {
        await root.requestFullscreen({ navigationUI: "hide" });
        await globalThis.navigator?.keyboard?.lock?.(["Escape"]).catch(() => {});
      }
    } catch {
      // refused (the browser wants a click, or does not allow it here): nothing changes
    }
  }

  for (const b of buttons) b.addEventListener("click", toggle);
  document.addEventListener("fullscreenchange", () => {
    if (!on()) globalThis.navigator?.keyboard?.unlock?.();
    draw();
  });
  draw();
}
