// Slows down guessing the login password: a per-client wait that grows with each wrong password, and a global lock when the whole network
// together fails too often. Pure bookkeeping (no timers, no I/O), so it cannot keep the process alive; the clock is injectable.
//
//   const limit = createLoginLimiter({ delayMs, maxClients?, globalLimit?, windowMs?, now? });
//   limit.check(addr)    { ok: true } | { ok: false, retryAfterMs }   ask before the password is tried (a refused try costs no hash)
//   limit.begin(addr)    like check(), and reserves a slot while the password is being tried: attempts in flight count as wrong ones until
//                        they are known, so a burst cannot get more hashes than the rules allow. Every ok begin needs an end(addr).
//   limit.fail(addr)     a wrong password; limit.succeed(addr) a right one (clears that client)
//
// A client is an IPv4 address (an IPv4-mapped IPv6 one counts as that IPv4) or an IPv6 /64, so one network's addresses share a budget.
import net from "node:net";

export const FREE_TRIES = 5; // wrong passwords a client may make before it is made to wait
export const MAX_WAIT_MS = 900000; // no wait is longer than 15 minutes
export const DEFAULT_DELAY_MS = 1000; // the first wait, doubled by each further wrong password
export const BUSY_RETRY_MS = 1000; // what a refusal that only comes from attempts in flight asks the client to wait

/** The key a client address is counted under: its IPv4 address, or the first 64 bits of an IPv6 one. */
export function clientKey(addr) {
  let a = String(addr ?? "").split("%")[0].toLowerCase();
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(a);
  if (mapped) a = mapped[1];
  if (net.isIPv4(a) || !net.isIPv6(a)) return a; // not an address (should not happen on a socket): its own key
  const [head, tail] = a.split("::");
  const groups = head ? head.split(":") : [];
  if (tail !== undefined) {
    const rest = tail ? tail.split(":") : [];
    while (groups.length + rest.length < 8) groups.push("0");
    groups.push(...rest);
  }
  return groups.slice(0, 4).map((g) => g.padStart(4, "0")).join(":") + "::/64";
}

/** delayMs: the first wait. Only a finite number above 0 counts; anything else (0, negative, NaN, Infinity) is the default, so the limiter cannot be switched off by accident. */
export function createLoginLimiter({ delayMs, maxClients = 500, globalLimit = 100, windowMs, now = Date.now } = {}) {
  if (!(Number.isFinite(delayMs) && delayMs > 0)) delayMs = DEFAULT_DELAY_MS;
  windowMs ??= (delayMs * MAX_WAIT_MS) / DEFAULT_DELAY_MS; // 15 minutes at the default delay; a short test delay shortens it too
  const maxWait = Math.min(MAX_WAIT_MS, windowMs);
  const clients = new Map(); // key -> { fails, until }; insertion order = least recently failed first
  const inFlight = new Map(); // key -> attempts being checked
  let inFlightAll = 0;
  const recent = []; // times of the last globalLimit + 1 wrong passwords still in the window, oldest first

  function wait(key, t) {
    while (recent.length && recent[0] + windowMs <= t) recent.shift();
    let w = recent.length > globalLimit ? recent[0] + windowMs - t : 0; // over the limit while the oldest of them is in the window
    const c = clients.get(key);
    if (c && c.until > t) w = Math.max(w, c.until - t);
    return w;
  }

  return {
    check(addr) {
      const w = wait(clientKey(addr), now());
      return w > 0 ? { ok: false, retryAfterMs: w } : { ok: true };
    },
    begin(addr) {
      const key = clientKey(addr);
      const w = wait(key, now());
      if (w > 0) return { ok: false, retryAfterMs: w };
      // Attempts in flight count as wrong ones: at most 5 - fails for a client (one once its free tries are used), globalLimit + 1 for all.
      const n = inFlight.get(key) ?? 0;
      if (n >= Math.max(1, FREE_TRIES - (clients.get(key)?.fails ?? 0)) || recent.length + inFlightAll > globalLimit) return { ok: false, retryAfterMs: BUSY_RETRY_MS };
      inFlight.set(key, n + 1);
      inFlightAll++;
      return { ok: true };
    },
    end(addr) {
      const key = clientKey(addr);
      const n = inFlight.get(key) ?? 0;
      if (n <= 1) inFlight.delete(key);
      else inFlight.set(key, n - 1);
      inFlightAll = Math.max(0, inFlightAll - 1);
    },
    fail(addr) {
      const t = now();
      const key = clientKey(addr);
      const fails = (clients.get(key)?.fails ?? 0) + 1;
      const until = fails >= FREE_TRIES ? t + Math.min(maxWait, delayMs * 2 ** (fails - FREE_TRIES)) : 0;
      clients.delete(key); // re-added last: the table drops the client that failed longest ago
      clients.set(key, { fails, until });
      if (clients.size > maxClients) {
        // Drop the client that failed longest ago, but never one still waiting while another could go: a flood of new addresses must not erase a lock.
        let drop;
        for (const [k, v] of clients) if (v.until <= t) { drop = k; break; }
        clients.delete(drop ?? clients.keys().next().value);
      }
      recent.push(t);
      if (recent.length > globalLimit + 1) recent.shift();
    },
    succeed(addr) {
      clients.delete(clientKey(addr));
    },
    size: () => clients.size,
  };
}
