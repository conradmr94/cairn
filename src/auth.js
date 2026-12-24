// The login password for LAN mode: set by `undivided password`, kept as a salted scrypt hash in ~/.undivided/auth.json (never the
// password itself), and checked by the server with verifyPassword.
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const MIN_PASSWORD_LENGTH = 8;
// scrypt cost: N=2^15 takes tens of ms and 32 MiB, fine for a login. Stored in the record, so it can be raised later.
const SCRYPT = { N: 32768, r: 8, p: 1, keylen: 64, saltBytes: 16 };

export const authPath = () => path.join(os.homedir(), ".undivided", "auth.json");

const scrypt = (password, salt, o) =>
  new Promise((resolve, reject) => {
    crypto.scrypt(password.normalize("NFKC"), salt, o.keylen, { N: o.N, r: o.r, p: o.p, maxmem: 256 * o.N * o.r }, (err, key) => (err ? reject(err) : resolve(key)));
  });

/** A new record for `password`: { version, kdf, N, r, p, salt, hash } with salt and hash in base64. */
export async function hashPassword(password) {
  const salt = crypto.randomBytes(SCRYPT.saltBytes);
  const hash = await scrypt(password, salt, SCRYPT);
  return { version: 1, kdf: "scrypt", N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p, salt: salt.toString("base64"), hash: hash.toString("base64") };
}

// What a record must look like to be trusted: what hashPassword writes, within a window around its cost. Anything else (a newer
// version, a hand edit, a truncated hash) fails closed instead of weakening the check or using unbounded memory.
const RECORD_VERSION = 1;
const MIN_SALT_BYTES = 16;
const MAX_MEMORY = 128 * 1024 * 1024; // scrypt needs about 128 * N * r bytes
const MAX_PARALLEL = 4;

/** The record's scrypt inputs as { N, r, p, salt, expected }, or null when it is not a record this version can check. */
function parseRecord(rec) {
  if (!rec || typeof rec !== "object" || rec.version !== RECORD_VERSION || rec.kdf !== "scrypt") return null;
  const { N, r, p } = rec;
  if (![N, r, p].every(Number.isInteger) || N < 2 || (N & (N - 1)) !== 0 || r < 1 || p < 1 || p > MAX_PARALLEL || 128 * N * r > MAX_MEMORY) return null;
  if (typeof rec.salt !== "string" || typeof rec.hash !== "string") return null;
  const salt = Buffer.from(rec.salt, "base64");
  const expected = Buffer.from(rec.hash, "base64");
  return salt.length >= MIN_SALT_BYTES && expected.length === SCRYPT.keylen ? { N, r, p, salt, expected } : null;
}

/** True when `password` is the one `record` (the parsed auth.json) was made from. Any malformed record or input is false. */
export async function verifyPassword(password, record) {
  try {
    const rec = parseRecord(record);
    // scrypt zero-pads a short password (HMAC key), so "pw" and "pw\0" would hash alike: a NUL is never part of a password.
    if (typeof password !== "string" || password.includes("\0") || !rec) return false;
    const actual = await scrypt(password, rec.salt, { ...rec, keylen: rec.expected.length });
    return crypto.timingSafeEqual(actual, rec.expected);
  } catch {
    return false;
  }
}

/** The stored record, or null when no password is set (or the file is unreadable or not a record this version can check). */
export function readPasswordRecord(file = authPath()) {
  try {
    return recordFrom(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

/** The record that `text` (what an auth.json holds) is, or null when it is not one this version can check. */
export function recordFrom(text) {
  try {
    const rec = JSON.parse(text);
    return parseRecord(rec) ? rec : null;
  } catch {
    return null;
  }
}

// Windows refuses to rename over a file another process has open or is replacing at that moment, for a few milliseconds. The codes are
// retried on every platform, which does no harm: elsewhere they are real permission errors and only delay the failure by under a second.
const RENAME_RETRY_CODES = new Set(["EPERM", "EACCES", "EBUSY"]);
const RENAME_RETRIES = 20;
const RENAME_RETRY_MS = 10;

async function replaceFile(tmp, file) {
  for (let i = 0; ; i++) {
    try {
      return fs.renameSync(tmp, file);
    } catch (e) {
      if (i >= RENAME_RETRIES || !RENAME_RETRY_CODES.has(e.code)) throw e;
      await new Promise((r) => setTimeout(r, RENAME_RETRY_MS * (1 + (i >> 2))));
    }
  }
}

/** Hashes `password` and replaces auth.json with it. The file is written beside it and renamed, so it is never half written. */
export async function setPassword(password, file = authPath()) {
  if (typeof password === "string" && password.includes("\0")) throw new Error("the password cannot contain a NUL character");
  if (typeof password !== "string" || password.length < MIN_PASSWORD_LENGTH) throw new Error(`the password must be at least ${MIN_PASSWORD_LENGTH} characters`);
  const record = await hashPassword(password);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, `${JSON.stringify(record)}\n`, { mode: 0o600 });
    await replaceFile(tmp, file);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
}

/** Reads one line from `input` (piped) or, on a terminal, asks `prompt` without echoing what is typed. Resolves null at end of input. */
export function readSecret(prompt, input = process.stdin, output = process.stderr) {
  return new Promise((resolve) => {
    if (!input.isTTY) {
      let buf = "";
      const done = (v) => { input.off("data", onData); input.off("end", onEnd); input.pause(); resolve(v); };
      const onData = (d) => {
        buf += d;
        const nl = buf.indexOf("\n");
        if (nl >= 0) done(buf.slice(0, nl).replace(/\r$/, ""));
      };
      const onEnd = () => done(buf === "" ? null : buf.replace(/\r$/, ""));
      input.setEncoding("utf8");
      input.on("data", onData);
      input.on("end", onEnd);
      return;
    }
    output.write(prompt);
    let buf = "";
    const finish = (v) => {
      input.off("data", onData);
      input.setRawMode(false);
      input.pause();
      output.write("\n");
      resolve(v);
    };
    const onData = (d) => {
      for (const ch of String(d)) {
        if (ch === "\r" || ch === "\n") return finish(buf);
        if (ch === "\x03" || ch === "\x04") return finish(null);
        if (ch === "\x7f" || ch === "\b") buf = buf.slice(0, -1);
        else if (ch >= " ") buf += ch;
      }
    };
    input.setEncoding("utf8");
    input.setRawMode(true);
    input.resume();
    input.on("data", onData);
  });
}

/** `undivided password`: asks for the password (twice on a terminal) and stores it. Returns the exit code. */
export async function passwordCommand(input = process.stdin, out = process.stdout, err = process.stderr) {
  const first = await readSecret("New password: ", input, err);
  if (first === null || first === "") { err.write("Undivided: no password given, nothing changed\n"); return 1; }
  if (first.includes("\0")) { err.write("Undivided: the password cannot contain a NUL character, nothing changed\n"); return 1; }
  if (first.length < MIN_PASSWORD_LENGTH) { err.write(`Undivided: the password must be at least ${MIN_PASSWORD_LENGTH} characters, nothing changed\n`); return 1; }
  if (input.isTTY) {
    const again = await readSecret("Again: ", input, err);
    if (again === null) { err.write("Undivided: cancelled, nothing changed\n"); return 1; }
    if (again !== first) { err.write("Undivided: the two passwords differ, nothing changed\n"); return 1; }
  }
  try {
    await setPassword(first);
  } catch (e) {
    err.write(`Undivided: could not save the password to ${authPath()}: ${e.message}, nothing changed\n`);
    return 1;
  }
  out.write(`Undivided: password saved to ${authPath()}\n`);
  return 0;
}
