// The kit's (web/kit/): Markdown drawn as DOM nodes, with createElement and textContent only. What a reply says is never given
// to the browser as HTML: a tag written in a reply is text on the page. A link is shown as its words followed by its address,
// and can be pressed only when the address is plainly http or https. Pictures are not loaded: they are shown as links.
// Covered: paragraphs, headings, bullet and numbered lists (nested), fenced code, block quotes, rules, tables, inline code,
// bold, italic, struck text, links and bare addresses. Anything else stays as the text it was written as.
// markdownWords() is the same text as plain words on one line, for a place that has room for a sentence or two.

import { el } from "./dom.js";

const MAX_DEPTH = 12; // quotes and lists nested deeper than this are drawn as plain text
const MAX_INLINE_DEPTH = 8;
const MAX_LABEL = 1000; // a link's words, and its address, are looked for this far and no further
const MAX_ADDRESS = 2100;
const HEADING_TAGS = ["h3", "h4", "h5", "h6", "h6", "h6"]; // the page's own headings are h1 and h2

const FENCE = /^( {0,3})(`{3,}|~{3,})(.*)$/;
const HEADING = /^ {0,3}(#{1,6})[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/;
const RULE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const QUOTE = /^ {0,3}>/;
const ITEM = /^( {0,3})([-*+]|\d{1,9}[.)])(?:( +)(.*))?$/;
const TABLE_RULE = /^ {0,3}\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/;
const PUNCT = /[!-/:-@[-`{-~]/;
const WORD = /[\p{L}\p{N}]/u;

const AUTO = { dir: "auto" }; // the writing direction is that of the words themselves (Arabic, Hebrew), block by block; code keeps its own

/** The text as Markdown, in a new `<div class="md">`. */
export function renderMarkdown(text) {
  const root = el("div", { class: "md" });
  const lines = String(text ?? "").replace(/\r\n?/g, "\n").split("\n").map((l) => l.replace(/^[ \t]*\t[ \t]*/, (s) => s.replace(/\t/g, "    ")));
  blocks(lines, root, 0, false);
  return root;
}

const ENDS = /[.!?:;,\u2026\u3002\uff01\uff1f]["')\]\u201d\u2019]*$/; // a block that ends like this needs no full stop before the next
const BLOCK = /^(?:pre|hr|ul|ol|li|blockquote|div|p|h\d)$/;
const PLAIN_TAG = /<\/?(?:br|hr|details|summary|b|i|em|strong|p|div|span|sub|sup|kbd|center)(?:\s[^<>]*)?\/?>/gi;

/**
 * What Markdown says, as words on one line: no marks, no addresses behind links, and no code blocks, rules or tables (a text that is
 * nothing else is said to be that: "(code)", "(a table)"). A heading ends in a colon, and every other block in a full stop where it has no
 * ending of its own, so what stood on lines of its own still reads as sentences.
 */
export function markdownWords(text) {
  const said = [];
  let left = ""; // what was passed over first
  const inlineWords = (n) => {
    if (n.nodeType === 3) return n.textContent.replace(PLAIN_TAG, " ");
    if (n.localName === "br") return " ";
    if (n.localName === "code") return n.textContent;
    return n.classList.contains("md-addr") ? "" : [...n.childNodes].map(inlineWords).join("");
  };
  const add = (raw, end) => {
    const s = raw.replace(/\s+/g, " ").trim();
    if (s) said.push({ s, end });
  };
  const walk = (parent) => {
    let own = ""; // words straight in a list's item, with no paragraph around them
    for (const n of parent.childNodes) {
      const tag = n.localName ?? "";
      if (!BLOCK.test(tag)) {
        own += inlineWords(n);
        continue;
      }
      add(own, ".");
      own = "";
      if (tag === "pre" || tag === "div") left ||= tag === "pre" ? "(code)" : "(a table)";
      else if (/^h\d$/.test(tag)) add(inlineWords(n), ":");
      else if (tag === "p") add(inlineWords(n), ".");
      else walk(n);
    }
    add(own, ".");
  };
  walk(renderMarkdown(text));
  return said.map(({ s, end }, i) => (i === said.length - 1 || ENDS.test(s) ? s : s + end)).join(" ") || left;
}

/** A web address that may be followed (http or https, no name or password in it), or null. */
export function webAddress(dest) {
  if (!/^https?:\/\/[^\s\u0000-\u001f\u007f<>"'`\\]+$/i.test(dest)) return null;
  try {
    const url = new URL(dest);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (url.username || url.password) return null;
    return url.href;
  } catch {
    return null;
  }
}

const indentOf = (line) => line.length - line.trimStart().length;
const isBlank = (line) => !line.trim();

function fenceOpen(line) {
  const m = FENCE.exec(line);
  if (!m) return null;
  if (m[2][0] === "`" && m[3].includes("`")) return null;
  return { indent: m[1].length, char: m[2][0], size: m[2].length };
}

function fenceClose(line, fence) {
  const s = line.trim();
  if (s.length < fence.size || indentOf(line) > 3) return false;
  for (const c of s) if (c !== fence.char) return false;
  return true;
}

/** Whether this line begins something other than a paragraph, so a paragraph before it ends. */
function startsBlock(line) {
  if (fenceOpen(line) || HEADING.test(line) || RULE.test(line) || QUOTE.test(line)) return true;
  const m = ITEM.exec(line);
  return !!m && !!m[4] && (!/\d/.test(m[2]) || /^1[.)]$/.test(m[2]));
}

function blocks(lines, parent, depth, tight) {
  if (depth > MAX_DEPTH) {
    parent.append(el("p", { ...AUTO, text: lines.join("\n") }));
    return;
  }
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (isBlank(line)) {
      i++;
      continue;
    }
    const fence = fenceOpen(line);
    if (fence) {
      const body = [];
      let j = i + 1;
      for (; j < lines.length && !fenceClose(lines[j], fence); j++) body.push(lines[j].slice(Math.min(indentOf(lines[j]), fence.indent)));
      parent.append(el("pre", { class: "md-code" }, el("code", { text: body.join("\n") })));
      i = j + 1;
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading && heading[2]) {
      const node = el(HEADING_TAGS[heading[1].length - 1], AUTO);
      inline(heading[2], node, 0, false);
      parent.append(node);
      i++;
      continue;
    }
    if (RULE.test(line)) {
      parent.append(el("hr"));
      i++;
      continue;
    }
    if (QUOTE.test(line)) {
      const inner = [];
      for (; i < lines.length && QUOTE.test(lines[i]); i++) inner.push(lines[i].replace(/^ {0,3}> ?/, ""));
      const node = el("blockquote", AUTO);
      blocks(inner, node, depth + 1, false);
      parent.append(node);
      continue;
    }
    if (ITEM.test(line)) {
      i = list(lines, i, parent, depth);
      continue;
    }
    if (line.includes("|") && i + 1 < lines.length && lines[i + 1].includes("|") && TABLE_RULE.test(lines[i + 1])) {
      const head = cells(line);
      const marks = cells(lines[i + 1]);
      if (head.length === marks.length) {
        i = table(lines, i, head, marks, parent);
        continue;
      }
    }
    const para = [line.trimStart()];
    for (i++; i < lines.length && !isBlank(lines[i]) && !startsBlock(lines[i]); i++) para.push(lines[i].trimStart());
    const words = para.join("\n").trimEnd();
    if (tight) inline(words, parent, 0, false);
    else {
      // Inside a list or a quote the whole of it goes one way, with its marks or its rule on the side it starts from.
      const node = el("p", /^(li|blockquote)$/i.test(parent.localName ?? "") ? {} : AUTO);
      inline(words, node, 0, false);
      parent.append(node);
    }
  }
}

/** A list that starts at lines[i]; returns the index of the first line after it. */
function list(lines, i, parent, depth) {
  const first = ITEM.exec(lines[i]);
  const ordered = /\d/.test(first[2]);
  const node = el(ordered ? "ol" : "ul", AUTO);
  if (ordered && parseInt(first[2], 10) !== 1) node.setAttribute("start", String(parseInt(first[2], 10)));
  const items = [];
  let loose = false;
  while (i < lines.length) {
    const m = ITEM.exec(lines[i]);
    if (!m || /\d/.test(m[2]) !== ordered || RULE.test(lines[i])) break;
    const gap = m[3]?.length ?? 0;
    const offset = m[1].length + m[2].length + (m[4] && gap <= 4 ? gap : 1); // where the item's own text starts
    const lean = Math.min(offset, m[1].length + 2); // a line indented this far is the item's (two spaces is enough)
    const own = [m[4] ?? ""];
    let j = i + 1;
    while (j < lines.length) {
      const l = lines[j];
      if (isBlank(l)) {
        let k = j;
        while (k < lines.length && isBlank(lines[k])) k++;
        if (k < lines.length && indentOf(lines[k]) >= lean) {
          for (; j < k; j++) own.push("");
          loose = true;
          continue;
        }
        break;
      }
      const ind = indentOf(l);
      if (ind >= lean) own.push(l.slice(Math.min(ind, offset)));
      else if (!startsBlock(l) && !ITEM.test(l) && own[own.length - 1].trim()) own.push(l.trimStart()); // a paragraph carried on
      else break;
      j++;
    }
    items.push(own);
    i = j;
    // Blank lines, then another item of this list: the list goes on, and its items are set apart.
    let k = j;
    while (k < lines.length && isBlank(lines[k])) k++;
    if (k === j) continue;
    const next = k < lines.length ? ITEM.exec(lines[k]) : null;
    if (!next || /\d/.test(next[2]) !== ordered || RULE.test(lines[k])) break;
    loose = true;
    i = k;
  }
  for (const own of items) {
    const li = el("li");
    blocks(own, li, depth + 1, !loose);
    node.append(li);
  }
  parent.append(node);
  return i;
}

/** The cells of a table row: split at `|`, where `\|` is a bar in the text. */
function cells(row) {
  let s = row.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|") && !s.endsWith("\\|")) s = s.slice(0, -1);
  const out = [];
  let cell = "";
  for (let i = 0; i < s.length; i++) {
    if (s[i] === "\\" && s[i + 1] === "|") {
      cell += "|";
      i++;
    } else if (s[i] === "|") {
      out.push(cell.trim());
      cell = "";
    } else cell += s[i];
  }
  out.push(cell.trim());
  return out;
}

function table(lines, i, head, marks, parent) {
  const sides = marks.map((m) => (m.endsWith(":") ? (m.startsWith(":") ? "md-center" : "md-right") : false));
  const row = (tag, texts) => {
    const tr = el("tr");
    for (let c = 0; c < head.length; c++) {
      const cell = el(tag, { ...AUTO, class: sides[c] });
      inline(texts[c] ?? "", cell, 0, false);
      tr.append(cell);
    }
    return tr;
  };
  const body = el("tbody");
  let j = i + 2;
  for (; j < lines.length && !isBlank(lines[j]) && lines[j].includes("|"); j++) body.append(row("td", cells(lines[j])));
  parent.append(el("div", { class: "md-table" }, el("table", {}, el("thead", {}, row("th", head)), body)));
  return j;
}

// -- within a line

const runOf = (text, i) => {
  let n = 1;
  while (text[i + n] === text[i]) n++;
  return n;
};

/** Where the run of `size` backticks that closes the one at `i` starts, or -1. */
function tickClose(text, i, size, dead) {
  if (dead.has("`" + size)) return -1;
  for (let k = text.indexOf("`", i + size); k >= 0; ) {
    const n = runOf(text, k);
    if (n === size) return k;
    k = text.indexOf("`", k + n);
  }
  dead.add("`" + size);
  return -1;
}

/** Where the `size` marks of `c` that close an emphasis begun before `from` start, or -1. */
function markClose(text, from, c, size, dead) {
  const key = c + size;
  if (dead.has(key)) return -1;
  for (let j = from; j < text.length; j++) {
    const ch = text[j];
    if (ch === "\\") {
      j++;
      continue;
    }
    if (ch === "`") {
      const n = runOf(text, j);
      const end = tickClose(text, j, n, dead);
      j = end < 0 ? j + n - 1 : end + n - 1;
      continue;
    }
    if (ch !== c) continue;
    const n = runOf(text, j);
    // A run longer than asked for closes with its last marks; a single mark never closes a pair, nor a pair a single.
    const at = n === size ? j : n > size && (size > 1 || n !== 2) ? j + n - size : -1;
    const ok = at > from && !/\s/.test(text[j - 1]) && (c !== "_" || !WORD.test(text[j + n] ?? ""));
    if (ok) return at;
    j += n - 1;
  }
  dead.add(key);
  return -1;
}

/** A link written as [words](address) at text[i] === "[": its words, its address and where it ends; or null. */
function linkAt(text, i) {
  const stop = Math.min(text.length, i + MAX_LABEL);
  let depth = 0;
  let j = i;
  for (; j < stop; j++) {
    const ch = text[j];
    if (ch === "\\") j++;
    else if (ch === "[") depth++;
    else if (ch === "]" && --depth === 0) break;
  }
  if (j >= stop || text[j + 1] !== "(") return null;
  const end = Math.min(text.length, j + MAX_ADDRESS);
  let k = j + 2;
  for (let open = 0; k < end; k++) {
    const ch = text[k];
    if (ch === "\\") k++;
    else if (ch === "\n") return null;
    else if (ch === "(") open++;
    else if (ch === ")" && open-- === 0) break;
  }
  if (k >= end) return null;
  let dest = text.slice(j + 2, k).trim();
  const titled = /^(\S+)\s+(?:"[^"]*"|'[^']*'|\([^)]*\))$/.exec(dest);
  if (titled) dest = titled[1];
  if (dest.startsWith("<") && dest.endsWith(">")) dest = dest.slice(1, -1);
  return { label: text.slice(i + 1, j), dest, end: k + 1 };
}

/** A link: its words (pressable only for a web address), then the address itself unless the words are the address. */
function link(label, dest, parent, depth, inLink) {
  const href = inLink ? null : webAddress(dest);
  const words = href ? el("a", { class: "md-link", href, target: "_blank", rel: "noopener noreferrer" }) : el("span", { class: "md-link" });
  if (!label.trim() || label === dest) words.textContent = dest;
  else inline(label.trim(), words, depth + 1, true);
  parent.append(words);
  if (dest && label.trim() && dest !== label.trim()) parent.append(el("span", { class: "md-addr", text: ` (${dest})` }));
}

function inline(text, parent, depth, inLink) {
  if (depth > MAX_INLINE_DEPTH) {
    parent.append(text);
    return;
  }
  const dead = new Set(); // marks already looked for and not found closed: not looked for again
  let buf = "";
  const flush = () => {
    if (buf) parent.append(buf);
    buf = "";
  };
  const wrap = (tag, inner) => {
    flush();
    const node = el(tag);
    inline(inner, node, depth + 1, inLink);
    parent.append(node);
    return node;
  };
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === "\\") {
      const next = text[i + 1];
      if (next === "\n") {
        flush();
        parent.append(el("br"));
        i += 2;
        continue;
      }
      if (next && PUNCT.test(next)) {
        buf += next;
        i += 2;
        continue;
      }
    } else if (c === "\n") {
      const hard = /  $/.test(buf);
      buf = buf.replace(/[ \t]+$/, "");
      if (hard) {
        flush();
        parent.append(el("br"));
      } else buf += "\n";
      i++;
      continue;
    } else if (c === "`") {
      const n = runOf(text, i);
      const end = tickClose(text, i, n, dead);
      if (end >= 0) {
        let code = text.slice(i + n, end).replace(/\n/g, " ");
        if (code.length > 2 && code.startsWith(" ") && code.endsWith(" ") && code.trim()) code = code.slice(1, -1);
        flush();
        parent.append(el("code", { text: code }));
        i = end + n;
        continue;
      }
      buf += text.slice(i, i + n);
      i += n;
      continue;
    } else if (c === "*" || c === "_" || (c === "~" && text[i + 1] === "~")) {
      const n = runOf(text, i);
      const size = c === "~" ? 2 : n;
      const after = text[i + n];
      const opens = n <= 3 && (c !== "~" || n === 2) && after !== undefined && !/\s/.test(after) && (c !== "_" || !WORD.test(text[i - 1] ?? ""));
      const end = opens ? markClose(text, i + n, c, size, dead) : -1;
      if (end >= 0) {
        const inner = text.slice(i + n, end);
        if (c === "~") wrap("del", inner);
        else if (size === 1) wrap("em", inner);
        else if (size === 2) wrap("strong", inner);
        else {
          flush();
          const strong = el("strong");
          const em = el("em");
          inline(inner, em, depth + 1, inLink);
          strong.append(em);
          parent.append(strong);
        }
        i = end + size;
        continue;
      }
      buf += text.slice(i, i + n);
      i += n;
      continue;
    } else if (c === "[" || (c === "!" && text[i + 1] === "[")) {
      const at = c === "!" ? i + 1 : i;
      const found = linkAt(text, at);
      if (found) {
        flush();
        link(found.label, found.dest, parent, depth, inLink);
        i = found.end;
        continue;
      }
    } else if (c === "<" && !inLink) {
      const m = /^<(https?:\/\/[^\s<>]+)>/i.exec(text.slice(i, i + MAX_ADDRESS));
      if (m) {
        flush();
        link(m[1], m[1], parent, depth, inLink);
        i += m[0].length;
        continue;
      }
    } else if ((c === "h" || c === "H") && !inLink && !WORD.test(text[i - 1] ?? "") && /^https?:\/\//i.test(text.slice(i, i + 8))) {
      let addr = /^[^\s<>`]+/.exec(text.slice(i, i + MAX_ADDRESS))[0];
      for (;;) {
        const last = addr[addr.length - 1];
        if (/[.,;:!?'"*_~]/.test(last)) addr = addr.slice(0, -1);
        else if ((last === ")" && !addr.includes("(")) || (last === "]" && !addr.includes("["))) addr = addr.slice(0, -1);
        else break;
      }
      if (webAddress(addr)) {
        flush();
        link(addr, addr, parent, depth, inLink);
        i += addr.length;
        continue;
      }
    }
    buf += c;
    i++;
  }
  flush();
}
