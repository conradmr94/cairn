// Mindfulness's page of connections: what sessions can run on (the Claude login, an API key, a gateway), which one new sessions use,
// and a place to add one or remove one. It opens over the page of projects, from the settings there and from the new-session window.
//
// Nothing here changes a session that is open: a session keeps the connection it started on. A key goes from its box to the server
// when Save is pressed, and the box is emptied once it is saved and whenever the page or the form closes; the server never sends one back. A key found in
// an environment variable is only offered: pressing Add fills in the form, and it is saved when Save is pressed. Over the network
// (`canChange` false) there is no form and no Remove, only a sentence that says how it is done on the computer itself.
//
// Everything is built with createElement and textContent.
import { el } from "../kit/dom.js";
import { displayName } from "../kit/composer.js";
import { createBelow } from "./below.js";

export const KINDS = [
  { value: "anthropic", label: "Anthropic API key" },
  { value: "openrouter", label: "OpenRouter" },
  { value: "gateway", label: "Another gateway" },
];
const NEVER_OVER_NETWORK = "Connections are added and removed on the computer Undivided runs on, with: undivided connect. Here you can choose between the ones that are saved.";

/**
 * @param {Document} document
 * @param {{ list: () => Promise<object>, add: (entry: object) => Promise<object>, use: (name: string) => Promise<object>,
 *   remove: (name: string) => Promise<object>, close: () => void }} actions each answers with the list, or { ok: false, error, reason? }
 */
export function createConnectionsPane(document, actions) {
  const back = el("button", { type: "button", text: "Back" });
  const title = el("h1", { id: "conns-title", class: "say", tabIndex: -1, text: "Connections" });
  const say = el("p", { id: "conns-say", class: "hint", role: "status" });
  const problem = el("p", { id: "conns-problem", class: "problem", role: "alert" });
  const formProblem = el("p", { id: "conns-form-problem", class: "problem", role: "alert" }); // over Save and over what may have to be accepted
  const list = el("ul", { id: "conns-list", class: "conns-list" });
  list.setAttribute("aria-label", "Saved connections");
  const offers = el("ul", { id: "conns-offers", class: "conns-list" });
  offers.setAttribute("aria-label", "Keys found in the environment");
  const adder = el("button", { id: "conns-add", type: "button", class: "press", text: "Add a connection" });
  const away = el("p", { class: "hint", text: NEVER_OVER_NETWORK });

  const field = (label, control, hint = null) => el("label", { class: "conns-field" }, el("span", { text: label }), control, hint);
  const box = (id, type, more = {}) => el("input", { id, type, autocomplete: "off", autocapitalize: "off", spellcheck: false, ...more });
  const kind = el("select", { id: "conns-kind" }, KINDS.map((k) => el("option", { value: k.value, text: k.label })));
  const address = box("conns-address", "text", { placeholder: "https://gateway.example" });
  const header = el("select", { id: "conns-header" }, el("option", { value: "bearer", text: "Authorization: Bearer" }), el("option", { value: "x-api-key", text: "x-api-key" }));
  const key = box("conns-key", "password");
  const fromEnv = el("input", { id: "conns-from", type: "checkbox" });
  const variable = box("conns-variable", "text", { placeholder: "NAME_OF_THE_VARIABLE" });
  const name = box("conns-name", "text");
  const plain = el("input", { id: "conns-plain", type: "checkbox" });
  plain.setAttribute("aria-describedby", "conns-form-problem"); // why it is asked, said with it
  const use = el("input", { id: "conns-use", type: "checkbox" });
  const check = (input, words) => el("label", { class: "check" }, input, el("span", { text: words }));
  // On the line, where every page has its one press; it is the form's all the same.
  const save = el("button", { type: "submit", class: "press", text: "Save", hidden: true });
  save.setAttribute("form", "conns-form");
  const addressField = field("Address", address, el("span", { class: "hint", text: "It has to speak Anthropic's format." }));
  const headerField = field("How the key is sent", header);
  const keyField = field("Key", key);
  const variableField = field("Name of the variable", variable, el("span", { class: "hint", text: "Undivided keeps the name and reads the key when a session starts." }));
  const plainField = check(plain, "Send the key and everything said without encryption");
  const form = el("form", { id: "conns-form", class: "conns-form", hidden: true },
    field("Kind", kind), addressField, headerField, keyField, check(fromEnv, "Read the key from an environment variable instead"), variableField,
    field("Name", name, el("span", { class: "hint", text: "What it is called here. It can be left empty." })),
    check(use, "Use it for new sessions"), formProblem, plainField);

  // The list and the form are two pages in one: while one is added there is nothing on the page but that.
  const lead = el("p", { class: "lead", text: "What new sessions run on. A session keeps the one it started with." });
  const notes = el("div", { class: "conns-notes" }, away,
    el("p", { class: "hint", text: "A key is kept in a file on the computer Undivided runs on, which only your user there can read, and not in the system's keychain. Commands an agent runs may be able to read it, as in a terminal." }),
    el("p", { class: "hint", text: "Amazon Bedrock, Google Vertex AI and Microsoft Foundry have no form here. When Claude Code is set up for one of them where Undivided starts, it is in this list." }));
  const above = el("div", { class: "above" }, title, lead, say, problem, list, offers, form, notes);
  const below = createBelow(above, () => (form.hidden ? (adder.hidden ? back : adder) : save).focus());
  const sill = el("div", { class: "sill" }, adder, save, below.node);
  const node = el("section", { id: "conns", class: "pane conns", hidden: true },
    above, sill,
    el("div", { class: "under" }, el("div", { class: "under-do" }, back)));
  node.setAttribute("aria-labelledby", "conns-title");

  let shown = null; // the list as the server last gave it
  let asking = null; // the connection whose removal is being asked about
  let busy = false;
  let seq = 0; // an answer that comes after the page was closed, or opened again, is dropped

  function fields() {
    const gateway = kind.value === "gateway";
    addressField.hidden = !gateway;
    headerField.hidden = !gateway;
    keyField.hidden = fromEnv.checked;
    variableField.hidden = !fromEnv.checked;
  }

  function emptyForm() {
    for (const input of [address, key, variable, name]) input.value = "";
    for (const input of [fromEnv, plain]) input.checked = false;
    use.checked = true; // one is added to be used; the box is there for the other case
    kind.value = KINDS[0].value;
    header.value = "bearer";
    plainField.hidden = true;
    formProblem.textContent = "";
    fields();
  }

  function showForm(on) {
    form.hidden = save.hidden = !on;
    for (const n of [lead, list, notes]) n.hidden = on;
    offers.hidden = on || !offers.children.length;
    adder.hidden = on || shown?.canChange !== true;
    title.textContent = on ? "Add a connection" : "Connections";
    if (on) say.textContent = problem.textContent = "";
    else emptyForm();
    above.scrollTop = 0;
    below.check();
  }

  const button = (text, label, press) => {
    const b = el("button", { type: "button", text });
    b.setAttribute("aria-label", label);
    b.addEventListener("click", press);
    return b;
  };

  function row(c) {
    const called = displayName(c.name);
    const doing = el("div", { class: "row conns-do" });
    if (asking === c.name) {
      const next = shown.connections.filter((x) => x.builtIn).at(-1); // what the server falls back to: the login, or the cloud set up here
      const no = button("Keep it", `Keep it: ${called}`, () => ask(null, c.name));
      doing.append(el("span", { class: "hint", text: `Remove it? Its key is deleted here. Sessions that run on it go on.${c.inUse && next ? ` New sessions will then use ${displayName(next.name)}.` : ""}` }),
        button("Yes, remove it", `Yes, remove it: ${called}`, () => change(actions.remove(c.name), () => `${called} was removed.${c.inUse && shown.inUse ? ` New sessions now use ${displayName(shown.inUse)}.` : ""}`)), no);
      no.dataset.first = "yes";
    } else {
      if (c.inUse) doing.append(el("span", { class: "conns-now", text: "New sessions use this" }));
      else doing.append(button("Use for new sessions", `Use for new sessions: ${called}`, () => change(actions.use(c.name), `New sessions now use ${called}.`)));
      if (!c.builtIn && shown.canChange) {
        const remove = button("Remove", `Remove: ${called} (asks first)`, () => ask(c.name));
        remove.dataset.remove = c.name;
        doing.append(remove);
      }
    }
    return el("li", { "data-in-use": c.inUse ? "true" : "false" },
      el("div", { class: "conns-what" }, el("h2", { text: called }), el("p", { class: "hint", text: displayName(c.words ?? "") }), c.problem ? el("p", { class: "problem", text: displayName(c.problem) }) : null), doing);
  }

  function offer(o) {
    return el("li", {}, el("p", { class: "conns-what", text: displayName(o.words ?? "") }), el("div", { class: "row conns-do" }, button("Add it", `Add it: a connection that reads ${displayName(o.variable)}`, () => {
      emptyForm();
      kind.value = o.kind;
      address.value = o.address ?? "";
      header.value = o.header ?? "bearer";
      fromEnv.checked = true;
      variable.value = o.variable;
      fields();
      showForm(true);
      save.focus();
    })));
  }

  function draw() {
    const can = shown?.canChange === true;
    list.textContent = "";
    offers.textContent = "";
    for (const c of shown?.connections ?? []) list.append(row(c));
    if (can) for (const o of shown.offers) offers.append(offer(o));
    away.hidden = !shown || can;
    showForm(can && !form.hidden);
  }

  /** Asks before a removal (`which`), or stops asking and goes back to the button that asked. */
  function ask(which, from = null) {
    asking = which;
    draw();
    const all = [...list.querySelectorAll("button")];
    (which ? all.find((b) => b.dataset.first) : all.find((b) => b.dataset.remove === from))?.focus();
  }

  /** What a press asked of the server: the new list and what was done, or its own words why not, in `said`. True when it was done. */
  async function change(asked, done, said = problem) {
    if (busy) return false;
    busy = true;
    const mine = seq;
    problem.textContent = "";
    formProblem.textContent = "";
    say.textContent = "";
    const r = await asked;
    busy = false;
    if (mine !== seq) return false;
    if (!r.ok) {
      said.textContent = displayName(r.error);
      if (r.reason === "plain") plainField.hidden = false;
      return false;
    }
    asking = null;
    shown = r;
    form.hidden = true; // what it held is saved: the list again
    draw();
    say.textContent = typeof done === "function" ? done() : done;
    title.focus(); // the button pressed is gone: the cursor stays on this page
    return true;
  }

  /** From adding one back to the list, with nothing kept of what was typed. */
  function leaveForm() {
    showForm(false);
    adder.focus();
  }
  back.addEventListener("click", () => (form.hidden ? actions.close() : leaveForm()));
  adder.addEventListener("click", () => {
    emptyForm();
    showForm(true);
    kind.focus();
  });
  for (const control of [kind, fromEnv]) control.addEventListener("change", fields);
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (busy) return;
    const gateway = kind.value === "gateway";
    const entry = { kind: kind.value, name: name.value.trim() || undefined, use: use.checked };
    if (gateway) Object.assign(entry, { address: address.value.trim(), header: header.value, allowPlain: plain.checked });
    if (fromEnv.checked) entry.keyFrom = variable.value.trim();
    else entry.key = key.value;
    const plainWasAsked = !plainField.hidden;
    if (await change(actions.add(entry), use.checked ? "Saved. New sessions use it." : "Saved. New sessions do not use it until you choose it.", formProblem)) return;
    if (!plainField.hidden && !plainWasAsked) {
      plain.focus();
      formProblem.scrollIntoView?.({ block: "nearest" }); // the reason with the box, when the window is short
    }
  });

  return {
    node,
    async open(backLabel) {
      if (backLabel) back.title = backLabel;
      const mine = ++seq;
      busy = false;
      shown = null;
      asking = null;
      problem.textContent = "";
      say.textContent = "Reading the connections.";
      showForm(false);
      draw();
      node.hidden = false;
      title.focus();
      const r = await actions.list();
      if (mine !== seq) return;
      say.textContent = "";
      if (!r.ok) return void (problem.textContent = displayName(r.error));
      shown = r;
      problem.textContent = r.problem ? displayName(r.problem) : "";
      draw();
    },
    close() {
      seq++;
      showForm(false); // empties the key's box
      node.hidden = true;
    },
    /** One step back inside the page: out of the form, or keeping the connection whose removal is being asked about, as "Keep it" does. False when
        there is no such step. */
    step() {
      if (busy) return false;
      if (!form.hidden) return (leaveForm(), true);
      if (asking === null) return false;
      ask(null, asking);
      return true;
    },
    get isOpen() {
      return !node.hidden;
    },
  };
}
