// The page laid out by a real browser: in no window, look or screen does a control lie over another, and none is wider than the window.
// A file of its own, so that it runs beside layout.test.js.
import { test } from "node:test";
import assert from "node:assert/strict";
import { layoutPage, skip } from "./layout-page.js";

/** Every two controls in sight that lie over one another, by name. What is covered by something solid, or faded out under the head, is not in sight. */
function overlaps() {
  const inSight = (n) => {
    const s = getComputedStyle(n);
    const r = n.getBoundingClientRect();
    if (r.width < 2 || r.height < 2 || s.visibility === "hidden" || n.closest("[hidden], .sr")) return null;
    const b = { l: r.left, t: r.top, r: r.right, b: r.bottom };
    for (let p = n.parentElement; p; p = p.parentElement) {
      const c = getComputedStyle(p);
      if (c.overflowY === "visible") continue;
      const q = p.getBoundingClientRect();
      const fade = p.id === "log" && c.maskImage !== "none" ? document.querySelector(".head").getBoundingClientRect().bottom : 0;
      Object.assign(b, { l: Math.max(b.l, q.left), t: Math.max(b.t, q.top, fade), r: Math.min(b.r, q.right), b: Math.min(b.b, q.bottom) });
    }
    return b.r - b.l > 2 && b.b - b.t > 2 ? b : null;
  };
  const name = (n) => `${n.id ? `#${n.id} ` : ""}${(n.getAttribute("aria-label") || n.textContent || n.placeholder || "").trim().slice(0, 30)}`;
  const all = [...document.querySelectorAll("button, input, select, textarea, summary")].map((n) => [n, inSight(n)]).filter(([, b]) => b);
  const out = [];
  all.forEach(([a, x], i) => {
    for (const [b, y] of all.slice(i + 1)) {
      const w = Math.min(x.r, y.r) - Math.max(x.l, y.l);
      const h = Math.min(x.b, y.b) - Math.max(x.t, y.t);
      if (a.contains(b) || b.contains(a) || w <= 2 || h <= 3) continue;
      const at = document.elementsFromPoint(Math.max(x.l, y.l) + w / 2, Math.max(x.t, y.t) + h / 2);
      const [first, last] = [a, b].map((n) => at.findIndex((o) => n === o || n.contains(o))).sort((p, q) => p - q);
      if (first < 0 || at.slice(first, last).some((o) => o.contains(a) !== o.contains(b) && /^rgb\(/.test(getComputedStyle(o).backgroundColor))) continue;
      out.push(`${name(a)} and ${name(b)}`);
    }
  });
  if (document.documentElement.scrollWidth > innerWidth) out.push(`the page is ${document.documentElement.scrollWidth} wide`);
  return out;
}

test("no control lies over another, laid out by a browser", { skip, timeout: 480_000 }, async (t) => {
  const { open } = await layoutPage(t);
  for (const [what, width, height, look] of [["400%", 320, 256, {}], ["400% of a small window", 360, 225, {}], ["a phone in the largest words", 390, 844, { face: "dyslexia", size: "larger" }], ["200% in the largest words", 1280, 640, { face: "dyslexia", size: "larger" }]]) {
    await t.test(`${what}: no control lies over another on any screen`, async (st) => {
      const w = await open(st, width, height, look);
      for (const name of w.screens) {
        await w.go(name);
        assert.deepEqual(await w.page.evaluate(overlaps), [], name);
      }
    });
  }
});
