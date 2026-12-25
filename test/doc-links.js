// The documents of the repository and what they link to, for the tests of them (docs.test.js, package.test.js).
import fs from "node:fs";
import path from "node:path";

/** The documents a reader is meant to see, by their path from the repository: the ones at its top and in docs/. Not the plans, which are not in it. */
export const documents = (root) => ["", "docs/"].flatMap((dir) => fs.readdirSync(path.join(root, dir)).filter((f) => f.endsWith(".md")).map((f) => dir + f));

/** What a document links to inside the repository: [{ href, file, heading, picture }]. Whole addresses, comments and code are left out. */
export function linksOf(name, text) {
  const plain = text.replace(/<!--[\s\S]*?-->/g, "").replace(/^```[\s\S]*?^```/gm, "").replace(/`[^`\n]*`/g, "");
  return [...plain.matchAll(/(!?)\[(?:[^\][]|\[[^\]]*\])*\]\(([^)\s]+)\)/g)].filter((m) => !/^[a-z][a-z+.-]*:/i.test(m[2])).map(([, picture, href]) => {
    const [to, heading = ""] = href.split("#");
    return { href, file: to ? path.posix.normalize(path.posix.join(path.posix.dirname(name), to)) : name, heading, picture: Boolean(picture) };
  });
}

/** The headings of a document, as GitHub names them in an address. */
export const headingsOf = (text) => new Set([...text.replace(/^```[\s\S]*?^```/gm, "").matchAll(/^#+ (.+)$/gm)].map((m) => m[1].toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, "").replace(/\s/g, "-")));
