// node:fs for a browser: a file system in memory, as much of one as src/ uses. It holds the made-up projects and what is written while the
// demo runs, and it is gone when the page is. There are no links in it and nobody else writes to it.
import path from "./path.js";

const nodes = new Map(); // whole path -> { dir, bytes, mode, mtimeMs, ino }
let inodes = 0;
const made = (dir, bytes, mode) => ({ dir, bytes, mode, mtimeMs: Date.now(), ino: ++inodes });
nodes.set("/", made(true, null, 0o755));

const fail = (code, at) => Object.assign(new Error(`${code}: ${at}`), { code });
const at = (p) => path.resolve(String(p));
const get = (p) => nodes.get(at(p)) ?? null;
const need = (p) => {
  const node = get(p);
  if (!node) throw fail("ENOENT", p);
  return node;
};
const inside = (dir) => [...nodes.keys()].filter((k) => k.startsWith(dir === "/" ? "/" : `${dir}/`) && k !== dir);

const statOf = (n) => ({ size: n.dir ? 0 : n.bytes.length, mode: n.mode, mtimeMs: n.mtimeMs, ino: n.ino, dev: 1, isFile: () => !n.dir, isDirectory: () => n.dir, isSymbolicLink: () => false });
const statSync = (p) => statOf(need(p));

function mkdirSync(p, { recursive = false, mode = 0o755 } = {}) {
  const dir = at(p);
  const there = nodes.get(dir);
  if (there && recursive && there.dir) return undefined;
  if (there) throw fail("EEXIST", p);
  const parent = path.dirname(dir);
  if (!nodes.has(parent)) {
    if (!recursive) throw fail("ENOENT", p);
    mkdirSync(parent, { recursive, mode });
  }
  if (!nodes.get(parent).dir) throw fail("ENOTDIR", p);
  nodes.set(dir, made(true, null, mode));
  return dir;
}

function writeFileSync(p, data, options = {}) {
  const file = at(p);
  const { flag = "w", mode = 0o644 } = typeof options === "string" ? {} : options;
  const there = nodes.get(file);
  if (there && flag.includes("x")) throw fail("EEXIST", p);
  if (there?.dir) throw fail("EISDIR", p);
  if (!nodes.get(path.dirname(file))?.dir) throw fail("ENOENT", p);
  const bytes = Buffer.from(data);
  if (there) Object.assign(there, { bytes, mtimeMs: Date.now() });
  else nodes.set(file, made(false, bytes, mode));
}

function readFileSync(p, options = null) {
  const node = need(p);
  if (node.dir) throw fail("EISDIR", p);
  const encoding = typeof options === "string" ? options : options?.encoding;
  const copy = Buffer.from(node.bytes);
  return encoding ? copy.toString(encoding) : copy;
}

function readdirSync(p, { withFileTypes = false } = {}) {
  const dir = at(p);
  if (!need(dir).dir) throw fail("ENOTDIR", p);
  const names = inside(dir).filter((k) => path.dirname(k) === dir).sort();
  return names.map((k) => (withFileTypes ? { name: path.basename(k), ...statOf(nodes.get(k)) } : path.basename(k)));
}

function rmSync(p, { recursive = false, force = false } = {}) {
  const node = get(p);
  if (!node) {
    if (force) return;
    throw fail("ENOENT", p);
  }
  if (node.dir && !recursive) throw fail("EISDIR", p);
  for (const k of inside(at(p))) nodes.delete(k);
  nodes.delete(at(p));
}

function renameSync(from, to) {
  const node = need(from);
  for (const k of inside(at(from))) {
    nodes.set(at(to) + k.slice(at(from).length), nodes.get(k));
    nodes.delete(k);
  }
  nodes.set(at(to), node);
  if (at(from) !== at(to)) nodes.delete(at(from));
}

const fs = {
  constants: { O_RDONLY: 0 },
  existsSync: (p) => nodes.has(at(p)),
  statSync,
  lstatSync: statSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  readdirSync,
  rmSync,
  renameSync,
  linkSync(from, to) {
    if (get(to)) throw fail("EEXIST", to);
    nodes.set(at(to), need(from));
  },
  chmodSync(p, mode) {
    need(p).mode = mode;
  },
  realpathSync: (p) => (need(p), at(p)),
  readlinkSync(p) {
    need(p);
    throw fail("EINVAL", p); // there, and not a link
  },
};
fs.promises = {
  async open(p) {
    const node = need(p);
    return {
      stat: async () => statOf(node),
      async read(into, offset, length, position) {
        const part = node.bytes.subarray(position, position + length);
        into.set(part, offset);
        return { bytesRead: part.length, buffer: into };
      },
      close: async () => {},
    };
  },
};
for (const name of ["stat", "lstat", "mkdir", "writeFile", "readFile", "readdir", "rm", "rename", "chmod", "realpath"]) {
  fs.promises[name] = async (...args) => fs[`${name}Sync`](...args);
}
export default fs;
