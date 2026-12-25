# Contributing

Thank you for looking. Bug reports, fixes and corrections to the text are all welcome. For anything that changes how a screen looks or behaves, please open an issue first, so that nobody builds something this project would have to turn down.

Security problems go through [SECURITY.md](SECURITY.md), not an issue. The [code of conduct](CODE_OF_CONDUCT.md) applies everywhere here.

## Running it

You need Node.js 20 or newer. There is no build step.

```bash
npm install
```

```bash
node undivided.js --fake --foreground --port 4399
```

`--fake` runs it on a fake agent: no login, no network, nothing sent to Claude. Edit a file under `web/` and reload the page. For a change under `src/`, stop it with Ctrl-C and start it again.

## Checking a change

```bash
npm run ci
```

This runs every test, then packs Undivided, installs it into an empty folder and starts it there. It all happens on your computer. Nothing runs on GitHub, so please run it before you send a change, and say in the pull request that it passed and on which system.

- `npm test -- test/kit.test.js` runs one file.
- `test/layout.test.js` and `test/layout-overlap.test.js` look at the page in a real browser. They need [Playwright](https://playwright.dev) with its Chromium on your computer, and are passed over without it. If you change a stylesheet, please have them run.
- A change in behaviour comes with a test that fails without it.
- Do not weaken or skip a test to make it pass. If the rule itself has changed, rewrite the test to prove the new one, and say so.
- Tests use made-up keys and servers on 127.0.0.1. They never use a real login or send a real prompt. Yours should not either.
- If the change can be seen, look at it: in the dark and in daylight, at phone width, with the keyboard alone, and with reduced motion. We have not tested on macOS, Windows, Safari or Firefox, or with a screen reader, so a careful report from any of those is as useful as code.

## Where things are

| Folder | What is in it |
| --- | --- |
| `undivided.js` | The command |
| `src/adapter/` | Claude Code, through its Agent SDK, and the fake agent |
| `src/session/` | The local server and what it serves: sessions, files, changes, the terminal |
| `src/connections.js` | What a session runs on, and where a key may go |
| `web/kit/` | The parts of the page that do not depend on its look, among them the rules for answering a request |
| `web/mindfulness/` | The page itself: a module and a stylesheet for each part |
| `docs/` | The guide, the practice, the references |
| `site/`, `tools/` | The demo for a browser alone, which `tools/build-site.js` builds, and the scripts behind `npm run` |

Each file begins with a comment that says what it does and what it promises. Keep it true.

## What the design holds to

These are not up for change in a pull request. They are what the project is.

1. **Going in or out of a project changes nothing in the session.** Neither does any other way of looking at it.
2. **Only a request that needs an answer may interrupt.**
3. **A request is answered only on purpose.** Typing never answers one. Nothing offers Allow while part of the request is out of sight without saying so.
4. **It says what is true, in words.** Colour and light may say it too, never alone. What the agent says is marked as the agent's.
5. **Text has a contrast of at least 7:1** against whatever is behind it.
6. **Everything works from the keyboard.**
7. **Nothing loops.** Light may change over minutes. With reduced motion, nothing moves.
8. **No network calls of its own.** No telemetry, no fonts or scripts from elsewhere, no update check. Nothing connects a session to claude.ai except a person's confirmed press.
9. **No new runtime dependencies, and no build step.** What is served is what is in the repository.
10. **The content policy stays strict,** and the page is made with `createElement` and `textContent`, never from strings of markup.
11. **What a person writes for themselves is theirs.** It stays on their computer and is never sent to the agent.
12. **No claim without a source.** If a behaviour rests on published work, add it to [docs/references.md](docs/references.md). If it does not, say so there, under [What rests on no evidence](docs/references.md#what-rests-on-no-evidence).

## What is out of scope, and why

- **Streaks, scores, badges, focus timers.** They turn attention into something to win, and give you one more thing to look at.
- **Breathing exercises, quotes, music or scenery offered as an aid to focus.** The evidence we looked at for exercises, music and scenery [did not hold up](docs/references.md#how-strong-the-evidence-is), and this is a tool for work.
- **Analytics of the person using it,** even if kept on their own computer.
- **Orchestration.** Undivided shows the sessions you have. It does not plan, route or start work by itself.
- **Changing the agent.** No hidden prompts, no rewriting of what you send or what comes back. (Saved keys are taken out of what is shown.)
- **Themes.** There is one look, dark or in daylight. A few settings for legibility are part of it.
- **Hosting it for other people.** It is for one person, on their own computer.

Support for agents other than Claude Code is not ruled out, and Codex is on the roadmap. It is a large change, so open an issue before you start.

## Writing

Words are part of the interface. Short plain sentences, for an adult who is busy. No exclamation marks, no emoji, no cheerfulness about errors: say what happened and what to do. Say what the page knows, and not more. No em dashes.

## Sending it

- One change per pull request, with a few lines on what it changes for the person using it and why.
- If an agent wrote some of it, that is fine here of all places. Read it before you send it, and be ready to explain it as your own.
- What you send is licensed under the project's licence, [Apache-2.0](LICENSE).
