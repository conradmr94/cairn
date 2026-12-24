// When tools/smoke.js may run as the hidden `--holder <folder>` second process of its `watch` step.
//   holderRefusal({ dir, env, tmp, stdin }) -> string | null    a reason in words, or null when it may run
// It runs only for the smoke script's own scratch folder (an `undivided-smoke-*` folder directly in the OS temp folder), only when the parent
// set UNDIVIDED_SMOKE_HOLDER=1, and only when stdin is a pipe or socket from a parent (not a terminal, a file, or /dev/null): the holder is
// told to go on, and to stop, over stdin, so a person typing `--holder` at a terminal is not one.
import path from "node:path";

export function holderRefusal({ dir, env = {}, tmp, stdin }) {
  if (env.UNDIVIDED_SMOKE_HOLDER !== "1") return "the holder is started by the smoke script itself";
  if (typeof dir !== "string" || !dir || typeof tmp !== "string" || !tmp) return "the holder needs the scratch folder";
  if (path.dirname(dir) !== tmp || !path.basename(dir).startsWith("undivided-smoke-")) return "the holder runs only for the smoke script's own scratch folder";
  if (!stdin || stdin.isTTY || !(stdin.isFIFO?.() || stdin.isSocket?.())) return "the holder takes its orders from a parent process over a pipe, not from a terminal or a file";
  return null;
}
