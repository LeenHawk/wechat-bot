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

This project's MCP configs store credentials in `.wechat-state` so Codex sandboxed runs can write them. Override with `WECHAT_BOT_STATE_DIR` when you want a different location.
