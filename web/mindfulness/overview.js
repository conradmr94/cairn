// Mindfulness: the overview. Recent projects as covers, the rest as cards under "Earlier", the box that finds one, and the welcome while
// there is no project yet. A project says in one line where it stands. Going into one is arrive.js's; the pages that open over the
// overview are pages.js's; the note about the project just left lies on it, and is leave.js's. Its look is overview.css.
import { el, put } from "../kit/dom.js";
import { setTextIfChanged, displayName } from "../kit/composer.js";
import { projects } from "../kit/portfolio.js";
import { targetOf, hrefOf, projectWords, shortWords, matches, isAside, gather, rootOf, NEAR, SHOWN } from "./words.js";
import { drawArt } from "./art.js";
import { createWelcome } from "./welcome.js";

/** What a project is known by on the page: its folder, or "" for sessions that say none. */
export const keyOf = (p) => p.cwd ?? "";

/** @param {import("./view.js").Page} page */
export function createOverview(page) {
  const $ = (id) => document.getElementById(id);
  const more = $("more-projects");
  const asideToggle = $("aside-projects");
  const ovStatus = $("ov-status");
  const { actions, nodes } = page;

  let allProjects = [];
  let dataFrom = [null, null];
  let ovSig = null;
  let showAll = false;
  let showAside = false; // scratch and temporary folders are set aside until asked for
  let activeKey = null; // the project the arrow keys are on (the only one in the Tab order)
  const narrow = globalThis.matchMedia?.("(max-width: 40rem)");
  narrow?.addEventListener?.("change", () => renderOverview(true));

  // ---- the welcome, while there is no project (welcome.js) ---------------------------------------------------------------------------

  const welcome = createWelcome(document, {
    begin: () => page.pages.beginNew("project"),
    connect: (button) => page.pages.openConnections(false, button),
  });
  nodes.projects.parentNode.insertBefore(welcome.node, nodes.projects);
  let readySeq = 0;
  let readyState = null;
  /** Whether a session could start at all: asked while the welcome shows, so what has to be done first is said before anything is tried. */
  async function askReady() {
    const mine = ++readySeq;
    const r = await actions.ready();
    if (mine !== readySeq) return;
    readyState = r.ok ? r.state : null;
    // Nobody is signed in, but a connection that would do is saved and only not chosen: that is said too.
    const saved = readyState === "signed_out" || readyState === "refused" ? await actions.connections() : null;
    if (mine !== readySeq) return;
    welcome.ready(r, saved?.ok ? (saved.connections.find((c) => !c.inUse && !c.builtIn && !c.problem)?.name ?? null) : null);
  }
  function showWelcome(on) {
    if (on === welcome.isShown) return;
    const held = document.activeElement;
    welcome.node.hidden = !on;
    // With no project there is nothing to find, and one way to begin: the welcome's own.
    for (const n of [nodes.filter.closest(".find"), nodes.newSession.closest(".ov-new")]) if (n) n.hidden = on;
    if (!on) {
      if (welcome.node.contains(held)) nodes.newSession.focus();
      return;
    }
    if (held === nodes.filter || held === nodes.newSession) welcome.focus();
    askReady();
  }

  // ---- wiring -------------------------------------------------------------------------------------------------------

  $("startform").addEventListener("submit", (e) => {
    e.preventDefault();
    page.arrive.picking();
    Promise.resolve(actions.start($("cwd").value)).then(page.arrive.pickDone);
  });
  /** What is in the box that finds a project has changed: the list, from its start. */
  function search() {
    showAll = false;
    renderOverview(true);
  }
  nodes.filter.addEventListener("input", search);
  more.addEventListener("click", () => {
    showAll = true;
    renderOverview(true);
    // The first project that was behind "Show all" has the cursor, so the list goes on from where it was.
    nodes.projects.querySelectorAll("li.project")[SHOWN]?.querySelector("a.go")?.focus();
  });
  asideToggle.addEventListener("click", () => {
    showAside = !showAside;
    renderOverview(true);
  });

  // ---- the projects ---------------------------------------------------------------------------------------------------

  function renderOverview(force) {
    const { meta } = page;
    const left = page.leave.last;
    const q = nodes.filter.value;
    const minute = Math.floor(Date.now() / 60_000);
    const sig = [meta.sessions, meta.past, meta.pastLoading && meta.past === null, meta.pastError, q, showAll, showAside, left, minute];
    if (!force && ovSig && sig.every((v, i) => v === ovSig[i])) return;
    ovSig = sig;
    if (dataFrom[0] !== meta.sessions || dataFrom[1] !== meta.past) {
      dataFrom = [meta.sessions, meta.past];
      allProjects = gather(projects({ live: meta.sessions ?? [], past: meta.past ?? [] }));
    }
    const { project } = page.pages;
    if (project.isOpen) project.update(allProjects.find((p) => keyOf(p) === project.key) ?? null, Date.now());
    const liveById = new Map((meta.sessions ?? []).map((s) => [s.id, s]));
    // Most recently active first, as the kit orders them; a project waiting on you comes before the rest (it is the one that needs
    // you). A project whose sessions say no folder is listed too, last, as the kit orders it.
    const waits = (p) => p.sessions.some((r) => r.live && !r.ended && r.phaseKind === "waiting");
    const ordered = [...allProjects.filter(waits), ...allProjects.filter((p) => !waits(p))];
    // Scratch and temporary folders are set aside, unless a session is open in one (it may need you), one is being looked for by
    // typing, or they were asked for.
    const open = (p) => p.sessions.some((r) => r.live && !r.ended);
    const aside = ordered.filter((p) => isAside(p.cwd) && !open(p));
    const hide = !q.trim() && !showAside ? new Set(aside) : null;
    const found = ordered.filter((p) => !hide?.has(p) && matches(p, q));
    asideToggle.hidden = Boolean(q.trim()) || !aside.length;
    asideToggle.textContent = showAside ? "Hide scratch and temporary folders" : `Show ${aside.length} scratch and temporary ${aside.length === 1 ? "folder" : "folders"}`;
    asideToggle.setAttribute("aria-pressed", showAside ? "true" : "false");
    const shown = q.trim() || showAll ? found : found.slice(0, SHOWN);
    const near = narrow?.matches ? Math.min(NEAR, 2) : NEAR;

    const at = document.activeElement;
    const held = nodes.projects.contains(at) ? [at.closest("li.project")?.dataset.key, at.classList.contains("newhere") ? "newhere" : "go"] : null;
    nodes.projects.textContent = "";
    const now = Date.now();
    // A folder's path is said only where two projects share a name.
    const names = new Map();
    for (const p of allProjects) names.set(p.name, (names.get(p.name) ?? 0) + 1);
    const covers = shown.slice(0, near);
    const rest = shown.slice(near);
    if (covers.length) nodes.projects.append(put(el("ol", { class: "covers", "aria-label": "Recent projects" }), ...covers.map((p) => projectItem(p, "cover", liveById, now, names.get(p.name) > 1))));
    if (rest.length) {
      nodes.projects.append(el("h2", { class: "earlier-head", id: "earlier-head", text: "Earlier" }));
      nodes.projects.append(put(el("ol", { class: "cards", "aria-labelledby": "earlier-head" }), ...rest.map((p) => projectItem(p, "card", liveById, now, names.get(p.name) > 1))));
    }
    if (!shown.some((p) => keyOf(p) === activeKey)) activeKey = shown[0] ? keyOf(shown[0]) : null;
    setActive(activeKey);
    if (held) {
      const li = [...nodes.projects.querySelectorAll("li.project")].find((x) => x.dataset.key === held[0]);
      (li?.querySelector(held[1] === "newhere" ? "button.newhere" : "a.go") ?? li?.querySelector("a.go"))?.focus();
    }

    const hidden = found.length - shown.length;
    more.hidden = hidden <= 0;
    more.textContent = hidden > 0 ? `Show all ${found.length} projects` : "";
    const words = [];
    if (meta.sessions === null && meta.past === null && !meta.pastError) words.push("Reading your sessions.");
    else if (meta.pastLoading && meta.past === null) words.push("Reading your past sessions.");
    if (meta.pastError) words.push(meta.pastError);
    if (q.trim() && !found.length) words.push("No project matches. Clear the box to see them all.");
    // Both lists have been read and there is nothing to show: a newcomer, or someone whose only sessions are in scratch folders.
    showWelcome(!q.trim() && !found.length && meta.sessions !== null && meta.past !== null && !meta.pastError);
    setTextIfChanged(ovStatus, words.join(" "));
  }

  function projectItem(p, kind, liveById, now, twin) {
    const li = el("li", { class: `project ${kind}` });
    if (p.cwd !== null) li.dataset.cwd = p.cwd;
    li.dataset.key = keyOf(p);
    const w = projectWords(p, liveById, now);
    li.dataset.kind = w.kind;
    const target = targetOf(p);
    const href = target ? hrefOf(target) : null;
    const name = displayName(p.name);
    const frame = el("span", { class: "art", "aria-hidden": "true" });
    const art = drawArt(document, p.cwd);
    if (art) frame.append(art);
    // One short line to see ("4 minutes ago", "Waiting on you"); the whole sentence to hear, and in the tooltip.
    const sw = shortWords(p, liveById, now, { cover: kind === "cover" });
    const seen = el("span", { class: "state", "aria-hidden": "true", text: sw.short });
    seen.dataset.kind = sw.kind;
    const about = el("span", { class: "about", title: sw.full }, seen, el("span", { class: "sr", text: sw.full }));
    const go = el("a", { class: "go", href: href ?? "#", tabIndex: -1 }, frame, put(el("span", { class: "words" }), el("span", { class: "name", text: name, title: name }), about));
    go.addEventListener("click", (e) => {
      if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      if (!href) return;
      // A project with several sessions opens on the list of them; with one, or when a session there waits on you, straight in.
      if (p.sessions.length > 1 && w.kind !== "waiting") return page.pages.openProject(p);
      page.arrive.swell(frame, p.cwd);
      page.arrive.goIn(href, p.cwd, w.kind === "waiting");
    });
    go.addEventListener("focus", () => setActive(keyOf(p)));
    const path = twin ? el("p", { class: "path", text: displayName(p.cwd ?? "") }) : null;
    let newBtn = null;
    if (p.cwd !== null) {
      // A folder that is recorded can take a new session; one that is not cannot (there is nowhere to start it).
      newBtn = el("button", { type: "button", class: "newhere pill quiet", tabIndex: -1, text: "New session" });
      newBtn.setAttribute("aria-label", `New session in ${name}`);
      newBtn.title = `Start a new session in ${displayName(p.cwd)}`;
      newBtn.addEventListener("click", () => page.pages.openFresh(p.cwd));
    }
    return put(li, go, newBtn, path);
  }

  /** Only the active project is in the Tab order: Tab goes from it to its New session, and past the rest. */
  function setActive(key) {
    for (const li of nodes.projects.querySelectorAll("li.project")) {
      const on = li.dataset.key === key;
      li.classList.toggle("active", on);
      for (const n of li.querySelectorAll("a.go, button")) n.tabIndex = on ? 0 : -1;
    }
    activeKey = key;
  }

  /** The cursor on a project, by its key. False when it is not on the page. */
  function focusOn(key) {
    const li = key !== null ? [...nodes.projects.querySelectorAll("li.project")].find((x) => x.dataset.key === key) : null;
    const link = li?.querySelector("a.go");
    if (!link) return false;
    setActive(key);
    link.focus();
    return true;
  }

  /** Coming out: the project just left has the cursor, so Enter goes back; else the box that finds a project. */
  function overviewFocus() {
    renderOverview(true);
    const left = page.leave.last;
    if (focusOn(left ? (rootOf(left.cwd ?? null) ?? "") : null)) return;
    if (welcome.isShown) welcome.focus();
    else nodes.filter.focus();
  }

  return {
    /** With every render, whichever screen is shown (nothing is done when nothing it says has changed, unless `force`). */
    render: renderOverview,
    focus: overviewFocus,
    focusOn,
    search,
    /** The welcome: isShown, focus(). */
    welcome,
    askReady,
    /** The person is back in this window, perhaps from signing in in a terminal: what was missing is asked for again. */
    returned() {
      if (welcome.isShown && !nodes.ovCol.hidden && readyState !== "ready") askReady();
    },
    /** Every project, as last read: { cwd, name, sessions }. */
    get all() {
      return allProjects;
    },
    /** The project of this key (keyOf), or undefined. */
    find: (key) => allProjects.find((p) => keyOf(p) === key),
  };
}
