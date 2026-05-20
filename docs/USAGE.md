# WeChat MCP Usage

This repository provides one TypeScript MCP server for both Codex and Claude Code.

## Build

```bash
npm install
npm run build
```

## Claude Code

Project MCP config is in `.mcp.json` and points at:

```text
./dist/mcp-server.js
```

After building, start Claude Code from this directory so it can load the project MCP server. Slash commands live under `.claude/commands/`:

- `/wechat-login`
- `/wechat-poll`
- `/wechat-reply`

## Codex

The Codex plugin lives in `plugins/codex-wechat/`. It exposes:

- `.codex-plugin/plugin.json`
- `.mcp.json`
- `skills/wechat/SKILL.md`

Build the TypeScript server before installing or enabling the plugin, because the plugin wrapper imports `dist/mcp-server.js`.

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

## Background agent

Run the daemon after logging in through MCP:

```bash
WECHAT_BOT_STATE_DIR=.wechat-state npm run agentd
```

It polls every 15 seconds by default. Normal WeChat messages are treated as
agent tasks, while slash commands provide explicit control:

- `/ping`
- `/help`
- `/status`
- `/goal <text>`

Configure task execution by setting `WECHAT_AGENT_GOAL_COMMAND`. Normal messages
and `/goal <text>` both call that command. It receives `WECHAT_GOAL_TEXT`,
`WECHAT_PEER_ID`, `WECHAT_ACCOUNT_ID`, and related message metadata through
environment variables. Set `WECHAT_AGENT_CHAT_MODE=0` to require slash commands.

Bundled Codex CLI handler:

```bash
WECHAT_BOT_STATE_DIR=.wechat-state \
WECHAT_AGENT_GOAL_COMMAND='node ./scripts/wechat-codex-handler.mjs' \
WECHAT_AGENT_CODEX_CWD=/path/to/your/project \
npm run agentd
```

This project's MCP configs store credentials in `.wechat-state` so Codex sandboxed runs can write them. Override with `WECHAT_BOT_STATE_DIR` when you want a different location.
