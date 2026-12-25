// Undivided's own files that hold a secret: the saved connections (keys) and the login password's record. The files panel and the changes
// panel can be opened on a session in the home folder, and would show them like any other file. They are named there, and never read.
//
//   const isPrivate = createPrivateFiles([file, ...]);
//   isPrivate(path, stat?)  -> boolean     `path` is absolute. The file itself, whatever link leads to it (`stat`, when given, finds a hard
//                                          link by its device and inode), and what stands beside it with its name in its own: what is written
//                                          there for a moment (`<file>.<...>`), and what an editor or a person left (`<file>~`, `.<file>.swp`).
//                                          The case of a name does not count: some file systems take one for the other.
import fs from "node:fs";
import path from "node:path";

export const PRIVATE_WORDS = "that file holds a key or password of Undivided's own, so it is not shown here";

const real = (p) => {
  try {
    return fs.realpathSync(p);
  } catch {
    try {
      return path.join(fs.realpathSync(path.dirname(p)), path.basename(p)); // the file has gone; its folder may still be reached by a link
    } catch {
      return p;
    }
  }
};

export function createPrivateFiles(files) {
  return function isPrivate(asked, stat = null) {
    const names = [asked, real(asked)].map((n) => path.parse(n.toLowerCase()));
    for (const file of files) {
      for (const own of [file, real(file)].map((n) => path.parse(n.toLowerCase()))) if (names.some((n) => n.dir === own.dir && n.base.includes(own.base))) return true;
      if (!stat) continue;
      try {
        const st = fs.statSync(file);
        if (st.ino && st.ino === stat.ino && st.dev === stat.dev) return true;
      } catch { /* not there */ }
    }
    return false;
  };
}
