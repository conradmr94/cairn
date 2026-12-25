// What this page is, said once and in one place: a demo, with nothing sent anywhere, and where Undivided itself is. The address is the
// repository's in package.json; tools/build-site.js puts it in the page. Its look is note.css.
export function sayDemo(document) {
  const link = document.createElement("a");
  link.href = document.querySelector('meta[name="undivided-repository"]').content;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.textContent = "Get Undivided";
  const note = document.createElement("p");
  note.className = "demo-note";
  note.append("A demo with a made-up agent. Nothing is sent anywhere. ", link);
  document.body.append(note);
}
