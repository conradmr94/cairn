// The kit's Markdown (web/kit/markdown.js): a reply's Markdown drawn as DOM nodes, on the page stand-in (test/fake-dom.js).
// What is held: each kind of block and mark becomes the element it should; what a reply says never becomes markup or a
// pressable address it should not be (raw HTML, javascript: links); and text built to be slow or deep still draws.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadPage } from "./fake-dom.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { renderMarkdown, webAddress } = await import(pathToFileURL(path.join(ROOT, "web", "kit", "markdown.js")).href);

let page;
before(() => {
  page = loadPage("<!doctype html><html><head><title>md</title></head><body></body></html>").install();
});
after(() => page.uninstall());

/** The tree in one line: <tag.class attr="v">kids</tag>, text as it is. */
function show(node) {
  if (node.nodeType !== 1) return node.textContent;
  const cls = node.className ? `.${node.className.split(/\s+/).join(".")}` : "";
  const attrs = ["href", "start", "target", "rel"].map((a) => [a, a === "href" ? node.href || node.getAttribute(a) : node.getAttribute(a)]).filter(([, v]) => v).map(([a, v]) => ` ${a}="${v}"`).join("");
  return `<${node.localName}${cls}${attrs}>${node.childNodes.map(show).join("")}</${node.localName}>`;
}
const md = (text) => renderMarkdown(text).childNodes.map(show).join("");
const all = (node, tag) => node.querySelectorAll(tag);

test("paragraphs: blank lines part them, a single line break does not", () => {
  assert.equal(md("one\ntwo\n\nthree"), "<p>one\ntwo</p><p>three</p>");
  assert.equal(md("a  \nb\\\nc"), "<p>a<br></br>b<br></br>c</p>", "two spaces or a backslash at the end of a line break it");
  assert.equal(md(""), "");
  assert.equal(md("\r\n\r\nwindows\r\nlines\r\n"), "<p>windows\nlines</p>");
  assert.equal(renderMarkdown("x").className, "md");
});

test("headings sit under the page's own, and need a space after the #", () => {
  assert.equal(md("# One\n## Two\n### Three\n#### Four\n###### Six"), "<h3>One</h3><h4>Two</h4><h5>Three</h5><h6>Four</h6><h6>Six</h6>");
  assert.equal(md("## With `code` and **bold** ##"), "<h4>With <code>code</code> and <strong>bold</strong></h4>");
  assert.equal(md("#hashtag"), "<p>#hashtag</p>");
  assert.equal(md("text\n# Heading\nmore"), "<p>text</p><h3>Heading</h3><p>more</p>", "a heading ends a paragraph");
});

test("lists: bullets, numbers, nesting, and items set apart", () => {
  assert.equal(md("- a\n- b\n* c"), "<ul><li>a</li><li>b</li><li>c</li></ul>");
  assert.equal(md("1. a\n2. b"), "<ol><li>a</li><li>b</li></ol>");
  assert.equal(md("3) a\n4) b"), '<ol start="3"><li>a</li><li>b</li></ol>');
  assert.equal(md("- a\n  - b\n    - c\n- d"), "<ul><li>a<ul><li>b<ul><li>c</li></ul></li></ul></li><li>d</li></ul>");
  assert.equal(md("1. a\n  - under a number, two spaces in\n2. b"), "<ol><li>a<ul><li>under a number, two spaces in</li></ul></li><li>b</li></ol>");
  assert.equal(md("- a\n\n- b"), "<ul><li><p>a</p></li><li><p>b</p></li></ul>", "a blank line between items sets them apart");
  assert.equal(md("1. a\n\n   more\n\n2. b"), "<ol><li><p>a</p><p>more</p></li><li><p>b</p></li></ol>");
  assert.equal(md("intro:\n- a\n- b\n\nafter"), "<p>intro:</p><ul><li>a</li><li>b</li></ul><p>after</p>");
  assert.equal(md("- a\n1. b"), "<ul><li>a</li></ul><ol><li>b</li></ol>", "another kind of marker is another list");
  assert.equal(md("- a\ncarried on"), "<ul><li>a\ncarried on</li></ul>");
  assert.equal(md("1986 was a year.\n2 * 3 - 4"), "<p>1986 was a year.\n2 * 3 - 4</p>");
  assert.equal(md("-not a list\n*nor this*"), "<p>-not a list\n<em>nor this</em></p>");
});

test("fenced code is kept as written, and nothing in it is read as Markdown", () => {
  assert.equal(md("```js\nconst a = `x`;\n\n  **not bold**\n```\nafter"), '<pre.md-code><code>const a = `x`;\n\n  **not bold**</code></pre><p>after</p>');
  assert.equal(md("~~~\n```\ninner\n```\n~~~"), "<pre.md-code><code>```\ninner\n```</code></pre>");
  assert.equal(md("````\n```\n````"), "<pre.md-code><code>```</code></pre>", "a longer fence holds a shorter one");
  assert.equal(md("```\nnever closed\n# still code"), "<pre.md-code><code>never closed\n# still code</code></pre>", "a fence still open (text arriving) runs to the end");
  assert.equal(md("- item\n  ```\n  code\n  ```"), "<ul><li>item<pre.md-code><code>code</code></pre></li></ul>");
  assert.equal(md("```\n<script>alert(1)</script>\n```"), "<pre.md-code><code><script>alert(1)</script></code></pre>");
});

test("inline code, bold, italic and struck text", () => {
  assert.equal(md("a `b` c"), "<p>a <code>b</code> c</p>");
  assert.equal(md("``a ` b``"), "<p><code>a ` b</code></p>");
  assert.equal(md("`**not bold**` and `unclosed"), "<p><code>**not bold**</code> and `unclosed</p>");
  assert.equal(md("**bold** __bold__ *it* _it_ ~~gone~~"), "<p><strong>bold</strong> <strong>bold</strong> <em>it</em> <em>it</em> <del>gone</del></p>");
  assert.equal(md("***both*** and **a *b* c** and *a **b** c*"), "<p><strong><em>both</em></strong> and <strong>a <em>b</em> c</strong> and <em>a <strong>b</strong> c</em></p>");
  assert.equal(md("*a **b***"), "<p><em>a <strong>b</strong></em></p>");
  assert.equal(md("snake_case_name and 2 * 3 * 4 and a ** b"), "<p>snake_case_name and 2 * 3 * 4 and a ** b</p>", "marks that open nothing stay as written");
  assert.equal(md("**never closed and *nor this"), "<p>**never closed and *nor this</p>");
  assert.equal(md("\\*not it\\* \\# \\`x\\` C:\\dir"), "<p>*not it* # `x` C:\\dir</p>", "a backslash keeps a mark as text");
  assert.equal(md("**`code` in bold**"), "<p><strong><code>code</code> in bold</strong></p>");
});

test("block quotes and rules", () => {
  assert.equal(md("> quoted\n> more\n\nafter"), "<blockquote><p>quoted\nmore</p></blockquote><p>after</p>");
  assert.equal(md("> - a\n> - b\n>\n> > deeper"), "<blockquote><ul><li>a</li><li>b</li></ul><blockquote><p>deeper</p></blockquote></blockquote>");
  assert.equal(md("a\n\n---\n\n* * *\n___"), "<p>a</p><hr></hr><hr></hr><hr></hr>");
});

test("tables", () => {
  assert.equal(
    md("| a | b |\n|---|--:|\n| 1 | `2` |\n| 3 |\nafter"),
    "<div.md-table><table><thead><tr><th>a</th><th.md-right>b</th></tr></thead><tbody><tr><td>1</td><td.md-right><code>2</code></td></tr><tr><td>3</td><td.md-right></td></tr></tbody></table></div><p>after</p>",
  );
  assert.equal(md("a | b\n:-:|---\nx \\| y | z"), "<div.md-table><table><thead><tr><th.md-center>a</th><th>b</th></tr></thead><tbody><tr><td.md-center>x | y</td><td>z</td></tr></tbody></table></div>");
  assert.equal(md("a | b\nc | d"), "<p>a | b\nc | d</p>", "bars without the rule under the head are text");
});

test("links: the words, then the address; pressable only when plainly http or https", () => {
  assert.equal(md("[the docs](https://example.com/a?b=1)"), '<p><a.md-link href="https://example.com/a?b=1" target="_blank" rel="noopener noreferrer">the docs</a><span.md-addr> (https://example.com/a?b=1)</span></p>');
  assert.equal(md("see https://example.com/x_y. Then"), '<p>see <a.md-link href="https://example.com/x_y" target="_blank" rel="noopener noreferrer">https://example.com/x_y</a>. Then</p>');
  assert.equal(md("<http://example.com/>"), '<p><a.md-link href="http://example.com/" target="_blank" rel="noopener noreferrer">http://example.com/</a></p>');
  assert.equal(md("[a file](src/main.js:12) and [*b*](#top)"), "<p><span.md-link>a file</span><span.md-addr> (src/main.js:12)</span> and <span.md-link><em>b</em></span><span.md-addr> (#top)</span></p>");
  assert.equal(md('[t](https://example.com "a title")'), '<p><a.md-link href="https://example.com/" target="_blank" rel="noopener noreferrer">t</a><span.md-addr> (https://example.com)</span></p>');
  assert.equal(md("[not a link] (x) and [nor this]"), "<p>[not a link] (x) and [nor this]</p>");
  assert.equal(md("![a picture](https://example.com/p.png)"), '<p><a.md-link href="https://example.com/p.png" target="_blank" rel="noopener noreferrer">a picture</a><span.md-addr> (https://example.com/p.png)</span></p>', "a picture is not loaded: it is a link");
  assert.equal(all(renderMarkdown("![x](https://example.com/p.png) ![y](data:image/png;base64,AAAA)"), "img").length, 0);
});

test("hostile links stay text that cannot be pressed", () => {
  const hostile = [
    "javascript:alert(1)", "JaVaScRiPt:alert(1)", " javascript:alert(1)", "java\tscript:alert(1)", "data:text/html,<script>alert(1)</script>",
    "vbscript:x", "file:///etc/passwd", "//example.com/x", "https://user:pass@example.com/", "https://example.com@evil.test/", "http://", "https:example.com",
    "https://exa mple.com", "blob:https://example.com/1", "ftp://example.com/",
  ];
  for (const dest of hostile) {
    assert.equal(webAddress(dest), null, `${JSON.stringify(dest)} is not an address to follow`);
    const node = renderMarkdown(`[press me](${dest})`);
    assert.equal(all(node, "a").length, 0, `[..](${dest}) makes nothing to press`);
    assert.ok(node.textContent.includes("press me"), "its words are shown");
  }
  assert.equal(md("[x](javascript:alert(1))"), "<p><span.md-link>x</span><span.md-addr> (javascript:alert(1))</span></p>", "and where it would have gone is shown");
  assert.equal(all(renderMarkdown("<javascript:alert(1)> javascript:alert(1) <data:text/html,x>"), "a").length, 0);
  for (const a of all(renderMarkdown("[a](https://example.com) https://example.com/b <https://example.com/c> [d](HTTPS://EXAMPLE.COM/d)"), "a")) {
    assert.match(a.href, /^https:\/\/example\.com\//, "what can be pressed goes to a web address");
    assert.equal(a.getAttribute("rel"), "noopener noreferrer");
    assert.equal(a.getAttribute("target"), "_blank");
  }
  assert.equal(all(renderMarkdown("[outer https://example.com/in [inner](https://example.com/2)](https://example.com/1)"), "a").length, 1, "no link inside a link");
});

test("raw HTML is text: no element comes from what a reply says", () => {
  const ALLOWED = new Set(["p", "h3", "h4", "h5", "h6", "ul", "ol", "li", "pre", "code", "blockquote", "hr", "br", "strong", "em", "del", "a", "span", "div", "table", "thead", "tbody", "tr", "th", "td"]);
  const hostile = [
    '<script>alert(1)</script>',
    '<img src=x onerror="alert(1)">',
    '<iframe src="https://example.com"></iframe>',
    '<a href="javascript:alert(1)">x</a>',
    '<style>body{display:none}</style>',
    '<div onclick="x()">**bold**</div>',
    '# <svg onload=alert(1)>\n- <b>item</b>\n> <form action="/api"><input name=a></form>\n\n| <i>a</i> | b |\n|---|---|\n| <script>1</script> | 2 |',
    '&lt;script&gt; &#x3c;img&#x3e;',
    '<!-- comment --> <?php x ?> <![CDATA[x]]>',
    '`<script>` and ```\n<script>\n```',
    '[<img src=x>](https://example.com/<script>)',
  ];
  for (const text of hostile) {
    const node = renderMarkdown(text);
    for (const kid of all(node, "*")) {
      assert.ok([undefined, "auto"].includes(kid._attrs.get("dir")), "a direction is never the text's to set");
      assert.ok(ALLOWED.has(kid.localName), `${JSON.stringify(text)} made a <${kid.localName}>`);
      for (const name of kid._attrs.keys()) assert.match(name, /^(class|start|target|rel|href|dir)$/, `${JSON.stringify(text)} set ${name}`);
    }
    for (const tag of ["script", "img", "iframe", "style", "svg", "form", "input", "b", "i"]) assert.equal(all(node, tag).length, 0);
    const letters = (s) => s.replace(/[^a-z<>]/gi, "");
    for (const m of text.matchAll(/<[a-z!?][^>]*>/gi)) assert.ok(letters(node.textContent).includes(letters(m[0])), `${m[0]} is shown as the text it is`);
  }
  assert.equal(renderMarkdown("<b>x</b> &amp; <br>").textContent, "<b>x</b> &amp; <br>", "written out");
  assert.equal(renderMarkdown("<b>x</b>").querySelector("p").childNodes.length, 1, "one text node, no elements");
});

test("text built to be deep or slow still draws, and soon", () => {
  const t0 = Date.now();
  const cases = [
    ">".repeat(20_000) + " deep", "> ".repeat(5_000) + "deep", "- ".repeat(5_000) + "deep", Array.from({ length: 300 }, (_, i) => " ".repeat(i * 2) + "- x").join("\n"),
    "*a ".repeat(10_000), "**a ".repeat(10_000), "_a ".repeat(10_000), "`".repeat(20_001), "` `` ``` ".repeat(4_000), "[".repeat(20_000), "[a](".repeat(8_000), "[a".repeat(5_000) + "]".repeat(5_000) + "(x)",
    "*".repeat(30_000), "~~a ".repeat(10_000), "|".repeat(10_000) + "\n" + "|-".repeat(5_000), "https://".repeat(5_000), "<https://a".repeat(5_000), "\\".repeat(30_000), "#".repeat(30_000), "\n".repeat(50_000),
    "*".repeat(9) + "a".repeat(9) + "*".repeat(9), "**".repeat(500) + "x" + "**".repeat(500), "[".repeat(40) + "x" + "](y)".repeat(40),
  ];
  for (const text of cases) {
    const node = renderMarkdown(text);
    for (const a of all(node, "a")) assert.match(a.href, /^https?:\/\//);
    assert.ok(node.textContent.length <= text.length, "nothing is added to what was said");
  }
  assert.ok(Date.now() - t0 < 5_000, `drew in ${Date.now() - t0}ms`);
  assert.equal(md(null), "");
  assert.equal(md(undefined), "");
  assert.equal(md(42), "<p>42</p>");
});

test("a reply of every kind keeps all its words", () => {
  const text = "# Plan\n\nFirst, **read** the `config`:\n\n1. Open *it*\n2. Change:\n   ```sh\n   npm test\n   ```\n\n> note\n\n| k | v |\n|---|---|\n| a | b |\n\nSee [docs](https://example.com).";
  const node = renderMarkdown(text);
  assert.deepEqual(node.children.map((k) => k.localName), ["h3", "p", "ol", "blockquote", "div", "p"]);
  assert.equal(node.textContent.replace(/\s+/g, " "), "PlanFirst, read the config:Open itChange:npm testnotekvabSee docs (https://example.com).");
});

test("as words: one line of sentences, without marks, addresses, code or tables", async () => {
  const { markdownWords } = await import("../web/kit/markdown.js");
  const page = loadPage("<!doctype html><html><head></head><body></body></html>").install();
  try {
    const cases = [
      ["", ""],
      ["plain words", "plain words"],
      ["# Title\n\nFirst *thing*.\n\nSecond `a_b`", "Title: First thing. Second a_b"],
      ["- one\n- two:\n  - three\n\nend", "one. two: three. end"],
      ["see [here](https://a.example/x) or https://b.example", "see here or https://b.example"],
      ["before\n\n```\ncode\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\nafter", "before. after"],
      ["```\nonly code\n```", "(code)"],
      ["a<br>b <details><summary>more</summary>", "a b more"],
      ["if a < b then List<T>", "if a < b then List<T>"],
    ];
    for (const [md, out] of cases) assert.equal(markdownWords(md), out, JSON.stringify(md));
  } finally {
    page.uninstall();
  }
});
