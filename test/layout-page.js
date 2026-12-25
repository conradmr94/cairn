// What the tests that lay the page out in a real browser share (layout.test.js, layout-overlap.test.js): the browser, a running Undivided with the
// made-up agent of --demo, and a window on it with its screens by name. Only where Playwright and its Chromium are on this computer already (they
// are no dependency of Undivided's); elsewhere those tests are passed over, and say so.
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
export const skip = browser ? false : "no Playwright with Chromium here";

/** Starts Undivided for the test `t`, which closes the browser too. open(t, width, height, look?) -> { page, go, screens }: a window; go(name) opens a screen. */
export async function layoutPage(t) {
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
      connect: async () => (await screens.more(), await page.click("#tray-claude-ai button"), await page.waitForSelector("#moment .lines > *")),
    };
    const go = async (name) => {
      await screens[name]();
      await look();
      await sleep(500);
      assert.deepEqual(errors, [], name);
    };
    return { page, go, screens: Object.keys(screens) };
  }
  return { open };
}

export const box = (page, sel) => page.evaluate((s) => document.querySelector(s).getBoundingClientRect().toJSON(), sel);
