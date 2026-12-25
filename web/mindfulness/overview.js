// Mindfulness: the overview. One large sentence says, in names, what needs an answer and what is at work; under it the projects, one line each, with what it
// wants of you, what it is doing and for how long, or the line you left there. The box that finds one stands on the line. Nothing here is a picture or a
// count. Going into a project is arrive.js's, the pages that open in place of this one are pages.js's, and the end of the day is day.js's. The words are
// words.js's; its look is overview.css.
import { el, put } from "../kit/dom.js";
import { setTextIfChanged, displayName } from "../kit/composer.js";
import { projects } from "../kit/portfolio.js";
import { projectBehind, projectStands } from "../kit/stands.js";
import { capital, gather, headline, headlineShort, hrefOf, isAside, keyOf, matches, namesOf, projectWords, SHOWN, targetOf } from "./words.js";
import { createWelcome } from "./welcome.js";
import { createBelow } from "./below.js";
import { createFit } from "./fit.js";
import { plainClick, saySentence } from "./common.js";

/** @param {import("./view.js").Page} page */
export function createOverview(page) {
  const $ = (id) => document.getElementById(id);
  const { actions, nodes } = page;
  const title = $("ov-title");
  const leftSay = $("ov-left");
  const more = $("more-projects");
  const asideToggle = $("aside-projects");
  const ovStatus = $("ov-status");
  const news = el("p", { id: "ov-news", class: "sr", role: "status" }); // for a screen reader: what has started to need an answer while the page is open
  title.parentNode.insertBefore(news, leftSay);

  let sentences = []; // the large sentence, and its shortest form (fit.js), as last made
  let shortly = null;
  let allProjects = [];
  let dataFrom = [null, null];
  let ovSig = null;
  let waited = null; // the projects that waited when last drawn (their keys): only one that starts to is said
  let showAll = false;
  let showAside = false; // scratch and temporary folders are set aside until asked for
  let activeKey = null; // the project the arrow keys are on (the only one in the Tab order)

  // ---- the welcome, while there is no project (welcome.js) ---------------------------------------------------------------------------

  const welcome = createWelcome(document, {
    begin: () => page.pages.beginNew("project"),
    connect: (button) => page.pages.openConnections(false, button),
  });
  nodes.projects.parentNode.insertBefore(welcome.node, nodes.projects);
  const below = createBelow(nodes.projects.parentNode, () => (welcome.isShown ? $("welcome-begin") : [...nodes.projects.querySelectorAll("a.go")].at(-1))?.focus({ preventScroll: true }));
  nodes.filter.parentNode.append(below.node);
  const { fit } = createFit({ scroller: nodes.projects.parentNode, title, first: () => nodes.projects.querySelector("a.go"), say: (short) => sayHeadline(short && shortly ? [shortly] : sentences), settle: () => below.check(), still: () => Boolean(nodes.filter.value.trim()) });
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
    below.check();
  }
  function showWelcome(on) {
    if (on === welcome.isShown) return;
    const held = document.activeElement;
    const had = welcome.contains(held);
    // With no project there is nothing to find and no day to close, and there is one way to begin: the welcome's own, on the line.
    for (const n of [nodes.filter, nodes.newSession, $("close-day")]) n.hidden = on;
    welcome.show(on);
    if (!on) return void (had && nodes.newSession.focus());
    if (held === nodes.filter || held === nodes.newSession || held === document.body) welcome.focus();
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

  /** Every project of the lists as they are now, also between a list's coming and the drawing of it. */
  function gathered() {
    const { meta } = page;
    if (dataFrom[0] !== meta.sessions || dataFrom[1] !== meta.past) {
      dataFrom = [meta.sessions, meta.past];
      allProjects = gather(projects({ live: meta.sessions ?? [], past: meta.past ?? [] }));
    }
    return allProjects;
  }

  const isOpen = (p) => p.sessions.some((r) => r.live && !r.ended);

  function renderOverview(force) {
    const { meta, lines } = page;
    const q = nodes.filter.value;
    const minute = Math.floor(Date.now() / 60_000);
    const sig = [meta.sessions, meta.past, meta.lines, meta.pastLoading && meta.past === null, meta.pastError, q, showAll, showAside, page.leave.said(), meta.silent, lines.unsaved, minute];
    if (!force && ovSig && sig.every((v, i) => v === ovSig[i])) return;
    ovSig = sig;
    gathered();
    const { project } = page.pages;
    if (project.isOpen) project.update(allProjects.find((p) => keyOf(p) === project.key) ?? null, Date.now());
    const liveById = new Map((meta.sessions ?? []).map((s) => [s.id, s]));
    // Most recently active first, as the kit orders them; a project that needs an answer comes before the rest, then one that is at work. A project whose
    // sessions say no folder is listed too, last, as the kit orders it.
    const of = (stands) => allProjects.filter((p) => projectStands(p.sessions) === stands);
    const waiting = of("waiting"), working = of("working");
    const ordered = [...waiting, ...working, ...allProjects.filter((p) => !waiting.includes(p) && !working.includes(p))];
    // Scratch and temporary folders are set aside, unless a session is open in one (it may need you), one is being looked for by typing, or they were
    // asked for.
    const aside = ordered.filter((p) => isAside(p.cwd) && !isOpen(p));
    const hide = !q.trim() && !showAside ? new Set(aside) : null;
    const found = ordered.filter((p) => !hide?.has(p) && matches(p, q));
    asideToggle.hidden = Boolean(q.trim()) || !aside.length;
    asideToggle.textContent = showAside ? "Hide scratch and temporary folders" : `Show ${aside.length} scratch and temporary ${aside.length === 1 ? "folder" : "folders"}`;
    asideToggle.setAttribute("aria-pressed", showAside ? "true" : "false");
    const shown = q.trim() || showAll ? found : found.slice(0, SHOWN);

    const at = document.activeElement;
    const held = nodes.projects.contains(at) ? [at.closest("li.project")?.dataset.key, at.classList.contains("go") ? null : at.dataset.does] : null;
    nodes.projects.textContent = "";
    const now = Date.now();
    // A folder's path is said only where two projects share a name.
    const names = new Map();
    for (const p of allProjects) names.set(p.name, (names.get(p.name) ?? 0) + 1);
    if (shown.length) nodes.projects.append(put(el("ol", { class: "list", "aria-label": "Projects" }), ...shown.map((p) => projectItem(p, liveById, now, names.get(p.name) > 1, lines))));
    if (!shown.some((p) => keyOf(p) === activeKey)) activeKey = shown[0] ? keyOf(shown[0]) : null;
    setActive(activeKey);
    if (held) {
      const li = [...nodes.projects.querySelectorAll("li.project")].find((x) => x.dataset.key === held[0]);
      ((held[1] && li?.querySelector(`button[data-does="${held[1]}"]`)) || li?.querySelector("a.go"))?.focus();
    }

    const hidden = found.length - shown.length;
    more.hidden = hidden <= 0;
    more.textContent = hidden > 0 ? `Show all ${found.length} projects` : "";
    const read = meta.sessions !== null && (meta.past !== null || Boolean(meta.pastError));
    // Both lists have been read and there is nothing to show: a newcomer, or someone whose only sessions are in scratch folders.
    showWelcome(!q.trim() && !found.length && read && !meta.pastError);
    const called = (list) => list.map((p) => displayName(p.name));
    shortly = welcome.isShown || meta.silent ? null : headlineShort({ waiting, working });
    sentences = welcome.isShown ? [welcome.title] : meta.silent ? ["Undivided is not answering."] : meta.sessions === null ? [] : headline({
      waiting: called(waiting), working: called(working), others: allProjects.length - waiting.length - working.length,
      behind: called(allProjects.filter((p) => !waiting.includes(p) && !working.includes(p) && projectBehind(p.sessions))),
      failed: called(allProjects.filter((p) => isNews(p, liveById, lines))),
    });
    setTextIfChanged(leftSay, page.leave.said());
    sayNews(waiting);
    const words = [];
    if (meta.silent) words.push(allProjects.length ? "It may have been stopped. What stands here is what was last read. The page goes on asking." : "It may have been stopped. The page goes on asking.");
    else if (meta.sessions === null && meta.past === null && !meta.pastError) words.push("Reading your sessions.");
    else if (meta.pastLoading && meta.past === null) words.push("Reading your past sessions.");
    if (meta.pastError) words.push(meta.pastError);
    if (lines.unsaved) words.push("A line you wrote could not be saved yet. It stays in this window, and is offered again.");
    if (q.trim() && !found.length) words.push("No project matches. Clear the box to see them all.");
    setTextIfChanged(ovStatus, words.join(" "));
    fit();
  }

  /** The large sentence, as the sentences it is made of: each is kept whole on a line where it fits, and what matters less than the first is quieter. */
  function sayHeadline(parts) {
    if (title.textContent === parts.join(" ")) return;
    title.textContent = "";
    title.classList.toggle("long", parts.join(" ").length > 90);
    parts.forEach((words, i) => {
      const one = el("span", { class: i ? "then" : "first" });
      saySentence(one, words);
      title.append(...(i ? [" "] : []), one);
    });
  }

  /** What starts to need an answer while this page is looked at is said to a screen reader, once. In a session that is elsewhere.js's. */
  function sayNews(waiting) {
    const now = new Map(waiting.map((p) => [keyOf(p), displayName(p.name)]));
    const started = waited === null || document.body.dataset.screen !== "overview" ? [] : [...now].filter(([key]) => !waited.has(key)).map(([, name]) => name);
    if (page.meta.sessions !== null) waited = new Set(now.keys());
    if (started.length) setTextIfChanged(news, `${namesOf(started)} ${started.length === 1 ? "needs" : "need"} an answer.`);
    else if (!now.size) setTextIfChanged(news, ""); // so that the same words, later, are news again
  }

  /** Whether an error stopped it since you were last there. */
  function isNews(p, liveById, lines) {
    if (projectStands(p.sessions) !== "failed") return false;
    const { endedAt } = projectWords(p, liveById);
    return endedAt !== null && endedAt > (lines.lastHere(p.cwd) ?? 0);
  }

  function projectItem(p, liveById, now, twin, lines) {
    const li = el("li", { class: "project" });
    if (p.cwd !== null) li.dataset.cwd = p.cwd;
    li.dataset.key = keyOf(p);
    const w = projectWords(p, liveById, now);
    li.dataset.stands = w.stands;
    li.classList.toggle("old", w.old);
    li.classList.toggle("news", isNews(p, liveById, lines));
    const target = targetOf(p);
    const href = target ? hrefOf(target) : null;
    const name = displayName(p.name);
    // What needs you or is at work says so; a project at rest shows the line you left there, if you left one.
    const next = w.stands === "waiting" || w.stands === "working" || w.behind || li.classList.contains("news") ? "" : lines.next(p.cwd);
    const about = next
      ? el("span", { class: "about", title: `${next}\n${w.say}${w.there ?? ""}` }, el("span", { class: "of", text: `${w.there ? `${capital(w.there.slice(2))}. ` : ""}Next time: ` }), el("span", { class: "mine", dir: "auto", text: next }))
      : el("span", { class: "about", title: `${w.say}${w.there ?? ""}` });
    if (!next) saySentence(about, w.say);
    if (w.there && !next) about.append(el("span", { class: "of", text: w.there }));
    const go = el("a", { class: "go", href: href ?? "#", tabIndex: -1 }, el("span", { class: "name", text: name, title: p.cwd ?? name }), " ", about);
    go.addEventListener("click", (e) => {
      if (!plainClick(e)) return;
      e.preventDefault();
      if (!href) return;
      // A project with several sessions opens on the list of them; with one, or when a session there needs an answer, straight in.
      if (p.sessions.length > 1 && w.stands !== "waiting") return page.pages.openProject(p);
      page.arrive.goIn(href, p.cwd, w.stands === "waiting");
    });
    go.addEventListener("focus", () => setActive(keyOf(p)));
    const path = twin ? el("p", { class: "path", text: displayName(p.cwd ?? "") }) : null;
    let fresh = null;
    if (p.cwd !== null) {
      // A folder that is recorded can take a new session; one that is not cannot (there is nowhere to start it).
      fresh = el("button", { type: "button", class: "newhere", tabIndex: -1, text: "New session", title: `Start a new session in ${displayName(p.cwd)}` });
      fresh.dataset.does = "new";
      fresh.setAttribute("aria-label", `New session in ${name}`);
      fresh.addEventListener("click", () => page.pages.openFresh(p.cwd));
    }
    return put(li, go, fresh, path);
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

  return {
    /** With every render, whichever screen is shown (nothing is done when nothing it says has changed, unless `force`). */
    render: renderOverview,
    /** Coming out: the project just left has the cursor, so Enter goes back; else the box that finds a project. What was typed to find one has done
        its work: every project is there again. */
    focus() {
      nodes.filter.value = "";
      renderOverview(true);
      if (focusOn(page.leave.keyOf())) return;
      if (welcome.isShown) welcome.focus();
      else nodes.filter.focus();
    },
    focusOn,
    search,
    /** Enter in the box that finds: into the one project that matches, or the one that needs an answer; else to the first of the list. */
    enter() {
      const items = [...nodes.projects.querySelectorAll("li.project")];
      const waits = items.filter((li) => li.dataset.stands === "waiting");
      const one = items.length === 1 ? items[0] : waits.length === 1 ? waits[0] : null;
      const link = (one ?? items[0])?.querySelector("a.go");
      if (!link || nodes.ovCol.hidden) return false;
      if (one) link.click();
      else link.focus();
      return true;
    },
    /** The welcome: isShown, focus(). */
    welcome,
    askReady,
    /** The person is back in this window, perhaps from signing in in a terminal: what was missing is asked for again. */
    returned() {
      if (welcome.isShown && !nodes.ovCol.hidden && readyState !== "ready") askReady();
    },
    /** Every project, as last read: { cwd, name, sessions }. */
    get all() {
      return gathered();
    },
    /** The project of this key (keyOf), or undefined. */
    find: (key) => allProjects.find((p) => keyOf(p) === key),
  };
}
