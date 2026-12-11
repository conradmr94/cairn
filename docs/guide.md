# cairn: setup and reference

Setup, the `cairn` command, privacy and development. For what cairn is and why, see the [README](../README.md).

## Setting up on a new computer

cairn holds nothing about one person or one machine: no account, path or key is in the repository. It drives whichever Claude Code login is on the computer it runs on, so a different computer with a different account works the same way.

You need:

- **Node.js 20 or newer** (`node -v`).
- **Claude Code, signed in** with the account you want to use. Install it, run `claude` once in a terminal, and sign in there (`/login`). cairn uses that login and never asks for your Claude account.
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
cairn --theme mindfulness
```

`npm link` installs the `cairn` command; without it, `node cairn-next.js --theme mindfulness` does the same. To try the page with no login and no real session, add `--fake`.

What to expect on the new computer:

- **Sessions are that computer's own.** cairn lists the Claude Code sessions stored under `~/.claude/projects/` on the machine it runs on, for whoever is signed in there. Sessions do not travel between computers or accounts, so the list starts with whatever Claude Code has already done on that machine.
- **It uses the Claude Code login, not an API key.** cairn removes `ANTHROPIC_API_KEY` and `ANTHROPIC_AUTH_TOKEN` from what it passes on, so that a key in your shell is never billed by accident. An account that can only use an API key will not work as cairn stands.
- **Claude Code's own setup applies.** Settings, hooks, MCP servers and skills come from that computer's `~/.claude` and from each project, as they do in the terminal.
- **Look and size are kept per browser.** The theme's typeface, text size, width and density are remembered in the browser's local storage, so they are chosen again on a new machine.
- **It stays on that computer by default.** cairn listens on 127.0.0.1 only. To open it from another device, see [Using cairn from another device](#using-cairn-from-another-device).

To update later: `git pull` and `npm install` in the checkout, then `cairn stop` and `cairn`.

## The `cairn` command

Typing `cairn` starts it if it is not running, or uses the one that is, and opens your browser on it (default http://127.0.0.1:4378/). It runs in the background: the command returns once cairn is up, and you can close the terminal. Options: `--port N`, `--theme NAME` (the look of the page at `/`; the default is `mindfulness`, and every theme is also at `/t/NAME/`; a name cairn does not have is refused at start-up), `--no-open` (do not open the browser), `--host ADDR` and `--no-auth` (see below), `--fake` (a fake Claude Code, to try the page without a real session). A second `cairn` on the same port starts nothing: it prints the running one's address and opens the browser (with `--theme NAME`, that theme's address, `/t/NAME/`, if the running cairn has it; if not, it says so and exits with an error). If something else holds the port, it says so and exits with an error.

- `cairn status` says whether cairn is running, with its process and its log.
- `cairn stop` stops it. Running sessions are closed cleanly, so they can be resumed. On Windows the process is ended at once, without the clean close.
- `cairn --foreground` serves from the terminal as before; Ctrl-C stops it.
- `cairn password` sets the password that other devices sign in with (see below).

Each takes `--port N` for a cairn on another port. The background server's output goes to `~/.cairn/run/cairn-<port>.log`. cairn does not start at login: after a restart of the computer, type `cairn` again.

## Using cairn from another device

By default cairn listens on 127.0.0.1, so only this computer can reach it, and `cairn` needs no login. To use it from a phone, tablet or another computer on your network, pass `--host`.

```bash
cairn password
```

```bash
cairn --host 0.0.0.0
```

- **`--host ADDR`** listens on that address instead of 127.0.0.1. `ADDR` is an IP address (`0.0.0.0` or `::` for every network interface of this computer, or one address such as `192.168.1.20`) or `localhost`. A name like `example.com` is refused, and so is an address this computer does not have.
- **`cairn password`** sets the password. It asks twice without showing what you type, or reads one line from a pipe (`echo ... | cairn password`). It needs at least 8 characters. cairn keeps a salted scrypt hash in `~/.cairn/auth.json`, never the password. Running it again signs everyone out. Under Git Bash or mintty on Windows, stdin is not a terminal, so the password is shown as you type it.
- **No password, no start.** A `--host` that is not loopback refuses to start until a password is set, and says to run `cairn password`.
- **`--no-auth`** starts it with no login. Anyone who can reach the port can run commands on this computer as you. cairn prints a warning when you use it. It needs a `--host` that is not loopback.

At start-up cairn prints the addresses another device can open, one per network interface when you listen on `0.0.0.0` or `::`, and says that a login is required.

Open one of them in the other device's browser. cairn shows a sign-in page; after the right password you are in. The sign-in is a cookie that lives in cairn's memory: restarting cairn, or setting a new password, signs everyone out, and open streams are closed too. Repeated wrong passwords from one address are slowed down, and many wrong passwords from anywhere slow down every sign-in for a while.

`cairn status` and `cairn stop` work for a cairn started with `--host`; pass the same `--port` if it is not the default. Windows Firewall may ask whether to allow Node.js on your network the first time. Allow it for private networks only.

## Privacy

By default cairn runs on your computer and listens on 127.0.0.1 only, so it is not reachable from another machine, and it asks for no login. Every request that changes anything needs a secret made at launch and an origin that matches the server, so another page in your browser cannot drive a session. Requests whose `Host` is not the local address are refused.

With `--host` on a non-loopback address the rules above still apply, and cairn adds a login. These are the trade-offs:

- **Plain HTTP.** Traffic, including the password, is not encrypted. Use it on a LAN you trust, or put a reverse proxy that does TLS in front of it.
- **`--no-auth` has no protection.** Anyone on the network can run commands on your computer as you.
- **A reverse proxy on the same machine still signs in.** There is no exception for loopback: requests from 127.0.0.1 need the cookie too.
- **Host rule.** In this mode cairn accepts any IP address, this computer's name and its `.local` name as `Host`, always with the port. Any other name is refused, which keeps the protection against DNS rebinding.

This does not protect against a program already running as you on the same machine: it could read that secret from the page, and it could already run `claude` with your login.

cairn has no account of its own and sends nothing anywhere itself. The login for `--host` is a password kept on this computer. Your sessions go where Claude Code sends them.

## Development

```bash
npm test
```

```bash
cairn --fake --port 4399
```

`--fake` runs cairn on a fake Claude Code, with no login and no real session, to try the interface by hand.
