// The slash commands cairn does not send: docs/requirements.md, "Out of scope" ("These stay in the Claude Code CLI").
// One small list, one entry per requirement phrase. `requirement` is a phrase of that paragraph, copied exactly (a test
// checks it is); `names` are the command names and aliases it covers, lower case, without the slash.
//
// Matching (commands.js) is by name, and by the aliases the SDK reports for a command whose name is here, so a
// renamed alias is still caught. A name the SDK does not report is not a command at all and is sent as plain text.
//
// Left out on purpose, although the paragraph can be read to cover them (E2 report lists them):
//   usage, cost, stats  "the plan-limit breakdown" is what /usage shows, but /cost (its alias) is a command the
//                       smoke test sends and E3 reads, so they are sent; they run locally, with no model turn.
//   usage-credits, extra-usage, color, focus, send-to-project, reload-plugins, agents, list-agents
export const CLI_ONLY = [
  { names: ["login", "logout"], requirement: "sign-in and sign-out" },
  { names: ["mcp"], requirement: "MCP OAuth sign-in" }, // /mcp is where an MCP server is signed in; it is also where one is reconnected
  { names: ["doctor", "checkup"], requirement: "/doctor" },
  { names: ["bug"], requirement: "/bug" },
  { names: ["plugin", "plugins"], requirement: "plugin marketplace install" },
  { names: ["ide"], requirement: "IDE integration" },
  { names: ["bg"], requirement: "background sessions and the agent view" },
  { names: ["btw"], requirement: "/btw" },
  { names: ["fast"], requirement: "fast-mode toggle" },
  { names: ["worktree"], requirement: "worktree creation" },
  { names: ["vim", "keybindings", "theme"], requirement: "terminal features (vim mode, keybindings, themes)" },
];
