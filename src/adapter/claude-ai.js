// One session connected to claude.ai, through Claude Code's own Remote Control: whether it can be, the words for what goes wrong, and what is
// known of the connection. It reads no file and starts no process: claude.js hands it what it needs, so all of it is tested without one
// (test/claude-ai.test.js). With the real Claude Code: test/claude-ai-proof.test.js.
//
//   refusalHere({ connection, env, user, private, query }) -> string | null     why it cannot be done, decided before Claude Code is asked.
//        `user` is readUserSettings(); `query` the running query, or null when none runs (then nothing is known about it)
//   refusalWords(error, redact?) -> string      Claude Code's refusal in a sentence. `redact` takes the saved keys out of its own words
//   goodLink(url) -> string | null              the link, when it is one to a session on claude.ai
//   titleOf(title, folder, redact) -> string    what the session is called there. Never empty: Claude Code would send the first prompt instead
//   bridgeEvent(message) -> { stands, why } | null      what a `bridge_state` of Claude Code says
//   createClaudeAi({ start, running, refuse, emit, say, redact, folder, onMs?, offMs? })      one session's connection:
//        In emit(), `why` with "off" is why connecting came to nothing.
//        start() -> Promise<query | null>   starts Claude Code when it does not run      running() -> the query that runs, or null
//        refuse(query | null) -> string | null      emit({ stands, url?, why? })   the event `claude_ai`      say(words)   a line in the conversation, only
//        for what nobody asked for just then: the session service says the rest (src/session/claude-ai.js)
//     .refusal() -> string | null    why it cannot be connected as things are now
//     .connect({ title }) -> Promise<{ url }>    throws ActRefused (code "claude_ai"), in words      .disconnect() -> Promise<{ confirmed }>
//     .saw({ stands, why })    Claude Code said how it stands      .ended()    its process is gone: a connection with it. Returns whether there was one
//     .on      not off for certain: what is said here may be stored there       .open    connected, as far as Claude Code has said
//     .ever    it was connected once in this run of Undivided
//
// - Nothing here connects but connect(), and that is called for a person's press and for nothing else. What was lost stays lost.
// - Claude Code says nothing when it is told to disconnect, so that is said here. Until it has answered, the session does not count as off.
// - An answer that comes after the wait was over is switched off again: nobody is waiting for it.
// - An outage can go without a word for minutes. So "connected" is what Claude Code said last, and no promise.
import { ActRefused } from "./acts.js";

export const ON_MS = 30_000;
export const OFF_MS = 8_000;

const LINK = /^https:\/\/claude\.ai\/code\/session_[A-Za-z0-9_-]+$/;
export const goodLink = (url) => (typeof url === "string" && LINK.test(url) ? url : null);

export const WORDS = {
  private: "This folder holds your Claude login or Undivided's saved keys. A session here is not connected.",
  version: "This version of Claude Code cannot do it from here.",
  login: "Claude Code needs a full login. Run claude in a terminal, type /login, then try again.",
  subscription: "It needs a Claude Pro, Max, Ultra, Team or Enterprise login. This session uses a key.",
  direct: "This session does not talk to Anthropic directly, and it has to for this.",
  setting: "It is turned off by a setting: in this project, in your own Claude Code settings, or by your organization.",
  organization: "Your organization has not allowed it. An Owner can, in the Claude Code admin settings.",
  unreachable: "Claude Code could not reach Anthropic to check. Try again later.",
  limited: "A setting that limits what Claude Code sends also stops this.",
  account: "It is not available for this account.",
  silent: "No answer from claude.ai. Undivided told Claude Code to stop trying. An entry with this session's name may be left in your list there.",
  busy: "It is being connected already.",
  stopped: "You stopped it before it was connected.",
  gone: "Claude Code stopped before it was connected.",
  taken: "Another program has taken over this session's connection to claude.ai. The work here goes on.",
  // Whether the copy was archived there is not known: Claude Code says only that it has let go.
  off: "Disconnected from claude.ai. The copy stays there until you delete it. Look for it among your archived sessions too.",
  cleared: "Disconnected from claude.ai before clearing. The copy stays there until you delete it. Look for it among your archived sessions too.",
  clearing: "The conversation is being cleared. Connect it after that.",
  unsure: "Could not confirm that it is disconnected. Close this session to be sure, and look for it on claude.ai to archive or delete it.",
  ended: "It is no longer connected to claude.ai.",
};

const QUIET = ["CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "CLAUDE_CODE_DISABLE_FEATURE_FLAGS", "DISABLE_GROWTHBOOK"];
const on = (v) => typeof v === "string" && ["1", "true", "yes", "on"].includes(v.trim().toLowerCase());

export function refusalHere({ connection, env = {}, user = { env: {} }, private: holds = false, offline = false, query = null }) {
  if (connection.kind !== "login") return `This session runs on ${connection.name}. It needs your Claude login instead.`;
  const force = { ...env, ...user.env }; // the person's settings win, as in Claude Code
  const quiet = QUIET.find((k) => on(force[k]));
  if (quiet) return `${quiet} is set, and Claude Code does not connect while it is. Take it out and start Undivided again.`;
  if (offline) return WORDS.setting;
  if (holds) return WORDS.private;
  if (query && typeof query.enableRemoteControl !== "function") return WORDS.version;
  return null;
}

const CAUSES = {
  not_signed_in: WORDS.login, login: WORDS.login, remote_control_auth: WORDS.login,
  not_subscription_auth: WORDS.subscription,
  not_first_party: WORDS.direct,
  policy_disabled: WORDS.setting,
  remote_control_policy_disabled: WORDS.organization,
  policy_unverified: WORDS.unreachable, remote_control_flags_unreachable: WORDS.unreachable,
  remote_control_flags_disabled: WORDS.limited,
  remote_control_gate_off: WORDS.account,
  timeout: WORDS.silent,
};
const SAID = [[/login was rejected|^\/login$/i, WORDS.login], [/couldn't verify your organization's policy/i, WORDS.unreachable], [/organization's policy/i, WORDS.setting]];
const known = (code) => (typeof code === "string" && Object.hasOwn(CAUSES, code) ? CAUSES[code] : null);
const oneLine = (text) => String(text ?? "").replace(/[\s\p{C}\p{Zl}\p{Zp}]+/gu, " ").trim();

export function refusalWords(error, redact = (s) => s) {
  // An organization's own refusal has the cause of a setting's, and a code of its own.
  const coded = error?.errorCode === "remote_control_policy_disabled" ? WORDS.organization : known(error?.refusalCause) ?? known(error?.errorCode);
  if (coded) return coded;
  const said = oneLine(redact(String(error?.message ?? "")));
  const words = SAID.find(([re]) => re.test(said))?.[1];
  if (words) return words;
  const server = /Session creation failed \(server (\d{3})\)/.exec(said);
  if (server) return `claude.ai refused (${server[1]}).`;
  return `Claude Code refused.${said ? ` ${[...said].slice(0, 200).join("")}` : ""}`;
}

export function titleOf(title, folder, redact = (s) => s) {
  for (const t of [title, folder]) {
    const clean = typeof t === "string" ? [...oneLine(redact(t))].slice(0, 200).join("") : "";
    if (clean) return clean;
  }
  return "A session";
}

const STANDS = { ready: "connected", connected: "connected", reconnecting: "reconnecting", failed: "lost", policy_disabled: "lost" };
export function bridgeEvent({ state, detail } = {}) {
  if (!Object.hasOwn(STANDS, String(state))) return null;
  const stands = STANDS[state];
  return { stands, why: stands === "lost" && /\bcode 4090\b/.test(String(detail)) ? WORDS.taken : null };
}

const refuse = (words) => new ActRefused(words, "claude_ai");
const LATE = Symbol("late");
/** What `promise` gives, or LATE when it has not in `ms`. */
const within = (promise, ms) => {
  let timer;
  return Promise.race([promise, new Promise((r) => { timer = setTimeout(r, ms, LATE); })]).finally(() => clearTimeout(timer));
};

export function createClaudeAi({ start, running, refuse: refusal, emit, say, redact = (s) => s, folder = "", onMs = ON_MS, offMs = OFF_MS }) {
  let stands = "off"; // "off" | "connecting" | "connected" | "reconnecting" | "lost"
  let url = null;
  let doubt = false; // it was told to disconnect, and has not said that it did
  let ever = false; // it was connected at some time: a message that was written there can still come
  let attempt = null; // { stop(error), said } while it is being connected

  const tell = (next, why = null) => {
    stands = next;
    if (next === "off" || next === "connecting") url = null;
    emit({ stands, ...(url ? { url } : {}), ...(why ? { why } : {}) });
  };
  const off = (q) => Promise.resolve().then(() => q?.enableRemoteControl?.(false));
  const offQuietly = (q) => off(q).catch(() => {}); // the process may be gone, and then it is off
  const gone = (words = null) => {
    doubt = false;
    tell("off");
    if (words) say(words);
  };

  async function connect({ title } = {}) {
    if (attempt) throw refuse(WORDS.busy);
    if (stands === "connected" || stands === "reconnecting") return { url };
    const no = refusal(running());
    if (no) throw refuse(no);
    const mine = { said: null };
    const stopped = new Promise((_, reject) => (mine.stop = reject));
    stopped.catch(() => {}); // it can be stopped when nobody waits for it any more
    attempt = mine;
    doubt = false;
    tell("connecting");
    let q = null;
    try {
      const asking = (async () => {
        q = await start();
        if (attempt !== mine) return null; // it was stopped while Claude Code started
        const late = q ? refusal(q) : WORDS.gone;
        if (late) throw refuse(late);
        const answer = await q.enableRemoteControl(true, titleOf(title, folder, redact));
        // Too late: nobody waits for it. A newer press has told Claude Code to stop before it asked again, so that one is left alone.
        if (attempt !== mine && !attempt && stands === "off") offQuietly(q).then(() => { if (stands === "off") say(WORDS.off); });
        return answer;
      })();
      asking.catch(() => {}); // it can fail when nobody waits for it any more
      const answer = await within(Promise.race([asking, stopped]), onMs);
      if (answer === LATE) {
        offQuietly(q);
        throw Object.assign(new Error("timeout"), { errorCode: "timeout" });
      }
      attempt = null;
      ever = true;
      url = goodLink(answer?.session_url);
      tell("connected");
      const link = url;
      if (mine.said && mine.said.stands !== "connected") saw(mine.said); // it said more while this answer was on its way
      return { url: link };
    } catch (e) {
      const no = e instanceof ActRefused ? e : refuse(refusalWords(e, redact));
      if (attempt === mine) {
        attempt = null;
        tell("off", no.message);
      }
      throw no;
    }
  }

  async function disconnect(words = null) {
    if (stands === "off") return { confirmed: true };
    const q = running();
    if (attempt) {
      const mine = attempt;
      attempt = null;
      tell("off"); // nothing had been connected; an answer that still comes is switched off by connect()
      mine.stop(refuse(WORDS.stopped));
      return { confirmed: await within(off(q).then(() => true, () => false), offMs) === true };
    }
    if (stands === "lost" && !doubt) {
      offQuietly(q); // it was told already, when it was lost
      gone();
      return { confirmed: true };
    }
    const asked = off(q).then(() => true, () => false);
    const done = await within(asked, offMs);
    if (stands === "off") return { confirmed: true }; // the process ended meanwhile
    if (done === true) {
      gone(words);
      return { confirmed: true };
    }
    doubt = true;
    tell("lost", WORDS.unsure);
    asked.then((ok) => { if (ok && doubt) gone(WORDS.off); });
    return { confirmed: false };
  }

  function saw({ stands: next, why = null }) {
    if (attempt) return void (attempt.said = { stands: next, why });
    if (stands !== "connected" && stands !== "reconnecting") return;
    if (next === stands) return;
    tell(next, why);
    if (next === "lost") offQuietly(running()); // so that nothing keeps trying
  }

  return {
    refusal: () => refusal(running()),
    connect,
    disconnect,
    saw,
    ended() {
      const was = stands;
      const unsure = doubt;
      const why = attempt ? WORDS.gone : null;
      if (attempt) {
        const mine = attempt;
        attempt = null;
        mine.stop(refuse(WORDS.gone));
      }
      doubt = false;
      if (was !== "off") tell("off", why);
      return was === "connected" || was === "reconnecting" || unsure;
    },
    get on() {
      return doubt || (stands !== "off" && stands !== "lost");
    },
    get ever() {
      return ever;
    },
    get open() {
      return stands === "connected" || stands === "reconnecting";
    },
  };
}
