# Undivided: setup and reference

Setup, the `undivided` command, privacy and development. For what Undivided is and why, see the [README](../README.md).

## Setting up on a new computer

Undivided holds nothing about one person or one machine: no account, path or key is in the repository. It drives whichever Claude Code login is on the computer it runs on, so a different computer with a different account works the same way.

You need:

- **Node.js 20 or newer** (`node -v`).
- **Claude Code, signed in** with the account you want to use. Install it, run `claude` once in a terminal, and sign in there (`/login`). Undivided uses that login and never asks for your Claude account. An API key or a gateway works too: see [Connections](#connections).
- macOS, Linux or Windows on x64 or arm64 (the Claude Agent SDK ships its own copy of Claude Code for those).

Then:

```bash
git clone https://github.com/conradmr94/cairn.git
```

```bash
cd cairn && npm install
```

```bash
npm link
```

```bash
undivided
```

`npm link` installs the `undivided` command; without it, `node undivided.js` does the same. To try the page with no login and no real session, add `--fake`. The page then says that a fake agent answers.

What to expect on the new computer:

- **Sessions are that computer's own.** Undivided lists the Claude Code sessions stored under `~/.claude/projects/` on the machine it runs on, for whoever is signed in there. Sessions do not travel between computers or accounts, so the list starts with whatever Claude Code has already done on that machine.
- **It uses the Claude Code login until you choose something else.** A key in your shell is never used by accident: Undivided says that it is there, and uses it only when you add it. See [Connections](#connections).
- **Claude Code's own setup applies.** Settings, hooks, MCP servers and skills come from that computer's `~/.claude` and from each project, as they do in the terminal.
- **Look and size are kept per browser.** The typeface, text size, width and density are remembered in the browser's local storage, so they are chosen again on a new machine.
- **It stays on that computer by default.** Undivided listens on 127.0.0.1 only. To open it from another device, see [Using Undivided from another device](#using-undivided-from-another-device).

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

On Windows two things are missing for now: the terminal panel does not run commands (it says so), and `undivided stop` ends the process at once, without closing sessions cleanly. Windows is the least tried of the three systems.

`undivided` takes no folder: start it anywhere, and choose the project on the page.

To update later: `git pull` and `npm install` in the checkout, then `undivided stop` and `undivided`.

### If you used it under its earlier name

This is the same program with a new name, a new command and a new folder for its own files, `~/.undivided`.

1. Before you update, run `npm rm -g cairn`: it removes the old command. Then update, and run `npm link` in the checkout for the new one. If you have already updated, the old command no longer works and npm no longer removes it; delete the file `cairn` from the `bin` folder in the folder that `npm prefix -g` prints (on Windows, the files called `cairn` in that folder itself).
2. Run `undivided stop`. It also stops the older version, if that is still running. Until then `undivided` says that the older version is there, and does not start. For one that you run on another port, add `--port N`.
3. Run `undivided`, without `--theme`: there is one look now, and the option is gone.
4. Use the address it opens. Bookmarks and open tabs with `/t/mindfulness/` in their address no longer work.

Your login password moves to the new folder the first time you start Undivided, and the page keeps your typeface, text size, width and density. The old folder stays, and nothing else in it is touched. Leave it where it is: Claude Code finds a session by its folder, and sessions you started without a folder live in there.

## The `undivided` command

Typing `undivided` starts it if it is not running, or uses the one that is, and opens your browser on it (default http://127.0.0.1:4378/). It runs in the background: the command returns once Undivided is up, and you can close the terminal. Options: `--port N`, `--no-open` (do not open the browser), `--host ADDR` and `--no-auth` (see below), `--fake` (a fake Claude Code, to try the page without a real session), `--version`, `--help`. A second `undivided` on the same port starts nothing: it prints the running one's address and opens the browser. If something else holds the port, it says so, names another port to try, and exits with an error.

- `undivided status` says whether Undivided is running, with its process and its log.
- `undivided stop` stops it. Running sessions are closed cleanly, so they can be resumed. On Windows the process is ended at once, without the clean close.
- `undivided --foreground` serves from the terminal it was typed in; Ctrl-C stops it.
- `undivided password` sets the password that other devices sign in with (see below).
- `undivided --fake` keeps its own list of connections, so trying things there does not change yours. It is not mixed up with a real one on the same port: `undivided` and `undivided status` say which is running, and starting the other kind on that port is refused.
- `undivided connect` adds, chooses and removes what sessions run on (see [Connections](#connections)).

Each of the first three takes `--port N` when Undivided is on another port. The background server's output goes to `~/.undivided/run/undivided-<port>.log`. Undivided does not start at login: after a restart of the computer, type `undivided` again.

## Leaving a project

When you step out of a project, the page you land on says where it stands: whether it is still working, waiting on you and for what, finished or stopped; what you last asked; and the last thing it said. The state stays current while you look at it. What was said is from the moment you left. "Go back in" (Ctrl+Shift+S) opens the session again; one that was closed since opens as the past session it now is, to read or resume. "Put away" removes the note, and so does Esc, wherever the cursor is on that page. Neither leaving nor the note changes anything in the session.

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

This does not protect against a program already running as you on the same machine: it could read that secret from the page, and it could already run `claude` with your login.

Undivided has no account of its own and sends nothing anywhere itself. The login for `--host` is a password kept on this computer. Your sessions go where Claude Code sends them: to Anthropic with the Claude login or an Anthropic API key, and to the gateway or cloud you chose with any other [connection](#connections). A gateway sees everything a session says, and the key you gave it.

A key you add is kept in a file on this computer that only your user can read (see [Where a key is kept](#where-a-key-is-kept)).

## Development

```bash
npm test
```

`npm run ci` runs the tests and then packs Undivided, installs it into an empty folder and starts it there. Run it before you share a change: it all happens on your own computer, and nothing runs on GitHub.

```bash
undivided --fake --port 4399
```

`--fake` runs Undivided on a fake Claude Code, with no login and no real session, to try the interface by hand.
