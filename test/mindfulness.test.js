// Mindfulness, the page (web/mindfulness/).
//
//   T10  another session that needs an answer: a few words in the head, and only for that
//   T11  text is readable: every text colour the stylesheet names, dark and daylight, at least 7 to 1 on its surface and over the light at its brightest
//   T12  a passage changes nothing: going into or out of a project starts, stops, answers, resumes and closes nothing
//   T13  still when asked to be: the stylesheet turns every transition and animation off under reduce-motion, and every action
//        works without them
//
// The page is built as the browser builds it (test/mindful-page.js). That stand-in has no layout, no style and no canvas: where a test is about what is drawn it reads the stylesheet or paints the scene's rows itself, and the
// walk-through in a browser measures the rest. The moments (arriving, waiting, leaving, beginning again, the day) are in moments.test.js.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import vm from "node:vm";
import { initialState } from "../src/session/state.js";
import { mindful, settle, T0, live, pastRow, request, item, stateOf, PAST_GAMMA } from "./mindful-page.js";
import { createConnections } from "../src/connections.js";
import { tempRoot } from "./helpers.js";
import { LETTER_AFTER_MS } from "../web/kit/request.js";
import { cssFiles, themeCss } from "./theme-css.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const THEME = path.join(ROOT, "web", "mindfulness");

// ---- T10 --------------------------------------------------------------------------------------------------------------------

test("elsewhere: a few words in the head, only for a session that needs an answer", async (t) => {
  const w = await mindful(t, {
    search: "?s=LA",
    sessions: [live("LA", "/work/alpha"), live("LB", "/work/beta")],
    states: { LA: stateOf("LA", "/work/alpha") },
  });
  await w.clock(2500);
  assert.equal(w.screen(), "session", "inside a project");
  assert.equal(w.elsewhereOn(), false, "nothing waits elsewhere: no words");
  assert.equal(w.$("elsewhere-say").textContent, "", "and nothing said");

  // Another project's session waits on a request: the words come, and say what for, with no focus moved.
  const before = w.doc.focusLog.length;
  w.lists.sessions = [live("LA", "/work/alpha"), live("LB", "/work/beta", { phase: "waiting", waiting: 1, waitingFor: "Write notes.txt" })];
  await w.clock(2100);
  assert.equal(w.elsewhereOn(), true, "a request waits in beta: it is said");
  assert.match(w.$("elsewhere-say").textContent, /beta/, "its words name the project");
  assert.match(w.$("elsewhere-say").textContent, /wants to write notes\.txt/i, "and what it waits for");
  assert.equal(w.$("elsewhere-say").getAttribute("role"), "status");
  assert.equal(w.$("elsewhere-say").getAttribute("aria-live"), "polite");
  assert.equal(w.doc.focusLog.length, before, "their coming moves no focus");
  assert.equal(w.$("elsewhere").localName, "button", "it is a control, reachable by Tab");

  // Never for working, finished, failed, ended, or the session shown.
  for (const [why, lb, la] of [
    ["working", live("LB", "/work/beta"), live("LA", "/work/alpha")],
    ["finished", live("LB", "/work/beta", { phase: "finished" }), live("LA", "/work/alpha")],
    ["failed", live("LB", "/work/beta", { phase: "failed" }), live("LA", "/work/alpha")],
    ["ended, though it said it waited", live("LB", "/work/beta", { ended: true, waiting: 1, waitingFor: "Write notes.txt" }), live("LA", "/work/alpha")],
    ["the session shown is the one waiting", live("LB", "/work/beta"), live("LA", "/work/alpha", { phase: "waiting", waiting: 1, waitingFor: "Bash ls" })],
  ]) {
    w.lists.sessions = [la, lb];
    await w.clock(2100);
    assert.equal(w.elsewhereOn(), false, `no words: ${why}`);
    assert.equal(w.$("elsewhere-say").textContent, "", `nothing said: ${why}`);
  }

  // Waiting again: opened, it says which project and session and what for, and moves no focus.
  w.lists.sessions = [live("LA", "/work/alpha"), live("LB", "/work/beta", { phase: "waiting", waiting: 1, waitingFor: "Write notes.txt" })];
  await w.clock(2100);
  assert.equal(w.elsewhereOn(), true);
  w.$("log").focus();
  const focusBefore = w.doc.focusLog.length;
  w.$("elsewhere").click();
  await settle();
  assert.equal(w.$("elsewhere-note").hidden, false, "they open a note");
  assert.equal(w.$("elsewhere").getAttribute("aria-expanded"), "true");
  assert.equal(w.doc.focusLog.length, focusBefore, "opening it moves no focus");
  const panel = w.page.text(w.$("elsewhere-note"));
  assert.match(panel, /beta/);
  assert.match(panel, /live in beta/, "the session");
  assert.match(panel, /wants to write notes\.txt/i, "what it waits for");

  // Later: the note closes, the words stay while something waits.
  w.$("elsewhere-later").click();
  await settle();
  assert.equal(w.$("elsewhere-note").hidden, true, "Later closes the note");
  assert.equal(w.elsewhereOn(), true, "the words stay while something waits");

  // The key opens it too, from outside a box, and answers nothing.
  w.$("log").focus();
  assert.equal(await w.letter("o"), true, "o is their key");
  assert.equal(w.$("elsewhere-note").hidden, false);
  await w.press("y");
  await w.press("n");

  // Go to it: the passage to that session; nothing is answered, started or closed.
  w.$("elsewhere-note").querySelector("button.go").click();
  await w.clock(1000);
  assert.equal(w.loc.search, "?s=LB", "Go to it goes to the waiting session");
  assert.deepEqual(w.changes(), [], "and sends nothing that changes a session");

  // From there, LA is the other one; it is not waiting. LB is shown and is the one waiting: no words.
  assert.equal(w.elsewhereOn(), false, "the session waiting is now the one shown");
  // When it is answered elsewhere, nothing comes back.
  w.lists.sessions = [live("LA", "/work/alpha"), live("LB", "/work/beta")];
  await w.clock(2100);
  assert.equal(w.elsewhereOn(), false);
});

test("elsewhere: the words go when the request there is answered, and their note with them", async (t) => {
  const w = await mindful(t, {
    search: "?s=LA",
    sessions: [live("LA", "/work/alpha"), live("LB", "/work/beta", { phase: "waiting", waiting: 1, waitingFor: "Bash rm a.log" })],
    states: { LA: stateOf("LA", "/work/alpha") },
  });
  await w.clock(2500);
  assert.equal(w.elsewhereOn(), true);
  w.$("elsewhere").click();
  await settle();
  assert.equal(w.$("elsewhere-note").hidden, false);
  w.lists.sessions = [live("LA", "/work/alpha"), live("LB", "/work/beta", { phase: "working" })];
  await w.clock(2100);
  assert.equal(w.elsewhereOn(), false, "answered elsewhere: the words go");
  assert.equal(w.$("elsewhere-note").hidden, true, "and their note with them");
  assert.equal(w.$("elsewhere-say").textContent, "");
  assert.deepEqual(w.changes(), []);
});

// ---- the stylesheets ------------------------------------------------------------------------------------------------------------

test("the page links every stylesheet it has, the tokens first, and each stands on its own", () => {
  const files = cssFiles();
  assert.equal(files[0], "style.css", "the tokens and what everything shares come first, so a concern's own rule wins a tie with them");
  const sheets = files.map((f) => [f, noComments(fs.readFileSync(path.join(THEME, f), "utf8"))]);
  for (const [f, css] of sheets) assert.equal(css.split("{").length, css.split("}").length, `${f}: its braces close in it, so it takes nothing of the next one with it`);
  const names = sheets.flatMap(([, css]) => [...css.matchAll(/@keyframes\s+([a-z-]+)/g)].map((m) => m[1]));
  assert.deepEqual(names, [...new Set(names)], "an animation is named once: a second one of the same name would replace the first, whichever file it is in");
  for (const [, css] of sheets) for (const m of css.matchAll(/animation\s*:\s*([a-z][a-z-]*)/g)) if (m[1] !== "none") assert.ok(names.includes(m[1]), `the animation ${m[1]} is there`);
});

// ---- T11 --------------------------------------------------------------------------------------------------------------------

/** The custom properties set in a block of CSS, as { name: value }. */
function propsOf(block) {
  const out = {};
  for (const m of block.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) out[m[1]] = m[2].trim();
  return out;
}
/** The body of the first `{...}` after `at` in `css`, braces balanced. */
function blockAfter(css, at) {
  const open = css.indexOf("{", at);
  let depth = 0;
  for (let i = open; i < css.length; i++) {
    if (css[i] === "{") depth++;
    else if (css[i] === "}" && --depth === 0) return css.slice(open + 1, i);
  }
  throw new Error("unbalanced braces");
}
/** The bodies of every `@media` block with this condition (a pattern), one after the other: each stylesheet has its own. */
function mediaBlocks(css, condition) {
  const found = [...css.matchAll(new RegExp(`@media\\s*\\(\\s*${condition}\\s*\\)`, "g"))].map((m) => blockAfter(css, m.index));
  assert.ok(found.length, `a block for ${condition}`);
  return found.join("\n");
}
const noComments = (css) => css.replace(/\/\*[\s\S]*?\*\//g, "");
function luminance(hex) {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  assert.ok(m, `${hex} is a colour written as #rrggbb`);
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const contrast = (a, b) => {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};

// The stylesheet's convention, which this test holds it to: colours are custom properties named <family>-<role>, each written once for daylight and for
// the dark (light-dark). A text colour has "-ink" in its name; a surface has "-ground", "-raised" or "-well". Text of a family is set on that family's
// surfaces: every ink of a family is at least 7:1 against every surface of the same family. Outside the token blocks no colour is written as a value;
// every `color` is an ink, every background a surface or none; a rule that sets both sets them from one family. What a ::before or ::after draws, and the
// veil, hold no text. Straight on the scene, every ink is held to 7:1 over the light at its brightest, painted here by the page's own code.
const isInk = (name) => /-ink(-|$)/.test(name);
const isSurface = (name) => /-(ground|raised|well)(-|$)/.test(name);
const familyOf = (name) => /^--([a-z]+)-/.exec(name)[1];
const DECORATION = /\.(veil)\b|::(before|after)\s*$/;
/** A token's two colours: [daylight, dark]. */
const pairOf = (value) => {
  const m = /^light-dark\((#[0-9a-f]{6}|rgba\([^)]*\)),\s*(#[0-9a-f]{6}|rgba\([^)]*\))\)$/i.exec(value);
  assert.ok(m, `${value} is written for daylight and for the dark`);
  return [m[1], m[2]];
};
const hexOf = (rgb) => `#${rgb.map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, "0")).join("")}`;

test("text is readable, in the dark and in daylight, on every surface and over the light at its brightest", async () => {
  const css = noComments(themeCss());
  const props = propsOf(blockAfter(css, css.search(/(^|\n):root\s*\{/)));
  assert.match(css, /@media \(prefers-color-scheme: light\) \{ :root:not\(\[data-light="dark"\]\) \{ color-scheme: light; \} \}/, "as the computer is set, unless the dark was chosen");
  assert.match(css, /:root\[data-light="day"\] \{ color-scheme: light; \}/, "or daylight was");

  const inks = Object.keys(props).filter(isInk);
  const surfaces = Object.keys(props).filter(isSurface);
  assert.ok(inks.length >= 3 && surfaces.length >= 3, "inks and surfaces are named");
  for (const ink of inks) {
    const own = surfaces.filter((s) => familyOf(s) === familyOf(ink));
    assert.ok(own.length, `${ink} has a surface of its family`);
    for (const s of own) {
      for (const k of [0, 1]) {
        const [fg, bg] = [pairOf(props[ink])[k], pairOf(props[s])[k]];
        const c = contrast(fg, bg);
        assert.ok(c >= 7, `${ink} ${fg} on ${s} ${bg} is ${c.toFixed(2)}:1, under 7:1`);
      }
    }
  }

  // Outside the token blocks, every colour is one of those (or decoration), and text is set from the family of the surface the rule sets.
  const rules = css.replace(/(^|\n):root\s*\{[^}]*\}/, "").replace(/:root \{ --veil:[^}]*\}/, "");
  for (const m of rules.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const [sel, body] = [m[1].trim(), m[2]];
    if (sel.startsWith("@") || /^(from|to|\d+%)/.test(sel)) continue;
    const decl = (prop) => [...body.matchAll(new RegExp(`(?:^|;|\\s)${prop}\\s*:\\s*([^;]+)`, "g"))].map((x) => x[1].trim());
    const colors = decl("color");
    if (colors.length === 0 && sel.split(",").every((x) => DECORATION.test(x.trim()))) continue;
    assert.doesNotMatch(body, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i, `${sel}: colours are custom properties, not values`);
    const grounds = [...decl("background"), ...decl("background-color")];
    for (const v of colors) assert.match(v, /^(var\(--[a-z]+-ink[a-z-]*\)|inherit|currentColor)( !important)?$/, `${sel}: color is an ink (${v})`);
    for (const v of grounds) assert.match(v, /^(var\(--[a-z]+-(ground|raised|well)[a-z-]*\)|none|transparent)( !important)?$/, `${sel}: a background is a surface (${v})`);
    const cf = colors.map((v) => /var\(--([a-z]+)-/.exec(v)?.[1]).filter(Boolean);
    const gf = grounds.map((v) => /var\(--([a-z]+)-/.exec(v)?.[1]).filter(Boolean);
    for (const g of gf) for (const c of cf) assert.equal(c, g, `${sel}: the ink and the surface are of one family`);
  }

  // Over the scene, with the light as strong as it ever gets, plain and warm, on a wide window and on a phone: where a line of text can stand (the whole of
  // the reading column), behind the veil that is there while you read and write.
  const { paintRows } = await import(pathToFileURL(path.join(THEME, "scene.js")).href);
  const veils = [...css.matchAll(/--veil:\s*light-dark\(rgba\(([^)]*)\),\s*rgba\(([^)]*)\)\)/g)].map((m) => [m[1], m[2]].map((v) => v.split(",").map(Number)));
  assert.equal(veils.length, 2, "the veil, and the phone's");
  const rooms = [...css.matchAll(/--room:\s*(\d+)/g)].map((m) => Number(m[1]));
  assert.equal(rooms.length, 2, "what the light may add over the column: wide, and on a phone. The quiet view is held to the same in moments.test.js");
  for (const [name, w, h, below, x, from, end, veil, room] of [["wide", 1440, 900, 152, 1092, 384, 1056, veils[0], rooms[0]], ["short", 1280, 640, 90, 1012, 304, 976, veils[0], rooms[0]], ["a phone", 390, 844, 128, 335, 22, 368, veils[1], rooms[1]]]) {
    for (const day of [false, true]) for (const warm of [0, 1]) {
      const line = h - below;
      const data = new Uint8ClampedArray(w * h * 4);
      paintRows(data, { w, h, line, x, level: 1, warm, day, end, room }, 0, h);
      const [vr, vg, vb, va] = veil[day ? 0 : 1];
      let worst = null;
      for (let j = 0; j < h; j++) for (let i = from; i <= end; i += 3) {
        const o = (j * w + i) * 4;
        const rgb = [vr, vg, vb].map((v, k) => v * va + data[o + k] * (1 - va));
        const l = luminance(hexOf(rgb));
        if (worst === null || (day ? l < worst.l : l > worst.l)) worst = { l, hex: hexOf(rgb), i, j };
      }
      for (const ink of inks) {
        const c = contrast(pairOf(props[ink])[day ? 0 : 1], worst.hex);
        assert.ok(c >= 7, `${name}, ${day ? "daylight" : "dark"}, ${warm ? "warm" : "plain"}: ${ink} over ${worst.hex} at ${worst.i},${worst.j} is ${c.toFixed(2)}:1, under 7:1`);
      }
    }
  }

  // Where a line is the only sign of a place to type (the message box, the box that finds), it is 3:1 against what is around it.
  assert.match(css, /\.sill::after, \.promptform::after \{[^}]*height: 1px; background: var\(--edge\)/, "the line under each");
  for (const around of ["--page-ground", "--page-raised", "--page-raised-glass"]) for (const k of [0, 1]) {
    const c = contrast(pairOf(props["--edge"])[k], pairOf(props[around])[k]);
    assert.ok(c >= 3, `the edge on ${around} is ${c.toFixed(2)}:1, under 3:1`);
  }
});

// ---- the panels -------------------------------------------------------------------------------------------

test("the panels are one step away", async (t) => {
  const alpha = stateOf("LA", "/work/alpha", { items: [item("i1", "prompt", "tidy the readme please"), item("i2", "reply", "Tidied.")], phase: "finished" });
  const w = await mindful(t, { search: "?s=LA", sessions: [live("LA", "/work/alpha", { phase: "finished" })], states: { LA: alpha } });
  await w.clock(2500);
  assert.equal(w.screen(), "session");
  const side = w.$("side");
  assert.equal(side.hidden, true, "no panel is open until one is asked for");

  // Each panel that is built has a button; one that is not built has none.
  const built = ["changes", "files", "terminal", "tasks"].filter((n) => w.$(`panel-${n}`));
  assert.deepEqual(built, ["changes", "files", "terminal", "tasks"]);

  // One click opens it, beside the conversation; the same click closes it; nothing was sent to the session.
  for (const [name, title] of [["changes", "Changes"], ["files", "Files"], ["tasks", "Tasks and context"]]) {
    const btn = w.$(`panel-${name}`);
    assert.equal(btn.hidden, false, `${name} is offered on a live session`);
    btn.focus();
    btn.click();
    await w.clock(300);
    assert.equal(side.hidden, false, `${name} opens with one click`);
    assert.equal(w.$(`side-${name}`).hidden, false);
    assert.equal(w.$("side-title").textContent, title);
    assert.equal(btn.getAttribute("aria-expanded"), "true");
    assert.equal(w.doc.activeElement, w.$("side-title"), "the cursor goes to the panel");
    // Esc from inside the panel closes it and the cursor goes back to where it was.
    assert.equal(await w.press("Escape"), true);
    assert.equal(side.hidden, true, `Esc closes ${name}`);
    assert.equal(btn.getAttribute("aria-expanded"), "false");
    assert.equal(w.doc.activeElement, btn, "the cursor is back where it was");
  }

  // One key each, from the conversation: d the changes, a the background tasks. The same key closes it.
  for (const [key, name] of [["d", "changes"], ["f", "files"], ["a", "tasks"]]) {
    w.$("log").focus();
    assert.equal(await w.letter(key), true, `${key} is the key of ${name}`);
    await w.clock(300);
    assert.equal(side.hidden, false);
    assert.equal(w.$(`side-${name}`).hidden, false, `${key} opens ${name}`);
    assert.equal(await w.letter(key, {}, w.$("log")), true);
    assert.equal(side.hidden, true, `${key} again closes it`);
    // Opened by its key, closed by Esc from inside: the cursor is back in the conversation, not lost to the page.
    w.$("log").focus();
    await w.letter(key);
    assert.equal(w.doc.activeElement, w.$("side-title"));
    assert.equal(await w.press("Escape"), true);
    assert.equal(side.hidden, true);
    assert.equal(w.doc.activeElement, w.$("log"), `after ${key} and Esc the cursor is where it was`);
  }
  // Opened by its key from inside the sheet of controls (which closes): Esc puts the cursor on the panel's button, not nowhere.
  w.$("tray-toggle").click();
  await w.clock(300);
  assert.equal(await w.letter("f", {}, w.$("tray-head")), true);
  assert.equal(w.$("tray").hidden, true, "the sheet makes way for the panel");
  assert.equal(await w.press("Escape"), true);
  assert.equal(w.doc.activeElement, w.$("panel-files"));
  // Typing a d or an a in the message box is typing.
  w.$("prompt").focus();
  await w.letter("d");
  assert.equal(side.hidden, true, "a key typed in the message box opens nothing");

  // The terminal: one click or x; the cursor goes to its line, where you type, and Esc there closes the panel, not the turn.
  w.$("log").focus();
  assert.equal(await w.letter("x"), true);
  await w.clock(300);
  assert.equal(w.$("side-terminal").hidden, false);
  assert.equal(w.$("side-title").textContent, "Terminal");
  assert.equal(w.doc.activeElement, w.$("terminal-input"), "the cursor is in the terminal's line");
  assert.equal(await w.letter("x"), false, "an x typed in the terminal's line is typing");
  assert.equal(side.hidden, false);
  assert.equal(await w.press("Escape"), true);
  assert.equal(side.hidden, true);
  assert.equal(w.doc.activeElement, w.$("log"));
  w.$("panel-terminal").click();
  await w.clock(300);
  assert.equal(w.$("side-terminal").hidden, false, "one click opens the terminal");
  w.$("side-close").click();

  // With nothing to show, a panel still opens, and says so in one line.
  w.$("panel-tasks").click();
  await w.clock(300);
  assert.equal(w.$("side-tasks-none").hidden, false);
  assert.match(w.page.text(w.$("side-tasks")), /No background tasks\./);
  // One panel at a time: the changes take the place of the tasks.
  w.$("panel-changes").click();
  await w.clock(300);
  assert.equal(w.$("side-tasks").hidden, true);
  assert.equal(w.$("side-changes").hidden, false);
  assert.equal(w.$("changes").hidden, false, "the kit's changes are shown in the panel");
  assert.ok(w.$("side-changes").contains(w.$("changes")));
  w.$("side-close").click();
  assert.equal(side.hidden, true);
  assert.equal(w.$("changes").hidden, true, "closing the panel closes the changes");
  assert.deepEqual(w.changes(), [], "opening and closing panels sent nothing that changes the session");
});

test("a past session offers the changes, not the background tasks", async (t) => {
  const w = await mindful(t, {
    search: `?p=${PAST_GAMMA}`,
    past: [pastRow(PAST_GAMMA, "/work/gamma", "rename the settings", 30)],
    states: { [PAST_GAMMA]: stateOf(PAST_GAMMA, "/work/gamma", { phase: "finished", items: [item("g1", "prompt", "rename it"), item("g2", "reply", "Renamed.")] }) },
  });
  await w.clock(2500);
  assert.equal(w.screen(), "session");
  assert.equal(w.$("panel-changes").hidden, false);
  assert.equal(w.$("panel-files").hidden, false);
  assert.equal(w.$("panel-tasks").hidden, true);
  assert.equal(w.$("panel-terminal").hidden, true, "no terminal on a past session");
  w.$("log").focus();
  await w.letter("a");
  assert.equal(w.$("side").hidden, true, "a opens nothing on a past session");
});

// ---- T12 --------------------------------------------------------------------------------------------------------------------

test("a passage changes nothing", async (t) => {
  const alpha = stateOf("LA", "/work/alpha", { items: [item("i1", "prompt", "tidy the readme please"), item("i2", "reply", "The readme is tidied.")], phase: "working" });
  const w = await mindful(t, {
    search: "",
    sessions: [live("LA", "/work/alpha", { sessionId: "aaaaaaaa-0000-4000-8000-000000000001" })],
    past: [pastRow("aaaaaaaa-0000-4000-8000-000000000001", "/work/alpha", "tidy the readme", 0.2), pastRow(PAST_GAMMA, "/work/gamma", "rename the settings", 30)],
    states: { LA: alpha, [PAST_GAMMA]: stateOf(PAST_GAMMA, "/work/gamma", { phase: "finished", items: [item("g1", "prompt", "rename it"), item("g2", "reply", "Renamed.")] }) },
  });
  await w.clock(2500);
  assert.equal(w.screen(), "overview", "with no session named, the overview");
  assert.ok(w.project("/work/alpha") && w.project("/work/gamma"), "both projects are listed");
  assert.match(w.page.text(w.project("/work/alpha")), /[Ww]orking/, "alpha says it is working");
  assert.match(w.page.text(w.project("/work/gamma")), /Yesterday/, "gamma says when it was last active");

  // In, by the project's link: its latest session, the live one; nothing sent.
  w.project("/work/alpha").querySelector("a.go").click();
  await w.clock(1000);
  assert.equal(w.screen(), "session");
  assert.equal(w.loc.search, "?s=LA", "into the project's latest session, the live one");
  assert.deepEqual(w.changes(), [], "going in sent nothing");

  // Out, by the control: the session is left running, and nothing is sent.
  w.$("to-overview").click();
  await w.clock(1000);
  assert.equal(w.screen(), "overview");
  assert.equal(w.loc.search, "", "the overview's own address");
  assert.deepEqual(w.changes(), [], "coming out stopped, closed and answered nothing");
  assert.equal(w.$("projpane").hidden, true, "out is out: every project, and no page in between");
  assert.equal(w.doc.activeElement, w.project("/work/alpha").querySelector("a.go"), "with the cursor on the one just left");
  // The project just left says one short line, as every project does: no wall of what was asked and said (show, don't tell).
  const said = w.page.text(w.project("/work/alpha"));
  assert.doesNotMatch(said, /tidy the readme please|The readme is tidied|When you left/, "nothing of the conversation is repeated on the overview");
  assert.equal(w.project("/work/alpha").querySelector(".left"), null);

  // In and out by key: Ctrl+Shift+S back into the session left, s out again.
  await w.press("S", { ctrlKey: true, shiftKey: true });
  await w.clock(1000);
  assert.equal(w.loc.search, "?s=LA", "Ctrl+Shift+S goes back in to the session left");
  w.$("log").focus();
  assert.equal(await w.letter("s"), true);
  await w.clock(1000);
  assert.equal(w.screen(), "overview", "s comes out");
  assert.deepEqual(w.changes(), []);

  // A project with only a past session: it is read, not resumed.
  w.project("/work/gamma").querySelector("a.go").click();
  await w.clock(1000);
  assert.equal(w.loc.search, `?p=${PAST_GAMMA}`, "a past session is read");
  assert.equal(w.$("pastbar").hidden, false, "with the kit's Resume offered");
  assert.deepEqual(w.changes(), [], "and not resumed");
  await w.press("S", { ctrlKey: true, shiftKey: true });
  await w.clock(1000);
  assert.equal(w.screen(), "overview");
  assert.deepEqual(w.changes(), [], "no passage sent anything");
  // The live session left was never closed: its stream was let go, nothing more.
  assert.ok(!w.posts.some((p) => /\/(interrupt|close|answer|resume|start)\b/.test(p.url)));
});

// ---- T13 --------------------------------------------------------------------------------------------------------------------

const seconds = (v) => (/ms$/.test(v) ? parseFloat(v) / 1000 : parseFloat(v));

test("still when asked to be", async (t) => {
  const css = noComments(themeCss());
  const reduce = mediaBlocks(css, "prefers-reduced-motion:\\s*reduce");
  // One rule in it reaches everything, and turns transitions and animations off.
  const all = /(^|\})\s*\*\s*,\s*\*::before\s*,\s*\*::after\s*\{([^}]*)\}/.exec(reduce);
  assert.ok(all, "the reduce-motion block has a rule for every element and its ::before and ::after");
  assert.match(all[2], /transition\s*:\s*none\s*!important/, "no transition");
  assert.match(all[2], /animation\s*:\s*none\s*!important/, "no animation");

  // And what it turns off is short, comes once and never repeats: a screen, a moment and a panel fade in where they are.
  const keyframes = [...css.matchAll(/@keyframes\s+([a-z-]+)\s*\{((?:[^{}]*\{[^}]*\})*)/g)];
  assert.ok(keyframes.length >= 1, "a screen fades in");
  for (const [, name, body] of keyframes) assert.doesNotMatch(body, /translate|scale|rotate|transform|left:|top:/, `${name}: nothing slides`);
  assert.doesNotMatch(css, /infinite|animation-iteration-count/, "nothing loops");
  for (const m of css.matchAll(/animation:\s*[a-z-]+\s+(var\(--fade\)|[\d.]+m?s)/g)) assert.ok(m[1].startsWith("var") || seconds(m[1]) <= 2, `an animation is over in two seconds (${m[0]})`);
  const fade = /--fade:\s*([\d.]+m?s)/.exec(css);
  assert.ok(fade && seconds(fade[1]) <= 0.5, "a screen is there in half a second");
  assert.doesNotMatch(css, /transition:[^;]*(transform|width|height|left|top)/, "no transition moves anything");
  // The light too: asked to be still, it stands at one height whatever the agent does, and is only warm or not.
  const { lightOf } = await import(pathToFileURL(path.join(THEME, "scene.js")).href);
  const at = (stands, minutes) => lightOf({ stands, began: 0, since: 0, still: true }, minutes * 60_000);
  assert.deepEqual([at("working", 0), at("working", 50), at("finished", 1), at("closed", 9)], Array(4).fill({ level: 0.42, warm: 0 }));
  assert.deepEqual(at("waiting", 3), { level: 0.42, warm: 1 });

  // No script waits on a transition or an animation, so every action is done whether they run or not.
  for (const f of fs.readdirSync(THEME).filter((x) => x.endsWith(".js"))) {
    const code = fs.readFileSync(path.join(THEME, f), "utf8");
    assert.doesNotMatch(code, /transitionend|animationend|transitionrun|animationiteration|getAnimations/, `web/mindfulness/${f} waits on no transition`);
  }

  // With reduce-motion asked for, every action is done: in, out, the words about another session, at once.
  const w = await mindful(t, {
    search: "",
    reduceMotion: true,
    sessions: [live("LA", "/work/alpha"), live("LB", "/work/beta", { phase: "waiting", waiting: 1, waitingFor: "Write notes.txt" })],
    states: { LA: stateOf("LA", "/work/alpha") },
  });
  await w.clock(200);
  w.project("/work/alpha").querySelector("a.go").click();
  await w.clock(200);
  assert.equal(w.screen(), "session", "in");
  assert.equal(w.elsewhereOn(), true, "the words are there");
  w.$("elsewhere").click();
  await settle();
  assert.equal(w.$("elsewhere-note").hidden, false, "they open their note");
  w.$("elsewhere-note").querySelector("button.go").click();
  await w.clock(200);
  assert.equal(w.loc.search, "?s=LB", "and goes to the session waiting");
  w.$("to-overview").click();
  await w.clock(200);
  assert.equal(w.screen(), "overview", "out");
  assert.deepEqual(w.changes(), []);
});

// ---- the review of the first build (4a, 4c, 4e, 4f) and the typeface -------------------------------------------------------

test("each session keeps its own draft, and Enter sends it only to its own session", async (t) => {
  const w = await mindful(t, {
    search: "?s=LA",
    sessions: [live("LA", "/work/alpha", { phase: "idle" }), live("LB", "/work/beta", { phase: "idle" })],
    states: { LA: stateOf("LA", "/work/alpha", { phase: "idle" }), LB: stateOf("LB", "/work/beta", { phase: "idle" }) },
  });
  await w.clock(2500);
  const box = w.$("prompt");
  w.type("words for alpha");
  // To beta: its box is empty, not alpha's draft; Enter there sends nothing at all.
  await w.go("?s=LB");
  assert.equal(w.screen(), "session");
  assert.equal(box.value, "", "beta's box does not hold alpha's draft");
  assert.equal(await w.press("Enter", {}, box), true);
  assert.deepEqual(w.prompts(), [], "an empty box sends nothing, and alpha's words never reach beta");
  w.type("beta's own");
  // Back to alpha: its draft is there again; beta's is kept for beta.
  await w.go("?s=LA");
  assert.equal(box.value, "words for alpha", "alpha's draft is back");
  await w.press("Enter", {}, box);
  await w.clock(100);
  assert.deepEqual(w.prompts(), [["LA", "words for alpha"]], "Enter sends alpha's words to alpha");
  await w.go("?s=LB");
  assert.equal(box.value, "beta's own", "beta's draft waited for it");
  // The overview and a past session have no box: going there and back keeps the draft and puts nothing in a box meanwhile.
  await w.go("");
  assert.equal(w.screen(), "overview");
  assert.equal(box.value, "", "no draft shows while no live session is");
  await w.go("?s=LB");
  assert.equal(box.value, "beta's own");
  assert.deepEqual(w.prompts(), [["LA", "words for alpha"]], "nothing else was sent");
});

test("the note and the controls open over the head and the column only, never over a request or the message box", async (t) => {
  // What a page stand-in can say: where each thing is placed, that opening the note or the controls hides and moves nothing of a
  // request waiting here, and that the stylesheet keeps both out of the foot's row. The measured positions are the walk-through's.
  const w = await mindful(t, {
    search: "?s=LA",
    sessions: [live("LA", "/work/alpha", { phase: "waiting", waiting: 1, waitingFor: "Write notes.txt" }), live("LB", "/work/beta", { phase: "waiting", waiting: 1, waitingFor: "Bash ls" })],
    states: { LA: stateOf("LA", "/work/alpha", { phase: "waiting", requests: [request()] }) },
  });
  await w.clock(2500);
  const foot = w.$("foot");
  const req = w.$("request");
  assert.equal(req.hidden, false, "a request waits here");
  assert.ok(w.$("session-screen").contains(req) && foot.contains(w.$("send")) && foot.contains(w.$("prompt")), "the request, and the message box in the foot");
  for (const id of ["tray", "elsewhere-note", "side"]) {
    assert.ok(!foot.contains(w.$(id)) && !w.$(id).contains(foot) && !w.$(id).contains(req), `${id} is not in the foot, and holds no request`);
    assert.ok(w.$(id).parentNode === w.$("session-screen"), `${id} is placed on the session's screen, beside the foot`);
  }
  assert.ok(w.$("elsewhere").closest(".head") !== null, "the words about another session are in the head");
  const whole = () => [req.hidden, req.parentNode.id, w.page.text(req)];
  const before = whole();
  w.$("elsewhere").click();
  await settle();
  assert.equal(w.$("elsewhere-note").hidden, false, "the note is open");
  assert.deepEqual(whole(), before, "the request is as it was: shown, in place, all its words");
  w.$("tray-toggle").click();
  await settle();
  assert.equal(w.$("tray").hidden, false, "the controls are open");
  assert.deepEqual(whole(), before, "and still, with the controls open");
  assert.match(w.page.text(req), /write/i, "what it asks");
  assert.ok(req.querySelector("button.allow") && req.querySelector("button.deny"), "both answers are there");

  // The stylesheet: the foot is the last row; the note, a panel and the controls are in the row above it and under the head, or, in a wide window, in a
  // column of their own beside the work.
  const css = noComments(themeCss());
  const rule = (sel) => {
    const at = css.search(new RegExp(`(^|\\})\\s*${sel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\{`));
    assert.ok(at >= 0, `a rule for ${sel}`);
    return blockAfter(css, at);
  };
  assert.match(rule(".session"), /grid-template-rows:\s*minmax\(0,\s*1fr\)\s+auto/, "the work, and the foot");
  assert.match(rule(".foot"), /grid-row:\s*2\s*;/, "the foot is the screen's last row");
  for (const sel of [".elsewhere-note", ".tray", ".side"]) assert.match(rule(sel), /grid-row:\s*1\s*;\s*grid-column:\s*1\s*;/, `${sel} is in the row above the foot`);
  for (const sel of [".tray", ".side"]) assert.match(rule(sel), /margin-top:\s*var\(--head\)/, `${sel} begins under the head`);
  const wide = mediaBlocks(css, "min-width:\\s*1100px");
  for (const part of ["side", "tray"]) {
    assert.match(wide, new RegExp(`\\.session:has\\(> \\.${part}:not\\(\\[hidden\\]\\)\\) \\{ grid-template-columns: minmax\\(0, 1fr\\) `), `wide: ${part} has a column of its own, and the work the rest`);
    assert.match(wide, new RegExp(`\\.${part} \\{ grid-row: 1 / 3; grid-column: 2;`));
  }
  assert.match(rule(".head"), /grid-column:\s*1/, "the head goes with the work");
  assert.deepEqual(w.changes(), [], "opening them answered nothing");
});

test("on a phone nothing in the head or under the line pushes another thing out: the head wraps, the panels' words are in More, and each can be touched", async (t) => {
  const phone = mediaBlocks(noComments(themeCss()), "max-width:\\s*44rem");
  assert.match(phone, /\.head \{[^}]*display: grid; grid-template-columns: fit-content\(45%\) minmax\(0, 1fr\);/, "the head is two rows: the project and what waits elsewhere, however long");
  assert.match(phone, /\.here-one \{ grid-row: 2; grid-column: 1 \/ -1;/, "and your own line has the second to itself");
  assert.match(phone, /\.elsewhere-zone \{ flex: 0 1 auto; max-width: none; min-width: 0; \}/, "what waits elsewhere may be cut short, never pushed out");
  assert.match(noComments(themeCss()), /\.elsewhere \.who \{ overflow: hidden; text-overflow: ellipsis; \}\s*\.elsewhere \.needs \{ flex: none; \}/, "and what is cut is the name, not that it needs an answer");
  for (const part of [".under-do", ".tray", ".side"]) assert.match(phone, new RegExp(`\\${part} button \\{ min-height: 2\\.75rem; \\}`), `${part}: 44 pixels to touch`);
  const w = await mindful(t, { search: "?s=LA", narrow: true, sessions: [live("LA", "/work/alpha")], states: { LA: stateOf("LA", "/work/alpha") } });
  await w.clock(2500);
  assert.ok(w.$("tray-panels").contains(w.$("panel-changes")), "Changes, Files, Terminal and Tasks are in More");
  assert.deepEqual(w.$("under").querySelectorAll("button").filter((b) => !b.hidden).map((b) => w.page.text(b)), ["More", "Wait quietly"], "two words under the line");
});

test("a project whose sessions record no folder is listed, and goes in", async (t) => {
  const NOFOLDER = "ffffffff-0000-4000-8000-000000000009";
  const w = await mindful(t, {
    past: [pastRow(PAST_GAMMA, "/work/gamma", "rename the settings", 3), { ...pastRow(NOFOLDER, null, "a session from somewhere", 30) }],
    states: { [NOFOLDER]: { ...stateOf(NOFOLDER, null), phase: "finished", items: [item("n1", "prompt", "hello"), item("n2", "reply", "Hello.")] } },
  });
  await w.clock(2500);
  const li = w.doc.querySelectorAll("li.project").find((x) => x.dataset.key === "");
  assert.ok(li, "the project with no folder is in the overview");
  assert.match(w.page.text(li), /No folder recorded/, "named for what it is");
  assert.equal(li.querySelector("button.newhere"), null, "with no New session: there is nowhere to start one");
  li.querySelector("a.go").click();
  await w.clock(1000);
  assert.equal(w.loc.search, `?p=${NOFOLDER}`, "going in reads its session");
  assert.equal(w.screen(), "session");
  assert.deepEqual(w.changes(), []);
});

test("going into a project that waits on you opens the session that waits, not merely the newest", async (t) => {
  const w = await mindful(t, {
    sessions: [live("LA1", "/work/alpha", { phase: "working" }), live("LA2", "/work/alpha", { phase: "waiting", waiting: 1, waitingFor: "Bash ls" })],
    states: { LA2: stateOf("LA2", "/work/alpha", { phase: "waiting", requests: [request()] }) },
  });
  await w.clock(2500);
  assert.match(w.page.text(w.project("/work/alpha")), /Wants to run a command/, "the project says it wants an answer, and for what");
  w.project("/work/alpha").querySelector("a.go").click();
  await w.clock(1000);
  assert.equal(w.loc.search, "?s=LA2", "the session that waits");
  assert.deepEqual(w.changes(), [], "and going in answered nothing");
  // From there, s out and the project just left is that one; Ctrl+Shift+S goes back to it.
  w.$("log").focus();
  await w.letter("s");
  await w.clock(1000);
  await w.press("S", { ctrlKey: true, shiftKey: true });
  await w.clock(1000);
  assert.equal(w.loc.search, "?s=LA2");
});

test("the project just left is the session shown, even when you leave before its first state came", async (t) => {
  const alpha = stateOf("LA", "/work/alpha", { items: [item("i1", "prompt", "tidy the readme please"), item("i2", "reply", "Tidied.")], phase: "idle" });
  const w = await mindful(t, {
    search: "?s=LA",
    sessions: [live("LA", "/work/alpha", { phase: "idle" }), live("LB", "/work/beta", { phase: "idle" })],
    states: { LA: alpha, LB: stateOf("LB", "/work/beta", { phase: "idle" }) },
  });
  await w.clock(2500);
  // To beta, and out at once, before beta's stream has sent anything: the stream's first state comes on the next turn of the loop.
  w.loc.search = "?s=LB";
  for (const fn of w.win._l.popstate ?? []) fn({});
  w.loc.search = "";
  for (const fn of w.win._l.popstate ?? []) fn({});
  await w.clock(1000);
  assert.equal(w.screen(), "overview");
  assert.doesNotMatch(w.page.text(w.project("/work/alpha")), /tidy the readme please/, "alpha is not said to be the one just left");
  await w.press("S", { ctrlKey: true, shiftKey: true });
  await w.clock(1000);
  assert.equal(w.loc.search, "?s=LB", "Ctrl+Shift+S goes back to beta, the session that was shown");
});

test("the typeface: three choices, Reading by default, kept, and applied at once without moving the cursor", async (t) => {
  const { FACES, DEFAULT_FACE, FACE_KEY } = await import(pathToFileURL(path.join(THEME, "typeface.js")).href);
  assert.deepEqual(FACES.map((f) => f.id), ["reading", "system", "dyslexia"]);
  assert.deepEqual(FACES.map((f) => f.label), ["Lexend, with Literata", "This computer's own", "OpenDyslexic"]);
  assert.equal(DEFAULT_FACE, "reading");

  // The stylesheet: one property for the face, a stack for each choice, the system's own as the fallback; code is monospace in all.
  const css = noComments(themeCss());
  const root = propsOf(blockAfter(css, css.search(/(^|\n):root\s*\{/)));
  assert.match(root["--face"], /^"Lexend", var\(--face-system\)$/, "Reading is Lexend, then the system's face");
  assert.match(root["--face-say"], /^"Literata", .*serif$/, "and Literata for the one large sentence and for what you wrote");
  assert.match(css, /:root\[data-face="system"\]\s*\{\s*--face:\s*var\(--face-system\); --face-say: var\(--face-system\);/, "the system's own is for everything");
  assert.match(css, /:root\[data-face="dyslexia"\]\s*\{\s*--face:\s*"OpenDyslexic", var\(--face-system\); --face-say: var\(--face\);/, "and so is OpenDyslexic");
  const said = [...css.matchAll(/([^{}]+)\{[^{}]*font-family:\s*var\(--face-say\)/g)].map((m) => m[1].trim());
  assert.deepEqual(said, [".mine, input.mine", ".say", ".request h2"], "Literata is for those two things only (a request's question is the large sentence of its page)");
  assert.match(css, /body\s*\{[^}]*font:[^;]*var\(--face\)/, "the whole theme takes it");
  assert.match(css, /pre, code[^{]*\{\s*font-family:\s*var\(--mono\)/, "code stays monospace");
  for (const f of ["Lexend-Variable.ttf", "Literata-Variable.woff2", "Literata-OFL.txt", "OpenDyslexic-Regular.woff2", "OpenDyslexic-Bold.woff2", "Lexend-OFL.txt", "OpenDyslexic-OFL.txt"]) {
    assert.ok(fs.existsSync(path.join(THEME, "fonts", f)), `fonts/${f} ships with the theme`);
  }

  // Before the first paint: the plain script in the head sets the face kept, and only one of the three.
  const early = fs.readFileSync(path.join(THEME, "face-early.js"), "utf8");
  assert.match(fs.readFileSync(path.join(THEME, "index.html"), "utf8"), /<script src="\/web\/mindfulness\/face-early\.js"><\/script>\s*<link rel="stylesheet"/, "it runs before the stylesheet, so before any paint");
  assert.match(early, new RegExp(`var FACES = \\[${FACES.map((f) => `"${f.id}"`).join(", ")}\\]`), "it knows the same three");
  assert.ok(early.includes(`"${FACE_KEY}"`), "and reads the same key");
  const runEarly = (saved) => {
    const attrs = {};
    const sandbox = { window: { localStorage: { getItem: () => saved } }, document: { documentElement: { setAttribute: (k, v) => (attrs[k] = v) } } };
    vm.runInNewContext(early, sandbox);
    return attrs["data-face"];
  };
  assert.equal(runEarly(null), "reading", "nothing kept: Reading");
  assert.equal(runEarly("dyslexia"), "dyslexia");
  assert.equal(runEarly("comic"), "reading", "anything else: Reading");

  // On the page: the choice is in the controls and on the overview; choosing applies it, keeps it, moves no focus, sends nothing.
  const kept = new Map();
  const storage = { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, String(v)) };
  const w = await mindful(t, { search: "?s=LA", sessions: [live("LA", "/work/alpha")], states: { LA: stateOf("LA", "/work/alpha") }, storage });
  await w.clock(2500);
  const inTray = w.$("tray").querySelectorAll("select.face-choice");
  const inOverview = w.$("overview").querySelectorAll("select.face-choice");
  assert.deepEqual([inTray.length, inOverview.length], [1, 1], "in the controls, and in the settings");
  for (const s of [inTray[0], inOverview[0]]) assert.deepEqual(s.children.map((o) => o.value), ["reading", "system", "dyslexia"]);
  w.$("log").focus();
  const focusBefore = w.doc.focusLog.length;
  inTray[0].value = "dyslexia";
  inTray[0].dispatchEvent({ type: "change", bubbles: true });
  await settle();
  assert.equal(w.doc.documentElement.getAttribute("data-face"), "dyslexia", "applied at once");
  assert.equal(kept.get(FACE_KEY), "dyslexia", "and kept");
  assert.equal(inOverview[0].value, "dyslexia", "the settings say the same");
  assert.equal(w.doc.focusLog.length, focusBefore, "no focus moved");
  assert.deepEqual(w.changes(), [], "nothing sent");
});

test("decoration holds no text and is hidden from screen readers", async (t) => {
  const w = await mindful(t, {});
  await w.clock(2500);
  for (const node of [w.$("scene"), w.doc.querySelector(".veil")]) {
    assert.equal(node.getAttribute("aria-hidden"), "true");
    assert.equal(w.page.text(node), "");
  }
});

test("the overview at a glance: one sentence in names, one line for each project, and nothing that is a picture, a badge or a count", async (t) => {
  const w = await mindful(t, {
    sessions: [live("LA", "/work/alpha", { phase: "waiting", waiting: 1, waitingFor: "Write notes.txt" }), live("LB", "/work/beta", { phase: "working", now: { kind: "command", exact: "npm test" }, turnMs: 12 * 60_000 })],
    past: [pastRow(PAST_GAMMA, "/work/gamma", "one", 0.1), pastRow("eeeeeeee-0000-4000-8000-000000000006", "/work/zeta", "four", 100)],
    lines: { projects: { "/work/gamma": { next: { text: "ask about the third table", at: 1 } }, "/work/alpha": { next: { text: "not now", at: 1 } } }, sessions: {} },
  });
  await w.clock(2500);
  assert.equal(w.$("ov-title").textContent, "alpha needs an answer. beta is at work. The rest can wait.");
  const seen = (cwd) => w.page.text(w.project(cwd).querySelector(".about"));
  assert.equal(seen("/work/alpha"), "Wants to write notes.txt", "what it wants, before anything else");
  assert.match(seen("/work/beta"), /12 minutes so far$/, "on what, and for how long");
  assert.equal(seen("/work/gamma"), "Next time: ask about the third table", "a project at rest: the line you left there");
  assert.equal(seen("/work/zeta"), "4 days ago", "or when it was last active");
  assert.deepEqual(w.doc.querySelectorAll("li.project").map((li) => li.dataset.cwd), ["/work/alpha", "/work/beta", "/work/gamma", "/work/zeta"], "what waits, what works, then the newest");
  assert.equal(w.$("projects").querySelectorAll("canvas, img, svg").length, 0, "no picture");
  // The pictures an earlier version drew, and the choice of one, are gone; what was saved for them is not touched.
  assert.ok(!fs.existsSync(path.join(THEME, "art.js")));
  for (const f of fs.readdirSync(THEME).filter((x) => x.endsWith(".js"))) assert.doesNotMatch(fs.readFileSync(path.join(THEME, f), "utf8"), /undivided\.(art|picture|pictures)\b/, `${f} neither reads nor removes them`);
});

test("a calm request card: its key help waits behind a small Keys disclosure, still in the card", async (t) => {
  const w = await mindful(t, {
    search: "?s=LA",
    sessions: [live("LA", "/work/alpha", { phase: "waiting", waiting: 1 })],
    states: { LA: stateOf("LA", "/work/alpha", { phase: "waiting", requests: [request()] }) },
  });
  await w.clock(2500);
  const req = w.$("request");
  const box = req.querySelector("details.req-keys");
  assert.ok(box, "a Keys disclosure in the card");
  assert.equal(box.open, false, "closed until asked");
  assert.equal(box.querySelector("summary").textContent, "Keys");
  assert.match(w.page.text(box), /Press y to allow/, "holding the kit's own words, unchanged");
  assert.equal(req.querySelectorAll("p.hint.keys").length, 1, "once");
  // The keys still work as before: y allows, after the card has been there a moment.
  w.$("log").focus();
  await w.clock(3000);
  await w.press("y");
  await w.clock(100);
  assert.ok(!w.posts.some((p) => /\/answer$/.test(p.url)), "a y may be the first letter of a word: it is held a moment");
  await w.clock(LETTER_AFTER_MS);
  assert.ok(w.posts.some((p) => /\/answer$/.test(p.url) && p.body.answer?.allow === true), "y alone allowed it");
});

test("light, text size, width and density: kept, set before the first paint, and every choice has its rule in the stylesheet", async () => {
  const { SETTINGS, setChoice, savedChoice } = await import(pathToFileURL(path.join(THEME, "size.js")).href);
  assert.deepEqual(SETTINGS.map((s) => s.name), ["light", "size", "width", "density"]);
  const early = fs.readFileSync(path.join(THEME, "face-early.js"), "utf8");
  const css = themeCss();
  for (const s of SETTINGS) {
    assert.ok(early.includes(`["${s.name}", "${s.key}", [${s.choices.map((c) => `"${c.id}"`).join(", ")}]]`), `face-early.js knows the same ${s.name} choices`);
    for (const c of s.choices) if (c.id !== s.fallback) assert.ok(css.includes(`[data-${s.name}="${c.id}"]`), `a rule for ${s.name} ${c.id}`);
    const kept = new Map();
    const storage = { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => void kept.set(k, v) };
    const attrs = new Map();
    const doc = { documentElement: { setAttribute: (k, v) => void attrs.set(k, v) }, querySelectorAll: () => [] };
    assert.equal(savedChoice(storage, s), s.fallback, "the default until one is chosen");
    const other = s.choices.find((c) => c.id !== s.fallback).id;
    assert.equal(setChoice(doc, storage, s, other), other);
    assert.equal(attrs.get(`data-${s.name}`), other);
    assert.equal(savedChoice(storage, s), other, "kept");
    assert.equal(setChoice(doc, storage, s, "nonsense"), s.fallback, "an unknown choice is the default");
  }
});

test("scratch and temporary folders are told apart from projects", async () => {
  const { isAside } = await import(pathToFileURL(path.join(THEME, "words.js")).href);
  for (const cwd of ["/tmp/x", "/private/tmp/claude-501/s/1/scratchpad/e10", "/private/var/folders/ab/cd/T/undivided-smoke-1", "/Users/someone/.undivided/scratch/scratch-2026-12-24-a1b2c3", "/home/someone/.undivided/scratch", "/Users/someone/Library/Application Support/Claude/scratch-workspaces/a/b/scratch-2026-10-20-b9da27"]) assert.equal(isAside(cwd), true, cwd);
  for (const cwd of ["/Users/someone/Projects/undivided", "/Users/someone/.undivided", "/Users/someone/undivided/scratch/x", "/Users/someone/.undivided/scratches", "/Users/someone/tmp-notes", "/srv/tmp/app", null, undefined, ""]) assert.equal(isAside(cwd), false, String(cwd));
});

test("a repository's worktrees are gathered under the repository, the session that waits first", async () => {
  const { gather, rootOf } = await import(pathToFileURL(path.join(THEME, "words.js")).href);
  assert.equal(rootOf("/work/app/.claude/worktrees/fix-1"), "/work/app");
  assert.equal(rootOf("/work/app/.worktrees/fix-2/sub/dir"), "/work/app");
  assert.equal(rootOf("/work/app"), "/work/app");
  assert.equal(rootOf(null), null);
  const row = (key, extra) => ({ key, live: false, ended: false, updatedAt: 1, phaseKind: null, ...extra });
  const out = gather([
    { cwd: "/work/app/.claude/worktrees/fix-1", name: "fix-1", sessions: [row("a", { updatedAt: 30 })] },
    { cwd: "/work/other", name: "other", sessions: [row("b")] },
    { cwd: "/work/app", name: "app", sessions: [row("c", { updatedAt: 10 }), row("d", { live: true, phaseKind: "waiting", updatedAt: 5 })] },
  ]);
  assert.deepEqual(out.map((p) => [p.cwd, p.name, p.sessions.map((r) => r.key)]), [["/work/app", "app", ["d", "a", "c"]], ["/work/other", "other", ["b"]]]);
});

// ---- the panel's width ---------------------------------------------------------------------------------------------------------

test("the panel beside the conversation can be made wider or narrower, by dragging or by key, within limits", async () => {
  const G = await import("../web/mindfulness/grip.js");
  assert.equal(G.clampSide(100, 1400), G.SIDE_MIN, "never narrower than the narrowest");
  assert.equal(G.clampSide(5000, 1400), Math.round(1400 * G.SIDE_SHARE), "never more than its share of the session");
  assert.equal(G.clampSide(600.4, 1400), 600);
  assert.equal(G.clampSide(NaN, 1400), null);
  assert.equal(G.gripKey("ArrowLeft", 600, 1400), 600 + G.SIDE_STEP, "the handle is on the left edge: left widens");
  assert.equal(G.gripKey("ArrowRight", 600, 1400), 600 - G.SIDE_STEP);
  assert.equal(G.gripKey("ArrowRight", G.SIDE_MIN, 1400), G.SIDE_MIN);
  assert.equal(G.gripKey("Home", 600, 1400), G.sideMax(1400));
  assert.equal(G.gripKey("End", 600, 1400), G.SIDE_MIN);
  assert.equal(G.gripKey("a", 600, 1400), null, "other keys are left alone");

  // The width is kept, and what is kept is read back only when it is a width.
  const kept = new Map();
  const storage = { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, v), removeItem: (k) => kept.delete(k) };
  assert.equal(G.savedSide(storage), null);
  kept.set(G.SIDE_KEY, "640");
  assert.equal(G.savedSide(storage), 640);
  kept.set(G.SIDE_KEY, "nonsense");
  assert.equal(G.savedSide(storage), null);
  assert.equal(G.savedSide({ getItem() { throw new Error("refused"); } }), null);

  // Wired: a key on the handle sets the width on the session and keeps it; Delete goes back to the theme's own width.
  const props = new Map();
  const attrs = new Map();
  const handlers = new Map();
  const session = { clientWidth: 1400, dataset: {}, style: { setProperty: (k, v) => props.set(k, v), removeProperty: (k) => props.delete(k) } };
  const side = { getBoundingClientRect: () => ({ width: 600, right: 1400 }) };
  const grip = { setAttribute: (k, v) => attrs.set(k, v), addEventListener: (k, f) => handlers.set(k, f) };
  kept.clear();
  G.wireGrip(storage, { session, side, grip });
  assert.equal(props.has("--side-w"), false, "nothing kept: the theme's own width");
  let stopped = 0;
  handlers.get("keydown")({ key: "ArrowLeft", preventDefault() {}, stopPropagation: () => stopped++ });
  assert.equal(props.get("--side-w"), "632px");
  assert.equal(session.dataset.sideW, "set");
  assert.equal(kept.get(G.SIDE_KEY), "632");
  assert.equal(attrs.get("aria-valuenow"), "632");
  assert.equal(stopped, 1, "the arrow key is the handle's: it does not also move anything else");
  handlers.get("pointerdown")({ button: 0, pointerId: 1, preventDefault() {} });
  handlers.get("pointermove")({ clientX: 900 });
  assert.equal(props.get("--side-w"), "500px", "dragging: from the pointer to the panel's right edge");
  handlers.get("pointerup")({ pointerId: 1 });
  assert.equal(session.dataset.sizing, undefined);
  handlers.get("keydown")({ key: "Delete", preventDefault() {} });
  assert.equal(props.has("--side-w"), false);
  assert.equal(kept.has(G.SIDE_KEY), false);

  const page = fs.readFileSync(new URL("../web/mindfulness/index.html", import.meta.url), "utf8");
  assert.match(page, /<\/aside>\s*<div id="side-grip"[^>]*role="separator"[^>]*tabindex="0"/, "the handle follows the panel, and the keyboard reaches it");
});

// ---- the new-session window: `/` offers what a session in the chosen folder would offer -------------------------------------------

/** What the open `/` picker of the new-session window lists: the command names. */
const slashNames = (w) => w.doc.getElementById("fresh-picker-list").children.map((li) => li.textContent.split(/\s/)[0].replace(/^\//, ""));

/** Types `/` (and what follows it) into the first message of the new-session window. */
async function typeSlash(w, text = "/") {
  const box = w.$("fresh-text");
  box.focus();
  box.value = text;
  box.setSelectionRange(text.length, text.length);
  box.dispatchEvent({ type: "input", bubbles: true });
  await settle();
}

test("the new-session window: `/` lists the folder's own commands once the folder is chosen, and the built-in list until they come", async (t) => {
  const w = await mindful(t, { sessions: [live("LA", "/work/alpha"), live("LB", "/work/beta")] });
  await w.clock(2500);
  let release;
  const gate = new Promise((r) => (release = r));
  const own = w.answers.commands;
  w.answers.commands = async (cwd) => (await gate, own(cwd));

  w.$("new-session").click();
  await settle();
  assert.equal(w.$("fresh").hidden, false, "the window is open");
  assert.equal(w.$("fresh-project").value, "/work/alpha", "a folder is chosen as it opens");
  assert.deepEqual(w.commandAsks, ["/work/alpha"], "the folder's commands are asked for at once");

  await typeSlash(w);
  assert.ok(slashNames(w).includes("hello"), "the built-in list shows while the folder's is on its way");
  assert.ok(!slashNames(w).includes("project-alpha"));

  release();
  await settle();
  assert.ok(slashNames(w).includes("project-alpha"), "the open picker takes the folder's list when it arrives");
  assert.ok(slashNames(w).includes("hello"), "which holds the built-in ones too");
  assert.ok(!slashNames(w).includes("doctor"), "the ones that stay in the CLI are not offered");
});

test("the new-session window: another folder is another list, a typed path is looked up once it settles, and an answer for a folder no longer chosen is dropped", async (t) => {
  const w = await mindful(t, { sessions: [live("LA", "/work/alpha"), live("LB", "/work/beta")] });
  await w.clock(2500);
  const slow = new Map(); // cwd -> release
  const own = w.answers.commands;
  w.answers.commands = (cwd) => (slow.has(cwd) ? new Promise((r) => slow.get(cwd).push(() => r(own(cwd)))) : own(cwd));
  slow.set("/work/alpha", []);

  w.$("new-session").click();
  await settle();
  // Alpha's answer is slow; the person chooses beta before it comes.
  const select = w.$("fresh-project");
  select.value = "/work/beta";
  select.dispatchEvent({ type: "change", bubbles: true });
  await settle();
  assert.deepEqual(w.commandAsks, ["/work/alpha", "/work/beta"]);
  await typeSlash(w);
  assert.ok(slashNames(w).includes("project-beta"), "beta's list is on show");
  slow.get("/work/alpha").forEach((release) => release());
  await settle();
  assert.ok(slashNames(w).includes("project-beta") && !slashNames(w).includes("project-alpha"), "alpha's late answer is dropped");

  // A typed path: nothing is asked per key, one question once typing stops.
  select.value = "other";
  select.dispatchEvent({ type: "change", bubbles: true });
  await settle();
  const path = w.$("fresh-path");
  const asks = w.commandAsks.length;
  for (const typed of ["/w", "/wo", "/work/ga", "/work/gamma"]) {
    path.value = typed;
    path.dispatchEvent({ type: "input", bubbles: true });
    await w.clock(50);
  }
  assert.equal(w.commandAsks.length, asks, "no question while the path is still being typed");
  await w.clock(600);
  assert.deepEqual(w.commandAsks.slice(asks), ["/work/gamma"], "one question for the path that was typed");
  await typeSlash(w);
  assert.ok(slashNames(w).includes("project-gamma"));

  // No folder (a scratch one is made): the built-in list, and nothing asked.
  select.value = "none";
  select.dispatchEvent({ type: "change", bubbles: true });
  await w.clock(600);
  assert.equal(w.commandAsks.length, asks + 1, "no folder: nothing asked");
});

// ---- connections: what sessions run on -------------------------------------------------------------------------------------------

const MADE_UP = "made-up-key-0123456789";
const storeOf = (t, env = {}) => createConnections({ file: path.join(tempRoot(t), "own", "connections.json"), env });
const words = (w, id) => w.$(id).textContent;
const pick = (w, id, value) => {
  w.$(id).value = value;
  w.$(id).dispatchEvent({ type: "change", bubbles: true });
};
const buttonIn = (node, text) => node.querySelectorAll("button").find((b) => b.textContent === text) ?? null;
/** Waits for a store that writes a real file (the page's clock is a stand-in, the disk is not). */
async function until(ok) {
  for (let i = 0; i < 400 && !ok(); i++) await settle();
  assert.ok(ok(), String(ok));
}
async function save(w) {
  w.$("conns-form").dispatchEvent({ type: "submit", bubbles: true });
  await settle();
}

test("the connections: from the settings, one is added, chosen, and removed after a second press, by keyboard focus all the way", async (t) => {
  const store = storeOf(t);
  const w = await mindful(t, { connections: store });
  w.$("ov-menu").click();
  w.$("open-connections").click();
  await settle();
  assert.equal(w.$("ov-foot").hidden, true, "the settings close");
  assert.equal(w.$("conns").hidden, false);
  assert.equal(w.doc.activeElement, w.$("conns-title"));
  assert.match(words(w, "conns-list"), /Claude login.*New sessions use this/);

  w.$("conns-add").click();
  assert.equal(w.doc.activeElement, w.$("conns-kind"));
  assert.equal(w.$("conns-key").type, "password", "what is typed does not show");
  pick(w, "conns-kind", "openrouter");
  w.$("conns-key").value = MADE_UP;
  assert.equal(w.$("conns-use").checked, true, "one that is added is meant to be used");
  w.$("conns-use").checked = false;
  await save(w);
  await until(() => w.$("conns-list").children.length === 2);
  assert.deepEqual([w.$("conns-key").value, w.$("conns-form").hidden], ["", true], "the key does not stay on the page");
  assert.match(words(w, "conns-say"), /do not use it until you choose it/);
  assert.equal(store.list().inUse, "Claude login");

  buttonIn(w.$("conns-list").children[1], "Use for new sessions").click();
  await until(() => /now use OpenRouter/.test(words(w, "conns-say")));
  assert.equal(store.list().inUse, "OpenRouter");
  assert.equal(w.doc.activeElement, w.$("conns-title"), "the button pressed is gone, and the cursor is still on the page");

  buttonIn(w.$("conns-list"), "Remove").click();
  assert.equal(w.doc.activeElement.textContent, "Keep it", "it asks, with the cursor on the answer that changes nothing");
  assert.equal(store.list().connections.length, 2);
  assert.match(words(w, "conns-list"), /New sessions will then use Claude login\./, "it is the one in use: what follows is said first");
  await w.press("Escape");
  assert.equal(w.$("conns").hidden, false, "Esc keeps it, and the page stays");
  assert.equal(w.doc.activeElement?.getAttribute("aria-label"), "Remove: OpenRouter (asks first)");
  buttonIn(w.$("conns-list"), "Remove").click();
  buttonIn(w.$("conns-list"), "Yes, remove it").click();
  await until(() => w.$("conns-list").children.length === 1);
  assert.equal(words(w, "conns-say"), "OpenRouter was removed. New sessions now use Claude login.");
  assert.equal(store.list().inUse, "Claude login");
  assert.ok(!w.doc.body.textContent.includes(MADE_UP));

  await w.press("Escape");
  assert.equal(w.$("conns").hidden, true);
  assert.equal(w.doc.activeElement, w.$("ov-menu"), "Esc goes back to where it was opened from");
});

test("the connections: a key from the shell is offered and saved only on Save, and plain http has to be accepted", async (t) => {
  const store = storeOf(t, { OPENROUTER_API_KEY: MADE_UP });
  const w = await mindful(t, { connections: store });
  w.$("open-connections").click();
  await settle();
  assert.match(words(w, "conns-offers"), /OPENROUTER_API_KEY.*not used/);
  buttonIn(w.$("conns-offers"), "Add it").click();
  assert.deepEqual([w.$("conns-kind").value, w.$("conns-variable").value, w.$("conns-form").hidden], ["openrouter", "OPENROUTER_API_KEY", false]);
  assert.equal(w.posts.length, 0, "nothing is sent by that press");
  await save(w);
  await until(() => w.$("conns-list").children.length === 2);
  assert.equal(w.posts[0].body.keyFrom, "OPENROUTER_API_KEY");
  assert.equal(w.posts[0].body.key, undefined);

  w.$("conns-add").click();
  pick(w, "conns-kind", "gateway");
  w.$("conns-address").value = "http://192.168.1.9:4000";
  w.$("conns-key").value = MADE_UP;
  await save(w);
  await until(() => words(w, "conns-form-problem"));
  assert.match(words(w, "conns-form-problem"), /http, not https/);
  assert.equal(w.doc.activeElement, w.$("conns-plain"), "the cursor is on what has to be accepted");
  assert.equal(w.$("conns-plain").getAttribute("aria-describedby"), "conns-form-problem", "and why is read with it");
  const parts = [...w.$("conns-form").children];
  assert.ok(parts.indexOf(w.$("conns-form-problem")) < parts.findIndex((n) => n.contains(w.$("conns-plain"))), "the reason comes first");
  w.$("conns-plain").checked = true;
  await save(w);
  await until(() => w.$("conns-list").children.length === 3);
  assert.match(words(w, "conns-list"), /Not encrypted/);
  // The key's box is empty again however the page is left.
  w.$("conns-add").click();
  w.$("conns-key").value = MADE_UP;
  await w.press("Escape");
  assert.equal(w.$("conns-key").value, "");
});

test("the connections: over the network they can be chosen, and not added or removed", async (t) => {
  const store = storeOf(t, { OPENROUTER_API_KEY: MADE_UP });
  await store.add({ kind: "anthropic", key: MADE_UP });
  const w = await mindful(t, { connections: store, canChange: false });
  w.$("open-connections").click();
  await settle();
  assert.deepEqual([w.$("conns-add").hidden, w.$("conns-form").hidden, w.$("conns-offers").hidden], [true, true, true]);
  assert.equal(buttonIn(w.$("conns-list"), "Remove"), null);
  assert.match(words(w, "conns"), /on the computer Undivided runs on, with: undivided connect/);
  buttonIn(w.$("conns-list").children[1], "Use for new sessions").click();
  await until(() => store.list().inUse === "Anthropic API key");
});

test("the new-session window: the connection is chosen, its models are listed, one can be typed, and the connections are a step away", async (t) => {
  const store = storeOf(t);
  await store.add({ kind: "gateway", address: "https://g.example", key: MADE_UP, use: true });
  const w = await mindful(t, { connections: store, sessions: [live("LA", "/work/alpha")] });
  await w.clock(2500);
  w.$("new-session").click();
  await settle();
  const models = () => w.$("fresh-model").children.map((o) => o.textContent);
  assert.equal(w.$("fresh-runs").value, "g.example", "the one in use is chosen");
  assert.match(words(w, "fresh-runs-say"), /Billed by use/);
  const through = models();
  assert.ok(!through.some((m) => /Opus/.test(m)));
  pick(w, "fresh-runs", "Claude login");
  await settle();
  assert.ok(models().some((m) => /Opus/.test(m)), "another connection, another list");
  pick(w, "fresh-runs", "g.example");
  await settle();
  assert.deepEqual(models(), through);

  w.$("fresh-text").value = "a first message";
  pick(w, "fresh-runs", "more connections"); // the way to the connections is the last of them
  await settle();
  assert.deepEqual([w.$("fresh").hidden, w.$("conns").hidden], [true, false]);
  await w.press("Escape");
  assert.deepEqual([w.$("fresh").hidden, w.$("conns").hidden, w.$("fresh-text").value, w.$("fresh-runs").value], [false, true, "a first message", "g.example"], "back in the window as it was");
  assert.equal(w.doc.activeElement, w.$("fresh-runs"));

  pick(w, "fresh-model", "another model");
  assert.equal(w.doc.activeElement, w.$("fresh-model-id"));
  assert.match(words(w, "fresh"), /Claude Code does not support models other than Claude through a gateway/);
  const start = async () => {
    w.$("fresh").querySelector("form").dispatchEvent({ type: "submit", bubbles: true });
    await settle();
  };
  await start();
  assert.ok(!w.posts.some((p) => p.url === "/api/sessions"), "no id: nothing starts");
  w.$("fresh-model-id").value = " maker/some-model ";
  await start();
  const made = w.posts.find((p) => p.url === "/api/sessions").body;
  assert.deepEqual([made.connection, made.model], ["g.example", "maker/some-model"]);
});

test("a session says in its controls what it runs on and what it cost, and warns over the message box when that is not what was chosen", async (t) => {
  const store = storeOf(t);
  await store.add({ kind: "gateway", address: "https://g.example", key: MADE_UP });
  const base = { ...initialState({ id: "LA", cwd: "/work/alpha", mode: "default", model: "haiku" }), phase: "finished" };
  const good = { ...base, connection: { name: "g.example", words: "Running through OpenRouter with your key, billed by use.", differs: null, perUse: true } };
  const w = await mindful(t, { connections: store, search: "?s=LA", sessions: [live("LA", "/work/alpha")], states: { LA: good } });
  await w.clock(200);
  assert.equal(words(w, "runs-words"), "Running through OpenRouter with your key, billed by use.");
  assert.match(words(w, "runs-cost"), /after the first turn/);
  assert.equal(w.$("runs-warn").hidden, true);
  assert.ok(!w.$("model").children.some((o) => /Opus/.test(o.textContent)), "its list of models is that of its connection");
  await w.send({ ...good, usage: { costUsd: 0.1234, turns: 2 } });
  await w.clock(200);
  assert.equal(words(w, "runs-cost"), "About $0.12 so far. This is an estimate: Claude Code counts it at Anthropic's prices.");

  const wrong = { ...base, connection: { name: "g.example", words: "Running on your Claude login.", differs: "This is not what was chosen, which was OpenRouter.", perUse: false } };
  await w.send(wrong);
  await w.clock(200);
  assert.equal(w.$("runs-warn").hidden, false);
  assert.equal(words(w, "runs-warn-words"), "Running on your Claude login. This is not what was chosen, which was OpenRouter.");
  assert.equal(w.$("runs-cost").hidden, true, "no cost under a subscription");
  w.$("runs-warn-hide").click();
  assert.equal(w.$("runs-warn").hidden, true);
  assert.equal(w.$("runs-differs").hidden, false, "put away over the message box, it stays in the controls");
});

// ---- leaving, and the welcome -------------------------------------------------------------------------------------------------------------

const REPLY = "## Done\n\nI made the **tide chart** readable, see [the page](https://example.com/very/long/address).\n\n```js\nconst secret = 1;\n```\n\n- one `size` for all\n- no table";
const kind = (w) => w.doc.body.dataset.moment ?? null;
const left = (w) => w.$("ov-left").textContent;
/** Leaves with Ctrl+Shift+S, which lands on all projects, or goes back in from there. */
async function stepOut(w) {
  await w.press("S", { ctrlKey: true, shiftKey: true });
  await w.clock(1000);
}

test("leaving: a page says where the work stands and what you asked, and takes one line for next time; nothing is sent to the agent", async (t) => {
  const w = await mindful(t, {
    search: "?s=LA",
    sessions: [live("LA", "/work/alpha", { phase: "working" }), live("LB", "/work/beta", { phase: "idle" })],
    states: { LA: stateOf("LA", "/work/alpha", { items: [item("i1", "prompt", `please ${"make the chart readable ".repeat(12)}`), item("i2", "reply", REPLY)] }) },
  });
  await w.clock(90_000);
  w.$("to-overview").click();
  await settle();
  assert.equal(kind(w), "leave");
  assert.equal(w.screen(), "session", "nothing was left yet");
  assert.equal(w.$("moment-say").textContent, "Leaving alpha.");
  const said = words(w, "moment");
  assert.match(said, /The agent is working, and goes on without you\./, "where it stands, and what becomes of it");
  const asked = w.$("moment").querySelector(".lines").querySelectorAll("span")[1].textContent;
  assert.ok(asked.length <= 201 && /(make|the|chart|readable)…$/.test(asked), `cut on a word: ${asked}`);
  assert.equal(w.doc.activeElement, w.$("moment-write"), "the cursor is in the line for next time");
  w.$("moment-write").value = "look at the axis labels";
  await w.press("Enter", {}, w.$("moment-write"));
  w.$("moment").querySelector("form").dispatchEvent({ type: "submit", bubbles: true });
  await w.clock(1000);
  assert.deepEqual([kind(w), w.screen()], [null, "overview"]);
  assert.deepEqual(w.puts.filter((p) => p.next !== undefined), [{ cwd: "/work/alpha", sessionId: undefined, next: "look at the axis labels" }], "kept by the server, for the project");
  assert.deepEqual(w.changes(), [], "and nothing was sent to the session");
  assert.equal(left(w), "You have left alpha. It is still working.");
  assert.equal(w.doc.activeElement, w.project("/work/alpha").querySelector("a.go"), "the cursor is on its project");

  // The session goes on: what is said of it follows the list.
  w.lists.sessions = [live("LA", "/work/alpha", { phase: "waiting", waiting: 1, waitingFor: "Write chart.js" }), live("LB", "/work/beta", { phase: "idle" })];
  await w.clock(2100);
  assert.equal(left(w), "You have left alpha.", "the large sentence says that it needs an answer");
  assert.match(w.$("ov-title").textContent, /^alpha needs an answer\./);
  w.lists.sessions = [live("LA", "/work/alpha", { phase: "finished", turnOk: true }), live("LB", "/work/beta", { phase: "idle" })];
  await w.clock(2100);
  assert.equal(left(w), "You have left alpha. It has finished.");
  assert.match(w.page.text(w.project("/work/alpha")), /Next time: look at the axis labels/, "and at rest its row has your line");
  w.lists.sessions = [live("LB", "/work/beta", { phase: "idle" })];
  await w.clock(2100);
  assert.match(left(w), /^You have left alpha\. .*(closed|not open)/i);
});

test("leaving: Esc and Stay stay, whatever the turn is doing; Ctrl+Shift+S goes straight out and straight back", async (t) => {
  const w = await mindful(t, {
    search: "?s=LA",
    sessions: [live("LA", "/work/alpha", { phase: "working" })],
    states: { LA: stateOf("LA", "/work/alpha", { phase: "working", items: [item("i1", "prompt", "go"), item("i2", "reply", "Half way.")] }) },
  });
  await w.clock(90_000);
  for (const stay of [() => w.press("Escape"), () => w.$("moment").querySelectorAll("button").find((b) => b.textContent === "Stay").click()]) {
    w.$("log").focus();
    await w.letter("s");
    assert.equal(kind(w), "leave");
    await stay();
    await settle();
    assert.deepEqual([kind(w), w.screen()], [null, "session"]);
  }
  assert.deepEqual(w.changes(), [], "the Esc that stays stops no turn");
  for (let i = 0; i < 2; i++) {
    await stepOut(w);
    assert.deepEqual([kind(w), w.screen()], [null, "overview"], "no page on this way out");
    assert.equal(left(w), "You have left alpha. It is still working.");
    await stepOut(w);
    assert.equal(w.loc.search, "?s=LA", "the way back in");
  }
  assert.deepEqual(w.changes(), []);
});

test("leaving: what was left is one line on all projects, and on no project's own page", async (t) => {
  const w = await mindful(t, {
    search: "?s=LA",
    sessions: [live("LA", "/work/alpha", { phase: "idle" }), live("LB", "/work/beta", { phase: "idle" }), live("LB2", "/work/beta", { phase: "idle" })],
    states: { LA: stateOf("LA", "/work/alpha", { phase: "idle" }) },
  });
  await w.clock(2500);
  w.$("to-overview").click();
  await w.clock(1000);
  assert.equal(kind(w), null, "after a glance in which nothing was asked, no page");
  assert.match(left(w), /^You have left alpha\./);
  w.project("/work/beta").querySelector("a.go").click();
  await w.clock(1000);
  assert.equal(w.$("projpane").hidden, false, "beta's own page: it has two sessions");
  assert.doesNotMatch(words(w, "projpane"), /alpha/);
  assert.ok(w.$("projpane").querySelectorAll(".proj-name").every((n) => n.getAttribute("dir") === "auto"), "a title is laid out the way its own script runs");
});

test("leaving: a state that could not be read again is the one you saw, and a stopped turn is not called working", async (t) => {
  const row = (extra) => [live("LA", "/work/alpha", extra), live("LB", "/work/beta", { phase: "idle" })];
  const w = await mindful(t, { search: "?s=LA", sessions: row({ phase: "working" }), states: { LA: stateOf("LA", "/work/alpha", { phase: "working", items: [item("i1", "prompt", "go")] }) } });
  await w.clock(2500);
  w.lists.sessions = new Error("it cannot be read just now");
  await stepOut(w);
  assert.equal(left(w), "You have left alpha. It is still working.", "no list since: as you saw it");
  for (const [extra, says] of [[{ phase: "failed", turnOk: false }, "It was stopped by an error."], [{ phase: "failed", turnOk: null }, "It is still working."], [{ phase: "finished", turnOk: false }, "You stopped it."], [{ phase: "waiting", waiting: 1, waitingFor: "Which fruit?" }, ""]]) {
    w.lists.sessions = row(extra);
    await w.clock(2100);
    assert.equal(left(w), `You have left alpha.${says ? ` ${says}` : ""}`);
  }
  // From a past session, nothing is said of how it stands: nothing runs in it.
  const p = await mindful(t, { search: `?p=${PAST_GAMMA}`, past: [pastRow(PAST_GAMMA, "/work/gamma", "one", 30)], states: { [PAST_GAMMA]: stateOf(PAST_GAMMA, "/work/gamma", { phase: "finished", items: [item("g1", "prompt", "go")] }) } });
  await p.clock(2500);
  await stepOut(p);
  assert.equal(left(p), "You have left gamma.");
});

test("the welcome: with no sessions there is what this is and one way to begin, with the cursor on it", async (t) => {
  const w = await mindful(t, {});
  await w.clock(2500);
  assert.equal(w.$("welcome").hidden, false);
  assert.equal(w.$("ov-title").textContent, "The agent works for minutes at a time. Where are you meanwhile?");
  assert.match(words(w, "welcome"), /Undivided is an interface to Claude Code\. One sentence says what the agent is doing, and when it needs you\./);
  assert.doesNotMatch(words(w, "welcome"), /focus|calm|productiv|stress|health/i, "and claims nothing");
  assert.equal(w.doc.activeElement, w.$("welcome-begin"));
  assert.deepEqual([w.$("new-session").hidden, w.$("filter").hidden, w.$("close-day").hidden], [true, true, true], "no second way beside it, nothing to find, no day to close");
  assert.equal(w.$("welcome-connect").closest(".welcome-need").hidden, true, "nothing is said of a login that is there, or cannot be told");
  w.$("welcome-begin").click();
  await w.clock(1000);
  assert.equal(w.doc.activeElement, w.$("fresh-path"), "a folder is asked for");
  assert.equal(w.$("ov-col").hidden, true);
  await w.press("Escape");
  await w.clock(1000);
  assert.equal(w.doc.activeElement, w.$("welcome-begin"), "and out again to where it was");
  // The first session: the page is what it always is.
  w.lists.sessions = [live("LA", "/work/alpha", { phase: "idle" })];
  await w.clock(2100);
  assert.deepEqual([w.$("welcome").hidden, w.$("welcome-begin").hidden], [true, true]);
  assert.deepEqual([w.$("new-session").hidden, w.$("filter").hidden], [false, false]);
});

test("the welcome: nobody signed in is said, with what to do, and is gone once you come back signed in", async (t) => {
  const w = await mindful(t, { past: [] });
  let state = { state: "signed_out", words: "Claude Code is not signed in. Do this first." };
  w.answers.ready = () => state;
  for (const fn of w.win._l.focus) fn({});
  await w.clock(2500);
  assert.equal(w.$("welcome-first").textContent, "Claude Code is not signed in. Do this first.");
  assert.equal(w.$("welcome-connect").closest(".welcome-need").hidden, false);
  w.$("welcome-connect").click();
  await w.clock(500);
  assert.equal(w.$("ov-col").hidden, true, "the connections are a page of their own");
  await w.press("Escape");
  await w.clock(500);
  state = { state: "ready", words: null };
  for (const fn of w.win._l.focus) fn({}); // back from the terminal
  await w.clock(500);
  assert.equal(w.$("welcome-connect").closest(".welcome-need").hidden, true);
  assert.deepEqual(w.changes(), [], "looking sent nothing");
});

test("the new-session window: a login that is not there is said before anything is sent", async (t) => {
  const store = storeOf(t);
  const w = await mindful(t, { connections: store, sessions: [live("LA", "/work/alpha")] });
  let state = { state: "signed_out", words: "Claude Code is not signed in. Do this first." };
  const asked = [];
  w.answers.ready = (u) => (asked.push(u), state);
  await w.clock(2500);
  assert.deepEqual(asked, [], "not asked until it is wanted");
  w.$("new-session").click();
  await settle();
  assert.equal(w.$("fresh-runs-need").textContent, "Claude Code is not signed in. Do this first.");
  state = { state: "ready", words: null };
  for (const fn of w.win._l.focus) fn({});
  await settle();
  assert.equal(w.$("fresh-runs-need").textContent, "");
});

test("leaving: a session closed since is gone back into as the past session it is now, or not at all when nothing was kept of it", async (t) => {
  const w = await mindful(t, {
    search: "?s=LA",
    sessions: [live("LA", "/work/alpha", { phase: "finished", turnOk: true, sessionId: PAST_GAMMA })],
    past: [{ ...pastRow(PAST_GAMMA, "/work/alpha", "the tide chart", 0), liveId: "LA" }],
    states: { LA: { ...stateOf("LA", "/work/alpha", { phase: "finished", turnOk: true, items: [item("i1", "prompt", "go"), item("i2", "reply", "Done.")] }), id: PAST_GAMMA } },
  });
  await w.clock(2500);
  await stepOut(w);
  w.lists.sessions = [];
  w.lists.past = [pastRow(PAST_GAMMA, "/work/alpha", "the tide chart", 0)];
  for (const fn of w.win._l.focus) fn({});
  await w.clock(2100);
  assert.match(left(w), /closed/);
  await stepOut(w);
  assert.equal(w.loc.search, `?p=${PAST_GAMMA}`, "its past session, to read or resume");
  await stepOut(w);
  await w.press("S", { ctrlKey: true, shiftKey: true });
  await w.clock(1000);
  assert.equal(w.loc.search, `?p=${PAST_GAMMA}`);

  // Closed from its own screen: the list the page holds as you land has already lost it.
  const c = await mindful(t, {
    search: "?s=LA",
    sessions: [live("LA", "/work/alpha", { phase: "idle", sessionId: PAST_GAMMA })],
    past: [{ ...pastRow(PAST_GAMMA, "/work/alpha", "the tide chart", 0), liveId: "LA" }],
    states: { LA: { ...stateOf("LA", "/work/alpha", { phase: "idle" }), id: PAST_GAMMA } },
  });
  await c.clock(2500);
  c.lists.sessions = [];
  c.lists.past = [pastRow(PAST_GAMMA, "/work/alpha", "the tide chart", 0)];
  c.$("close").click();
  await settle();
  await c.clock(2100);
  assert.equal(c.screen(), "overview");
  await stepOut(c);
  assert.equal(c.loc.search, `?p=${PAST_GAMMA}`);

  // One in which nothing was said leaves nothing behind.
  const n = await mindful(t, { search: "?s=LB", sessions: [live("LB", "/work/beta", { phase: "idle" }), live("LC", "/work/gamma")], states: { LB: stateOf("LB", "/work/beta", { phase: "idle" }) } });
  await n.clock(2500);
  await stepOut(n);
  assert.equal(n.doc.activeElement, n.project("/work/beta").querySelector("a.go"));
  n.lists.sessions = [live("LC", "/work/gamma")];
  await n.clock(2100);
  assert.equal(n.project("/work/beta"), null, "its project has gone from the page");
  await n.press("S", { ctrlKey: true, shiftKey: true });
  await n.clock(500);
  assert.equal(n.screen(), "overview", "there is nothing to go back into");
});

test("a session that is not open any more: it is not called new, no restart is blamed for sure, and the cursor is on the conversation", async (t) => {
  const w = await mindful(t, { search: "?s=LA", sessions: [live("LA", "/work/alpha", { phase: "idle" })], states: { LA: stateOf("LA", "/work/alpha", { phase: "idle" }) } });
  await w.clock(2500);
  w.$("prompt").focus();
  w.lists.sessions = [];
  w.sources.filter((s) => !s.closed).at(-1).emit("error", {});
  for (let i = 0; i < 4; i++) await w.clock(2000);
  assert.equal(w.$("prompt").disabled, true);
  assert.equal(w.$("empty").hidden, true, "not: Nothing has been said yet. Type a message below.");
  assert.match(words(w, "now-say"), /is no longer running here: it was closed, or Undivided was started again\./);
  assert.match(w.doc.title, /^Not running - alpha/);
  assert.equal(w.doc.activeElement, w.$("log"));
});

test("Enter in the find box opens the only match, or the one that waits; with several and none waiting it goes to the first and opens nothing", async (t) => {
  const sessions = () => [live("LA", "/work/alpha", { phase: "idle" }), live("LB", "/work/beta", { phase: "waiting-on-you", waiting: 1, waitingFor: "Bash ls" }), live("LC", "/work/alps", { phase: "idle" })];
  const type = async (w, words) => {
    w.$("filter").focus();
    w.$("filter").value = words;
    w.$("filter").dispatchEvent(new Event("input"));
    await w.clock(300);
    await w.press("Enter");
    await w.clock(300);
  };
  const inside = (w) => new URLSearchParams(location.search).get("s") ?? new URLSearchParams(location.search).get("p") ?? "";
  let w = await mindful(t, { sessions: sessions() });
  await w.clock(2500);
  await type(w, "al");
  assert.equal(w.screen(), "overview", "two match and neither waits: nothing is opened");
  assert.ok(w.doc.activeElement.closest("li.project"), "the cursor is on the first of them");
  await type(w, "alps");
  assert.notEqual(w.screen(), "overview", "the only match is opened");
  assert.deepEqual(w.changes(), [], "and nothing is sent by it");
  w = await mindful(t, { sessions: sessions() });
  await w.clock(2500);
  await type(w, "");
  assert.equal(w.screen(), "session", "nothing typed: the one that waits is opened");
  assert.equal(inside(w), "LB");
  assert.deepEqual(w.changes(), []);
});

test("steps that are done fold to one line that says what they were; one that failed never does, and the line opens them", async (t) => {
  const step = (id, label, ok = true) => ({ id, type: "step", agentId: null, callId: id, label, detail: "", ok, result: "", ts: null });
  const items = [item("p", "prompt", "go"), step("s1", "Read a.js"), step("s2", "Read b.js"), step("s3", "Bash ls"), step("s4", "Bash npm test", false), step("s5", "Edit a.js"), item("r", "reply", "Done.")];
  const w = await mindful(t, { search: "?s=LA", sessions: [live("LA", "/work/alpha", { phase: "idle" })], states: { LA: stateOf("LA", "/work/alpha", { phase: "idle", items }) } });
  await w.clock(2500);
  const steps = () => w.$("items").querySelectorAll(".step");
  const lines = () => w.$("items").querySelectorAll("button.fold");
  assert.deepEqual(lines().map((b) => w.page.text(b)), ["3 steps: read 2, ran 1"]);
  assert.deepEqual(steps().map((n) => n.classList.contains("folded")), [true, true, true, false, false], "the failed one stands, and one step alone needs no fold");
  assert.equal(lines()[0].getAttribute("aria-expanded"), "false");
  lines()[0].click();
  assert.deepEqual([lines()[0].getAttribute("aria-expanded"), steps().some((n) => n.classList.contains("folded"))], ["true", false]);
  assert.deepEqual(w.changes(), []);
});

test("Esc on all projects clears what was typed to find one, and nothing else", async (t) => {
  const w = await mindful(t, { search: "?s=LA", sessions: [live("LA", "/work/alpha", { phase: "idle" })], states: { LA: stateOf("LA", "/work/alpha", { phase: "idle" }) } });
  await w.clock(2500);
  await stepOut(w);
  w.$("filter").value = "al";
  w.$("filter").focus();
  await w.press("Escape");
  assert.deepEqual([w.$("filter").value, w.screen()], ["", "overview"]);
  assert.match(left(w), /^You have left alpha\./, "what was left is still said: there is nothing to put away");
  await w.press("Escape");
  assert.match(left(w), /^You have left alpha\./);
});

test("the welcome: a connection that is saved and not in use is named, and the way back from the connections is the button they were opened from", async (t) => {
  const store = storeOf(t);
  await store.add({ kind: "openrouter", key: MADE_UP });
  const w = await mindful(t, { connections: store });
  w.answers.ready = () => ({ state: "signed_out", words: "Claude Code is not signed in." });
  for (const fn of w.win._l.focus) fn({});
  await w.clock(2500);
  assert.match(w.$("welcome-first").textContent, /^Claude Code is not signed in\. Or use OpenRouter, which is saved but not in use: choose it under Connections\.$/);
  w.$("welcome-connect").click();
  await settle();
  await w.press("Escape");
  await w.clock(200);
  assert.equal(w.doc.activeElement, w.$("welcome-connect"));
  w.$("welcome-connect").click();
  await settle();
  w.answers.ready = () => ({ state: "ready", words: null });
  await w.press("Escape");
  await w.clock(200);
  assert.equal(w.$("welcome-connect").closest(".welcome-need").hidden, true);
  assert.equal(w.doc.activeElement, w.$("welcome-begin"), "nothing is missing now, so that button is gone: the cursor is on the next one");
});

test("the settings: rows of what each thing is and what it is set to, the keys among them, in the order they are on the page, so Tab follows the eye", async (t) => {
  const w = await mindful(t, { sessions: [live("LA", "/work/alpha")] });
  await w.clock(2500);
  assert.deepEqual(w.$("ov-foot").children.map((n) => n.id || n.className || n.tagName.toLowerCase()), ["settings-title", "settings"]);
  assert.ok(w.$("ov-foot").querySelector(".settings").contains(w.$("ov-keys")) && w.$("ov-foot").querySelector(".settings").contains(w.$("full-ov")), "the keys and the full screen are rows as the rest are");
  assert.deepEqual(w.$("ov-foot").querySelectorAll(".setname").map((n) => n.textContent), ["Light", "Typeface", "Text size", "Width", "Density", "When a session needs you", "When you leave a project", "After ten minutes away", "Connection for new sessions", "Keys", "This window"]);
  for (const sel of w.$("ov-foot").querySelectorAll("select")) assert.ok(sel.getAttribute("aria-label"), "each says what it sets");
  for (const f of ["settings.css", "size.css"]) if (cssFiles().includes(f)) assert.doesNotMatch(fs.readFileSync(path.join(THEME, f), "utf8"), /\.(setrow|settings|ov-keys)[^{]*\{[^}]*[^-]order:/);
  w.$("ov-menu").click();
  await settle();
  assert.equal(w.doc.activeElement, w.$("ov-foot").querySelector("select"), "the cursor is on the first");
  await w.press("Escape");
  assert.equal(w.$("ov-foot").hidden, true);
  assert.equal(w.doc.activeElement, w.$("ov-menu"));
});

test("a made-up agent is named in one place in sight, and only when it is one: beside the column, or where there is no room under the words", async (t) => {
  const marks = (w) => w.doc.querySelectorAll(".fake-mark");
  assert.equal(marks(await mindful(t)).length, 0);
  const w = await mindful(t, { fakeAgent: true });
  assert.deepEqual([...new Set(marks(w).map((n) => n.textContent))], ["A made-up agent answers here. Nothing is sent to Claude."]);
  const flow = marks(w).filter((n) => n.classList.contains("flow"));
  assert.deepEqual(marks(w).filter((n) => !flow.includes(n)).map((n) => n.parentNode === w.doc.body), [true], "over every screen");
  assert.deepEqual(flow.map((n) => n.closest("#ov-col, #fresh")?.id), ["ov-col", "fresh"], "and in the flow of the two where a session is begun");
  const css = noComments(themeCss());
  assert.doesNotMatch(css, /(?<!body[^{},]*)\.fake-mark \{[^}]*display: none/, "never hidden everywhere");
  assert.match(css, /\.fake-mark\.flow \{ display: none; \}/);
  assert.match(css, /@media \(max-width: 70rem\), \(max-height: 700px\) \{\s*\.fake-mark:not\(\.flow\) \{ display: none; \}\s*\.fake-mark\.flow \{ display: block;/, "one or the other, never neither");
});

test("what was left is said whole at any width, and a notice pushes nothing of its own out of the window", () => {
  const css = noComments(themeCss());
  assert.doesNotMatch(css, /\.ov-left \{[^}]*(nowrap|ellipsis|line-clamp)/, "never cut");
  assert.match(css, /\.banners > \.banner, \.banners > \.heldq \{[^}]*max-height: 40vh; overflow-y: auto; display: flex; flex-wrap: wrap;/);
});

test("words in a script that runs from the right are laid out from the right: every place that shows a person's or an agent's words", async (t) => {
  const auto = (n) => n?.getAttribute("dir") === "auto";
  const w = await mindful(t, {
    search: "?s=LA",
    sessions: [live("LA", "/work/alpha", { phase: "idle", title: "\u05e9\u05dc\u05d5\u05dd" })],
    lines: { projects: { "/work/alpha": { next: { text: "\u05e9\u05dc\u05d5\u05dd", at: 1 } } }, sessions: {} },
    states: { LA: stateOf("LA", "/work/alpha", { phase: "idle", title: "\u05e9\u05dc\u05d5\u05dd", items: [item("i1", "prompt", "\u05e9\u05dc\u05d5\u05dd"), item("i2", "reply", "# \u05e9\u05dc\u05d5\u05dd\n\n\u05e9\u05dc\u05d5\u05dd\n\n- \u05e9\u05dc\u05d5\u05dd\n\n  \u05e9\u05dc\u05d5\u05dd\n\n> \u05e9\u05dc\u05d5\u05dd\n\n| \u05e9 |\n|---|\n| \u05dc |\n\n```\ncode\n```")] }) },
  });
  await w.clock(2500);
  for (const id of ["prompt", "here-title", "here-one", "moment-say", "moment-write", "fresh-text", "name-input"]) assert.ok(auto(w.$(id)), id);
  const items = w.$("items");
  assert.ok(auto(items.querySelector("pre.prose")), "what you asked");
  for (const tag of ["h3", "p", "ul", "blockquote", "th", "td"]) assert.ok(auto(items.querySelector(".md").querySelector(tag)), tag);
  for (const tag of ["ul", "blockquote"]) assert.equal(items.querySelector(".md").querySelector(tag).querySelector("p").getAttribute("dir"), null, `a paragraph in a ${tag} goes the way of the whole`);
  assert.equal(items.querySelector("pre.md-code").getAttribute("dir"), null, "code keeps its own");
  // The lines of a moment, and the line you left on the overview.
  await w.letter("b", {}, w.$("log"));
  assert.equal(kind(w), "again");
  assert.ok(w.$("moment").querySelector(".lines").querySelectorAll("p").every(auto) && auto(w.$("moment").querySelector(".lead")));
  await w.press("Escape");
  await stepOut(w);
  assert.ok(auto(w.project("/work/alpha").querySelector(".mine")));
});

test("a folder on Windows: its name, the way to it, and a folder inside it", async () => {
  const { folderName, folderSteps, folderInside, isWholePath } = await import(pathToFileURL(path.join(THEME, "..", "kit", "portfolio.js")).href);
  const { rootOf, isAside } = await import(pathToFileURL(path.join(THEME, "words.js")).href);
  assert.deepEqual(["C:\\Users\\me\\tide", "C:/Users/me/tide/", "\\\\server\\share\\tide", "/work/tide/", "/work/a\\b", "C:\\", "/", ""].map(folderName), ["tide", "tide", "tide", "tide", "a\\b", "C:\\", "/", "No folder recorded"]);
  assert.deepEqual(folderSteps("C:\\Users\\me").map((s) => s.path), ["C:\\", "C:\\Users", "C:\\Users\\me"]);
  assert.deepEqual(folderSteps("\\\\server\\share\\tide").map((s) => s.path), ["\\\\server\\share\\", "\\\\server\\share\\tide"]);
  assert.deepEqual(folderSteps("/a/b").map((s) => s.path), ["/", "/a", "/a/b"]);
  assert.deepEqual([folderInside("C:\\", "x"), folderInside("C:\\a", "x"), folderInside("/", "x"), folderInside("/a", "x")], ["C:\\x", "C:\\a\\x", "/x", "/a/x"]);
  assert.deepEqual(["/a", "C:\\a", "a/b", "~/a", ""].map(isWholePath), [true, true, false, false, false]);
  assert.equal(rootOf("C:\\work\\tide\\.claude\\worktrees\\one"), "C:\\work\\tide");
  assert.equal(isAside("C:\\Users\\me\\.undivided\\scratch\\scratch-1"), true);
  assert.equal(isAside("C:\\work\\scratch"), false);
});
