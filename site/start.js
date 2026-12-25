// The first module of the page of "try it in the browser": it puts the stand-in for the server (server.js) in place before the interface's own
// main.js asks for anything. index.html, made by tools/build-site.js, loads the two in this order.
import { startDemoServer } from "./server.js";
import { sayDemo } from "./note.js";

const demo = startDemoServer();
globalThis.fetch = demo.fetch;
globalThis.EventSource = demo.EventSource;

// A reload starts afresh, so an address that names a session of the last time names nothing now: the page begins at its list of projects. So it
// does when the browser's Back leads to such an address.
const home = () => history.replaceState(null, "", location.pathname);
if (location.search) home();
addEventListener("popstate", () => {
  const session = new URLSearchParams(location.search).get("s");
  if (session && !demo.knows(session)) home();
});

sayDemo(document);
