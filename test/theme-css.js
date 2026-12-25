// The page's stylesheets, for the tests that read them: all of them, one after the other, in the order the page links them (the cascade).
// A stylesheet that is in the folder and not linked, linked twice, or linked and not there, fails whichever test asked.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const THEME = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "web", "mindfulness");

/** The names of the page's stylesheets, in the order index.html links them. */
export function cssFiles() {
  const page = fs.readFileSync(path.join(THEME, "index.html"), "utf8");
  const linked = [...page.matchAll(/<link rel="stylesheet" href="\/web\/mindfulness\/([\w-]+\.css)">/g)].map((m) => m[1]);
  const marks = page.match(/<link rel="icon" type="image\/svg\+xml" href="data:image\/svg\+xml,/g) ?? [];
  assert.equal(marks.length, 1, "the page has one mark, and it is written in the page");
  assert.equal(linked.length, page.match(/<link\b/g).length - 1, "every other link is one of the page's own stylesheets");
  assert.deepEqual([...linked].sort(), fs.readdirSync(THEME).filter((f) => f.endsWith(".css")).sort(), "every stylesheet in web/mindfulness/ is linked, once");
  return linked;
}

/** What they say, as one sheet. */
export const themeCss = () => cssFiles().map((f) => fs.readFileSync(path.join(THEME, f), "utf8")).join("\n");
