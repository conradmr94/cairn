// What a rule that would be saved is called (describeSuggestions in src/adapter/answers.js): never narrower than it is.
import { test } from "node:test";
import assert from "node:assert/strict";
import { describeSuggestions } from "../src/adapter/answers.js";

const words = (...rules) => describeSuggestions([{ type: "addRules", rules: rules.map(([toolName, ruleContent]) => ({ toolName, ruleContent })), behavior: "allow", destination: "localSettings" }]).shown[0].label.replace("Always allow ", "");

test("a rule with a star says that it is for more than one command", () => {
  // As the Claude Code that comes with the Agent SDK writes them (2.1.337, 2.1.358), and as it did before.
  assert.equal(words(["Bash", "npm test *"]), 'commands starting with "npm test"');
  assert.equal(words(["Bash", "npm test:*"]), 'commands starting with "npm test"');
  assert.equal(words(["Bash", "npm run *"], ["Bash", "node x.js"]), 'commands starting with "npm run" and the command "node x.js"');
  assert.equal(words(["Bash", "rm -rf build/*"]), 'commands that match "rm -rf build/*", where * stands for anything');
  assert.equal(words(["Bash", "git * main"]), 'commands that match "git * main", where * stands for anything');
  assert.equal(words(["Bash", "git * push *"]), 'commands that match "git * push *", where * stands for anything');
  for (const all of ["*", ":*", undefined, ""]) assert.equal(words(["Bash", all]), "any command");
  assert.equal(words(["PowerShell", "npm test *"]), 'commands starting with "npm test"');
});

test("the rule for moving files while edits are accepted is not shown as a command", () => {
  const rule = (destination) => describeSuggestions([{ type: "addRules", rules: [{ toolName: "Bash", ruleContent: "mv files and folders in Accept edits this session" }], behavior: "allow", destination }]).shown[0];
  assert.equal(rule("session").label, "Always allow moving and renaming files in this session's folders (mv), while file edits are accepted without asking");
  assert.equal(rule("session").where, "this session only");
  assert.match(rule("localSettings").label, /^Always allow the command "mv files/, "anywhere else it is a rule like any other");
});

test("one command is one command", () => {
  assert.equal(words(["Bash", "npm test"]), 'the command "npm test"');
  assert.equal(words(["Bash", "echo \\*"]), 'the command "echo \\*"', "a star after a backslash is only a star");
});

test("a rule for a folder says so, and any other is shown as it is", () => {
  assert.equal(words(["Read", "//home/me/other/**"]), "reading everything in /home/me/other");
  assert.equal(words(["Read", "~/other/**"]), "reading everything in ~/other");
  assert.equal(words(["Edit", "//srv/a/**"]), "changing everything in /srv/a");
  assert.equal(words(["Read", "//srv/*/b/**"]), "Read (//srv/*/b/**)");
  assert.equal(words(["Read", "/src/x.js"]), "Read (/src/x.js)");
  assert.equal(words(["WebFetch", "domain:example.org"]), "fetching from example.org");
  assert.equal(words(["Edit", undefined]), "Edit");
});
