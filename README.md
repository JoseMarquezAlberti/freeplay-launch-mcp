# Freeplay Launch MCP server

Check your browser game before CrazyGames, Poki and Playgama review it, from inside your AI coding agent.

Your agent sends the built game to [Freeplay Launch](https://freeplays.site/create?ref=mcp). The game is played on a phone and a desktop, and the agent gets back:

- a verdict for each portal: CrazyGames, Playgama, Poki and freeplays.site ("Ready" or "Fix first", with the reason)
- the problems to fix, each with what is wrong and how to fix it
- the link to the full report

It is our own check against each portal's published rules: guidance, not a portal's decision.

## Tools

| Tool | What it does |
|---|---|
| `check_game` | Sends the build folder (the one holding `index.html`) or a `.zip` of it, waits for the check (usually 3 to 6 minutes) and returns the verdicts, the problems and the link. Uses a paid report or a recheck for that game if your account has one, otherwise a free check. |
| `get_report` | Reads one report again by id. |
| `list_reports` | Your reports and free checks, newest first. |
| `credits` | Free checks left, paid reports waiting for a build, rechecks left. |
| `sign_in_help` | How to get your token. |

## Get your token

Sign in at [freeplays.site/me/launch](https://freeplays.site/me/launch?ref=mcp) with your email and press **Create a token**. It starts with `fp_` and is shown once. Keep it in your agent's settings, never in your code.

## Install

Needs Node.js 18 or newer.

> Until the npm package is out, use `github:JoseMarquezAlberti/freeplay-launch-mcp` in place of `freeplay-launch-mcp` in the lines below.

**Claude Code**

```sh
claude mcp add freeplay-launch -e FREEPLAY_TOKEN=fp_your_token -- npx -y freeplay-launch-mcp
```

**Cursor** (`~/.cursor/mcp.json`), **Windsurf** (`~/.codeium/windsurf/mcp_config.json`), **Cline** (MCP Servers > Configure) and **Claude Desktop**:

```json
{
  "mcpServers": {
    "freeplay-launch": {
      "command": "npx",
      "args": ["-y", "freeplay-launch-mcp"],
      "env": { "FREEPLAY_TOKEN": "fp_your_token" }
    }
  }
}
```

**VS Code**

```sh
code --add-mcp '{"name":"freeplay-launch","command":"npx","args":["-y","freeplay-launch-mcp"],"env":{"FREEPLAY_TOKEN":"fp_your_token"}}'
```

**Codex CLI**

```sh
codex mcp add freeplay-launch --env FREEPLAY_TOKEN=fp_your_token -- npx -y freeplay-launch-mcp
```

Then ask your agent: "check my game with Freeplay Launch".

## The free check

Three free checks a month, one a day: the verdict for each portal and the top 3 problems. A person starts each free check once, in the browser: when your agent asks, open the link it gives you, tick the "I am human" box and press Next. Then the agent sends the build to that check by itself. Paid reports and rechecks need no extra step.

## What is sent

- Only the folder you name (links inside it are not followed), zipped, up to 60 MB. Nothing else from your computer.
- The upload from a free check is deleted as soon as its check is done; a full report's upload is kept only while its rechecks run.
- This server is a small client: the check runs on freeplays.site. We use AI in Freeplay Launch, and each portal makes its own decision.

## Also

- A GitHub Action that checks every pull request: [freeplay-launch-action](https://github.com/JoseMarquezAlberti/freeplay-launch-action)
- More: [freeplays.site/create/agents](https://freeplays.site/create/agents?ref=mcp)
- Questions: hello@freeplays.site

MIT license.
