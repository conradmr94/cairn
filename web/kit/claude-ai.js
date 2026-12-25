// The kit's (web/kit/): a session on claude.ai (a beta), in words: what is said before it is connected, while it is, and when that is lost. No DOM, no
// network. What Undivided's server decides (why it cannot be done, the lines in the conversation) comes from there in words of its own
// (src/adapter/claude-ai.js, src/session/claude-ai.js).
//
//   AGREE                       the number of the text a person agrees to (consentWords). The server has the same one, and refuses any other
//   consentWords(name, look)    -> { say, lead, lines, press, under }     shown each time, never once for all
//   projectLines()              the way into a project, for a session that is connected
//   claudeAiWords(state)        -> { stands, on, say, link }       how it stands now. `on`: it is there, as far as Claude Code has said
//   linkOf(url)                 -> the address, when it is one to a session on claude.ai; else null
//   isMadeUp(url)               whether it is the made-up agent's, which leads nowhere
//   saidThere(result)           -> the words a person wrote there with a no, or ""
//
// Only what Claude Code has reported is said: an outage can go without a word for minutes. So nothing here says that claude.ai has everything.

/** It goes up when consentWords() changes in meaning, together with the server's (src/session/claude-ai.js). */
export const AGREE = 2;

export const WORD = "Continue elsewhere";
export const LOOKING = "Looking at whether this session can be connected.";
export const CANNOT = "This session cannot be connected to claude.ai.";
export const CONNECTING = "Connecting. Claude Code is asking claude.ai.";
export const REFUSED = "It was not connected.";
export const OVER = "It is no longer connected to claude.ai.";
export const CONNECTED = "Connected to claude.ai.";
export const DROPPED = "The connection to claude.ai dropped. Claude Code is trying again.";
export const LOST = "The connection to claude.ai is lost. The work here goes on. What is said from now on does not reach claude.ai.";
export const OPENING = "Open it there, or find it in your list at claude.ai/code or in the Claude app. Keep this computer awake and Undivided running.";
export const IN_LIST = "Find it in your list at claude.ai/code.";
export const NOTHING_THERE = "This is a made-up agent, so there is nothing to open.";
export const OTHER_PAGE = "This page is from another version of Undivided. Reload it first.";
/** A request that went away while the session is on claude.ai, and an answer from here that came after it had one. */
export const CLOSED_THERE = "That request is closed. It was answered on claude.ai, or is not asked any more.";
export const TOO_LATE = "This was already answered.";

const LINK = /^https:\/\/claude\.ai\/code\/session_[A-Za-z0-9_-]+$/;
export const linkOf = (url) => (typeof url === "string" && LINK.test(url) ? url : null);
export const isMadeUp = (url) => url === "https://claude.ai/code/session_madeup"; // src/adapter/fake.js

const SAYS = { connecting: CONNECTING, connected: CONNECTED, reconnecting: DROPPED, lost: LOST };
export function claudeAiWords(state) {
  const { stands = "off", url = null, why = null } = state?.claudeAi ?? {};
  return { stands, on: stands === "connected" || stands === "reconnecting", say: (stands === "lost" && why) || (SAYS[stands] ?? ""), link: linkOf(url) };
}

const listed = (names) => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);
/**
 * `keys`: the names of the saved keys found in the conversation. None found is not said: Undivided can find only those it saved itself. `keysBeside`:
 * those found in the rest of what Claude Code kept of the project. That does not go there, but it can be read from there.
 */
export function consentWords(name, { keys = [], unread = false, keysBeside = [], unreadBeside = false } = {}) {
  const many = keys.length > 1, more = keysBeside.length > 1;
  const key = keys.length
    ? [{ label: many ? "Keys are in this conversation." : "A key is in this conversation.", text: many ? `It contains the keys you saved as ${listed(keys)}. They would be stored too.` : `It contains the key you saved as ${keys[0]}. It would be stored too.` }]
    : unread ? [{ text: "Undivided could not look for saved keys in this conversation." }] : [];
  const beside = keysBeside.length
    ? [{ label: more ? "Keys can be read there." : "A key can be read there.", text: `An earlier conversation or a long output that Claude Code kept contains the ${more ? "keys" : "key"} you saved as ${listed(keysBeside)}.` }]
    : unreadBeside ? [{ text: "Undivided could not look for saved keys in all that Claude Code kept of this project." }] : [];
  const found = keys.length + keysBeside.length;
  return {
    say: `Continue ${name} on claude.ai?`,
    lead: "You can then go on with it in a browser or on your phone. The work stays on this computer.",
    lines: [
      ...key,
      ...beside,
      { label: "What is stored.", text: "Anthropic stores a copy under your Claude account: this conversation so far, and everything in it while it is connected. That is your messages, the replies, what commands printed and what was read from files, with this folder's path, its git address and its branch." },
      { label: "What can be done there.", text: "Anyone signed in to that account can write to Claude here, answer its requests and change how much it asks. They can read any file in this folder, .env files too, your earlier conversations in this project and Claude's notes. You are not told when something is read." },
      { label: "Stopping.", text: "Disconnect at any time. The copy stays until you delete it there." },
    ],
    press: !found ? "Connect" : keys.length ? `Connect, with the ${many ? "keys" : "key"} in it` : `Connect, with the ${more ? "keys" : "key"} in reach`,
    // Also true of one that was connected before. The rows are not read out by themselves, so a key is spoken of here too.
    under: `${!found ? "" : found > 1 ? "Saved keys are named above. " : "A saved key is named above. "}Beta. Nothing is sent until you connect.`,
  };
}

export const projectLines = () => [
  { label: "To take it into a project:", text: "In the list there, open this session's menu. Choose Move, then Continue in project." },
  { text: "It is there on Pro, Max and Ultra, where Projects have arrived. On Team and Enterprise it is not: start a project there and describe the work." },
];

/** What Claude Code writes for a no is not a person's: only what follows "the user said" is. */
export function saidThere(result) {
  const s = String(result ?? "").trim();
  if (!/^The user doesn't want to proceed with this tool use\b/.test(s)) return s;
  return /\bthe user said:\s*([\s\S]+)$/.exec(s)?.[1].trim() ?? "";
}
