---
name: wechat
description: Use the local WeChat MCP server to log in, poll messages, inspect cached conversations, and send explicit replies.
---

# WeChat MCP

Use this skill when the user asks Codex to interact with WeChat.

## Workflow

1. Call `wechat_status` to check local state.
2. If no account is logged in, call `wechat_login_start`, show the QR output, then call `wechat_login_wait` after the user scans and confirms.
3. Call `wechat_poll` to fetch new messages. This stores reply `contextToken` values locally.
4. Use `wechat_recent` when the user asks for recent cached messages without a network poll.
5. Before sending anything, confirm the target peer and exact message unless the user has already given an explicit recipient and body in the current turn.
6. Call `wechat_send_text` with `to` and `text`. Pass `contextToken` only when the user supplied one or when the cache did not resolve it automatically.

## Notes

- The MCP server keeps credentials under `WECHAT_BOT_STATE_DIR`, defaulting to `~/.wechat-bot`.
- Tool logs must stay off stdout because MCP uses stdout for JSON-RPC.
- `wechat_send_text` requires a WeChat reply context token. Polling a conversation first is the normal way to cache it.
