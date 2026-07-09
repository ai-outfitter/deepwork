# Claude Code support

DeepWork is a native Pi package first: Pi loads `src/index.ts` directly and needs no MCP server. Claude Code has no equivalent native extension API, so this repository also ships a thin Claude Code bridge that reuses the same TypeScript core (`src/bridge.ts` and the modules under `src/`):

- an MCP stdio server (`src/mcp/server.ts`) exposing the full `deepwork_*` tool surface
- a Claude Code plugin manifest (`.claude-plugin/plugin.json`) that registers the MCP server, the `/deepwork` and `/review` commands (`commands/`), the packaged skills (`skills/`), and a `PostToolUse` hook for DeepSchema write feedback (`hooks/hooks.json`)

Nothing about the Pi integration changes: Pi installs still do not use `.mcp.json` or MCP.

## Setup

Clone the repository and install dependencies (the plugin runs its TypeScript entry points with the locally installed `tsx`):

```bash
git clone https://github.com/ai-outfitter/deepwork.git
cd deepwork
npm ci
```

### Option 1: load as a plugin (recommended)

From your project, start Claude Code with the plugin directory:

```bash
claude --plugin-dir /path/to/deepwork
```

This provides in one step:

- the DeepWork MCP tools (tool names end in `deepwork_get_workflows`, `deepwork_start_workflow`, and so on)
- the `/deepwork:deepwork` and `/deepwork:review` commands
- the packaged skills
- automatic DeepSchema feedback after `Write`/`Edit` calls

### Option 2: register only the MCP server

If you only want the tools, register the server directly:

```bash
claude mcp add deepwork -- /path/to/deepwork/node_modules/.bin/tsx /path/to/deepwork/src/mcp/server.ts
```

Or add it to your project's own `.mcp.json` (in *your* project, not this repository):

```json
{
  "mcpServers": {
    "deepwork": {
      "command": "/path/to/deepwork/node_modules/.bin/tsx",
      "args": ["/path/to/deepwork/src/mcp/server.ts"]
    }
  }
}
```

The server resolves the DeepWork project root from its working directory. Set `DEEPWORK_PROJECT_DIR` in the server's `env` if the MCP host spawns it outside the project.

## Capability mapping

| DeepWork capability | Pi mechanism | Claude Code mechanism |
| --- | --- | --- |
| `deepwork_*` tools (workflows, session jobs, reviews, schemas) | Native `pi.registerTool` | MCP stdio server |
| `/deepwork` dispatch prompt | Pi prompt template | `commands/deepwork.md` |
| `/review` | Native Pi command | `commands/review.md` |
| Skills | Pi packaged skills | Plugin `skills/` auto-discovery |
| DeepSchema write feedback | Pi `tool_result` hook | Plugin `PostToolUse` hook |

## Known gaps

- **Session lifecycle** — Pi restores active workflow context on session start and clears stale workflow state when a new session begins. The Claude Code bridge has no equivalent yet; if a session ends mid-workflow, ask the agent to call `deepwork_get_workflows`/`deepwork_go_to_step` or abort the stale workflow explicitly.
- **Commit review reminders** — the Pi extension appends post-commit review reminders to `git commit` tool results. Not bridged yet.
- **Review subagent autolaunch and pass markers** — under Pi, `/review` can launch fresh-context reviewer subagents and harvest `DEEPWORK_REVIEW_PASSED` markers automatically. Under Claude Code, the `/review` command instructs the agent to run review tasks (via its own subagents where available) and to call `deepwork_mark_review_as_passed` itself.
- **Session IDs** — the MCP server scopes session jobs to one server process by default. Pass an explicit `session_id` to the tools to share session jobs across processes.
- **Skill wording** — the packaged skills were written for Pi and mention Pi commands; the underlying tool surface is identical, so the guidance still applies under Claude Code.
