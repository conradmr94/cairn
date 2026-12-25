# Changelog

What changed for the people who use Undivided, newest first.

## 0.2.0 (not released yet)

The first version under this name. It was called cairn before. If you used it then, see [the guide](docs/guide.md#if-you-used-it-under-its-earlier-name).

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
- Beta: one session at a time can be connected to claude.ai, to go on with it in a browser or in the Claude app. It is off until you press **Connect**, on a page that says what is stored there and what can be done from there. See [the guide](docs/guide.md#continue-on-claudeai-beta).

### Safety

- Typing can no longer answer a request: a single letter counts only when no other letter comes just before or just after it.
- A double click on **Back to the request** could press **Allow**, which then stood under the pointer. A request that comes back into sight now takes no answer for half a second, as a new one does.
- A Claude login no longer goes to a gateway that is set in the shell or in a project's settings.
- Changed: a gateway address in your own settings with no key for it now stops the start, with an explanation.
- The agent's own tools may no longer open the files that hold your Claude login and the saved keys. In your home folder, every command is asked about.
- A symbolic link in a project could lead the agent to those files without a request. Every command is now asked about while a project has such a link, and no session runs while a Markdown file in a `.claude` folder, anywhere in the project or above it, is one. [SECURITY.md](SECURITY.md#what-it-does-not-protect-against) says what is not caught.
- A project's own hooks, MCP servers and settings that run commands no longer start unasked. The first session in such a folder shows what they are and asks once; you can also start without them. A folder you trusted in Claude Code's terminal is not asked about. See [the guide](docs/guide.md#a-projects-own-programs).
- A project's settings can no longer say where Claude Code keeps its memory. That could open the folder with the saved keys, or send your login with the first message.
- Changed: no session runs in the mode that skips every permission. When your own settings name `bypassPermissions`, the session starts in the mode that asks, and says so.
- A command in your Claude Code settings that adds headers to requests (`customHeadersHelper`) is not run, because a header made for one gateway could go to another. A session on the Claude login or a cloud says so. A gateway that needs those headers refuses the session.
- The changes panel no longer runs programs that a repository names through submodules or oddly named filters.

### Added

- Connections: sessions can run on an Anthropic API key, OpenRouter or another gateway, as well as the Claude login. `undivided connect` manages them in a terminal.
- A first start says what to do when there is no login, no session, no git, or an old Node.
- The changes panel works with git from version 2.20 on.
- [Mindful development](docs/mindful-development.md), a guide to the practice, and [SECURITY.md](SECURITY.md) and [CONTRIBUTING.md](https://github.com/conradmr94/undivided/blob/HEAD/CONTRIBUTING.md).

### Changed with Claude Code 2.1.358

Undivided brings its own copy of Claude Code, and this one asks more often than those before it:

- Some commands that only read are asked about, where they used to run: those with a variable, a comment or a second line in them, such as `echo $HOME`. In the mode that never asks they are refused. A rule of your own that allows them still counts.
- Moving or renaming a file with `mv` is asked about while file edits are accepted. The request has a choice that allows it for the rest of the session.

### Repaired on the page

- On the page of projects, the first project is whole in a low window in the largest words, where it was partly faded.
- **Close the day** reads again where each project stands when you open it. Just after the page was opened it could say that nothing had been asked, or that nothing was worked on today.
- **Stop** in the terminal panel says so when the command was not stopped.
- After a rewind, files that Claude Code left as they were are called files. They were all called links, also those it had no safe copy of.

### Renamed and removed

- The command is `undivided`, and its files are in `~/.undivided`. The password for other devices and the look of the page are brought over.
- The `--theme` option and the choice of themes are gone. There is one design.
- The painted pictures on the projects page are gone, and so is the choice between them.

## Before 0.2.0

Never released as a version. It began on 2026-12-08 as cairn, an interface for Claude Code, and gained sign-in from other devices on the network on 2026-12-11.
