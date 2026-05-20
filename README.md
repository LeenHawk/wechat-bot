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
