# Security

Undivided starts Claude Code and runs commands on your computer, as you. A fault in it can matter a great deal, so reports are welcome, also when you are not sure.

## Reporting a problem

Please do not open an issue, a discussion or a pull request for a security problem. Report it privately:

1. Open the **Security** tab of [the repository on GitHub](https://github.com/conradmr94/undivided).
2. Choose **Report a vulnerability** and fill in the form. Only the maintainers can read it.

If that button is not there, open an issue that says only that you have a security report and need a private way to send it. Leave out every detail.

It helps to say which version (`undivided --version`) or commit, which system, how it was started (`--host`, `--no-auth`), what you did, and what happened. Use made-up keys and passwords. If a real one was exposed, replace it first and do not send it.

This is a small project. There is no bounty, and no promised time for an answer. You will be told what we find, and credited in the notes for the fix if you want to be.

## Which version is covered

The latest one: the newest release, or the default branch while there is no release. There are no fixes for older versions.

## What Undivided protects, and from whom

Undivided is a web server on your own computer whose page can start an agent, answer its requests, read files in a session's folder and run commands. Whoever can use the page can act as you. So most of the design is about who can use it, and where your credentials go.

### Another web page in your browser

- By default Undivided listens on 127.0.0.1 only.
- It refuses a request whose `Host` is not its own address, which stops DNS rebinding.
- Everything that changes something needs a random token made at each start, and an `Origin` that is Undivided's own. Reading folders, files, past sessions and the list of connections needs the token too.
- It sends no CORS headers, cannot be framed, and its content policy allows only its own scripts and styles. Text from the agent, from files and from commands is put on the page as text, never as markup.

### Another device on your network

- Nothing, unless you start it with `--host`. That needs a password, which is kept as a salted scrypt hash, and guessing is slowed down.
- Keys cannot be added or removed on the page while it is open to the network.
- It is **plain HTTP**. Someone on the way can read everything, the password included. Use it on a network you trust, or behind a proxy that does TLS.
- `--no-auth` switches the login off. Anyone who can reach the port can then run commands as you.

### A folder you open

- Choosing a folder on the page, or looking at its files and changes, must not run anything from it: no hook, no MCP server, no program named in its git config, and no prompt that it has on a schedule.
- A session's file and change panels stay inside its folder, and never show Undivided's own files that hold a key or a password.
- A project's Claude Code settings cannot change which address or credential Undivided gave the session.
- **A project's own programs start only after you said so.** Hooks, MCP servers and settings that run commands start with a session, as you. The same question covers what lets Claude act without asking you (rules in `.claude/settings.local.json`, `allowed-tools` of a command or skill) and prompts that are sent at a set time. When a folder brings any of this, no session starts, resumes or forks there before you have seen what it is and answered. You are asked once for a folder. A folder that you trusted in Claude Code's terminal is not asked about.
- After "Start without them" a session gets your own Claude Code settings and nothing of the project's. What the project brings is then not started by a session.
- What the project's settings hold back still counts then: its rules that refuse a tool or ask first, and `disableRemoteControl`. A rule with a backslash or with brackets inside its brackets is not taken over, nor is any after the first 200 of a file.
- After "Let them start" they work as they do in the terminal. The rules about your keys below hold for the agent's tools and for what Claude Code loads. They do not hold for a program that you let a project start: it can read your keys and send them anywhere.
- A project's settings cannot say where Claude Code keeps its memory. Only your own settings can.
- No session runs in the mode that skips every permission (`bypassPermissions`), also when your own settings name it. The session then starts in the mode that asks, and says so.

### Your keys and your Claude login

- A session is given one credential and the one address it is for. A Claude login does not go to a gateway, and a gateway's key does not go to Anthropic. A gateway that redirects is the exception, and is [listed below](#what-it-does-not-protect-against).
- A key found in your shell is offered, and never used without your saying so.
- Saved keys are in `~/.undivided/connections.json`, readable only by your user. They are never sent to the page, and are taken out of what a session or a command prints where they can be recognised.
- The agent's own tools may not open the files that hold your Claude login, the saved keys, the password's hash, the lines you wrote and your answers about projects' programs. In a session that has those files inside its folder, as one in your home folder does, you are asked about every command.
- A symbolic link in a project can lead a command to the files with your Claude login and your saved keys. Before each command of the agent, Undivided looks through the session's folders, and through folders that your rules or an answer opened, for such a link. While there is one in the session's folders, the page names it and you are asked about every command. In the mode that never asks, each is refused instead. For a folder that was opened, this goes for commands that can leave the session's folders.
- A command that you allowed for good, and that can bring in or move links, such as `git checkout` or `mv`, is asked about again where it could make such a link and a command read through it.
- No session runs while a Markdown file in a `.claude` folder is a link to those files. Claude Code would load a skill, a command or an output style from there and send it to the model. This goes for the `.claude` folder of the project, for one in any folder of the project, for those of the folders the project is in, and for the first working tree when the project is a second one. It also goes for those near a file that a message, a tool or a command's text names. A session that is open is ended when such a link appears.

### A session on claude.ai (beta)

- No session is connected to claude.ai except by a person's press, on a page that says what will be stored and what can then be done there. That page is shown each time. No setting, start, resume, fork or answer connects one, and what was lost is not connected again by itself.
- It cannot be switched on while Undivided is open to the network. Switching it off always works.
- A saved key that is in the conversation, or in what Claude Code kept of the project's other conversations, is named before you connect. Only the name is sent to the page.
- An answer given on claude.ai counts like one given here: a folder that it let Claude into is looked through for links to the private files too.
- Claude's tool that sends a file to claude.ai is asked about every time, also when your settings allow it.
- `/clear` typed in Undivided disconnects first. If that cannot be confirmed, nothing is cleared.

### Answering by accident

A request is answered only by a person, on purpose. No timer answers one, typing does not, and a request that has just appeared takes no answer for a moment. A way to make the page say yes that the person did not mean is a security problem, and we want to know of it.

A way around any of the rules above is a vulnerability, unless it is one of the limits listed next. Please report it.

## What it does not protect against

These are known, and mostly the same as using Claude Code in a terminal:

- **The agent itself.** Commands you allow run as you. Undivided shows you the request and is not a sandbox.
- **A project's own hooks and MCP servers, once you let them start.** They are programs. No search for links can stop one from reading your keys. Say "Start without them" in a project you do not know.
- **What a project changes after you answered.** The answer is for the folder, as in Claude Code's terminal, and not for what was in it that day. A hook that comes with a later `git pull` starts without another question. The same goes for a folder you trusted in the terminal. While a session is open, programs that are new in its folder are not asked about either: Claude Code may take them up by itself.
- **A skill further down in a project.** Claude Code loads skills from a subfolder when a file near them is opened. One that brings a hook is not in the list you are shown when nothing else in the project starts anything.
- **A program already running as you.** It can read your files, the saved keys among them, and could run `claude` itself.
- **Another user of the same computer.** Without `--host` there is no login, and anyone who can open 127.0.0.1 on that computer can use the page as you. Do not run Undivided on a computer you share with people you do not trust.
- **Commands and hooks reading a key.** Claude Code has to have the session's key, and what it starts may be able to see it. A command you allow can also read the files your login and keys are in. Use a key with a spending limit.
- **A gateway that redirects.** When a gateway answers with a redirect to another address, Claude Code follows it, and a key sent as `x-api-key` goes along. A key sent as `Authorization: Bearer` does not, so choose that where the gateway takes both.
- **Another way to a key file.** The agent's tools are kept from the files that hold your keys and your login by where those files are, and by a search for symbolic links that lead there. These ways round that are not caught:
  - A hard link, which is a second name for the same file. The agent can open it like any other. Git cannot carry one.
  - A link that is made after the search. A program of yours can make one, and so can a command you allowed that runs a project's own code, such as `npm install`, `make` or a script, or an agent of a workflow you allowed. Another command that already runs, or the rest of the same one, can then follow it.
  - A command you allow. It can follow a link too.
  - A custom command of a project that puts a file's path together only from words you give it (`@$0/$1`), when a link in the project leads to another folder with a harmful `.claude` in it.
  - A `.claude` folder further down when the session has your key files inside its folder, as one in your home folder has. There Undivided looks near the files that a message or a tool names, and in the folders above them, and not in every folder.
- **A very large project.** When it cannot be looked through for links in four seconds, or has more than about 300,000 folders and links, commands are asked about. Those that are known to follow no link, such as `ls` and `git status`, go on as before. With `.claude` folders that are too large to look through, no session runs. When the folders of a project cannot all be looked through for `.claude` folders in 25 seconds, the session goes on and says so. In a project of more than about 300,000 folders, a new `.claude` folder can go unseen for a minute, unless a message or a tool names a file near it.
- **A key in another form.** One that is broken up by other characters, or encoded, may still show. Claude Code's own transcripts are not cleaned.
- **A session you connected to claude.ai.** Anthropic stores a copy of the conversation, with everything commands printed and files that were read. Anyone signed in to your Claude account can write to Claude in it, answer its requests, change its mode, and read any file in its folder, `.env` files too. They can also read what Claude Code keeps of the project: your earlier conversations in it, long outputs, and Claude's notes. Undivided cannot see a file being read from there, and cannot take a secret out of what Claude Code uploads. The copy stays until you delete it on claude.ai. The [guide](docs/guide.md#continue-on-claudeai-beta) has the rest.
- **Settings managed by an administrator.** They stand above everything Undivided sets.
- **What Claude Code, a gateway or a cloud does** with what a session sends them.
- **The key file is not encrypted**, and is not in the system's keychain.

The [guide](docs/guide.md#what-is-sent-where) has the detail on credentials. The comments at the top of `src/session/server.js`, `src/connections.js` and `src/session/changes.js` say how each rule is kept.
