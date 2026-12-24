// The login of LAN mode: the sign-in page, the session cookie and the one check the server runs before it routes anything.
//
//   const login = createLogin({ file?, readRecord?, verify?, maxSessions?, port?, onChange? });
//   login.ready()                 is a password set (one this version can check)?
//   login.refresh()               look at auth.json now (a change calls onChange)
//   login.cookieName              "undivided_session_<port>"
//   login.session(req)            the signed-in session id of a request, or null
//   login.alive(id)               is this session id still good?
//   login.signIn(req, password)   async: a new session id when the password is right, else null
//   loginPage(error?)             the sign-in page's HTML (a separate export); CSS is its stylesheet
//
// Sessions live in memory only (a restart signs everyone out). Each one is tied to the stored password record it was made under. auth.json is
// stat'ed on every call and re-read when it changed, so `undivided password` ends every session before the next request. Open streams are
// cut by the server's own check, which calls refresh() every LOGIN_CHECK_MS while any stream is open. `file` is where auth.json is (default
// ~/.undivided/auth.json); `readRecord` defaults to reading that same file.
import fs from "node:fs";
import crypto from "node:crypto";
import { authPath, readPasswordRecord, verifyPassword } from "../auth.js";

const COOKIE = "undivided_session"; // with the port: browsers keep one cookie jar for every port of a host (RFC 6265 section 8.5)
export const LOGIN_CHECK_MS = 1000; // how often an open stream's sign-in is checked against auth.json when no request comes in (one stat)
const MAX_SESSIONS = 1000; // the oldest sign-in goes first, so a flood of sign-ins cannot fill memory
const SESSION_BYTES = 32; // 256 bits

// The sign-in page's own stylesheet is served by the server (the page's CSP allows no inline style). Colours are the page's (web/mindfulness/style.css).
export const CSS = `:root { color-scheme: dark; }
body { margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center; background: #0d1226; color: #f3f4f8; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, Roboto, "Helvetica Neue", Arial, sans-serif; line-height: 1.6; }
form { width: min(22rem, 90vw); padding: 2rem; background: #1a2038; border-radius: 1rem; box-shadow: 0 1rem 3rem rgba(4, 6, 18, 0.5); }
h1 { margin: 0 0 1.25rem; font-size: 1.25rem; font-weight: 400; }
label { display: block; margin-bottom: 0.4rem; color: #b9bed0; font-size: 0.875rem; }
input { box-sizing: border-box; width: 100%; padding: 0.7rem 0.8rem; border: 1px solid #737a9b; border-radius: 0.5rem; background: #0a0e20; color: #f3f4f8; font: inherit; }
input:focus-visible, button:focus-visible { outline: 2px solid #8fe6d6; outline-offset: 2px; }
button { margin-top: 1rem; width: 100%; padding: 0.7rem; border: 0; border-radius: 0.5rem; background: #8fe6d6; color: #0d1226; font: inherit; cursor: pointer; }
.error { margin: 0 0 1rem; color: #f6b4a8; }
`;

const esc = (s) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

/** The sign-in page: a plain form post (no script), no launch token. */
export function loginPage(error) {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Undivided: sign in</title><link rel="stylesheet" href="/login/style.css"></head>
<body><form method="post" action="/login"><h1>Undivided</h1>${error ? `<p class="error" role="alert">${esc(error)}</p>` : ""}<label for="password">Password</label><input id="password" name="password" type="password" autocomplete="current-password" autofocus required><button type="submit">Sign in</button></form></body></html>
`;
}

export function createLogin({ file = authPath, readRecord = () => readPasswordRecord(file()), verify = verifyPassword, maxSessions = MAX_SESSIONS, port = () => 0, onChange = () => {} } = {}) {
  const sessions = new Map(); // id -> the fingerprint of the record it was made under (Map keeps insertion order)
  let seen = null; // the stat signature of auth.json when `record` was read
  let record = null;

  const signature = () => {
    try {
      const s = fs.statSync(file(), { bigint: true });
      return `${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}`;
    } catch {
      return "";
    }
  };
  /** The current record, re-read only when the file changed. Null when no password is set. */
  function current() {
    const sig = signature();
    if (sig !== seen) {
      const changed = seen !== null;
      record = sig === "" ? null : readRecord();
      seen = sig;
      if (changed) onChange(); // the password was set again (or removed): sessions made under the old record are void
    }
    return record;
  }
  const fingerprint = (rec) => `${rec.salt}:${rec.hash}`;

  return {
    /** Is a password set (that this version can check)? */
    ready: () => current() !== null,
    /** Looks at auth.json now (a change ends the streams of old sign-ins through onChange). */
    refresh: () => void current(),
    /** The cookie name: one per port, so two of these on one host do not overwrite each other. */
    get cookieName() { return `${COOKIE}_${port()}`; },
    /** Is this session id still good? */
    alive(id) {
      const rec = current();
      return !!rec && sessions.get(id) === fingerprint(rec);
    },
    /** The session id of a request's cookie when it is still good, else null. */
    session(req) {
      const rec = current();
      if (!rec) return null;
      const id = cookieValue(req.headers.cookie, this.cookieName);
      if (!id || sessions.get(id) !== fingerprint(rec)) return null;
      return id;
    },
    async signIn(req, password) {
      const rec = current();
      if (!rec || !(await verify(password, rec))) return null;
      // A password changed while this one was being checked: the sign-in is not good for the new record.
      if (current() !== rec) return null;
      const id = crypto.randomBytes(SESSION_BYTES).toString("base64url");
      sessions.set(id, fingerprint(rec));
      while (sessions.size > maxSessions) sessions.delete(sessions.keys().next().value);
      return id;
    },
  };
}

function cookieValue(header, name) {
  if (typeof header !== "string") return null;
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}
