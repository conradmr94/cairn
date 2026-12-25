// node:http for a browser: a server that listens to this page alone. src/session/server.js makes it as it would in Node, and ask() below
// hands it a request and gives back what it answered, as the browser's own Response. Nothing leaves the page.

let current = null; // the function the server was made with
const LISTENING = 4378;

export default {
  createServer(handler) {
    return {
      once: () => {},
      off: () => {},
      on: () => {},
      address: () => ({ port: LISTENING }),
      listen(port, host, ready) {
        current = handler;
        setTimeout(ready, 0);
      },
      close(done) {
        current = null;
        setTimeout(done, 0);
      },
    };
  },
};

/** What the server of this page has to be called by, or it refuses the request. */
export const HOST = `127.0.0.1:${LISTENING}`;

const emitter = () => {
  const heard = new Map(); // event -> functions
  const on = (event, fn) => void heard.set(event, [...(heard.get(event) ?? []), fn]);
  return { on, once: on, off: () => {}, say: (event, ...args) => (heard.get(event) ?? []).forEach((fn) => fn(...args)), has: (event) => heard.has(event) };
};

/**
 * One request. `path` is what stands after the address, with its query; `headers` have small letters.
 * @param {{ method?: string, path: string, headers?: Record<string, string>, body?: string | null, signal?: AbortSignal | null }} request
 * @returns {Promise<Response>}
 */
export function ask({ method = "GET", path, headers = {}, body = null, signal = null }) {
  return new Promise((resolve, reject) => {
    if (!current) return reject(new TypeError("the demo's server is not running"));
    if (signal?.aborted) return reject(signal.reason);
    const encoder = new TextEncoder();
    const heard = emitter();
    const gone = emitter();
    let out = null;
    let over = false;
    let begun = false;
    const kept = {};
    const finish = () => {
      if (over) return;
      over = true;
      queueMicrotask(() => {
        heard.say("close");
        gone.say("close");
      });
    };
    const answer = new ReadableStream({
      start(controller) {
        out = controller;
      },
      cancel: finish, // the page stopped reading
    });
    signal?.addEventListener("abort", () => {
      if (over) return;
      out.error(signal.reason);
      finish();
    }, { once: true });

    const send = (chunk) => {
      if (!over && chunk !== undefined && chunk !== "") out.enqueue(typeof chunk === "string" ? encoder.encode(chunk) : new Uint8Array(chunk));
    };
    const res = {
      on: gone.on,
      once: gone.once,
      writableLength: 0,
      get headersSent() {
        return begun;
      },
      get writableEnded() {
        return over;
      },
      get destroyed() {
        return over;
      },
      setHeader(name, value) {
        kept[name] = value;
      },
      writeHead(status, more = {}) {
        begun = true;
        resolve(new Response(answer, { status, headers: { ...kept, ...more } }));
      },
      write: send,
      end(chunk) {
        if (over) return;
        send(chunk);
        out.close();
        finish();
      },
      destroy() {
        if (over) return;
        out.error(new TypeError("the connection was closed"));
        finish();
      },
    };
    const req = {
      method,
      url: path,
      headers: { host: HOST, ...headers },
      socket: { remoteAddress: "127.0.0.1" },
      on(event, fn) {
        heard.on(event, fn);
        // The body comes once someone waits for its end.
        if (event === "end") queueMicrotask(() => {
          if (body !== null) heard.say("data", Buffer.from(body));
          heard.say("end");
        });
      },
      once: (event, fn) => heard.once(event, fn),
      resume: () => {},
    };
    current(req, res);
  });
}
