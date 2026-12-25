// node:child_process for a browser: there is no program to run. src/ hears what it would on a computer that has none: git is not there.
const missing = (name) => Object.assign(new Error(`there is no ${name} in the demo`), { code: "ENOENT" });
export function execFile(name, args, options, done) {
  setTimeout(() => done(missing(name), "", ""), 0);
}
export function execFileSync(name) {
  throw missing(name);
}
export function spawn(name) {
  throw missing(name);
}
