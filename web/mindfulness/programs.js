// Mindfulness: whether a project's own programs may start. A project can bring hooks, MCP servers and settings that run commands as you, with every
// session. Before the first session in such a folder there is one page that shows them and asks; nothing is started until it is answered, and it is
// not asked again for that folder. The answer stands in More, and can be changed there. A project that brings none never shows any of it.
// What they are, and what an answer means: src/adapter/programs.js. The frame is moments.js's.
import { el, put } from "../kit/dom.js";
import { setTextIfChanged } from "../kit/composer.js";
import { claudeAiWords } from "../kit/claude-ai.js";
import { projectName } from "./common.js";

export const RISK = "They would run on this computer as you, with every session here, and can read your files and saved keys.";
export const WITHOUT = "Without them Claude still works here, but the project's settings, skills and commands are left out as well.";
export const UNDER = "You are asked once for this folder. More has the way to change it.";
const NOW = { yes: "This project's own programs start with its sessions.", no: "This project's own programs do not start. Its settings, skills and commands are left out." };

/** @param {import("./view.js").Page} page */
export function createPrograms(page) {
  const { actions } = page;
  let waiting = null; // the question that is open: gives its answer to whoever asked, once

  function done(answer) {
    const give = waiting;
    waiting = null;
    give?.(answer);
  }

  /** Shows what the project would start and asks. true: answered, and the session can begin (with or without them). false: not now. null: the page went away. */
  function ask(programs) {
    done(null);
    return new Promise((give) => {
      waiting = give;
      show(programs);
    });
  }

  function show(p, trouble = "") {
    const name = projectName(p.cwd);
    const leave = () => {
      const give = waiting;
      waiting = null; // before it closes: what closes it by itself is no answer
      page.moments.close();
      give?.(false);
    };
    const answer = async (start) => {
      const mine = waiting;
      const r = await actions.setPrograms({ cwd: p.cwd, start, seen: p.mark });
      if (mine !== waiting || !mine) return;
      if (r.programs && !r.ok) return show(r.programs, "Something in this project changed while you read. This is what it brings now."); // shown anew, whole
      if (!r.ok) return show(p, r.error); // whole, too: the press can be used again
      waiting = null;
      page.moments.close(false);
      mine(true);
    };
    page.moments.show({
      kind: "programs",
      say: `Let ${name} start its own programs?`,
      lead: RISK,
      lines: [...(trouble ? [{ text: trouble }] : []), ...p.list.map((x, i) => (x.from === p.list[i - 1]?.from ? { text: x.runs } : { label: x.from, text: x.runs })), ...(p.more > 0 ? [{ text: `And ${p.more} more, which are not shown.` }] : []), { label: "If you are not sure", text: WITHOUT }],
      whole: true,
      press: "Let them start",
      under: UNDER,
      buttons: [
        { text: "Start without them", title: "", run: () => answer(false) },
        { text: "Not now", title: "Esc", run: leave },
      ],
      enter: () => answer(true),
      escape: leave,
      gone: (next) => next?.kind !== "programs" && done(null),
      focus: document.getElementById("moment-say"),
    });
  }

  // ---- the answer, in More ------------------------------------------------------------------------------------------------------------

  const box = document.getElementById("tray-programs");
  const say = el("p", { role: "status" });
  const change = el("button", { type: "button" });
  box.append(say, put(el("p", { class: "row" }), change));
  let known = null; // of the folder whose session is shown: { cwd, state, list, more, mark }
  let answered = false; // the question that More led to was answered just now
  let looked = null; // the folder that was asked about since More was opened

  async function look(cwd) {
    looked = cwd;
    const r = await actions.programs(cwd);
    if (looked !== cwd) return;
    known = r.ok ? { ...r.programs, for: cwd } : null;
    draw(answered && known ? `${NOW[known.state] ?? ""} ${from()}` : "");
    answered = false;
  }
  /** When an answer counts for the session that is shown. */
  const from = () => (claudeAiWords(page.state).on ? "It counts from your next message here, which also ends the connection to claude.ai. Until then nothing changes, for messages from there too." : "It counts from your next message.");
  function draw(trouble = "") {
    const now = known && known.for === page.state?.cwd ? NOW[known.state] : null;
    box.hidden = !now;
    if (!now) return;
    setTextIfChanged(say, trouble || now);
    setTextIfChanged(change, known.state === "yes" ? "Stop starting them" : "Look at them again");
  }
  change.addEventListener("click", async () => {
    const at = known;
    if (at.state === "no") {
      page.controls.close(false);
      const said = await ask(at);
      if (said === null) return;
      answered = said;
      return page.controls.open(true); // back where the question was opened from, with the answer
    }
    change.disabled = true;
    const r = await actions.setPrograms({ cwd: at.cwd, start: false });
    change.disabled = false;
    if (known !== at) return;
    if (!r.ok) return draw(r.error);
    known = { ...r.programs, for: at.for };
    draw(`${NOW.no} ${from()}`);
    change.focus();
  });

  return {
    ask,
    /** More was opened: what the project brings is looked at now. Of a past session, which runs nothing, nothing is said. */
    opened() {
      box.hidden = true;
      known = null;
      const cwd = page.state?.cwd;
      if (cwd && !page.meta?.reading) look(cwd);
    },
  };
}
