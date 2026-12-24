// `npm test`: runs every test/*.test.js with node's own test runner, and ends with its exit code.
//
//   npm test                                    all of them
//   npm test -- test/kit.test.js                only the files named
//   npm test -- --test-reporter=spec            options that start with -- go to `node --test`
//
// The files are listed here and not with a `*` in package.json, because on Windows the shell leaves a `*` as it is, and only from
// version 21 does node's runner read one itself.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const given = process.argv.slice(2);
const options = given.filter((a) => a.startsWith("--"));
const named = given.filter((a) => !a.startsWith("--"));
const files = named.length ? named : fs.readdirSync(path.join(ROOT, "test")).filter((f) => f.endsWith(".test.js")).sort().map((f) => path.join("test", f));

const { status, error } = spawnSync(process.execPath, ["--test", ...options, ...files], { cwd: ROOT, stdio: "inherit" });
if (error) process.stderr.write(`The tests could not be run: ${error.message}\n`);
process.exit(status ?? 1);
