// What stands in for the server when Undivided runs in a browser alone, with made-up projects and a made-up agent.
//
//   const demo = startDemoServer();
//   demo.fetch, demo.EventSource     for the page to use in place of the browser's own: only /api/ is answered, and nothing is ever sent
//   demo.knows(sessionId)            whether a session of that id was opened since the page was
//   demo.ready                       resolves once the made-up sessions are under way (a request before that waits)
//
// It is the real server, src/session/server.js, with the fake agent and the script of `undivided --demo` (src/adapter/), all as they are. What
// they need of Node is stood in for by the small modules in node/, with the files in memory. Four things are answered here instead, because
// they would not be true, or not possible, in a browser:
//   the changes in a folder      worked out from the files in memory (made-up.js), as there is no git
//   a command in the terminal    not run, and the panel says why: there is no computer behind it to run one on
//   adding a connection          refused, in words: a key has no place on a page anyone can open. The page is told so (canChange), and shows no form
//   the token of the page        the server makes a new one each time it starts, and the page has a fixed word in its place (PAGE_TOKEN)
import "./node/globals.js";
import fs from "./node/fs.js";
import os from "./node/os.js";
import { HOST, ask } from "./node/http.js";
import { madeUpProjects } from "./made-up.js";
import { startSessionServer } from "../src/session/server.js";
import { createAdapter } from "../src/adapter/fake.js";
import { demoFolders, demoLines, demoPast, demoTurn, startDemo } from "../src/adapter/demo.js";
import { createConnections } from "../src/connections.js";
import { linesPath } from "../src/session/lines.js";

/** What the page has where the real server puts its token. It opens nothing: there is nothing to open. */
export const PAGE_TOKEN = "demo";
const NO_RUN = "none";
export const NO_TERMINAL = "No command can run here: this demo is only a page in your browser. In Undivided itself, it would run in this project's folder on your computer.";
export const NO_KEYS = "Connections cannot be added in this demo. Please do not type a key here.";

const json = (status, value) => new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });

export function startDemoServer() {
  const home = os.homedir();
  const root = `${home}/projects`;
  fs.mkdirSync(root, { recursive: true });
  demoFolders(root);
  const projects = madeUpProjects(fs, root);
  const connections = createConnections({ file: `${home}/.undivided/connections.json`, env: {} });

  const opened = new Set(); // ids of sessions, closed ones too
  let service = null;
  const ready = (async () => {
    await demoLines(root, linesPath(home, true));
    const adapter = createAdapter({ connections, demo: demoTurn, past: demoPast(root), writeFiles: true }); // the files are the ones in memory
    const server = await startSessionServer({ adapter, connections, fake: true, home });
    service = server.service;
    startDemo(service, root);
    return server;
  })();

  /** The folder of a session, open or past; null when there is no such session. */
  async function folderOf(kind, id) {
    if (kind === "sessions") return service.get(id)?.cwd ?? null;
    return service.findPast(id).then((p) => p.cwd, () => null);
  }

  /** The answer to what is not the real server's to answer here, or null. */
  async function instead(method, url) {
    const [, , kind, id, act, more] = url.pathname.split("/").map(decodeURIComponent);
    if (method === "POST" && kind === "connections" && id === undefined) return json(403, { error: NO_KEYS });
    // The run is taken, and it is its output that cannot be had: so the page keeps these words under the command. It drops those of a run refused.
    if (method === "POST" && kind === "sessions" && act === "shell" && more === undefined) return json(200, { runId: NO_RUN });
    if (method === "GET" && kind === "sessions" && act === "shell" && more === NO_RUN) return json(409, { error: NO_TERMINAL });
    if (method !== "GET" || act !== "changes") return null;
    const cwd = await folderOf(kind, id);
    if (cwd === null) return null; // the real server says that there is none
    if (more === undefined) return json(200, projects.changes(cwd));
    const found = projects.diff(cwd, url.searchParams.get("path"));
    return found ? json(200, found) : json(404, { error: "that file is not in the list of changes" });
  }

  async function answer(address, { method = "GET", headers = {}, body = null, signal = null } = {}) {
    const url = new URL(address, `http://${HOST}`);
    if (url.host !== HOST || !url.pathname.startsWith("/api/")) throw new TypeError("The demo sends nothing anywhere.");
    const { token } = await ready;
    const verb = method.toUpperCase();
    const own = await instead(verb, url);
    if (own) return own;
    const sent = Object.fromEntries([...new Headers(headers)].map(([k, v]) => [k, k === "x-undivided-token" && v === PAGE_TOKEN ? token : v]));
    const res = await ask({ method: verb, path: url.pathname + url.search, headers: { origin: `http://${HOST}`, ...sent }, body, signal });
    if (url.pathname === "/api/sessions" && res.ok) for (const s of service.list()) opened.add(s.id);
    // The list of connections, also as it is after one was chosen: nothing can be added to it here.
    if (url.pathname.startsWith("/api/connections") && res.ok) return json(200, { ...(await res.json()), canChange: false });
    return res;
  }

  /** The browser's EventSource, as far as the page uses it: it reads one stream, and says `error` when that ends without being closed. */
  class DemoEventSource {
    #heard = new Map();
    #stop = new AbortController();
    constructor(address) {
      this.#read(address).catch(() => {}).then(() => {
        if (!this.#stop.signal.aborted) this.#say("error", {});
      });
    }
    addEventListener(event, fn) {
      this.#heard.set(event, [...(this.#heard.get(event) ?? []), fn]);
    }
    close() {
      this.#stop.abort();
    }
    #say(event, message) {
      for (const fn of this.#heard.get(event) ?? []) fn(message);
    }
    async #read(address) {
      const res = await answer(address, { signal: this.#stop.signal });
      if (!res.ok) return;
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let text = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        const frames = (text + decoder.decode(value, { stream: true })).split("\n\n");
        text = frames.pop();
        for (const frame of frames) {
          const field = (name) => frame.split("\n").find((l) => l.startsWith(`${name}: `))?.slice(name.length + 2);
          if (this.#stop.signal.aborted) return;
          if (field("data") !== undefined) this.#say(field("event") ?? "message", { data: field("data"), lastEventId: field("id") ?? "" });
        }
      }
    }
  }

  return { fetch: answer, EventSource: DemoEventSource, ready, knows: (id) => opened.has(id) || Boolean(service?.get(id)) };
}
