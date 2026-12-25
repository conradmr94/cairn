// The page laid out by a real browser: what no stand-in for one can say. In a window made four times as large, in the largest words, in the system's own
// colours: nothing lies over anything else, and the way on is in sight. Only where Playwright and its Chromium are on this computer already
// (they are no dependency of Undivided's); elsewhere it is passed over, and says so. The agent is the made-up one of --demo.
import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { sleep, tempRoot, waitFor } from "./helpers.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
/** Playwright, from this project's folder or from beside npm's own global packages. */
function playwright() {
  const places = [import.meta.url, path.join(process.execPath, "../../lib/node_modules/x.js"), ...(process.env.NODE_PATH ?? "").split(path.delimiter).filter(Boolean).map((p) => path.join(p, "x.js"))];
  for (const from of places) {
    try {
      return createRequire(from)("playwright");
    } catch {}
  }
  return null;
}
const pw = playwright();
const browser = await pw?.chromium.launch().catch(() => null);
const skip = browser ? false : "no Playwright with Chromium here";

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

test("laid out by a browser", { skip, timeout: 240_000 }, async (t) => {
  t.after(() => browser.close());
  const home = tempRoot(t);
  const child = spawn(process.execPath, [path.join(ROOT, "undivided.js"), "--demo", "--no-open", "--foreground", "--port", "0"], { stdio: ["ignore", "pipe", "ignore"], env: { PATH: process.env.PATH, HOME: home, USERPROFILE: home, ANTHROPIC_API_KEY: "made-up" } });
  const closed = new Promise((r) => child.on("close", r));
  t.after(() => (child.kill("SIGTERM"), closed));
  let out = "";
  child.stdout.setEncoding("utf8").on("data", (d) => (out += d));
  await waitFor(() => /http:\/\/127\.0\.0\.1:\d+\//.test(out), { timeoutMs: 15000 });
  const base = /http:\/\/127\.0\.0\.1:\d+\//.exec(out)[0];

  /** A window, in a look. `go` opens a screen by name and waits until it has come. */
  async function open(t, width, height, { face = null, size = null, ...context } = {}) {
    const c = await browser.newContext({ viewport: { width, height }, reducedMotion: "reduce", ...context });
    t.after(() => c.close());
    const page = await c.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(base);
    const rowOf = async (name) => {
      for (let i = 0; i < 100; i++) {
        const row = (await (await page.request.get(`${base}api/sessions`)).json()).find((s) => path.basename(s.cwd) === name);
        if (row?.phase === "waiting" || (row && name !== "harbor-map")) return row;
        await sleep(100);
      }
      throw new Error(`${name} never came`);
    };
    const look = () => page.evaluate(([f, s]) => {
      if (f) document.documentElement.dataset.face = f;
      if (s) document.documentElement.dataset.size = s;
    }, [face, size]);
    const letter = async (key) => {
      await page.focus("#log");
      await page.keyboard.press(key);
      await sleep(900);
    };
    const screens = {
      overview: () => page.goto(base),
      day: async () => (await screens.overview(), await page.click("#close-day")),
      settings: async () => (await screens.overview(), await page.click("#ov-menu")),
      new: async () => (await screens.overview(), await page.click("#new-session")),
      request: async () => (await page.goto(`${base}?s=${(await rowOf("harbor-map")).id}`), await page.waitForSelector("#request:not([hidden])")),
      work: async () => (await page.goto(`${base}?s=${(await rowOf("tide-journal")).id}`), await page.waitForSelector("#items > *")),
      wait: async () => (await screens.work(), await letter("w")),
      terminal: async () => (await screens.work(), await letter("x")),
      more: async () => (await screens.work(), await letter("c")),
    };
    const go = async (name) => {
      await screens[name]();
      await look();
      await sleep(500);
      assert.deepEqual(errors, [], name);
    };
    return { page, go, screens: Object.keys(screens) };
  }
  const box = (page, sel) => page.evaluate((s) => document.querySelector(s).getBoundingClientRect().toJSON(), sel);

  for (const [what, width, height, look] of [["400%", 320, 256, {}], ["400% of a small window", 360, 225, {}], ["a phone in the largest words", 390, 844, { face: "dyslexia", size: "larger" }], ["200% in the largest words", 1280, 640, { face: "dyslexia", size: "larger" }]]) {
    await t.test(`${what}: no control lies over another on any screen`, async (st) => {
      const w = await open(st, width, height, look);
      for (const name of w.screens) {
        await w.go(name);
        assert.deepEqual(await w.page.evaluate(overlaps), [], name);
      }
    });
  }

  await t.test("400%: a request is one page that scrolls, with the answers after what is asked, and all of it can be reached", async (st) => {
    const { page, go } = await open(st, 320, 256);
    await go("request");
    const [diff, foot] = [await box(page, "#request .request-body"), await box(page, "#request .request-foot")];
    assert.ok(foot.top >= diff.bottom - 1, "the answers are under the change, not over it");
    await page.locator("#request button.allow").first().scrollIntoViewIfNeeded();
    const allow = await box(page, "#request button.allow");
    assert.ok(allow.top >= 0 && allow.bottom <= 256);
    assert.equal(await page.locator("#here-one").isVisible(), false);
  });

  await t.test("the way back from the quiet view is in the window, whatever the words are set in", async (st) => {
    for (const [width, height] of [[390, 844], [390, 664], [1280, 640]]) {
      const { page, go } = await open(st, width, height, { face: "dyslexia", size: "larger" });
      await go("wait");
      const back = await page.getByRole("button", { name: "Back to the work" }).boundingBox();
      assert.ok(back && back.y + back.height <= height, `${width}x${height}: ${JSON.stringify(back)}`);
    }
  });

  await t.test("the first large line is at one height on every screen", async (st) => {
    const { page, go } = await open(st, 1440, 900);
    const tops = {};
    for (const [name, sel] of [["overview", "#ov-title"], ["day", "#moment .say"], ["settings", "#settings-title"], ["request", "#request h2"], ["wait", "#moment .say"]]) {
      await go(name);
      tops[name] = Math.round((await box(page, sel)).top);
    }
    assert.equal(new Set(Object.values(tops)).size, 1, JSON.stringify(tops));
  });

  await t.test("the terminal's line is at the height of the line you write on", async (st) => {
    const { page, go } = await open(st, 1440, 900);
    await go("terminal");
    const [line, box2] = [await box(page, "#terminal-input"), await box(page, ".promptform")];
    assert.ok(Math.abs(line.bottom - box2.bottom) <= 2, `${line.bottom} and ${box2.bottom}`);
  });

  await t.test("a notice at the top moves the page down; it covers none of it", async (st) => {
    const { page, go } = await open(st, 1280, 720);
    await go("work");
    await page.evaluate(() => {
      document.getElementById("restarted").hidden = false;
      document.getElementById("restarted").textContent = "A notice of some length.";
    });
    const [notice, head] = [await box(page, "#restarted"), await box(page, ".head")];
    assert.ok(notice.height > 20 && head.top >= notice.bottom - 1, `${notice.bottom} and ${head.top}`);
    assert.ok((await box(page, "#session-screen")).bottom <= 721, "and the foot stays in the window");
  });

  await t.test("what waits elsewhere is read by name on a phone in the largest words", async (st) => {
    const { page, go } = await open(st, 390, 844, { face: "dyslexia", size: "larger" });
    await go("work");
    const [who, needs] = [await box(page, "#elsewhere .who"), await box(page, "#elsewhere .needs")];
    assert.ok(who.width >= 80 && needs.right <= 390, JSON.stringify([who.width, needs.right]));
  });

  await t.test("a phone in the largest words: a name in the large sentence stays in the window, and the comma after a choice stands beside its last line", async (st) => {
    const { page, go } = await open(st, 390, 844, { face: "dyslexia", size: "larger" });
    await page.getByText("lighthouse-api", { exact: true }).first().click();
    await page.waitForSelector("#moment .say .whole");
    await page.evaluate(() => Object.assign(document.documentElement.dataset, { face: "dyslexia", size: "larger" }));
    await sleep(500);
    const name = await box(page, "#moment .say .whole");
    assert.ok(name.right <= 390 - 20, `the name ends at ${name.right}`);
    const normal = await open(st, 390, 844);
    for (const w of [{ page, go }, normal]) {
      await w.go("new");
      const [choice, comma] = [await box(w.page, "#fresh .does > select"), await box(w.page, "#fresh .does > span")];
      assert.ok(choice.height > 40 && comma.top > choice.top + choice.height / 2, JSON.stringify([choice, comma]));
    }
  });

  await t.test("the cursor on a request is a bar in the margin beside what it asks, and no line under the words", async (st) => {
    for (const [width, height] of [[1440, 900], [390, 844]]) {
      const { page, go } = await open(st, width, height);
      await go("request");
      await page.keyboard.press("Control+.");
      const seen = await page.evaluate(() => {
        const h2 = document.querySelector("#request h2");
        const bar = getComputedStyle(h2, "::before");
        return { under: getComputedStyle(h2).textDecorationLine, bar: bar.borderLeftWidth, left: h2.getBoundingClientRect().left + parseFloat(bar.left), text: h2.getBoundingClientRect().left, box: document.querySelector("#prompt").getBoundingClientRect().left };
      });
      assert.deepEqual([seen.under, seen.bar], ["none", "2px"]);
      assert.ok(seen.left >= 2 && seen.text - seen.left >= 14, JSON.stringify(seen));
      assert.equal(Math.round(seen.text), Math.round(seen.box), "and the words stay on the one left edge");
    }
  });

  await t.test("on a page over the overview the light is at rest: it is of no project", async (st) => {
    const { page, go } = await open(st, 1100, 760);
    const light = () => page.evaluate(() => document.querySelector("canvas.scene").toDataURL());
    await go("request"); // it waits: the light on the overview is warm
    await go("overview");
    const before = await light();
    await page.click("#ov-menu");
    await sleep(1500);
    assert.notEqual(await light(), before);
  });

  await t.test("in the system's own colours there is no picture, and the lines are lines", async (st) => {
    const { page, go } = await open(st, 1100, 760, { forcedColors: "active" });
    await go("overview");
    const seen = await page.evaluate(() => ({ scene: getComputedStyle(document.querySelector(".scene")).display, line: getComputedStyle(document.querySelector("#ov-col .sill"), "::after").borderBottomStyle }));
    assert.deepEqual(seen, { scene: "none", line: "solid" });
  });
});
