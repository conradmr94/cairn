// Full screen: the page takes the whole screen, with nothing of the browser around it. The words with the class
// `full-toggle` (one in the settings, one in More) turn it on and off; the browser's own way out works too.
//
// In full screen Esc is the browser's: it leaves full screen, as the browser's own notice says, and it never stops a turn
// (keys.js escapeAction). The page does not ask for the key (no Keyboard Lock): with it, a short press stopped the turn
// while the notice told people Esc would leave full screen.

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
      b.textContent = full ? "Leave full screen" : "Full screen";
    }
  }

  async function toggle() {
    try {
      if (on()) await document.exitFullscreen();
      else await root.requestFullscreen({ navigationUI: "hide" });
    } catch {
      // refused (the browser wants a click, or does not allow it here): nothing changes
    }
  }

  for (const b of buttons) b.addEventListener("click", toggle);
  document.addEventListener("fullscreenchange", draw);
  draw();
}
