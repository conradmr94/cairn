// `undivided password`: sets the login password LAN mode will ask for, stored only as a salted scrypt hash.
// Drives the real CLI with piped stdin and HOME/USERPROFILE at a temp dir, never the user's ~/.undivided.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { tempRoot } from "./helpers.js";

const CLI = fileURLToPath(new URL("../undivided.js", import.meta.url));
const AUTH = "../src/auth.js";
// Dynamic so a missing module fails only the tests that need it.
const loadVerify = async () => (await import(AUTH)).verifyPassword;

/** A temp home with the paths `undivided password` writes to. */
function home(t) {
  const dir = tempRoot(t);
  return { dir, dotdir: path.join(dir, ".undivided"), file: path.join(dir, ".undivided", "auth.json") };
}

/** Runs `undivided <args>` with `input` piped to stdin; resolves { code, out, err }. */
function undivided(h, args, input) {
  return new Promise((resolve, reject) => {
    const env = { ...process.env, HOME: h.dir, USERPROFILE: h.dir, UNDIVIDED_STATE_DIR: path.join(h.dir, "state") };
    delete env.HOMEDRIVE;
    delete env.HOMEPATH;
    const child = spawn(process.execPath, [CLI, ...args], { env, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`undivided ${args.join(" ")} did not exit`));
    }, 20000);
    child.on("error", reject);
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, out, err });
    });
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}

const read = (h) => fs.readFileSync(h.file, "utf8");
const rec = (h) => JSON.parse(read(h));
const setPassword = async (h, pw) => assert.equal((await undivided(h, ["password"], `${pw}\n`)).code, 0);

/** The refusal is a message, not a crash: some text, no stack frames, no password. */
function assertTidyFailure(r, secret) {
  assert.ok((r.out + r.err).trim().length > 0, "says why");
  assert.ok(!/\n\s+at .*[:)]\d+/.test(r.err), `stack trace: ${r.err.slice(0, 400)}`);
  assert.ok(!/node:internal|node:fs/.test(r.err), `node internals: ${r.err.slice(0, 400)}`);
  if (secret) assert.ok(!(r.out + r.err).includes(secret), "does not echo the password");
}

// ---- setting the password ------------------------------------------------------------------------

test("password: a piped password is stored as a salted scrypt hash, never in plaintext", async (t) => {
  const h = home(t);
  const pw = "correct horse 7";
  const r = await undivided(h, ["password"], `${pw}\n`);
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.trim().length > 0, "prints a short confirmation");
  assert.ok(!(r.out + r.err).includes(pw), "does not echo the password");
  assert.ok(fs.existsSync(h.file), "creates ~/.undivided/auth.json");
  const text = read(h);
  assert.ok(!text.includes(pw), "password text is nowhere in the file");
  assert.ok(!text.includes(Buffer.from(pw).toString("base64")), "nor its base64");
  assert.ok(!text.includes(Buffer.from(pw).toString("hex")), "nor its hex");
  assert.equal(typeof JSON.parse(text), "object");
  assert.match(text, /scrypt/i, "names the scrypt algorithm");
  if (process.platform !== "win32") assert.equal(fs.statSync(h.file).mode & 0o777, 0o600);
});

test("password: a CRLF-terminated line and a missing final newline both work", async (t) => {
  for (const input of ["correct horse 7\r\n", "correct horse 7"]) {
    const h = home(t);
    const r = await undivided(h, ["password"], input);
    assert.equal(r.code, 0, r.err);
    assert.equal(await (await loadVerify())("correct horse 7", rec(h)), true);
  }
});

test("password: running it again with another password replaces the hash with a new salt and hash", async (t) => {
  const h = home(t);
  await setPassword(h, "correct horse 7");
  const first = read(h);
  await setPassword(h, "battery staple 9");
  const second = read(h);
  assert.notEqual(second, first);
  assert.ok(!second.includes("battery staple 9"));
  const a = JSON.parse(first);
  const b = JSON.parse(second);
  const changed = Object.entries(b)
    .filter(([k, v]) => typeof v === "string" && a[k] !== v)
    .map(([k]) => k);
  assert.ok(changed.length >= 2, `at least salt and hash differ, changed: ${changed}`);
});

test("password: the same password set twice still gets a fresh salt", async (t) => {
  const h = home(t);
  await setPassword(h, "correct horse 7");
  const first = read(h);
  await setPassword(h, "correct horse 7");
  assert.notEqual(read(h), first);
});

test("password: only the first line of stdin is the password", async (t) => {
  const h = home(t);
  const r = await undivided(h, ["password"], "first password 1\nsecond password 2\n");
  assert.equal(r.code, 0, r.err);
  const verify = await loadVerify();
  assert.equal(await verify("first password 1", rec(h)), true);
  assert.equal(await verify("first password 1\nsecond password 2", rec(h)), false);
});

for (const [name, pw] of [
  ["a 100000-character password", "x".repeat(100000)],
  ["a unicode password", "pässwörd-日本語-🔑"],
  ["a password with tabs and inner spaces", "a\tb c d e f"],
  ["exactly 8 characters", "abcdefgh"],
]) {
  test(`password: ${name} is stored and verifies, and is not leaked`, async (t) => {
    const h = home(t);
    const r = await undivided(h, ["password"], `${pw}\n`);
    assert.equal(r.code, 0, r.err.slice(0, 300));
    assert.ok(!(r.out + r.err).includes(pw));
    assert.ok(!read(h).includes(pw));
    const verify = await loadVerify();
    assert.equal(await verify(pw, rec(h)), true);
    assert.equal(await verify(pw + "x", rec(h)), false);
  });
}

test("password: a NUL byte in the password is either refused cleanly or round-trips", async (t) => {
  const h = home(t);
  const pw = "abcd\0efghij";
  const r = await undivided(h, ["password"], `${pw}\n`);
  if (r.code === 0) {
    const verify = await loadVerify();
    assert.equal(await verify(pw, rec(h)), true);
    assert.equal(await verify("abcd", rec(h)), false, "not truncated at the NUL");
  } else {
    assertTidyFailure(r);
    assert.ok(!fs.existsSync(h.file));
  }
});

// ---- refusing bad input --------------------------------------------------------------------------

for (const [name, input] of [
  ["a 7-character password", "abcdefg\n"],
  ["an empty line", "\n"],
  ["empty stdin", ""],
  ["a whitespace-only line shorter than 8", "   \n"],
]) {
  test(`password: ${name} is refused with a one-line message and no file is created`, async (t) => {
    const h = home(t);
    const r = await undivided(h, ["password"], input);
    assert.notEqual(r.code, 0);
    assertTidyFailure(r, input.trim() || undefined);
    assert.ok((r.out + r.err).trim().split("\n").length <= 2, `short message: ${r.out}${r.err}`);
    assert.ok(!fs.existsSync(h.file), "no auth.json created");
  });
}

test("password: a refused password leaves an existing auth.json untouched", async (t) => {
  const h = home(t);
  await setPassword(h, "correct horse 7");
  const before = read(h);
  for (const bad of ["short\n", "\n", ""]) {
    const r = await undivided(h, ["password"], bad);
    assert.notEqual(r.code, 0);
    assertTidyFailure(r);
    assert.equal(read(h), before);
  }
});

// ---- verifying -----------------------------------------------------------------------------------

test("password: the stored hash verifies the right password and rejects a wrong one", async (t) => {
  const h = home(t);
  await setPassword(h, "correct horse 7");
  const verify = await loadVerify();
  const record = rec(h);
  assert.equal(await verify("correct horse 7", record), true);
  assert.equal(await verify("correct horse 8", record), false);
  assert.equal(await verify("Correct horse 7", record), false);
  assert.equal(await verify("correct horse 7 ", record), false);
  assert.equal(await verify("", record), false);
});

test("password: after replacing the password only the new one verifies", async (t) => {
  const h = home(t);
  await setPassword(h, "correct horse 7");
  await setPassword(h, "battery staple 9");
  const verify = await loadVerify();
  assert.equal(await verify("battery staple 9", rec(h)), true);
  assert.equal(await verify("correct horse 7", rec(h)), false);
});

test("password: verifying against a malformed or empty record answers false without throwing", async () => {
  const verify = await loadVerify();
  for (const record of [null, undefined, {}, { hash: "zz" }, "nope"]) {
    assert.equal(await verify("correct horse 7", record), false);
  }
});

test("password: verifying a non-string password answers false without throwing", async (t) => {
  const h = home(t);
  await setPassword(h, "correct horse 7");
  const verify = await loadVerify();
  for (const p of [undefined, null, 12345, {}, ["correct horse 7"]]) {
    assert.equal(await verify(p, rec(h)), false, JSON.stringify(p));
  }
});

// ---- tampered records fail closed ----------------------------------------------------------------

/** Verifies against `record`, returning the answer or the thrown error, with the time taken. */
async function tryVerify(record) {
  const verify = await loadVerify();
  const t0 = Date.now();
  let result;
  try {
    result = await verify("correct horse 7", record);
  } catch (e) {
    result = e;
  }
  return { result, ms: Date.now() - t0 };
}

test("password: a record with an unknown version or kdf does not verify", async (t) => {
  const h = home(t);
  await setPassword(h, "correct horse 7");
  const good = rec(h);
  assert.equal((await tryVerify(good)).result, true);
  for (const patch of [{ version: 2 }, { version: 0 }, { version: 2 ** 30 }, { version: "1" }, { kdf: "argon2id" }, { kdf: "pbkdf2" }]) {
    const { result } = await tryVerify({ ...good, ...patch });
    assert.equal(result, false, JSON.stringify(patch));
  }
});

test("password: a record with out-of-range scrypt parameters is rejected quickly", async (t) => {
  const h = home(t);
  await setPassword(h, "correct horse 7");
  const good = rec(h);
  const costs = ["N", "r", "p"].filter((k) => typeof good[k] === "number");
  assert.ok(costs.length > 0, "record exposes its cost parameters as numbers");
  const patches = [{ N: 2 ** 40, r: 2 ** 40, p: 2 ** 40 }];
  for (const k of costs) {
    for (const v of [2 ** 30, 2 ** 40, 0, -1, 1.5, "9999999999", null]) patches.push({ [k]: v });
  }
  patches.push({ N: good.N + 1 }, { N: 2 }, { N: 2 ** 22 }, { r: 64, N: 2 ** 20 }, { p: 1000 });
  for (const patch of patches) {
    const { result, ms } = await tryVerify({ ...good, ...patch });
    assert.ok(ms < 3000, `verify took ${ms}ms for ${JSON.stringify(patch)}`);
    assert.equal(result, false, `${JSON.stringify(patch)} gave ${String(result)}`);
  }
});

test("password: a record with a weak, truncated or non-string salt or hash does not verify", async (t) => {
  const h = home(t);
  await setPassword(h, "correct horse 7");
  const good = rec(h);
  const patches = [];
  for (const k of ["salt", "hash"]) {
    for (const bad of ["", "AA==", "!!notencoded!!", 12345, null, ["a"], {}, { length: 2 ** 30 }]) patches.push({ [k]: bad });
  }
  // A one-byte hash would let about 1 in 256 wrong guesses through.
  patches.push({ hash: Buffer.from(Buffer.from(good.hash, "base64").subarray(0, 1)).toString("base64") });
  patches.push({ salt: Buffer.alloc(4).toString("base64") });
  for (const patch of patches) {
    const { result, ms } = await tryVerify({ ...good, ...patch });
    assert.ok(ms < 3000, `verify took ${ms}ms for ${JSON.stringify(patch).slice(0, 100)}`);
    assert.equal(result, false, `${JSON.stringify(patch).slice(0, 100)} gave ${String(result)}`);
  }
});

// ---- existing state ------------------------------------------------------------------------------

test("password: a corrupt existing auth.json is replaced by a good one", async (t) => {
  for (const junk of ["{not json", "", "null", "\0\0\0"]) {
    const h = home(t);
    fs.mkdirSync(h.dotdir, { recursive: true });
    fs.writeFileSync(h.file, junk);
    const r = await undivided(h, ["password"], "correct horse 7\n");
    assert.equal(r.code, 0, `junk ${JSON.stringify(junk)}: ${r.err.slice(0, 300)}`);
    assert.equal(await (await loadVerify())("correct horse 7", rec(h)), true);
  }
});

test("password: an existing record with an unknown version or bad parameters is overwritten", async (t) => {
  const donor = home(t);
  await setPassword(donor, "donor password 1");
  const good = rec(donor);
  for (const patch of [{ version: 2 }, { N: 2 ** 40 }, { kdf: "argon2id" }, { hash: "AA==" }]) {
    const h = home(t);
    fs.mkdirSync(h.dotdir, { recursive: true });
    fs.writeFileSync(h.file, JSON.stringify({ ...good, ...patch }));
    const r = await undivided(h, ["password"], "correct horse 7\n");
    assert.equal(r.code, 0, `${JSON.stringify(patch)}: ${r.err.slice(0, 300)}`);
    const verify = await loadVerify();
    assert.equal(await verify("correct horse 7", rec(h)), true);
    assert.equal(await verify("donor password 1", rec(h)), false);
  }
});

test("password: ~/.undivided existing as a file fails with a one-line message and exit 1", async (t) => {
  const h = home(t);
  fs.writeFileSync(h.dotdir, "i am a file");
  const r = await undivided(h, ["password"], "correct horse 7\n");
  assert.equal(r.code, 1, r.out + r.err);
  assertTidyFailure(r, "correct horse 7");
  assert.equal(fs.readFileSync(h.dotdir, "utf8"), "i am a file", "left as it was");
});

test("password: auth.json that cannot be replaced fails with a one-line message, exit 1, nothing changed", async (t) => {
  const h = home(t);
  // A directory (with content, so it cannot be renamed over) where the file should go.
  fs.mkdirSync(path.join(h.file, "inner"), { recursive: true });
  const r = await undivided(h, ["password"], "correct horse 7\n");
  assert.equal(r.code, 1, r.out + r.err);
  assertTidyFailure(r, "correct horse 7");
  assert.ok(fs.statSync(h.file).isDirectory(), "left as it was");
  assert.deepEqual(fs.readdirSync(h.dotdir), ["auth.json"], "no temp file left behind");
});

test("password: a successful run leaves only auth.json in ~/.undivided", async (t) => {
  const h = home(t);
  await setPassword(h, "correct horse 7");
  await setPassword(h, "battery staple 9");
  assert.deepEqual(fs.readdirSync(h.dotdir), ["auth.json"]);
});

test("password: concurrent runs leave one complete, valid record and every failed run fails cleanly", async (t) => {
  const h = home(t);
  const pws = ["concurrent pw 1", "concurrent pw 2", "concurrent pw 3", "concurrent pw 4"];
  const rs = await Promise.all(pws.map((p) => undivided(h, ["password"], `${p}\n`)));
  for (const r of rs) {
    if (r.code !== 0) {
      assert.equal(r.code, 1);
      assertTidyFailure(r);
    }
  }
  assert.ok(rs.some((r) => r.code === 0), "at least one run succeeds");
  const verify = await loadVerify();
  const hits = [];
  for (const p of pws) hits.push(await verify(p, rec(h)));
  assert.equal(hits.filter(Boolean).length, 1, `matches: ${hits}`);
  assert.deepEqual(fs.readdirSync(h.dotdir), ["auth.json"]);
});

// ---- usage ---------------------------------------------------------------------------------------

test("password: the usage line mentions the password subcommand", async (t) => {
  const r = await undivided(home(t), ["--help"], "");
  assert.equal(r.code, 0, r.err);
  assert.match(r.out + r.err, /\bpassword\b/);
});

test("password: an unknown argument is a usage error (exit 2) and writes nothing", async (t) => {
  const h = home(t);
  for (const args of [["password", "--bogus"], ["password", "extra"]]) {
    const r = await undivided(h, args, "correct horse 7\n");
    assert.equal(r.code, 2, `${args.join(" ")}: ${r.out}${r.err}`);
    assert.ok(!fs.existsSync(h.file));
  }
});
