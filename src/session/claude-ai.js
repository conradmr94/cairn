// One session's connection to claude.ai (a beta), as the session service has it: what stands before the switch, and the lines in the conversation
// about it. The connection itself is Claude Code's, made and ended by the adapter's session (src/adapter/claude-ai.js):
//
//   session.claudeAi.check()             -> { can, why?, keys?, unread?, keysBeside?, unreadBeside? }   (or a promise of it) asks Claude Code nothing and
//                                           starts nothing. `why` is a sentence. `keys` are the names of the saved keys that stand in the
//                                           transcript, never a value; `unread: true` when it could not be looked for them. `keysBeside` and `unreadBeside`: the
//                                           same for what else Claude Code kept of the project, which is not sent but can be read there
//   session.claudeAi.connect({ title })  -> Promise<{ url }>         rejects with a sentence as its message
//   session.claudeAi.disconnect()        -> Promise<{ confirmed }>   also stops a connect() that is under way, which then rejects
//   its events: `claude_ai` { stands: "connecting" | "connected" | "reconnecting" | "lost" | "off", url?, why? } (`why` when "lost" has a reason of
//   its own, and when connecting came to nothing), and `session` { setFrom: "claude.ai" } for a mode, a model or an effort that was set there
//
// An adapter without them cannot do it: that is said, and nothing else happens.
//
//   const own = createClaudeAi({ session, cwd, models?, state, say })    models(): a promise of the models there are, for their names. state(): the
//                           session's state now. say(kind, fields): folds an event of Undivided's own
//   own.check()             -> Promise<{ can, why?, keys, unread?, keysBeside?, unreadBeside? }>
//   own.connect({ keys })   -> Promise<{ url }>      `keys`: the names the person was shown and agreed to. Throws ClaudeAiRefused.
//   own.disconnect()        -> Promise<{ confirmed }>
//   own.saw(before, event)  after each event was folded: says what has to be said about it
//   own.modeSet()           a mode was set here, and Claude Code has said so
//
// The lines: that it is lost, that it is off after disconnect(), and what was changed there. The adapter says those that only it can know of.
// It is connected only by connect(), and only the route that a person's press leads to calls that (server.js). Nothing here connects again.
import path from "node:path";
import { ActRefused } from "../adapter/acts.js";
import { WORDS } from "../adapter/claude-ai.js";

/** The number of the text a person agrees to. It goes up when that text changes in meaning, so that an old page cannot agree to a new one. */
export const AGREE = 2;

export const LAN_WORDS = "This can be switched on only when Undivided is not open to the network. Start it without --host first.";
export const KEY_WORDS = "This conversation contains a key you saved. It would be stored too.";
export const BESIDE_WORDS = "What Claude Code kept of this project contains a key you saved. It could be read on claude.ai.";
export const LOST_WORDS = "The connection to claude.ai is lost. The work here goes on. What is said from now on does not reach claude.ai.";
export const STOPPING_WORDS = "It is being disconnected. Try again in a moment.";

/** It was not connected: the message says why. `found`: { keys, keysBeside? }, the names of the saved keys, when they are the reason. */
export class ClaudeAiRefused extends ActRefused {
  constructor(message, found = null) {
    super(message, "claude_ai");
    this.name = "ClaudeAiRefused";
    this.found = found;
  }
}

/** Whether a session with this state is on claude.ai, as far as Claude Code has said. */
export const isOn = (state) => ["connected", "reconnecting"].includes(state?.claudeAi?.stands);

const flat = (text) => String(text ?? "").replace(/\s+/g, " ").trim();

/**
 * The name the session gets on claude.ai: the one it was given, else that of its folder. The title of a session that nobody named is the start
 * of its first prompt, also in the name of its fork, and that is not for a list of names somewhere else.
 */
export function nameFor(state, cwd) {
  const title = flat(state.title);
  const begins = title.replace(/( \(fork\))+$/, "").replace(/\s*\u2026$/, "");
  const said = !begins || begins === "(image)" || state.items.some((i) => i.type === "prompt" && flat(i.text).startsWith(begins));
  return said ? path.basename(cwd ?? "") || "Undivided" : title;
}

/** The page's own words for a mode and an effort. Read when a session is connected, so that Undivided can say what is missing where web/ is not there. */
const pageWords = () => import("../../web/kit/format.js");

export function createClaudeAi({ session, cwd, models = async () => [], state, say }) {
  let words = null; // pageWords(), once a session was connected
  let known = []; // models(), once Claude Code has said them
  const able = () => ["check", "connect", "disconnect"].every((k) => typeof session.claudeAi?.[k] === "function");
  let connecting = false;
  let stopping = 0; // the disconnect() calls that are under way
  let stops = 0; // how often it was told to disconnect
  let moved = false; // the mode has just changed, and it is not known by whom

  /** Whether anything was said in the conversation Claude Code has now: before that there is no transcript to look in. */
  const hasBegun = () => {
    const { items } = state();
    return items.slice(items.findLastIndex((i) => i.type === "cleared") + 1).some((i) => ["prompt", "reply", "step"].includes(i.type));
  };

  async function check() {
    const found = able() ? await session.claudeAi.check() : null;
    if (found?.can !== true) return { can: false, why: typeof found?.why === "string" && found.why ? found.why : WORDS.version, keys: [] };
    const names = (list) => (Array.isArray(list) ? list.filter((k) => typeof k === "string") : []);
    const keysBeside = names(found.keysBeside);
    return { can: true, keys: names(found.keys), ...(found.unread === true && hasBegun() ? { unread: true } : {}), ...(keysBeside.length ? { keysBeside } : {}), ...(found.unreadBeside === true ? { unreadBeside: true } : {}) };
  }

  return {
    check,

    async connect({ keys = [] } = {}) {
      if (stopping) throw new ClaudeAiRefused(STOPPING_WORDS);
      if (isOn(state())) return { url: state().claudeAi.url };
      if (connecting) throw new ClaudeAiRefused(WORDS.busy);
      connecting = true;
      const before = stops;
      try {
        words ??= await pageWords();
        Promise.resolve().then(models).then((list) => { if (Array.isArray(list)) known = list; }, () => {}); // nothing waits for it: until then a model has its id
        const now = await check();
        if (stops !== before) throw new ClaudeAiRefused(WORDS.stopped); // while the transcript was read: Claude Code has not been asked yet
        if (!now.can) throw new ClaudeAiRefused(now.why);
        const { keys: found, keysBeside = [] } = now;
        if ([...found, ...keysBeside].some((k) => !keys.includes(k))) throw new ClaudeAiRefused(found.length ? KEY_WORDS : BESIDE_WORDS, { keys: found, ...(keysBeside.length ? { keysBeside } : {}) });
        const done = await session.claudeAi.connect({ title: nameFor(state(), cwd) });
        return { url: typeof done?.url === "string" ? done.url : null };
      } catch (err) {
        throw err instanceof ActRefused ? err : new ClaudeAiRefused(`Claude Code refused. ${flat(err?.message ?? err).slice(0, 200)}`);
      } finally {
        connecting = false;
      }
    },

    async disconnect() {
      if (!able()) return { confirmed: true }; // it was never connected
      const was = isOn(state()) || state().claudeAi?.why === WORDS.unsure;
      stops++;
      stopping++;
      let confirmed = false;
      try {
        confirmed = (await session.claudeAi.disconnect())?.confirmed === true;
        await new Promise((r) => setTimeout(r, 0)); // what the adapter said of it is read first
      } catch { /* not confirmed */ } finally {
        stopping--;
      }
      if (!confirmed) {
        if (state().claudeAi?.why !== WORDS.unsure) say("claude_ai", { stands: "lost", why: WORDS.unsure });
        return { confirmed };
      }
      if (state().claudeAi !== null) say("claude_ai", { stands: "off" });
      // One that was never made leaves no copy to speak of. Two presses, or an answer that came late, say it once.
      if (was && state().items.at(-1)?.label !== WORDS.off) say("notice", { message: WORDS.off });
      return { confirmed };
    },

    modeSet() {
      moved = false;
    },

    saw(before, event) {
      const now = state();
      if (event.kind === "claude_ai") {
        const { stands, why } = now.claudeAi ?? {};
        if (stands === "lost" && (before.claudeAi?.stands !== "lost" || before.claudeAi.why !== why)) say("notice", { message: why ?? LOST_WORDS });
      }
      // What was set there is marked. Claude Code says one thing at a time, and it has told of a mode, unmarked, just before.
      if (event.kind !== "session") moved = false;
      else if (event.setFrom !== "claude.ai") moved ||= now.mode !== before.mode;
      else {
        const model = now.model !== before.model ? now.model : null;
        const effort = now.effort !== before.effort ? now.effort : null;
        const what = model ? `the model is now ${words.modelName(model, known)}` : effort ? `the model now works with ${words.effortLabel(effort)}` : moved || now.mode !== before.mode ? `it now ${words.modeLabel(now.mode)}` : null;
        moved = false;
        if (what) say("notice", { message: `Changed from claude.ai: ${what}.` });
      }
    },
  };
}
