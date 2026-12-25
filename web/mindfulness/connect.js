// Mindfulness: going on with a session on claude.ai (a beta). While a session is not connected there is one word for it, in More, and nothing anywhere
// else. The word opens a page that says why it cannot be done, or what will be stored and who can then do what; only its own press connects. It is
// said each time, and there is no setting. Connected, there is a word in the foot too, and the way back out in both places. What stands is what
// Claude Code reported last (web/kit/claude-ai.js has the words). The frame is moments.js's, the look of the sheet controls.css's.
import { el, put } from "../kit/dom.js";
import { setTextIfChanged } from "../kit/composer.js";
import { AGREE, CANNOT, CONNECTING, DROPPED, IN_LIST, LOOKING, NOTHING_THERE, OPENING, OTHER_PAGE, OVER, REFUSED, WORD, claudeAiWords, consentWords, isMadeUp, linkOf, projectLines } from "../kit/claude-ai.js";
import { projectName } from "./common.js";

/** @param {import("./view.js").Page} page */
export function createConnect(page) {
  const { actions } = page;
  const madeUp = Boolean(document.querySelector('meta[name="undivided-fake"]'));
  const word = document.getElementById("on-claude-ai");
  const box = document.getElementById("tray-claude-ai");
  let run = 0; // each opening of the page is one: what comes late for another is dropped
  let stage = null; // looking, cannot, ask, connecting, refused, there, over
  let pressed = null; // of the last press on Connect here: { which, was, moved }, to know whether the state has heard of it (isOver)
  let leaving = null; // the session that is being disconnected from here
  let asking = null; // the session that this page is connecting
  let tried = null; // one that is being connected from another window, or was from this page before it was loaded again
  let untold = { which: null, words: "" }; // that such a try came to nothing: said in More, as no page was there to say it

  const id = () => page.meta?.handle ?? null;
  /** One that runs here. A past or watched one, and one that has ended, is not connected and cannot be. */
  const can = () => Boolean(id() && page.state?.cwd) && page.meta.connection !== "ended" && page.meta.connection !== "gone";
  const name = () => projectName(page.state.cwd);

  word.addEventListener("click", () => there());

  // ---- the page ----------------------------------------------------------------------------------------------------------------------

  const close = () => page.moments.close();
  const back = { press: "Back to the work", enter: close, escape: close };
  function show(at, m) {
    stage = at;
    page.moments.show({ kind: "connect", tell: true, long: true, focus: document.getElementById("moment-say"), escape: close, ...m });
  }
  /** Whether the page is still the one that asked, before the same session. */
  const still = (mine, which) => mine === run && page.moments.kind === "connect" && id() === which;

  async function open() {
    if (!can()) return;
    untold = { which: null, words: "" };
    sheet();
    if (claudeAiWords(page.state).on) return there();
    const mine = ++run, which = id();
    const { say } = consentWords(name());
    show("looking", { say, lead: LOOKING, buttons: [{ text: "Not now", title: "Esc", run: close }] });
    const look = await actions.claudeAi.look(which);
    if (!still(mine, which)) return;
    if (claudeAiWords(page.state).on) return there(); // from another window, just now
    if (!look.ok) return cannot(look.error);
    if (!look.can) return cannot(look.why);
    if (look.agree !== AGREE) return cannot(OTHER_PAGE);
    ask(look);
  }
  /**
   * The answer to a press and the state come by two ways, and either can be first. Whether what the state says now, which is not that it is connected, is
   * newer than the press: then the connection is over. Else the state has not heard of it yet.
   */
  function isOver() {
    const now = page.state.claudeAi ?? null;
    if (claudeAiWords(page.state).on || now?.stands === "connecting") return false;
    return !pressed || pressed.which !== id() || pressed.moved || JSON.stringify(now) !== JSON.stringify(pressed.was);
  }
  const over = () => {
    const now = claudeAiWords(page.state);
    if (now.stands !== "lost") return close();
    show("over", { say: OVER, lead: now.say, ...back });
  };

  const cannot = (why) => show("cannot", { say: CANNOT, lead: why ?? "", ...back });

  function ask(look) {
    const words = consentWords(name(), look);
    show("ask", { ...words, whole: true, buttons: [{ text: "Not now", title: "Esc", run: close }], enter: () => connect(words, [...(look.keys ?? []), ...(look.keysBeside ?? [])]) });
  }

  async function connect(words, keys) {
    const mine = run, which = id();
    pressed = { which, was: page.state.claudeAi ?? null, moved: false };
    let stopping = false;
    const stop = () => {
      if (stopping) return close(); // it is stopped either way, and what became of it is said in the conversation
      stopping = true;
      page.moments.update({ lead: "Stopping." });
      actions.claudeAi.disconnect(which);
    };
    show("connecting", { ...words, lead: CONNECTING, shut: true, under: "", buttons: [{ text: "Stop trying", title: "Esc", run: stop }], escape: stop });
    asking = which;
    const r = await actions.claudeAi.connect(which, { agree: AGREE, ...(keys.length ? { keys } : {}) });
    asking = null;
    if (!still(mine, which)) {
      if (!r.ok && !stopping) untold = { which, words: `${REFUSED} ${r.error}` };
      return sheet();
    }
    if (r.ok) return isOver() ? over() : there(r.url);
    if (r.keys?.length || r.keysBeside?.length) return ask({ keys: r.keys, keysBeside: r.keysBeside }); // one has come into the conversation since: that is asked anew
    show("refused", { say: REFUSED, lead: r.error, ...back });
  }

  /** It is there: the way to it, into a project, and out again. */
  function there(given = null) {
    if (!can()) return;
    run++;
    const now = claudeAiWords(page.state);
    const link = linkOf(given) ?? now.link;
    const none = madeUp || isMadeUp(link);
    const go = link && !none ? el("a", { href: link, target: "_blank", rel: "noopener noreferrer", text: "Open it on claude.ai" }) : null;
    const lines = projectLines().map((l) => put(el("p"), l.label ? el("span", { class: "of", text: l.label }) : null, l.text));
    go?.setAttribute("aria-describedby", "moment-say"); // the cursor goes to it: that it is connected is said with it
    const which = id();
    const off = el("button", { type: "button", text: "Disconnect" });
    off.addEventListener("click", async () => {
      const mine = run;
      off.disabled = true;
      document.getElementById("moment-say").focus(); // a shut button loses the cursor
      page.moments.update({ under: "Disconnecting." });
      const r = await disconnect(which);
      if (!still(mine, which)) return;
      if (r.ok) return close(); // what became of it stands in the conversation
      off.disabled = false;
      page.moments.update({ under: r.error });
    });
    show("there", {
      say: `${name()} is on claude.ai.`,
      lead: now.stands === "reconnecting" ? DROPPED : OPENING,
      body: [el("div", { class: "lines" }, el("p", {}, go ?? (none ? NOTHING_THERE : IN_LIST)), ...lines)],
      ...back,
      buttons: [off],
      ...(go ? { focus: go } : {}),
    });
  }

  async function disconnect(which) {
    leaving = which;
    sheet();
    const r = await actions.claudeAi.disconnect(which);
    leaving = null;
    sheet(r.ok ? "" : r.error);
    return r;
  }

  // ---- the word, in More and in the foot ----------------------------------------------------------------------------------------------

  const say = el("p", { role: "status", hidden: true });
  const row = el("p", { class: "row" });
  const button = (text, press) => {
    const n = el("button", { type: "button", text });
    n.addEventListener("click", press);
    return n;
  };
  const begin = button(WORD, () => open());
  const end = button("Disconnect", () => disconnect(id()));
  const link = el("a", { target: "_blank", rel: "noopener noreferrer", text: "Open it there" });
  box.append(say, put(row, begin, link, end));
  let trouble = { which: null, words: "" }; // what the server said when it could not be told to disconnect

  function sheet(error = null) {
    if (error !== null) trouble = { which: id(), words: error };
    const now = claudeAiWords(page.state);
    const busy = leaving !== null && leaving === id();
    const more = now.stands === "off" ? untold : trouble;
    const words = busy ? "Disconnecting." : [now.say, more.which === id() ? more.words : ""].filter(Boolean).join(" ");
    const held = document.activeElement;
    setTextIfChanged(say, words);
    say.hidden = !words;
    setTextIfChanged(begin, now.stands === "lost" ? "Connect again" : WORD);
    begin.hidden = now.on || now.stands === "connecting";
    link.hidden = !now.on || !now.link || madeUp || isMadeUp(now.link);
    if (!link.hidden) link.href = now.link;
    end.hidden = !now.on && now.stands !== "connecting";
    end.disabled = busy;
    setTextIfChanged(end, now.stands === "connecting" ? "Stop trying" : "Disconnect");
    if (row.contains(held) && (held.hidden || held.disabled)) ([begin, link, end].find((n) => !n.hidden && !n.disabled) ?? document.getElementById("tray-head")).focus();
  }

  /** What the state has said since the last render, for isOver() and for a try that no page was there to hear the end of. */
  function heard({ stands, on }) {
    const trying = stands === "connecting";
    if ((on || trying) && pressed?.which === id()) pressed.moved = true;
    if (trying && asking !== id()) tried = id();
    if (trying || on) untold = { which: null, words: "" };
    if (trying || tried !== id()) return;
    tried = null;
    const why = page.state.claudeAiRefused;
    if (stands === "off" && why) untold = { which: id(), words: `${REFUSED} ${why}` };
  }

  return {
    /** With every render inside a project. */
    render() {
      const now = claudeAiWords(page.state);
      heard(now);
      box.hidden = !can();
      word.hidden = !can() || !now.on;
      sheet();
      if (page.moments.kind !== "connect") return;
      if (!can()) return close();
      if (["ask", "cannot", "refused", "over"].includes(stage) && now.on) return there(); // another window has connected it
      if (stage !== "there") return;
      if (leaving === null && isOver()) return close(); // the line about it stands in the conversation
      page.moments.update({ lead: now.stands === "reconnecting" ? DROPPED : OPENING });
    },
  };
}
