// Where the kit's session parts sit on Plain's page. Plain's page (index.html) holds its own shell: the app row, the list of
// sessions, the page that says no session is open, and the session's box (#session), empty. The parts are the kit's
// (web/kit/session.js buildSession); Plain puts each where it has always been: the banners at the top of the page, above the app
// row, and the rest in the session's box, in the order of the page.
import { buildSession } from "../kit/session.js";

/**
 * Places the session's parts on Plain's page (the kit's startKit calls this with the parts it built); returns them. Without parts,
 * builds them first, as a page that has no kit entry would.
 * @param {Document} document
 * @param {ReturnType<typeof buildSession>} [parts]
 */
export function placeSession(document, parts = buildSession(document)) {
  document.body.prepend(parts.error, parts.notice, parts.heldq);
  document.getElementById("session").append(
    parts.bar, parts.pastBar, parts.watchBar, parts.agents, parts.status, parts.statusSay, parts.limits, parts.acts, parts.changes,
    parts.log, parts.queue, parts.request, parts.composer,
  );
  return parts;
}
