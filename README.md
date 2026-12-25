# Undivided

Undivided is a calm interface for building with Claude Code, on your own computer, in your browser. It shows you one project at a time, says in plain words what the agent is doing, and calls you only when it needs an answer.

![Waiting in Undivided after twelve minutes: one sentence says what the agent is doing, under it is the line the person wrote for themselves, and there is a light on a dark horizon. The agent and the project in the picture are made up.](docs/images/hero.png)

<details>
<summary>A silent film of it, 35 seconds long. It starts to move when you open this.</summary>

The page itself, with the made-up projects and agent of `--demo`. Time is left out between the shots: the wait in the quiet view was twelve minutes. The film begins again at its end. Close this to put it away.

![A film in eleven shots. The list of projects: harbor-map and tide-journal are at work. In harbor-map, the agent is running a command. The quiet view, at the start and after three, six, nine and twelve minutes, with the light on the horizon a little higher each time. The agent wants to run a command, and the page shows it and says that it has not run yet. It is allowed, and the agent says what it did. On the way out a line is written for next time: "Look at three charts by eye". The list of projects again, with that line beside harbor-map. The agent and the projects in the film are made up.](docs/images/film.webp)

</details>

You can run as many agents at once as you like, and the more you run, the more ways there are for your attention to go. Undivided is built around noticing that, and beginning again. We call it mindful development. The [guide to the practice](docs/mindful-development.md) is useful with or without this app.

<!-- LAUNCH: once the browser demo is hosted (`node tools/build-site.js <folder>` builds it), put its address in the next line and take the line out of this comment.
[Try it in your browser](ADDRESS): made-up projects and a made-up agent. Nothing to install, and nothing is sent anywhere.
-->

## Install

You need Node.js 20 or newer, and either Claude Code signed in on this computer or an [API key](docs/guide.md#connections).

<!-- LAUNCH: once `undivided` is on npm, replace everything from here to the end marker with:
```bash
npm install -g undivided
```
-->
Undivided is not on npm yet. Until this page says it is, install it from source:

```bash
git clone https://github.com/conradmr94/cairn.git undivided
```

```bash
cd undivided && npm install && npm link
```
<!-- LAUNCH: end marker -->

This takes about 480 MB on disk, most of it the copy of Claude Code that the Agent SDK brings with it.

Then start it. It opens your browser, and you can close the terminal:

```bash
undivided
```

To look around first, with made-up projects and a fake agent, and with nothing sent to Claude:

```bash
undivided --demo --port 4399
```

`undivided stop` stops it (add `--port 4399` for the demo). The [guide](docs/guide.md) has the rest.

## Five moments

- **Arriving.** Come back to a project after some hours and you get the line you left for yourself, what you had asked, and how it ended.
- **Being in it.** One project fills the window. What the agent is doing now has a line of its own, and its finished steps fold away.
- **Waiting.** `Ctrl+,` leaves a single sentence and a light on the horizon. The work comes back when the agent needs you or is done.
- **Answering.** You see what it wants to do, the exact command or diff, and what has not happened yet. Typing a message never answers a request.
- **Leaving.** It says where things stand and keeps one line for next time. Nothing in the session changes.

And when you have been elsewhere for a while, it says what you were here for and what has happened since.

![Answering in Undivided: the page says that the agent wants to change slack.ts, shows the lines that would go and the ones that would come, and says that nothing has changed yet. Allow and Deny stand under it. The agent and the project in the picture are made up.](docs/images/answer.png)

The design follows published work on attention and interruption where there is some. The [references](docs/references.md) name it, and list [what rests on no evidence](docs/references.md#what-rests-on-no-evidence).

## What it runs on

Your Claude Code login, as in the terminal. Or a key you add: Anthropic, OpenRouter, or another gateway that speaks Anthropic's format. Bedrock, Vertex AI and Foundry work as Claude Code is already set up for them. You choose, and the page says in words which one a session runs on. Undivided gives Claude Code one credential, and the one address it is for. [Connections](docs/guide.md#connections) says where keys are kept, and what this does not cover.

Your settings, hooks, MCP servers, skills and subagents work as they do in the terminal. A project that brings hooks or MCP servers of its own is asked about once, before any of them starts. Undivided changes what you see and leaves the agent's work alone.

## What it does not do

- No streaks, scores, focus timers, breathing exercises or quotes. No claim that it improves your focus or your health.
- No account, no telemetry, and no network calls of its own. Sessions go where Claude Code sends them. If you connect a session to claude.ai, Claude Code also stores that conversation there. That is off until you switch it on, one session at a time.
- It is not an orchestrator or an agent of its own. It is an interface to the one you have.

## Status

This is early software. What to know before you rely on it:

- It is developed and tested on Linux. We have not tested it on macOS or Windows. On Windows the terminal panel does not run commands, and `undivided stop` ends sessions without closing them cleanly.
- The OpenRouter connection is tested against a stand-in server. It has not been tried with a real key.
- [Continuing a session on claude.ai](docs/guide.md#continue-on-claudeai-beta) is a beta. It is tested with the real Claude Code against stand-in servers, and has not been tried with the real claude.ai.
- It has been tested in Chromium only, and not with a screen reader.
- It supports Claude Code only. Codex is on the roadmap, with no date.
- It listens on this computer alone unless you ask otherwise. Opening it to [other devices](docs/guide.md#using-undivided-from-another-device) uses plain HTTP, and the guide says what that risks.

## Taking part

[CONTRIBUTING.md](https://github.com/conradmr94/cairn/blob/HEAD/CONTRIBUTING.md) has how to run it and the rules the design holds to. Report security problems as [SECURITY.md](SECURITY.md) describes, not in an issue. What changed is in the [changelog](CHANGELOG.md).

## Licence

[Apache-2.0](LICENSE). The bundled fonts have their own licences, beside them in [web/mindfulness/fonts](web/mindfulness/fonts).
