# Undivided

Undivided is a calm interface for building with Claude Code, on your own computer, in your browser. It shows you one project at a time, says in plain words what the agent is doing, and calls you only when it needs an answer.

![Undivided: one sentence saying what the agent is doing, above a dark horizon](docs/images/hero.png)

You can run as many agents at once as you like, and the more you run, the more ways there are for your attention to go. Undivided is built around noticing that, and beginning again. We call it mindful development. The [guide to the practice](docs/mindful-development.md) is useful with or without this app.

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

Then start it. It opens your browser, and you can close the terminal:

```bash
undivided
```

To look around first, with made-up projects and a fake agent, and with nothing sent to Claude:

<!-- check: --demo is being built -->
```bash
undivided --demo --port 4399
```

`undivided stop` stops it (add `--port 4399` for the demo). The [guide](docs/guide.md) has the rest.

## Five moments

<!-- check: the five moments as the spec has them; they are being built -->
- **Arriving.** Come back to a project after some hours and you get the line you left for yourself, what you had asked, and how it ended.
- **Being in it.** One project fills the window. What the agent is doing now has a line of its own, and its finished steps fold away.
- **Waiting.** One key leaves a single sentence and a light on the horizon. The work comes back when the agent needs you or is done.
- **Answering.** You see what it wants to do, the exact command or diff, and what has not happened yet. Typing a message never answers a request.
- **Leaving.** It says where things stand and keeps one line for next time. Nothing in the session changes.

And when you have been elsewhere for a while, it says what you were here for and what has happened since. That is the whole practice: notice, and begin again.

The design follows published work on attention and interruption where there is some, and says so where there is none: see the [references](docs/references.md).

## What it runs on

Your Claude Code login, as in the terminal. Or a key you add: Anthropic, OpenRouter, or another gateway that speaks Anthropic's format. Bedrock, Vertex AI and Foundry work as Claude Code is already set up for them. You choose, the page says in words which one a session runs on, and a key goes only to its own address. [Connections](docs/guide.md#connections) says where keys are kept and what is not covered.

Your settings, hooks, MCP servers, skills and subagents work as they do in the terminal. Undivided changes what you see and leaves the agent's work alone.

## What it does not do

- No streaks, scores, focus timers, breathing exercises or quotes. No claim that it improves your focus or your health.
- No account, no telemetry, and no network calls of its own. Sessions go where Claude Code sends them.
- It is not an orchestrator or an agent of its own. It is an interface to the one you have.

## Status

This is early software. What to know before you rely on it:

- It is developed and tested on Linux. We have not tested it on macOS or Windows. On Windows the terminal panel does not run commands, and `undivided stop` ends sessions without closing them cleanly.
- The OpenRouter connection is tested against a stand-in server. It has not been tried with a real key.
- It has been tested in Chromium only, and not with a screen reader.
- It supports Claude Code only.
- It listens on this computer alone unless you ask otherwise. Opening it to [other devices](docs/guide.md#using-undivided-from-another-device) uses plain HTTP, and the guide says what that risks.

## Taking part

[CONTRIBUTING.md](CONTRIBUTING.md) has how to run it and the rules the design holds to. Report security problems as [SECURITY.md](SECURITY.md) describes, not in an issue. What changed is in the [changelog](CHANGELOG.md).

## Licence

[Apache-2.0](LICENSE). The bundled fonts have their own licences, beside them in [web/mindfulness/fonts](web/mindfulness/fonts).
