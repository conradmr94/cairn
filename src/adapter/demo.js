// Made-up projects for `undivided --demo`: eight small folders, what was said in them before, and four sessions under way (one that needs an answer, one
// in a long turn, one that was stopped, one that failed). It is a layer on the fake agent (fake.js): undivided.js hands demoTurn and demoPast to its
// createAdapter as `demo` and `past`, and calls startDemo once the server is up. `--fake` has none of it. Nothing here is sent anywhere, and every file is
// made in a folder of its own (UNDIVIDED_DEMO_DIR, or ~/.undivided/demo). A prompt that starts with "fake " still runs the scripts of fake.js.
//
// What the agent says it changed is changed: a step that edits a file, once it is allowed, writes it (WRITTEN), so the Files and Changes panels show
// what the conversation says. The next start puts those files back. Only in a folder the demo made, and only where the file is still as the demo
// left it: one that you changed yourself stays as it is.
import fs from "node:fs";
import path from "node:path";
import { newRepository } from "../session/git.js";
import { LinesRefused, createLines, linesPath } from "../session/lines.js";

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;

const FILES = {
  "tide-journal": { "README.md": "# tide-journal\n\nHigh and low water at the slipway, read by hand since 1998.\n", "data/2023-12.csv": "day,high,low\n01,3.9,0.8\n02,4.1,0.7\n", "tools/read-scan.js": "// Reads one scanned page into rows.\n" },
  "harbor-map": {
    "README.md": "# harbor-map\n\nA chart of the harbour with the tide drawn on it.\n",
    "src/tide/slack.ts": "import type { Reading, Station } from \"./types\";\n\n/** The hour of slack water, for the label on the chart. */\nexport function slackAt(station: Station, readings: Reading[]) {\n  const turn = turningPoint(readings);\n  const at = new Date(turn.utc);\n  return {\n    hour: at.getHours(),\n    minute: at.getMinutes(),\n  };\n}\n",
    "src/chart/axis.ts": "export const HOURS = 24;\n",
  },
  "trail-notes": { "README.md": "# trail-notes\n\nWalks, with their tracks and what was seen.\n", "src/import/gpx.js": "export function readGpx(xml) {}\n" },
  "seed-catalog": { "README.md": "# seed-catalog\n\nWhat is in the seed tin, and how old it is.\n" },
  "lighthouse-api": { "README.md": "# lighthouse-api\n\nLight characters and positions, as JSON.\n" },
  "moss-garden": { "README.md": "# moss-garden\n\nA slow diary of one shaded wall.\n" },
  "kiln-log": {
    "README.md": "# kiln-log\n\nFirings, cones and what came out.\n",
    "src/plot.js": "import { firing } from \"./firing.js\";\n\nexport function plot(id, chart) {\n  const { readings, schedule } = firing(id);\n  chart.line(schedule, \"schedule\");\n  chart.line(readings, \"kiln\");\n}\n",
  },
  birdsong: { "README.md": "# birdsong\n\nRecordings from the back step, sorted by hour.\n" },
};

const SESSIONS = [
  { name: "trail-notes", at: (now) => yesterdayAt(now, 18, 12), title: "Convert old handset elevations to metres", said: (cwd) => [
    { ask: "Tracks from the old handset come in with their elevation in feet. Convert them when they are imported, and leave the ones already in metres alone.", steps: [["Read", "src/import/gpx.js"], ["Grep", "ele"], ["Read", "test/import.test.js"], ["Edit", "src/import/gpx.js"], ["Bash", "npm test"]],
      reply: "The import now reads the unit from the file's own header and converts feet to metres on the way in. A file with no header is left as it is and listed at the end, so nothing is changed on a guess.\n\nEleven of your 214 tracks have no header." },
    { ask: "Which eleven?", steps: [["Bash", "node tools/list-headless.js"]],
      reply: "All from the summer of 2016. Nine are clearly in feet: the walks up Ben Vorlich would otherwise be 3,000 metres high. Two could be either, **Glen Affric** and **Loch Ossian**, because both stay low. I have not converted any of the eleven." },
  ] },
  { name: "trail-notes", at: (now) => now - 4 * DAY, title: "Show the walk's profile beside the notes", said: () => [
    { ask: "Draw the height profile next to the notes for each walk.", steps: [["Read", "src/view/walk.js"], ["Write", "src/view/profile.js"], ["Bash", "npm test"]], reply: "Each walk now has its profile beside the notes, drawn from the track. Walks without a track show the notes alone." } ] },
  { name: "tide-journal", at: (now) => now - 26 * HOUR, title: "Add a weekly view of high and low water", said: () => [
    { ask: "Add a weekly view, with high and low water for each day.", steps: [["Read", "src/week.js"], ["Edit", "src/week.js"], ["Bash", "npm test"]], reply: "The weekly view is in. Each day has its high and low water in metres, and the week starts on Monday." } ] },
  { name: "harbor-map", at: (now) => now - 3 * DAY, title: "Name the moorings on the chart", said: () => [
    { ask: "Put the names of the moorings on the chart, only when there is room for them.", steps: [["Read", "src/chart/labels.ts"], ["Edit", "src/chart/labels.ts"]], reply: "Names appear once two moorings are at least 40 pixels apart. Closer than that, only the marks are drawn." } ] },
  { name: "seed-catalog", at: (now) => now - 2 * DAY - 3 * HOUR, title: "Sort the tin by how long seeds keep", said: () => [
    { ask: "Sort the list by how much longer each packet will keep, soonest first.", steps: [["Read", "src/list.js"], ["Edit", "src/list.js"], ["Bash", "npm test"]], reply: "The list now starts with what should be sown first. Parsnip and leek are already past their year; the tomatoes have four left." } ] },
  { name: "lighthouse-api", at: (now) => now - 3 * DAY - 5 * HOUR, title: "Return a light's character in words", said: () => [
    { ask: "Fl(2) W 15s means little to most people. Return it in words as well.", steps: [["Read", "src/character.js"], ["Edit", "src/character.js"], ["Bash", "npm test"]], reply: "`GET /lights/:id` now has `characterWords`: \"two white flashes every fifteen seconds\". The short form is still there." } ] },
  { name: "moss-garden", at: (now) => now - 5 * DAY, title: "Put the photographs in order of light", said: () => [
    { ask: "Order the photographs by the hour they were taken instead of the date.", steps: [["Read", "src/order.js"], ["Edit", "src/order.js"]], reply: "They now run from first light to dusk, whatever the year. The dates are still under each one." } ] },
  { name: "kiln-log", at: (now) => now - 8 * DAY, title: "Plot each firing against its schedule", said: () => [
    { ask: "Draw the real temperature against the schedule for each firing.", steps: [["Read", "src/plot.js"], ["Write", "src/schedule.js"], ["Bash", "npm test"]], reply: "Both lines are drawn. The kiln runs about 20 degrees behind the schedule above 900." } ] },
  { name: "birdsong", at: (now) => now - 19 * DAY, title: "Leave out recordings that are only wind", said: () => [
    { ask: "Skip the recordings that are only wind.", steps: [["Read", "src/sort.js"], ["Bash", "node tools/loudness.js"]], reply: "61 of 340 recordings have no song in them that I can measure. I have marked them, not deleted them." } ] },
];

function yesterdayAt(now, h, m) {
  const d = new Date(now - DAY);
  d.setHours(h, m, 0, 0);
  return Math.min(d.getTime(), now - 5 * HOUR);
}

const inputOf = (cwd, tool, what) => (tool === "Bash" ? { command: what } : tool === "Grep" ? { pattern: what } : { file_path: `${cwd}/${what}` });

/** The past sessions, in the shape createAdapter({ past }) takes. */
export function demoPast(root, now = Date.now()) {
  return SESSIONS.map((s, i) => {
    const cwd = path.join(root, s.name);
    const sessionId = `d0000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`;
    const turns = s.said(cwd);
    const end = s.at(now);
    const events = [];
    let left = turns.reduce((n, t) => n + 3 + 2 * t.steps.length, 1), call = 0;
    const add = (kind, fields = {}) => events.push({ sessionId, agentId: null, parentAgentId: null, ts: new Date(end - left-- * 9000).toISOString(), kind, ...fields });
    add("session", { model: "claude-sonnet-5" });
    turns.forEach((t, k) => {
      add("prompt", { text: t.ask, promptId: `demo-prompt-${i}-${k}` });
      for (const [tool, what] of t.steps) {
        const callId = `demo-${i}-${++call}`;
        add("tool", { callId, name: tool, input: inputOf(cwd, tool, what), detail: what });
        add("tool_result", { callId, ok: true, result: "ok" });
      }
      add("text", { text: t.reply });
      add("turn_end", { ok: true });
    });
    return { sessionId, cwd, title: s.title, customTitle: s.title, updatedAt: events.at(-1).ts, startedIn: "undivided", events };
  });
}

const SLACK_OLD = `  const turn = turningPoint(readings);
  const at = new Date(turn.utc);
  return {
    hour: at.getHours(),
    minute: at.getMinutes(),
  };
}`;
const SLACK_NEW = `  const turn = turningPoint(readings);
  const [hour, minute] = new Intl.DateTimeFormat("en-GB", {
    timeZone: station.zone,
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(turn.utc)).split(":").map(Number);
  return { hour, minute };
}`;

const MONTHS = [["2023-12", "December 2023", 31, "Two pages are smudged. I kept the 14th and the 22nd as questions instead of guessing."], ["2024-01", "January 2024", 29, "The 3rd and the 4th are missing: there is no page for them."], ["2024-02", "February 2024", 29, "All there."], ["2024-12", "December 2024", 30, "Christmas Day has a low water and no high."], ["2025-01", "January 2025", 31, "All there."], ["2025-02", "February 2025", 26, "The 9th to the 10th are missing."], ["2025-12", "December 2025", 31, "All there."], ["2026-01", "January 2026", 30, "The 17th is missing."], ["2026-02", "February 2026", 28, "All there."]];

/** Days the readings do not have, as the agent says when it has read a month. "high": only the high water is missing. "?": it could not be read. */
const GAPS = { "2023-12": { 14: "?", 22: "?" }, "2024-01": { 3: "none", 4: "none" }, "2024-12": { 25: "high" }, "2025-02": { 9: "none", 10: "none" }, "2026-01": { 17: "none" } };
const MISSING = "# Days with no reading\n\n- 3 and 4 January 2024: there is no page\n- 25 December 2024: the high water\n- 9 and 10 February 2025: there is no page\n- 17 January 2026: there is no page\n";

/** A month of readings. The rows of `has`, the file as it was, stay as they are. */
function month(id, has = "") {
  const [year, number] = id.split("-").map(Number);
  const kept = new Map(has.split("\n").map((line) => [line.split(",")[0], line]));
  const rows = ["day,high,low"];
  for (let day = 1; day <= new Date(Date.UTC(year, number, 0)).getUTCDate(); day++) {
    const gap = GAPS[id]?.[day];
    if (gap === "none") continue;
    const spring = Math.cos(((day + number * 3) / 14.8) * 2 * Math.PI); // springs and neaps
    const high = gap === "?" ? "?" : gap === "high" ? "" : (3.9 + spring * 0.7).toFixed(1);
    const name = String(day).padStart(2, "0");
    rows.push(kept.get(name) ?? `${name},${high},${gap === "?" ? "?" : (0.8 - spring * 0.4).toFixed(1)}`);
  }
  return `${rows.join("\n")}\n`;
}

/** What the agent's edits leave: project -> file -> the whole text. Before them a file is as in FILES, or not there. */
const WRITTEN = {
  "harbor-map": { "src/tide/slack.ts": FILES["harbor-map"]["src/tide/slack.ts"].replace(SLACK_OLD, () => SLACK_NEW) },
  "kiln-log": { "src/plot.js": FILES["kiln-log"]["src/plot.js"].replace(/(chart\.line\(readings, "kiln"\);\n)/, "$1  const cooling = readings.slice(readings.findIndex((r) => r.off));\n  if (cooling.length > 1) chart.below(cooling, \"cooling\");\n") },
  "tide-journal": { ...Object.fromEntries(MONTHS.map(([id]) => [`data/${id}.csv`, month(id, FILES["tide-journal"][`data/${id}.csv`])])), "data/missing.md": MISSING },
};

const made = new Set(); // the folders that are the demo's own: nowhere else is a file written
const textOf = (file) => {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
};
/** Makes a file of the demo what it is `to` be (null: not there), when it is what it was `from`. */
function turnInto(dir, file, from, to) {
  const at = path.join(dir, file);
  if (!made.has(dir) || from === to || textOf(at) !== from) return;
  if (to === null) return fs.rmSync(at);
  fs.mkdirSync(path.dirname(at), { recursive: true });
  fs.writeFileSync(at, to);
}
const firstText = (name, file) => FILES[name][file] ?? null;

/** The folders, made once, each a small git repository where git is there, and put back as they were made. Returns the folder they are in. */
export function demoFolders(given) {
  const root = path.resolve(given);
  for (const [name, files] of Object.entries(FILES)) {
    const dir = path.join(root, name);
    const fresh = !fs.existsSync(dir);
    if (!fresh && textOf(path.join(dir, "README.md")) !== files["README.md"]) continue; // somebody's own folder of that name
    made.add(dir);
    for (const [file, text] of Object.entries(WRITTEN[name] ?? {})) turnInto(dir, file, text, firstText(name, file));
    for (const [file, text] of Object.entries(files)) turnInto(dir, file, null, text);
    if (!fresh) continue;
    try {
      newRepository(dir, "First notes");
    } catch { /* no git: the changes panel says so */ }
  }
  return root;
}

/**
 * What the agent does with a prompt. `run` is the running turn's own tools (fake.js): { cwd, text, tool, say, sleep }. Returns the last reply, or
 * { failed: words } when the turn ends in an error. */
export async function demoTurn({ cwd, text, tool, say, sleep }) {
  const name = path.basename(cwd);
  const changes = (file) => ({ onAllow: () => turnInto(cwd, file, firstText(name, file), WRITTEN[name][file]) });
  const step = (t, what, ms = 90) => tool(t, inputOf(cwd, t, what), { detail: what, ms, ...(t === "Edit" || t === "Write" ? changes(what) : {}) });

  if (name === "tide-journal" && /winter|scan|paper/i.test(text)) {
    await step("Read", "README.md");
    await step("Bash", "ls scans");
    await step("Read", "tools/read-scan.js");
    await say("There are nine months on paper, one scan for each. I will read them one at a time, write each to its own file, and keep a list of the days I cannot find.", 12);
    let quick = true;
    for (const [id, words, , note] of MONTHS) {
      const slow = quick ? 90 : 14_000;
      await step("Read", `scans/${id}.txt`, slow);
      await step("Bash", `node tools/read-scan.js scans/${id}.pdf`, slow * 2);
      await step("Edit", `data/${id}.csv`, slow);
      await say(`${words} is in. ${note}`, quick ? 12 : 60);
      if (quick) await step("Read", "scans/2024-01.txt", 90);
      quick = false;
      await step("Bash", `node tools/check.js data/${id}.csv`, 32_000);
      await sleep(9_000);
    }
    await step("Write", "data/missing.md");
    return "All nine months are in. **Six days are missing**: 3 and 4 January 2024, 9 and 10 February 2025, 17 January 2026, and the high water of Christmas Day 2024. They are listed in `data/missing.md`, and nothing was filled in for them.";
  }

  if (name === "harbor-map" && /slack|clock/i.test(text)) {
    await step("Read", "src/tide/slack.ts");
    await step("Grep", "getHours");
    await step("Read", "src/chart/axis.ts");
    await say("The readings are kept in UTC, but `slackAt` asks for the hour with `getHours()`, which answers in the time zone of whoever is looking. In winter the two agree here, so it only shows once the clocks change. I would read the hour in the station's own zone instead.", 10);
    const edit = await tool("Edit", { file_path: `${cwd}/src/tide/slack.ts`, old_string: SLACK_OLD, new_string: SLACK_NEW }, { detail: "src/tide/slack.ts", approval: true, ms: 300, ...changes("src/tide/slack.ts") });
    if (!edit.ran) return "I have left `slack.ts` as it was. The hour is still read in the viewer's zone, so the label will be wrong again when the clocks change.";
    await step("Bash", "npm test -- slack", 1200);
    await say("The label now follows the station's own clock, in summer and in winter. The charts that were already drawn still show the old hour.", 20);
    const redraw = await tool("Bash", { command: "node scripts/redraw.js --station portree --from 2026-03-29 --write", description: "Redraw Portree's charts from the day the clocks changed" }, { detail: "node scripts/redraw.js", approval: true, ms: 900, suggestions: [{ type: "addRules", rules: [{ toolName: "Bash", ruleContent: "node scripts/redraw.js:*" }], behavior: "allow", destination: "localSettings" }] });
    return redraw.ran ? "Done. 178 charts were redrawn, and slack water on them is an hour earlier than before. The tests pass." : "The fix is in and the tests pass. I have not redrawn the old charts; they still show the hour as it was.";
  }

  if (name === "kiln-log" && /cooling/i.test(text)) {
    await step("Read", "README.md");
    await step("Bash", "node tools/cooling.js --all");
    await say("Forty-one firings have a cooling curve that can be drawn. I will add them under the schedule.", 10);
    await step("Edit", "src/plot.js");
    return { failed: "The connection to Claude was lost and could not be made again." };
  }

  if (name === "seed-catalog" && /photograph/i.test(text)) {
    await step("Read", "src/list.js");
    await step("Bash", "ls photos");
    await say("There are 63 photographs and 58 packets. I will match them by the name on the packet first.", 10);
    await step("Bash", "node tools/match-photos.js", 90_000);
    return "Each packet has its photograph.";
  }

  await step("Read", "README.md", 700);
  await step("Grep", text.split(/\s+/).find((w) => w.length > 5)?.replace(/[^\w-]/g, "") ?? "todo", 900);
  await sleep(500);
  return "This is a made-up agent, so nothing was really read or changed. In a session with Claude Code, the answer to what you asked would be here.";
}

/** What is under way when the demonstration starts. `stopAfter`: you stopped that one, so long after it began. */
export const DEMO_LIVE = [
  { name: "kiln-log", mode: "acceptEdits", text: "Draw the cooling of each firing as well, under its schedule." },
  { name: "seed-catalog", mode: "acceptEdits", text: "Match each photograph to its packet, and show it beside the name.", stopAfter: 3000 },
  { name: "tide-journal", mode: "acceptEdits", text: "Three winters of readings are still only on paper scans. Bring them in, and tell me which days are missing." },
  { name: "harbor-map", mode: "default", text: "Slack water is drawn an hour late on the chart after the clocks change. Find out why, and fix it." },
];

/** Starts them. `service`: the running server's (src/session/service.js). */
export function startDemo(service, root) {
  for (const { name, mode, text, stopAfter } of DEMO_LIVE) {
    const session = service.create({ cwd: path.join(root, name), mode, model: "sonnet" });
    session.send(text);
    if (stopAfter) setTimeout(() => session.interrupt().catch(() => {}), stopAfter).unref?.();
  }
}

/** The line left for next time in a project that is due to be arrived in, unless there is one. `file`: where the server keeps the fake agent's. */
export async function demoLines(root, file = linesPath(undefined, true), now = Date.now()) {
  const { name, at } = SESSIONS[0];
  const cwd = path.join(root, name);
  const lines = createLines({ file, now: () => at(now) + 2 * MIN }); // when that session was over
  try {
    if (!lines.read().projects[cwd]?.next) await lines.write({ cwd, next: "Decide about Glen Affric and Loch Ossian, then convert.", visit: true });
  } catch (e) {
    if (!(e instanceof LinesRefused)) throw e; // the page says it, where the lines are asked for
  }
}
