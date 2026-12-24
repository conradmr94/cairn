// Whether a session could start on a connection, and if not, what to do first: in a sentence, before anyone has written a message that
// would only fail. For the Claude login it asks Claude Code itself who is signed in (the adapter's inspect(), which starts Claude Code, sends
// no prompt and so costs nothing). A key or a cloud is taken as it is saved: whether a key is still good is only known when it is used.
//
//   const ready = createReady({ adapter, connections?, home?, now?, keepMs?, againMs?, waitMs? });
//   await ready(name?)  -> { state, words }     no name: the connection in use
//        "ready"       words: null
//        "signed_out"  Claude Code says that nobody is signed in
//        "refused"     the connection cannot be used as it stands (the reason, in the words it was refused with)
//        "unknown"     it could not be told: nothing is said, and a session may be started
//
// Of what Claude Code reports, three fields are read here: where a token and a key come from, and which provider is in use. No email,
// organisation or credential is read, kept or passed on.
//
// "ready" is kept for keepMs (10 minutes). Anything else is asked again after againMs (3 s), so the page can find out that someone has
// signed in in the meantime. One question at a time is asked, whatever the number of callers.
import os from "node:os";

export const SIGNED_OUT = "Claude Code is not signed in. Run claude in a terminal and sign in there (install Claude Code first if you have not), or add an API key under Connections.";

/**
 * Whether an account, as accountInfo() gives it, is nobody's: true, false, or null when it does not say. Claude Code reports a token source
 * of "none" when there is no login; with a subscription it leaves the field out, so a field that is missing means nothing by itself.
 */
export function signedOut(account) {
  if (!account || typeof account !== "object") return null;
  const { apiProvider = "firstParty", tokenSource, apiKeySource } = account;
  if (apiProvider !== "firstParty") return false; // a cloud, or a gateway an organisation runs
  if (apiKeySource && apiKeySource !== "none") return false;
  if (tokenSource === "none") return true;
  return tokenSource || account.subscriptionType ? false : null;
}

export function createReady({ adapter, connections = null, home = os.homedir(), now = Date.now, keepMs = 10 * 60_000, againMs = 3000, waitMs = 20_000 }) {
  let kept = null; // { value, until }: the login's
  let asking = null;

  async function askLogin() {
    let timer;
    try {
      // The home folder: nobody else's settings are there, as they could be in a shared temporary folder.
      const asked = adapter.inspect({ cwd: home });
      const { account } = await Promise.race([asked, new Promise((_, no) => (timer = setTimeout(() => no(new Error("no answer")), waitMs)))]);
      const out = signedOut(account);
      return out === null ? { state: "unknown", words: null } : out ? { state: "signed_out", words: SIGNED_OUT } : { state: "ready", words: null };
    } catch (e) {
      return e?.name === "ConnectionRefused" ? { state: "refused", words: e.message } : { state: "unknown", words: null };
    } finally {
      clearTimeout(timer);
    }
  }

  return async function ready(name = null) {
    const list = connections?.list() ?? null;
    const wanted = name ?? list?.inUse ?? null;
    const found = list?.connections.find((c) => c.name === wanted) ?? null;
    if (list && !found) return { state: "refused", words: name === null ? (list.problem ?? "The connection in use is not there. Choose another under Connections.") : "There is no connection of that name any more. Choose another." };
    if (found?.problem) return { state: "refused", words: found.problem };
    if (found && found.kind !== "login") return { state: "ready", words: null };
    // inspect() asks about the connection in use, so of a login that is not in use nothing can be said.
    if ((found && !found.inUse) || typeof adapter.inspect !== "function") return { state: "unknown", words: null };
    if (kept && kept.until > now()) return kept.value;
    asking ??= askLogin()
      .then((value) => {
        kept = { value, until: now() + (value.state === "ready" ? keepMs : againMs) };
        return value;
      })
      .finally(() => (asking = null));
    return asking;
  };
}
