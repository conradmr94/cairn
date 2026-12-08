// The kit's (web/kit/): moving between themes. A theme is a page at /t/<name>/ for each name on THEMES below, the one list of
// them (the server's too); a page is told the names it should offer. Nothing here has a look: a theme places the control and styles it.

const NAME = /^[a-z][a-z0-9-]*$/;

/**
 * The themes cairn serves, by folder name under web/ (each has an index.html). The one list: the server serves these
 * (src/session/server.js imports it) and a theme's control offers them. A new theme is one more name here.
 */
export const THEMES = Object.freeze(["plain", "mindfulness"]);

/**
 * A plain control to change theme: a <nav aria-label="Theme"> holding one link to /t/<name>/ for each name, in the order given, its
 * text the name. The link for `current` has aria-current="page". It keeps nothing else: no session address, no query, no hash. A
 * session open in this theme is not carried over; the other theme starts at its own list.
 * @param {Document} document
 * @param {string[]} names the themes to offer (each a folder name: lowercase letters, digits and hyphens, starting with a letter)
 * @param {string} current the theme the page is
 * @returns {HTMLElement}
 */
export function themeSwitch(document, names, current) {
  if (!Array.isArray(names)) throw new TypeError("themeSwitch: names must be a list of theme names");
  for (const name of names) {
    if (typeof name !== "string" || !NAME.test(name)) throw new TypeError(`themeSwitch: ${JSON.stringify(name)} is not a theme name`);
  }
  const nav = document.createElement("nav");
  nav.setAttribute("aria-label", "Theme");
  for (const name of names) {
    const link = document.createElement("a");
    link.setAttribute("href", `/t/${name}/`);
    link.textContent = name;
    if (name === current) link.setAttribute("aria-current", "page");
    nav.append(link);
  }
  return nav;
}

/**
 * Where a link to "this page" goes from a theme served at /t/<name>/: a link written for `/` ("/" or "/?s=<id>") is made to stay in
 * the theme (the page's own pathname, then its query), so moving between sessions does not change the theme. Anything else, and
 * any page at `/`, is as written.
 * @param {string} pathname the page's location.pathname
 * @param {string} href the address meant: "/", "/?s=...", or a query alone ("?s=...")
 * @returns {string}
 */
export function inThisTheme(pathname, href) {
  if (!/^\/t\/[a-z][a-z0-9-]*\/$/.test(pathname)) return href;
  if (href === "/") return pathname;
  if (href.startsWith("/?")) return pathname + href.slice(1);
  return href;
}
