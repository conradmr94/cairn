// What can be told from the text of a command, for private-links.js: whether it could go through a link that leads to the saved keys. A shell can say
// a thing in more ways than are known here, so each of these answers on the careful side when it cannot tell, and says which side that is.
//
//   plain(command, cwd, roots)     surely reads nothing by a link that it does not name. Not sure: false
//   moves(command, cwd, loose)     can move one of these links, or a folder that one is in. Not sure: true
//   reads(command)                 has a program in it that prints what is in files, of those Claude Code runs unasked, or a git that does
//   brings(command)                has a program in it that can put links into a folder: git, an archive's, `ln`, `rsync`
//   settled(command, cwd)          reads by names that are all there now, so that a new folder makes no difference to it. Not sure: false
//   leaves(command)                can name something outside the folder it runs in. Not sure: true
//
// What Claude Code runs unasked was tried with the real 2.1.358, 1500 programs one by one: READERS has those of them that print what is in a file,
// TAKES_A_LIST those that only do so with an option (`wc --files0-from=x` says of each line in x that there is no such file).
import fs from "node:fs";
import path from "node:path";

const real = (p) => {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return null;
  }
};
const within = (p, dir) => p === dir || p.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep);

// Commands that read only what they name, each with the flags that keep it so. Without -L no `rg` goes through a link; `grep -r` does on some systems.
const PLAIN = {
  pwd: /^$/, echo: /^-[neE]+$/, ls: /^-[lah1trS]+$/, cat: /^-[nAbs]+$/, head: /^-(n|c|\d+)$/, tail: /^-(n|c|\d+)$/, wc: /^-[lwc]+$/,
  grep: /^-[inclvwoEFqhHABC\d]+$/, rg: /^-[inclvwoFSqABC\d]+$/, find: /^-(i?name|type|maxdepth|mindepth|not)$/,
};
const PLAIN_GIT = /^(status|log|branch|rev-parse|show|diff)$/;

/**
 * The simple commands of a command, each as its words without their quotes; null when anything in it could mean more than it says. A word goes on
 * to the next space: `a"b"` is one for the shell, and is not taken for two here. `*` and `?` are left in a word that has no quotes.
 */
function simple(command) {
  const all = command.split(/&&|\|\||;|\|/).map((one) => {
    const words = [];
    const next = /\s*("[^"$`\\!]*"|'[^']*'|[\w./,:@=+%*?-]+)(?=\s|$)/y;
    while (next.lastIndex < one.trimEnd().length) {
      const word = next.exec(one)?.[1];
      if (!word) return null;
      words.push(word.replace(/^(["'])(.*)\1$/s, "$2"));
    }
    return words;
  });
  return /\n/.test(command) || all.includes(null) ? null : all;
}

/** Whether there is a `*` or `?` that the shell would put names in the place of. */
const hasStar = (command) => /[*?]/.test(command.replace(/"[^"]*"|'[^']*'/g, ""));

export function plain(command, cwd, roots) {
  const tops = roots.map(real).filter(Boolean);
  if (hasStar(command)) return false;
  return (simple(command) ?? [[]]).every(([name, ...rest]) => {
    const git = name === "git" && PLAIN_GIT.test(rest[0] ?? "");
    if (!git && !Object.hasOwn(PLAIN, name ?? "")) return false;
    return rest.every((w) => {
      if (w.startsWith("-")) return git ? /^--?[a-z\d-]+(=[\w-]+)?$/.test(w) && w !== "--no-index" : PLAIN[name].test(w);
      const to = real(path.isAbsolute(w) ? w : `${cwd}${path.sep}${w}`);
      return !to || tops.some((t) => within(to, t)); // what is not there is a word to look for, or nothing
    });
  });
}

/** Whether a command can move one of these links, or copy it as a link, by itself or with a folder it is in. When that cannot be told from its text, it can. */
export function moves(command, cwd, loose) {
  const copies = /\bcp\b/.test(command) && /\s(-\w*[adPrR]|--)/.test(command); // without one of these `cp` makes no link
  if (!loose.length || !(copies || /\bmv\b/.test(command))) return false;
  const all = simple(command);
  if (!all || /\b(cd|pushd|popd|xargs)\b/.test(command)) return true;
  return all.filter((words) => words.includes("mv") || (copies && words.includes("cp"))).some((words) => {
    // The last word is where it goes, unless a flag names that.
    const taken = !/^(mv|cp)$/.test(words[0]) || words.some((w) => /^(-\w*t|--t)/.test(w)) ? words : words.slice(0, -1);
    return taken.some((w) => {
      const p = path.resolve(real(cwd) ?? cwd, w.replace(/[^/]*[*?].*$/s, "")); // with a star: anything in the folder before it
      const names = [p, path.join(real(path.dirname(p)) ?? path.dirname(p), path.basename(p))];
      return names.some((from) => loose.some((l) => within(l, from)));
    });
  });
}

const READERS = "[bx]?z?cat|tac|head|tail|less|more|bat|batcat|nl|z?e?f?grep|rg|ag|strings|od|xxd|hd|hexdump|base32|base64|sort|uniq|cut|paste|comm|join|column|fold|fmt|pr|rev|expand|unexpand|tsort|split|look|numfmt|jq|yq|cmp|s?diff|colordiff|sed|[gm]?awk|xargs|man|info";
const READER = new RegExp(`^(?:.*/)?(?:${READERS})$`);
const TAKES_A_LIST = [[/^(.*\/)?(wc|du)$/, /^--f/], [/^(.*\/)?find$/, /^-files0/], [/^(.*\/)?date$/, /^(-\w*f|--f)/], [/^(.*\/)?file$/, /^(-\w*[fm]|--[fm])/], [/^(.*\/)?tree$/, /^--(fr|gitf|info)/], [/^(.*\/)?(fd|fdfind)$/, /^--ig/]];
const LINKER = /^(?:.*\/)?(?:ln|tar|bsdtar|gtar|unzip|7z\w*|cpio|pax|rsync|patch|hg|sl|svn|jj)$/;
const HOST = /^(?:.*\/)?(?:gh|glab|hub)$/; // a host of repositories: some of what these do is a checkout
const GIT = /^(?:.*\/)?git$/;
const RUNS = /^(?:.*\/)?(?:timeout|time|env|command|builtin|exec|eval|nice|nohup|stdbuf|setsid|sudo|doas|xargs|parallel|watch|busybox|find|fd|fdfind|(?:ba|z|da|k)?sh)$/; // these can start another program
const NO_WRAPPER = /^(?:.*\/)?(?:echo|printf|true|false|cd|ls|pwd|mkdir|rmdir|touch|rm|cp|mv|test|\[|which|type|whereis|export|set|unset|basename|dirname|realpath|readlink|stat|wc|du|df|date|file|tree|sleep|kill)$/; // these start none
const WALKS = /^(?:rg|ag|find|fd|fdfind)$/; // these go through folders without being told to
const QUIET_GIT = /^(add|blame|branch|cat-file|check-ignore|commit|config|describe|diff|fetch|gc|grep|help|log|ls-files|ls-remote|ls-tree|merge-base|notes|push|reflog|remote|rev-list|rev-parse|shortlog|show|status|tag|version)$/;
/** The words of a simple command from its program on: `X=1 cat a` and `then cat a` are `cat a`. */
const fromProgram = (words) => words.slice(words.findIndex((w) => !/^(\w+=.*|if|then|elif|else|while|until|do|!)$/.test(w)) >>> 0);
/** Every word there is, for a text that is not understood: what is asked about because of it, Claude Code mostly asks about by itself. */
const anyWord = (command) => command.replace(/["'\\]/g, "").split(/[\s;&|(){}`<>!]+/);
/** The same, the words of each simple command by themselves. */
const anyCommand = (command) => command.replace(/["'\\]/g, "").split(/[;&|()`<>\n]+/).map((one) => one.split(/\s+/).filter(Boolean));

/**
 * What a program that is not known starts, when it could be one that starts another: `ionice -c 2 cat a`, `script -c 'cat a'`. A list of commands:
 * from the first word on that is not an option, a number or a variable, each `git` with what follows it, and each word that is a command itself.
 */
function started([name = "", ...rest]) {
  if (READER.test(name) || GIT.test(name) || LINKER.test(name) || HOST.test(name) || NO_WRAPPER.test(name)) return [];
  const from = rest.findIndex((w) => !/^(-.*|[\d.]+[a-z]?|\w+=.*)$/s.test(w));
  return [...(from < 0 ? [] : [rest.slice(from)]), ...rest.flatMap((w, i) => (GIT.test(w) ? [rest.slice(i)] : /\s/.test(w) ? [anyWord(w).filter(Boolean)] : []))];
}

/**
 * Whether git, with these words after it, prints a file that is no part of a commit: `grep` and `blame` read the files that are there, by a link that a
 * folder of theirs has become; `diff` of two files, which a repository need not have; and what takes a file to go by, which it tells when it cannot
 * (`--pathspec-from-file=x`) or puts in a commit (`-F x`). Options can be cut short.
 */
function gitReads(words) {
  if (words.some((w) => /^--(no-i|paths|fil?($|=)|file|exclude-f)/.test(w))) return true;
  const at = words.findIndex((w, i) => !w.startsWith("-") && !/^(-[cC]|--(git-dir|work-tree|namespace|exec-path))$/.test(words[i - 1] ?? ""));
  const [name, ...rest] = at < 0 ? [] : words.slice(at);
  if (/^(commit|tag|merge|notes)$/.test(name) && rest.some((w) => /^-[a-zA-Z]*F/.test(w))) return true;
  if (/^(blame|annotate|grep)$/.test(name)) return true;
  if (!/^diff(tool)?$/.test(name)) return false;
  const files = rest.filter((w, i) => !w.startsWith("-") || (w === "--" && rest.slice(0, i).some((x) => !x.startsWith("-"))));
  return files.length === 2 || files.some((w) => /[*?[{$]/.test(w)); // one that the shell puts others in the place of can be two
}

// What comes after an option of these is no file: `head -n 5`, `cut -d , -f 1`. A file can be called 5, too: `cat -n 5`.
const TAKES_VALUE = { head: /^-[nc]$/, tail: /^-[nc]$/, sort: /^-[kt]$/, cut: /^-[bcdf]$/, grep: /^-[ABCm]$/, egrep: /^-[ABCm]$/, fgrep: /^-[ABCm]$/, fold: /^-w$/ };
// Programs that have what to do as their first word, and which such words are known to name no file.
const DOES = { grep: /^/, egrep: /^/, fgrep: /^/, sed: /^(s([/|,#]).*\2[gpI\d]*|[\d,$]+[pdq])$/, awk: /^(?![^]*(ARG|getline|@))/, jq: /^(?![^]*(import|include))/ };
const HARMLESS_LONG = /^--(color|colour|reverse|unique|numeric-sort|count|ignore-case|invert-match|only-matching|line-buffered|raw-output|compact-output|quiet|lines|bytes|max-count|fields|delimiter)(=[\w.,:-]*)?$/;
/** Whether a program behind a pipe surely reads what comes out of the one before, and no file. */
function readsPipe(name, rest) {
  const words = rest.filter((w, i) => !TAKES_VALUE[name]?.test(rest[i - 1] ?? ""));
  const files = words.filter((w) => !w.startsWith("-"));
  if (files.length > (DOES[name] ? 1 : 0) || (files.length && (!DOES[name].test(files[0]) || (name === "sed" && /[;\n{}]/.test(files[0]))))) return false;
  // Letters that take a file, go through folders, or say what to do, so that the first word is a file.
  const not = !DOES[name] ? /^$/ : /grep/.test(name) ? /[efrRL]/ : name === "jq" ? /[fL]/ : /[efiE]/;
  return words.every((w) => !w.startsWith("-") || w === "-" || (HARMLESS_LONG.test(w) || (/^-\w[\w.,:-]*$/.test(w) && !not.test(w))));
}

export function reads(command) {
  const text = command.replace(/["'\\]/g, "");
  if (/(^|[^<])<(?!<)/.test(text)) return true;
  const all = simple(command);
  if (!all) {
    const listed = (w, after) => (GIT.test(w) && gitReads(after)) || TAKES_A_LIST.some(([program, option]) => program.test(w) && after.some((x) => option.test(x)));
    const subcommand = (w, before) => w === "diff" && GIT.test(before ?? "");
    return anyWord(command).some((w, i, words) => READER.test(w) && !subcommand(w, words[i - 1])) || anyCommand(command).some((words) => words.some((w, i) => listed(w, words.slice(i + 1))));
  }
  // Behind a pipe a program with no file to read reads what comes out of the one before.
  const piped = [...command.replace(/"[^"]*"|'[^']*'/g, "").matchAll(/&&|\|\||;|\|/g)].map((m) => m[0] === "|");
  const one = (words, behindPipe, last = false) => {
    const [name = "", ...rest] = words;
    if (GIT.test(name)) return gitReads(rest);
    if (TAKES_A_LIST.some(([program, option]) => program.test(name) && rest.some((w) => option.test(w)))) return true;
    if (RUNS.test(name) && rest.some((w) => anyWord(w).some((x) => READER.test(x)))) return true;
    if (!READER.test(name)) return !last && started(words).some((w) => one(w, false, true));
    return !(behindPipe && readsPipe(path.basename(name), rest));
  };
  return all.map(fromProgram).some((words, i) => one(words, piped[i - 1]));
}

/** Whether these words, after `git`, make it write files that are in a commit. A name that is not known may be the person's own for one that does. */
function gitBrings(words) {
  const [name, next] = words.filter((w, i) => !w.startsWith("-") && !/^-[cC]$|^--(git-dir|work-tree)$/.test(words[i - 1] ?? ""));
  return !!name && !QUIET_GIT.test(name) && !(/^(stash|worktree|submodule|bisect)$/.test(name) && /^(list|show|status|log)$/.test(next ?? ""));
}
export function brings(command) {
  const all = simple(command);
  const within = (words) => words.some((w, i) => LINKER.test(w) || HOST.test(w) || (GIT.test(w) && gitBrings(words.slice(i + 1))));
  if (!all) return within(anyWord(command));
  const one = (words, last = false) => {
    const [name = "", ...rest] = words;
    if (RUNS.test(name)) return within(rest.flatMap(anyWord));
    if (HOST.test(name)) return rest.some((w) => /^(--)?(checkout|clone|co|sync|fork)$/.test(w));
    return LINKER.test(name) || (GIT.test(name) && gitBrings(rest)) || (!last && started(words).some((w) => one(w, true)));
  };
  return all.map(fromProgram).some((words) => one(words));
}

export function settled(command, cwd) {
  const all = hasStar(command) || /worktrees/.test(command) ? null : simple(command);
  return !!all && all.map(fromProgram).every(([name = "", ...rest]) => {
    if (RUNS.test(name) || name === "cd" || WALKS.test(name)) return false;
    if (READER.test(name) && rest.some((w) => /^(-\w*[rR]|--(de|re))/.test(w))) return false;
    const reader = READER.test(name) || (GIT.test(name) && gitReads(rest));
    return rest.every((w) => w.startsWith("-") || !w.includes("/") || !reader || real(path.resolve(cwd, w)));
  });
}

export const leaves = (command) => /\.\.|~|\$|`|\{|\.[*?[]|(^|[\s=:,(<>])(-\w+)?\/|\b(cd|pushd|popd)\s*(-\S*\s*)*($|[;&|\n)])/.test(command.replace(/["'\\]/g, "")) || /\bpopd\b/.test(command);
