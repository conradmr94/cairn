// Mindfulness: the bell. Off until you ask for it. It rings once when a session, in any project, starts to need an answer from you while you are not
// looking at the work: in the quiet view, or with this window behind another. Never for progress, never for an end, and never twice for one wait, in
// however many windows Undivided is open. The sound is made here, two low tones that fade; nothing is loaded. If you ask for it, a notification of the
// desktop comes with it while this window is not in front. What the browser does not allow is said in plain words.
//
//   control()   a new control for it: a word to change, and what there is to say about it
//   render()    with every render: whether something has started to wait
//   listens     whether it needs to know what waits while the page is hidden (main.js: the list of sessions is read then too)
//   heard       how often it has rung on this page (for the tests)
//
// Two windows. Each asks the others before it rings (a BroadcastChannel, which stays inside this browser): one that is in front and being looked at says so, and
// one that has rung for the same wait, or is about to and has the lower number, does too. Then this one is silent.
import { el } from "../kit/dom.js";
import { wantsWords } from "../kit/plain.js";
import { keptChoice, projectName } from "./common.js";

const KEPT = keptChoice("undivided.bell", ["off", "sound", "both"]);
const CHOICES = [["off", "No bell"], ["sound", "A soft bell"], ["both", "A bell and a notification"]];
const TONES = [[392, 0.09, 2.6], [1080, 0.018, 1.1]]; // how high, how loud, how long
const ASK_MS = 200; // how long the other windows have to answer
const LATE_MS = 1500; // a sound the browser did not let out in this time is not made at all

/** @param {import("./view.js").Page} page */
export function createBell(page) {
  let audio = null;
  let resting = null;
  let heard = 0;
  let known = null; // the sessions that waited when last looked: nothing rings for what waited already when the page opened
  let cannot = false; // this browser has Notification, and refuses to make one (a phone's does)
  const notes = new Map(); // the notifications that are out, by session: one that needs you no longer takes its own away

  const Audio = () => globalThis.AudioContext ?? globalThis.webkitAudioContext ?? null;
  const mayNotify = () => Boolean(!cannot && globalThis.isSecureContext && globalThis.Notification);
  const inFront = () => !document.hidden && document.hasFocus?.() !== false;
  const looking = () => inFront() && !page.wait.isOn;

  // ---- the sound ---------------------------------------------------------------------------------------------------------------------------------

  /** Browsers let a page make a sound only once it has been touched: the first key or press after it opens is enough. */
  function wake() {
    const A = Audio();
    if (!A || KEPT.read() === "off" || audio) return;
    audio = new A();
    rest();
  }
  for (const type of ["pointerdown", "keydown"]) globalThis.addEventListener?.(type, wake, { capture: true, passive: true });
  /** Between two bells the sound is off, so the computer may sleep. */
  function rest(ms = 0) {
    clearTimeout(resting);
    resting = setTimeout(() => audio?.suspend?.()?.catch?.(() => {}), ms);
  }

  async function ring() {
    heard++;
    wake();
    if (!audio) return;
    clearTimeout(resting);
    const asked = Date.now();
    try {
      if (audio.state !== "running") await audio.resume?.();
    } catch {
      return; // the browser does not let it out
    }
    if (Date.now() - asked > LATE_MS) return; // it was held until you came back: by then it would say something untrue
    const t = audio.currentTime + 0.02;
    for (const [hz, size, long] of TONES) {
      const tone = audio.createOscillator(), level = audio.createGain();
      tone.frequency.value = hz;
      level.gain.setValueAtTime(0, t);
      level.gain.linearRampToValueAtTime(size, t + 0.03);
      level.gain.exponentialRampToValueAtTime(0.0001, t + long);
      tone.connect(level).connect(audio.destination);
      tone.start(t);
      tone.stop(t + long);
    }
    rest(TONES[0][2] * 1000 + 400);
  }

  // ---- once, in however many windows -------------------------------------------------------------------------------------------------------------

  const channel = typeof globalThis.BroadcastChannel === "function" ? new globalThis.BroadcastChannel("undivided.bell") : null;
  channel?.unref?.();
  const mine = Math.random();
  const rung = new Map(); // the waits this window asks about ("asking"), or has rung for ("rung")
  let refused = false;
  if (channel) channel.onmessage = ({ data }) => {
    if (Array.isArray(data?.ask) && (looking() || data.ask.some((id) => rung.get(id) === "rung" || (rung.has(id) && mine < data.from)))) channel.postMessage({ no: data.from });
    if (data?.no === mine) refused = true;
  };
  /** Whether it is for this window to ring for these. */
  async function isMine(ids) {
    for (const id of ids) rung.set(id, "asking");
    if (channel) {
      refused = false;
      channel.postMessage({ ask: ids, from: mine });
      await new Promise((r) => setTimeout(r, ASK_MS));
    }
    const still = ids.some((id) => rung.has(id)); // and not one that was answered in that moment
    for (const id of ids) if (rung.has(id)) rung[refused ? "delete" : "set"](id, "rung");
    return still && !refused;
  }

  // ---- what is said -------------------------------------------------------------------------------------------------------------------------------

  /** What there is to say of a choice as things stand: nothing, unless the browser does not allow all of it. */
  function limits(choice) {
    if (choice === "off") return "";
    const sound = Audio() ? "" : "This browser cannot make the sound.";
    if (choice !== "both") return sound;
    const only = Audio() ? ", so there is only the sound" : "";
    const words = cannot || (globalThis.isSecureContext && !globalThis.Notification) ? `This browser shows no notifications from a page${only}.`
      : !globalThis.isSecureContext ? `This browser allows no notifications at this address${only}. It allows them on the computer Undivided runs on, or over https.`
      : Notification.permission === "granted" ? "" : Notification.permission === "denied" ? `This browser has been told not to show notifications from here${only}. Its settings for this page can change that.`
      : "The browser has not been asked for notifications yet. Choose this again to be asked.";
    return [sound, words].filter(Boolean).join(" ");
  }

  async function choose(choice) {
    KEPT.keep(choice);
    if (choice === "off") return "";
    ring();
    if (choice === "both" && mayNotify() && Notification.permission === "default") await Notification.requestPermission();
    return [Audio() ? "That was the bell." : "", limits(choice)].filter(Boolean).join(" ");
  }

  function notify(s) {
    if (KEPT.read() !== "both" || !mayNotify() || Notification.permission !== "granted" || inFront()) return;
    let n;
    try {
      n = new Notification(`${projectName(s.cwd)} needs an answer`, { body: `It ${wantsWords(s.waitingFor)}.`, silent: true, tag: `undivided ${s.id}` });
    } catch {
      return void (cannot = true);
    }
    notes.set(s.id, n);
    n.onclick = () => {
      globalThis.focus?.();
      n.close();
      if (page.meta.handle !== s.id) page.arrive.goIn(`/?s=${encodeURIComponent(s.id)}`, s.cwd, true); // to it, as from the words about it; pressing answers nothing
    };
  }

  /** What waits now: the server's list, and the session shown, whose own words are here before the list has them (and may be all there is). */
  function waitingNow() {
    const { meta, state } = page;
    const out = new Map(meta.sessions.filter((s) => !s.ended && s.waiting > 0).map((s) => [s.id, s]));
    const shown = meta.handle && state?.cwd ? meta.handle : null;
    if (shown && state.requests?.length > 0 && !out.has(shown)) out.set(shown, { id: shown, cwd: state.cwd, waitingFor: meta.sessions.find((s) => s.id === shown)?.waitingFor ?? null });
    if (shown && !(state.requests?.length > 0) && meta.connection === "live") out.delete(shown); // answered: the list may not have it yet
    return out;
  }

  return {
    control() {
      const select = el("select", { class: "bell-choice" }, ...CHOICES.map(([value, text]) => el("option", { value, text })));
      select.value = KEPT.read();
      select.setAttribute("aria-label", "When a session needs you and you are not looking");
      const said = el("span", { class: "hint", role: "status", text: limits(KEPT.read()) });
      select.addEventListener("change", async () => {
        const value = select.value;
        for (const other of document.querySelectorAll("select.bell-choice")) other.value = value;
        said.textContent = await choose(value);
        said.scrollIntoView?.({ block: "nearest" });
      });
      return el("span", { class: "bell" }, select, said);
    },
    async render() {
      if (!page.meta.sessions) return;
      const waiting = waitingNow();
      const started = known === null ? [] : [...waiting.values()].filter((s) => !known.has(s.id));
      known = new Set(waiting.keys());
      for (const [id, n] of notes) if (!known.has(id)) {
        n.close?.();
        notes.delete(id);
      }
      for (const id of rung.keys()) if (!known.has(id)) rung.delete(id);
      if (!started.length || KEPT.read() === "off" || looking()) return;
      if (!(await isMine(started.map((s) => s.id)))) return;
      ring(); // once, however many started together
      notify(started[0]);
    },
    get listens() {
      return KEPT.read() !== "off";
    },
    get heard() {
      return heard;
    },
  };
}
