// Mindfulness's typeface, before the page is first drawn. A plain (not module) script in the head, so it runs before the first paint:
// the face chosen last time (localStorage) is set on the root at once, and the page never flashes in another face. The setting
// itself, its three choices and its control are typeface.js; the names here must stay the same as FACES there (a test holds them).
//
// The faces of their own (Lexend and Literata for Reading, OpenDyslexic for Dyslexia) are files in web/mindfulness/fonts/. They are declared
// here, as FontFace, rather than with @font-face in the stylesheet: the stylesheet loads nothing at all (test/themes.test.js T7). A
// face is fetched only when text asks for it, and while it is missing (or if the file is not there) the system face stands in.
(function () {
  var FACES = ["reading", "system", "dyslexia"];
  var KEY = "undivided.typeface";
  var face = "reading";
  var saved = kept(KEY);
  if (FACES.indexOf(saved) >= 0) face = saved;
  document.documentElement.setAttribute("data-face", face);

  // Light, text size, width and density (size.js), the same way: set before the first paint, so the page never jumps. The names must stay the
  // same as in size.js (a test holds them).
  var SETS = [["light", "undivided.light", ["auto", "dark", "day"]], ["size", "undivided.size", ["small", "medium", "large", "larger"]], ["width", "undivided.width", ["narrow", "medium", "wide", "full"]], ["density", "undivided.density", ["compact", "comfortable", "spacious"]]];
  for (var s = 0; s < SETS.length; s++) {
    var v = kept(SETS[s][1]);
    if (SETS[s][2].indexOf(v) >= 0) document.documentElement.setAttribute("data-" + SETS[s][0], v);
  }

  // The width of the panel beside the conversation (grip.js) is only brought over here: grip.js reads it when the page is built.
  kept("undivided.side");

  // What is kept under `key`, or null. A setting kept under the name Undivided had before (cairn.mindfulness.*) is brought over once: it is
  // used when there is none under its own name, written there, and the old one is removed, so that a setting put back to its default later
  // stays so. Storage refused (a private window): null, the default; if only the writing is refused, the old one is used and stays.
  function kept(key) {
    var value = null;
    try {
      var store = window.localStorage;
      var before = key.replace("undivided.", "cairn.mindfulness.");
      value = store.getItem(key);
      var old = store.getItem(before);
      if (old === null || old === undefined) return value;
      if (value === null) {
        value = old;
        store.setItem(key, old);
      }
      store.removeItem(before);
    } catch (e) {
      // what was read so far stands
    }
    return value;
  }

  if (typeof FontFace !== "function" || !document.fonts) return;
  var dir = "/web/mindfulness/fonts/";
  var files = [
    ["Lexend", "Lexend-Variable.ttf", "truetype", { weight: "100 900", display: "swap" }],
    ["Literata", "Literata-Variable.woff2", "woff2", { weight: "200 900", display: "swap" }],
    ["OpenDyslexic", "OpenDyslexic-Regular.woff2", "woff2", { weight: "400", display: "swap" }],
    ["OpenDyslexic", "OpenDyslexic-Bold.woff2", "woff2", { weight: "700", display: "swap" }],
  ];
  for (var i = 0; i < files.length; i++) {
    try {
      var f = new FontFace(files[i][0], "url(" + dir + files[i][1] + ") format(\"" + files[i][2] + "\")", files[i][3]);
      f.loaded.catch(function () {}); // a file not there yet: the system face stands in, and nothing is said about it
      document.fonts.add(f);
    } catch (e) {
      // A browser without FontFace descriptors: the system face.
    }
  }
})();
