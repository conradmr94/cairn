// The files panel. Reading only: list a session's folder one level at a time and read a file in it.
//   T1 a folder is listed one level at a time           T2 nothing outside the session folder is listed or read
//   T3 a file is read as text, refused as binary, or served as an image
//   T4 the file routes are guarded like every other route
//   T5 the files part opens a folder and shows a file (the kit's part, on the page stand-in; never HTML)
//
// Rig: the fake adapter, a server over it, and a folder of the test's own (in the OS temp folder, removed after) that is the
// folder of one live session and of one past session, so every route is asked on both /api/sessions/:id and /api/past/:id.
// Nothing here starts the SDK or a real Claude Code, and nothing reads ~/.claude.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { pathToFileURL, fileURLToPath } from "node:url";
import { createAdapter as createFake } from "../src/adapter/fake.js";
import { startSessionServer } from "../src/session/server.js";
import { loadPage } from "./fake-dom.js";
import { tempRoot } from "./helpers.js";

const PAST = "f1000000-0000-4000-8000-000000000001";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// ---- small helpers ------------------------------------------------------------------------------------------

function call(port, method, urlPath, { headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, method, path: urlPath, headers }, (res) => {
      const chunks = [];
      res.on("data", (d) => chunks.push(d));
      res.on("end", () => {
        const bytes = Buffer.concat(chunks);
        let json = null;
        try { json = JSON.parse(bytes.toString("utf8")); } catch { /* not JSON */ }
        resolve({ status: res.statusCode, headers: res.headers, bytes, body: bytes.toString("utf8"), json });
      });
    });
    req.on("error", reject);
    req.end();
  });
}

const git = (dir, ...args) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { stdio: "pipe", encoding: "utf8" });
const put = (dir, rel, data = "x\n") => {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), data);
};
const enc = encodeURIComponent;

/** A server whose live session and whose past session both have `cwd` as their folder. */
async function rigIn(t, cwd) {
  const past = [{ sessionId: PAST, cwd, title: "In the folder", updatedAt: "2026-12-01T00:00:00.000Z", startedIn: "terminal", events: [{ sessionId: PAST, agentId: null, parentAgentId: null, ts: "2026-12-01T00:00:00.000Z", kind: "prompt", text: "hi", promptId: "p1" }] }];
  const srv = await startSessionServer({ adapter: createFake({ delayMs: 1, past }), port: 0, host: "127.0.0.1" });
  t.after(() => srv.close());
  const origin = `http://127.0.0.1:${srv.port}`;
  const page = await call(srv.port, "GET", "/");
  const token = /<meta name="undivided-token" content="([^"]+)">/.exec(page.body)?.[1];
  assert.ok(token, "the served page carries the token");
  const auth = { "X-Undivided-Token": token, Origin: origin };
  const made = await new Promise((resolve, reject) => {
    const data = JSON.stringify({ cwd });
    const req = http.request({ host: "127.0.0.1", port: srv.port, method: "POST", path: "/api/sessions", headers: { ...auth, "Content-Type": "application/json", "Content-Length": Buffer.byteLength(data) } }, (res) => {
      let s = "";
      res.on("data", (d) => (s += d));
      res.on("end", () => resolve({ status: res.statusCode, json: JSON.parse(s) }));
    });
    req.on("error", reject);
    req.end(data);
  });
  assert.equal(made.status, 200, JSON.stringify(made.json));
  const live = made.json.id;
  return {
    srv,
    port: srv.port,
    origin,
    auth,
    live,
    get: (p, headers = auth) => call(srv.port, "GET", p, { headers }),
    /** The route bases of the two kinds of session. */
    bases: [`/api/sessions/${live}`, `/api/past/${PAST}`],
  };
}

/** A real, tiny PNG (1x1), and the first bytes of the other kinds an image can be. */
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

// ---- T1 -----------------------------------------------------------------------------------------------------

test("a folder is listed one level at a time", async (t) => {
  await t.test("a git work tree: folders first, then names, no .git, what git ignores marked", async (t) => {
    const dir = fs.realpathSync(tempRoot(t));
    git(dir, "init", "-q", "-b", "main");
    put(dir, ".gitignore", "*.log\nbuild/\n");
    put(dir, "zeta.txt", "12345");
    put(dir, "alpha.txt", "");
    put(dir, ".env.example", "A=1\n");
    put(dir, "ignored.log", "noise\n");
    put(dir, "build/out.js", "x\n");
    put(dir, "src/b.js", "bb\n");
    put(dir, "src/a.js", "a\n");
    put(dir, "src/deep/c.js", "c\n");
    put(dir, "src/skip.log", "s\n");
    put(dir, "docs/readme.md", "# hi\n");
    git(dir, "add", ".gitignore", "alpha.txt");
    git(dir, "commit", "-q", "-m", "x");
    const rig = await rigIn(t, dir);
    for (const base of rig.bases) {
      const root = await rig.get(`${base}/tree?path=`);
      assert.equal(root.status, 200, `${base}: ${root.body}`);
      assert.equal(root.json.path, "");
      assert.equal(root.json.truncated, false);
      assert.deepEqual(root.json.entries, [
        { name: "build", kind: "dir", ignored: true },
        { name: "docs", kind: "dir" },
        { name: "src", kind: "dir" },
        { name: ".env.example", kind: "file", size: 4 },
        { name: ".gitignore", kind: "file", size: 13 },
        { name: "alpha.txt", kind: "file", size: 0 },
        { name: "ignored.log", kind: "file", size: 6, ignored: true },
        { name: "zeta.txt", kind: "file", size: 5 },
      ], `${base}: exactly the folder's own entries, folders first, no .git, the ignored ones marked`);

      const none = await rig.get(`${base}/tree`);
      assert.deepEqual(none.json.entries, root.json.entries, "no path is the folder itself");

      const sub = await rig.get(`${base}/tree?path=src`);
      assert.equal(sub.status, 200, sub.body);
      assert.equal(sub.json.path, "src");
      assert.deepEqual(sub.json.entries, [
        { name: "deep", kind: "dir" },
        { name: "a.js", kind: "file", size: 2 },
        { name: "b.js", kind: "file", size: 3 },
        { name: "skip.log", kind: "file", size: 2, ignored: true },
      ], `${base}: one level, not the whole tree`);

      const deeper = await rig.get(`${base}/tree?path=${enc("src/deep/")}`);
      assert.deepEqual(deeper.json.entries, [{ name: "c.js", kind: "file", size: 2 }], "a trailing slash is the same folder");
      assert.equal(deeper.json.path, "src/deep");

      const inIgnored = await rig.get(`${base}/tree?path=build`);
      assert.deepEqual(inIgnored.json.entries, [{ name: "out.js", kind: "file", size: 2, ignored: true }], "inside an ignored folder everything is ignored");
    }
  });

  await t.test("a folder that is not a git work tree follows its own .gitignore, and .git is never listed", async (t) => {
    const dir = fs.realpathSync(tempRoot(t));
    put(dir, ".gitignore", "secret.txt\n");
    put(dir, "secret.txt", "s");
    put(dir, "open.txt", "o");
    put(dir, ".git/config", "[core]\n"); // a .git that is not a repository still is not listed
    const rig = await rigIn(t, dir);
    for (const base of rig.bases) {
      const r = await rig.get(`${base}/tree?path=`);
      assert.equal(r.status, 200, r.body);
      assert.deepEqual(r.json.entries.map((e) => e.name), [".gitignore", "open.txt", "secret.txt"]);
      assert.equal(r.json.entries.find((e) => e.name === "secret.txt").ignored, true);
      assert.ok(!("ignored" in r.json.entries.find((e) => e.name === "open.txt")));
    }
  });

  await t.test("a long folder is cut at 500 entries and says so; a folder that is gone or a file is not a folder", async (t) => {
    const dir = fs.realpathSync(tempRoot(t));
    for (let i = 0; i < 520; i++) put(dir, `many/f${String(i).padStart(3, "0")}.txt`, "");
    put(dir, "plain.txt", "p");
    const rig = await rigIn(t, dir);
    for (const base of rig.bases) {
      const r = await rig.get(`${base}/tree?path=many`);
      assert.equal(r.json.entries.length, 500);
      assert.equal(r.json.truncated, true);
      assert.equal(r.json.entries[0].name, "f000.txt");
      assert.equal((await rig.get(`${base}/tree?path=nothing-here`)).status, 404);
      const file = await rig.get(`${base}/tree?path=plain.txt`);
      assert.equal(file.status, 400, "a file is not a folder");
    }
    fs.rmSync(dir, { recursive: true, force: true });
    assert.equal((await rig.get(`${rig.bases[0]}/tree`)).status, 404, "the session's folder is gone");
  });
});

// ---- T2 -----------------------------------------------------------------------------------------------------

test("nothing outside the session folder is listed or read", async (t) => {
  const outer = fs.realpathSync(tempRoot(t));
  const dir = path.join(outer, "work");
  put(dir, "inside.txt", "inside\n");
  put(dir, "sub/deep.txt", "deep\n");
  put(outer, "secret.txt", "TOP-SECRET\n");
  put(outer, "elsewhere/also-secret.txt", "ALSO-SECRET\n");
  fs.symlinkSync(path.join(outer, "secret.txt"), path.join(dir, "link-file"));
  fs.symlinkSync(path.join(outer, "elsewhere"), path.join(dir, "link-dir"));
  fs.symlinkSync("../../secret.txt", path.join(dir, "sub", "link-up"));
  fs.symlinkSync(path.join(dir, "inside.txt"), path.join(dir, "link-in")); // a link that stays inside is fine
  fs.symlinkSync(path.join(dir, "nowhere"), path.join(dir, "link-broken"));
  git(dir, "init", "-q", "-b", "main");
  put(dir, ".git/hooks/secret-hook", "HOOK\n");
  fs.symlinkSync(path.join(dir, ".git"), path.join(dir, "link-git"));
  const rig = await rigIn(t, dir);

  for (const base of rig.bases) {
    const tree = (p) => rig.get(`${base}/tree?path=${enc(p)}`);
    const file = (p, raw = "") => rig.get(`${base}/file?path=${enc(p)}${raw}`);
    const refused = (r, what) => {
      assert.ok(r.status === 400 || r.status === 404, `${what}: ${r.status} ${r.body.slice(0, 80)}`);
      assert.doesNotMatch(r.body, /SECRET|HOOK/, `${what}: nothing of what is outside came back`);
    };

    // The listing leaves out what leads out, and what leads nowhere.
    const root = await tree("");
    assert.deepEqual(root.json.entries.map((e) => e.name), ["sub", "inside.txt", "link-in"], `${base}: a link out, a broken link and .git are not listed`);
    assert.deepEqual((await tree("sub")).json.entries.map((e) => e.name), ["deep.txt"]);

    // Paths that are not plain paths inside the folder.
    for (const p of ["..", "../", "sub/../..", "../work/inside.txt", "sub/../../secret.txt", outer, path.join(outer, "secret.txt"), "/etc/passwd", "\\etc\\passwd", "C:\\x", "a\0b", "sub/..\\..\\secret.txt"]) {
      refused(await tree(p), `tree ${JSON.stringify(p)}`);
      refused(await file(p), `file ${JSON.stringify(p)}`);
    }
    // Links that point out of the folder.
    refused(await file("link-file"), "a file link out");
    refused(await file("link-file", "&raw=1"), "a file link out, raw");
    refused(await tree("link-dir"), "a folder link out");
    refused(await file("link-dir/also-secret.txt"), "a file through a folder link out");
    refused(await file("sub/link-up"), "a link up and out");
    refused(await file("link-broken"), "a link to nowhere");
    // .git is never listed and never read, however it is reached.
    refused(await tree(".git"), "tree .git");
    refused(await tree(".git/hooks"), "tree .git/hooks");
    refused(await file(".git/config"), "file .git/config");
    refused(await file(".git/hooks/secret-hook"), "file inside .git");
    refused(await tree("link-git"), "a link to .git");
    refused(await file("link-git/hooks/secret-hook"), "a file through a link to .git");
    // The path of the file asked for is the one the folder has: a link that stays inside reads what it points to.
    const through = await file("link-in");
    assert.equal(through.status, 200, through.body);
    assert.equal(through.json.text, "inside\n");
    // And no path, and a folder, are not files.
    assert.equal((await rig.get(`${base}/file`)).status, 400);
    assert.equal((await file("")).status, 400);
    assert.equal((await file("sub")).status, 400, "a folder is not a file");
  }
});

// ---- T3 -----------------------------------------------------------------------------------------------------

test("a file is read as text, refused as binary, or served as an image", async (t) => {
  const dir = fs.realpathSync(tempRoot(t));
  const big = "line of text\n".repeat(60_000); // 780000 bytes, over 512 KiB
  put(dir, "big.txt", big);
  put(dir, "small.txt", "héllo\nworld\n");
  put(dir, "tab.dat", Buffer.from([0x89, 0x00, 0x01, 0x02, 0x00, 0xff, 0xfe]));
  put(dir, "latin1.txt", Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a])); // not UTF-8: not text
  put(dir, "empty.txt", "");
  put(dir, "pic.png", PNG);
  put(dir, "pic-without-extension", PNG);
  put(dir, "disguised.png", "this is text, not a PNG\n");
  put(dir, "evil.svg", '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
  put(dir, "pic.gif", Buffer.concat([Buffer.from("GIF89a"), Buffer.alloc(20, 1)]));
  put(dir, "pic.jpg", Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(20, 1)]));
  put(dir, "pic.webp", Buffer.concat([Buffer.from("RIFF"), Buffer.from([0x1a, 0, 0, 0]), Buffer.from("WEBPVP8 "), Buffer.alloc(20, 1)]));
  put(dir, "huge.png", Buffer.concat([PNG.subarray(0, 8), Buffer.alloc(10 * 1024 * 1024 + 1, 1)]));
  const rig = await rigIn(t, dir);
  for (const base of rig.bases) {
    const read = async (p) => {
      const r = await rig.get(`${base}/file?path=${enc(p)}`);
      assert.equal(r.status, 200, `${base} ${p}: ${r.body.slice(0, 100)}`);
      return r.json;
    };

    const cut = await read("big.txt");
    assert.equal(cut.truncated, true, "over 512 KiB is cut");
    assert.equal(cut.size, big.length);
    assert.ok(cut.text.length > 0 && Buffer.byteLength(cut.text) <= 512 * 1024, "at most 512 KiB of text");
    assert.ok(big.startsWith(cut.text), "and it is the start of the file");

    assert.deepEqual(await read("small.txt"), { path: "small.txt", size: 13, text: "héllo\nworld\n", truncated: false });
    assert.deepEqual(await read("empty.txt"), { path: "empty.txt", size: 0, text: "", truncated: false });

    const bin = await read("tab.dat");
    assert.deepEqual(bin, { path: "tab.dat", size: 7, binary: true }, "binary: no bytes, no text");
    assert.deepEqual(await read("latin1.txt"), { path: "latin1.txt", size: 5, binary: true }, "bytes that are not UTF-8 are not shown as text");

    const png = await read("pic.png");
    assert.deepEqual(png, { path: "pic.png", size: PNG.length, image: true });
    const raw = await rig.get(`${base}/file?path=pic.png&raw=1`);
    assert.equal(raw.status, 200);
    assert.deepEqual(raw.bytes, PNG, "the same bytes");
    assert.equal(raw.headers["content-type"], "image/png");
    assert.equal(raw.headers["x-content-type-options"], "nosniff");
    assert.equal(raw.headers["content-security-policy"], "sandbox");
    assert.equal(raw.headers["cross-origin-resource-policy"], "same-origin");

    assert.equal((await read("pic-without-extension")).image, true, "an image is known by its first bytes, not its name");
    assert.equal((await rig.get(`${base}/file?path=pic-without-extension&raw=1`)).headers["content-type"], "image/png");
    assert.equal((await read("pic.gif")).image, true);
    assert.equal((await rig.get(`${base}/file?path=pic.gif&raw=1`)).headers["content-type"], "image/gif");
    assert.equal((await read("pic.jpg")).image, true);
    assert.equal((await rig.get(`${base}/file?path=pic.jpg&raw=1`)).headers["content-type"], "image/jpeg");
    assert.equal((await read("pic.webp")).image, true);
    assert.equal((await rig.get(`${base}/file?path=pic.webp&raw=1`)).headers["content-type"], "image/webp");

    const disguised = await read("disguised.png");
    assert.equal(disguised.text, "this is text, not a PNG\n", "a name that says image does not make it one");
    assert.ok(!disguised.image);
    assert.equal((await rig.get(`${base}/file?path=disguised.png&raw=1`)).status, 415);

    const svg = await read("evil.svg");
    assert.match(svg.text, /<script>alert\(1\)<\/script>/, "an SVG is text, shown as text");
    assert.ok(!svg.image);
    const svgRaw = await rig.get(`${base}/file?path=evil.svg&raw=1`);
    assert.equal(svgRaw.status, 415, "and never served raw");
    assert.doesNotMatch(svgRaw.body, /<script>/);
    assert.equal((await rig.get(`${base}/file?path=small.txt&raw=1`)).status, 415, "raw is for images only");
    assert.equal((await rig.get(`${base}/file?path=tab.dat&raw=1`)).status, 415);

    const huge = await read("huge.png");
    assert.deepEqual(huge, { path: "huge.png", size: 8 + 10 * 1024 * 1024 + 1, binary: true }, "an image over 10 MiB is not offered");
    assert.ok([413, 415].includes((await rig.get(`${base}/file?path=huge.png&raw=1`)).status), "and not served");
  }
});

// ---- T4 -----------------------------------------------------------------------------------------------------

test("the file routes are guarded like every other route", async (t) => {
  const dir = fs.realpathSync(tempRoot(t));
  put(dir, "a.txt", "a\n");
  put(dir, "p.png", PNG);
  const rig = await rigIn(t, dir);
  const urls = [];
  for (const base of rig.bases) urls.push(`${base}/tree?path=`, `${base}/tree?path=.`, `${base}/file?path=a.txt`, `${base}/file?path=p.png&raw=1`);
  for (const url of urls) {
    const good = await rig.get(url);
    assert.equal(good.status, 200, `${url} works with the token`);
    const without = await rig.get(url, { Origin: rig.origin });
    assert.equal(without.status, 403, `${url} without the token`);
    assert.doesNotMatch(without.body, /a\.txt|PNG/, "and says nothing of the folder");
    assert.equal((await rig.get(url, { "X-Undivided-Token": "wrong", Origin: rig.origin })).status, 403, `${url} with a wrong token`);
    assert.equal((await rig.get(url, { ...rig.auth, Origin: "http://evil.example" })).status, 403, `${url} from a foreign origin`);
    assert.equal((await rig.get(url, { ...rig.auth, Host: "evil.example" })).status, 403, `${url} under a foreign host`);
    assert.equal((await rig.get(url, { ...rig.auth, Host: `evil.example:${rig.port}` })).status, 403, `${url} under a rebound host`);
    assert.equal((await rig.get(url, { ...rig.auth, "Sec-Fetch-Site": "cross-site" })).status, 403, `${url} from another site`);
  }
  // Nothing is looked up before the token is: an unknown session is 403 without it, 404 with it.
  assert.equal((await rig.get("/api/sessions/nope/tree", { Origin: rig.origin })).status, 403);
  assert.equal((await rig.get("/api/sessions/nope/tree")).status, 404);
  assert.equal((await rig.get("/api/sessions/nope/file?path=a.txt")).status, 404);
  assert.equal((await rig.get(`/api/past/${randomUUID()}/tree`)).status, 404);
  assert.equal((await rig.get(`/api/past/${randomUUID()}/file?path=a.txt`)).status, 404);
  assert.equal((await rig.get("/api/past/not-an-id/tree")).status, 400);
  assert.equal((await rig.get("/api/past/not-an-id/file?path=a.txt")).status, 400);
  // A POST has no meaning here.
  const post = await new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port: rig.port, method: "POST", path: `${rig.bases[0]}/file?path=a.txt`, headers: { ...rig.auth, "Content-Type": "application/json", "Content-Length": 2 } }, (res) => {
      res.resume();
      resolve(res.statusCode);
    });
    req.on("error", reject);
    req.end("{}");
  });
  assert.ok(post >= 400, `a POST to the file route is refused (${post})`);
});

// ---- T5 -----------------------------------------------------------------------------------------------------

const settle = async (n = 6) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r));
};

test("the files part opens a folder and shows a file", async (t) => {
  const { createFilesPart } = await import(pathToFileURL(path.join(ROOT, "web/kit/files.js")).href);
  const page = loadPage("<html><body></body></html>");
  const doc = page.document;
  const NASTY = "<img src=x onerror=1>.txt";
  const asked = [];
  const tree = async (p) => {
    asked.push(["tree", p]);
    if (p === "") return { ok: true, entries: [{ name: "src", kind: "dir" }, { name: "empty", kind: "dir" }, { name: NASTY, kind: "file", size: 12 }, { name: "ignored.log", kind: "file", size: 3, ignored: true }], truncated: false };
    if (p === "src") return { ok: true, entries: [{ name: "a.js", kind: "file", size: 40 }, { name: "pic.png", kind: "file", size: 70 }], truncated: false };
    if (p === "empty") return { ok: true, entries: [], truncated: false };
    return { ok: false, error: "There is no such folder." };
  };
  const file = async (p) => {
    asked.push(["file", p]);
    if (p === "src/a.js") return { ok: true, text: "const a = 1;\n<script>alert(1)</script>\n\tindented <b>bold</b>\n", truncated: false };
    if (p === NASTY) return { ok: true, text: "<img src=x onerror=1>\n", truncated: true };
    if (p === "src/pic.png") return { ok: true, image: true, src: `data:image/png;base64,${PNG.toString("base64")}` };
    if (p === "ignored.log") return { ok: true, binary: true };
    return { ok: false, error: "There is no such file." };
  };
  const part = createFilesPart(doc, { tree, file });
  assert.ok(part.node && typeof part.open === "function" && typeof part.close === "function");
  assert.equal(part.node.getAttribute("id"), "files");
  doc.body.append(part.node);
  const names = () => part.node.querySelectorAll("button.files-name").map((b) => b.textContent);
  const button = (name) => {
    const b = part.node.querySelectorAll("button.files-name").find((x) => x.textContent === name);
    assert.ok(b, `a button named ${name}: have ${names().join(" | ")}`);
    return b;
  };
  const view = () => part.node.querySelector("#files-view");
  const lines = () => part.node.querySelectorAll(".files-line").map((l) => l.querySelector(".files-text").textContent);

  assert.equal(part.node.hidden, true, "closed until it is opened");
  await part.open();
  await settle();
  assert.equal(part.node.hidden, false);
  assert.deepEqual(asked, [["tree", ""]], "opening reads the top folder, and only that");
  assert.deepEqual(names(), ["src", "empty", NASTY, "ignored.log"], "folders first, as the server sent them");
  assert.equal(part.node.querySelector("img"), null, "a file named like an element makes no element");
  assert.equal(part.node.querySelectorAll("script").length, 0);
  assert.equal(view().hidden, true, "no file chosen yet");

  // A folder opens on demand, one level, and closes again.
  const src = button("src");
  assert.equal(src.getAttribute("aria-expanded"), "false");
  src.click();
  await settle();
  assert.deepEqual(asked.at(-1), ["tree", "src"]);
  assert.equal(src.getAttribute("aria-expanded"), "true");
  assert.deepEqual(names(), ["src", "a.js", "pic.png", "empty", NASTY, "ignored.log"], "its entries sit under it");
  button("empty").click();
  await settle();
  assert.match(part.node.textContent, /empty/i);
  assert.ok(part.node.querySelector(".files-empty"), "an empty folder says so");

  // A file is chosen: its text is on the page as text, with line numbers, and the focus moves to it.
  button("a.js").click();
  await settle();
  assert.deepEqual(asked.at(-1), ["file", "src/a.js"], "the path is the folder's and the name's, joined");
  assert.equal(view().hidden, false);
  assert.deepEqual(lines(), ["const a = 1;", "<script>alert(1)</script>", "    indented <b>bold</b>"], "each line as text (a tab is spaces; no row for the last line break)");
  assert.deepEqual(part.node.querySelectorAll(".files-num").map((n) => n.textContent), ["1", "2", "3"], "numbered from 1");
  assert.equal(part.node.querySelectorAll("script").length, 0, "no element was made from the text");
  assert.equal(part.node.querySelectorAll("b").length, 0);
  assert.equal(doc.activeElement, part.node.querySelector("#files-view-title"), "the focus is on the file");
  assert.match(part.node.querySelector("#files-view-title").textContent, /src\/a\.js/);

  // The way back, for where the file is shown in the tree's place: the file closes, and the focus is on its name again.
  part.node.querySelector("#files-back").click();
  assert.equal(view().hidden, true);
  assert.equal(doc.activeElement, button("a.js"));
  assert.equal(button("a.js").getAttribute("aria-current"), null);
  assert.deepEqual(asked.at(-1), ["file", "src/a.js"], "nothing is read again");
  button("a.js").click();
  await settle();
  part.node.querySelector("#files-refresh").click();
  await settle();
  part.node.querySelector("#files-back").click();
  assert.equal(doc.activeElement, button("a.js"), "also when the names have been read again since");

  // A file whose name is markup is listed as text, and read as text.
  button(NASTY).click();
  await settle();
  assert.deepEqual(asked.at(-1), ["file", NASTY]);
  assert.deepEqual(lines(), ["<img src=x onerror=1>"]);
  assert.equal(part.node.querySelector("img"), null, "still no element from a name or from text");
  assert.match(part.node.querySelector("#files-view-note").textContent, /cut|start|first/i, "a cut file says so");
  assert.equal(doc.activeElement, part.node.querySelector("#files-view-title"));

  // Binary, image, and a refusal are each said in words.
  button("ignored.log").click();
  await settle();
  assert.deepEqual(lines(), []);
  assert.match(part.node.querySelector("#files-view-note").textContent, /binary|not text/i);
  button("pic.png").click();
  await settle();
  const imgs = part.node.querySelectorAll("img");
  assert.equal(imgs.length, 1, "an image the server vouched for is shown, as the one img");
  assert.match(imgs[0].getAttribute("src"), /^data:image\/png;base64,/);
  assert.ok(imgs[0].getAttribute("alt"), "with a text alternative");

  // Close hides it; open again starts clean.
  part.close();
  assert.equal(part.node.hidden, true);
  await part.open();
  await settle();
  assert.deepEqual(names(), ["src", "empty", NASTY, "ignored.log"], "reopened at the top folder");
  assert.equal(view().hidden, true);

  // A refusal from the store is words on the page, not an exception.
  const failing = createFilesPart(doc, { tree: async () => ({ ok: false, error: "That folder is gone." }), file });
  doc.body.append(failing.node);
  await failing.open();
  await settle();
  assert.match(failing.node.querySelector("#files-status").textContent, /That folder is gone\./);
});

// ---- review fixes -------------------------------------------------------------------------------------------

test("the part shows no <img> for an image whose src is not a data: URL of an allowed type, and says so", async () => {
  const { createFilesPart } = await import(pathToFileURL(path.join(ROOT, "web/kit/files.js")).href);
  for (const src of ["data:image/svg+xml,<svg onload=alert(1)>", "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=", "https://evil.example/x.png", "data:image/png;base64,AAAA\"onerror=\"x", "data:text/html;base64,AAAA", "javascript:alert(1)", undefined, 5]) {
    const doc = loadPage("<html><body></body></html>").document;
    const part = createFilesPart(doc, {
      tree: async () => ({ ok: true, entries: [{ name: "p.png", kind: "file", size: 3 }], truncated: false }),
      file: async () => ({ ok: true, image: true, src }),
    });
    doc.body.append(part.node);
    await part.open();
    await settle();
    part.node.querySelector("button.files-name").click();
    await settle();
    assert.equal(part.node.querySelectorAll("img").length, 0, `no img for ${String(src).slice(0, 40)}`);
    assert.match(part.node.querySelector("#files-view-note").textContent, /image.*could not be shown/i, "and the note says so");
  }
});

test("the files layer refuses a path whose parent is a link out, however it is called", async (t) => {
  const { readFile, readImage, listTree, TreePathRefused } = await import(pathToFileURL(path.join(ROOT, "src/session/files.js")).href);
  const outer = fs.realpathSync(tempRoot(t));
  const dir = path.join(outer, "work");
  put(dir, "ok.txt", "ok\n");
  put(outer, "away/secret.txt", "TOP-SECRET\n");
  put(outer, "away/pic.png", PNG);
  fs.symlinkSync(path.join(outer, "away"), path.join(dir, "swapped")); // what a folder swapped for a link after the check looks like
  for (const run of [() => readFile(dir, "swapped/secret.txt"), () => readImage(dir, "swapped/pic.png"), () => listTree(dir, "swapped")]) {
    await assert.rejects(run, (e) => e instanceof TreePathRefused && e.status === 404 && !/SECRET/.test(e.message));
  }
  assert.equal((await readFile(dir, "ok.txt")).text, "ok\n");
});

// ---- the store's commands ----------------------------------------------------------------------------------

test("store.commands.tree and file: good answers, wrong shapes, and images only of the allowed types", async (t) => {
  const { createStore } = await import(pathToFileURL(path.join(ROOT, "web/store.js")).href);
  const routes = new Map(); // url -> { status?, json?, type?, bytes?, throws? }
  const calls = [];
  const fakeFetch = async (url, init = {}) => {
    calls.push({ url: String(url), token: init.headers?.["X-Undivided-Token"] ?? null });
    const r = routes.get(String(url));
    if (!r) return { ok: true, status: 200, headers: { get: () => "application/json" }, json: async () => [], arrayBuffer: async () => new ArrayBuffer(0) };
    if (r.throws) throw new Error("network down");
    const status = r.status ?? 200;
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: { get: (k) => (k.toLowerCase() === "content-type" ? r.type ?? "application/json" : null) },
      json: async () => r.json ?? null,
      arrayBuffer: async () => new Uint8Array(r.bytes ?? []).buffer,
    };
  };
  const store = createStore({ fetch: fakeFetch, EventSource: class { addEventListener() {} close() {} }, token: "tok", retry: { minMs: 1, maxMs: 2 } });
  t.after(() => store.close());

  const none = await store.commands.tree("");
  assert.equal(none.ok, false, "no session open");
  assert.equal((await store.commands.file("a.txt")).ok, false);

  store.meta.attach("s1");
  const T = (p = "") => `/api/sessions/s1/tree?path=${enc(p)}`;
  const F = (p, raw = "") => `/api/sessions/s1/file?path=${enc(p)}${raw}`;

  routes.set(T(""), { json: { path: "", entries: [{ name: "src", kind: "dir" }, { name: "a b.txt", kind: "file", size: 3, ignored: true }, { name: "", kind: "file" }, { name: "x", kind: "link" }, 5, null], truncated: true } });
  const tree = await store.commands.tree("");
  assert.deepEqual(tree, { ok: true, path: "", entries: [{ name: "src", kind: "dir" }, { name: "a b.txt", kind: "file", size: 3, ignored: true }], truncated: true }, "only well-formed entries");
  assert.ok(calls.some((c) => c.url === T("") && c.token === "tok"), "asked with the token");
  routes.set(T("odd/ folder"), { json: { path: "odd/ folder", entries: [], truncated: false } });
  assert.equal((await store.commands.tree("odd/ folder")).ok, true, "the path is encoded");
  routes.set(T("bad1"), { json: { path: "bad1" } });
  routes.set(T("bad2"), { json: { entries: [] } });
  routes.set(T("bad3"), { json: "nope" });
  for (const p of ["bad1", "bad2", "bad3"]) assert.equal((await store.commands.tree(p)).ok, false, `wrong shape: ${p}`);
  routes.set(T("gone"), { status: 404, json: { error: "not found in the session's folder" } });
  assert.deepEqual(await store.commands.tree("gone"), { ok: false, error: "not found in the session's folder", status: 404 });
  routes.set(T("down"), { throws: true });
  assert.equal((await store.commands.tree("down")).ok, false);

  routes.set(F("a.txt"), { json: { path: "a.txt", size: 4, text: "hi\n\n", truncated: false } });
  assert.deepEqual(await store.commands.file("a.txt"), { ok: true, path: "a.txt", size: 4, text: "hi\n\n", truncated: false });
  routes.set(F("b.bin"), { json: { path: "b.bin", size: 9, binary: true } });
  assert.deepEqual(await store.commands.file("b.bin"), { ok: true, path: "b.bin", size: 9, binary: true });
  routes.set(F("nosize"), { json: { path: "nosize", text: "x", truncated: false } });
  routes.set(F("strsize"), { json: { path: "strsize", size: "4", text: "x" } });
  routes.set(F("notext"), { json: { path: "notext", size: 4 } });
  routes.set(F("numtext"), { json: { path: "numtext", size: 4, text: 7 } });
  routes.set(F("nopath"), { json: { size: 1, text: "x" } });
  for (const p of ["nosize", "strsize", "notext", "numtext", "nopath"]) assert.equal((await store.commands.file(p)).ok, false, `wrong shape: ${p}`);
  assert.equal((await store.commands.file("")).ok, false);

  // An image: a data: URL, only for the four types the server serves.
  const bytes = [1, 2, 3, 250, 251, 252];
  const b64 = Buffer.from(bytes).toString("base64");
  for (const type of ["image/png", "image/jpeg", "image/gif", "image/webp"]) {
    routes.set(F(`p.${type}`), { json: { path: `p.${type}`, size: 6, image: true } });
    routes.set(F(`p.${type}`, "&raw=1"), { type, bytes });
    const r = await store.commands.file(`p.${type}`);
    assert.deepEqual(r, { ok: true, path: `p.${type}`, size: 6, image: true, src: `data:${type};base64,${b64}` });
  }
  assert.ok(calls.some((c) => c.url.endsWith("&raw=1") && c.token === "tok"), "the bytes are asked for with the token");
  for (const type of ["image/svg+xml", "text/html", "application/json", "image/png2", ""]) {
    routes.set(F("evil"), { json: { path: "evil", size: 6, image: true } });
    routes.set(F("evil", "&raw=1"), { type, bytes });
    const r = await store.commands.file("evil");
    assert.equal(r.ok, false, `content type ${JSON.stringify(type)} is not an image`);
    assert.ok(!("src" in r));
  }
  routes.set(F("img415"), { json: { path: "img415", size: 6, image: true } });
  routes.set(F("img415", "&raw=1"), { status: 415, type: "application/json", json: { error: "no" } });
  assert.equal((await store.commands.file("img415")).ok, false, "a failed raw read is not ok");
  routes.set(F("imgdown"), { json: { path: "imgdown", size: 6, image: true } });
  routes.set(F("imgdown", "&raw=1"), { throws: true });
  assert.equal((await store.commands.file("imgdown")).ok, false);
});
