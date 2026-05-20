import os from "node:os";
import path from "node:path";

export interface RuntimeConfig {
  readonly stateDir: string;
  readonly defaultLoginBaseUrl: string;
  readonly botType: string;
  readonly appId: string;
  readonly clientVersion: string;
  readonly channelVersion: string;
  readonly botAgent: string;
  readonly timeoutMs: number;
}

function expandHome(input: string): string {
  if (input === "~") {
    return os.homedir();
  }

  if (input.startsWith("~/")) {
    return path.join(os.homedir(), input.slice(2));
  }

  return input;
}

function readPositiveInt(value: string | undefined, fallback: number): number {
  if (!value) {
    return fallback;
  }

  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function buildClientVersion(version: string): number {
  const [major = 0, minor = 0, patch = 0] = version
    .split(".")
    .map((part) => Number.parseInt(part, 10))
    .map((part) => (Number.isFinite(part) ? part : 0));
  return ((major & 0xff) << 16) | ((minor & 0xff) << 8) | (patch & 0xff);
}

export function loadConfig(): RuntimeConfig {
  const upstreamPluginVersion = "2.4.3";
  return {
    stateDir: path.resolve(
      expandHome(process.env.WECHAT_BOT_STATE_DIR ?? "~/.wechat-bot")
    ),
    defaultLoginBaseUrl:
      process.env.WECHAT_BOT_LOGIN_BASE_URL ?? "https://ilinkai.weixin.qq.com",
    botType: process.env.WECHAT_BOT_BOT_TYPE ?? "3",
    appId: process.env.WECHAT_BOT_APP_ID ?? "bot",
    clientVersion:
      process.env.WECHAT_BOT_CLIENT_VERSION ??
      String(buildClientVersion(upstreamPluginVersion)),
    channelVersion: process.env.WECHAT_BOT_CHANNEL_VERSION ?? upstreamPluginVersion,
    botAgent: process.env.WECHAT_BOT_AGENT ?? "OpenClaw",
    timeoutMs: readPositiveInt(process.env.WECHAT_BOT_TIMEOUT_MS, 30_000)
  };
}
