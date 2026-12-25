// The search of private-links.js, in a thread of its own: a large project takes a while to look through, and a link can lead to a disk that does
// not answer. See there for what it is for.
//
//   search({ roots, places, max? }, cache, now?) -> { found: string | null, loose: string[] } | { tooMany: true }
//        `roots`: whole paths of the session's folders. `places`: privatePlaces() of private-rules.js. `cache`: a Map, kept from one search to the next.
//        `found`: a path in one of the roots (or a root) that leads to a folder that is, or has in it, one of the places, or to a file there, or could
//        be made to by what Claude Code does unasked. `loose`: links that lead nowhere like that, and could where they are moved to.
//   loadedLink({ folders, places, skip, max? }) -> string | null
//        a file that Claude Code would load as instructions from the .claude folder of one of `folders`, or of one that these are in, and that is, or
//        can come to be, one of the private files. `skip`: the person's own Claude folder. Throws when there is too much to look through.
//        A folder can be the path of a file, and need not be there: a file that is not there makes Claude Code load from those above it too.
//        A file that a command or a skill there names after an "@" counts as one of `folders`: Claude Code opens it before any hook could see it.
//   mentions(text) -> string[]     what is named after an "@" in a message or a command, also without what may only end the sentence
//   loadedInTree({ trees, folders, places, skip, max?, ms? }, state, now?) -> { found: string | null, whole: boolean, tooMany?: true }
//        the same, and for every .claude folder anywhere in `trees`. `state`: { cache: Map, large: Map }, kept from one look to the next. `whole`: false
//        when there was no time to go through all of `trees`; `tooMany`: there is too much in the .claude folders themselves.
//
// - It goes where `grep -R` goes: into every folder, and through every link, by whatever other links and folders. No folder is left out: one that
//   git ignores is read by such a command too. Folders are told by their device and number, not by their name, so another spelling, a second mount
//   or a loop makes no difference.
// - A name on a disk is a row of bytes that need not be text. In here a path has one character for each byte, and is made bytes again for the system
//   (raw, words): a name read as text could come out as one that is not there, and its folder would go unseen.
// - What a folder has in it is kept, with the times the system gives it: adding, removing or renaming an entry changes those, and nobody can set
//   the one called ctime. So the next search asks only for the times. A folder that has just changed is read again: times are coarse on some disks.
//   Where a link leads is asked each time.
// - Where a link leads can change without anyone touching it. While file edits are accepted Claude Code makes and removes folders and files unasked,
//   and so does its Write tool; and it makes a second working tree of a repository, in .claude/worktrees, in every mode. A command that it judged
//   before that may still wait, or make the folder itself. So a link is followed every way it could then go (ends): each name on its way that is in
//   the session's folders as the link it is, and as a plain folder in its place; one that is not there as a plain folder; and all that once more as
//   if the repository stood in .claude/worktrees.
// - A link by way of /proc/self (or /dev/fd) leads elsewhere for each process, so where it leads from here says nothing: it counts as found. But
//   not what a process reads and writes itself (/proc/self/fd/0 to 2), as in a copy of a system's /dev.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parentPort } from "node:worker_threads";

const MAX = 300_000; // folders and links looked at: about a second when they are known
const MAX_LOADED = 20_000; // folders of a .claude folder: it is looked through before every message and with every use of a tool
const MAX_NAMED = 500; // names in a message or a command
const MAX_TEXT = 10_000_000; // bytes of a command
const MAX_WAYS = 500; // for one link; one that has more is no ordinary one
const SETTLED_MS = 3000;
const TREE_MS = 25_000; // for a look through all folders
const LOADED_MS = 4000; // and then for one through the .claude folders that were found
const REST_MS = 60_000; // how long the .claude folders of a tree of more than MAX folders are taken to be all there are
const TREES = [".claude", "worktrees"].join(path.sep);
const UNREADABLE = new Set(["ENOENT", "ENOTDIR", "EACCES", "EPERM", "ELOOP"]); // a command cannot read it either

const BYTES = process.platform !== "win32";
const inner = (p) => (BYTES ? Buffer.from(p).toString("latin1") : p);
const raw = (p) => (BYTES ? Buffer.from(p, "latin1") : p);
const words = (p) => (BYTES ? Buffer.from(p, "latin1").toString() : p);
const text = (b) => (BYTES ? b.toString("latin1") : b);
const ENCODING = { encoding: BYTES ? "buffer" : "utf8" };

const attempt = (f) => {
  try {
    return f();
  } catch (e) {
    if (UNREADABLE.has(e?.code)) return null;
    throw e;
  }
};
const stat = (p) => attempt(() => fs.statSync(raw(p), { bigint: true, throwIfNoEntry: false })) ?? null;
const real = (p) => { const r = attempt(() => fs.realpathSync.native(raw(p), ENCODING)); return r && text(r); };
const readlink = (p) => { try { return text(fs.readlinkSync(raw(p), ENCODING)); } catch { return null; } };
const readdir = (p) => (attempt(() => fs.readdirSync(raw(p), { withFileTypes: true, ...ENCODING })) ?? []).map((e) => {
  const name = text(e.name);
  if (!BYTES && name.includes("\ufffd")) throw new Error("a name that cannot be told");
  return { name, dir: e.isDirectory(), link: e.isSymbolicLink() };
});
const idOf = (st) => `${st.dev}:${st.ino}`;
const SEP = BYTES ? /\/+/ : /[\\/]+/;
const parts = (p) => p.split(SEP).filter((c) => c && c !== ".");
const within = (p, dir) => p === dir || p.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep);
const under = (dir, name) => (dir.endsWith(path.sep) ? dir : dir + path.sep) + name;
/** The folder and those it is in, up to the root of the disk. */
const upwards = (dir) => { const all = [dir]; while (path.dirname(all.at(-1)) !== all.at(-1)) all.push(path.dirname(all.at(-1))); return all; };

/** The path with every link in it followed, as far as it is there. */
function placed(p) {
  const there = upwards(p).find((d) => real(d));
  return there ? path.join(real(there), p.slice(there.length)) : p;
}

/**
 * What stands for the places: `ids`, the numbers of their folders, of all that have these in them, and of their files; `files`, those of the files
 * alone; `names`, the names on the way there; and `holds(p)`, `is(p)`: the same by name, for what is not there (yet).
 */
function goals(places) {
  const [ids, files, names, dirs] = [new Set(), new Set(), new Set(), []];
  for (const [place, pattern] of places) {
    const dir = inner(place);
    const like = new RegExp(pattern, "s");
    const its = readdir(dir).filter((e) => like.test(words(e.name))).map((e) => under(dir, e.name));
    dirs.push([placed(dir).toLowerCase(), like]);
    for (const p of [...upwards(dir), ...its]) {
      const st = stat(p);
      if (st) ids.add(idOf(st));
      if (st?.isFile()) files.add(idOf(st));
    }
    for (const p of [dir, ...its]) {
      const c = parts(p.toLowerCase());
      for (let from = 0; from < c.length; from++) for (let to = from + 1; to <= c.length; to++) names.add(c.slice(from, to).join("/"));
    }
  }
  const is = (p) => dirs.some(([dir, like]) => path.dirname(p).toLowerCase() === dir && like.test(words(path.basename(p))));
  return { ids, files, names, is, holds: (p) => is(p) || dirs.some(([dir]) => within(dir, p.toLowerCase())) };
}

/**
 * What a folder has in it, from `cache` when it has not changed: { id, dirs, links: [name, text][], git, claude }. `git`, `claude`: whether it has a .git,
 * a .claude. A disk can take more than one spelling for that one.
 */
function contents(dir, st, cache, began) {
  let has = cache.get(dir);
  const id = idOf(st);
  if (has?.id === id && has.ctime === st.ctimeNs && has.mtime === st.mtimeNs) return has;
  has = { id, ctime: st.ctimeNs, mtime: st.mtimeNs, dirs: [], links: [], git: false, claude: false };
  for (const e of readdir(dir)) {
    if (e.name === ".git") has.git = true;
    if (isClaude(e.name)) has.claude = true;
    if (e.dir) has.dirs.push(e.name);
    else if (e.link) has.links.push([e.name, readlink(under(dir, e.name)) ?? ""]);
  }
  if (began - Number(st.ctimeMs) > SETTLED_MS) cache.set(dir, has);
  else cache.delete(dir);
  return has;
}
const isClaude = (name) => /^\.claude$/i.test(name) || (/[^\x21-\x7e]|\.$/.test(name) && /^\.claude$/i.test(words(name).normalize("NFKC").replace(/\p{Cf}|[. ]+$/gu, "")));

const OWN_PROCESS = /^\/proc\/(self|thread-self|\d+)(\/|$)/;
const HARMLESS = /^\/proc\/(self|thread-self|\d+)\/(mounts|fd\/[012])$/;

/**
 * Every end that a link can have: { ends: Set of paths, unknown }. `unknown`: it goes by way of a process, or there are too many ways. `changes(p)`:
 * whether what is at `p` could be replaced by a plain folder. `tree`: { top, at }: as if the repository at `top` stood at `at`.
 */
function waysOf(dir, link, changes, tree = null) {
  const from = (p) => (tree && within(p, tree.at) ? tree.top + p.slice(tree.at.length) : p); // where the thing at this path really is
  const at = tree ? tree.at + dir.slice(tree.top.length) : dir;
  const ends = new Set();
  const seen = new Set();
  const next = [];
  const go = (start, rest, hops) => {
    const key = `${start}\0${rest.join("/")}`;
    if (hops <= 40 && !seen.has(key)) next.push([start, rest, hops, seen.add(key)]);
  };
  const follow = (here, to, rest, hops) => go(path.isAbsolute(to) ? path.parse(to).root : here, [...parts(path.isAbsolute(to) ? to.slice(path.parse(to).root.length) : to), ...rest], hops);
  follow(at, link, [], 0);
  while (next.length) {
    if (seen.size > MAX_WAYS) return { ends, unknown: true };
    let [p, rest, hops] = next.pop();
    for (;;) {
      if (OWN_PROCESS.test(p)) {
        if (HARMLESS.test([p, ...rest].join("/"))) break;
        return { ends, unknown: true };
      }
      if (!rest.length) {
        if (p === "/proc") return { ends, unknown: true };
        ends.add(from(p));
        break;
      }
      const [name, ...more] = rest;
      rest = more;
      if (name === "..") p = path.dirname(p);
      else {
        const here = under(p, name);
        const to = readlink(from(here));
        if (to !== null) {
          follow(p, to, rest, hops + 1);
          if (!changes(from(here))) break;
        }
        p = here;
      }
    }
  }
  return { ends, unknown: false };
}

/** Whether a name is followed by ".." further on in a link's text: then what that name is says where the link leads. */
const turns = (link) => { const c = parts(link); return c.slice(0, Math.max(0, c.lastIndexOf(".."))).some((x) => x !== ".."); };
const climb = (link) => { const c = parts(link); const n = c.findIndex((x) => x !== ".."); return n < 0 ? c.length : n; };
const depth = (dir, top) => parts(dir.slice(top.length)).length;
/** Where Claude Code would put a second working tree of each repository: also when .claude is a link and it stands elsewhere for that. */
const treesOf = (repos) => repos.flatMap((top) => [...new Set([path.join(top, TREES), placed(path.join(top, TREES))])].map((at) => ({ top, at: under(at, "tree") })));

export function search({ roots, places, max = MAX }, cache, now = Date.now) {
  const goal = goals(places);
  const [seen, loose, all] = [new Set(), [], []];
  const tops = [...new Set(roots.map((r) => real(inner(r))).filter(Boolean))];
  const changes = (p) => tops.some((t) => within(p, t));
  let count = 0;
  let turned = false;
  const links = []; // { path, dir, text, repos }
  const trees = new Map(); // repos -> treesOf(repos): asked of the system once for each
  const answer = (found) => ({ found: found && words(found), loose: (turned ? all : loose).map(words) });

  /**
   * Goes through the folder at `top` and those in it, and keeps their links for later. Returns what is found. `repos`: the folders of the repositories
   * it is in; null when it is not in one of the session's folders.
   */
  function folders(top, repos) {
    const next = [[top, repos]];
    while (next.length) {
      const [dir, of] = next.pop();
      const began = now();
      const st = stat(dir);
      if (!st?.isDirectory()) continue;
      const id = idOf(st);
      if (goal.ids.has(id)) return dir;
      if (seen.has(id)) continue;
      seen.add(id);
      if (++count > max) return null;
      const has = contents(dir, st, cache, began);
      const inRepos = of && has.git && !of.includes(dir) ? [...of, dir] : of;
      for (const name of has.dirs) next.push([under(dir, name), inRepos]);
      for (const [name, to] of has.links) links.push({ path: under(dir, name), dir, text: to, repos: inRepos });
    }
    return null;
  }

  // Where a link goes on to from its last "..", once it is moved to where that is one of the folders that a root is in: { dir, names: Set | null }.
  const above = [...new Set(tops.flatMap((t) => upwards(t).slice(1)))].map((dir) => ({ dir, names: attempt(() => new Set(fs.readdirSync(raw(dir), ENCODING).map((n) => text(n).toLowerCase()))) }));
  const fromAbove = new Map(); // that part of its text -> whether it leads to a private place from one of them
  function leadsFromAbove(rest) {
    if (!fromAbove.has(rest)) {
      const [first] = parts(rest.toLowerCase());
      fromAbove.set(rest, above.some(({ dir, names }) => {
        if (names && !names.has(first)) return false;
        const { ends, unknown } = waysOf(dir, rest, changes);
        return unknown || [...ends].some((end) => { const st = stat(end); return st ? goal.ids.has(idOf(st)) : goal.holds(end); });
      }));
    }
    return fromAbove.get(rest);
  }

  // The roots whole before any link, so that what is in them goes by its own name.
  for (const top of tops) {
    const found = folders(top, upwards(top).filter((d) => stat(under(d, ".git"))));
    if (found) return answer(found);
  }
  for (let l; (l = links.pop()) && count <= max; ) {
    count++;
    const to = stat(l.path);
    if (to && goal.ids.has(idOf(to))) return answer(l.path);
    const turning = turns(l.text);
    const ways = !to || turning || /(^|\/)(proc|fd)(\/|$)/.test(l.text) ? [waysOf(l.repos ? l.dir : real(l.dir) ?? l.dir, l.text, changes)] : [];
    if (l.repos && !trees.has(l.repos)) trees.set(l.repos, treesOf(l.repos));
    for (const tree of (l.repos && trees.get(l.repos)) ?? []) if (turning || climb(l.text) > depth(l.dir, tree.top)) ways.push(waysOf(l.dir, l.text, (p) => changes(p) || within(p, tree.top), tree));
    if (ways.some((w) => w.unknown)) return answer(l.path);
    const ends = new Set(ways.flatMap((w) => [...w.ends]));
    count += ends.size;
    for (const end of ends) {
      const st = stat(end);
      if (st ? goal.ids.has(idOf(st)) : goal.holds(end)) return answer(l.path);
      if (st?.isDirectory() && folders(end, null)) return answer(l.path);
    }
    if (l.repos && !path.isAbsolute(l.text)) {
      const c = parts(l.text);
      const end = c.slice(c.lastIndexOf("..") + 1).join("/"); // "" for a link that only goes up
      if (c.includes("..") && (!end || goal.names.has(end.toLowerCase()) || leadsFromAbove(end))) loose.push(l.path);
    }
    if (l.repos) all.push(l.path); // beside a link whose way turns at a name, any other that is moved to that name counts
    turned ||= turning && !!l.repos;
    if (to?.isDirectory()) {
      const found = folders(l.path, null);
      if (found) return answer(l.path);
    }
  }
  return count > max ? { tooMany: true } : answer(null);
}

/** `have`: more of such folders, as paths are kept in here. */
export function mentions(text) {
  const named = [];
  for (const [, quoted, word] of text.matchAll(/@(?:"([^"]+)"|([^\s"]+))/g)) {
    // What ends a sentence, or says which lines, may not be part of the name.
    if (quoted) named.push(quoted);
    else named.push(word, word.replace(/#.*$/s, ""), word.replace(/[^\p{L}\p{N}]+$/u, ""));
    if (named.length > MAX_NAMED) break;
  }
  return [...new Set(named)].filter((p) => p && !p.includes("\0"));
}

const texts = new Map(); // of a command or a skill: its id -> { at, names }
/** What the text of a command or a skill names after an "@". */
function namedIn(file, st) {
  if (!st.isFile() || st.size > MAX_TEXT) return [];
  const at = `${st.ctimeNs}:${st.size}`;
  const known = texts.get(idOf(st));
  if (known?.at === at) return known.names;
  const names = mentions(attempt(() => fs.readFileSync(raw(file), "utf8")) ?? "");
  if (texts.size > MAX_LOADED) texts.clear();
  texts.set(idOf(st), { at, names });
  return names;
}

/** `filled`: a Set, to which the folders are added in which such a name goes on with what is filled in later (`@docs/$ARGUMENTS`). */
export function loadedLink({ folders, places, skip, max = MAX_LOADED, until = Infinity }, have = [], filled = new Set()) {
  const goal = goals(places);
  const own = stat(inner(skip));
  // Claude Code goes up from a folder by its name as it is written and as it really is, and a link on the way can make these two rows of folders.
  const all = [...folders.map((f) => inner(path.resolve(f))), ...have];
  const looked = new Set(all.flatMap((f) => [...upwards(f), ...upwards(placed(f))]));
  const its = all.map(real).filter(Boolean);
  const changes = (p) => its.some((t) => within(p, t));
  const seen = new Set(own ? [idOf(own)] : []);
  let count = 0;
  const bases = folders.map((f) => path.resolve(f)).filter((f) => stat(inner(f))?.isDirectory());
  const named = new Set();
  const name = (file, st) => {
    for (const written of namedIn(file, st)) {
      const given = written.replace(/\$\{?CLAUDE_SKILL_DIR\}?/g, () => words(path.dirname(file)));
      for (const base of bases) {
        const it = given.replace(/\$\{?CLAUDE_PROJECT_DIR\}?/g, () => base);
        const fixed = it.includes("$") ? it.slice(0, it.lastIndexOf("/", it.indexOf("$")) + 1) : it;
        const p = path.resolve(base, fixed.replace(/^~(?=$|[\\/])/, () => os.homedir()));
        if (!fixed || named.has(p)) continue;
        named.add(p);
        if (++count > max) throw new Error("too much to look through");
        if (fixed !== it && within(p, base)) filled.add(p);
        for (const f of [...upwards(inner(p)), ...upwards(placed(inner(p)))]) looked.add(f); // the loop below comes to these too
      }
    }
  };
  // The other working trees in .claude/worktrees are folders of their own, and nothing in there is loaded, unless a link makes it part of something that is
  // (.claude/commands -> .): `ends` are the folders that links led to, and a worktrees folder that is in one, or has one in it, is gone through whole.
  const apart = [];
  const ends = [];
  const joined = () => {
    const i = apart.findIndex(({ dir }) => ((at) => at && ends.some((e) => within(at, e) || within(e, at)))(real(dir)));
    return i < 0 ? null : apart.splice(i, 1)[0];
  };
  const go = (folder, whole = null) => {
    const repos = treesOf(upwards(folder).filter((d) => stat(under(d, ".git"))));
    const top = under(folder, ".claude");
    // { dir, near }: `near`: only its SKILL.md, which is all of a skill's folder that Claude Code reads by itself.
    const next = [{ dir: whole ?? top, near: false }];
    while (next.length) {
      const { dir, near } = next.pop();
      const st = stat(dir);
      if (!st?.isDirectory() || seen.has(idOf(st))) continue;
      if (goal.ids.has(idOf(st))) return words(top); // everything in the home folder would be a command
      if (!near) seen.add(idOf(st));
      if (++count > max || (count % 256 === 0 && Date.now() > until)) throw new Error("too much to look through");
      for (const e of readdir(dir)) {
        const at = under(dir, e.name);
        const skills = dir === under(top, "skills");
        if (e.dir) {
          if (near) continue;
          if (dir === top && e.name === "worktrees") {
            apart.push({ folder, dir: at });
            continue;
          }
          next.push({ dir: at, near: e.name === "node_modules" });
          continue;
        }
        const is = stat(at);
        const file = (near ? /^SKILL\.md$/i : /\.md$/i).test(e.name);
        if (file && is && goal.files.has(idOf(is))) return words(at);
        if (file && is) name(at, is);
        if (!e.link) continue;
        const link = readlink(at) ?? "";
        const here = real(dir) ?? dir;
        const ways = [waysOf(here, link, changes), ...repos.filter((t) => within(here, t.top)).map((t) => waysOf(here, link, changes, t))];
        if (file && ways.some((w) => w.unknown)) return words(at);
        for (const end of new Set(ways.flatMap((w) => [...w.ends]))) {
          const to = stat(end);
          if (file && (to ? goal.files.has(idOf(to)) : goal.is(end))) return words(at);
          if (!to?.isDirectory() || near) continue;
          const only = skills || e.name === "node_modules";
          if (!only) ends.push(real(end) ?? end);
          next.push({ dir: end, near: only });
        }
      }
    }
    return null;
  };
  for (const folder of looked) {
    const found = go(folder);
    if (found) return found;
  }
  for (let w; (w = joined()); ) {
    const found = go(w.folder, w.dir);
    if (found) return found;
  }
  return null;
}

export function loadedInTree({ trees, max = MAX, ms = TREE_MS, ...of }, state, now = Date.now) {
  const until = now() + ms;
  let whole = true;
  const have = []; // the folders with a .claude in them
  const walk = (top) => {
    const large = state.large.get(top);
    if (large?.until > now()) return void have.push(...large.have);
    const its = [];
    let count = 0;
    for (const next = [top]; next.length; ) {
      if (++count % 256 === 0 && now() > until) {
        whole = false;
        break;
      }
      const dir = next.pop();
      const began = now();
      try {
        const st = stat(dir);
        if (!st?.isDirectory()) continue;
        const has = contents(dir, st, count > max ? new Map() : state.cache, began);
        if (has.claude) its.push(dir);
        for (const name of has.dirs) if (name !== ".git") next.push(under(dir, name));
      } catch { /* one that cannot be read, or whose path is too long: Claude Code cannot read it either */ }
    }
    have.push(...its);
    if (count > max) state.cache.clear();
    if (count > max || !whole) state.large.set(top, { have: its, until: now() + REST_MS });
  };
  const tops = new Set(trees.map((t) => real(inner(t))).filter(Boolean));
  tops.forEach(walk);
  const look = (filled) => loadedLink({ ...of, max, until: Date.now() + LOADED_MS }, have, filled);
  try {
    const filled = new Set();
    let found = look(filled);
    const more = [...new Set([...filled].map((f) => real(inner(f))))].filter((f) => f && ![...tops].some((t) => within(f, t)));
    more.forEach(walk);
    if (!found && more.length) found = look();
    return { found, whole };
  } catch {
    return { found: null, whole, tooMany: true }; // no ordinary project has that much in its .claude folders
  }
}

if (parentPort) {
  const cache = new Map();
  const state = { cache, large: new Map() };
  let asked = [];
  // Commands that Claude Code runs side by side ask at about the same time: one search that began after they asked answers them all.
  const answerAll = () => {
    const all = asked;
    asked = [];
    const results = new Map();
    for (const { id, ...of } of all) {
      const what = JSON.stringify(of);
      if (!results.has(what)) {
        let result = null; // it could not be looked through
        try {
          result = of.trees ? loadedInTree(of, state) : search(of, cache);
        } catch { /* a disk that fails */ }
        if (result?.tooMany) cache.clear(); // it would be large, and private-links.js does not ask again soon
        results.set(what, result);
      }
      parentPort.postMessage({ id, result: results.get(what) });
    }
  };
  parentPort.on("message", (m) => {
    if (asked.push(m) === 1) setImmediate(answerAll);
  });
}
