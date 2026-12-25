// Mindfulness: the message box. The box itself, what it sends and what it offers are the kit's; here it grows with what is typed in it, and
// each session keeps its own draft. Its look is box.css.
import { setProp, dropProp } from "./common.js";

const BOX_MAX_REM = 15; // the message box grows with what is typed, up from the line, to this height; then it scrolls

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

  const ids = new Map(); // session shown here -> its own id, which it keeps when Undivided is started again

  let boxFilled = false;
  let sizedFor = 0;
  function sizeBox(again = false) {
    const box = sn.prompt;
    if (typeof box.scrollHeight !== "number" || !box.style?.setProperty) return;
    // Longer, and it still fits: nothing is measured again, so a key costs nothing however long the conversation is.
    const longer = !again && sizedFor > 0 && box.value.length > sizedFor;
    sizedFor = box.value.length;
    if (longer && box.scrollHeight <= box.clientHeight) return void (boxFilled = true);
    setProp(box, "--box-h", "0px");
    const rem = parseFloat(globalThis.getComputedStyle?.(document.documentElement)?.fontSize ?? "16") || 16;
    const want = Math.min(box.scrollHeight, BOX_MAX_REM * rem);
    if (want > 0) setProp(box, "--box-h", `${want}px`);
    else dropProp(box, "--box-h");
    boxFilled = Boolean(box.value);
  }
  sn.prompt.addEventListener("input", () => sizeBox());

  return {
    /** The drafts that are only on this page: [{ which, sessionId, text }]. */
    written() {
      const all = new Map(drafts);
      if (draftFor !== null && sn.prompt.value) all.set(draftFor, sn.prompt.value);
      else all.delete(draftFor);
      return [...all].map(([which, text]) => ({ which, sessionId: ids.get(which) ?? null, text }));
    },
    /** Those that were kept before the page was read again. */
    restore(list) {
      for (const d of Array.isArray(list) ? list : []) {
        if (typeof d?.which !== "string" || typeof d.text !== "string") continue;
        drafts.set(d.which, d.text);
        if (typeof d.sessionId === "string") ids.set(d.which, d.sessionId);
      }
    },
    /** The own id of a session that does not run here any more, when this page has known it. */
    idOf: (which) => ids.get(which) ?? null,
    /** A session has come under a new id (it was resumed): its draft comes with it. */
    settle(which, sessionId) {
      if (!which || !sessionId || ids.get(which) === sessionId) return;
      ids.set(which, sessionId);
      const before = [...drafts.keys()].find((k) => k !== which && ids.get(k) === sessionId);
      if (before === undefined || sn.prompt.value) return;
      sn.prompt.value = drafts.get(before);
      drafts.delete(before);
      sizeBox(true);
    },
    /** Before the page takes a new state: the draft goes with its session. */
    keepDrafts,
    /** Measures the box again (a change of text size changes how tall a line is). */
    size: () => sizeBox(true),
    /** After each render: once its words were sent, the box goes back to one line; and words put back in it by the kit have their room. */
    drawn() {
      if (sn.prompt.value.length !== sizedFor || (boxFilled && !sn.prompt.value)) sizeBox(true);
    },
    /** The cursor back to the work: the message box when it takes text, else the conversation. */
    focusWork() {
      (sn.prompt.disabled || page.meta?.reading ? sn.log : sn.prompt).focus();
    },
  };
}
