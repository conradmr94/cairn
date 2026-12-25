# Changelog

What changed for the people who use Undivided, newest first.

## 0.2.0 (not released yet)

The first version under this name. It was called cairn before. If you used it then, see [the guide](docs/guide.md#if-you-used-it-under-its-earlier-name).

<!-- check: the lines from "A new page" to the end of that list are from the design, and were being built when this was written -->

### A new page

- One design for every screen: one thing to read, a line to write on, and small words under it. Dark or daylight; it follows the computer until you choose.
- The projects page says by name who needs an answer and who is at work, and what each project is doing and for how long.
- Arriving after some hours shows the line you left, what you had asked and how it ended.
- You can name the one thing you are here to do. It stays in view, and is never sent to the agent.
- A quiet view for waiting, with one sentence. A bell and a desktop notification, both off until you turn them on, and only for requests that need an answer.
- A request says what will happen, shows the exact command or the change with the lines around it, and marks the agent's own words as the agent's. You can say no with a reason.
- Leaving says where a project stands and keeps one line for next time. "Close the day" does it for every project you were in today.
- Coming back to the window after a while says what you were here for and what has happened since.
- Four short pieces to read, if you want one.
- `--demo` opens made-up projects with a fake agent.

### Safety

- Typing can no longer answer a request: a single letter counts only when no other key comes just before or just after it. <!-- check -->
- A Claude login no longer goes to a gateway that is set in the shell or in a project's settings. <!-- check: against the fixes for the second security review -->
- Changed: a gateway address in your own settings with no key for it now stops the start, with an explanation.
- The changes panel no longer runs programs that a repository names through submodules or oddly named filters.

### Added

- Connections: sessions can run on an Anthropic API key, OpenRouter or another gateway, as well as the Claude login. `undivided connect` manages them in a terminal.
- A first start says what to do when there is no login, no session, no git, or an old Node.
- The changes panel works with git from version 2.20 on.
- [Mindful development](docs/mindful-development.md), a guide to the practice, and [SECURITY.md](SECURITY.md) and [CONTRIBUTING.md](CONTRIBUTING.md).

### Renamed and removed

- The command is `undivided`, and its files are in `~/.undivided`. The password for other devices and the look of the page are brought over.
- The `--theme` option and the choice of themes are gone. There is one design.
- The painted pictures on the projects page are gone, and so is the choice between them. <!-- check -->

## Before 0.2.0

Never released as a version. It began on 2026-12-08 as cairn, an interface for Claude Code, and gained sign-in from other devices on the network on 2026-12-11.
