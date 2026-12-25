// node:path for a browser: whole paths as Linux writes them, as much as src/ uses.
const sep = "/";
const isAbsolute = (p) => p.startsWith(sep);

function normalize(p) {
  const out = [];
  for (const part of p.split(sep)) {
    if (part === "" || part === ".") continue;
    if (part === ".." && out.length && out.at(-1) !== "..") out.pop();
    else if (part !== ".." || !isAbsolute(p)) out.push(part);
  }
  const body = out.join(sep) + (out.length && p.endsWith(sep) ? sep : "");
  return isAbsolute(p) ? sep + body : body || ".";
}
const join = (...parts) => normalize(parts.filter(Boolean).join(sep) || ".");
function resolve(...parts) {
  let out = "";
  for (const p of parts) if (p) out = isAbsolute(p) ? p : `${out}${sep}${p}`;
  const whole = normalize(isAbsolute(out) ? out : `${sep}${out}`); // the demo's working folder is /
  return whole.length > 1 ? whole.replace(/\/$/, "") : whole;
}
const trimmed = (p) => (p.length > 1 ? p.replace(/\/+$/, "") || sep : p);
function dirname(p) {
  const t = trimmed(p);
  const at = t.lastIndexOf(sep);
  return at < 0 ? "." : at === 0 ? sep : t.slice(0, at);
}
function basename(p, ext = "") {
  const base = trimmed(p).split(sep).at(-1);
  return ext && base !== ext && base.endsWith(ext) ? base.slice(0, -ext.length) : base;
}
function extname(p) {
  const base = basename(p);
  const at = base.lastIndexOf(".");
  return at > 0 && base !== ".." ? base.slice(at) : "";
}
function relative(from, to) {
  const a = resolve(from).split(sep).filter(Boolean);
  const b = resolve(to).split(sep).filter(Boolean);
  let same = 0;
  while (same < a.length && same < b.length && a[same] === b[same]) same++;
  return [...a.slice(same).map(() => ".."), ...b.slice(same)].join(sep);
}
function parse(p) {
  const base = basename(p);
  const ext = extname(p);
  const dir = p.includes(sep) ? dirname(p) : "";
  return { root: isAbsolute(p) ? sep : "", dir, base, ext, name: ext ? base.slice(0, -ext.length) : base };
}

const path = { sep, delimiter: ":", isAbsolute, normalize, join, resolve, dirname, basename, extname, relative, parse };
path.posix = path;
export default path;
