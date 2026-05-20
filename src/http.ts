import { randomBytes } from "node:crypto";
import { loadConfig, type RuntimeConfig } from "./config.js";
import { isRecord } from "./json.js";
import type { AccountRecord, WeChatApiError } from "./types.js";

const defaultUserAgent = "wechat-bot-mcp/0.1.0";

function buildUrl(baseUrl: string, endpoint: string): string {
  if (/^https?:\/\//i.test(endpoint)) {
    return endpoint;
  }

  const normalizedBase = baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`;
  return new URL(endpoint.replace(/^\/+/, ""), normalizedBase).toString();
}

function randomWechatUin(): string {
  return Buffer.from(String(randomBytes(4).readUInt32BE(0)), "utf8").toString("base64");
}

function createApiError(message: string, status?: number, body?: string): WeChatApiError {
  const error = new Error(message) as WeChatApiError;
  Object.defineProperty(error, "status", { value: status, enumerable: true });
  Object.defineProperty(error, "body", { value: body, enumerable: true });
  return error;
}

function buildHeaders(config: RuntimeConfig, account?: AccountRecord): Record<string, string> {
  const headers: Record<string, string> = {
    accept: "application/json",
    "Content-Type": "application/json",
    "user-agent": process.env.WECHAT_BOT_USER_AGENT ?? defaultUserAgent,
    "iLink-App-Id": config.appId,
    "iLink-App-ClientVersion": config.clientVersion,
    AuthorizationType: "ilink_bot_token",
    "X-WECHAT-UIN": randomWechatUin()
  };

  if (account?.botToken) {
    headers.Authorization = `Bearer ${account.botToken.trim()}`;
  }

  return headers;
}

export interface ApiRequestOptions {
  readonly baseUrl: string;
  readonly endpoint: string;
  readonly method?: "GET" | "POST";
  readonly body?: unknown;
  readonly account?: AccountRecord;
  readonly config?: RuntimeConfig;
  readonly timeoutMs?: number;
}

export async function apiRequest<T>(options: ApiRequestOptions): Promise<T> {
  const config = options.config ?? loadConfig();
  const controller = new AbortController();
  const timeout = setTimeout(
    () => controller.abort(),
    options.timeoutMs ?? config.timeoutMs
  );

  try {
    const response = await fetch(buildUrl(options.baseUrl, options.endpoint), {
      method: options.method ?? "POST",
      headers: buildHeaders(config, options.account),
      body:
        options.method === "GET" || options.body === undefined
          ? undefined
          : JSON.stringify(options.body),
      signal: controller.signal
    });

    const text = await response.text();
    if (!response.ok) {
      throw createApiError(
        `WeChat API request failed: HTTP ${response.status}`,
        response.status,
        text
      );
    }

    if (!text) {
      return {} as T;
    }

    const parsed = JSON.parse(text) as unknown;
    if (
      isRecord(parsed) &&
      typeof parsed.errcode === "number" &&
      parsed.errcode !== 0
    ) {
      const message =
        typeof parsed.errmsg === "string"
          ? parsed.errmsg
          : `WeChat API returned errcode ${parsed.errcode}`;
      throw createApiError(message, response.status, text);
    }

    if (isRecord(parsed) && typeof parsed.ret === "number" && parsed.ret !== 0) {
      const message =
        typeof parsed.errmsg === "string"
          ? parsed.errmsg
          : `WeChat API returned ret ${parsed.ret}`;
      throw createApiError(message, response.status, text);
    }

    return parsed as T;
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      throw createApiError("WeChat API request timed out");
    }

    throw error;
  } finally {
    clearTimeout(timeout);
  }
}
