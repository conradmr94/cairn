# cairn

A calm interface for building with AI.

![A session inside one project, in the Mindfulness theme](docs/assets/session.png)

## Why

Building with AI agents shatters your attention, because you constantly task-switch between projects. 

cairn gives you an immersive, quiet environment designed to keep your attention in one place. 

## How

![The projects overview in the Mindfulness theme](docs/assets/projects.png)

When you enter a project, it fills the window, and everything else you could be working on stays out of sight until you choose to step back out. While the agent works, cairn tells you in plain words what it is doing, so you are never left wondering. The screen stays still, and what does change on it changes slowly.

When a request needs your approval, cairn brings it to your attention gently. A request waiting in another project appears as a soft orb pulsing at the edge of the window, which you can open when you are ready. When you leave a project, cairn tells you where it stands, so you can put it down and give your attention to the next one.

The design follows published research on attention, interruption and anxiety. The sources are listed in the [references](docs/references.md).

## Philosophy

Coding with agents can suck sometimes. You can run as many of them at once as you like, and the more you run, the more your attention fragments. Anxiety rises, and over time the work burns you out.

Attending carefully to one thing has the opposite effect. It gives you control over what you are building, and it calms your mind.

cairn is an interface, and it leaves the harness and the orchestration to the tools that already do them well. State-of-the-art harnesses and orchestrators exist, and cairn is built on top of them. Your login, settings, hooks, MCP servers, skills and subagents work as they do in the terminal, and everything runs on your own computer.

The models themselves are very good, and anything built around them should interfere with their natural behaviour as little as possible. cairn changes what you see and leaves the agent's work untouched.

## Try it

You need Node.js 20 or newer, and Claude Code installed and signed in.

```bash
git clone https://github.com/conradmr94/cairn.git
```

```bash
cd cairn && npm install && npm link
```

```bash
cairn --theme mindfulness
```

cairn listens on this computer only. To open it from another device on your network, run `cairn password`, then `cairn --host 0.0.0.0`; [the guide](docs/guide.md#using-cairn-from-another-device) explains how it works and what it risks.

Setup details, options and privacy notes are in the [guide](docs/guide.md).

## Coming soon

cairn supports Claude Code today. Codex support is coming soon.
