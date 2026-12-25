// The kit's (web/kit/): what the session's own controls ask of the store, the same in every theme. Sending the message box,
// stopping the turn, answering a request (only ever from the kit's request part, after its guard: see session.js answerNow), and
// the mode, model and effort selects. A theme spreads these into the actions it hands createSessionView, and adds its own
// (starting, opening and closing sessions, its navigation).
import { sendable } from "./composer.js";

/**
 * @param {{ getState(): object, meta: { get(): object, clearError(): void }, commands: object }} store
 * @param {() => ReturnType<import("./session.js").createSessionView>} view the session view these act for (asked at each call)
 */
export function sessionActions(store, view) {
  const stateNow = () => store.getState();
  let sending = false;

  return {
    /**
     * Send what is in the message box, with the images attached to it. The words go back into the box and the images stay
     * if the server will not take it; both are cleared only once it has been accepted. The reason is shown next to the box.
     */
    async send() {
      if (sending) return;
      const v = view();
      const box = v.prompt;
      const text = box.value;
      if (!sendable(text, v.attachedCount())) return;
      sending = true;
      try {
        v.clearProblem();
        box.value = ""; // at once: whatever is typed from now on is the next message
        v.boxEmptied();
        let taken;
        try {
          taken = await v.takeImages();
        } catch (e) {
          v.restoreText(text);
          v.showProblem(e.message);
          return;
        }
        const r = await store.commands.prompt(text, { images: taken.images });
        if (r.ok) v.sent(taken.ids);
        else {
          v.restoreText(text); // not sent: the words come back, in front of anything typed since
          v.showProblem(r.error);
          store.meta.clearError(); // said next to the box already
        }
      } finally {
        sending = false;
      }
    },

    async stop() {
      const v = view();
      if (!v.turnActive()) return;
      v.markStopping(); // acknowledged at once, before the server answers
      const r = await store.commands.interrupt();
      if (!r.ok) v.clearStopping();
    },

    async answer(requestId, answer) {
      // Only the kit's request part calls this, and only after its guard has let the answer through.
      const r = await store.commands.answer(requestId, answer);
      if (!r.ok) view().answerFailed(requestId, r.late === true);
    },

    async setMode(mode) {
      if (!(await store.commands.setMode(mode)).ok) view().resyncControls();
    },

    async setModel(model) {
      // Keep the effort when the new model offers it; otherwise let the model's own default stand.
      const efforts = store.meta.get().capabilities?.models?.find((m) => m.id === model)?.efforts ?? [];
      const keep = efforts.includes(stateNow().effort) ? stateNow().effort : undefined;
      if (!(await store.commands.setModel(model, keep)).ok) view().resyncControls();
    },

    async setEffort(effort) {
      const model = stateNow().model;
      if (!model || !effort) return view().resyncControls();
      if (!(await store.commands.setModel(model, effort)).ok) view().resyncControls();
    },
  };
}
