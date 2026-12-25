// Mindfulness's scene: a horizon, one light on it, and in the moments of a project its own low skyline. Nothing else is drawn. It is behind
// every screen, always in the same place, and the line the horizon makes is the line you write on (style.css puts every box's foot on --line-b).
//
// What the light does:
//   at rest      low and faint
//   at work      higher the longer it has been since you asked, too slowly to be seen moving
//   needs you    warm
//   over         it settles again
// The first thing drawn is the true state, at once. Only what changes while you are here is slow: `towards` takes the light there over
// minutes. Whatever the light does is said in words too, on the same screen; it adds nothing you could miss, and the page never explains it.
// It is worked out from the session's own times (lightOf, a pure function), so a page that is loaded again has the same light. Under
// reduced motion there is one light for everything, and it never moves.
//
// The light stands at the right edge of the column you read. Over the column itself it is held back (`room`), however long the agent has worked, so
// that every word there is legible; beside the column it is as strong as it is. While you only wait there is one sentence at the top and little under the
// line: there the light is held back only as far down as the words go (`foot`), and beside them on the water. A project's skyline (skylineOf) comes from
// its folder: at most 40 pixels high in a window 900 high, on the light's side, faded out before the text. It stands in the water too.
//
// Drawn in code on one canvas, in slices of 4 ms between frames, and only when it has changed: at most every STEP_MS while the light is on
// its way, every REDRAW_MS while the agent works, and never otherwise. When a moment opens or closes, the picture before it gives way to the new one in
// less than a second (moments.css, .scene.was), and not at all under reduced motion. Where there is no canvas the page's own ground is there, and every word
// is legible on it. Noise of less than one step is added, so the dark has no bands.

export const REDRAW_MS = 15_000;
export const STEP_MS = 5_000;
const RISE_MIN = 11; // minutes of work for about two thirds of the way up
const WARM_MS = 120_000; // a light that turns warm while you look takes this long
const SETTLE_MS = 300_000;
const REST = 0.16;
const SLICE_MS = 4;
const ON_WATER = 40; // what `room` is at most under the line, where small words always stand
const VEIL = 0.4, VEIL_NARROW = 0.64; // what style.css's veil takes away while you read; while you wait the scene has none, and the same is done here behind the words
const GONE_MS = 1000; // the picture that was there is taken away after this
const BESIDE = 300; // pixels beside the column over which the light comes into its own

const clamp01 = (x) => Math.max(0, Math.min(1, x));
const smooth = (x) => { const t = clamp01(x); return t * t * (3 - 2 * t); };
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);

/** How high the light is after `ms` of work: 0 (rest) to 1. */
export const riseOf = (ms) => 1 - Math.exp(-Math.max(0, ms) / 60_000 / RISE_MIN);

/**
 * The light that is true now. `stands`: the kit's word for where the session is (web/kit/stands.js); `began`: when what it works on, or worked on
 * last, was asked; `since`: when it came to stand as it does (both epoch ms, or null when it is not known). `still`: reduced motion.
 * @returns {{ level: number, warm: number }}
 */
export function lightOf({ stands = "closed", began = null, since = null, still = false } = {}, now = Date.now()) {
  if (still) return { level: 0.42, warm: stands === "waiting" ? 1 : 0 };
  const lift = (r) => REST + (1 - REST) * r;
  const up = (until) => (began === null ? 0 : riseOf(until - began));
  if (stands === "working") return { level: lift(up(now)), warm: 0 };
  if (stands === "waiting") return { level: lift(Math.max(0.5, up(since ?? now))), warm: 1 };
  if (since !== null && began !== null && now - since < SETTLE_MS) return { level: lift(up(since) * (1 - smooth((now - since) / SETTLE_MS))), warm: 0 };
  return { level: REST, warm: 0 };
}

/** From the light shown towards the true one, as far as `ms` allows: a change is seen over minutes, never as a switch. */
export function towards(shown, want, ms) {
  const step = (a, b, over) => a + Math.max(-ms / over, Math.min(ms / over, b - a));
  return { level: step(shown.level, want.level, SETTLE_MS), warm: step(shown.warm, want.warm, WARM_MS) };
}

// ---- the skyline ----------------------------------------------------------------------------------------------------------------------------

/** A stable hash of a string (FNV-1a), the same in every browser and on every day. */
export function hashOf(text) {
  let h = 0x811c9dc5;
  for (const c of String(text)) h = Math.imul(h ^ c.codePointAt(0), 0x01000193) >>> 0;
  h ^= h >>> 15;
  return Math.imul(h, 0x2c1b3c6d) >>> 0;
}

function generator(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Smooth noise along a line, in [0, 1], and the same with finer detail laid over it. */
function noiseLine(rand) {
  const v = Float32Array.from({ length: 256 }, () => rand());
  const one = (x) => {
    const i = Math.floor(x), f = x - i, t = f * f * (3 - 2 * f);
    return v[i & 255] * (1 - t) + v[(i + 1) & 255] * t;
  };
  return (x, fine = 1) => {
    let sum = 0, amp = 1, all = 0;
    for (let k = 0; k < fine; k++) {
      sum += one(x * 2 ** k + k * 37.3) * amp;
      all += amp;
      amp *= 0.5;
    }
    return sum / all;
  };
}

// The kinds of land: each gives the height (0 to 1) at `u`, how far along the skyline, in skyline heights. Few shapes, all of them far away and still:
// what one tells you is only which project this is.
const LANDS = {
  ridge: (n) => (u) => 0.1 + 0.88 * (1 - Math.abs(2 * n(u * 0.17, 2) - 1)) ** 1.6 * (0.6 + 0.42 * n(u * 1.1 + 40, 3)),
  hills: (n) => (u) => Math.max(0.12 + 0.82 * n(u * 0.2) ** 1.5, 0.08 + 0.56 * n(u * 0.31 + 90) ** 1.2),
  dunes: (n, r) => {
    const p = r(), long = 0.11 + r() * 0.05;
    return (u) => {
      const t = (((u * long + p + n(u * 0.09) * 0.45) % 1) + 1) % 1;
      return 0.07 + (0.3 + 0.62 * n(u * 0.12 + 9)) * (t < 0.72 ? (t / 0.72) ** 1.5 : (1 - (t - 0.72) / 0.28) ** 1.3);
    };
  },
  town: (n, r) => {
    // roofs on a low shore: each house with its own width, height and pitch, lanes between some, and one tower
    const houses = [], tower = 3.4 + r() * 3.6;
    let stood = false;
    for (let at = -4; at < 90;) {
      const tall = !stood && at > tower, w = tall ? 0.18 : 0.26 + r() * 0.42;
      stood ||= tall;
      houses.push({ from: at, w, h: tall ? 0.36 : 0.08 + r() * 0.15, pitch: tall ? 0.42 : r() < 0.25 ? 0.01 : 0.05 + r() * 0.07 });
      at += w + (r() < 0.22 ? 0.05 + r() * 0.9 : 0);
    }
    return (u) => {
      const k = houses.findLast((x) => x.from <= u), shore = 0.09 + 0.07 * n(u * 0.3);
      return k && u < k.from + k.w ? shore + k.h + k.pitch * (1 - Math.abs(((u - k.from) / k.w) * 2 - 1)) : shore;
    };
  },
  trees: (n, r) => {
    // the edge of a wood: many narrow crowns, close together, higher here and lower there, with a gap now and then
    const all = Array.from({ length: 560 }, (_, i) => ({ x: i * 0.13 + r() * 0.12, h: (0.16 + 0.78 * n(i * 0.034, 2)) * (0.8 + r() * 0.24), w: 0.1 + r() * 0.1 }));
    return (u) => {
      let h = 0.1 + 0.08 * n(u * 0.6);
      for (let i = Math.max(0, Math.floor(u / 0.13) - 3), to = Math.min(all.length, i + 7); i < to; i++) h = Math.max(h, all[i].h * (1 - (Math.abs(u - all[i].x) / all[i].w) ** 1.2 * 0.55 * (Math.abs(u - all[i].x) < all[i].w ? 1 : 9)));
      return h;
    };
  },
  islands: (n, r) => {
    const all = Array.from({ length: 14 }, (_, i) => ({ x: 1.6 + i * 4.6 + r() * 2.4, w: 1.1 + r() * 2, h: 0.14 + r() * r() * 0.62, lean: 0.5 + r() * 1.3 }));
    return (u) => all.reduce((h, k) => {
      const t = (u - k.x) / k.w;
      return t <= -1 || t >= 1 ? h : Math.max(h, k.h * Math.sin(((t + 1) / 2) ** k.lean * Math.PI) ** 1.25 * (0.72 + 0.5 * n(u * 0.9, 3)));
    }, 0);
  },
};

/** A project's land: which kind, from its folder. The same folder always has the same one. */
export const landOf = (cwd) => Object.keys(LANDS)[(hashOf(`${cwd}#land`) >>> 4) % Object.keys(LANDS).length];

/**
 * The skyline of a project: its height, 0 to 1, for `n` columns, each `step` of the skyline's own height wide.
 * @param {string | null} cwd
 * @returns {Float32Array}
 */
export function skylineOf(cwd, n, step) {
  const r = generator(hashOf(cwd ?? ""));
  const at = LANDS[landOf(cwd)](noiseLine(r), r);
  return Float32Array.from({ length: n }, (_, i) => clamp01(at(i * step)));
}

// ---- the picture ------------------------------------------------------------------------------------------------------------------------------

// `light` is the light itself, `air` what it does to the air a long way round it; `warm` and `warmAir` are the same when it is warm.
const DARK = {
  top: [10, 14, 20], sky: [35, 45, 56], water: [20, 26, 33], deep: [9, 12, 16], land: [6, 9, 13],
  light: [236, 239, 236], air: [168, 193, 212], warm: [255, 178, 112], warmAir: [255, 122, 62],
};
// Daylight: a warm air, near white overhead and a little deeper towards the horizon, so that the light has something to be brighter than.
const DAY = {
  top: [242, 237, 228], sky: [226, 217, 203], water: [214, 205, 190], deep: [238, 232, 221], land: [174, 164, 147],
  light: [255, 253, 246], air: [255, 246, 224], warm: [255, 226, 186], warmAir: [255, 196, 138],
};

// Cheap, stable noise for the dither and the water's surface: a table, walked with a stride that does not repeat across rows.
const NOISE = (() => {
  const rand = generator(0x9e3779b9);
  return Float32Array.from({ length: 65536 }, () => rand());
})();
const GRAIN = NOISE.map((v, i) => (v + NOISE[(i + 32771) & 65535] - 1) * 1.7);

let planned = null, plan = null; // the picture being drawn, and what is so for all its rows
/** What each column has of the light, worked out once for a picture; a pixel is then sums and products only. */
function columnsOf(p) {
  if (p === planned) return plan;
  const { w, line, x, level, warm, day, end = 0, foot = line } = p;
  const pal = day ? DAY : DARK;
  const wide = Math.max(120, w * (0.09 + 0.17 * level)), core = 70 + 110 * level;
  const line1 = () => new Float32Array(w);
  const c = {
    pal, light: mix(pal.light, pal.warm, warm), air: mix(pal.air, pal.warmAir, warm), tall: 50 + 185 * level,
    // In the dark the light is added to what is there. In daylight there is little room above: what is there is drawn towards the light.
    power: day ? 0.55 + 1.15 * level : 0.1 + 0.9 * level,
    across: line1(), near: line1(), rim: line1(), acrossWater: line1(), free: line1(), freeWater: line1(), path: line1(),
    lane: Float32Array.from({ length: w + 1 }, (_, d) => Math.exp(-((d / (core * 0.62)) ** 1.5))), // its path on the water, by the distance from the middle
  };
  const beside = foot < line && w - end >= 200; // while you wait the words under the line are short (wait.css): beside them the water has all of its light
  for (let i = 0; i < w; i++) {
    const d = Math.abs(i - x);
    c.across[i] = 1 / (1 + (d / wide) ** 2);
    c.near[i] = Math.exp(-((d / core) ** 1.35));
    c.rim[i] = 1 / (1 + (d / (core * 1.5)) ** 2);
    c.acrossWater[i] = c.across[i] ** 2;
    c.free[i] = smooth((i - end) / BESIDE);
    c.freeWater[i] = beside ? smooth((i - end + 120) / 120) : c.free[i];
  }
  planned = p;
  return (plan = c);
}

/**
 * Rows `from` to `to` of the picture, into `data` (RGBA, `w` wide). A pure function of what it is given.
 * @param {{ w: number, h: number, line: number, x: number, level: number, warm: number, day: boolean, land?: Float32Array | null, end?: number, room?: number, foot?: number }} p in CSS
 *   pixels: `line` the horizon's row, `x` where the light stands; `land`: the skyline's height over the line at each column, already faded out; `end` where the column you
 *   read ends, and `room` the most the light adds over it in the dark, of 255 (style.css, --room); `foot`: the row under which nothing is written over the line, where the
 *   light needs no holding back (while you only wait: a sentence at the top, and then nothing), and `veil` how much the picture is darkened down to there
 */
export function paintRows(data, p, from, to) {
  const { w, h, line, x, day, land = null, room = Infinity, foot = line, veil = 0 } = p;
  const c = columnsOf(p);
  const { pal, tall, power, path, lane, rim } = c;
  const [c0, c1, c2] = c.light, [a0, a1, a2] = c.air, [d0, d1, d2] = pal.land, [t0, t1, t2] = pal.top;
  const held = !day && room < Infinity; // dark words on a light page lose nothing to the light
  for (let j = from; j < to; j++) {
    const above = j < line;
    const dy = Math.abs(j + 0.5 - line);
    const o = j * w * 4;
    let base, g1, g2, g3 = 0, bend = 1;
    if (above) {
      base = mix(pal.top, pal.sky, Math.exp(-dy / (h * 0.24)));
      g1 = Math.exp(-dy / tall) * 0.46 * power;
      g2 = Math.exp(-dy / (tall * 0.3)) * 0.52 * power;
      g3 = Math.exp(-dy / 5) * 0.22 * power; // where air and water meet
    } else {
      const t = clamp01(dy / (h - line));
      base = mix(pal.water, pal.deep, Math.sqrt(t));
      // still water: the light lies on it, narrower and dimmer, with a trace of the surface that grows towards you
      const ripple = NOISE[(Math.floor(dy / (1 + t * 2.2)) * 131) & 65535];
      g1 = Math.exp(-dy / (tall * 0.55)) * 0.17 * power;
      g2 = Math.exp(-dy / (tall * 0.5)) * 0.44 * power * (1 - (0.08 + 0.5 * t) * ripple);
      bend = 1.15 - (0.2 + 0.45 * t) * ripple;
    }
    // held back where words are: over the line down to `foot`, and under it always
    const clear = above && foot < line ? smooth((j - foot) / Math.min(260, (line - foot) * 0.7)) : 0;
    const most = (above ? room : Math.min(room, ON_WATER)) / 255;
    let n = (j * 7919) & 65535;
    const shore = above && land !== null && dy < 48;
    const mirror = !above && land !== null && dy < 48; // and what stands on the shore stands in the water too, dimly
    const haze = 0.94 - 0.3 * Math.exp(-dy / 7); // at the skyline's foot, so that it stands in the air and not on it
    const dim = above && !day ? veil * (1 - clear) : 0;
    const [b0, b1, b2] = base;
    const wideOf = above ? c.across : c.acrossWater, freeOf = above ? c.free : c.freeWater;
    let nearOf = c.near;
    if (!above) {
      nearOf = path;
      for (let i = 0; i < w; i++) path[i] = lane[Math.min(w, Math.abs(i - x) * bend | 0)];
    }
    for (let i = 0; i < w; i++) {
      let ga = wideOf[i] * g1, gl = nearOf[i] * g2 + rim[i] * g3;
      if (held && clear < 1 && freeOf[i] < 1) {
        const g = ga + gl, some = most / (most + g); // never more than `most`, and close to all of it where that is little
        const f = some + (1 - some) * (1 - (1 - freeOf[i]) * (1 - clear));
        ga *= f;
        gl *= f;
      }
      if (mirror) {
        const cover = clamp01(land[i] * 1.1 - dy + 0.5) * 0.62;
        ga *= 1 - cover;
        gl *= 1 - cover;
      }
      const grain = GRAIN[n];
      n = (n + 1) & 65535;
      const k = o + i * 4;
      let r, q, b;
      if (day) {
        const ma = ga > 1 ? 1 : ga, ml = gl > 1 ? 1 : gl;
        r = b0 + ma * (a0 - b0);
        q = b1 + ma * (a1 - b1);
        b = b2 + ma * (a2 - b2);
        r += ml * (c0 - r);
        q += ml * (c1 - q);
        b += ml * (c2 - b);
      } else {
        r = b0 + ga * a0 + gl * c0;
        q = b1 + ga * a1 + gl * c1;
        b = b2 + ga * a2 + gl * c2;
        if (dim > 0) {
          const m = dim * (1 - freeOf[i]);
          r += (t0 - r) * m;
          q += (t1 - q) * m;
          b += (t2 - b) * m;
        }
      }
      if (shore) {
        const cover = clamp01(land[i] - dy + 0.5);
        if (cover > 0) {
          const m = cover * haze;
          r += (d0 - r) * m;
          q += (d1 - q) * m;
          b += (d2 - b) * m;
        }
      }
      data[k] = r + grain;
      data[k + 1] = q + grain;
      data[k + 2] = b + grain;
      data[k + 3] = 255;
    }
  }
}

/** The skyline for a window: heights in pixels for each column, none to the left of the light, risen in full a little to the right of it. */
export function shoreOf(cwd, { w, h, x }) {
  const tallest = Math.min(40, h * 0.0445);
  // where there is no room beside the column (a phone), the last third of the window
  const on = ((hashOf(`${cwd}#shore`) >>> 5) % 90) - 25; // not every shore begins at the same place
  const from = w - x < 140 ? w * 0.6 : x - 20 + on, full = w - x < 140 ? w * 0.82 : x + 120 + on;
  const line = skylineOf(cwd, w, 1 / tallest);
  const shore = line.map((v, i) => v * tallest * smooth((i - from) / (full - from)));
  const top = shore.reduce((a, v) => Math.max(a, v), 0), least = tallest * 0.45; // a land that lies low just where the window ends would not be one to know a project by
  return top > 0 && top < least ? shore.map((v) => (v * least) / top) : shore;
}

/**
 * The scene on its canvas. It is drawn at once, before anything is known, as at rest; and again as soon as it is told what is so.
 * @param {Document} document
 * @param {HTMLCanvasElement} canvas
 * @param {{ edge?: () => number | null, foot?: () => number | null }} [page] asked with each drawing: `edge`, where the column you read ends, in pixels from the left; `foot`,
 *   while you only wait, how far down the words over the line go, else null
 */
export function createScene(document, canvas, { edge = () => null, foot = () => null } = {}) {
  const view = document.defaultView ?? globalThis;
  const ctx = canvas?.getContext?.("2d", { alpha: false }) ?? null;
  let want = { cwd: null, stands: "closed", began: null, since: null, land: false };
  let shown = null; // the light as it was drawn last, and when
  let shownAt = 0;
  let drawn = "", drawnPlace = "";
  let job = 0;
  let timer = null;
  const still = () => Boolean(view.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches);
  const style = () => view.getComputedStyle(document.documentElement);

  let was = null;
  /** What is there now stays for a moment over what comes, and fades (moments.css). */
  function giveWay() {
    if (!canvas.after || document.hidden) return;
    was?.remove();
    const old = (was = document.createElement("canvas"));
    Object.assign(old, { className: "scene was", width: canvas.width, height: canvas.height });
    old.setAttribute("aria-hidden", "true");
    old.getContext("2d")?.drawImage(canvas, 0, 0);
    canvas.after(old);
    setTimeout(() => old.remove(), GONE_MS);
  }

  /** Draws, when what would be drawn is not what is there. `jump`: the true light at once. */
  function draw(jump = false) {
    if (!ctx || (document.hidden && !jump)) return;
    const now = Date.now();
    const target = lightOf({ ...want, still: still() }, now);
    shown = jump || shown === null || still() ? target : towards(shown, target, now - shownAt);
    shownAt = now;
    const onItsWay = Math.abs(shown.warm - target.warm) > 0.004 || Math.abs(shown.level - target.level) > 0.004;
    clearTimeout(timer);
    timer = null;
    if (onItsWay || (!still() && (want.stands === "working" || (want.since !== null && now - want.since < SETTLE_MS)))) timer = setTimeout(draw, onItsWay ? STEP_MS : REDRAW_MS);

    const w = Math.max(1, Math.round(view.innerWidth)), h = Math.max(1, Math.round(view.innerHeight)); // one sample to a CSS pixel: a scene with one edge needs no more, on any screen
    const css = style();
    const below = parseFloat(css.getPropertyValue("--line-b")) || 150;
    const at = edge();
    const end = Math.round(at === null ? w * 0.74 : at);
    const x = Math.round(Math.min(end + 36, w * 0.86)); // a little past the last letter
    const line = h - Math.round(below);
    const words = foot(); // in steps, so that a sentence a little longer than the last one changes nothing
    const waits = words === null ? {} : { foot: Math.min(line, Math.ceil((words + 16) / 48) * 48), veil: w <= 704 ? VEIL_NARROW : VEIL };
    const p = { w, h, line, x, end, ...waits, room: parseFloat(css.getPropertyValue("--room")) || 26, level: Math.round(shown.level * 400) / 400, warm: Math.round(shown.warm * 200) / 200, day: css.colorScheme === "light" };
    const land = want.land && want.cwd !== null ? want.cwd : null;
    const key = JSON.stringify([p, land]);
    if (key === drawn) return;
    const place = JSON.stringify([w, h, x, p.foot, p.day, land]);
    const other = drawn !== "" && (jump || place !== drawnPlace) && !still(); // another picture, and not the same light a little higher
    drawn = key;
    drawnPlace = place;
    canvas.dataset.level = String(p.level);
    canvas.dataset.warm = String(p.warm);
    p.land = land === null ? null : shoreOf(land, p);
    const mine = ++job;
    const image = ctx.createImageData(w, h);
    const first = canvas.width !== w || canvas.height !== h; // nothing of this size is there yet: this one in one go
    let row = 0;
    const step = () => {
      if (mine !== job) return;
      const until = view.performance.now() + (first ? 1000 : SLICE_MS);
      do {
        paintRows(image.data, p, row, Math.min(h, row + 24));
        row += 24;
      } while (row < h && view.performance.now() < until);
      if (row < h) return void setTimeout(step, 0);
      if (first) Object.assign(canvas, { width: w, height: h });
      else if (other) giveWay();
      ctx.putImageData(image, 0, 0);
    };
    step();
  }

  let resizing = null;
  view.addEventListener?.("resize", () => {
    clearTimeout(resizing);
    resizing = setTimeout(() => draw(true), 60);
  });
  view.matchMedia?.("(prefers-color-scheme: light)")?.addEventListener?.("change", () => draw(true));
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) draw(true); // you did not see it change: it is as it is
  });
  draw(true);

  return {
    /**
     * What is so now: `cwd` the project, `stands`, `began` and `since` as lightOf has them, `land` whether its skyline shows. Another
     * project, or the first that is known of this one, is there at once; what changes in the one you are looking at goes there slowly.
     */
    set(next) {
      const was = want;
      want = { ...want, ...next };
      if (["cwd", "stands", "began", "since", "land"].every((k) => was[k] === want[k])) return;
      const known = was.known && was.cwd === want.cwd && (was.began !== null || want.began === null); // when it began can be told a moment after the rest
      want.known = true;
      if (known && was.land === want.land && was.stands === want.stands && timer !== null) return; // only its times: with the next drawing
      draw(!known);
    },
    /** The look changed (daylight, the width of the text, a panel beside it): the same light, drawn again now. */
    draw: () => draw(),
    get light() {
      return shown;
    },
  };
}
