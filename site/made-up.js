// What changed in the made-up projects. In Undivided the changes are read with git (src/session/changes.js); there is no git in a browser, so
// here they are worked out from the files in memory: as they were when the page was opened, and as they are now. The made-up agent edits those
// files when it says it does, and not when you say no (src/adapter/demo.js), so what the panels show is what was allowed.
//
//   const projects = madeUpProjects(fs, root);     root: the folder the demo's projects were made in
//   projects.changes(cwd), projects.diff(cwd, path)     in the shape of createChanges() in src/session/changes.js; diff() gives null for a
//                                                  path that is not in the list
import { BASIS } from "../src/session/changes.js";
import path from "./node/path.js";

const NO_REPOSITORY = "This folder is not in a git repository, so there is nothing to compare it with.";

const linesOf = (text) => (text === "" ? [] : text.replace(/\n$/, "").split("\n"));

/** Each line of both texts, once, in order: { mark: " " | "-" | "+", text }. */
export function compare(before, after) {
  const [a, b] = [linesOf(before), linesOf(after)];
  const common = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1)); // the longest common part from here to the end
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) common[i][j] = a[i] === b[j] ? common[i + 1][j + 1] + 1 : Math.max(common[i + 1][j], common[i][j + 1]);
  const out = [];
  let [i, j] = [0, 0];
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) out.push({ mark: " ", text: a[i++] }), j++;
    else if (i < a.length && (j === b.length || common[i + 1][j] >= common[i][j + 1])) out.push({ mark: "-", text: a[i++] });
    else out.push({ mark: "+", text: b[j++] });
  }
  return out;
}

const AROUND = 3; // unchanged lines shown on each side, as git does

/** The lines that differ, with a few around them, as git writes them. */
export function unified(before, after) {
  const all = compare(before, after);
  const near = all.map((_, i) => all.slice(Math.max(0, i - AROUND), i + AROUND + 1).some((l) => l.mark !== " "));
  let [old, now, text] = [0, 0, ""];
  for (let i = 0; i < all.length; ) {
    if (!near[i]) {
      old++, now++, i++;
      continue;
    }
    let end = i;
    while (end < all.length && near[end]) end++;
    const part = all.slice(i, end);
    const [had, has] = ["+", "-"].map((other) => part.filter((l) => l.mark !== other).length);
    const within = all.slice(0, i).filter((l) => l.mark !== "+" && /^(?!import\b)[A-Za-z_$]/.test(l.text)).at(-1)?.text; // the function it is in
    text += `@@ -${had ? old + 1 : old},${had} +${has ? now + 1 : now},${has} @@${within ? ` ${within}` : ""}\n${part.map((l) => l.mark + l.text).join("\n")}\n`;
    [old, now, i] = [old + had, now + has, end];
  }
  return text;
}

export function madeUpProjects(fs, root) {
  const filesIn = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? filesIn(path.join(dir, e.name)) : [path.join(dir, e.name)]));
  const first = new Map(filesIn(root).map((file) => [file, fs.readFileSync(file, "utf8")]));

  function listed(cwd) {
    const now = new Map(filesIn(cwd).map((file) => [file, fs.readFileSync(file, "utf8")]));
    const names = [...new Set([...now.keys(), ...[...first.keys()].filter((f) => f.startsWith(`${cwd}/`))])].sort();
    return names.filter((f) => first.get(f) !== now.get(f)).map((file) => {
      const [before, after] = [first.get(file) ?? "", now.get(file) ?? ""];
      const lines = compare(before, after);
      const count = (mark) => lines.filter((l) => l.mark === mark).length;
      const status = !first.has(file) ? { status: "added", untracked: true } : now.has(file) ? { status: "modified" } : { status: "deleted" };
      return { path: path.relative(cwd, file), ...status, added: count("+"), removed: count("-"), before, after };
    });
  }
  const isProject = (cwd) => typeof cwd === "string" && path.dirname(cwd) === root && fs.existsSync(cwd);

  return {
    changes(cwd) {
      if (!isProject(cwd)) return { basis: BASIS, files: [], truncated: false, unavailable: NO_REPOSITORY, reason: "not_a_work_tree" };
      return { basis: BASIS, files: listed(cwd).map(({ before, after, ...file }) => file), truncated: false };
    },
    diff(cwd, wanted) {
      const file = isProject(cwd) ? listed(cwd).find((f) => f.path === wanted) : null;
      return file ? { path: wanted, diff: unified(file.before, file.after), truncated: false } : null;
    },
  };
}
