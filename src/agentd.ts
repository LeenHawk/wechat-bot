#!/usr/bin/env node
import { spawn } from "node:child_process";
import { appendFile, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { loadConfig, type RuntimeConfig } from "./config.js";
import { pollMessages, sendText, notifyStart, notifyStop } from "./openclaw-api.js";
import { StateStore } from "./store.js";
import type { CachedMessage } from "./types.js";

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

interface StartedGoal {
  readonly runId: string;
  readonly pid?: number;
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
  if (text === "进度" || text === "状态") {
    return {
      name: "progress",
      args: ""
    };
  }

  const progressMatch = /^(?:进度|状态)\s+(.+)$/.exec(text ?? "");
  if (progressMatch) {
    return {
      name: "progress",
      args: progressMatch[1].trim()
    };
  }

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

function runsDir(config: RuntimeConfig): string {
  return path.join(config.stateDir, "runs");
}

function safeRunId(input: string): string {
  return input.replace(/[^A-Za-z0-9_.:-]/g, "_");
}

function runIdForMessage(message: CachedMessage): string {
  return safeRunId(message.messageId || `${Date.now()}`);
}

async function readRunState(config: RuntimeConfig, runId?: string): Promise<Record<string, unknown> | undefined> {
  const filePath = runId
    ? path.join(runsDir(config), `${safeRunId(runId)}.json`)
    : path.join(runsDir(config), "latest.json");

  try {
    return JSON.parse(await readFile(filePath, "utf8")) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

async function writeRunState(
  config: RuntimeConfig,
  runId: string,
  patch: Record<string, unknown>
): Promise<void> {
  await mkdir(runsDir(config), { recursive: true, mode: 0o700 });
  const existing = (await readRunState(config, runId)) ?? {};
  const next = {
    ...existing,
    runId,
    ...patch,
    updatedAt: new Date().toISOString()
  };
  const serialized = `${JSON.stringify(next, null, 2)}\n`;
  await writeFile(path.join(runsDir(config), `${safeRunId(runId)}.json`), serialized, {
    mode: 0o600
  });
  await writeFile(path.join(runsDir(config), "latest.json"), serialized, { mode: 0o600 });
}

async function appendRunEvent(
  config: RuntimeConfig,
  runId: string,
  event: Record<string, unknown>
): Promise<void> {
  await mkdir(runsDir(config), { recursive: true, mode: 0o700 });
  await appendFile(path.join(runsDir(config), `${safeRunId(runId)}.jsonl`), `${JSON.stringify(event)}\n`, {
    mode: 0o600
  });
}

async function listRunStates(config: RuntimeConfig, limit = 5): Promise<Record<string, unknown>[]> {
  try {
    const entries = await readdir(runsDir(config), { withFileTypes: true });
    const files = entries
      .filter((entry) => entry.isFile() && entry.name.endsWith(".json") && entry.name !== "latest.json")
      .map((entry) => entry.name)
      .sort()
      .slice(-limit);
    const states = await Promise.all(
      files.map((file) =>
        readFile(path.join(runsDir(config), file), "utf8")
          .then((text) => JSON.parse(text) as Record<string, unknown>)
          .catch(() => undefined)
      )
    );
    return states.filter((state): state is Record<string, unknown> => state !== undefined);
  } catch {
    return [];
  }
}

function formatRunState(state: Record<string, unknown>): string {
  const lines = [
    `runId: ${String(state.runId ?? "unknown")}`,
    `status: ${String(state.status ?? "unknown")}`,
    `updatedAt: ${String(state.updatedAt ?? "unknown")}`,
    `pid: ${String(state.pid ?? "")}`,
    `eventCount: ${String(state.eventCount ?? 0)}`,
    `lastEvent: ${String(state.lastEvent ?? "")}`,
    `goal: ${String(state.goalText ?? "")}`
  ].filter((line) => !line.endsWith(": "));

  const finalText = typeof state.finalText === "string" ? state.finalText.trim() : "";
  if (finalText) {
    lines.push("", "final:", finalText.slice(0, 1_500));
  }

  return lines.join("\n");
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

async function startGoalCommand(params: {
  readonly store: StateStore;
  readonly config: RuntimeConfig;
  readonly command: string;
  readonly args: string;
  readonly message: CachedMessage;
  readonly options: AgentOptions;
}): Promise<StartedGoal> {
  const { store, config, command, args, message, options } = params;
  const runId = runIdForMessage(message);
  let stateQueue: Promise<void> = Promise.resolve();
  const queueState = (patch: Record<string, unknown>): Promise<void> => {
    stateQueue = stateQueue
      .catch((error) => {
        log(`run=${runId} state write failed: ${error instanceof Error ? error.message : String(error)}`);
      })
      .then(() => writeRunState(config, runId, patch));
    return stateQueue;
  };
  const startedAt = new Date().toISOString();
  await queueState({
    status: "queued",
    goalText: args,
    cwd: options.goalCwd,
    accountId: message.accountId,
    peerId: message.peerId ?? "",
    senderId: message.senderId ?? "",
    messageId: message.messageId,
    startedAt,
    lastEvent: "queued"
  });

  const child = spawn(command, {
    cwd: options.goalCwd,
    shell: true,
    env: {
      ...process.env,
      WECHAT_RUN_ID: runId,
      WECHAT_GOAL_TEXT: args,
      WECHAT_MESSAGE_ID: message.messageId,
      WECHAT_ACCOUNT_ID: message.accountId,
      WECHAT_PEER_ID: message.peerId ?? "",
      WECHAT_SENDER_ID: message.senderId ?? "",
      WECHAT_CONTEXT_TOKEN: message.contextToken ?? ""
    },
    stdio: ["ignore", "pipe", "pipe"]
  });

  let stdout = "";
  let stderr = "";
  await queueState({
    status: "running",
    pid: child.pid,
    lastEvent: "command started"
  });

  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");

  let timedOut = false;
  const timeout = setTimeout(() => {
    timedOut = true;
    child.kill("SIGTERM");
    void queueState({
      status: "timeout",
      lastEvent: `timeout after ${options.goalTimeoutMs}ms`
    });
  }, options.goalTimeoutMs);
  timeout.unref();

  child.stdout.on("data", (chunk: string) => {
    stdout += chunk;
    const text = chunk.trim();
    void appendRunEvent(config, runId, { type: "handler.stdout", text, at: new Date().toISOString() });
    if (text) {
      void queueState({
        status: "running",
        lastEvent: `stdout: ${text.slice(0, 180)}`
      });
    }
  });

  child.stderr.on("data", (chunk: string) => {
    stderr += chunk;
    const text = chunk.trim();
    void appendRunEvent(config, runId, { type: "handler.stderr", text, at: new Date().toISOString() });
    if (text) {
      void queueState({
        status: "running",
        lastEvent: `stderr: ${text.slice(0, 180)}`
      });
    }
  });

  child.on("error", (error) => {
    const finalText = `任务启动失败: ${error instanceof Error ? error.message : String(error)}`;
    void (async () => {
      await queueState({
        status: "failed",
        finalText,
        finishedAt: new Date().toISOString(),
        lastEvent: finalText
      }).catch((writeError) => {
        log(`run=${runId} failed to write spawn error: ${writeError instanceof Error ? writeError.message : String(writeError)}`);
      });
      await reply(store, config, message, finalText).catch((replyError) => {
        log(`failed to send spawn error reply: ${replyError instanceof Error ? replyError.message : String(replyError)}`);
      });
    })();
  });

  child.on("close", (code, signal) => {
    void (async () => {
      clearTimeout(timeout);
      const output = [stdout.trim(), stderr.trim()].filter(Boolean).join("\n");
      const success = code === 0 && !timedOut;
      const status = timedOut ? "timeout" : success ? "completed" : "failed";
      const finalText =
        output ||
        (timedOut
          ? `任务执行超时，已停止。runId: ${runId}`
          : success
            ? "完成。"
            : `任务执行失败，退出码 ${code ?? "unknown"}`);
      await queueState({
        status,
        exitCode: code,
        signal,
        finalText,
        finishedAt: new Date().toISOString(),
        lastEvent: success ? "completed" : `${status}: ${code ?? signal ?? "unknown"}`
      }).catch((writeError) => {
        log(`run=${runId} failed to write final state: ${writeError instanceof Error ? writeError.message : String(writeError)}`);
      });
      await reply(store, config, message, truncateForWechat(finalText)).catch((replyError) => {
        log(`failed to send goal reply: ${replyError instanceof Error ? replyError.message : String(replyError)}`);
      });
    })();
  });

  return { runId, pid: child.pid };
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
          "/progress 或 进度 - 查看最近任务进度",
          "/progress <runId> 或 进度 <runId> - 查看指定任务进度",
          "/runs - 查看最近任务",
          "/run <runId> - 查看指定任务",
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

    case "progress": {
      const state = await readRunState(config, command.args || undefined);
      await reply(
        store,
        config,
        message,
        state ? formatRunState(state) : "还没有任务进度。"
      );
      return;
    }

    case "runs": {
      const states = await listRunStates(config, 5);
      await reply(
        store,
        config,
        message,
        states.length === 0
          ? "还没有任务记录。"
          : states
              .map((state) =>
                [
                  `${String(state.runId ?? "unknown")}`,
                  `status=${String(state.status ?? "unknown")}`,
                  `updated=${String(state.updatedAt ?? "unknown")}`,
                  `goal=${String(state.goalText ?? "").slice(0, 80)}`
                ].join("\n")
              )
              .join("\n\n")
      );
      return;
    }

    case "run": {
      const state = await readRunState(config, command.args);
      await reply(
        store,
        config,
        message,
        state ? formatRunState(state) : `没有找到 run: ${command.args || "latest"}`
      );
      return;
    }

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

      const started = await startGoalCommand({
        store,
        config,
        command: options.goalCommand,
        args: command.args,
        message,
        options
      });
      await reply(
        store,
        config,
        message,
        [
          `收到，开始处理: ${command.args}`,
          `runId: ${started.runId}`,
          "发送 进度 查看最新状态。"
        ].join("\n")
      );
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
