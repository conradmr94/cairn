// Mindfulness: leaving. The way out of a project, and back in; and the note about the project just left: where it stands (R5), so it can be
// put down. The session is let go, not stopped or closed. This decides when there is a note and what it knows; left.js draws it, words.js
// (leftOff, leftWords) has its words, and its look is leave.css.
import { leftOff, leftWords, rootOf } from "./words.js";
import { createLeftNote } from "./left.js";

/** @param {import("./view.js").Page} page */
export function createLeave(page) {
  const { actions, nodes } = page;

  let left = null; // the session just left, for the way back in, for as long as the page is open; `read`: the list has been read again since
  let note = null; // the note about it (R5), until you go in somewhere or put it away: { off, cwd, href, then, fresh, went, tell }
  let backTo = null; // the project (its key) whose page coming out of a session opens, once the overview is drawn

  document.getElementById("to-overview").addEventListener("click", () => comeOut(true));

  const leftNote = createLeftNote(document, {
    back: () => note && wayBack() && page.arrive.goIn(wayBack(), note.cwd, note.kind === "waiting"),
    dismiss: () => putAway(),
  });
  nodes.projects.parentNode.insertBefore(leftNote.node, nodes.projects);
  nodes.overview.append(leftNote.say);

  /**
   * Out to the overview: the session is let go, not stopped or closed; it keeps running and its project says where it stands.
   * `toProject`: out to the session's project page rather than to all projects.
   */
  function comeOut(toProject = false) {
    if (document.body.dataset.screen !== "session") return;
    page.arrive.headFor(null);
    const cwd = page.state?.cwd ?? page.seen?.cwd ?? null;
    backTo = toProject && cwd ? rootOf(cwd) : null;
    actions.navigate("/");
  }

  /** Ctrl+Shift+S: out, or from the overview back in to the session just left (none left: nothing). */
  function toggleOut() {
    if (document.body.dataset.screen === "session") return comeOut();
    const to = wayBack();
    if (to) page.arrive.goIn(to, left.cwd);
  }

  function hasLeft(seen) {
    const out = (left = { ...seen, then: page.meta.sessions, read: false });
    const mine = (note = { off: leftOff(seen), cwd: seen.cwd, then: page.meta.sessions, fresh: false, went: false, tell: true });
    // The list on the page may be older than what you saw as you left: until it has been read again, the note says what you saw.
    (async () => {
      // A read that another one overtakes is dropped by the store, and one can fail: a few tries, then what you saw stands.
      for (let i = 0; i < 3 && !mine.fresh && mine === note; i++) mine.fresh = (await actions.readSessions?.()) === true;
    })().then(() => {
      if (mine.fresh) out.read = true;
      if (mine !== note) return;
      renderLeft();
      // Said once, when it is known what it waits for: from here on, a change is only shown.
      if (mine.tell) leftNote.tell(mine.off.name, leftNow());
      mine.tell = false;
    });
  }

  /** The address of the session just left. One closed since is its past session, to read or resume; null when nothing of it was kept. */
  function wayBack() {
    if (!left) return null;
    const { meta } = page;
    if (left.past || meta.sessions === null || (!left.read && meta.sessions === left.then) || meta.sessions.some((s) => s.id === left.which)) return left.href;
    const kept = (meta.past ?? []).find((p) => p.sessionId === left.sessionId);
    return kept ? `/?p=${encodeURIComponent(kept.sessionId)}` : null;
  }

  const leftNow = () => leftWords(note.off, { live: note.fresh ? page.meta.sessions : null, past: page.meta.past, went: note.went });

  /** The note, on whichever of its two pages is shown: its own project's, or all projects. */
  function renderLeft() {
    if (!note) return leftNote.hide();
    const { project } = page.pages;
    const there = project.isOpen ? project.key === (rootOf(note.cwd ?? null) ?? "") : true;
    if (!there) return void (leftNote.node.hidden = true);
    if (page.meta.sessions !== note.then) note.fresh = true;
    const words = leftNow();
    note.went = words.went;
    note.kind = words.kind;
    if (project.isOpen) project.top(leftNote.node);
    else if (leftNote.node.parentNode !== nodes.ovCol) nodes.ovCol.insertBefore(leftNote.node, nodes.projects);
    leftNote.show(note.off.name, words, wayBack() !== null);
  }

  /** The note goes. The cursor stays where it is, unless it was in the note. */
  function putAway() {
    const had = leftNote.node.contains(document.activeElement);
    note = null;
    leftNote.hide();
    if (!had) return;
    if (page.pages.project.isOpen) page.pages.project.focus();
    else page.overview.focus();
  }

  return {
    comeOut,
    toggleOut,
    /** The overview has come in place of a session: `seen` is that session, as last drawn (view.js). */
    hasLeft,
    /** Inside a project there is no note. */
    forget() {
      note = null;
    },
    /** With every render, and when a page over the overview opens or closes. */
    render: renderLeft,
    putAway,
    /** Whether the note is on the page now. */
    get isShown() {
      return !leftNote.node.hidden;
    },
    /** The session just left, or null. The same object until another one is left. */
    get last() {
      return left;
    },
    /** Out by Back or s: the session's own project page, the screen before it; that page's Back goes on to all projects. Once the overview is drawn. */
    openProject() {
      if (backTo === null) return;
      const p = page.overview.find(backTo);
      backTo = null;
      if (p) page.pages.openProject(p);
    },
  };
}
