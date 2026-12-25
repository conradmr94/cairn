// Mindfulness: the lines you write for yourself, and when you were last in a project. The server keeps them (GET and PUT /api/lines, in
// ~/.undivided/lines.json on the computer it runs on); they are never sent to the agent and never written in a project. This is the page's
// side: what is written shows at once everywhere on the page, goes to the server a moment later, and what another page writes comes in with
// the store (meta.lines).
//
//   next(cwd)                 the line for next time in a project, or ""          setNext(cwd, text)
//   here(session)             the one thing of a session, or ""                   setHere(session, text)
//   lastHere(cwd)             when you were last in the project (epoch ms), or null        visit(cwd)   you are, now
//   flush()                   what is not sent yet goes now: the window is closing, or you are leaving
//   known                     whether the server has answered (or cannot): before that, an empty line may only be one not read yet
//   where()                   the words that say where a line is kept
//
// A project is its own folder, and its worktrees are its. A session is { sessionId, which }: before Claude Code has given it an id its line waits
// here under `which`, the id the page knows it by, and is sent once there is one. Where the server cannot keep a line (an older one, or a file it
// cannot read) it is kept in this page only, and where() says so; it is offered again when the lists are read again (read), as when you come back to the page.
import { rootOf } from "./words.js";

export const LINE_MAX = 280;
const WAIT_MS = 500; // a line being written is sent when it has been still this long
const VISIT_MS = 60_000; // being here is written at most this often

/** One line of plain text, as the server keeps it: no line ends, nothing that hides or turns the text around, and no longer than it takes. */
export const oneLineOf = (text) => String(text ?? "")
  .replace(/[\t\n\v\f\r\u0085\u2028\u2029]+/g, " ")
  .replace(/[\p{Cc}\u00ad\u061c\u180e\u200b\u200e\u200f\u202a-\u202e\u2060-\u206f\ufeff\ufff9-\ufffb]/gu, "")
  .trim().slice(0, LINE_MAX);

/** @param {import("./view.js").Page} page */
export function createLines(page) {
  const { actions } = page;
  const mine = new Map(); // what was written here and is not known to be kept: key -> { text, sent }
  const timers = new Map();
  const visits = new Map();
  let known = false;
  let refused = false;

  const nextKey = (cwd) => `next ${rootOf(cwd)}`;
  const hereKey = (s) => `here ${s?.sessionId ?? `(${s?.which})`}`;
  const kept = () => page.meta?.lines ?? null;

  async function send(key, change, entry) {
    clearTimeout(timers.get(key));
    timers.delete(key);
    if (typeof actions.setLine !== "function") return void (refused = true);
    entry.failed = false;
    const r = await actions.setLine(change);
    refused = !r.ok;
    entry.failed = !r.ok && r.status !== 400; // words the server will never take are not offered twice
    if (entry.failed) page.redraw?.(); // that it is not kept is said
    if (r.ok && mine.get(key) === entry) mine.delete(key); // the server's own words from here, unless more was written meanwhile
  }
  function write(key, change, text) {
    const entry = { text, change };
    mine.set(key, entry);
    clearTimeout(timers.get(key));
    if (change) timers.set(key, setTimeout(() => send(key, change, entry), WAIT_MS));
  }

  return {
    /** Asks the server for them; quiet. Once when the page opens, and when you are back in it: another page may have written. */
    async read() {
      const r = await actions.lines?.();
      refused = r?.ok !== true;
      const first = !known;
      known = true;
      if (!refused) for (const [key, entry] of [...mine]) if (entry.failed && mine.get(key) === entry) send(key, entry.change, entry); // what could not be kept before
      return first;
    },
    next: (cwd) => (cwd ? mine.get(nextKey(cwd))?.text ?? kept()?.projects?.[rootOf(cwd)]?.next?.text ?? "" : ""),
    setNext(cwd, text) {
      if (!cwd) return;
      const one = oneLineOf(text);
      if (one === this.next(cwd)) return;
      write(nextKey(cwd), { cwd: rootOf(cwd), next: one || null }, one);
    },
    here: (s) => (s ? mine.get(hereKey(s))?.text ?? (s.sessionId ? kept()?.sessions?.[s.sessionId]?.here?.text ?? "" : "") : ""),
    setHere(s, text) {
      if (!s) return;
      const one = oneLineOf(text);
      if (one === this.here(s)) return;
      write(hereKey(s), s.sessionId ? { sessionId: s.sessionId, here: one || null } : null, one);
    },
    /** With every render inside a session: one that has its id now takes the line written before it had. */
    settle(s) {
      if (!s?.sessionId) return;
      const before = hereKey({ which: s.which });
      const waiting = mine.get(before);
      if (!waiting) return;
      mine.delete(before);
      if (waiting.text) this.setHere(s, waiting.text);
    },
    lastHere(cwd) {
      if (!cwd) return null;
      const at = Math.max(visits.get(rootOf(cwd)) ?? 0, kept()?.projects?.[rootOf(cwd)]?.lastHere ?? 0);
      return at || null;
    },
    visit(cwd) {
      if (!cwd || Date.now() - (visits.get(rootOf(cwd)) ?? 0) < VISIT_MS) return;
      visits.set(rootOf(cwd), Date.now());
      actions.setLine?.({ cwd: rootOf(cwd), visit: true });
    },
    flush() {
      for (const key of [...timers.keys()]) {
        const entry = mine.get(key);
        if (entry?.change) send(key, entry.change, entry);
      }
    },
    /** What was written and the server is not known to have: [{ key, text, change }]. */
    unsent: () => [...mine].map(([key, { text, change }]) => ({ key, text, change })),
    /** The same, from before the page was read again: offered to the server with the next read. */
    restore(list) {
      for (const x of Array.isArray(list) ? list : []) if (typeof x?.key === "string" && typeof x.text === "string" && !mine.has(x.key)) mine.set(x.key, { text: x.text, change: x.change ?? null, failed: Boolean(x.change) });
    },
    /** Whether a line was written that the server did not take. */
    get unsaved() {
      return [...mine.values()].some((entry) => entry.failed === true);
    },
    get known() {
      return known;
    },
    /** Only what is so: while the server does not answer, or did not take the last one, nothing is said to be kept there. `many`: of all of them. */
    where(many = false) {
      if (page.meta?.silent || page.meta?.restarted) return `Undivided is not answering, so ${many ? "your lines stay in this window until it does. The agent never sees them." : "a line stays in this window until it does. The agent never sees it."}`;
      if (refused) return many ? "Your lines could not be saved on the computer Undivided runs on, so they are kept in this window only. The agent never sees them." : "It could not be saved on the computer Undivided runs on, so it is kept in this window only. The agent never sees it.";
      return many ? "Your lines stay on the computer Undivided runs on, and the agent never sees them." : "Kept on the computer Undivided runs on. The agent never sees it.";
    },
  };
}
