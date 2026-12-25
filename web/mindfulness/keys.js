// Mindfulness: the theme's own keys, before the kit's (web/kit/keys.js asks these first; main.js lists them all). They only choose which part of the page is
// asked: what a key then does is that part's own file. y and n are never here: answering is the kit's.
import { plainKey, chord, ctrlSign } from "./common.js";

/** @param {import("./view.js").Page} page */
export function createKeys(page) {
  const { nodes, sn, session, overview, pages, leave, elsewhere, panels, controls, moments, wait, again, settings } = page;
  const inProject = () => document.body.dataset.screen === "session";

  /** A key in a project, outside a box. */
  const PROJECT = {
    o: () => elsewhere.isOn && (elsewhere.goTo(), true),
    w: () => wait.open(),
    b: () => again.open(),
    c() {
      panels.close(false);
      if (controls.isOpen) controls.close(true);
      else controls.open(true);
      return true;
    },
  };

  /** Keys on the overview (while it is shown), and those of a project's screen. True when the key was the theme's. */
  function listKey(e, inField) {
    const t = e.target;
    if (moments.kind) {
      // To the request that waits: the moment gives way, and the kit's own key goes on from here.
      if (ctrlSign(e, ".")) moments.close(!inProject());
      return moments.key(e, inField);
    }
    if (inProject()) {
      if (ctrlSign(e, ",")) return wait.open(); // from the message box too
      // Ctrl+. goes to the request here, which is the kit's; with none here, to the session elsewhere that waits.
      if (ctrlSign(e, ".") && sn.request.hidden && elsewhere.isOn) {
        elsewhere.goTo();
        return true;
      }
      if (inField || !plainKey(e) || e.shiftKey || e.repeat) return false;
      const panel = panels.forKey(e.key);
      if (panel) {
        panels.toggle(panel);
        return true;
      }
      return Object.hasOwn(PROJECT, e.key) ? PROJECT[e.key]() : false;
    }
    // A page in place of the overview (a project's sessions, a new session, the settings) has its own controls: the list's keys rest.
    if (pages.isOpen || settings.isOpen || !plainKey(e)) return false;
    const links = () => [...nodes.projects.querySelectorAll("a.go")];
    const onLink = t instanceof HTMLElement && t.classList.contains("go") && nodes.projects.contains(t);
    const at = links().indexOf(t);
    const go = (node) => {
      node?.focus();
      return true;
    };
    if (t === nodes.filter) {
      if (e.key === "ArrowDown" && !e.repeat && links().length) return go(links()[0]);
      if (e.key === "Enter") return e.repeat || overview.enter();
      if (e.key === "Escape" && nodes.filter.value) {
        nodes.filter.value = "";
        overview.search();
        return true;
      }
      return false;
    }
    if (inField) return false;
    if (e.key === "/") return go(nodes.filter);
    if (e.key === "ArrowDown") return go(onLink ? links()[Math.min(at + 1, links().length - 1)] : links()[0]);
    // With the cursor on nothing (the page was pressed beside a word) typing still finds a project, and Enter does what it does in the box.
    const loose = t === document.body && !nodes.filter.hidden;
    if (loose && e.key === "Enter") return e.repeat || overview.enter();
    if (!onLink && !loose) return false;
    if (e.key === "ArrowUp") return go(at <= 0 ? nodes.filter : links()[at - 1]);
    if (e.key === "Home") return go(links()[0]);
    if (e.key === "End") return go(links().at(-1));
    if (e.key === "Enter") {
      if (!e.repeat) t.click();
      return true;
    }
    // Any other character typed finds a project: it goes into the box.
    if (e.key.length === 1 && e.key !== " ") {
      nodes.filter.focus();
      nodes.filter.value += e.key;
      overview.search();
      return true;
    }
    return false;
  }

  /** Esc in the theme's own places: closes what is open there, and never stops the turn from there. */
  function sidebarEscape(e) {
    const t = e.target;
    if (moments.kind) {
      if (!e.repeat) moments.escape();
      return true;
    }
    if (!(t instanceof HTMLElement)) return false;
    // With the cursor on nothing, what is open is what Esc is about.
    if (inProject() && t === document.body && (controls.isOpen || panels.opened)) {
      if (controls.isOpen) controls.close(true);
      else panels.close(true);
      page.box.focusWork();
      return true;
    }
    if (nodes.tray.contains(t)) {
      controls.close(true);
      return true;
    }
    if (nodes.side.contains(t)) {
      panels.close(true);
      return true;
    }
    if (nodes.elsewhereZone.contains(t) || nodes.elsewhereNote.contains(t)) {
      elsewhere.escape(t);
      return true;
    }
    // The cursor may be on nothing (the page was pressed beside a word): Esc is still the way back.
    const out = nodes.overview.contains(t) || (t === document.body && !inProject());
    if (out && (pages.isOpen || settings.isOpen)) {
      if (pages.isOpen) pages.escape();
      else settings.close(true);
      return true;
    }
    return out;
  }

  /** Ctrl+Shift+S, from anywhere, the message box too: straight out to the overview, or back in. */
  function sidebarKey(e) {
    if (!chord(e, "S")) return false;
    leave.toggleOut();
    return true;
  }

  /** t is the kit's key for the status. Here that stands open in the tasks panel, with no line of its own to fold it by: t opens and closes the panel,
      as a does. With the cursor on a request it is nobody's, as in the kit. */
  function screenKey(e, inField) {
    const wants = !inField && plainKey(e) && !e.shiftKey && !e.repeat && e.key === "t" && !sn.status.hidden && !sn.request.contains(document.activeElement);
    if (!wants) return session.screenKey(e, inField);
    if (panels.opened !== "tasks") return panels.open("tasks");
    panels.close(true);
    return true;
  }

  /** A letter pressed in a project, outside a box, is held until it is clear that it is alone (the kit's rule). In a moment, and on the overview, the
      letters have their own places. */
  function letter(e, inField, act) {
    return !moments.kind && inProject() && session.letter(e, inField, () => !moments.kind && inProject() && act());
  }

  return { listKey, sidebarEscape, sidebarKey, screenKey, letter };
}
