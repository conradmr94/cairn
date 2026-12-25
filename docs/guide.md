# Undivided: setup and reference

How to set Undivided up, use it, and know what it does with your keys and your computer. For what it is, see the [README](../README.md). For the way of working it is built around, see [Mindful development](mindful-development.md).

- [Setting up](#setting-up-on-a-new-computer)
- [Using it](#using-it)
- [The `undivided` command](#the-undivided-command)
- [Connections](#connections): what a session runs on, and where your key goes
- [Using Undivided from another device](#using-undivided-from-another-device)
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

```bash
npm link
```

```bash
undivided
```

`npm link` installs the `undivided` command; without it, `node undivided.js` does the same. To look around with no login and nothing sent to Claude, use `undivided --demo --port 4399`: made-up projects and a fake agent, and the page says so. `--fake` is the same agent with no projects. <!-- check: --demo -->

What to expect on the new computer:

- **Sessions are that computer's own.** Undivided lists the Claude Code sessions stored under `~/.claude/projects/` on the machine it runs on, for whoever is signed in there. Sessions do not travel between computers or accounts, so the list starts with whatever Claude Code has already done on that machine.
- **It uses the Claude Code login until you choose something else.** A key in your shell is never used by accident: Undivided says that it is there, and uses it only when you add it. See [Connections](#connections).
- **Claude Code's own setup applies.** Settings, hooks, MCP servers and skills come from that computer's `~/.claude` and from each project, as they do in the terminal.
- **Look and size are kept per browser.** Light or dark, the typeface, text size, width and spacing are remembered in the browser, so they are chosen again on a new machine. The lines you write for yourself are kept on the computer Undivided runs on.
- **It stays on that computer by default.** Undivided listens on 127.0.0.1 only. To open it from another device, see [Using Undivided from another device](#using-undivided-from-another-device).

### The first time

With no sessions yet, the page says what Undivided is and asks for a folder: the code you want to work on, or an empty one. <!-- check: the welcome page's words --> If something is missing, it says so, with what to do:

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

To update later: `git pull` and `npm install` in the checkout, then `undivided stop` and `undivided`.

### If you used it under its earlier name

This is the same program with a new name, a new command and a new folder for its own files, `~/.undivided`.

1. Before you update, run `npm rm -g cairn`: it removes the old command. Then update, and run `npm link` in the checkout for the new one. If you have already updated, the old command no longer works and npm no longer removes it; delete the file `cairn` from the `bin` folder in the folder that `npm prefix -g` prints (on Windows, the files called `cairn` in that folder itself).
2. Run `undivided stop`. It also stops the older version, if that is still running. Until then `undivided` says that the older version is there, and does not start. For one that you run on another port, add `--port N`.
3. Run `undivided`, without `--theme`: there is one look now, and the option is gone.
4. Use the address it opens. Bookmarks and open tabs with `/t/mindfulness/` in their address no longer work.

Your login password moves to the new folder the first time you start Undivided, and the page keeps your typeface, text size, width and spacing. The old folder stays, and nothing else in it is touched. Leave it where it is: Claude Code finds a session by its folder, and sessions you started without a folder live in there.

## Using it

<!-- check: this whole section describes the page as it is specified; it was written while the page was being built -->

Every screen has the same three places: one thing to read, a line you write or press on, and small words under it. The light on the horizon changes slowly with what the agent is doing. It is there because we like it. Go by the words: they say everything the light does, and sooner.

### Your projects

The first line says what matters now, by name: who needs an answer, who is at work, and that the rest can wait. Under it is a list of your projects, each with one fact: what it is waiting for, what it is doing and for how long, the line you left for next time, or when you were last there.

Type to find a project. Enter opens the only match, or the one that waits on you.

**New session** asks what you want done. Under your answer is one sentence with the choices in it: the folder, how it asks before it acts, the model, the effort, and the connection. Each can be changed there.

### Arriving

If you have been away from a project for four hours or more, it first shows the line you left yourself, when you were last there, the request that set the work going, and how it ended. **Begin** goes on. **Only read it** opens the conversation and starts nothing. With a request waiting you go straight to the request. <!-- check: the last sentence -->

### In a session

What the agent is doing has a line of its own. Finished steps fold into one ("3 steps: read 2, ran 1"); open it to see each.

You can name the one thing you are here to do. It stays in the header. It belongs to this session, and the agent never sees it.

**Changes**, **Files**, **Terminal** and **Tasks** are the words under the line, or behind **More** on a phone:

- **Changes** shows what differs from the last commit in the session's folder. That can include your own edits, and it leaves out what is already committed.
- **Files** shows the folder, to read.
- **Terminal** runs one command at a time in the folder, as you. The agent does not see it. It is not a full terminal: a program that waits for keys will not get any.
- **Tasks** lists what the agent has running in the background.

### Waiting

One key, `w`, opens the quiet view: one sentence about what the agent is doing, your own line, and the light. The conversation comes back when the agent needs you or is done, or when you press `Esc`, which stops nothing here. If another project is waiting, it says so. <!-- check: the key w, and Esc in the quiet view -->

**Something to read** opens one of four short pieces about attention and working with an agent. They are only there if you want one.

There is a bell. It is off until you turn it on. It rings once when any session, in any project, starts to need you while you are in the quiet view or the window is not in front. It never rings for work that is merely finished. You can ask for a desktop notification as well. Browsers allow those only on a secure address or on this computer itself, so from another device over plain HTTP there is only the sound. Try the bell once before you rely on it.

### Answering

When the agent needs permission, the page says what it wants to do, then shows the exact command or the change with the lines around it, and says what has not happened yet. What the agent says about its own request is marked as the agent's words. Undivided has not checked them.

- **Allow** and **Deny** are always in the same place. If part of the request is out of sight, **There is more below** stands beside them.
- The line under them says no with a reason, or with what you would like instead.
- The choices that stop it asking again are folded away. Each says what rule it saves.
- `y` allows and `n` denies, when you are not typing. A single letter counts only when no other key came just before or just after it, and a request that has just appeared takes no answer for half a second. Typing a message never answers a request, and Enter never does unless you have moved to a button yourself.
- With the cursor in the message box, `Ctrl+.` goes to the request.

A question or a plan has no letter keys: you answer it with its own controls.

### Leaving

Leaving says where the project stands, and offers one line for next time. **Carry over** puts in the line you came with. The session is not touched: what is running goes on, and what is waiting waits.

After a visit of under a minute in which you asked nothing, it lets you go without a page. `Ctrl+Shift+S` always does. **Go straight through** in the settings turns the pages at arriving and leaving off.

### Beginning again

When you come back to the window after ten minutes or more, the page says what you were here for, what happened meanwhile, and gives you back a message you had half written. It never does this while a request is waiting, or while you are typing. You can turn it off in the settings. <!-- check: that there is a setting for it -->

### Closing the day

**Close the day** lists the projects you were in today, where each one stands, and a line for next time for each. It ends by naming what still needs an answer. It stops nothing and sends nothing.

### The lines you write

What you are here to do, and what you leave for next time, are kept in `~/.undivided/lines.json` on the computer Undivided runs on, in a file only your user can read. What you write with `--fake` goes in `lines-fake.json` beside it. They are not put in the project and are never sent to the agent. From another device you see the same lines.

### Settings

Dark or daylight (it follows the computer until you choose), typeface, text size, line width and spacing, the bell, and the pauses. With "reduce motion" set on your computer, nothing on the page moves.

### Keys

<!-- check: every key here, against web/mindfulness/keys.js and web/kit/keys.js -->

| Key | What it does |
| --- | --- |
| `Enter`, `Shift+Enter` | Send the message; a new line |
| `/`, `@` in a message | Commands; files in the project |
| `/` | Go to the message box |
| `Esc` | Close what is open; with nothing open, stop the turn |
| `y`, `n` | Allow or deny the request |
| `r`, or `Ctrl+.` from anywhere | Go to the waiting request |
| `w` | Wait quietly |
| `d`, `f`, `x`, `a` | Changes, Files, Terminal, Tasks |
| `c` | The session's controls |
| `s` | Leave |
| `Ctrl+Shift+S` | Leave at once, from anywhere |

The single letters work when you are not typing in a box.

## The `undivided` command

Typing `undivided` starts it if it is not running, or uses the one that is, and opens your browser on it (default http://127.0.0.1:4378/). It runs in the background: the command returns once Undivided is up, and you can close the terminal. Options: `--port N`, `--no-open` (do not open the browser), `--host ADDR` and `--no-auth` (see below), `--fake` (a fake Claude Code, to try the page without a real session), `--demo` (the same, with made-up projects to look around in), `--version`, `--help`. A second `undivided` on the same port starts nothing: it prints the running one's address and opens the browser. If something else holds the port, it says so, names another port to try, and exits with an error.

- `undivided status` says whether Undivided is running, with its process and its log.
- `undivided stop` stops it. Running sessions are closed cleanly, so they can be resumed. On Windows the process is ended at once, without the clean close.
- `undivided --foreground` serves from the terminal it was typed in; Ctrl-C stops it.
- `undivided password` sets the password that other devices sign in with (see below).
- `undivided --fake` keeps its own list of connections, so trying things there does not change yours. It is not mixed up with a real one on the same port: `undivided` and `undivided status` say which is running, and starting the other kind on that port is refused.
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

On the page: open the settings (the button with three lines) and choose Connections, or use the Connections button in the new-session window. In a terminal:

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

If you find `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN` or `OPENROUTER_API_KEY` offered on that page, Undivided saw it in the environment. It is not used until you add it.

From another device (`--host`) you can choose between saved connections, but not add or remove them: the page is plain HTTP there, and the key could be read on the way.

### Where a key is kept

In `~/.undivided/connections.json`, a file only your user can read (on Windows, one in your own user folder). It is a file, not the system's keychain, and it is not encrypted.

Undivided never sends the key to the page. It refuses to show that file (and the one with the password's hash) in the panels for files and changes, does not give the key to the terminal panel's commands, and takes it out of what a session or a command prints. A key that is printed in pieces, or in another form, can still show.

Claude Code has to have the key to use it, so **commands and hooks that the agent runs may be able to read it**, as in a terminal, and so can any program that runs as you. Use a key with a spending limit where you can get one.

### What is sent where

Undivided gives Claude Code one credential and its one address, and clears every other that it knows of. For each connection:

- **A key or gateway you added** goes to its own address only. The `env` blocks and `apiKeyHelper` in Claude Code's settings files, yours and the project's, cannot change the address, the key, the proxy or the certificates that are trusted. Your own proxy settings still count. The Claude login is not used, even when one is stored here, and Claude Code's extra traffic (update checks, usage reports) is turned off, because part of it goes to Anthropic whatever the address is.
- **The Claude login** works as in the terminal, with a gateway you set up in your own `~/.claude/settings.json` too. A project's settings files cannot send it, or that gateway's key, to another address. This is stricter than the terminal: a project that sets an address, a key or a proxy for Claude Code is not followed in that.
- **A gateway address in your own settings with no key for it** stops the start, with an explanation, because Claude Code would send your Claude login there. Add the gateway as a connection instead. The same goes for a key or an `apiKeyHelper` in your settings whose gateway address is only in your shell: Undivided does not use the shell's address, so the key would go to Anthropic. A cloud that your own settings turn off is not used either.
- **A gateway or key in your shell** is not used for the Claude login. In the terminal it would be.

The session's controls say what the session runs on, from what Claude Code itself reports. If that is not what you chose, the page warns you over the message box.

Not covered:

- Settings managed by an administrator (Claude Code's managed settings) stand above everything here and can change the address or the key.
- Hooks, MCP servers and commands of a project run as you, as they do in the terminal. Undivided does not limit what they send, or where. Choosing a folder in the new-session window runs none of them; starting a session there does.
- A gateway that answers with a redirect to another address can get a key sent as `x-api-key` passed on there: that is how Claude Code follows redirects. `Authorization: Bearer` is not passed on, so prefer it where the gateway takes both.
- If the agent itself prints your key, Undivided takes it out of what the page shows, but not out of Claude Code's own transcript.
- A past session does not record which connection it ran on.

### Costs

An API key, OpenRouter, a gateway and the clouds are billed by use, by whoever runs them. The session's controls show the cost so far. It is an estimate: Claude Code counts it at Anthropic's prices, which may not be what you pay. Your provider's own page has the real figure.

### Models

The list of models follows the connection. To use one that is not listed, choose "Another model, by its id" in the new-session window. Claude Code does not support models other than Claude through a gateway: they may fail or behave oddly.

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

## Privacy

By default Undivided runs on your computer and listens on 127.0.0.1 only, so it is not reachable from another machine, and it asks for no login. Every request that changes anything needs a secret made at launch and an origin that matches the server, so another page in your browser cannot drive a session. Requests whose `Host` is not the local address are refused.

With `--host` on a non-loopback address the rules above still apply, and Undivided adds a login. These are the trade-offs:

- **Plain HTTP.** Traffic, including the password, is not encrypted. Use it on a LAN you trust, or put a reverse proxy that does TLS in front of it.
- **`--no-auth` has no protection.** Anyone on the network can run commands on your computer as you.
- **A reverse proxy on the same machine still signs in.** There is no exception for loopback: requests from 127.0.0.1 need the cookie too.
- **Host rule.** In this mode Undivided accepts any IP address, this computer's name and its `.local` name as `Host`, always with the port. Any other name is refused, which keeps the protection against DNS rebinding.

This does not protect against a program already running as you on the same machine: it could read that secret from the page, and it could already run `claude` with your login. Nor does it protect against another user of the same computer: without `--host` there is no login, and anyone who can open 127.0.0.1 there can use the page as you.

Undivided has no account of its own and sends nothing anywhere itself. The login for `--host` is a password kept on this computer. Your sessions go where Claude Code sends them: to Anthropic with the Claude login or an Anthropic API key, and to the gateway or cloud you chose with any other [connection](#connections). A gateway sees everything a session says, and the key you gave it.

What Undivided keeps is in `~/.undivided`, on the computer it runs on:

| File or folder | What it is |
| --- | --- |
| `connections.json` | The connections you added, with their keys (see [Where a key is kept](#where-a-key-is-kept)) |
| `auth.json` | A hash of the password for other devices, if you set one |
| `lines.json` | The lines you write for yourself <!-- check --> |
| `run/` | Which process is running, and its log |
| `scratch/` | Folders for sessions you started without one |
| `drops/` | Copies of files you dropped on the page, removed after about a week, when the next one is dropped |

Your conversations are not in there. Claude Code keeps them under `~/.claude/projects/`, as it does for the terminal.

[SECURITY.md](../SECURITY.md) says what Undivided protects against and what it does not, and how to report a problem.

## Development

```bash
undivided --fake --port 4399
```

runs Undivided on a fake Claude Code, with no login and no real session, to try the interface by hand. `npm run ci` runs every test, then packs Undivided, installs it into an empty folder and starts it there. It all happens on your own computer, and nothing runs on GitHub.

[CONTRIBUTING.md](../CONTRIBUTING.md) has the rest: where things are, the rules the design holds to, and what is out of scope.
