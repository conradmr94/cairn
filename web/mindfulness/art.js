// Mindfulness's cover art: a calm picture for each project, drawn as SVG with createElementNS. The art carries the project's
// colour: the same hue rises through the room behind its sessions, tints your own words there, and glows at the window's edge
// when one of them waits on you.
//
// Deterministic: everything about a picture (its hue, its composition, every position and size) comes from the project's folder
// path, so a project always looks the same, on every visit and every machine. Nothing here is random at run time.
//
//   artFor(cwd)                 -> { hue, rgb, composition, seed }   what the picture for that folder is made of
//   hueOf(cwd)                  -> "r,g,b"                         the project's colour, for the room and the edge glow
//   askedInkOf(cwd)             -> "#rrggbb"                       a pale tint of it, for your own words inside the project
//   drawArt(document, cwd, { detail }) -> SVGElement | null         the picture (null where the document cannot make SVG)
//   grainLayer(document)        -> SVGElement | null               the page's grain: a fine, still noise laid over everything
//
// The grain is built here, as SVG, instead of as an image: the page loads nothing but its own scripts and stylesheet.

const NS = "http://www.w3.org/2000/svg";

/**
 * The hues, chosen to sit together on the navy ground: soft, a little desaturated, of a similar lightness, so no project shouts.
 * Each is the bright end of its picture; the picture fades from it into the ground.
 */
export const HUES = Object.freeze([
  { name: "apricot", rgb: [244, 186, 128] },
  { name: "coral", rgb: [238, 146, 118] },
  { name: "sea", rgb: [110, 196, 178] },
  { name: "lavender", rgb: [172, 156, 232] },
  { name: "sky", rgb: [122, 168, 238] },
  { name: "sand", rgb: [224, 198, 130] },
  { name: "sage", rgb: [154, 202, 150] },
  { name: "rose", rgb: [226, 150, 182] },
  { name: "lagoon", rgb: [94, 180, 212] },
  { name: "heather", rgb: [196, 146, 204] },
]);

/**
 * The kinds of picture. Each is a few calm shapes in the project's one hue, never a busy scene:
 *   contour  the level lines of a surface with two or three rounded hills, as on a map
 *   stones   a cairn at dusk: a pile of stones on open ground, lit from one side
 *   tide     the sun going down over still water
 */
export const COMPOSITIONS = Object.freeze(["contour", "stones", "tide"]);

const GROUND = [18, 24, 54]; // the art's own ground: a touch lighter than the page, so a cover reads as a surface
const DEEP = [10, 15, 34];
const CREAM = [255, 246, 236];

/** FNV-1a, 32 bits: a stable number for a string. */
export function hashOf(text) {
  let h = 0x811c9dc5;
  const s = String(text ?? "");
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** A small seeded generator (mulberry32): the same seed gives the same numbers, in [0, 1). */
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

/** What the picture for a folder is made of. A project with no recorded folder has a picture too, always the same one. */
export function artFor(cwd) {
  const key = typeof cwd === "string" && cwd.trim() ? cwd.replace(/\/+$/, "") : "(no folder)";
  const seed = hashOf(key);
  const hue = seed % HUES.length;
  const composition = COMPOSITIONS[(hashOf(`${key}#shape`) >>> 3) % COMPOSITIONS.length];
  return { hue, rgb: HUES[hue].rgb, composition, seed };
}

/** The project's colour as "r,g,b", for a custom property the stylesheet reads (rgba(var(--room), a)). */
export function hueOf(cwd) {
  return artFor(cwd).rgb.join(",");
}

const mix = (a, b, t) => a.map((v, i) => Math.round(v * (1 - t) + b[i] * t));
const rgb = (c) => `rgb(${c[0]},${c[1]},${c[2]})`;
const r2 = (n) => Math.round(n * 100) / 100;

/** A pale tint of a hue: the ink of your own words inside a project. Pale enough to read at 7:1 on the room (a test holds it). */
export function tintOf(hue) {
  return `#${mix(hue, CREAM, 0.42).map((v) => v.toString(16).padStart(2, "0")).join("")}`;
}

/** The tint of a folder's hue, as "#rrggbb". */
export function askedInkOf(cwd) {
  return tintOf(artFor(cwd).rgb);
}

const W = 100, H = 86; // the field every picture is drawn in, sliced to fill whatever box holds it

let made = 0; // ids inside the pictures (gradients) are unique on the page

/**
 * The level lines of a surface, as path data, one string for each level from the lowest up. Traced with marching squares on a
 * grid, so lines never cross and the saddle between two hills comes out as it does on a map. Kept by seed: the overview is drawn
 * again whenever anything changes, and the lines for a folder never do.
 */
const linesKept = new Map();
function levelLines(seed, levels, step) {
  const key = `${seed}:${levels}:${step}`;
  const kept = linesKept.get(key);
  if (kept) return kept;
  const rand = generator(seed);
  const hills = [
    { x: 30 + rand() * 20, y: 30 + rand() * 18, a: 1, sx: 20 + rand() * 8, sy: 15 + rand() * 6 },
    { x: 62 + rand() * 24, y: 46 + rand() * 24, a: 0.62 + rand() * 0.2, sx: 15 + rand() * 6, sy: 13 + rand() * 6 },
    { x: 8 + rand() * 20, y: 64 + rand() * 16, a: 0.4 + rand() * 0.2, sx: 13 + rand() * 6, sy: 11 + rand() * 4 },
  ];
  const tilt = (rand() - 0.5) * 0.9, ct = Math.cos(tilt), st = Math.sin(tilt);
  const height = (x, y) => {
    let v = 0;
    for (const k of hills) {
      const dx = (x - k.x) * ct + (y - k.y) * st, dy = (y - k.y) * ct - (x - k.x) * st;
      v += k.a * Math.exp(-(dx * dx) / (k.sx * k.sx) - (dy * dy) / (k.sy * k.sy));
    }
    return v;
  };
  const pad = 2, nx = Math.ceil(W / step) + 2 * pad, ny = Math.ceil(H / step) + 2 * pad;
  const grid = [];
  for (let j = 0; j <= ny; j++) {
    const row = new Float64Array(nx + 1);
    for (let i = 0; i <= nx; i++) row[i] = height((i - pad) * step, (j - pad) * step);
    grid.push(row);
  }
  const paths = [];
  for (let l = 1; l <= levels; l++) {
    const v = 0.06 + (l / levels) * 0.9;
    let d = "";
    const at = (i, j, i2, j2) => {
      const a = grid[j][i], b = grid[j2][i2], t = (v - a) / (b - a);
      return `${r2((i + (i2 - i) * t - pad) * step)} ${r2((j + (j2 - j) * t - pad) * step)}`;
    };
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        const c = (grid[j][i] > v ? 8 : 0) | (grid[j][i + 1] > v ? 4 : 0) | (grid[j + 1][i + 1] > v ? 2 : 0) | (grid[j + 1][i] > v ? 1 : 0);
        if (c === 0 || c === 15) continue;
        const T = () => at(i, j, i + 1, j), R = () => at(i + 1, j, i + 1, j + 1), B = () => at(i, j + 1, i + 1, j + 1), L = () => at(i, j, i, j + 1);
        const seg = (a, b) => { d += `M${a}L${b}`; };
        if (c === 1 || c === 14) seg(L(), B());
        else if (c === 2 || c === 13) seg(B(), R());
        else if (c === 3 || c === 12) seg(L(), R());
        else if (c === 4 || c === 11) seg(T(), R());
        else if (c === 6 || c === 9) seg(T(), B());
        else if (c === 7 || c === 8) seg(L(), T());
        else if (c === 5) { seg(L(), T()); seg(B(), R()); }
        else { seg(L(), B()); seg(T(), R()); }
      }
    }
    paths.push(d);
  }
  const out = { paths, summit: [r2(hills[0].x), r2(hills[0].y)] };
  linesKept.set(key, out);
  return out;
}

/**
 * One stone's outline, as path data: a flattish rounded form through a dozen points, each pushed in or out a little so no two
 * stones match, a little flatter underneath where it rests, drawn as one smooth closed curve (Catmull-Rom through the points).
 */
function stonePath(cx, cy, w, ht, rot, rand) {
  const N = 12, n = 2.3 + rand() * 0.5;
  const p1 = rand() * 6.28, p2 = rand() * 6.28, a1 = 0.04 + rand() * 0.05, a2 = 0.02 + rand() * 0.03;
  const cr = Math.cos(rot), sr = Math.sin(rot), pts = [];
  for (let k = 0; k < N; k++) {
    const a = (k / N) * Math.PI * 2, c = Math.cos(a), si = Math.sin(a);
    const wob = 1 + a1 * Math.sin(a * 2 + p1) + a2 * Math.sin(a * 3 + p2) + (rand() - 0.5) * 0.05;
    const x = Math.sign(c) * Math.pow(Math.abs(c), 2 / n) * (w / 2) * wob;
    const y = Math.sign(si) * Math.pow(Math.abs(si), 2 / n) * (ht / 2) * wob * (si > 0 ? 0.86 : 1.06);
    pts.push([cx + x * cr - y * sr, cy + x * sr + y * cr]);
  }
  let d = `M${r2(pts[0][0])} ${r2(pts[0][1])}`;
  for (let k = 0; k < N; k++) {
    const p0 = pts[(k - 1 + N) % N], pa = pts[k], pb = pts[(k + 1) % N], p3 = pts[(k + 2) % N];
    d += `C${r2(pa[0] + (pb[0] - p0[0]) / 6)} ${r2(pa[1] + (pb[1] - p0[1]) / 6)} ${r2(pb[0] - (p3[0] - pa[0]) / 6)} ${r2(pb[1] - (p3[1] - pa[1]) / 6)} ${r2(pb[0])} ${r2(pb[1])}`;
  }
  return `${d}Z`;
}

/**
 * The picture for a folder: an <svg> sliced to fill whatever box holds it, hidden from screen readers. `detail`: false for a
 * small card (fewer lines, no haze, no grain: they would not be seen at that size, and cost drawing). Null where the document
 * cannot make SVG elements (a page stand-in): the box is then left plain.
 * @param {Document} document
 * @param {string | null} cwd
 * @param {{ detail?: boolean }} [options]
 */
export function drawArt(document, cwd, { detail = true } = {}) {
  if (typeof document.createElementNS !== "function") return null;
  ensureDefs(document);
  const { rgb: hue, seed, composition } = artFor(cwd); // a project has one picture, the same wherever it is shown
  const s = (tag, attrs = {}, ...kids) => {
    const node = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) if (v !== null && v !== undefined) node.setAttribute(k, String(v));
    for (const kid of kids) if (kid) node.append(kid);
    return node;
  };
  const svg = s("svg", { viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: "xMidYMid slice", "aria-hidden": "true", focusable: "false", class: "art-svg" });
  const defs = s("defs");
  svg.append(defs);
  /** A top-to-bottom wash between colours, as a fill. */
  const wash = (...stops) => {
    const id = `mf-wash-${++made}`;
    defs.append(s("linearGradient", { id, x1: 0, y1: 0, x2: 0, y2: 1 }, ...stops.map(([offset, colour]) => s("stop", { offset, "stop-color": rgb(colour) }))));
    return `url(#${id})`;
  };
  const light = mix(hue, CREAM, 0.55);

  switch (composition) {
    case "contour": {
      svg.append(s("rect", { width: W, height: H, fill: wash([0, mix(GROUND, hue, 0.1)], [1, GROUND]) }));
      const levels = detail ? 12 : 5;
      const { paths, summit } = levelLines(seed, levels, detail ? 1 : 2);
      paths.forEach((d, i) => {
        const l = i + 1, index = detail && l % 4 === 0; // every fourth line is heavier, as on a map
        if (d) svg.append(s("path", { d, fill: "none", stroke: rgb(index ? mix(hue, CREAM, 0.25) : hue), "stroke-opacity": r2(0.3 + (l / levels) * 0.55), "stroke-width": index ? 1.6 : 0.9, "stroke-linecap": "round", "vector-effect": "non-scaling-stroke" }));
      });
      svg.append(s("circle", { cx: summit[0], cy: summit[1], r: detail ? 1.3 : 3, fill: rgb(light) }));
      break;
    }
    case "stones": {
      // A cairn at dusk: stones of different shapes and greys, lit from the upper left, each resting in the shadow of the one
      // above it, standing on open ground in front of a far ridge, with its own long shadow beside it.
      const rand = generator(seed ^ 0x51ed);
      const horizon = 57 + rand() * 4, base = horizon + 13;
      const lightX = 18 + rand() * 14;
      svg.append(s("rect", { width: W, height: H, fill: wash([0, DEEP], [0.45, mix(DEEP, hue, 0.2)], [horizon / H, mix(mix(DEEP, hue, 0.5), CREAM, 0.12)], [1, DEEP]) }));
      // the last light, low on one side
      svg.append(s("ellipse", { cx: r2(lightX), cy: r2(horizon), rx: 34, ry: 11, fill: rgb(light), "fill-opacity": 0.3, filter: "url(#mf-blur-6)" }));
      // a far ridge, then the ground
      const ridge = [];
      for (let x = 0, y = horizon - 2 - rand() * 2; x <= W; x += 10) { ridge.push(`${x} ${r2(y)}`); y = Math.min(horizon - 0.6, Math.max(horizon - 6, y + (rand() - 0.5) * 3)); }
      svg.append(s("path", { d: `M0 ${H}L${ridge.join("L")}L${W} ${H}Z`, fill: rgb(mix(DEEP, hue, 0.2)) }));
      svg.append(s("rect", { x: 0, y: r2(horizon), width: W, height: r2(H - horizon), fill: wash([horizon / H, mix(mix(DEEP, hue, 0.26), CREAM, 0.05)], [1, mix(DEEP, hue, 0.06)]) }));
      // the stones, from the ground up: each its own shape, size and grey, none quite centred on the one below
      const n = 4 + Math.floor(rand() * 2);
      const grey = mix(hue, [168, 162, 164], 0.68);
      const outlines = [];
      /** One stone, shaded: lit from the upper left, dark underneath. */
      const stone = (into, cx, cy, sw, sh, rot) => {
        const body = mix(mix(grey, DEEP, 0.02 + rand() * 0.28), hue, rand() * 0.12);
        const d = stonePath(cx, cy, sw, sh, rot, rand);
        const lit = `mf-lit-${++made}`, low = `mf-low-${++made}`;
        defs.append(s("radialGradient", { id: lit, cx: "28%", cy: "10%", r: "100%" },
          s("stop", { offset: 0, "stop-color": rgb(mix(body, CREAM, 0.55)) }), s("stop", { offset: 0.45, "stop-color": rgb(body) }), s("stop", { offset: 1, "stop-color": rgb(mix(body, DEEP, 0.72)) })));
        defs.append(s("linearGradient", { id: low, x1: 0, y1: 0, x2: 0, y2: 1 },
          s("stop", { offset: 0.45, "stop-color": rgb(DEEP), "stop-opacity": 0 }), s("stop", { offset: 1, "stop-color": rgb(DEEP), "stop-opacity": 0.7 })));
        into.append(s("path", { d, fill: `url(#${lit})` }), s("path", { d, fill: `url(#${low})` }));
        outlines.push(d);
      };
      let w = 38 + rand() * 9, y = base, x = 50 + (rand() - 0.5) * 6;
      // the pile's long shadow, away from the light, and a couple of loose stones on the ground beside it
      svg.append(s("ellipse", { cx: r2(x + w * 0.5), cy: r2(base + 0.4), rx: r2(w * 0.95), ry: 2.4, fill: rgb(DEEP), "fill-opacity": 0.75, filter: "url(#mf-blur-1)" }));
      const pile = s("g");
      svg.append(pile);
      for (let k = 0, loose = 1 + Math.floor(rand() * 2); k < loose; k++) {
        const lw = 4 + rand() * 5, lx = x + (rand() < 0.5 ? -1 : 1) * (w * 0.55 + 4 + rand() * 12), ly = base + 1 + rand() * 5;
        pile.append(s("ellipse", { cx: r2(lx + lw * 0.4), cy: r2(ly + 0.2), rx: r2(lw * 0.7), ry: 0.7, fill: rgb(DEEP), "fill-opacity": 0.6, filter: "url(#mf-blur-1)" }));
        stone(pile, lx, ly - lw * 0.2, lw, lw * (0.4 + rand() * 0.15), (rand() - 0.5) * 0.3);
      }
      for (let i = 0; i < n; i++) {
        const top = i === n - 1;
        const ht = w * (top ? 0.5 + rand() * 0.15 : 0.3 + rand() * 0.18), cy = y - ht / 2;
        stone(pile, x, cy, w, ht, (rand() - 0.5) * 0.2);
        y -= ht * 0.9;
        const next = w * (0.6 + rand() * 0.26);
        x += (rand() - 0.5) * w * 0.22;
        // the shadow the next stone lays on this one
        if (!top) pile.append(s("ellipse", { cx: r2(x + next * 0.08), cy: r2(y + 0.6), rx: r2(next * 0.52), ry: r2(1 + ht * 0.08), fill: rgb(DEEP), "fill-opacity": 0.6, filter: "url(#mf-blur-1)" }));
        w = next;
      }
      if (detail) {
        // the stones' surface: fine lit grain, laid over the stones only
        const clip = `mf-clip-${++made}`;
        defs.append(s("clipPath", { id: clip }, ...outlines.map((d) => s("path", { d }))));
        svg.append(s("g", { "clip-path": `url(#${clip})`, class: "art-rock" }, s("rect", { width: W, height: H, filter: "url(#mf-rock)" })));
      }
      break;
    }
    case "tide":
    default: {
      // A sun going down over still water: a sky that pales towards the horizon, thin cloud lit from below, a far shore, and the
      // sun's light broken into a path of glints that widens towards you.
      const rand = generator(seed ^ 0x7a11);
      const hy = 47 + rand() * 6, sx = 28 + rand() * 44, sr = 5.5 + rand() * 2, sy = hy - sr * (0.15 + rand() * 0.75);
      const pale = mix(hue, CREAM, 0.68), band = mix(mix(DEEP, hue, 0.62), CREAM, 0.2);
      svg.append(s("rect", { width: W, height: H, fill: wash([0, DEEP], [(hy / H) * 0.5, mix(DEEP, hue, 0.24)], [(hy / H) * 0.86, mix(DEEP, hue, 0.5)], [hy / H, band]) }));
      svg.append(s("circle", { cx: r2(sx), cy: r2(sy), r: r2(sr * 5), fill: rgb(light), "fill-opacity": 0.2, filter: "url(#mf-blur-6)" }));
      svg.append(s("circle", { cx: r2(sx), cy: r2(sy), r: r2(sr * 2.1), fill: rgb(pale), "fill-opacity": 0.4, filter: "url(#mf-blur-3)" }));
      if (detail) {
        // thin cloud: dark where it is high, lit where it is near the sun
        const clouds = 3 + Math.floor(rand() * 3);
        for (let i = 0; i < clouds; i++) {
          const cy = hy - 5 - rand() * 26, near = 1 - Math.min(1, (hy - cy) / 30);
          svg.append(s("ellipse", { cx: r2(rand() * W), cy: r2(cy), rx: r2(10 + rand() * 20), ry: r2(0.5 + rand() * 0.9), fill: rgb(mix(DEEP, pale, 0.15 + near * 0.6)), "fill-opacity": r2(0.28 + near * 0.3), filter: "url(#mf-blur-1)" }));
        }
      }
      svg.append(s("circle", { cx: r2(sx), cy: r2(sy), r: r2(sr), fill: rgb(mix(pale, [255, 255, 255], 0.35)) }));
      // the water: brightest where it meets the sky, dark towards you
      svg.append(s("rect", { x: 0, y: r2(hy), width: W, height: r2(H - hy), fill: wash([hy / H, mix(band, DEEP, 0.3)], [hy / H + (1 - hy / H) * 0.35, mix(DEEP, hue, 0.3)], [1, mix(DEEP, hue, 0.08)]) }));
      // a far shore on one side, and the haze lying on the horizon
      const left = rand() < 0.5, reach = 26 + rand() * 30, rise = 1.2 + rand() * 1.8;
      const from = left ? 0 : W, to = left ? reach : W - reach;
      svg.append(s("path", { d: `M${from} ${r2(hy + 0.3)}L${from} ${r2(hy - rise)}Q${r2((from + to) / 2)} ${r2(hy - rise * 1.5)} ${r2(to)} ${r2(hy + 0.3)}Z`, fill: rgb(mix(DEEP, hue, 0.16)) }));
      svg.append(s("rect", { x: 0, y: r2(hy - 0.7), width: W, height: 1.4, fill: rgb(pale), "fill-opacity": 0.22, filter: "url(#mf-blur-1)" }));
      svg.append(s("ellipse", { cx: r2(sx), cy: r2(hy + 9), rx: r2(sr * 1.8), ry: 13, fill: rgb(light), "fill-opacity": 0.13, filter: "url(#mf-blur-3)" }));
      // ripples across the whole water, closer together far away
      if (detail) {
        for (let yy = hy + 1.2, t = 0; yy < H; yy += 0.7 + t * 2.4) {
          t = (yy - hy) / (H - hy);
          const marks = 5 + Math.floor(rand() * 5);
          for (let k = 0; k < marks; k++) {
            const wd = (2 + rand() * 8) * (0.5 + t * 1.6);
            svg.append(s("rect", { x: r2(rand() * (W + wd) - wd), y: r2(yy + (rand() - 0.5) * 0.4), width: r2(wd), height: r2(0.18 + t * 0.32), rx: 0.2, fill: rgb(rand() < 0.5 ? pale : DEEP), "fill-opacity": r2(0.05 + rand() * 0.09) }));
          }
        }
      }
      // the sun's path on the water: glints, small and crowded at the horizon, broad and scattered near you
      for (let yy = hy + 0.35, t = 0; yy < H - 1; yy += (detail ? 0.5 : 1.2) + t * (detail ? 1.5 : 3)) {
        t = (yy - hy) / (H - hy);
        const half = sr * (0.75 + t * 2.4), glints = 1 + Math.floor(rand() * (1 + t * 3));
        for (let k = 0; k < glints; k++) {
          const off = (rand() + rand() - 1) * half, wd = Math.max(0.5, (0.25 + rand() * 0.75) * half * (1 - Math.abs(off) / half) * 1.2);
          const ht = 0.22 + t * 0.5;
          svg.append(s("rect", { x: r2(sx + off - wd / 2), y: r2(yy), width: r2(wd), height: r2(ht), rx: r2(ht / 2), fill: rgb(mix(pale, [255, 255, 255], 0.3)), "fill-opacity": r2((0.9 - t * 0.6) * (0.45 + rand() * 0.55)) }));
        }
      }
      break;
    }
  }

  // The grain: the picture is a print, not a screen.
  if (detail) svg.append(s("rect", { width: W, height: H, filter: "url(#mf-grain)", class: "art-grain" }));
  return svg;
}

/** The filters the pictures share, once per page, in a hidden <svg>. */
function ensureDefs(document) {
  if (document.getElementById("mf-defs")) return;
  const s = (tag, attrs = {}, ...kids) => {
    const node = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
    for (const kid of kids) node.append(kid);
    return node;
  };
  const defs = s("svg", { id: "mf-defs", width: 0, height: 0, "aria-hidden": "true", focusable: "false", class: "defs" },
    s("defs", {},
      ...[["mf-blur-1", 0.7], ["mf-blur-3", 3], ["mf-blur-6", 6]].map(([id, by]) => s("filter", { id, x: "-60%", y: "-60%", width: "220%", height: "220%" }, s("feGaussianBlur", { stdDeviation: by }))),
      // the stones' surface: fine noise read as bumps and lit from the upper left; the stylesheet multiplies it over the stones
      s("filter", { id: "mf-rock", x: 0, y: 0, width: "100%", height: "100%" },
        s("feTurbulence", { type: "fractalNoise", baseFrequency: "1.5", numOctaves: 3, seed: 11, result: "noise" }),
        s("feDiffuseLighting", { in: "noise", surfaceScale: 0.7, diffuseConstant: 1.2, "lighting-color": "#ffffff" }, s("feDistantLight", { azimuth: 225, elevation: 60 }))),
      s("filter", { id: "mf-grain", x: 0, y: 0, width: "100%", height: "100%" },
        s("feTurbulence", { type: "fractalNoise", baseFrequency: "0.85", numOctaves: 2, stitchTiles: "stitch", seed: 7 }),
        s("feColorMatrix", { values: "0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  0 0 0 0.55 0" }))));
  document.body.append(defs);
}

/** The page's grain: one full-window layer of still, fine noise (the stylesheet sets how faint). Null where SVG cannot be made. */
export function grainLayer(document) {
  if (typeof document.createElementNS !== "function") return null;
  ensureDefs(document);
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  svg.setAttribute("class", "grain-svg");
  const rect = document.createElementNS(NS, "rect");
  rect.setAttribute("width", "100%");
  rect.setAttribute("height", "100%");
  rect.setAttribute("filter", "url(#mf-grain)");
  svg.append(rect);
  return svg;
}
