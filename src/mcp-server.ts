#!/usr/bin/env node
import readline from "node:readline";
import { loadConfig } from "./config.js";
import { isRecord, numberValue, stringValue, toDisplayJson } from "./json.js";
import {
  parseBool,
  pollLogin,
  pollMessages,
  sendText,
  sendTyping,
  startLogin
} from "./openclaw-api.js";
import { StateStore } from "./store.js";

type JsonRpcId = string | number | null;

interface JsonRpcRequest {
  readonly jsonrpc: "2.0";
  readonly id?: JsonRpcId;
  readonly method: string;
  readonly params?: unknown;
}

interface McpTool {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
}

const config = loadConfig();
const store = new StateStore(config);

const tools: McpTool[] = [
  {
    name: "wechat_status",
    description: "Show local WeChat MCP state and logged-in accounts without calling WeChat.",
    inputSchema: {
      type: "object",
      properties: {}
    }
  },
  {
    name: "wechat_login_start",
    description: "Start QR login for WeChat and return a scannable terminal QR block.",
    inputSchema: {
      type: "object",
      properties: {
        botType: {
          type: "string",
          description: "OpenClaw WeChat bot type. Defaults to WECHAT_BOT_BOT_TYPE or 3."
        }
      }
    }
  },
  {
    name: "wechat_login_wait",
    description: "Poll a QR login session until confirmation, expiry, or timeout.",
    inputSchema: {
      type: "object",
      required: ["sessionKey"],
      properties: {
        sessionKey: { type: "string" },
        timeoutMs: { type: "number", default: 60000 },
        intervalMs: { type: "number", default: 2000 },
        verifyCode: {
          type: "string",
          description: "Optional verification code if WeChat reports need_verifycode."
        }
      }
    }
  },
  {
    name: "wechat_accounts",
    description: "List locally saved WeChat accounts and the default account.",
    inputSchema: {
      type: "object",
      properties: {}
    }
  },
  {
    name: "wechat_set_default_account",
    description: "Set the default WeChat account for future tools.",
    inputSchema: {
      type: "object",
      required: ["accountId"],
      properties: {
        accountId: { type: "string" }
      }
    }
  },
  {
    name: "wechat_poll",
    description: "Long-poll recent WeChat messages, cache them locally, and save reply context tokens.",
    inputSchema: {
      type: "object",
      properties: {
        accountId: { type: "string" },
        timeoutMs: { type: "number", default: 30000 },
        limit: { type: "number", default: 20 }
      }
    }
  },
  {
    name: "wechat_recent",
    description: "Read cached recent messages for a local account without calling WeChat.",
    inputSchema: {
      type: "object",
      properties: {
        accountId: { type: "string" },
        limit: { type: "number", default: 20 }
      }
    }
  },
  {
    name: "wechat_send_text",
    description: "Send a text message through WeChat. Requires an explicit recipient peer id.",
    inputSchema: {
      type: "object",
      required: ["to", "text"],
      properties: {
        accountId: { type: "string" },
        to: { type: "string", description: "Peer id, room id, or conversation id." },
        text: { type: "string" },
        contextToken: {
          type: "string",
          description: "Optional reply context token. If omitted, cached token for the peer is used."
        }
      }
    }
  },
  {
    name: "wechat_typing",
    description: "Send a typing indicator for a WeChat peer if supported by the upstream.",
    inputSchema: {
      type: "object",
      required: ["to"],
      properties: {
        accountId: { type: "string" },
        to: { type: "string" },
        typing: { type: "boolean", default: true },
        contextToken: { type: "string" }
      }
    }
  }
];

function paramsRecord(params: unknown): Record<string, unknown> {
  return isRecord(params) ? params : {};
}

function positiveInt(value: unknown, fallback: number): number {
  const number = numberValue(value);
  return number === undefined || number <= 0 ? fallback : Math.floor(number);
}

function textResponse(text: string, isError = false): Record<string, unknown> {
  return {
    content: [{ type: "text", text }],
    isError
  };
}

function send(message: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function sendResult(id: JsonRpcId | undefined, result: unknown): void {
  if (id === undefined) {
    return;
  }

  send({ jsonrpc: "2.0", id, result });
}

function sendError(
  id: JsonRpcId | undefined,
  code: number,
  message: string,
  data?: unknown
): void {
  if (id === undefined) {
    return;
  }

  send({
    jsonrpc: "2.0",
    id,
    error: { code, message, data }
  });
}

async function callTool(name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  switch (name) {
    case "wechat_status": {
      const state = await store.readState();
      return textResponse(
        toDisplayJson({
          stateDir: config.stateDir,
          defaultAccountId: state.defaultAccountId ?? null,
          accountCount: Object.keys(state.accounts).length,
          accounts: Object.values(state.accounts).map((account) => ({
            id: account.id,
            displayName: account.displayName,
            baseUrl: account.baseUrl,
            botId: account.botId,
            userId: account.userId,
            hasToken: true,
            updatedAt: account.updatedAt
          }))
        })
      );
    }

    case "wechat_login_start": {
      const result = await startLogin(store, config, stringValue(args.botType) ?? config.botType);
      return textResponse(
        toDisplayJson({
          sessionKey: result.session.sessionKey,
          status: "scan_qr_with_wechat_then_call_wechat_login_wait",
          qrcodeUrl: result.session.qrcodeUrl ?? result.session.qrcode,
          qrTerminal: result.qrTerminal
        })
      );
    }

    case "wechat_login_wait": {
      const sessionKey = stringValue(args.sessionKey);
      if (!sessionKey) {
        throw new Error("sessionKey is required.");
      }

      const result = await pollLogin(store, config, {
        sessionKey,
        timeoutMs: positiveInt(args.timeoutMs, 60_000),
        intervalMs: positiveInt(args.intervalMs, 2_000),
        verifyCode: stringValue(args.verifyCode)
      });
      return textResponse(
        toDisplayJson({
          status: result.status,
          account: result.account
            ? {
                id: result.account.id,
                baseUrl: result.account.baseUrl,
                botId: result.account.botId,
                userId: result.account.userId
              }
            : null,
          raw: result.raw
        })
      );
    }

    case "wechat_accounts": {
      const state = await store.readState();
      return textResponse(
        toDisplayJson({
          defaultAccountId: state.defaultAccountId ?? null,
          accounts: Object.values(state.accounts).map((account) => ({
            id: account.id,
            displayName: account.displayName,
            baseUrl: account.baseUrl,
            botId: account.botId,
            userId: account.userId,
            updatedAt: account.updatedAt
          }))
        })
      );
    }

    case "wechat_set_default_account": {
      const accountId = stringValue(args.accountId);
      if (!accountId) {
        throw new Error("accountId is required.");
      }
      const account = await store.setDefaultAccount(accountId);
      return textResponse(toDisplayJson({ defaultAccountId: account.id }));
    }

    case "wechat_poll": {
      const result = await pollMessages(store, config, {
        accountId: stringValue(args.accountId),
        timeoutMs: positiveInt(args.timeoutMs, 30_000),
        limit: positiveInt(args.limit, 20)
      });
      return textResponse(
        toDisplayJson({
          accountId: result.account.id,
          messageCount: result.messages.length,
          cursor: result.account.cursor ?? null,
          messages: result.messages.map((message) => ({
            messageId: message.messageId,
            peerId: message.peerId,
            peerName: message.peerName,
            senderId: message.senderId,
            senderName: message.senderName,
            text: message.text,
            messageType: message.messageType,
            contextToken: message.contextToken,
            receivedAt: message.receivedAt
          }))
        })
      );
    }

    case "wechat_recent": {
      const account = await store.getAccount(stringValue(args.accountId));
      const messages = await store.readRecentMessages(
        account.id,
        positiveInt(args.limit, 20)
      );
      return textResponse(toDisplayJson({ accountId: account.id, messages }));
    }

    case "wechat_send_text": {
      const to = stringValue(args.to);
      const text = stringValue(args.text);
      if (!to || !text) {
        throw new Error("to and text are required.");
      }

      const raw = await sendText(store, config, {
        accountId: stringValue(args.accountId),
        to,
        text,
        contextToken: stringValue(args.contextToken)
      });
      return textResponse(toDisplayJson({ ok: true, raw }));
    }

    case "wechat_typing": {
      const to = stringValue(args.to);
      if (!to) {
        throw new Error("to is required.");
      }

      const raw = await sendTyping(store, config, {
        accountId: stringValue(args.accountId),
        to,
        typing: parseBool(args.typing, true),
        contextToken: stringValue(args.contextToken)
      });
      return textResponse(toDisplayJson({ ok: true, raw }));
    }

    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

async function handle(request: JsonRpcRequest): Promise<void> {
  switch (request.method) {
    case "initialize":
      sendResult(request.id, {
        protocolVersion: "2024-11-05",
        capabilities: {
          tools: {}
        },
        serverInfo: {
          name: "wechat-mcp",
          version: "0.1.0"
        }
      });
      return;

    case "notifications/initialized":
      return;

    case "tools/list":
      sendResult(request.id, { tools });
      return;

    case "tools/call": {
      const params = paramsRecord(request.params);
      const name = stringValue(params.name);
      const args = paramsRecord(params.arguments);
      if (!name) {
        throw new Error("tools/call requires params.name.");
      }

      sendResult(request.id, await callTool(name, args));
      return;
    }

    case "ping":
      sendResult(request.id, {});
      return;

    case "shutdown":
      sendResult(request.id, null);
      setTimeout(() => process.exit(0), 10);
      return;

    case "notifications/cancelled":
      return;

    case "exit":
      process.exit(0);
      return;

    default:
      sendError(request.id, -32601, `Method not found: ${request.method}`);
  }
}

const rl = readline.createInterface({
  input: process.stdin,
  crlfDelay: Infinity
});

let requestQueue = Promise.resolve();

rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) {
    return;
  }

  requestQueue = requestQueue.then(async () => {
    try {
      const parsed = JSON.parse(trimmed) as JsonRpcRequest;
      await handle(parsed);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const id = (() => {
        try {
          const parsed = JSON.parse(trimmed) as { id?: JsonRpcId };
          return parsed.id;
        } catch {
          return undefined;
        }
      })();
      sendError(id, -32603, message);
      console.error(message);
    }
  });
});

rl.on("close", () => {
  void requestQueue.finally(() => process.exit(0));
});
