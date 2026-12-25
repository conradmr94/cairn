// "Try it in the browser": writes a plain folder that any static file server can serve, at any address, with the real interface on a made-up
// agent. Nothing has to be installed to look at it, and nothing it does leaves the page.
//
//   node tools/build-site.js <out>
//
// <out> is made, or replaced when it is an earlier build. A folder with anything else in it is refused.
//
// What is in it:
//   index.html      web/mindfulness/index.html with the changes of page() below
//   web/            the same files, byte for byte, but for CHANGES below
//   src/            the modules the made-up server runs (site/server.js imports them), the same but for the names of Node's own modules (nodeNames())
//   site/           the stand-ins, as they are in the repository
//   LICENSE, .nojekyll (GitHub Pages then serves the files as they are)
//
// The build stops when something in src/ needs a module of Node's that has no stand-in, or when an address in web/ would lead out of the
// folder: then there is a line to add here or in site/. test/site.test.js builds it and tries it.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const slashed = (p) => p.split(path.sep).join("/");

/**
 * What is different in the files of web/. Undivided serves its page at the root of its own address; this one can be in any folder, so an address
 * that begins with / is made to begin where the page is. Nothing else is changed.
 */
export const CHANGES = [
  { what: "the address of a session, as the page writes it", from: /`\/\?(?=[a-z]=)/g, to: "`./?" },
  { what: "the address of the list of projects", from: /((?:navigate\(|State\(null, "", ))"\/"/g, to: '$1"./"' },
  { what: "the folder of the page's own files", from: /(["'`(])\/web\//g, to: "$1web/" },
];
/** Only code and styles have addresses in them. */
const hasAddresses = (name) => /\.(js|css)$/.test(name);
export const changed = (name, text) => (hasAddresses(name) ? CHANGES.reduce((t, c) => t.replace(c.from, c.to), text) : text);

/** An address that would still lead out of the folder. Those of /api/ are answered in the page (site/server.js). */
const LEADS_OUT = /["'`(]\/(?:web|src|site)\/|`\/\?|(?:navigate|pushState|replaceState|assign|open)\([^)\n]*["'`]\/(?!api\/)/;

/** The module of site/node/ that stands in for a module of Node's: "node:fs/promises" is fs-promises.js. */
const standIn = (name) => `site/node/${name.replace("/", "-")}.js`;
const NODE_IMPORT = /(\bfrom |\bimport )"node:([a-z_/]+)"/g;
/** The text of a module of src/ with the names of Node's modules made into addresses. `name` is where it stands, as src/session/server.js. */
export function nodeNames(name, text) {
  return text.replace(NODE_IMPORT, (_, before, module) => {
    if (!fs.existsSync(path.join(ROOT, standIn(module)))) throw new Error(`${name} imports node:${module}, which has no stand-in for the browser. Add ${standIn(module)}.`);
    return `${before}"${path.posix.relative(path.posix.dirname(name), standIn(module))}"`;
  });
}

// Everything comes from the folder itself; the page can connect to nothing at all, its own server too. (frame-ancestors means nothing in a page.)
export const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";

/** Where the repository is, as package.json says it. */
export const repository = () => JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).repository.url.replace(/^git\+/, "").replace(/\.git$/, "");

/** The page: its addresses, the rules it is held to, the word it has for a token, and the two files of the demo. */
export function page(html) {
  const put = (text, before, add) => {
    if (text.split(before).length !== 2) throw new Error(`web/mindfulness/index.html has no single ${before}: tools/build-site.js has to be brought up to date.`);
    return text.replace(before, () => add);
  };
  let out = html.replace(/((?:src|href)=")\/web\//g, "$1web/");
  out = put(out, '<meta charset="utf-8">', `<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${CSP}">
<meta name="referrer" content="no-referrer">
<meta name="undivided-token" content="demo">
<meta name="undivided-repository" content="${repository()}">`);
  const main = '<script type="module" src="web/mindfulness/main.js"></script>';
  return put(out, main, `<link rel="stylesheet" href="site/note.css">\n<script type="module" src="site/start.js"></script>\n${main}`);
}

const listed = (dir) => fs.readdirSync(path.join(ROOT, dir), { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => slashed(path.relative(ROOT, path.join(e.parentPath ?? e.path, e.name)))).filter((n) => !n.split("/").some((part) => part.startsWith("."))).sort();
const read = (name) => fs.readFileSync(path.join(ROOT, name));

/** The modules of src/ that are needed, found by following the imports of `from`. */
function modules(from) {
  const found = new Set();
  const follow = (name) => {
    if (found.has(name)) return;
    found.add(name);
    const text = read(name).toString("utf8");
    for (const [, to] of text.matchAll(/^(?:import\s+|(?:import|export)\b[^"'`;=(]*?\bfrom\s+)"(\.[^"]+)"/gm)) follow(path.posix.join(path.posix.dirname(name), to));
  };
  from.forEach(follow);
  return [...found].filter((n) => n.startsWith("src/")).sort();
}

/** Every file of the folder: Map(name -> text or bytes). Nothing is written. */
export function siteFiles() {
  const out = new Map();
  const web = listed("web");
  for (const name of web) {
    if (name === "web/mindfulness/index.html") continue; // it is index.html, at the top
    if (!hasAddresses(name)) {
      out.set(name, read(name));
      continue;
    }
    const text = changed(name, read(name).toString("utf8"));
    const wrong = text.split("\n").findIndex((l) => LEADS_OUT.test(l) && !/^\s*(\/\/|\/?\*)/.test(l));
    if (wrong >= 0) throw new Error(`${name}, line ${wrong + 1}, has an address that leads out of the folder. Add it to CHANGES in tools/build-site.js.`);
    out.set(name, text);
  }
  const site = listed("site");
  for (const name of site) out.set(name, read(name));
  for (const name of modules([...site, ...web].filter((n) => n.endsWith(".js")))) out.set(name, nodeNames(name, read(name).toString("utf8")));
  out.set("index.html", page(read("web/mindfulness/index.html").toString("utf8")));
  out.set("LICENSE", read("LICENSE"));
  out.set(".nojekyll", "");
  return out;
}

/** Writes the folder. Returns the names of its files. */
export function build(dir) {
  const files = siteFiles(); // first: when it cannot be made, what is there stays
  const there = fs.existsSync(dir) ? fs.readdirSync(dir) : [];
  if (there.length && !(there.includes(".nojekyll") && fs.existsSync(path.join(dir, "site", "start.js")))) throw new Error(`${dir} has something else in it. Name a new or an empty folder.`);
  for (const name of there) if (name !== ".git") fs.rmSync(path.join(dir, name), { recursive: true });
  for (const [name, content] of files) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), content);
  }
  return [...files.keys()];
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [out, ...rest] = process.argv.slice(2);
  if (!out || out.startsWith("-") || rest.length) {
    process.stderr.write("usage: node tools/build-site.js <out>\n");
    process.exit(1);
  }
  try {
    const names = build(path.resolve(out));
    process.stdout.write(`${names.length} files in ${path.resolve(out)}\nServe that folder with any static file server. It does not work opened as a file.\n`);
  } catch (e) {
    process.stderr.write(`${e.message}\n`);
    process.exit(1);
  }
}
