# Undivided: setup and reference

How to set Undivided up, use it, and know what it does with your keys and your computer. For what it is, see the [README](../README.md). For the way of working it is built around, see [Mindful development](mindful-development.md).

- [Setting up](#setting-up-on-a-new-computer)
- [Using it](#using-it)
- [The `undivided` command](#the-undivided-command)
- [Connections](#connections): what a session runs on, and where your key goes
- [Using Undivided from another device](#using-undivided-from-another-device)
- [Continue on claude.ai (beta)](#continue-on-claudeai-beta)
- [Privacy](#privacy)
- [Development](#development)

## Setting up on a new computer

Undivided holds nothing about one person or one machine: no account, path or key is in the repository. It drives whichever Claude Code login is on the computer it runs on, so a different computer with a different account works the same way.

You need:

- **Node.js 20 or newer** (`node -v`).
- **Claude Code, signed in** with the account you want to use. Install it, run `claude` once in a terminal, and sign in there (`/login`). Undivided uses that login and never asks for your Claude account. An API key or a gateway works too: see [Connections](#connections).
- **Linux, macOS or Windows** on x64 or arm64 (the Claude Agent SDK ships its own copy of Claude Code for those). Undivided is tested on Linux. We have not tested it on macOS or Windows.

Undivided is not on npm yet, so install it from source: <!-- LAUNCH: npm install -g undivided -->

```bash
git clone https://github.com/conradmr94/cairn.git undivided
```

```bash
cd undivided && npm install
```

That takes about 480 MB on disk, most of it the copy of Claude Code that the Agent SDK brings with it.

```bash
npm link
```

```bash
undivided
```

`npm link` installs the `undivided` command; without it, `node undivided.js` does the same. To look around with no login and nothing sent to Claude, use `undivided --demo --port 4399`: made-up projects and a fake agent, and the page says so. `--fake` is the same agent with no projects. The demo makes its projects in `~/.undivided/demo`, and you can delete that folder afterwards.

What to expect on the new computer:

- **Sessions are that computer's own.** Undivided lists the Claude Code sessions stored under `~/.claude/projects/` on the machine it runs on, for whoever is signed in there. Sessions do not travel between computers or accounts by themselves, so the list starts with whatever Claude Code has already done on that machine.
- **It uses the Claude Code login until you choose something else.** A key in your shell is never used by accident: Undivided says that it is there, and uses it only when you add it. See [Connections](#connections).
- **Claude Code's own setup applies.** Settings, hooks, MCP servers and skills come from that computer's `~/.claude` and from each project, as they do in the terminal. A project that brings programs of its own is [asked about once](#a-projects-own-programs).
- **The settings are kept per browser.** Light or dark, the typeface, text size, width, spacing, the bell and the pauses are remembered in the browser, so they are chosen again on a new machine. The lines you write for yourself are kept on the computer Undivided runs on.
- **It stays on that computer by default.** Undivided listens on 127.0.0.1 only. To open it from another device, see [Using Undivided from another device](#using-undivided-from-another-device). A session goes to claude.ai only if you [connect it](#continue-on-claudeai-beta).

### The first time

With no sessions yet, the page says what Undivided is and asks for a folder: the code you want to work on, or an empty one. If something is missing, it says so, with what to do:

| What | Where it is said, and what to do |
| --- | --- |
| Claude Code is not signed in | On the page and in the new-session window. Run `claude` in a terminal and sign in there, or add an API key under Connections. The page looks again when you come back to it. |
| Node is older than 20 | In the terminal. Install a newer one from [nodejs.org](https://nodejs.org). |
| `npm install` was not run, or left something out | In the terminal, with the folder to run it in. |
| Another program is using the port | In the terminal, with another port to try. |
| Git is missing or too old | In the panel that shows what changed. Everything else works. |

To find out whether you are signed in, Undivided starts Claude Code for a moment and asks it. No message is sent, so it costs nothing. When it cannot tell, it says nothing and lets you start.

On Windows two things are missing for now: the terminal panel does not run commands (it says so), and `undivided stop` ends the process at once, without closing sessions cleanly.

`undivided` takes no folder: start it anywhere, and choose the project on the page.

To update later: `git pull` and `npm install` in the checkout, then `undivided stop` and `undivided`. A window that was open says that Undivided was started again, and has a button to load the page again. What you had half written comes back with it. A session that was open is no longer running then: **Resume it** takes it up where it was.

### If you used it under its earlier name

This is the same program with a new name, a new command and a new folder for its own files, `~/.undivided`.

1. Before you update, run `npm rm -g cairn`: it removes the old command. Then update, and run `npm link` in the checkout for the new one. If you have already updated, the old command no longer works and npm no longer removes it; delete the file `cairn` from the `bin` folder in the folder that `npm prefix -g` prints (on Windows, the files called `cairn` in that folder itself).
2. Run `undivided stop`. It also stops the older version, if that is still running. Until then `undivided` says that the older version is there, and does not start. For one that you run on another port, add `--port N`.
3. Run `undivided`, without `--theme`: there is one look now, and the option is gone.
4. Use the address it opens. Bookmarks and open tabs with `/t/mindfulness/` in their address no longer work.

Your login password moves to the new folder the first time you start Undivided, and the page keeps your typeface, text size, width and spacing. The old folder stays, and nothing else in it is touched. Leave it where it is: Claude Code finds a session by its folder, and sessions you started without a folder live in there.

## Using it

Every screen has the same three places: one thing to read, a line you write or press on, and small words under it. The light on the horizon changes slowly with what the agent is doing. It is there because we like it. Go by the words: they say everything the light does, and sooner.

### Your projects

![The page of projects: "harbor-map needs an answer. tide-journal is at work. kiln-log was stopped by an error." Under it are eight projects, each with one fact beside its name. The projects and the agent in the picture are made up.](images/overview.png)

The first line says what matters now, by name: who needs an answer, who is at work, and that the rest can wait. Under it is a list of your projects, each with one fact: what it is waiting for, what it is doing and for how long, the line you left for next time, or when you were last there.

Type to find a project. Enter opens the only match, or the one that waits on you. A project with several sessions shows the list of them first, unless one of them needs an answer.

**New session** asks what you want to do, and in which folder: one of your projects, an empty folder, or another one. Under your answer is one sentence with the other choices in it: how it asks before it acts, the model, the effort, and the connection. Each can be changed there.

### Arriving

If you have been away from a project for four hours or more, it first shows the line you left yourself, when you were last there, the request that set the work going, and how it ended. Under it you can write the one thing you are here to do. **Begin** takes the session up again, with that line or the one you left. It sends nothing to the agent. **Only read the conversation** starts nothing. With a request waiting you go straight to the request, and with the agent at work, straight to the work.

### In a session

What the agent is doing has a line of its own. Finished steps fold into one ("3 steps: read 2, ran 1"); open it to see each.

You can name the one thing you are here to do. It stays in the header. It belongs to this session, and the agent never sees it.

**Changes**, **Files**, **Terminal** and **Tasks** are the words under the line, or behind **More** on a phone:

- **Changes** shows what differs from the last commit in the session's folder. That can include your own edits, and it leaves out what is already committed.
- **Files** shows the folder, to read.
- **Terminal** runs one command at a time in the folder, as you. The agent does not see it. It is not a full terminal: a program that waits for keys will not get any.
- **Tasks** lists the subagents and what else runs in the background. The agent's task list, how full its context is and the plan's limits are there too, once Claude Code has reported them. **Compact** has Claude Code summarise the conversation to free up context. **Clear** starts a new conversation in the same session, and the agent no longer has the old one. Both ask you once more, and both wait until no turn is running.

**More** holds the rest: the mode, the model and the effort, what the session runs on, this project's other sessions, the look, and the keys. **Rename** gives the session a name. **Fork** makes a new session from this one and keeps this one. **Close session** ends it, and you can resume it later.

Under each of your messages are two more. **Fork before this prompt** makes a new session from what came before it. **Rewind to before this prompt** can put back the files the agent changed with its own tools, take the conversation back into a new session, or do both. It waits until no turn is running, and shows what would change before it does anything. It does not undo what shell commands did, and edits you made to those files since then are lost too.

### A project's own programs

A project can bring programs that start with every session: hooks, MCP servers, and settings that run a command. They run as you, and they can read your files and saved keys. It can also bring commands and skills that let Claude act without asking you, and prompts that Claude Code sends by itself at a set time. The first time you start, resume or fork a session in such a folder, Undivided shows what they are and asks.

- **Let them start**: everything works as in the terminal.
- **Start without them**: the session gets your own Claude Code settings and nothing of the project's: no hooks, no MCP servers, and also none of its settings, skills, commands and agents. Its rules that refuse something or ask first still count. Its `CLAUDE.md` is not loaded; Claude is told to read it.
- **Not now**, or `Esc`: nothing starts, and you are asked the next time.

You are asked once for a folder. The answer stands in **More**, and can be changed there; it counts from your next message in Undivided. If the session is on claude.ai, that message ends the connection, and until then messages from there go on as before. A project that brings no programs is never asked about, nor is a folder that you trusted when you ran `claude` in it. A later change in the project is not asked about again, so look at what a `git pull` brings if you do not know who writes there.

What counts is wide on purpose. Rules in `.claude/settings.local.json` that let Claude act without asking are shown too. Claude Code keeps the ones you gave it there, so you may see your own. A setting that Undivided does not know is shown too, and so is a file it cannot read. The answers are in `~/.undivided/programs.json`.

### Waiting

`Ctrl+,` opens the quiet view while the agent is working: one sentence about what it is doing, your own line, and the light. It works from the message box, which is where the cursor starts. When you are not typing in a box, `w` alone does the same, and so do the words **Wait quietly** under the line. The conversation comes back when the agent needs you or is done, or when you press `Esc`, which stops nothing here. If another project is waiting, it says so.

**Something to read** opens one of four short pieces about attention and working with an agent. They are only there if you want one.

There is a bell. It is off until you turn it on. It rings once when any session, in any project, starts to need you while you are in the quiet view or the window is not in front. It never rings for work that is merely finished. You can ask for a desktop notification as well. Browsers allow those only on a secure address or on this computer itself, so from another device over plain HTTP there is only the sound. Try the bell once before you rely on it.

### Answering

When the agent needs permission, the page says what it wants to do, then shows the exact command or the change with the lines around it, and says what has not happened yet. What the agent says about its own request is marked as the agent's words. Undivided has not checked them.

- **Allow** and **Deny** are always in the same place. If part of the request is out of sight, **There is more below** stands beside them.
- The line under them says no with a reason, or with what you would like instead.
- The choices that stop it asking again are folded away. Each says what rule it saves.
- `y` allows and `n` denies, when you are not typing. A letter counts only when no other letter came just before or just after it, so the answer goes a moment after you let go of the key. Another letter or `Esc` in that moment takes it back. A request that has just appeared takes no answer for half a second. Typing a message never answers a request, and Enter never does unless you have moved to a button yourself.
- With the cursor in the message box, `Ctrl+.` goes to the request. When none waits here and one waits in another session, it shows that one.

A question or a plan has no letter keys: you answer it with its own controls.

What is asked about is Claude Code's to decide, by the mode and by your own rules. Two things may surprise you:

- A command that only reads can be asked about when it has a variable, a comment or a second line in it. `ls` runs, and `echo $HOME` is asked about. In the mode that never asks, such a command is refused. A rule of yours in Claude Code's settings that allows it still counts.
- While file edits are accepted, `mkdir`, `cp` and `rm` inside the folder run without asking, and `mv` does not. Its request has a choice that allows moving and renaming in this session's folders for the rest of the session.

### Leaving

Leaving says where the project stands, and offers one line for next time. **Carry over** puts in the line you came with. The session is not touched: what is running goes on, and what is waiting waits.

After a visit of under a minute in which you asked nothing, it lets you go without a page. `Ctrl+Shift+S` always does. **Go straight through** in the settings turns the page at leaving off.

### Beginning again

When you come back to the window after ten minutes or more, the page says what you were here for, what happened meanwhile, and gives you back a message you had half written. It never does this by itself while a request is waiting in any project, or while you are typing. `b` asks for the page at any time. **After ten minutes away** in the settings turns it off.

### Closing the day

**Close the day** lists the projects you were in today, where each one stands, and a line for next time for each. It ends by naming what still needs an answer. It stops nothing and sends nothing.

### The lines you write

What you are here to do, and what you leave for next time, are kept in `~/.undivided/lines.json` on the computer Undivided runs on, in a file only your user can read. What you write with `--fake` or `--demo` goes in `lines-fake.json` beside it. They are not put in the project and are never sent to the agent. From another device you see the same lines.

### Settings

Dark or daylight (it follows the computer until you choose), typeface, text size, line width and spacing, the bell, the page at leaving and the one after ten minutes away, and what new sessions run on. They are behind **Settings** on the page of projects. The look is also in **More**, inside a project. With "reduce motion" set on your computer, nothing on the page moves.

![A session in daylight: dark words on a warm, pale ground, with the conversation, the line for a message, and what the agent is doing under it. The session and the agent in the picture are made up.](images/daylight.png)

### Keys

In a project the cursor starts in the message box, where a letter is a letter, or on the request when one waits for you. `Tab` leaves the box, and so does a click beside the text. `Esc` does not: with the cursor in the box it stops the agent.

In a project, from anywhere, the message box too:

| Key | What it does |
| --- | --- |
| `Ctrl+,` | Wait quietly, while the agent is working |
| `Ctrl+.` | Go to the waiting request. When none waits here, see which other session needs an answer |
| `Ctrl+Shift+S` | Leave at once. On the page of projects, go back into the session you just left |
| `Esc` | Close the place the cursor is in: a list of commands or files, a panel, More, or a page such as the quiet view. Anywhere else it stops the turn, also when a panel is open beside it. Right after an `Esc` that closed something it stops nothing, and the page says that another one will |

In the message box:

| Key | What it does |
| --- | --- |
| `Enter`, `Shift+Enter` | Send the message; a new line |
| `/`, `@` | Commands, as the first character; files in the project |

In a project, when you are not typing in a box. Each letter acts when it is pressed alone, a moment after you let go of it. Letters that follow one another go into the message box:

| Key | What it does |
| --- | --- |
| `/` | Go to the message box |
| `y`, `n` | Allow or deny the request, pressed alone |
| `r` | Go to the waiting request |
| `o` | See which other session needs an answer, and go to it |
| `w` | Wait quietly |
| `b` | Begin again |
| `d`, `f`, `x`, `a` | Changes, Files, Terminal, Tasks |
| `t` | Tasks, as `a` does |
| `c` | More: the session's controls |
| `s` | Leave, with a line for next time |

On the page of projects:

| Key | What it does |
| --- | --- |
| Any letter | Find a project |
| `/` | Go to the box that finds one |
| `Enter` | Go into the only one that matches, or the one that needs an answer |
| `Up`, `Down` | From one project to another |
| `Tab` | From a project to its New session |
| `Esc` | Clear what was typed, or go back |

## The `undivided` command

Typing `undivided` starts it if it is not running, or uses the one that is, and opens your browser on it (default http://127.0.0.1:4378/). It runs in the background: the command returns once Undivided is up, and you can close the terminal. Options: `--port N`, `--no-open` (do not open the browser), `--host ADDR` and `--no-auth` (see below), `--fake` (a fake Claude Code, to try the page without a real session), `--demo` (the same, with made-up projects to look around in, made in `~/.undivided/demo`), `--version`, `--help`. A second `undivided` on the same port starts nothing: it prints the running one's address and opens the browser. If something else holds the port, it says so, names another port to try, and exits with an error.

- `undivided status` says whether Undivided is running, with its process and its log.
- `undivided stop` stops it. Running sessions are closed cleanly, so they can be resumed. On Windows the process is ended at once, without the clean close.
- `undivided --foreground` serves from the terminal it was typed in; Ctrl-C stops it.
- `undivided password` sets the password that other devices sign in with (see below).
- `undivided --fake` and `undivided --demo` keep their own list of connections and their own lines, so trying things there does not change yours. A made-up one is not mixed up with a real one on the same port: `undivided` and `undivided status` say which is running, and starting the other kind on that port is refused.
- `undivided connect` adds, chooses and removes what sessions run on (see [Connections](#connections)).

Each of the first three takes `--port N` when Undivided is on another port. The background server's output goes to `~/.undivided/run/undivided-<port>.log`. Undivided does not start at login: after a restart of the computer, type `undivided` again.

## Connections

A connection is what a session runs on: whose credential is used, and which address it is sent to. One is in use for new sessions, and you can pick another in the new-session window. A session keeps the connection it started with. When you resume a past session, it goes on with the one in use now, and the page says which when there is more than one.

| Connection | What it uses |
| --- | --- |
| Claude login | The login Claude Code has on this computer. The default. |
| Anthropic API key | Your key, sent to Anthropic. |
| OpenRouter | Your OpenRouter key, sent to `https://openrouter.ai/api`. |
| Another gateway | An address that speaks Anthropic's format, and a key for it, sent as `Authorization: Bearer` or `x-api-key`. |
| Amazon Bedrock, Google Vertex AI, Microsoft Foundry | What Claude Code is set up with in the environment you start Undivided in (`CLAUDE_CODE_USE_BEDROCK` and so on). Undivided shows it in words and has no form for it. If the environment turns one on, new sessions use it until you choose something else. |

### Adding and choosing

On the page of projects: open **Settings** and press the button beside **Connection for new sessions**, which has the name of the one in use. In the new-session window, press that name in the sentence and choose **another connection**. In a terminal:

```bash
undivided connect
```

It asks what it needs and does not show the key as you type it. With a pipe it reads the key as one line, so the key is never part of a command:

```bash
undivided connect --kind openrouter < key.txt
```

- `undivided connect --list` shows what is saved, and which one is in use.
- `undivided connect --use NAME` chooses the one new sessions use.
- `undivided connect --remove NAME` removes one, with its key.
- `--kind anthropic|openrouter|gateway`, `--address URL`, `--header bearer|x-api-key` and `--name NAME` answer the questions in advance.
- `--from-env VARIABLE` keeps the name of an environment variable instead of the key. The key is read when a session starts, from the environment Undivided was started in.
- `--allow-http` accepts a gateway address that is plain `http` and not on this computer. Anyone on the way there can then read the key and everything the session says.

If the page of connections offers you `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN` or `OPENROUTER_API_KEY`, Undivided saw it in the environment. It is not used until you add it.

From another device (`--host`) you can choose between saved connections, but not add or remove them: the page is plain HTTP there, and the key could be read on the way.

### Where a key is kept

In `~/.undivided/connections.json`, a file only your user can read (on Windows, one in your own user folder). It is a file, not the system's keychain, and it is not encrypted.

Undivided never sends the key to the page. It refuses to show that file (and the one with the password's hash) in the panels for files and changes, does not give the key to the terminal panel's commands, and takes it out of what a session or a command prints. A key that is broken up by other characters, or written in another form, can still show.

Claude Code has to have the key to use it, so **commands and hooks that the agent runs may be able to read it**, as in a terminal, and so can any program that runs as you. Use a key with a spending limit where you can get one.

The agent's own tools may not open the file with the keys, nor the one with your Claude login. A command you allow can still read them. If you start a session in a folder that has those files in it, such as your home folder, the page says so and you are asked about every command there. A folder with only the project in it is better.

A project can also have a symbolic link in it that leads to those files, or to a folder they are in. Undivided looks for one before each command of the agent:

- **While there is such a link**, the page names it and you are asked about every command. In the mode that never asks, each is refused instead. Remove the link, and it is as before.
- **When a Markdown file in a `.claude` folder is such a link**, no session starts there, and one that is open is ended. This goes for a `.claude` folder anywhere in the project, and for those of the folders it is in. Claude Code would load a skill, a command or an output style from there and send it to the model. The message names the file. Remove it and send again.
- **In a very large project** the search can take too long. Then you are asked about each command that could follow a link. `ls` and `git status` cannot. If there is no time to look at every folder for a `.claude` folder, the page says so once.
- **A rule of yours that allows `git checkout`, `mv` and the like** still counts, but you are asked when such a command could bring in a link and a command read through it, as in `git checkout other && cat notes.txt`.

None of this holds back a program that you [let a project start](#a-projects-own-programs). It can read your keys.

Two settings of Claude Code count differently here. A project cannot say where Claude Code keeps its memory (`autoMemoryDirectory`); your own settings can. And the mode that skips every permission (`bypassPermissions`) is off: when your settings name it, the session starts in the mode that asks, and says so.

[SECURITY.md](../SECURITY.md#what-it-does-not-protect-against) lists what this does not catch.

### What is sent where

Undivided gives Claude Code one credential and its one address, and clears every other that it knows of. For each connection:

- **A key or gateway you added** goes to its own address only. The `env` blocks and `apiKeyHelper` in Claude Code's settings files, yours and the project's, cannot change the address, the key, the proxy or the certificates that are trusted. Your own proxy settings still count. The Claude login is not used, even when one is stored here, and Claude Code's extra traffic (update checks, usage reports) is turned off, because part of it goes to Anthropic whatever the address is.
- **The Claude login** works as in the terminal, with a gateway you set up in your own `~/.claude/settings.json` too. A project's settings files cannot send it, or that gateway's key, to another address. This is stricter than the terminal: a project that sets an address, a key or a proxy for Claude Code is not followed in that.
- **A gateway address in your own settings with no key for it** stops the start, with an explanation, because Claude Code would send your Claude login there. Add the gateway as a connection instead. The same goes for a key or an `apiKeyHelper` in your settings whose gateway address is only in your shell: Undivided does not use the shell's address, so the key would go to Anthropic. A cloud that your own settings turn off is not used either.
- **A gateway or key in your shell** is not used for the Claude login. In the terminal it would be.
- **A command that adds headers to requests** (`customHeadersHelper` in Claude Code's settings, yours or the project's) is never run. Claude Code reads that setting again while it works, so a header made for one gateway could go to another. When your own settings have one, a session on the Claude login or a cloud says so. A gateway that needs those headers refuses the session.

If you change the address or the credential in your own Claude Code settings while a session is open, Claude Code is started again on them with your next message, and the page says so. Background tasks of that session end then.

The session's controls say what the session runs on, from what Claude Code itself reports. If that is not what you chose, the page warns you over the message box.

Not covered:

- Settings managed by an administrator (Claude Code's managed settings) stand above everything here and can change the address or the key.
- Hooks, MCP servers and commands of a project run as you, as they do in the terminal. Undivided does not limit what they send, or where. None of a project's own starts before you [said that they may](#a-projects-own-programs).
- A gateway that answers with a redirect to another address can get a key sent as `x-api-key` passed on there: that is how Claude Code follows redirects. `Authorization: Bearer` is not passed on, so prefer it where the gateway takes both.
- If the agent itself prints your key, Undivided takes it out of what the page shows, but not out of Claude Code's own transcript.
- A past session does not record which connection it ran on.

### Costs

An API key, OpenRouter, a gateway and the clouds are billed by use, by whoever runs them. The session's controls show the cost so far. It is an estimate: Claude Code counts it at Anthropic's prices, which may not be what you pay. Your provider's own page has the real figure.

### Models

The list of models follows the connection. To use one that is not listed, choose **another model** in the sentence of the new-session window, and type its id. Claude Code does not support models other than Claude through a gateway: they may fail or behave oddly.

## Using Undivided from another device

By default Undivided listens on 127.0.0.1, so only this computer can reach it, and `undivided` needs no login. To use it from a phone, tablet or another computer on your network, pass `--host`.

```bash
undivided password
```

```bash
undivided --host 0.0.0.0
```

- **`--host ADDR`** listens on that address instead of 127.0.0.1. `ADDR` is an IP address (`0.0.0.0` or `::` for every network interface of this computer, or one address such as `192.168.1.20`) or `localhost`. A name like `example.com` is refused, and so is an address this computer does not have.
- **`undivided password`** sets the password. It asks twice without showing what you type, or reads one line from a pipe (`echo ... | undivided password`). It needs at least 8 characters. Undivided keeps a salted scrypt hash in `~/.undivided/auth.json`, never the password. Running it again signs everyone out. Under Git Bash or mintty on Windows, stdin is not a terminal, so the password is shown as you type it.
- **No password, no start.** A `--host` that is not loopback refuses to start until a password is set, and says to run `undivided password`.
- **`--no-auth`** starts it with no login. Anyone who can reach the port can run commands on this computer as you. Undivided prints a warning when you use it. It needs a `--host` that is not loopback.

At start-up Undivided prints the addresses another device can open, one per network interface when you listen on `0.0.0.0` or `::`, and says that a login is required.

Open one of them in the other device's browser. Undivided shows a sign-in page; after the right password you are in. The sign-in is a cookie that lives in Undivided's memory: restarting Undivided, or setting a new password, signs everyone out, and open streams are closed too. Repeated wrong passwords from one address are slowed down, and many wrong passwords from anywhere slow down every sign-in for a while.

`undivided status` and `undivided stop` also work when Undivided was started with `--host`; pass the same `--port` if it is not the default. Windows Firewall may ask whether to allow Node.js on your network the first time. Allow it for private networks only.

## Continue on claude.ai (beta)

You can connect one session to claude.ai, and go on with it in a browser or in the Claude app. The work still runs on this computer. Undivided asks Claude Code to do it, with the feature that Claude Code calls Remote Control. This is a beta: it is tested with the real Claude Code against stand-in servers, and has not been tried with the real claude.ai.

It is off for every session until you switch it on, and nothing but your own press does that. Open **More**, press **Continue elsewhere**, read the page, and press **Connect**. You need the Claude login, so a session that runs on a key, a gateway or a cloud cannot do it. Neither can any session while Undivided is started with `--host`. If a session cannot be connected, the page says why.

While it is connected, **On claude.ai** stands under the message box. It has the link, and **Disconnect**. A message from there is marked "From claude.ai", and a request that was answered there says so on its step. If the connection is lost, Undivided says so and does not connect again by itself. An outage can go unnoticed for some minutes, because Claude Code does not report it at once.

### What is stored there

Anthropic stores a copy under your Claude account: the conversation so far, and everything in it while it is connected. That is your messages, the replies, what commands printed and what was read from files, with the folder's path, its git address and its branch. Of a long conversation, Claude Code sent the last 200 messages in our tests. An organization with Zero Data Retention cannot use this.

If a key you saved in Undivided is in the conversation, or in something else that can be read there, the page names it before you connect. It can find only the keys it saved itself. Any other secret goes there without a warning.

The copy stays on claude.ai until you delete it there. When you disconnect, or close the session, Claude Code asks claude.ai to archive it. Claude Code does not say whether that worked, so look for the copy in your list and among your archived sessions.

If claude.ai does not answer in 30 seconds, Undivided tells Claude Code to stop. An entry with the session's name and the folder's path may still be left in your list there. In our tests nothing of the conversation was in it.

### What can be done from there

Anyone signed in to your Claude account can:

- write to Claude in this session, and stop it;
- answer its requests. The first answer counts, from there or from here;
- change the mode, the model and the effort. Undivided writes a line about it in the conversation;
- read any file in the session's folder, `.env` files too, and see what has changed since the last commit. Undivided cannot tell when that happens;
- read what Claude Code keeps of this project under `~/.claude/projects/`: your earlier conversations in this folder, the ones from before a `/clear`, long outputs of commands, and Claude's notes. They are not sent by themselves, but each can be read from there while a session of the project is connected.

Other files outside the folder, the conversations of other projects, your Claude login and Undivided's saved keys could not be read from there in our tests. If you answer a request there and let Claude into another folder for good, it can read that folder from then on, here too. Claude can also send a file of the folder to claude.ai, but only after you allow it: Undivided has it ask every time.

To keep `.env` files from being read there, deny them in Claude Code's settings, in `~/.claude/settings.json` for every project:

```json
{ "permissions": { "deny": ["Read(.env)", "Read(.env.*)"] } }
```

Claude cannot read them here either, then.

To keep the earlier conversations from being read there, add `Read(~/.claude/projects/**)` to the same list. Claude then cannot go back to a long output that Claude Code kept there.

### Into a project

Undivided cannot send a session to a Claude project. You do it on claude.ai: in the list at claude.ai/code, open the session's menu and choose Move, then Continue in project. Claude Code's documentation says this is there on Pro, Max and Ultra, where Projects have arrived, and not on Team and Enterprise. There, start a project on claude.ai and describe the work.

If your account has "Require trusted devices" switched on, a project cannot read a session that was connected while it was on. With it, claude.ai also asks for a verified device before a session can be seen or steered.

### When it stops, and when you connect again

- When you close the session, it is disconnected, and Claude Code asks claude.ai to archive the copy.
- When Undivided stops, or Claude Code starts again because a setting changed, the session is no longer connected. After a crash claude.ai is told nothing, and may show the session as if it still ran.
- When you resume a session, it is not connected until you connect it again. Then the same session on claude.ai goes on. What was said here in between may be missing in the copy there.
- When you disconnect and connect again without closing it, that makes a new session on claude.ai, with the conversation so far, including what was said while it was off.
- Messages that were written on claude.ai while it was off are run when you connect again.
- When you change whether the project's [own programs](#a-projects-own-programs) may start: your next message here starts Claude Code again.
- When you fork it, the fork is not connected. The first session stays connected.
- When you type `/clear` here, it is disconnected first, so that the next conversation does not go there. Typed on claude.ai, `/clear` leaves it connected.

### Making it impossible

Set `"disableRemoteControl": true` in Claude Code's settings: your own, a project's, or your organization's. Then no session under them can be connected, and the page says that a setting stops it.

## Privacy

By default Undivided runs on your computer and listens on 127.0.0.1 only, so it is not reachable from another machine, and it asks for no login. Every request that changes anything needs a secret made at launch and an origin that matches the server, so another page in your browser cannot drive a session. Requests whose `Host` is not the local address are refused.

With `--host` on a non-loopback address the rules above still apply, and Undivided adds a login. These are the trade-offs:

- **Plain HTTP.** Traffic, including the password, is not encrypted. Use it on a LAN you trust, or put a reverse proxy that does TLS in front of it.
- **`--no-auth` has no protection.** Anyone on the network can run commands on your computer as you.
- **A reverse proxy on the same machine still signs in.** There is no exception for loopback: requests from 127.0.0.1 need the cookie too.
- **Host rule.** In this mode Undivided accepts any IP address, this computer's name and its `.local` name as `Host`, always with the port. Any other name is refused, which keeps the protection against DNS rebinding.

This does not protect against a program already running as you on the same machine: it could read that secret from the page, and it could already run `claude` with your login. Nor does it protect against another user of the same computer: without `--host` there is no login, and anyone who can open 127.0.0.1 there can use the page as you.

Undivided has no account of its own and sends nothing anywhere itself. If you [connect a session to claude.ai](#continue-on-claudeai-beta), Claude Code also stores that conversation there. That is off until you switch it on, one session at a time. The login for `--host` is a password kept on this computer. Your sessions go where Claude Code sends them: to Anthropic with the Claude login or an Anthropic API key, and to the gateway or cloud you chose with any other [connection](#connections). A gateway sees everything a session says, and the key you gave it.

What Undivided keeps is in `~/.undivided`, on the computer it runs on:

| File or folder | What it is |
| --- | --- |
| `connections.json` | The connections you added, with their keys (see [Where a key is kept](#where-a-key-is-kept)) |
| `programs.json` | For each folder you were asked about: whether its [own programs](#a-projects-own-programs) may start |
| `auth.json` | A hash of the password for other devices, if you set one |
| `lines.json` | The lines you write for yourself |
| `run/` | Which process is running, and its log |
| `scratch/` | Folders for sessions you started without one |
| `drops/` | Copies of files you dropped on the page, removed after about a week, when the next one is dropped |
| `demo/` | The made-up projects of `--demo` |
| `lines-fake.json`, `connections-fake.json`, `programs-fake.json` | The lines, the connections and the answers of `--fake` and `--demo` |

The last two rows are there only if you have used `--demo` or `--fake`. You can delete them when it is not running. Your conversations are not in this folder. Claude Code keeps them under `~/.claude/projects/`, as it does for the terminal.

[SECURITY.md](../SECURITY.md) says what Undivided protects against and what it does not, and how to report a problem.

## Development

```bash
undivided --fake --port 4399
```

runs Undivided on a fake Claude Code, with no login and no real session, to try the interface by hand. `npm run ci` runs every test, then packs Undivided, installs it into an empty folder and starts it there. It all happens on your own computer, and nothing runs on GitHub.

[CONTRIBUTING.md](https://github.com/conradmr94/cairn/blob/HEAD/CONTRIBUTING.md) has the rest: where things are, the rules the design holds to, and what is out of scope.
