#!/usr/bin/env node
import { exec } from "node:child_process";
import { promisify } from "node:util";
import { loadConfig, type RuntimeConfig } from "./config.js";
import { pollMessages, sendText, notifyStart, notifyStop } from "./openclaw-api.js";
import { StateStore } from "./store.js";
import type { CachedMessage } from "./types.js";

const execAsync = promisify(exec);

interface AgentOptions {
  readonly accountId?: string;
  readonly intervalMs: number;
  readonly pollTimeoutMs: number;
  readonly limit: number;
  readonly once: boolean;
  readonly goalCommand?: string;
  readonly goalCwd: string;
  readonly goalTimeoutMs: number;
  readonly chatMode: boolean;
  readonly replyUnknownCommand: boolean;
}

interface Command {
  readonly name: string;
  readonly args: string;
}

function readPositiveInt(value: string | undefined, fallback: number): number {
  if (!value) {
    return fallback;
  }

  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function readBool(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined) {
    return fallback;
  }

  return !["0", "false", "no", "off"].includes(value.trim().toLowerCase());
}

function loadAgentOptions(): AgentOptions {
  const intervalMs = readPositiveInt(process.env.WECHAT_AGENT_POLL_INTERVAL_MS, 15_000);
  return {
    accountId: process.env.WECHAT_AGENT_ACCOUNT_ID,
    intervalMs,
    pollTimeoutMs: readPositiveInt(process.env.WECHAT_AGENT_POLL_TIMEOUT_MS, intervalMs),
    limit: readPositiveInt(process.env.WECHAT_AGENT_LIMIT, 20),
    once: readBool(process.env.WECHAT_AGENT_ONCE, false),
    goalCommand: process.env.WECHAT_AGENT_GOAL_COMMAND,
    goalCwd: process.env.WECHAT_AGENT_GOAL_CWD ?? process.cwd(),
    goalTimeoutMs: readPositiveInt(process.env.WECHAT_AGENT_GOAL_TIMEOUT_MS, 300_000),
    chatMode: readBool(process.env.WECHAT_AGENT_CHAT_MODE, true),
    replyUnknownCommand: readBool(process.env.WECHAT_AGENT_REPLY_UNKNOWN, true)
  };
}

function log(message: string): void {
  process.stderr.write(`[wechat-agentd] ${new Date().toISOString()} ${message}\n`);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseCommand(text: string | undefined): Command | undefined {
  const trimmed = text?.trim();
  if (!trimmed?.startsWith("/")) {
    return undefined;
  }

  const match = /^\/([A-Za-z0-9_-]+)(?:\s+([\s\S]*))?$/.exec(trimmed);
  if (!match) {
    return undefined;
  }

  return {
    name: match[1].toLowerCase(),
    args: match[2]?.trim() ?? ""
  };
}

function commandForMessage(message: CachedMessage, options: AgentOptions): Command | undefined {
  const explicit = parseCommand(message.text);
  if (explicit) {
    return explicit;
  }

  const text = message.text?.trim();
  if (!options.chatMode || !text) {
    return undefined;
  }

  return {
    name: "goal",
    args: text
  };
}

function truncateForWechat(text: string, maxLength = 3_500): string {
  if (text.length <= maxLength) {
    return text;
  }

  return `${text.slice(0, maxLength)}\n...[truncated ${text.length - maxLength} chars]`;
}

async function reply(
  store: StateStore,
  config: RuntimeConfig,
  message: CachedMessage,
  text: string
): Promise<void> {
  if (!message.peerId) {
    log(`cannot reply message=${message.messageId}: missing peerId`);
    return;
  }

  await sendText(store, config, {
    accountId: message.accountId,
    to: message.peerId,
    text,
    contextToken: message.contextToken
  });
}

async function runGoalCommand(
  command: string,
  args: string,
  message: CachedMessage,
  options: AgentOptions
): Promise<string> {
  const { stdout, stderr } = await execAsync(command, {
    cwd: options.goalCwd,
    timeout: options.goalTimeoutMs,
    env: {
      ...process.env,
      WECHAT_GOAL_TEXT: args,
      WECHAT_MESSAGE_ID: message.messageId,
      WECHAT_ACCOUNT_ID: message.accountId,
      WECHAT_PEER_ID: message.peerId ?? "",
      WECHAT_SENDER_ID: message.senderId ?? "",
      WECHAT_CONTEXT_TOKEN: message.contextToken ?? ""
    }
  });

  const output = [stdout.trim(), stderr.trim()].filter(Boolean).join("\n");
  return output || "done";
}

async function handleCommand(params: {
  readonly store: StateStore;
  readonly config: RuntimeConfig;
  readonly options: AgentOptions;
  readonly message: CachedMessage;
  readonly command: Command;
}): Promise<void> {
  const { store, config, options, message, command } = params;

  switch (command.name) {
    case "ping":
      await reply(store, config, message, "pong");
      return;

    case "help":
      await reply(
        store,
        config,
        message,
        [
          "可用命令:",
          "直接发消息会按任务交给 agent 处理。",
          "/ping - 测试 agentd 是否在线",
          "/status - 查看当前账号和消息信息",
          "/goal <目标> - 显式交给 WECHAT_AGENT_GOAL_COMMAND 处理"
        ].join("\n")
      );
      return;

    case "status":
      await reply(
        store,
        config,
        message,
        [
          "wechat-agentd running",
          `accountId: ${message.accountId}`,
          `peerId: ${message.peerId ?? "unknown"}`,
          `messageId: ${message.messageId}`,
          `receivedAt: ${message.receivedAt}`
        ].join("\n")
      );
      return;

    case "goal": {
      if (!command.args) {
        await reply(store, config, message, "用法: /goal <目标>");
        return;
      }

      if (!options.goalCommand) {
        await reply(
          store,
          config,
          message,
          [
            `收到: ${command.args}`,
            "但 WECHAT_AGENT_GOAL_COMMAND 未配置，所以没有执行外部处理器。"
          ].join("\n")
        );
        return;
      }

      await reply(store, config, message, `收到，开始处理: ${command.args}`);
      const output = await runGoalCommand(options.goalCommand, command.args, message, options);
      await reply(store, config, message, truncateForWechat(output));
      return;
    }

    default:
      if (options.replyUnknownCommand) {
        await reply(store, config, message, `未知命令: /${command.name}\n发送 /help 查看可用命令。`);
      }
  }
}

async function processMessages(params: {
  readonly store: StateStore;
  readonly config: RuntimeConfig;
  readonly options: AgentOptions;
  readonly messages: CachedMessage[];
}): Promise<void> {
  const { store, config, options, messages } = params;
  const grouped = new Map<string, CachedMessage[]>();
  for (const message of messages) {
    grouped.set(message.accountId, [...(grouped.get(message.accountId) ?? []), message]);
  }

  for (const [accountId, accountMessages] of grouped) {
    const processed = await store.readProcessedMessageIds(accountId);
    const newlyProcessed: string[] = [];

    for (const message of accountMessages) {
      const processedKey = `${message.accountId}:${message.messageId}`;
      if (processed.has(processedKey)) {
        continue;
      }

      const command = commandForMessage(message, options);
      try {
        if (command) {
          log(`command /${command.name} from=${message.peerId ?? "unknown"} message=${message.messageId}`);
          await handleCommand({ store, config, options, message, command });
        } else {
          log(`ignored non-command message=${message.messageId} text=${JSON.stringify(message.text ?? "")}`);
        }
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : String(error);
        log(`message=${message.messageId} failed: ${errorMessage}`);
        if (command) {
          await reply(store, config, message, `命令执行失败: ${errorMessage}`).catch((replyError) => {
            log(`failed to send error reply: ${replyError instanceof Error ? replyError.message : String(replyError)}`);
          });
        }
      } finally {
        newlyProcessed.push(processedKey);
      }
    }

    if (newlyProcessed.length > 0) {
      await store.rememberProcessedMessageIds(accountId, newlyProcessed);
    }
  }
}

async function run(): Promise<void> {
  const config = loadConfig();
  const store = new StateStore(config);
  const options = loadAgentOptions();
  let stopping = false;

  const stop = () => {
    stopping = true;
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);

  log(
    `starting stateDir=${config.stateDir} intervalMs=${options.intervalMs} pollTimeoutMs=${options.pollTimeoutMs}`
  );
  await notifyStart(store, config, options.accountId).catch((error) => {
    log(`notifyStart failed: ${error instanceof Error ? error.message : String(error)}`);
  });

  while (!stopping) {
    const startedAt = Date.now();
    try {
      const result = await pollMessages(store, config, {
        accountId: options.accountId,
        timeoutMs: options.pollTimeoutMs,
        limit: options.limit
      });

      if (result.messages.length > 0) {
        log(`received ${result.messages.length} message(s) account=${result.account.id}`);
        await processMessages({ store, config, options, messages: result.messages });
      }
    } catch (error) {
      log(`poll failed: ${error instanceof Error ? error.message : String(error)}`);
    }

    const elapsed = Date.now() - startedAt;
    if (options.once) {
      break;
    }

    const waitMs = Math.max(0, options.intervalMs - elapsed);
    if (waitMs > 0 && !stopping) {
      await sleep(waitMs);
    }
  }

  log("stopping");
  await notifyStop(store, config, options.accountId).catch((error) => {
    log(`notifyStop failed: ${error instanceof Error ? error.message : String(error)}`);
  });
}

run().catch((error) => {
  log(`fatal: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
  process.exitCode = 1;
});
