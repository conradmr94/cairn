// The kit's (web/kit/), shared by every theme.
// The message box's parts on the page: the picker for `/` commands and `@` files, the attached images, and the note
// next to the box. What each key does and what each picker says are composer.js's decisions (tested without a page);
// this only draws them and moves the text. It never sends a message, answers a request or stops a turn: it hands
// "send" back to its caller, and everything else stays inside the box.
//
// Everything is built with createElement and textContent.
import { oneLine } from "./format.js";
import {
  chipWords, createAttachments, createLookup, closedPicker, pickerUpdate, pickerDismiss, moveIndex, commandChoices, commandList,
  insertPick, pickerWords, boxKeyAction, pastedImages, displayName, setTextIfChanged, fileChoices, rowsSignature, removeLabel,
  attachLabel, splitDropped, folderWhy, mergeRefused, isImageFile, dropWords, insertAtCursor, MAX_DROP_BYTES, sizeWords,
} from "./composer.js";

function el(tag, props = {}, ...kids) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") node.className = v;
    else if (k === "text") node.textContent = v;
    else if (k in node) node[k] = v;
    else node.setAttribute(k, v);
  }
  for (const kid of kids.flat()) if (kid) node.append(kid);
  return node;
}

/** The bytes of a file as base64 (no `data:` prefix), in pieces so a large image does not overflow the call stack. */
async function fileBase64(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

/** What a drop holds: each file, and whether it is really a folder (only the drop's items can say). */
function droppedEntries(dt) {
  const items = Array.from(dt?.items ?? []).filter((i) => i.kind === "file");
  if (items.length) {
    return items.map((item) => ({ file: item.getAsFile(), isDirectory: Boolean(item.webkitGetAsEntry?.()?.isDirectory) })).filter((e) => e.file);
  }
  return Array.from(dt?.files ?? []).map((file) => ({ file, isDirectory: false }));
}

/**
 * @param {{ nodes: { prompt: HTMLTextAreaElement, form: HTMLElement, picker: HTMLElement, pickerWords: HTMLElement, pickerList: HTMLElement,
 *           attachments: HTMLElement, attach: HTMLButtonElement, attachInput: HTMLInputElement, problem: HTMLElement },
 *          actions: { files: (query: string) => Promise<{ ok: boolean, files?: string[], truncated?: boolean, error?: string }>, loadCommands: () => void },
 *          meta: () => object | null }} deps
 */
export function createComposer({ nodes, actions, meta }) {
  const attachments = createAttachments();
  let pick = closedPicker;
  let enabled = true;
  const noFiles = { query: null, files: [], truncated: false, error: null };
  let files = noFiles; // the last answer from the files route, and the query it was for
  let askedFor = null; // the file query last asked for
  let commandsFor = null; // the session whose commands were asked for
  let drawnRows = null; // the signature of the picker rows on the page: they are rebuilt only when the rows change

  const lookup = createLookup({
    run: (q) => actions.files(q),
    onResult: (query, r) => {
      files = r.ok ? { query, files: r.files, truncated: r.truncated, error: null } : { query, files: [], truncated: false, error: r.error };
      renderPicker();
    },
  });

  // ---- the picker ---------------------------------------------------------------------------------------------

  /** What the open picker offers, or null when none is showing. `pickable` is what Enter and Tab may take. */
  function model() {
    const t = pick.trigger;
    if (!t) return null;
    if (t.kind === "command") {
      const list = commandChoices(commandList(meta()), t.query);
      return { kind: "command", t, items: list.map((c) => ({ value: c.insert, main: c.label, note: c.description })), pickable: list.length, loading: false, error: null, truncated: false };
    }
    const fresh = files.query === t.query; // an answer for an older query is shown, dimmed, but cannot be picked
    const items = fileChoices(files.files).map((c) => ({ value: c.value, main: c.label, note: c.note }));
    return { kind: "file", t, items, pickable: fresh && !files.error ? items.length : 0, loading: !fresh, error: fresh ? files.error : null, truncated: fresh && files.truncated, stale: !fresh };
  }

  function setAttr(node, name, value) {
    if (node.getAttribute(name) !== value) node.setAttribute(name, value);
  }

  function renderPicker() {
    const m = model();
    nodes.picker.hidden = !m;
    if (!m) {
      if (drawnRows !== null) nodes.pickerList.textContent = "";
      drawnRows = null;
      setTextIfChanged(nodes.pickerWords, "");
      nodes.prompt.removeAttribute("aria-activedescendant");
      return;
    }
    const index = Math.min(pick.index, Math.max(m.pickable - 1, 0));
    // The words are written only when they are different, so a screen reader hears each thing once.
    setTextIfChanged(nodes.pickerWords, pickerWords({ kind: m.kind, count: m.pickable, loading: m.loading, error: m.error, truncated: m.truncated, query: m.t.query }));
    setAttr(nodes.pickerList, "aria-label", m.kind === "command" ? "Commands" : "Files");
    nodes.pickerList.classList.toggle("stale", Boolean(m.stale));
    // The rows are rebuilt only when they are different rows; moving the choice only changes which one is marked.
    const signature = rowsSignature(m.items.map((i) => ({ value: i.value, label: i.main, note: i.note })));
    if (signature !== drawnRows) {
      drawnRows = signature;
      const frag = document.createDocumentFragment();
      m.items.forEach((item, i) => {
        const li = el("li", { id: `pick-${i}`, role: "option", class: "pick" }, el("span", { class: "pick-main", text: item.main }), item.note ? el("span", { class: "pick-note", text: oneLine(item.note, 160) }) : null);
        li.addEventListener("mousedown", (e) => e.preventDefault()); // the box keeps the focus
        li.addEventListener("click", () => pickAt(i)); // pickAt looks at what is pickable now
        frag.append(li);
      });
      nodes.pickerList.textContent = "";
      nodes.pickerList.append(frag);
    }
    Array.from(nodes.pickerList.children).forEach((li, i) => {
      const on = m.pickable > 0 && i === index;
      li.classList.toggle("active", on);
      setAttr(li, "aria-selected", String(on));
    });
    if (m.pickable > 0) {
      setAttr(nodes.prompt, "aria-activedescendant", `pick-${index}`);
      document.getElementById(`pick-${index}`)?.scrollIntoView({ block: "nearest" });
    } else nodes.prompt.removeAttribute("aria-activedescendant");
  }

  /** The text or the cursor changed: which picker, if any, and ask for what it needs. */
  function refresh(options) {
    pick = pickerUpdate(pick, nodes.prompt.value, nodes.prompt.selectionStart, options);
    const t = pick.trigger;
    if (t?.kind === "file") {
      if (askedFor !== t.query) {
        askedFor = t.query;
        lookup.ask(t.query);
      }
    } else if (askedFor !== null) {
      lookup.cancel();
      askedFor = null;
      files = noFiles;
    }
    if (t?.kind === "command") {
      const handle = meta()?.handle ?? null;
      if (handle && commandsFor !== handle) {
        commandsFor = handle;
        actions.loadCommands(); // the session's own list, a project's commands included; until it arrives the adapter's is used
      }
    }
    renderPicker();
  }

  function closePicker() {
    pick = pickerDismiss(pick);
    lookup.cancel();
    askedFor = null;
    files = noFiles;
    renderPicker();
  }

  function pickAt(i) {
    const m = model();
    if (!m || !m.pickable) return;
    const item = m.items[Math.min(Math.max(i, 0), m.items.length - 1)];
    const out = insertPick(nodes.prompt.value, m.t, item.value);
    nodes.prompt.value = out.text;
    nodes.prompt.setSelectionRange(out.cursor, out.cursor);
    nodes.prompt.focus();
    pick = closedPicker;
    lookup.cancel();
    askedFor = null;
    files = noFiles;
    clearProblem();
    renderPicker();
  }

  // Typing opens a picker that Esc closed; only moving the cursor leaves it closed.
  nodes.prompt.addEventListener("input", () => {
    clearProblem();
    refresh({ typed: true });
  });
  nodes.prompt.addEventListener("click", () => refresh());
  nodes.prompt.addEventListener("keyup", () => refresh());
  nodes.prompt.addEventListener("blur", () => {
    // Leaving the box ends the picker (a click on a choice does not leave it: its mousedown is cancelled).
    pick = closedPicker;
    lookup.cancel();
    askedFor = null;
    files = noFiles;
    renderPicker();
  });

  // ---- the note next to the box -------------------------------------------------------------------------------

  function showProblem(text) {
    nodes.problem.textContent = text;
    nodes.problem.hidden = !text;
  }
  function clearProblem() {
    if (!nodes.problem.hidden) showProblem("");
  }

  // ---- images -------------------------------------------------------------------------------------------------

  /**
   * Takes each file: an image goes with the next message; any other file is named in the message by a path Claude Code can
   * read (the server finds it in the session's folder, or keeps a copy). `before` are reasons already known (a folder in
   * the drop), said first.
   */
  function addFiles(list, before = []) {
    if (!enabled) return;
    const all = Array.from(list);
    const others = typeof actions.drop === "function" ? all.filter((f) => !isImageFile(f)) : [];
    const candidates = all.filter((f) => !others.includes(f)).map((f) => ({ name: f.name || "pasted image", mediaType: f.type, bytes: f.size, file: f }));
    if (!candidates.length && !others.length && !before.length) return;
    const { refused } = attachments.add(candidates);
    renderChips();
    const said = [...before, ...refused.map((r) => r.why)];
    showProblem(said.join(" "));
    if (others.length) placeFiles(others, said);
  }

  /** The files that are not images, one after another: each one's path goes into the box where the cursor is. */
  async function placeFiles(list, said) {
    for (const file of list) {
      const name = `"${oneLine(displayName(file.name) || "this file", 60)}"`;
      let why = null;
      if (!(file.size > 0)) why = `${name} is empty.`;
      else if (file.size > MAX_DROP_BYTES) why = `${name} is ${sizeWords(file.size)}; a dropped file can be at most ${sizeWords(MAX_DROP_BYTES)}. Type its path instead.`;
      else {
        try {
          const r = await actions.drop(file.name, await fileBase64(file));
          if (r?.ok && typeof r.path === "string") {
            const next = insertAtCursor(nodes.prompt.value, nodes.prompt.selectionStart ?? nodes.prompt.value.length, dropWords(r.path, r.original === true));
            nodes.prompt.value = next.text;
            nodes.prompt.setSelectionRange(next.cursor, next.cursor);
            nodes.prompt.dispatchEvent(new Event("input", { bubbles: true })); // the box grows, as it does for typing
          } else why = `${name} could not be taken: ${r?.error ?? "Undivided did not answer"}.`;
        } catch (e) {
          why = `Could not read ${name}: ${e?.message ?? e}.`;
        }
      }
      if (why) {
        said.push(why);
        showProblem(said.join(" "));
      }
    }
    nodes.prompt.focus();
  }

  function renderChips() {
    const list = attachments.list();
    nodes.attachments.hidden = list.length === 0;
    nodes.attachments.textContent = "";
    list.forEach((a, index) => {
      const li = el("li", { class: "chip" });
      li.dataset.id = a.id;
      const remove = el("button", { type: "button", class: "chip-remove", text: "Remove", "aria-label": removeLabel(a, index, list.length) });
      remove.addEventListener("click", () => {
        attachments.remove(a.id);
        renderChips();
        clearProblem();
        nodes.prompt.focus(); // back to the message box, where the typing is
      });
      li.append(el("span", { class: "chip-name", text: oneLine(displayName(a.name), 40) }), el("span", { class: "chip-words", text: ` (${chipWords(a)})` }), remove);
      nodes.attachments.append(li);
    });
    nodes.attach.textContent = attachLabel(list.length);
    nodes.attach.setAttribute("aria-label", nodes.attach.textContent); // a theme may draw another word on it
  }

  nodes.attach.addEventListener("click", () => {
    if (enabled) nodes.attachInput.click();
  });
  nodes.attachInput.addEventListener("change", () => {
    addFiles(nodes.attachInput.files);
    nodes.attachInput.value = ""; // the same file can be chosen again
    nodes.prompt.focus(); // the chooser is closed: back to the message box
  });
  nodes.attachInput.addEventListener("cancel", () => nodes.prompt.focus());

  nodes.prompt.addEventListener("paste", (e) => {
    const images = pastedImages(Array.from(e.clipboardData?.files ?? []), Array.from(e.clipboardData?.types ?? []));
    if (!images.length) return; // text pastes as it always did
    e.preventDefault();
    addFiles(images);
  });

  // A file dropped anywhere on the page is taken while the message box is on screen and open; at any other time it is
  // ignored rather than opened by the browser, which would leave the page. While a file is held over the page the form
  // says so (`dropping`), for the theme to show. A page may hold two of these (a session's box, and a new session's): each
  // answers only while its own form is on screen.
  const hasFiles = (e) => Array.from(e.dataTransfer?.types ?? []).includes("Files");
  const onScreen = () => (typeof nodes.form.checkVisibility === "function" ? nodes.form.checkVisibility({ visibilityProperty: true }) : true);
  const over = (on) => nodes.form.classList.toggle("dropping", on);
  document.addEventListener("dragover", (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    const takes = enabled && onScreen();
    if (e.dataTransfer) e.dataTransfer.dropEffect = takes ? "copy" : "none";
    over(takes);
  });
  document.addEventListener("dragleave", (e) => {
    if (!e.relatedTarget) over(false); // the file left the window
  });
  document.addEventListener("drop", (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    over(false);
    if (!enabled || !onScreen()) return;
    const { files, folders } = splitDropped(droppedEntries(e.dataTransfer));
    addFiles(files, folders.map(folderWhy));
  });

  renderChips();

  let imagesOf = null; // the session the attached images are for
  const kept = new Map(); // session -> what is attached in it, while another one is shown

  return {
    /** A key in the message box: "send" (the caller sends), true (the composer took it), or false (the browser's own). */
    keydown(e) {
      const m = model();
      const act = boxKeyAction(e, { visible: Boolean(m), count: m?.pickable ?? 0, loading: Boolean(m?.loading) });
      switch (act) {
        case "send":
          return "send";
        case "pick":
          pickAt(pick.index);
          return true;
        case "next":
        case "prev":
          pick = { ...pick, index: moveIndex(pick.index, m.pickable, act) };
          renderPicker();
          return true;
        case "close":
          closePicker();
          return true;
        case "hold":
          return true;
        default:
          return false;
      }
    },
    pickerVisible: () => model() !== null,
    /** The list the `/` picker draws from changed (a folder's commands came, `meta()` now says them): draw an open one again. */
    redraw: renderPicker,
    closePicker,
    attachedCount: () => attachments.list().length,
    /** The attached images as the store takes them, with the ids to hand back to `sent`. Throws in words if a file cannot be read. */
    async takeImages() {
      const list = attachments.list();
      const images = [];
      for (const a of list) {
        try {
          images.push({ mediaType: a.mediaType, base64: await fileBase64(a.file) });
        } catch (e) {
          throw new Error(`Could not read "${oneLine(a.name, 60)}": ${e?.message ?? e}. Remove it and attach it again.`);
        }
      }
      return { images, ids: list.map((a) => a.id) };
    },
    /** The prompt was accepted: the images that went with it are done with. */
    sent(ids) {
      // Only the images: the box may already hold the start of the next message, and its picker is not ours to close.
      for (const id of ids) attachments.remove(id);
      for (const [which, list] of kept) kept.set(which, list.filter((a) => !ids.includes(a.id))); // or you have gone to another session meanwhile
      renderChips();
      clearProblem();
    },
    /** The box was emptied by a send: no picker, and nothing dismissed, for whatever is typed next. */
    emptied() {
      pick = closedPicker;
      lookup.cancel();
      askedFor = null;
      files = noFiles;
      renderPicker();
    },
    /** The words of a message that was not sent come back into the box. */
    restore(refused) {
      // In front of whatever was typed since: neither is dropped.
      const merged = mergeRefused(refused, nodes.prompt.value, nodes.prompt.selectionStart ?? 0);
      nodes.prompt.value = merged.text;
      nodes.prompt.setSelectionRange(merged.cursor, merged.cursor);
      refresh();
    },
    showProblem,
    clearProblem,
    /** Another session has the box, or none has (null): what was attached stays with the one it was attached in, and is there again when you come back. */
    moveTo(which) {
      if (which === imagesOf) return;
      const list = attachments.clear();
      if (imagesOf !== null && list.length) kept.set(imagesOf, list);
      imagesOf = which;
      attachments.put(kept.get(which) ?? []);
      kept.delete(which);
      if (list.length || attachments.list().length) renderChips();
    },
    /** A different session: nothing carries over from this one. `images: false`: but for the images, which moveTo keeps. */
    reset({ images = true } = {}) {
      if (images) attachments.clear();
      renderChips();
      pick = closedPicker;
      lookup.cancel();
      askedFor = null;
      commandsFor = null;
      files = noFiles;
      showProblem("");
      renderPicker();
    },
    setEnabled(on) {
      enabled = on;
      nodes.attach.disabled = !on;
      if (!on) {
        pick = closedPicker;
        renderPicker();
      }
    },
  };
}
