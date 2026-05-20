# WeChat MCP

TypeScript MCP server for WeChat interaction from Codex and Claude Code.

It uses the Tencent OpenClaw WeChat protocol surface for QR login, message polling,
local context-token caching, and text replies.

## Build

```bash
npm install
npm run build
```

## Test

```bash
npm run smoke:mcp
```

## Background Agent

`wechat-agentd` is the long-running worker. It reuses the same local login
state as the MCP server, polls WeChat every 15 seconds by default, treats normal
WeChat messages as agent tasks, and replies through the cached OpenClaw
`context_token`. Tasks run in the background, so the daemon can keep polling
while Codex is still working.

```bash
npm run build
WECHAT_BOT_STATE_DIR=.wechat-state npm run agentd
```

To make normal WeChat messages run Codex CLI:

```bash
WECHAT_BOT_STATE_DIR=.wechat-state \
WECHAT_AGENT_GOAL_COMMAND='node ./scripts/wechat-codex-handler.mjs' \
WECHAT_AGENT_CODEX_CWD=/path/to/your/project \
npm run agentd
```

Useful environment variables:

- `WECHAT_AGENT_POLL_INTERVAL_MS`: poll cadence, default `15000`.
- `WECHAT_AGENT_POLL_TIMEOUT_MS`: getupdates long-poll timeout, default equals the interval.
- `WECHAT_AGENT_ACCOUNT_ID`: optional account id; defaults to the saved default account.
- `WECHAT_AGENT_ONCE=1`: poll and process once, useful for tests.
- `WECHAT_AGENT_CHAT_MODE=0`: disable normal-message task handling and require slash commands.
- `WECHAT_AGENT_GOAL_COMMAND`: shell command used by `/goal <text>`.
- `WECHAT_AGENT_GOAL_CWD`: working directory for `WECHAT_AGENT_GOAL_COMMAND`.
- `WECHAT_AGENT_CODEX_CWD`: working directory used by the bundled Codex handler.

Built-in slash commands:

- `/ping`
- `/help`
- `/status`
- `/progress` or `进度`
- `/progress <runId>` or `进度 <runId>`
- `/runs`
- `/run <runId>`
- `/goal <text>`

Normal messages and `/goal` both run `WECHAT_AGENT_GOAL_COMMAND` when it is set.
The start reply includes a `runId`; send `进度` for the latest task or
`进度 <runId>` for a specific task while it is running.
The command receives these environment variables:

- `WECHAT_GOAL_TEXT`
- `WECHAT_RUN_ID`
- `WECHAT_MESSAGE_ID`
- `WECHAT_ACCOUNT_ID`
- `WECHAT_PEER_ID`
- `WECHAT_SENDER_ID`
- `WECHAT_CONTEXT_TOKEN`

The bundled Codex handler writes run status under `.wechat-state/runs/`:

- `latest.json`: latest task summary.
- `<runId>.json`: per-task summary.
- `<runId>.jsonl`: raw `codex exec --json` event stream.

## Tools

- `wechat_status`
- `wechat_login_start`
- `wechat_login_wait`
- `wechat_accounts`
- `wechat_set_default_account`
- `wechat_poll`
- `wechat_recent`
- `wechat_send_text`
- `wechat_typing`

## Codex

The Codex plugin is in `plugins/codex-wechat/`.

For direct Codex MCP config, add:

```toml
[mcp_servers.wechat]
command = "node"
args = ["/absolute/path/to/wechat-bot/dist/mcp-server.js"]
env.WECHAT_BOT_STATE_DIR = "/absolute/path/to/wechat-bot/.wechat-state"
```

Restart Codex after changing MCP config.

## Claude Code

The project-level Claude Code MCP config is `.mcp.json`.

Build first, then start Claude Code from this repository so it can launch
`./dist/mcp-server.js`.

Slash commands are available under `.claude/commands/`:

- `/wechat-login`
- `/wechat-poll`
- `/wechat-reply`

## State

Credentials, login sessions, message cache, and context tokens are local state.
They are ignored by git under `.wechat-state/`.
