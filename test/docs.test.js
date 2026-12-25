// The documents: what they point to is there, and what they say of the page can be found on it.
//
//   D1  every link between the documents leads to a file that is there, and to a heading that is in it
//   D2  every picture in docs/ is used by a document, but for the one a maintainer gives to GitHub to show beside a link (docs/images/social.png)
//   D3  no note to self is left in them: the only comments are the ones a maintainer acts on at launch (LAUNCH)
//   D4  the guide's words for controls are words of the page, and its tables of keys have every key the page lists
//   D5  the version is one version, and the changelog has it
//
// That the links work in an installed copy too is test/package.test.js.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { documents, linksOf, headingsOf } from "./doc-links.js";
import { mindful, live, settle } from "./mindful-page.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (name) => fs.readFileSync(path.join(ROOT, name), "utf8");
/** The files under a folder, by their path from the repository. */
const under = (dir) => fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? under(`${dir}/${e.name}`) : [`${dir}/${e.name}`]));

test("every link between the documents leads somewhere, and every picture in docs/ is used", () => {
  const all = documents(ROOT);
  for (const name of ["README.md", "SECURITY.md", "docs/guide.md", "docs/references.md"]) assert.ok(all.includes(name), name);
  const bad = [];
  const used = new Set();
  for (const from of all) for (const link of linksOf(from, read(from))) {
    used.add(link.file);
    if (!fs.existsSync(path.join(ROOT, link.file))) bad.push(`${from}: ${link.href} is not there`);
    else if (link.heading && !headingsOf(read(link.file)).has(link.heading)) bad.push(`${from}: ${link.href} has no such heading`);
  }
  assert.deepEqual(bad, []);
  // A picture is of the demo, and its words for one who cannot see it say so.
  for (const from of all) for (const [, alt, to] of read(from).replace(/<!--[\s\S]*?-->/g, "").matchAll(/!\[([^\]]*)\]\((?!https?:)([^)]+)\)/g)) assert.match(alt, /made up/, `${from}: ${to}`);
  const pictures = under("docs").filter((f) => /\.(png|jpe?g|gif|svg|webp|mp4)$/.test(f) && !f.startsWith("docs/plans/"));
  assert.deepEqual(pictures.filter((f) => !used.has(f)), ["docs/images/social.png"], "pictures no document shows");
  for (const f of pictures) assert.ok(fs.statSync(path.join(ROOT, f)).size < 1_300_000, `${f} is small enough to load with the page`);
});

test("no note to self is left in the documents", () => {
  for (const name of documents(ROOT)) {
    const notes = [...read(name).matchAll(/<!--([\s\S]*?)-->/g)].map((m) => m[1].trim());
    assert.deepEqual(notes.filter((n) => !n.startsWith("LAUNCH:")), [], name);
  }
});

/** A part of the guide, from its heading to the next one of its level or above. */
function part(guide, heading) {
  const level = heading.match(/^#+/)[0].length;
  const from = guide.indexOf(`\n${heading}\n`);
  assert.ok(from >= 0, `the guide has ${heading}`);
  const rest = guide.slice(from + heading.length + 2);
  const end = rest.search(new RegExp(`^#{1,${level}} `, "m"));
  return end < 0 ? rest : rest.slice(0, end);
}

test("the guide's words for controls are on the page", () => {
  const guide = read("docs/guide.md");
  const page = under("web").filter((f) => /\.(js|html)$/.test(f)).map(read).join("\n").replace(/^\s*(\/\/|\*|\/\*).*$/gm, "").replace(/\s+\/\/ .*$/gm, "");
  const bold = ["## Using it", "## Continue on claude.ai (beta)", "### Adding and choosing", "### Models"].flatMap((h) => [...part(guide, h).matchAll(/\*\*([^*]+)\*\*/g)].map((m) => m[1]));
  assert.ok(bold.length > 20, "the guide names them in bold");
  // A control's words begin a text of the page: "Carry over: ..." is one, and so is >Settings<.
  const isOn = (words) => ['"', "`", ">"].some((q) => page.includes(q + words));
  assert.deepEqual([...new Set(bold)].filter((words) => !isOn(words)), []);
});

test("the documents say that a session on claude.ai is stored there, that it is off until it is switched on, and that it is a beta", () => {
  const text = (name) => read(name).replace(/\s+/g, " ");
  assert.ok(text("README.md").includes("If you connect a session to claude.ai, Claude Code also stores that conversation there. That is off until you switch it on, one session at a time."));
  assert.ok(text("CONTRIBUTING.md").includes("Nothing connects a session to claude.ai except a person's confirmed press."));
  assert.match(text("SECURITY.md"), /Undivided cannot see a file being read from there/);
  assert.match(text("SECURITY.md"), /your earlier conversations in it, long outputs, and Claude's notes/);
  assert.match(read("CHANGELOG.md"), /^- Beta: .*claude\.ai/m);
  const guide = part(read("docs/guide.md"), "## Continue on claude.ai (beta)");
  for (const words of ["Anthropic stores a copy under your Claude account", "read any file in the session's folder, `.env` files too", "your earlier conversations in this folder", "does not say whether that worked", "`Read(~/.claude/projects/**)`", "Move, then Continue in project", "Require trusted devices", "while it was off are run when you connect again", '"Read(.env)"', "disableRemoteControl", "Remote Control"]) assert.ok(guide.includes(words), words);
  assert.ok(!/\b(sync|the cloud)\b/i.test(guide), "it is claude.ai, by its name");
});

test("the guide's tables of keys have every key that the page lists", () => {
  const html = read("web/mindfulness/index.html");
  const guide = part(read("docs/guide.md"), "### Keys");
  const rows = (text) => new Set([...text.matchAll(/^\| ([^|]+) \|/gm)].flatMap(([, cell]) => cell.split(", ").map((k) => k.replaceAll("`", "").trim())));
  const split = guide.indexOf("On the page of projects:");
  assert.ok(split > 0, "one part for a project and one for the list of projects");
  const listed = (id) => {
    const at = html.indexOf(`id="${id}"`);
    const list = html.slice(at, html.indexOf("</dl>", at));
    return [...list.matchAll(/<dt>(.*?)<\/dt>/g)].flatMap(([, dt]) => dt.split("</kbd>, <kbd>").map((k) => k.replace(/<[^>]+>/g, "").trim()));
  };
  const inProject = listed("tray-keys"), onList = listed("ov-keys");
  assert.ok(inProject.length > 14 && onList.length > 5, "the page's lists were found");
  const has = rows(guide);
  assert.deepEqual(inProject.filter((k) => !has.has(k)), [], "in a project");
  const hasOnList = rows(guide.slice(split));
  assert.deepEqual(onList.filter((k) => !hasOnList.has(k) && k !== "Ctrl+Shift+S"), [], "on the list of projects");
  assert.ok(has.has("Ctrl+Shift+S"));
  for (const k of ["r", "t"]) assert.ok(has.has(k), `${k}, which the page says elsewhere`);
});

test("t opens Tasks as a does, with the cursor in the panel, where Esc closes it and stops nothing", async (t) => {
  const w = await mindful(t, { search: "?s=LA", sessions: [live("LA", "/work/alpha")] });
  await w.clock(500);
  for (const key of ["a", "t"]) {
    w.$("log").focus();
    assert.equal(await w.letter(key), true);
    await settle();
    assert.equal(w.$("side").dataset.panel, "tasks", key);
    assert.equal(w.$("statuspanel").open, true, "what the panel holds is open: it has no line to open it by");
    assert.ok(w.doc.activeElement === w.$("side-title"), `${key}: the cursor is on the panel's title`);
    assert.equal(await w.press("Escape"), true);
    assert.equal(w.$("side").hidden, true);
    w.$("log").focus();
    await w.letter(key);
    await w.letter(key);
    assert.equal(w.$("side").hidden, true, `${key} again closes it`);
  }
  assert.deepEqual(w.changes(), [], "nothing was sent to the session");
});

test("one version, and the changelog has it", () => {
  const { version } = JSON.parse(read("package.json"));
  const lock = JSON.parse(read("package-lock.json"));
  assert.deepEqual([lock.version, lock.packages[""].version], [version, version]);
  assert.equal(read("CHANGELOG.md").match(/^## (\d+\.\d+\.\d+)/m)?.[1], version);
});
