// Mindfulness: the theme's own keys, before the kit's (web/kit/keys.js asks these first; main.js lists them all). They only choose which
// part of the page is asked: what a key then does is that part's own file. y and n are never here: answering is the kit's.
import { plainKey, chord } from "./common.js";

/** @param {import("./view.js").Page} page */
export function createKeys(page) {
  const { nodes, sn, session, overview, pages, leave, glow, panels, controls } = page;

  /** Keys on the overview (while it is shown), and those of a project's screen. True when the key was the theme's. */
  function listKey(e, inField) {
    const t = e.target;
    if (document.body.dataset.screen === "session") {
      if (inField || !plainKey(e) || e.shiftKey || e.repeat) return false;
      if (e.key === "o" && glow.isOn) {
        glow.goTo();
        return true;
      }
      const panel = panels.forKey(e.key);
      if (panel) {
        panels.toggle(panel);
        return true;
      }
      if (e.key === "c") {
        panels.close(false);
        if (controls.isOpen) controls.close(true);
        else controls.open(true);
        return true;
      }
      return false;
    }
    // A page over the overview (a project's sessions, the new-session window) has its own controls: the list's keys rest.
    if (pages.isOpen) return false;
    if (!plainKey(e)) return false;
    const links = () => [...nodes.projects.querySelectorAll("a.go")];
    const onLink = t instanceof HTMLElement && t.classList.contains("go") && nodes.projects.contains(t);
    const at = links().indexOf(t);
    const go = (node) => {
      node?.focus();
      return true;
    };
    if (t === nodes.filter) {
      if ((e.key === "ArrowDown" || e.key === "Enter") && !e.repeat && links().length) return go(links()[0]);
      if (e.key === "Escape" && nodes.filter.value) {
        nodes.filter.value = "";
        overview.search();
        return true;
      }
      return false;
    }
    if (inField) return false;
    if (e.key === "/") return go(nodes.filter);
    if (e.key === "ArrowDown" || (e.key === "ArrowRight" && onLink)) return go(onLink ? links()[Math.min(at + 1, links().length - 1)] : links()[0]);
    if (!onLink) return false;
    if (e.key === "ArrowUp" || e.key === "ArrowLeft") return go(at <= 0 ? nodes.filter : links()[at - 1]);
    if (e.key === "Home") return go(links()[0]);
    if (e.key === "End") return go(links().at(-1));
    if (e.key === "Enter") {
      if (!e.repeat) t.click();
      return true;
    }
    // Any other character typed on the list finds a project: it goes into the box.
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
    if (!(t instanceof HTMLElement)) return false;
    if (nodes.tray.contains(t)) {
      controls.close(true);
      return true;
    }
    if (nodes.side.contains(t)) {
      panels.close(true);
      return true;
    }
    if (nodes.orbZone.contains(t) || nodes.orbPanel.contains(t)) {
      glow.escape(t);
      return true;
    }
    // The note about the project just left goes first, wherever the cursor is on its page; the next Esc is the page's.
    if (nodes.overview.contains(t) && leave.isShown && !pages.escapeFirst) {
      leave.putAway();
      return true;
    }
    if (nodes.overview.contains(t) && pages.isOpen) {
      pages.escape();
      return true;
    }
    return nodes.overview.contains(t);
  }

  /** Ctrl+Shift+S, from anywhere, the message box too: out to the overview, or back in. */
  function sidebarKey(e) {
    if (!chord(e, "S")) return false;
    leave.toggleOut();
    return true;
  }

  /** t reaches the status, which is in the tasks panel. (a is that panel's own key.) */
  function screenKey(e, inField) {
    const wants = !inField && plainKey(e) && !e.shiftKey && !e.repeat && e.key === "t" && !sn.status.hidden;
    // The status is in the tasks panel: it opens first, so the kit's key finds its part shown.
    const opened = wants && panels.opened !== "tasks" && panels.open("tasks", false);
    const taken = session.screenKey(e, inField);
    if (opened && !taken) panels.close(false);
    return taken;
  }

  return { listKey, sidebarEscape, sidebarKey, screenKey };
}
