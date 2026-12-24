# Undivided: setup and reference

Setup, the `undivided` command, privacy and development. For what Undivided is and why, see the [README](../README.md).

## Setting up on a new computer

Undivided holds nothing about one person or one machine: no account, path or key is in the repository. It drives whichever Claude Code login is on the computer it runs on, so a different computer with a different account works the same way.

You need:

- **Node.js 20 or newer** (`node -v`).
- **Claude Code, signed in** with the account you want to use. Install it, run `claude` once in a terminal, and sign in there (`/login`). Undivided uses that login and never asks for your Claude account.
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

`npm link` installs the `undivided` command; without it, `node undivided.js` does the same. To try the page with no login and no real session, add `--fake`.

What to expect on the new computer:

- **Sessions are that computer's own.** Undivided lists the Claude Code sessions stored under `~/.claude/projects/` on the machine it runs on, for whoever is signed in there. Sessions do not travel between computers or accounts, so the list starts with whatever Claude Code has already done on that machine.
- **It uses the Claude Code login, not an API key.** Undivided removes `ANTHROPIC_API_KEY` and `ANTHROPIC_AUTH_TOKEN` from what it passes on, so that a key in your shell is never billed by accident. An account that can only use an API key will not work as Undivided stands.
- **Claude Code's own setup applies.** Settings, hooks, MCP servers and skills come from that computer's `~/.claude` and from each project, as they do in the terminal.
- **Look and size are kept per browser.** The typeface, text size, width and density are remembered in the browser's local storage, so they are chosen again on a new machine.
- **It stays on that computer by default.** Undivided listens on 127.0.0.1 only. To open it from another device, see [Using Undivided from another device](#using-undivided-from-another-device).

To update later: `git pull` and `npm install` in the checkout, then `undivided stop` and `undivided`.

### If you used it under its earlier name

This is the same program with a new name, a new command and a new folder for its own files, `~/.undivided`.

1. Before you update, run `npm rm -g cairn`: it removes the old command. Then update, and run `npm link` in the checkout for the new one. If you have already updated, the old command no longer works and npm no longer removes it; delete the file `cairn` from the `bin` folder in the folder that `npm prefix -g` prints (on Windows, the files called `cairn` in that folder itself).
2. Run `undivided stop`. It also stops the older version, if that is still running. Until then `undivided` says that the older version is there, and does not start. For one that you run on another port, add `--port N`.
3. Run `undivided`, without `--theme`: there is one look now, and the option is gone.
4. Use the address it opens. Bookmarks and open tabs with `/t/mindfulness/` in their address no longer work.

Your login password moves to the new folder the first time you start Undivided, and the page keeps your typeface, text size, width and density. The old folder stays, and nothing else in it is touched. Leave it where it is: Claude Code finds a session by its folder, and sessions you started without a folder live in there.

## The `undivided` command

Typing `undivided` starts it if it is not running, or uses the one that is, and opens your browser on it (default http://127.0.0.1:4378/). It runs in the background: the command returns once Undivided is up, and you can close the terminal. Options: `--port N`, `--no-open` (do not open the browser), `--host ADDR` and `--no-auth` (see below), `--fake` (a fake Claude Code, to try the page without a real session). A second `undivided` on the same port starts nothing: it prints the running one's address and opens the browser. If something else holds the port, it says so and exits with an error.

- `undivided status` says whether Undivided is running, with its process and its log.
- `undivided stop` stops it. Running sessions are closed cleanly, so they can be resumed. On Windows the process is ended at once, without the clean close.
- `undivided --foreground` serves from the terminal it was typed in; Ctrl-C stops it.
- `undivided password` sets the password that other devices sign in with (see below).

Each of the first three takes `--port N` when Undivided is on another port. The background server's output goes to `~/.undivided/run/undivided-<port>.log`. Undivided does not start at login: after a restart of the computer, type `undivided` again.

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

Undivided has no account of its own and sends nothing anywhere itself. The login for `--host` is a password kept on this computer. Your sessions go where Claude Code sends them.

## Development

```bash
npm test
```

```bash
undivided --fake --port 4399
```

`--fake` runs Undivided on a fake Claude Code, with no login and no real session, to try the interface by hand.
