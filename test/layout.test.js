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

test("laid out by a browser", { skip, timeout: 480_000 }, async (t) => {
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

  await t.test("where several others wait their number stands right beside what they need", async (st) => {
    for (const [width, look] of [[1280, {}], [390, {}], [390, { face: "dyslexia", size: "larger" }]]) {
      const { page, go } = await open(st, width, 844, look);
      await page.route("**/api/sessions", async (r) => {
        const had = await r.fetch();
        const rows = await had.json();
        const more = ["a-long-name-for-one", "a-long-name-for-two", "a-long-name-for-three"].map((n) => ({ ...rows[0], id: n, title: n, cwd: `/w/${n}`, phase: "waiting", waiting: 1, ended: false }));
        return r.fulfill({ response: had, json: [...rows.filter((s) => path.basename(s.cwd) !== "harbor-map"), ...more] });
      });
      await go("work");
      const seen = await page.evaluate(() => {
        const words = (sel) => {
          const n = document.createRange();
          n.selectNodeContents(document.querySelector(sel));
          return n.getBoundingClientRect();
        };
        const who = document.querySelector("#elsewhere .who");
        return { who: who.textContent, cut: who.scrollWidth - who.clientWidth, gap: words("#elsewhere .needs").left - words("#elsewhere .who").right, letter: parseFloat(getComputedStyle(who).fontSize) };
      });
      assert.ok(seen.who === "3 others" && seen.cut <= 1 && seen.gap > 0 && seen.gap < seen.letter * 0.6, `${width}: ${JSON.stringify(seen)}`);
    }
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

  await t.test("where a panel lies over the conversation it has the room of it, also while a request waits; the way back to the request answers nothing", async (st) => {
    for (const [width, height, look] of [[390, 844, {}], [390, 844, { face: "dyslexia", size: "larger" }], [820, 1180, {}]]) {
      const { page, go } = await open(st, width, height, look);
      const sent = [];
      await page.route("**/answer", (r) => (sent.push(r.request().postData()), r.fulfill({ status: 500, body: "{}" })));
      for (const [name, key] of [["#side", "x"], ["#tray", "c"], ...(width === 390 && !look.size ? [["#side", "d"], ["#side", "f"], ["#side", "a"]] : [])]) {
        await go("request");
        await page.focus("#log").catch(() => {});
        await page.evaluate((k) => (k === "c" ? document.getElementById("tray-toggle") : document.querySelector(`.panel-btn[aria-keyshortcuts="${k.toUpperCase()}"]`)).click(), key);
        await sleep(300);
        const [panel, foot] = [await box(page, name), await box(page, "#foot")];
        const what = `${width} ${look.size ?? ""} ${key}: ${Math.round(panel.top)} to ${Math.round(panel.bottom)}`;
        assert.ok(panel.height > height * 0.4, what);
        assert.ok(panel.bottom <= foot.top + 1, `${what}, and the foot is under it`);
        assert.equal(await page.locator("#request button.allow").isVisible(), false, `${what}: no answer beside a request out of sight`);
        assert.equal(await page.locator("#request-title").isVisible(), false);
        await page.locator("#request .readback").dblclick({ position: { x: 12, y: 15 } });
        await sleep(100);
        assert.deepEqual(sent, [], `${what}: a double click`);
        assert.equal(await page.locator("#request button.allow").isVisible(), true);
        assert.equal(await page.locator(name).isVisible(), false);
      }
    }
  });

  await t.test("the note about another session is whole over a request", async (st) => {
    const { page, go } = await open(st, 1280, 800);
    await go("request");
    const note = await page.evaluate(() => {
      const n = document.getElementById("elsewhere-note");
      n.hidden = false;
      return [n.clientHeight, n.scrollHeight];
    });
    assert.ok(note[0] >= note[1] && note[0] > 60, JSON.stringify(note));
  });

  await t.test("a step that failed says so whole, beside a command of any length, and so does its reason", async (st) => {
    for (const [width, look] of [[390, {}], [390, { face: "dyslexia", size: "larger" }], [1280, {}]]) {
      const { page, go } = await open(st, width, 844, look);
      await go("work");
      const seen = await page.evaluate(() => {
        // as the kit draws one (session.js)
        const span = (cls, text) => Object.assign(document.createElement("span"), { className: cls, textContent: text });
        const step = Object.assign(document.createElement("details"), { className: "item step" });
        step.dataset.status = "failed";
        const summary = document.createElement("summary");
        summary.append(span("st", "Failed:"), span("label", "Running node tools/check.js data/2024-12.csv --strict --report=long --fail-fast --no-colour"), span("why", "Exit code 1"));
        step.append(summary);
        document.getElementById("items").append(step);
        const lines = (n) => new Set([...n.getClientRects()].map((r) => Math.round(r.top))).size;
        const [st, , why] = summary.children;
        const words = document.createRange();
        words.selectNodeContents(st);
        return { cut: words.getBoundingClientRect().right - st.getBoundingClientRect().right, over: getComputedStyle(st).overflowX, why: Math.max(lines(why), Math.round(why.getBoundingClientRect().height / parseFloat(getComputedStyle(why).lineHeight))) };
      });
      assert.ok(seen.cut <= 1, `${width}: ${JSON.stringify(seen)}`);
      assert.equal(seen.why, 1, `${width}: a short reason is whole on one line ${JSON.stringify(seen)}`);
    }
  });

  await t.test("a file that is opened on a phone has the width of the panel, none of its lines is cut, and the way back is over it", async (st) => {
    for (const [width, side] of [[390, null], [1280, 384]]) {
      const { page, go } = await open(st, width, 844);
      await go("work");
      if (side) await page.evaluate((w) => (document.getElementById("session-screen").dataset.sideW = "", document.getElementById("session-screen").style.setProperty("--side-w", `${w}px`)), side);
      await page.evaluate(() => document.getElementById("panel-files").click());
      await page.getByRole("button", { name: "README.md" }).click();
      await page.waitForSelector(".files-line");
      const [view, body, pane] = [await box(page, "#files-view"), await box(page, "#side-files"), await page.evaluate(() => [document.getElementById("files-view").scrollWidth, document.getElementById("files-view").clientWidth])];
      assert.ok(view.width >= body.width - 2, `${width}: ${view.width} of ${body.width}`);
      assert.ok(pane[0] <= pane[1] + 1, `${width}: ${pane}`);
      assert.equal(await page.locator("#files-tree").isVisible(), false);
      await page.locator("#files-back").click();
      assert.equal(await page.locator("#files-tree").isVisible(), true);
      assert.equal(await page.evaluate(() => document.activeElement.textContent), "README.md");
    }
    const { page, go } = await open(st, 1600, 900);
    await go("work");
    await page.evaluate(() => document.getElementById("panel-files").click());
    await page.getByRole("button", { name: "README.md" }).click();
    await page.waitForSelector(".files-line");
    assert.deepEqual([await page.locator("#files-tree").isVisible(), await page.locator("#files-back").isVisible()], [true, false], "with room for both, both");
  });

  await t.test("on the overview the project that waits is in sight under the large sentence, in every face and size and with long names", async (st) => {
    const { page, go } = await open(st, 390, 844);
    await go("request"); // it waits by now
    const long = { "harbor-map": "customer-notifications-gateway-service", "kiln-log": "infrastructure-provisioning-and-billing-reconciliation" };
    let names = null;
    await page.route("**/api/sessions", async (r) => {
      const had = await r.fetch();
      const rows = await had.json();
      if (names) for (const s of rows) if (names[path.basename(s.cwd)]) Object.assign(s, { cwd: path.join(path.dirname(s.cwd), names[path.basename(s.cwd)]), phase: "waiting", waiting: 1, ended: false });
      return r.fulfill({ response: had, json: rows });
    });
    for (names of [null, long]) {
      await go("overview");
      await page.waitForSelector('li.project[data-stands="waiting"]');
      for (const [width, height] of [[390, 844], [768, 1024], [1280, 720], [1366, 768], [1440, 900], [1920, 1080], [640, 400], [844, 390]]) {
        await page.setViewportSize({ width, height });
        for (const face of ["reading", "system", "dyslexia"]) for (const size of ["small", "medium", "large", "larger"]) for (const [wide, density] of [["narrow", "spacious"], ["medium", "comfortable"]]) {
          const seen = await page.evaluate(async (look) => {
            Object.assign(document.documentElement.dataset, look);
            const drawn = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
            await drawn(); // which asks for the face
            if (document.fonts.status === "loading") await document.fonts.ready.then(drawn);
            const above = document.querySelector("#ov-col .above");
            const row = document.querySelector("li.project");
            const end = Math.max(...[...row.querySelector("a.go").children].map((n) => n.getBoundingClientRect().bottom));
            const title = document.getElementById("ov-title");
            return { stands: row.dataset.stands, under: end - (above.getBoundingClientRect().bottom - parseFloat(getComputedStyle(above).paddingBottom)), scrolled: above.scrollTop, title: title.textContent, big: parseFloat(getComputedStyle(title).fontSize) - parseFloat(getComputedStyle(document.body).fontSize) };
          }, { face, size, width: wide, density });
          const what = `${width}x${height} ${face} ${size} ${wide} ${density}: ${JSON.stringify(seen)}`;
          assert.ok(seen.stands === "waiting" && seen.scrolled === 0 && seen.under <= 1, what);
          assert.ok(seen.big > 0, `and it is still the largest thing there: ${what}`);
          if (size === "medium" && face === "reading" && !names) assert.match(seen.title, /The rest can wait\.|stopped by an error\./, `where there is room nothing is left out: ${what}`);
        }
      }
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
