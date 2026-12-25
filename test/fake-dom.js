// A small stand-in for a browser page, for tests that build the plain client's real page and look at what it shows.
//
//   const page = loadPage(fs.readFileSync("web/mindfulness/index.html", "utf8"));   // parses the page into a document
//   page.install();                                                          // sets document, HTMLElement... on globalThis
//   ...createView(actions)...
//   page.uninstall();
//
// It is not a browser: there is no layout, no style and no network. What it has is what the client uses to build and
// change the page: elements, text, attributes, classes, data-*, a focus that moves, events that bubble, and querySelector
// for simple selectors (tag, #id, .class, [attr] and [attr="value"], and lists of those separated by commas; no combinators).
// Every focus() is logged on `document.focusLog`, so a test can say that nothing moved the cursor.

import { inspect } from "node:util";

const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);

class FakeText {
  constructor(data, doc) {
    this.nodeType = 3;
    this.data = String(data);
    this.parentNode = null;
    this.ownerDocument = doc;
  }
  get textContent() { return this.data; }
  set textContent(v) { this.data = String(v); }
  remove() { this.parentNode?._drop(this); }
}

class FakeNode {
  /** A short name in an assertion's message: a whole page printed there would take minutes. */
  [inspect.custom]() {
    if (this.nodeType !== 1) return `#node(${this.nodeType})`;
    const cls = this.className ? `.${this.className.trim().split(/\s+/).join(".")}` : "";
    const words = this.textContent.replace(/\s+/g, " ").trim().slice(0, 40);
    return `<${this.localName}${this.id ? `#${this.id}` : ""}${cls}>${words ? ` "${words}"` : ""}`;
  }
  constructor(doc) {
    this.ownerDocument = doc;
    this.parentNode = null;
    this.childNodes = [];
    this._listeners = {};
  }
  get children() { return this.childNodes.filter((n) => n.nodeType === 1); }
  get firstChild() { return this.childNodes[0] ?? null; }
  get textContent() { return this.childNodes.map((n) => n.textContent).join(""); }
  set textContent(v) {
    for (const n of [...this.childNodes]) this._drop(n); // as in a browser: a focused node that is removed takes the focus with it, to body
    if (v !== "" && v !== null && v !== undefined) this.append(String(v));
  }
  _adopt(kid) {
    if (kid === null || kid === undefined) throw new TypeError("append() was handed null or undefined: a real page would show the text");
    if (typeof kid !== "object") return [new FakeText(kid, this.ownerDocument)];
    if (kid.nodeType === 11) {
      const moved = [...kid.childNodes];
      kid.childNodes = [];
      return moved;
    }
    kid.parentNode?._drop(kid);
    return [kid];
  }
  _drop(kid) {
    const doc = this.ownerDocument;
    const lost = doc && kid.nodeType === 1 && (doc.activeElement === kid || kid.contains(doc.activeElement));
    const i = this.childNodes.indexOf(kid);
    if (i >= 0) this.childNodes.splice(i, 1);
    kid.parentNode = null;
    if (lost) doc.activeElement = doc.body; // activeElement is never a node that is no longer in the page
  }
  append(...kids) {
    for (const k of kids) for (const n of this._adopt(k)) {
      n.parentNode = this;
      this.childNodes.push(n);
    }
  }
  prepend(...kids) {
    const all = kids.flatMap((k) => this._adopt(k));
    for (const n of all) n.parentNode = this;
    this.childNodes.unshift(...all);
  }
  appendChild(kid) {
    this.append(kid);
    return kid;
  }
  insertBefore(kid, ref) {
    const all = this._adopt(kid);
    const i = ref ? this.childNodes.indexOf(ref) : -1;
    for (const n of all) n.parentNode = this;
    if (i < 0) this.childNodes.push(...all);
    else this.childNodes.splice(i, 0, ...all);
    return kid;
  }
  replaceChildren(...kids) {
    this.textContent = "";
    this.append(...kids);
  }
  contains(n) {
    for (let x = n; x; x = x.parentNode) if (x === this) return true;
    return false;
  }
  *_descendants() {
    for (const n of this.childNodes) {
      if (n.nodeType !== 1) continue;
      yield n;
      yield* n._descendants();
    }
  }
  querySelectorAll(sel) {
    const test = compile(sel);
    return [...this._descendants()].filter(test);
  }
  querySelector(sel) {
    const test = compile(sel);
    for (const n of this._descendants()) if (test(n)) return n;
    return null;
  }
  addEventListener(type, fn, capture = false) {
    const c = capture === true || capture?.capture === true;
    ((c ? (this._captures ??= {}) : this._listeners)[type] ??= []).push(fn);
  }
  removeEventListener(type, fn) {
    for (const set of [this._listeners, this._captures ?? {}]) set[type] = (set[type] ?? []).filter((f) => f !== fn);
  }
  dispatchEvent(e) {
    if (!e.target) e.target = this;
    e.defaultPrevented ??= false;
    e.preventDefault ??= () => void (e.defaultPrevented = true);
    e.stopPropagation ??= () => void (e.stopped = true);
    // Those that listen on the way down hear it first, from the document to here, as in a browser.
    const above = [];
    for (let n = this; n; n = n.parentNode) above.unshift(n);
    for (const n of above) for (const fn of e.stopped ? [] : [...(n._captures?.[e.type] ?? [])]) fn.call(n, ((e.currentTarget = n), e));
    for (let n = this; n && !e.stopped; n = n.parentNode) {
      e.currentTarget = n;
      for (const fn of [...(n._listeners[e.type] ?? [])]) fn.call(n, e);
      if (e.bubbles === false) break;
    }
    return !e.defaultPrevented;
  }
}

/** One simple selector: tag, #id, .class, [attr] or [attr="v"], or a comma-separated list of those. */
function compile(sel) {
  const alts = sel.split(",").map((s) => s.trim()).filter(Boolean).map((one) => {
    if (/[\s>+~:]/.test(one.replace(/\[[^\]]*\]/g, ""))) throw new Error(`fake-dom: no combinators or pseudo-classes: "${one}"`);
    const tag = /^[a-z][a-z0-9-]*/i.exec(one)?.[0]?.toLowerCase() ?? null;
    const ids = [...one.matchAll(/#([\w-]+)/g)].map((m) => m[1]);
    const classes = [...one.replace(/\[[^\]]*\]/g, "").matchAll(/\.([\w-]+)/g)].map((m) => m[1]);
    const attrs = [...one.matchAll(/\[([\w-]+)(?:=["']?([^"'\]]*)["']?)?\]/g)].map((m) => [m[1], m[2]]);
    return (n) => (tag === null || n.tagName.toLowerCase() === tag)
      && ids.every((id) => n.id === id)
      && classes.every((c) => n.classList.contains(c))
      && attrs.every(([a, v]) => (v === undefined ? n.hasAttribute(a) : n.getAttribute(a) === v));
  });
  return (n) => alts.some((t) => t(n));
}

class FakeClassList {
  constructor(el) { this.el = el; }
  get _set() { return this.el.className.split(/\s+/).filter(Boolean); }
  contains(c) { return this._set.includes(c); }
  add(...cs) { this.el.className = [...new Set([...this._set, ...cs])].join(" "); }
  remove(...cs) { this.el.className = this._set.filter((x) => !cs.includes(x)).join(" "); }
  toggle(c, force) {
    const on = force === undefined ? !this.contains(c) : Boolean(force);
    if (on) this.add(c);
    else this.remove(c);
    return on;
  }
}

const camel = (s) => s.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
const kebab = (s) => s.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

export class FakeElement extends FakeNode {
  constructor(tag, doc) {
    super(doc);
    this.nodeType = 1;
    this.tagName = tag.toUpperCase();
    this.localName = tag.toLowerCase();
    this._attrs = new Map();
    this.className = "";
    this.classList = new FakeClassList(this);
    this.dataset = {};
    this.id = "";
    this.hidden = false;
    this.title = "";
    this.tabIndex = ["a", "button", "input", "textarea", "select", "summary"].includes(this.localName) ? 0 : -1;
    // Properties the client sets through el(), which checks `k in node`: present on the elements that have them in a browser.
    this.type = this.localName === "button" ? "submit" : this.localName === "input" ? "text" : "";
    this.disabled = false;
    this.href = "";
    this.value = "";
    this.name = "";
    this.placeholder = "";
    this.checked = false;
    this.open = false;
    this.spellcheck = true;
    this.autocomplete = "";
    this.multiple = false;
    this.accept = "";
    this.rows = 0;
    this.htmlFor = "";
    this.selected = false;
    this.scrollTop = 0;
    this.scrollHeight = 0;
    this.clientHeight = 0;
    this.isContentEditable = false;
    this.selectionStart = 0;
    this.selectionEnd = 0;
    this.selectionDirection = "none";
    this.style = {};
  }
  get isConnected() {
    for (let x = this; x; x = x.parentNode) if (x === this.ownerDocument.documentElement) return true;
    return false;
  }
  get options() { return this.querySelectorAll("option"); }
  setAttribute(k, v) {
    v = String(v);
    if (k === "id") this.id = v;
    else if (k === "class") this.className = v;
    else if (k === "hidden") this.hidden = true;
    else if (k === "tabindex") this.tabIndex = Number(v);
    else if (k === "disabled") this.disabled = true;
    else if (k.startsWith("data-")) this.dataset[camel(k.slice(5))] = v;
    else if (["type", "href", "value", "title", "placeholder", "name"].includes(k)) this[k] = v;
    else if (k === "for") this.htmlFor = v;
    this._attrs.set(k, v);
  }
  getAttribute(k) {
    if (k === "id") return this.id || null;
    if (k === "class") return this.className || null;
    if (k === "hidden") return this.hidden ? "" : null;
    if (k.startsWith("data-")) return this.dataset[camel(k.slice(5))] ?? null;
    return this._attrs.has(k) ? this._attrs.get(k) : null;
  }
  hasAttribute(k) { return this.getAttribute(k) !== null; }
  toggleAttribute(k, on = !this.hasAttribute(k)) {
    if (on) this.setAttribute(k, "");
    else this.removeAttribute(k);
    return on;
  }
  removeAttribute(k) {
    if (k === "hidden") this.hidden = false;
    else if (k.startsWith("data-")) delete this.dataset[camel(k.slice(5))];
    this._attrs.delete(k);
  }
  get attributeNames() { return [...this._attrs.keys(), ...Object.keys(this.dataset).map((k) => `data-${kebab(k)}`)]; }
  remove() { this.parentNode?._drop(this); }
  matches(sel) { return compile(sel)(this); }
  closest(sel) {
    const test = compile(sel);
    for (let x = this; x && x.nodeType === 1; x = x.parentNode) if (test(x)) return x;
    return null;
  }
  focus() {
    const doc = this.ownerDocument;
    doc.focusLog.push(this);
    if (this.disabled || !this.isConnected) return;
    for (let x = this; x && x.nodeType === 1; x = x.parentNode) if (x.hidden) return; // a hidden element cannot take the focus
    const was = doc.activeElement;
    if (was === this) return;
    doc.activeElement = this;
    was?.dispatchEvent?.({ type: "blur", bubbles: false, relatedTarget: this });
    was?.dispatchEvent?.({ type: "focusout", bubbles: true, relatedTarget: this });
    this.dispatchEvent({ type: "focus", bubbles: false });
    this.dispatchEvent({ type: "focusin", bubbles: true });
  }
  blur() {
    if (this.ownerDocument.activeElement === this) this.ownerDocument.activeElement = this.ownerDocument.body;
  }
  click() {
    if (this.disabled) return;
    const e = { type: "click", bubbles: true, button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false };
    const go = this.dispatchEvent(e);
    if (go && this.localName === "button" && this.type === "submit") this.closest("form")?.dispatchEvent({ type: "submit", bubbles: true });
  }
  select() {}
  setSelectionRange(a, b, d) {
    this.selectionStart = a;
    this.selectionEnd = b;
    this.selectionDirection = d ?? "none";
  }
  scrollIntoView() {}
  getBoundingClientRect() { return { top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 }; }
  checkVisibility() {
    for (let x = this; x && x.nodeType === 1; x = x.parentNode) if (x.hidden) return false;
    return true;
  }
}

export class FakeDocument extends FakeNode {
  constructor() {
    super(null);
    this.ownerDocument = this;
    this.nodeType = 9;
    this.focusLog = [];
    this.title = "";
    this.documentElement = new FakeElement("html", this);
    this.documentElement.parentNode = this;
    this.childNodes = [this.documentElement];
    this.head = null;
    this.body = null;
    this.activeElement = null;
  }
  createElement(tag) { return new FakeElement(tag, this); }
  createTextNode(t) { return new FakeText(t, this); }
  createDocumentFragment() {
    const f = new FakeNode(this);
    f.nodeType = 11;
    return f;
  }
  getElementById(id) { return this.documentElement.querySelector(`#${id}`); }
  querySelector(sel) { return this.documentElement.matches?.(sel) ? this.documentElement : this.documentElement.querySelector(sel); }
  querySelectorAll(sel) { return this.documentElement.querySelectorAll(sel); }
}

/** Parses a well-formed page (the client's index.html) into a FakeDocument. Comments, the doctype and script text are left out. */
export function parsePage(html) {
  const doc = new FakeDocument();
  const stack = [doc.documentElement];
  const re = /<!--[\s\S]*?-->|<!doctype[^>]*>|<\/([a-z][a-z0-9-]*)\s*>|<([a-z][a-z0-9-]*)((?:\s+[^\s=>/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*\/?>|([^<]+)/gi;
  let m;
  while ((m = re.exec(html))) {
    const top = stack.at(-1);
    if (m[1]) {
      const name = m[1].toLowerCase();
      if (name === "html") continue;
      const at = stack.map((n) => n.localName).lastIndexOf(name);
      if (at > 0) stack.length = at;
    } else if (m[2]) {
      const name = m[2].toLowerCase();
      if (name === "html") continue;
      const el = doc.createElement(name);
      for (const a of (m[3] ?? "").matchAll(/([^\s=>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
        const value = a[2] ?? a[3] ?? a[4];
        const k = a[1].toLowerCase();
        if (value === undefined) {
          if (k === "hidden") el.hidden = true;
          else if (k === "disabled") el.disabled = true;
          else if (k === "multiple") el.multiple = true;
          else if (k === "required") el.required = true;
          else if (k === "open") el.open = true;
          el._attrs.set(k, "");
        } else el.setAttribute(k, value.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"'));
      }
      top.append(el);
      if (name === "head") doc.head = el;
      if (name === "body") doc.body = el;
      if (!VOID.has(name) && !m[0].endsWith("/>")) stack.push(el);
    } else if (m[4] && top.localName !== "script" && top.localName !== "style") {
      const text = m[4].replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, "\u00A0");
      if (text.trim() || top.childNodes.length) top.append(text);
    }
  }
  doc.body ??= doc.documentElement;
  doc.activeElement = doc.body;
  return doc;
}

/**
 * The page, ready to hand to the client: `install()` puts `document` and the element classes the client checks with
 * `instanceof` on globalThis, and a requestAnimationFrame that draws at once.
 * `uninstall()` puts back what was there.
 */
export function loadPage(html) {
  const doc = parsePage(html);
  const names = ["document", "HTMLElement", "HTMLInputElement", "HTMLTextAreaElement", "HTMLSelectElement", "HTMLButtonElement", "HTMLAnchorElement", "Node", "requestAnimationFrame", "matchMedia", "CSS"];
  const saved = new Map();
  const tagged = (tag) => {
    const C = function () {};
    Object.defineProperty(C, Symbol.hasInstance, { value: (x) => x instanceof FakeElement && (tag === null || x.localName === tag) });
    return C;
  };
  let narrow = false;
  const mediaListeners = new Set();
  const page = {
    document: doc,
    install() {
      for (const n of names) saved.set(n, Object.getOwnPropertyDescriptor(globalThis, n));
      const set = (n, v) => Object.defineProperty(globalThis, n, { value: v, configurable: true, writable: true });
      set("document", doc);
      set("HTMLElement", tagged(null));
      set("HTMLInputElement", tagged("input"));
      set("HTMLTextAreaElement", tagged("textarea"));
      set("HTMLSelectElement", tagged("select"));
      set("HTMLButtonElement", tagged("button"));
      set("HTMLAnchorElement", tagged("a"));
      set("Node", FakeNode);
      set("requestAnimationFrame", (fn) => (fn(0), 0)); // drawn at once: a test looks at the page right after update()
      set("CSS", { escape: (s) => String(s).replace(/["\\]/g, "\\$&") });
      set("matchMedia", (q) => ({
        get matches() { return /max-width/.test(q) ? narrow : false; },
        media: q,
        addEventListener: (_t, fn) => mediaListeners.add(fn),
        removeEventListener: (_t, fn) => mediaListeners.delete(fn),
      }));
      return page;
    },
    uninstall() {
      for (const [n, d] of saved) {
        if (d) Object.defineProperty(globalThis, n, d);
        else delete globalThis[n];
      }
    },
    /** Says the window is narrow (every `max-width` media query matches) or not, and tells the listeners. */
    setNarrow(v) {
      narrow = Boolean(v);
      for (const fn of mediaListeners) fn({ matches: narrow });
    },
    $: (id) => doc.getElementById(id),
    /** Every text node's words under `node`, joined with single spaces. */
    text: (node) => node.textContent.replace(/\s+/g, " ").trim(),
  };
  return page;
}

/** Whether `node` is shown: neither it nor anything it is in is `hidden`. (No style is applied: only the attribute counts.) */
export function shown(node) {
  for (let x = node; x && x.nodeType === 1; x = x.parentNode) if (x.hidden) return false;
  return true;
}
