// The terminal panel's runs: one shell command at a time in a live session's folder, its output
// kept (the last 1 MiB) and streamed to whoever is reading. Not a terminal: no keyboard reaches the command (its input is closed, so
// a program that waits for keys sees the end of its input), and no terminal is attached (a program that needs one says so and exits).
// Nothing here is written to a session's transcript and Claude does not see it.
//
//   const shells = createShells({ shell?, login?, env?, killAfterMs?, keepBytes?, idleMs?, platform? });
//     shell        the program that runs the command as `<shell> -lc <command>`: a login shell, because that is what puts the person's own
//                  PATH in place (nvm, Homebrew). Default: $SHELL, else /bin/sh with `-c` (no login file to read).
//     login        false to run `<shell> -c` instead of `-lc` (for a test that must not read the person's profile)
//     env          the environment of the command. Default: this process's. Always less every credential and address of Claude Code's
//                  (plainEnv of src/connections.js): a login or a key is not for a command to read.
//     variables    says which other variables hold the key of a saved connection (names); they are left out too.
//     keyStream    makes what takes the saved keys out of a run's output before it is kept or handed on (createKeyStream of
//                  src/connections.js; a command can print the file they are in). Output comes in pieces and a key can be cut anywhere, so an end
//                  that could be the start of one is held back until more comes; a few letters that say nothing are let go after HELD_MS.
//     killAfterMs  how long a stop waits after SIGTERM before SIGKILL (default 3000).
//     keepBytes    how much output a run keeps for a reader that comes later (default 1 MiB), in blocks of at least 4 KiB (so many tiny
//                  writes are few objects; the oldest block goes first, so a little less than keepBytes may be kept).
//     idleMs       how long, once the shell has exited, its output may be silent before the run is called over although something it
//                  left running still holds the output open (default 1000). Output that is still coming is waited for.
//   shells.start(sessionId, cwd, command)  -> { runId }    throws ShellRefused { status, message }: 400 for a command that is not a string, is
//                                          empty, is over 8 KiB (MAX_COMMAND_BYTES) or has a NUL, 409 while this session's run is not over,
//                                          409 when the folder is not there, 409 on Windows: there is no shell here to ask yet.
//   shells.current(sessionId)              -> { runId, command, running } | null     the session's latest run (kept until the next one)
//   shells.subscribe(sessionId, runId, { onOut(kind, text), onExit(exit) }) -> { unsubscribe } | null
//                                          calls back at once with what is kept (as `out` / `err` chunks, then the exit if the run is over),
//                                          then with what comes. null for a run that is not this session's latest.
//   shells.stop(sessionId, runId)          -> boolean     SIGTERM to the run's process group, SIGKILL after killAfterMs. false: no such run.
//   shells.end(sessionId)                  -> void        the session is gone: its run is killed now and forgotten, and so is whatever its
//                                          earlier runs left running
//   shells.closeAll()                      -> Promise     every run is ended (SIGTERM, then SIGKILL after killAfterMs), and awaited; whatever
//                                          earlier runs left running is killed
//   shells.stats(sessionId)                -> { running, keptBytes, droppedBytes, blocks } | null    what the run holds in memory (for tests)
//
// A run is its own process group (`detached`), so a stop reaches what the shell started too (a `sleep` in the background, a test runner's
// workers). It is over when the shell has exited and its output has been read to the end. Something the shell left running that still
// holds the output open is not waited for beyond `idleMs` of silence; the run is then over and that process is left running, but its
// group is remembered (at most MAX_GROUPS a session, and only while the group is alive) and killed by `end`, `closeAll` and, as a last
// resort, by a synchronous handler on the process's own "exit" (SIGKILL needs no waiting), which is there from the first run until
// `closeAll`. A run that is stopped ends with a SIGKILL to the whole group, so nothing that ignored SIGTERM outlives it.
// The exit is { code, signal, truncated }: `truncated` says output older than what is kept was dropped.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { StringDecoder } from "node:string_decoder";
import fs from "node:fs";
import { plainEnv } from "../connections.js";

export const MAX_COMMAND_BYTES = 8 * 1024;
const KEEP_BYTES = 1024 * 1024;
const KILL_AFTER_MS = 3000;
const IDLE_MS = 1000;
const HELD_MS = 150;
const BLOCK_BYTES = 4096; // kept output grows a block to this much before it starts another
const MAX_GROUPS = 16; // process groups remembered for a session after their run is over
const CHUNK_BYTES = 64 * 1024; // one `out` or `err` event is at most this much

export class ShellRefused extends Error {
  constructor(status, message) {
    super(message);
    this.name = "ShellRefused";
    this.status = status;
  }
}

/** Checks a command as the route does: the reason in words, or null when it may run. */
export function checkShellCommand(command) {
  if (typeof command !== "string") return "command must be text";
  if (!command.trim()) return "Type a command first.";
  if (command.includes("\0")) return "A command cannot contain a NUL character.";
  if (Buffer.byteLength(command) > MAX_COMMAND_BYTES) return `A command can be at most ${MAX_COMMAND_BYTES} bytes.`;
  return null;
}

export function createShells({ shell = process.env.SHELL, login = true, env = process.env, variables = () => [], keyStream = null, killAfterMs = KILL_AFTER_MS, keepBytes = KEEP_BYTES, idleMs = IDLE_MS, platform = process.platform } = {}) {
  /** sessionId -> the latest run of that session */
  const runs = new Map();
  const live = new Set(); // runs not over, so closeAll reaches them even when their session has gone
  /** sessionId -> process group ids of earlier runs that left something running (oldest first) */
  const groups = new Map();
  const killGroup = (pgid, signal) => {
    try { process.kill(-pgid, signal); } catch { /* gone */ }
  };
  const groupAlive = (pgid) => {
    try { process.kill(-pgid, 0); return true; } catch (e) { return e?.code === "EPERM"; }
  };
  /** The last resort when the process exits with runs about: synchronous, SIGKILL, no waiting. */
  const onProcessExit = () => {
    for (const run of live) if (run.child?.pid) killGroup(run.child.pid, "SIGKILL");
    for (const set of groups.values()) for (const pgid of set) killGroup(pgid, "SIGKILL");
  };
  let armed = false;
  const arm = () => {
    if (armed) return;
    armed = true;
    process.on("exit", onProcessExit);
  };
  const disarm = () => {
    if (!armed) return;
    armed = false;
    process.off("exit", onProcessExit);
  };
  function forget(sessionId) {
    for (const pgid of groups.get(sessionId) ?? []) killGroup(pgid, "SIGKILL");
    groups.delete(sessionId);
  }
  function remember(run) {
    const set = groups.get(run.sessionId) ?? new Set();
    set.add(run.child.pid);
    while (set.size > MAX_GROUPS) {
      const oldest = set.values().next().value;
      set.delete(oldest);
      killGroup(oldest, "SIGKILL");
    }
    groups.set(run.sessionId, set);
  }

  const childEnv = () => plainEnv(env, variables());
  // $SHELL as a login shell (an absolute path); with none, /bin/sh without a login file to read.
  const file = typeof shell === "string" && shell.startsWith("/") ? shell : "/bin/sh";
  const flags = file === shell && login ? "-lc" : "-c";

  function signalGroup(run, signal) {
    if (!run.child?.pid) return;
    try {
      process.kill(-run.child.pid, signal); // the group: the shell and what it started
    } catch {
      try { run.child.kill(signal); } catch { /* already gone */ }
    }
  }

  function finish(run, code, signal) {
    if (run.over) return;
    run.over = true;
    clearTimeout(run.idleTimer);
    clearTimeout(run.killTimer);
    live.delete(run);
    run.exit = { code: code ?? null, signal: signal ?? null, truncated: run.droppedBytes > 0 };
    // A run that was stopped leaves nothing behind: what ignored SIGTERM is killed now. Otherwise whatever is still alive in its group
    // was left running by the command; it is remembered so that the end of its session or of Undivided ends it.
    if (run.stopping) killGroup(run.child.pid, "SIGKILL");
    else if (run.child?.pid && groupAlive(run.child.pid)) remember(run);
    for (const d of run.decoders) {
      clearTimeout(d.timer);
      const rest = d.decoder.end();
      if (!d.keys) push(run, d.kind, rest);
      else push(run, d.kind, d.keys.push(rest) + d.keys.end());
    }
    run.child?.stdout?.destroy();
    run.child?.stderr?.destroy();
    for (const sub of [...run.subs]) sub.onExit?.(run.exit);
    run.subs.clear();
    for (const fn of run.waiters.splice(0)) fn();
  }

  /** The shell has exited: the run is over when its output has ended, or when nothing has come for `idleMs`. */
  function waitForTail(run) {
    clearTimeout(run.idleTimer);
    if (run.over || run.stopping) return; // a stopped run is ended by its pipes closing or by the kill
    run.idleTimer = setTimeout(() => finish(run, run.exited[0], run.exited[1]), idleMs);
    run.idleTimer.unref?.();
  }

  /** Keeps a piece of output (the last `keepBytes` of it, in blocks) and hands it to every reader. */
  function push(run, kind, text) {
    if (!text) return;
    for (let at = 0; at < text.length; ) {
      // At most CHUNK_BYTES a piece; a piece is cut on a character, never inside one.
      let end = Math.min(text.length, at + CHUNK_BYTES / 3);
      if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1])) end--;
      const piece = text.slice(at, end);
      at = end;
      const bytes = Buffer.byteLength(piece);
      const last = run.blocks.length > run.head ? run.blocks[run.blocks.length - 1] : null;
      if (last && last.kind === kind && last.bytes < BLOCK_BYTES) {
        last.text += piece;
        last.bytes += bytes;
      } else run.blocks.push({ kind, text: piece, bytes });
      run.keptBytes += bytes;
      while (run.keptBytes > keepBytes && run.blocks.length - run.head > 1) {
        const old = run.blocks[run.head++];
        run.keptBytes -= old.bytes;
        run.droppedBytes += old.bytes;
      }
      if (run.head >= 256 && run.head * 2 > run.blocks.length) {
        run.blocks = run.blocks.slice(run.head);
        run.head = 0;
      }
      for (const sub of [...run.subs]) sub.onOut(kind, piece);
    }
  }

  function start(sessionId, cwd, command) {
    const problem = checkShellCommand(command);
    if (problem) throw new ShellRefused(400, problem);
    if (platform === "win32") throw new ShellRefused(409, "The terminal panel does not work on Windows yet. Use a terminal of your own in this folder.");
    const before = runs.get(sessionId);
    if (before && !before.over) throw new ShellRefused(409, "A command is already running in this session. Stop it first: the terminal runs one at a time.");
    let isDir = false;
    try { isDir = typeof cwd === "string" && fs.statSync(cwd).isDirectory(); } catch { /* not there */ }
    if (!isDir) throw new ShellRefused(409, "This session's folder is not there any more, so there is nowhere to run a command.");

    for (const pgid of groups.get(sessionId) ?? []) if (!groupAlive(pgid)) groups.get(sessionId).delete(pgid);
    const run = { sessionId, runId: randomBytes(12).toString("base64url"), command, child: null, over: false, exit: null, exited: null, blocks: [], head: 0, keptBytes: 0, droppedBytes: 0, subs: new Set(), waiters: [], decoders: [], idleTimer: null, killTimer: null, stopping: false };
    let child;
    try {
      child = spawn(file, [flags, command], { cwd, env: childEnv(), stdio: ["ignore", "pipe", "pipe"], detached: true });
    } catch (e) {
      throw new ShellRefused(409, `Undivided could not start the command: ${e?.message ?? e}`);
    }
    run.child = child;
    runs.set(sessionId, run);
    live.add(run);
    arm();
    for (const [kind, stream] of [["out", child.stdout], ["err", child.stderr]]) {
      const decoder = new StringDecoder("utf8");
      const d = { kind, decoder, keys: keyStream?.() ?? null, timer: null };
      run.decoders.push(d);
      stream.on("data", (buf) => {
        const text = decoder.write(buf);
        push(run, kind, d.keys ? d.keys.push(text) : text);
        clearTimeout(d.timer);
        if (d.keys) {
          d.timer = setTimeout(() => run.over || push(run, kind, d.keys.settle()), HELD_MS);
          d.timer.unref?.();
        }
        if (run.exited) waitForTail(run); // output is still coming: not silent yet
      });
      stream.on("error", () => {});
    }
    child.on("error", (e) => {
      // The shell itself could not be started (a SHELL that is not there): say so as the command's own error, and end the run.
      push(run, "err", `Undivided could not start ${file}: ${e?.message ?? e}\n`);
      finish(run, 127, null);
    });
    child.on("exit", (code, signal) => {
      run.exited = [code, signal];
      waitForTail(run);
    });
    child.on("close", (code, signal) => finish(run, code, signal));
    return { runId: run.runId };
  }

  const find = (sessionId, runId) => {
    const run = runs.get(sessionId);
    return run && run.runId === runId ? run : null;
  };

  function stopRun(run) {
    if (run.over) return;
    if (run.stopping) return;
    run.stopping = true;
    signalGroup(run, "SIGTERM");
    run.killTimer = setTimeout(() => {
      signalGroup(run, "SIGKILL");
      // Whatever the signal reached, the run is over once the kill has had a moment to act.
      const late = setTimeout(() => finish(run, ...(run.exited ?? [null, "SIGKILL"])), 1000);
      late.unref?.();
    }, killAfterMs);
    run.killTimer.unref?.();
  }

  return {
    start,
    current(sessionId) {
      const run = runs.get(sessionId);
      return run ? { runId: run.runId, command: run.command, running: !run.over } : null;
    },
    subscribe(sessionId, runId, handlers) {
      const run = find(sessionId, runId);
      if (!run) return null;
      const sub = { onOut: handlers.onOut, onExit: handlers.onExit };
      for (const c of run.blocks.slice(run.head)) sub.onOut(c.kind, c.text);
      if (run.over) {
        sub.onExit?.(run.exit);
        return { unsubscribe() {} };
      }
      run.subs.add(sub);
      return { unsubscribe: () => run.subs.delete(sub) };
    },
    stop(sessionId, runId) {
      const run = find(sessionId, runId);
      if (!run) return false;
      stopRun(run);
      return true;
    },
    end(sessionId) {
      const run = runs.get(sessionId);
      if (run && !run.over) {
        run.stopping = true;
        killGroup(run.child.pid, "SIGKILL");
        finish(run, null, "SIGKILL");
      }
      runs.delete(sessionId);
      forget(sessionId);
    },
    async closeAll() {
      const open = [...live];
      for (const run of open) stopRun(run);
      await Promise.all(open.map((run) => (run.over ? null : new Promise((resolve) => run.waiters.push(resolve)))));
      for (const sessionId of [...groups.keys()]) forget(sessionId);
      disarm();
    },
    stats(sessionId) {
      const run = runs.get(sessionId);
      return run ? { running: !run.over, keptBytes: run.keptBytes, droppedBytes: run.droppedBytes, blocks: run.blocks.length - run.head } : null;
    },
  };
}
