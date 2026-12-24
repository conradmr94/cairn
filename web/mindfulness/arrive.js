// Mindfulness: arriving. The passage into a project is the user's own move, and changes nothing in it (M2, T12): its colour swells from the
// cover that was chosen, and the room behind the work takes that colour. This file also remembers what was chosen until it
// is there: which folder, and whether you go to answer a request, so that the cursor lands in the right place.
// Its look is arrive.css (the room, the two screens and the passage between them, the swell). The way out is leave.js.
import { el } from "../kit/dom.js";
import { hueOf, askedInkOf, grainLayer } from "./art.js";
import { rootOf } from "./words.js";
import { setProp, dropProp, stillAsked } from "./common.js";

const PICK_MS = 10_000; // a session chosen here takes the cursor to its message box when it arrives within this long

/** @param {import("./view.js").Page} page */
export function createArrive(page) {
  const body = document.body;

  // The page's grain: still, fine, over everything (its own file builds it; nothing is loaded).
  const grain = grainLayer(document);
  if (grain) document.getElementById("grain").append(grain);

  let pickedAt = null; // when a session was chosen here (performance.now()), until it arrives
  // Gone to because a request waits there (the glow's Go to it, a project that says it waits on you): the cursor lands in the
  // conversation, not the message box, so the kit's request takes it when it is drawn. Nothing is answered by arriving.
  let toRequest = false;
  let goingTo = null; // the folder of the project chosen, until its session's own state says where it is

  const picking = (forRequest = false) => {
    pickedAt = performance.now();
    toRequest = forRequest;
  };
  const pickDone = (r) => {
    if (!r?.ok) pickedAt = null;
  };

  /** The room behind the session: the project's colour, the same as its cover's, and the tint of your own words. None on the overview. */
  let roomFor;
  function room(cwd) {
    const key = cwd ?? null;
    if (key === roomFor) return;
    roomFor = key;
    if (key === null) {
      dropProp(body, "--room");
      dropProp(body, "--page-ink-asked");
    } else {
      setProp(body, "--room", hueOf(rootOf(key)));
      setProp(body, "--page-ink-asked", askedInkOf(rootOf(key))); // your own words, in a pale tint of the project's colour
    }
  }

  /** The colour of the chosen cover swells from it to fill the window as the passage begins. Not under reduce-motion. */
  function swell(from, cwd) {
    if (stillAsked() || typeof from?.getBoundingClientRect !== "function") return;
    const r = from.getBoundingClientRect();
    if (!r.width) return;
    const s = el("div", { class: "swell", "aria-hidden": "true" });
    if (typeof s.animate !== "function") return;
    setProp(s, "--x", `${r.left}px`);
    setProp(s, "--y", `${r.top}px`);
    setProp(s, "--w", `${r.width}px`);
    setProp(s, "--h", `${r.height}px`);
    setProp(s, "--room", hueOf(cwd));
    body.append(s);
    const k = (Math.hypot(globalThis.innerWidth ?? 1280, globalThis.innerHeight ?? 800) / r.width) * 2.2;
    const run = s.animate([{ transform: "scale(1)", opacity: 0.85 }, { transform: `scale(${k})`, opacity: 0 }], { duration: 1500, easing: "cubic-bezier(.22,.61,.24,1)" });
    run.onfinish = () => s.remove();
    run.oncancel = () => s.remove();
  }

  /** Into a session, by its address: the room is the project's from this moment. */
  function goIn(href, cwd, forRequest = false) {
    picking(forRequest);
    goingTo = cwd ?? null;
    room(goingTo);
    page.actions.navigate(href);
  }

  return {
    /** A session has been chosen, or one is being started; `pickDone(r)` with the answer, which forgets it when it failed. */
    picking,
    pickDone,
    goIn,
    swell,
    room,
    /** The folder being gone to, until the session there has come; `headFor(cwd)` sets it, with nothing else. */
    get goingTo() {
      return goingTo;
    },
    headFor(cwd) {
      goingTo = cwd ?? null;
    },
    /** A session has come: whether it was chosen here a moment ago, and whether for its request. Asked once, for each. */
    landed() {
      const picked = pickedAt !== null && performance.now() - pickedAt < PICK_MS;
      const said = { picked, forRequest: toRequest };
      pickedAt = null;
      toRequest = false;
      return said;
    },
  };
}
