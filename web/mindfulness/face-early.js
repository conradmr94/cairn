// Mindfulness's typeface, before the page is first drawn. A plain (not module) script in the head, so it runs before the first paint:
// the face chosen last time (localStorage) is set on the root at once, and the page never flashes in another face. The setting
// itself, its three choices and its control are typeface.js; the names here must stay the same as FACES there (a test holds them).
//
// The two faces of their own (Lexend for Reading, OpenDyslexic for Dyslexia) are files in web/mindfulness/fonts/. They are declared
// here, as FontFace, rather than with @font-face in the stylesheet: the stylesheet loads nothing at all (test/themes.test.js T7). A
// face is fetched only when text asks for it, and while it is missing (or if the file is not there) the system face stands in.
(function () {
  var FACES = ["reading", "system", "dyslexia"];
  var KEY = "cairn.mindfulness.typeface";
  var face = "reading";
  try {
    var saved = window.localStorage && window.localStorage.getItem(KEY);
    if (FACES.indexOf(saved) >= 0) face = saved;
  } catch (e) {
    // Storage refused (a private window): the default face.
  }
  document.documentElement.setAttribute("data-face", face);

  // Text size and density (size.js), the same way: set before the first paint, so the page never jumps. The names must stay the
  // same as in size.js (a test holds them).
  var SETS = [["size", "cairn.mindfulness.size", ["small", "medium", "large", "larger"]], ["width", "cairn.mindfulness.width", ["narrow", "medium", "wide", "full"]], ["density", "cairn.mindfulness.density", ["compact", "comfortable", "spacious"]]];
  for (var s = 0; s < SETS.length; s++) {
    try {
      var v = window.localStorage && window.localStorage.getItem(SETS[s][1]);
      if (SETS[s][2].indexOf(v) >= 0) document.documentElement.setAttribute("data-" + SETS[s][0], v);
    } catch (e) {
      // Storage refused: the default.
    }
  }

  if (typeof FontFace !== "function" || !document.fonts) return;
  var dir = "/web/mindfulness/fonts/";
  var files = [
    ["Lexend", "Lexend-Variable.ttf", "truetype", { weight: "100 900", display: "swap" }],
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
