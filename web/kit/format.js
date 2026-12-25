// The kit's (web/kit/), shared by every theme.
// Plain functions from session state to words. No DOM, no network: the view uses them.
// A session's phase in words (turnActive, phaseWords, summaryWords) is the kit's (web/kit/phase.js), so every theme says the same.
export { turnActive, phaseWords, summaryWords } from "./phase.js";

/** The modes, by what each means for you, so that a choice reads as the end of a sentence that starts with "It". */
const MODE_WORDS = {
  default: "asks before it changes or runs anything new",
  acceptEdits: "changes files without asking",
  plan: "only makes a plan",
  auto: "decides for itself when to ask",
  dontAsk: "never asks, and does only what is already allowed",
  bypassPermissions: "never asks",
};
/** A mode in words, the same everywhere; one that is not known here is its own name. */
export const modeLabel = (mode) => (Object.hasOwn(MODE_WORDS, mode) ? MODE_WORDS[mode] : String(mode));

export const effortLabel = (effort) => (effort === "xhigh" ? "extra high effort" : `${effort} effort`);

/** Whole numbers with a thousands separator, for "N more characters". */
export const count = (n) => Number(n).toLocaleString("en-US");

/** Any value as text: strings as they are, everything else as indented JSON. */
export function toText(value) {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    return String(value);
  }
}

/** A tool's input as labelled parts: `{ command: "ls" }` becomes [["command", "ls"]]. */
export function inputParts(input) {
  if (input === null || input === undefined) return [];
  if (typeof input !== "object" || Array.isArray(input)) return [["input", toText(input)]];
  const entries = Object.entries(input);
  if (!entries.length) return [];
  return entries.map(([k, v]) => [k, toText(v)]);
}

/** The first line of some text, cut to `max` characters. */
export function firstLine(text, max = 120) {
  const line = String(text ?? "").split("\n").find((l) => l.trim()) ?? "";
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

/**
 * Words on one line, cut to about `max` characters between two words, with "…" where something was left out. `more`: it is known to go on
 * (a reply still being written), so the last word, which may be half of one, is dropped too. A single run of text with no space
 * near the end is cut where it has to be, never inside a character.
 */
export function cutWords(text, max = 160, { more = false } = {}) {
  const s = String(text ?? "").replace(/\s+/g, " ").trim();
  if (!more && s.length <= max) return s;
  const at = s.length > max ? s.lastIndexOf(" ", max - 1) : s.lastIndexOf(" ");
  const kept = at >= Math.min(max, s.length) / 2 ? s.slice(0, at) : s.slice(0, max - 1).replace(/[\ud800-\udbff]$/, "");
  const tidy = kept.replace(/[\s,;:.(\u2026-]+$/, "");
  return tidy ? `${tidy}…` : "";
}

/** A queue entry or title shortened for one line. */
export function oneLine(text, max = 200) {
  const s = String(text ?? "").replace(/\s+/g, " ").trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/**
 * The options of a select for mode or model: the choices offered, and the current value shown even when
 * it is not among them. A current value that is not known yet (null) is said so in words, never guessed.
 * @returns {Array<{ value: string, label: string, disabled?: boolean }>}
 */
export function selectOptions(values, current, { label = String, unknown }) {
  const options = values.map((v) => ({ value: v, label: label(v) }));
  if (current === null || current === undefined || current === "") options.unshift({ value: "", label: unknown, disabled: true });
  else if (!values.includes(current)) options.unshift({ value: current, label: `${label(current)} (current)`, disabled: true });
  return options;
}

/**
 * The id in the capabilities list that a model id stands for: the id itself, or, for a full id such as
 * "claude-haiku-5-5", the list's alias for its family ("haiku"; with the same "[1m]" style suffix if the
 * list has one). Null when the list has neither.
 */
export function resolveModelId(raw, models) {
  if (typeof raw !== "string" || !raw || !Array.isArray(models)) return null;
  const ids = new Set(models.map((m) => m?.id));
  if (ids.has(raw)) return raw;
  const m = /^claude-(opus|sonnet|haiku)(?![a-z])/i.exec(raw);
  if (!m) return null;
  const family = m[1].toLowerCase();
  const suffix = /\[[^\]]*\]$/.exec(raw)?.[0] ?? "";
  for (const id of [`${family}${suffix}`, family]) if (ids.has(id)) return id;
  return null;
}

/** A model by its name when the list knows it (see resolveModelId), else the raw id as it is; null for none. */
export function modelName(raw, models) {
  if (raw === null || raw === undefined || raw === "") return null;
  const id = resolveModelId(raw, models);
  const found = id === null ? null : models.find((m) => m?.id === id);
  return found?.label || raw;
}
