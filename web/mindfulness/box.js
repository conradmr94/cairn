// Mindfulness: the message box. The box itself, what it sends and what it offers are the kit's; here it grows with what is typed in it, and
// each session keeps its own draft. Its look is box.css.
import { setProp, dropProp } from "./common.js";

const BOX_MAX_REM = 11; // the message box grows with what is typed, to this height, then scrolls

/** @param {import("./view.js").Page} page */
export function createBox(page) {
  const { sn } = page;

  // The message box is one element for every session. What is typed in it belongs to the session it was typed in: going to
  // another session puts this draft aside and brings back that one's, in the same moment the store changes session, so Enter can
  // never send one session's words to another. A past or watched session has no box (null): nothing is put there.
  const drafts = new Map();
  let draftFor = null;
  function keepDrafts(nextMeta) {
    const which = nextMeta?.reading ? null : (nextMeta?.handle ?? null);
    if (which === draftFor) return;
    const box = sn.prompt;
    if (draftFor !== null) {
      if (box.value) drafts.set(draftFor, box.value);
      else drafts.delete(draftFor);
    }
    box.value = which === null ? "" : drafts.get(which) ?? "";
    draftFor = which;
    sizeBox();
  }

  let boxFilled = false;
  function sizeBox() {
    const box = sn.prompt;
    if (typeof box.scrollHeight !== "number" || !box.style?.setProperty) return;
    setProp(box, "--box-h", "0px");
    const rem = parseFloat(globalThis.getComputedStyle?.(document.documentElement)?.fontSize ?? "16") || 16;
    const want = Math.min(box.scrollHeight, BOX_MAX_REM * rem);
    if (want > 0) setProp(box, "--box-h", `${want}px`);
    else dropProp(box, "--box-h");
    boxFilled = Boolean(box.value);
  }
  // The message box grows with what is typed (a pill of one line, up to a few), then scrolls.
  sn.prompt.addEventListener("input", () => sizeBox());

  return {
    /** Before the page takes a new state: the draft goes with its session. */
    keepDrafts,
    /** Measures the box again (a change of text size changes how tall a line is). */
    size: sizeBox,
    /** After each render: once its words were sent, the box goes back to one line. */
    drawn() {
      if (boxFilled && !sn.prompt.value) sizeBox();
    },
    /** The cursor back to the work: the message box when it takes text, else the conversation. */
    focusWork() {
      (sn.prompt.disabled || page.meta?.reading ? sn.log : sn.prompt).focus();
    },
  };
}
