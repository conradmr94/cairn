// Mindfulness: the glow at the right edge, for a request waiting in another session (M3, R2, R6), and its note. Only a blocking stop elsewhere
// (a request or a question) lights it; never a session finishing or making progress (R2). It never takes the cursor: appearing and
// opening move no focus. The stylesheet (glow.css) fades it in over two seconds and lets it breathe slowly, in the colour of the project
// that waits.
import { el } from "../kit/dom.js";
import { setTextIfChanged } from "../kit/composer.js";
import { waitingElsewhere } from "../kit/portfolio.js";
import { hueOf } from "./art.js";
import { orbWords, waitingEntry, rootOf } from "./words.js";
import { setProp } from "./common.js";

/** @param {import("./view.js").Page} page */
export function createGlow(page) {
  const $ = (id) => document.getElementById(id);
  const orb = $("orb");
  const orbLabel = $("orb-label");
  const orbSay = $("orb-say");
  const orbList = $("orb-list");
  const orbLater = $("orb-later");
  const { orbZone, orbPanel } = page.nodes;

  orb.addEventListener("click", () => (orbPanel.hidden ? openPanel() : closePanel(false)));
  orbLater.addEventListener("click", () => closePanel(true));

  let orbSig = "";
  function renderOrb(inSession) {
    const { meta } = page;
    const waiting = inSession ? waitingElsewhere(meta, meta.handle ?? null) : [];
    const on = waiting.length > 0;
    const { say, label } = orbWords(waiting);
    if (on) orb.setAttribute("data-on", "");
    else orb.removeAttribute("data-on");
    if (on) setProp(orbZone, "--glow", hueOf(rootOf(waiting[0].cwd)));
    orb.tabIndex = on ? 0 : -1;
    orb.setAttribute("aria-hidden", on ? "false" : "true");
    setTextIfChanged(orbLabel, label);
    if (label) orb.setAttribute("aria-label", label);
    else orb.removeAttribute("aria-label");
    setTextIfChanged(orbSay, say);
    const sig = JSON.stringify(waiting.map((x) => [x.id, x.cwd, x.title, x.waitingFor ?? x.words]));
    if (sig !== orbSig) {
      orbSig = sig;
      const at = document.activeElement;
      const heldId = orbList.contains(at) ? at.dataset.id : null;
      orbList.textContent = "";
      for (const x of waiting) {
        const words = waitingEntry(x);
        const go = el("button", { type: "button", class: "orb-go pill go", text: "Go to it" });
        go.dataset.id = x.id;
        go.setAttribute("aria-label", `Go to it: ${words.project}, ${words.session}`);
        go.addEventListener("click", () => {
          closePanel(false);
          page.arrive.goIn(`/?s=${encodeURIComponent(x.id)}`, x.cwd, true);
        });
        orbList.append(el("li", {},
          el("p", { class: "orb-where" }, el("strong", { text: words.project }), " ", el("span", { text: words.session })),
          el("p", { class: "orb-what", text: words.what }),
          go));
      }
      if (heldId) [...orbList.querySelectorAll("button.orb-go")].find((b) => b.dataset.id === heldId)?.focus();
    }
    if (!on && !orbPanel.hidden) closePanel(false);
    // The glow was the focus and it has gone dark: the cursor goes back to the work, not to nothing.
    if (!on && (document.activeElement === orb || orbPanel.contains(document.activeElement))) page.box.focusWork();
  }

  function openPanel() {
    if (!orb.hasAttribute("data-on")) return;
    orbPanel.hidden = false;
    orb.setAttribute("aria-expanded", "true");
  }
  function closePanel(back) {
    const had = orbPanel.contains(document.activeElement);
    orbPanel.hidden = true;
    orb.setAttribute("aria-expanded", "false");
    if (back && (had || document.activeElement === orbLater)) orb.focus();
  }

  return {
    /** With every render, inside a project or not (on the overview it is dark: the covers say who waits). */
    render: renderOrb,
    get isOn() {
      return orb.hasAttribute("data-on");
    },
    /** The glow's key: to the glow, its note open. The user asked; nothing else moves. */
    goTo() {
      openPanel();
      orb.focus();
    },
    /** Esc on `t`, in the glow or its note. */
    escape(t) {
      closePanel(true);
      if (t === orb) orb.focus();
    },
  };
}
