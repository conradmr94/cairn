// The page laid out by a real browser: what no stand-in for one can say. In a window made four times as large, in the largest words, in the system's own
// colours: the way on is in sight, and what belongs together stands together. That nothing lies over anything else is layout-overlap.test.js.
import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { sleep } from "./helpers.js";
import { box, layoutPage, skip } from "./layout-page.js";

test("laid out by a browser", { skip, timeout: 480_000 }, async (t) => {
  const { open } = await layoutPage(t);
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

  await t.test("before a session is connected to claude.ai: the press takes nothing until the end was in sight, and all of it is on one page where there is room", async (st) => {
    for (const [width, height, look, fits] of [[1280, 800, {}, true], [390, 844, {}, false], [640, 400, { size: "larger" }, false], [320, 256, {}, false]]) {
      const { page, go } = await open(st, width, height, look);
      await go("connect");
      await sleep(400);
      const what = `${width}x${height}`;
      const shut = () => page.locator("#moment-press").isDisabled();
      assert.equal(await shut(), !fits, what);
      const first = await page.locator("#moment-say").boundingBox();
      assert.ok(first.y >= 0 && first.y + first.height <= height, `${what}: it opens at its first words, ${JSON.stringify(first)}`);
      if (!fits) assert.equal(await page.locator("#moment-press").evaluate((n) => getComputedStyle(n).opacity), "1", `${what}: a shut press can be read`);
      const last = page.locator("#moment .lines > *").last();
      for (let i = 0; i < 12 && (await shut()); i++) {
        if (await page.locator("#moment .below").isVisible()) await page.locator("#moment .below").click();
        else await page.evaluate(() => (document.getElementById("moment").scrollTop += 120)); // the lowest window is one page that scrolls
        await sleep(60);
      }
      assert.equal(await shut(), false, what);
      const [end, room] = [await last.boundingBox(), await box(page, height < 381 ? "#moment" : "#moment .above")];
      assert.ok(end.y + end.height <= room.bottom + 2, `${what}: the end is in sight`);
      assert.equal(await page.evaluate(() => document.activeElement.id), "moment-say", what);
    }
  });

  await t.test("a phone: the word for a session on claude.ai is beside More, in one row", async (st) => {
    const { page, go } = await open(st, 390, 844);
    await go("work");
    await page.evaluate(() => ["on-claude-ai", "quiet"].forEach((id) => (document.getElementById(id).hidden = false)));
    const [more, word, quiet] = [await box(page, "#tray-toggle"), await box(page, "#on-claude-ai"), await box(page, "#quiet")];
    assert.ok(word.left > more.right && word.right <= 390 && word.top === more.top && quiet.top === more.top && quiet.right <= 390, JSON.stringify([more, word, quiet]));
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
