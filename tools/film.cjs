// Makes docs/images/film.webp: a short silent film of the page, with the made-up projects of --demo.
//
//   node tools/film.cjs <folder> [--encode]     needs Playwright with Chromium, and an ffmpeg with libwebp. Neither is a dependency.
//
// It starts the server and the demo as undivided.js does, with a home of its own in <folder>, and goes through one session with real keys and clicks.
// Two things differ from --demo: the tests of harbor-map run for WAIT minutes, so that there is something to wait for, and harbor-map has no older
// session, so that one click goes into it. The page's clock is the real one: the light is where it is after that long, and the film only leaves time
// out. The frames stay in <folder>; --encode makes the film again from them.
//
// A shot is one whole picture, and after it only the pixels that change (typing, words that arrive). An encoder of moving pictures left to itself
// breaks the dark into squares, and is no smaller.
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { pathToFileURL } = require("node:url");

const ROOT = path.resolve(__dirname, "..");
const OUT = process.argv[2] ? path.resolve(process.argv[2]) : null;
const WIDTH = 1040, HEIGHT = 680, SCALE = 1.5; // not much wider than a README shows it, so that the type can be read there
const WAIT = [3, 6, 9, 12]; // minutes of work at which the quiet view is seen again
const HERE = "Get slack water right, then stop";
const NEXT = "Look at three charts by eye";
const QUALITY = 98; // of the whole pictures: less, and there are bands in the dark
const SAME = 8; // a pixel that differs by less from the shot's first picture is the light on its way, and waits for the next shot

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function serve() {
  // Set before anything of the app is loaded: nothing of the person's own is read or written.
  const home = path.join(OUT, "home");
  fs.rmSync(home, { recursive: true, force: true });
  fs.mkdirSync(home, { recursive: true });
  for (const k of Object.keys(process.env)) if (/^(ANTHROPIC|CLAUDE|UNDIVIDED)_/.test(k)) delete process.env[k];
  Object.assign(process.env, { HOME: home, USERPROFILE: home, ANTHROPIC_API_KEY: "made-up" });
  const load = (file) => import(pathToFileURL(path.join(ROOT, file)));
  const { createAdapter } = await load("src/adapter/fake.js");
  const { createConnections } = await load("src/connections.js");
  const { startSessionServer } = await load("src/session/server.js");
  const demo = await load("src/adapter/demo.js");
  const root = demo.demoFolders(path.join(home, ".undivided", "demo"));
  await demo.demoLines(root);
  const ms = (WAIT.at(-1) + 0.5) * 60_000;
  const long = (run) => demo.demoTurn({ ...run, tool: (name, input, o) => run.tool(name, input, input.command === "npm test -- slack" ? { ...o, ms } : o) });
  const past = demo.demoPast(root).filter((p) => path.basename(p.cwd) !== "harbor-map");
  const connections = createConnections({ file: path.join(home, "connections.json") });
  const srv = await startSessionServer({ adapter: createAdapter({ connections, demo: long, past }), connections, fake: true, port: 0, host: "127.0.0.1" });
  demo.startDemo(srv.service, root);
  return srv;
}

/** Goes through the session, and leaves the frames and frames.json: [{ file, ms, cut }], `cut` where a shot begins. */
async function shoot() {
  const { chromium } = require("playwright");
  const frames = path.join(OUT, "frames");
  fs.rmSync(frames, { recursive: true, force: true });
  fs.mkdirSync(frames, { recursive: true });
  const srv = await serve();
  const asked = Date.now();
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: SCALE, colorScheme: "dark", reducedMotion: "no-preference" });
  page.on("pageerror", (e) => process.stderr.write(`page: ${e.message}\n`));

  const list = [];
  let cut = false;
  /** One frame, for `ms` of the film. The same picture as the one before only makes that one longer. */
  async function frame(ms, png = null) {
    png ??= await page.screenshot({ caret: "initial" });
    const last = list.at(-1);
    if (last && !cut && fs.readFileSync(path.join(OUT, last.file)).equals(png)) return void (last.ms += ms);
    const file = `frames/${String(list.length).padStart(4, "0")}.png`;
    fs.writeFileSync(path.join(OUT, file), png);
    list.push({ file, ms, cut });
    cut = false;
  }
  /** What is on the page for `ms`, as it goes. */
  async function film(ms) {
    const end = Date.now() + ms;
    for (let at = Date.now(); at < end;) {
      const png = await page.screenshot({ caret: "initial" });
      const now = Math.min(end, Date.now());
      await frame(now - at, png);
      at = now;
    }
  }
  /** A new shot: `act`, and once the page has settled the film goes on. */
  async function shot(name, act = async () => {}, settle = 1500) {
    await act();
    await page.mouse.move(WIDTH - 1, 1);
    await sleep(settle);
    process.stdout.write(`${(list.reduce((sum, f) => sum + f.ms, 0) / 1000).toFixed(1)} s  ${name}\n`);
    cut = true;
  }
  const allow = page.locator("#request").getByRole("button", { name: /^Allow/ }).first();
  const harbor = page.locator("#projects").getByText("harbor-map", { exact: true }).first();
  const title = (text) => page.locator("#ov-title").getByText(text).waitFor();

  try {
    // Before the film: the first request is allowed, and the line in the head is written.
    await page.goto(srv.origin);
    await title("harbor-map needs an answer.");
    await harbor.click();
    await allow.click();
    await page.fill("#here-one", HERE);
    await page.keyboard.press("Enter");
    await page.keyboard.press("Control+Shift+S");
    await title("harbor-map and tide-journal are at work.");

    await shot("the overview", () => page.reload(), 3000);
    await film(3600);
    await shot("into a project, at work", () => harbor.click());
    await film(5000);
    await shot("the quiet view", () => page.keyboard.press("Control+,"));
    await film(2400);
    for (const minutes of WAIT) {
      await sleep(asked + minutes * 60_000 + 8000 - Date.now());
      await shot(`${minutes} minutes`);
      await frame(minutes === WAIT.at(-1) ? 2200 : 1500);
    }
    await shot("a request", () => allow.waitFor({ timeout: 120_000 }), 2000);
    await frame(5200);
    await shot("allowed", () => allow.click(), 250);
    await film(4200);
    await shot("leaving", () => page.locator("#to-overview").click());
    await film(1400);
    for (const c of NEXT) {
      await page.keyboard.type(c);
      await frame(70);
    }
    await film(1600);
    await shot("the overview again", () => page.keyboard.press("Enter"));
    await frame(2700);
  } finally {
    fs.writeFileSync(path.join(OUT, "frames.json"), JSON.stringify(list));
    await browser.close();
    await srv.close();
  }
}

// ---- the film ---------------------------------------------------------------------------------------------------------------------------------

/** ffmpeg, from one buffer to another. */
function ffmpeg(input, ...args) {
  const r = spawnSync("ffmpeg", ["-v", "error", ...args, "-"], { input, maxBuffer: 1 << 28 });
  if (r.status !== 0) throw new Error(`ffmpeg: ${r.error?.message ?? r.stderr}`);
  return r.stdout;
}
const pixels = (file) => ffmpeg(undefined, "-i", file, "-f", "rawvideo", "-pix_fmt", "bgra");
/** A picture as WebP's own chunks, without the file around them. */
function webp(bgra, w, h, ...how) {
  const file = ffmpeg(bgra, "-f", "rawvideo", "-pix_fmt", "bgra", "-s", `${w}x${h}`, "-i", "-", "-c:v", "libwebp", "-pix_fmt", "bgra", "-compression_level", "6", ...how, "-f", "image2pipe");
  const kept = [];
  for (let at = 12; at < file.length;) {
    const size = 8 + file.readUInt32LE(at + 4), end = at + size + (size & 1);
    if (/^(VP8 |VP8L|ALPH)$/.test(file.toString("latin1", at, at + 4))) kept.push(file.subarray(at, end));
    at = end;
  }
  return Buffer.concat(kept);
}

/** What of `now` is not as in `shown`: { x, y, w, h, bgra }, clear where nothing changed. `shown` becomes `now` there. Null: nothing did. */
function change(shown, now, w, h) {
  const differs = (o) => Math.max(Math.abs(shown[o] - now[o]), Math.abs(shown[o + 1] - now[o + 1]), Math.abs(shown[o + 2] - now[o + 2])) >= SAME;
  let left = w, right = -1, top = h, foot = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (differs((y * w + x) * 4)) {
    left = Math.min(left, x);
    right = Math.max(right, x);
    top = Math.min(top, y);
    foot = y;
  }
  if (right < 0) return null;
  left &= ~1; // a frame begins at an even pixel
  top &= ~1;
  const at = { x: left, y: top, w: right - left + 1, h: foot - top + 1 };
  at.bgra = Buffer.alloc(at.w * at.h * 4);
  for (let y = 0; y < at.h; y++) for (let x = 0; x < at.w; x++) {
    const o = ((top + y) * w + left + x) * 4;
    if (differs(o)) now.copy(at.bgra, (y * at.w + x) * 4, o, o + 4), now.copy(shown, o, o, o + 4);
  }
  return at;
}

const chunk = (name, ...parts) => {
  const body = Buffer.concat(parts), head = Buffer.alloc(8);
  head.write(name, "latin1");
  head.writeUInt32LE(body.length, 4);
  return Buffer.concat([head, body, Buffer.alloc(body.length & 1)]);
};
const numbers = (bytes, ...all) => Buffer.concat(all.map((n) => { const b = Buffer.alloc(bytes); b.writeUIntLE(n, 0, bytes); return b; }));

function encode() {
  const list = JSON.parse(fs.readFileSync(path.join(OUT, "frames.json"), "utf8"));
  const w = WIDTH * SCALE, h = HEIGHT * SCALE;
  const made = []; // { at, ms, data, whole }
  let shown = null;
  for (const f of list) {
    const now = pixels(path.join(OUT, f.file));
    if (now.length !== w * h * 4) throw new Error(`${f.file} is not ${w} by ${h}`);
    const at = f.cut ? { x: 0, y: 0, w, h, bgra: now } : change(shown, now, w, h);
    if (f.cut) shown = Buffer.from(now);
    if (at) made.push({ at, ms: f.ms, whole: f.cut, data: f.cut ? webp(now, w, h, "-quality", String(QUALITY)) : webp(at.bgra, at.w, at.h, "-lossless", "1") });
    else made.at(-1).ms += f.ms;
  }
  const film = path.join(OUT, "film.webp");
  // https://developers.google.com/speed/webp/docs/riff_container: 0x12 is "moves, and has clear pixels"; a whole picture takes the place of what was
  // there (2), a change is laid over it (0). It begins again at its end.
  const body = [chunk("VP8X", numbers(4, 0x12), numbers(3, w - 1, h - 1)), chunk("ANIM", numbers(4, 0xff000000), numbers(2, 0)),
    ...made.map(({ at, ms, data, whole }) => chunk("ANMF", numbers(3, at.x / 2, at.y / 2, at.w - 1, at.h - 1, Math.round(ms)), numbers(1, whole ? 2 : 0), data))];
  const size = body.reduce((sum, b) => sum + b.length, 4);
  fs.writeFileSync(film, Buffer.concat([Buffer.from("RIFF"), numbers(4, size), Buffer.from("WEBP"), ...body]));
  process.stdout.write(`${film}: ${size + 8} bytes, ${(list.reduce((sum, f) => sum + f.ms, 0) / 1000).toFixed(1)} s, ${made.filter((m) => m.whole).length} shots, ${made.length} frames\n`);
}

(async () => {
  if (!OUT) throw new Error("usage: node tools/film.cjs <folder> [--encode]");
  if (!process.argv.includes("--encode")) await shoot();
  encode();
  process.exit(0);
})().catch((e) => {
  process.stderr.write(`${e.stack}\n`);
  process.exit(1);
});
