// The shape of a session id (a UUID). A session id that comes from a client is checked with this
// before it reaches the SDK, a route's lookup or anything that could become a path. Pure, browser-safe.
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** True for a string shaped like a session id; false for anything else, whatever its type. */
export function isSessionId(value) {
  return typeof value === "string" && SESSION_ID.test(value);
}

/** Throws unless `value` is a session id. */
export function assertSessionId(value) {
  if (!isSessionId(value)) throw new Error("not a session id: a session id looks like 8-4-4-4-12 hexadecimal digits");
  return value;
}
