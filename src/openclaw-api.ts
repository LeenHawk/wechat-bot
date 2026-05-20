import { randomUUID } from "node:crypto";
import qrcodeTerminal from "qrcode-terminal";
import type { RuntimeConfig } from "./config.js";
import { boolValue, isRecord, numberValue, stringValue } from "./json.js";
import { apiRequest } from "./http.js";
import { accountIdFromLogin, StateStore } from "./store.js";
import type {
  AccountRecord,
  CachedMessage,
  GetUpdatesResponse,
  LoginQrResponse,
  LoginSession,
  LoginStatusResponse
} from "./types.js";

function withDefaultBase(response: LoginStatusResponse, session: LoginSession): string {
  if (response.baseurl) {
    return response.baseurl;
  }

  if (response.base_url) {
    return response.base_url;
  }

  return session.loginBaseUrl;
}

function botEndpoint(baseUrl: string, name: string): string {
  const path = new URL(baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`).pathname;
  if (path.replace(/\/+$/, "").endsWith("/ilink/bot")) {
    return name;
  }

  return `ilink/bot/${name}`;
}

function terminalQr(input: string): string {
  let output = "";
  qrcodeTerminal.generate(input, { small: true }, (qr) => {
    output = qr;
  });
  return output;
}

function baseInfo(config: RuntimeConfig): Record<string, string> {
  return {
    channel_version: config.channelVersion,
    bot_agent: config.botAgent
  };
}

function collectUpdates(response: GetUpdatesResponse): unknown[] {
  if (Array.isArray(response.msgs)) {
    return response.msgs;
  }

  if (Array.isArray(response.updates)) {
    return response.updates;
  }

  if (Array.isArray(response.messages)) {
    return response.messages;
  }

  return [];
}

function findFirstString(value: unknown, keys: string[]): string | undefined {
  if (!isRecord(value)) {
    return undefined;
  }

  for (const key of keys) {
    const direct = stringValue(value[key]);
    if (direct) {
      return direct;
    }
  }

  for (const nested of Object.values(value)) {
    if (!isRecord(nested)) {
      continue;
    }

    for (const key of keys) {
      const direct = stringValue(nested[key]);
      if (direct) {
        return direct;
      }
    }
  }

  return undefined;
}

function extractMessageText(update: unknown): string | undefined {
  const direct = findFirstString(update, [
    "text",
    "content",
    "msg",
    "message",
    "message_text",
    "plain_text"
  ]);

  if (direct) {
    return direct;
  }

  if (!isRecord(update)) {
    return undefined;
  }

  const textNode = update.text;
  if (isRecord(textNode)) {
    return stringValue(textNode.content);
  }

  const contentNode = update.content;
  if (isRecord(contentNode)) {
    return stringValue(contentNode.text) ?? stringValue(contentNode.content);
  }

  const itemList = Array.isArray(update.item_list) ? update.item_list : [];
  for (const item of itemList) {
    if (!isRecord(item)) {
      continue;
    }

    const textItem = item.text_item;
    if (!isRecord(textItem)) {
      continue;
    }

    const text = stringValue(textItem.text);
    if (text) {
      return text;
    }
  }

  return undefined;
}

function normalizeMessage(accountId: string, update: unknown): CachedMessage {
  const peerId = findFirstString(update, [
    "peer_id",
    "peerId",
    "room_id",
    "roomId",
    "conversation_id",
    "conversationId",
    "from_user_id",
    "fromUserId",
    "from_wxid",
    "fromWxid",
    "sender"
  ]);
  const contextToken = findFirstString(update, [
    "context_token",
    "contextToken",
    "reply_token",
    "replyToken"
  ]);
  const numericId = numberValue(isRecord(update) ? update.id : undefined);
  const numericMessageId = numberValue(isRecord(update) ? update.message_id : undefined);

  return {
    accountId,
    messageId:
      findFirstString(update, ["id", "msg_id", "msgId", "message_id", "messageId"]) ??
      (numericMessageId === undefined
        ? numericId === undefined
          ? randomUUID()
          : String(numericId)
        : String(numericMessageId)),
    peerId,
    peerName: findFirstString(update, ["peer_name", "peerName", "room_name", "roomName"]),
    senderId: findFirstString(update, [
      "sender_id",
      "senderId",
      "from_user",
      "fromUser",
      "from_user_id",
      "fromUserId"
    ]),
    senderName: findFirstString(update, ["sender_name", "senderName", "nickname", "nickName"]),
    text: extractMessageText(update),
    messageType:
      findFirstString(update, ["type", "msg_type", "msgType", "message_type"]) ??
      numberValue(isRecord(update) ? update.message_type : undefined)?.toString(),
    contextToken,
    raw: update,
    receivedAt: new Date().toISOString()
  };
}

export interface StartLoginResult {
  readonly session: LoginSession;
  readonly qrTerminal: string;
}

export async function startLogin(
  store: StateStore,
  config: RuntimeConfig,
  botType = config.botType
): Promise<StartLoginResult> {
  const endpoint = new URL(
    botEndpoint(config.defaultLoginBaseUrl, "get_bot_qrcode"),
    `${config.defaultLoginBaseUrl}/`
  );
  endpoint.searchParams.set("bot_type", botType);

  const state = await store.readState();
  const response = await apiRequest<LoginQrResponse>({
    config,
    baseUrl: "",
    endpoint: endpoint.toString(),
    body: {
      local_token_list: Object.values(state.accounts).map((account) => ({
        ilink_bot_id: account.botId,
        bot_token: account.botToken
      }))
    }
  });

  const qrcode = response.qrcode ?? response.uuid ?? "";
  const qrcodeUrl = response.qrcode_img_content ?? response.qrcode ?? response.uuid ?? "";
  if (!qrcode || !qrcodeUrl) {
    throw new Error("WeChat login did not return qrcode and qrcode_img_content.");
  }

  const session = await store.saveLoginSession({
    qrcode,
    qrcodeUrl,
    loginBaseUrl: config.defaultLoginBaseUrl,
    botType,
    createdAt: new Date().toISOString()
  });

  return { session, qrTerminal: terminalQr(qrcodeUrl) };
}

export interface PollLoginOptions {
  readonly sessionKey: string;
  readonly timeoutMs: number;
  readonly intervalMs: number;
  readonly verifyCode?: string;
}

export interface PollLoginResult {
  readonly status: string;
  readonly account?: AccountRecord;
  readonly raw: LoginStatusResponse;
}

function isFinalLoginStatus(status: string): boolean {
  return [
    "confirmed",
    "success",
    "expired",
    "cancelled",
    "need_verifycode",
    "failed"
  ].includes(status);
}

export async function pollLogin(
  store: StateStore,
  config: RuntimeConfig,
  options: PollLoginOptions
): Promise<PollLoginResult> {
  let session = await store.readLoginSession(options.sessionKey);
  const deadline = Date.now() + options.timeoutMs;
  let lastResponse: LoginStatusResponse = {};

  while (Date.now() <= deadline) {
    const endpoint = new URL(
      botEndpoint(session.loginBaseUrl, "get_qrcode_status"),
      `${session.loginBaseUrl}/`
    );
    endpoint.searchParams.set("qrcode", session.qrcode);
    if (options.verifyCode) {
      endpoint.searchParams.set("verify_code", options.verifyCode);
    }

    const response = await apiRequest<LoginStatusResponse>({
      config,
      baseUrl: "",
      endpoint: endpoint.toString(),
      method: "GET",
      timeoutMs: Math.max(5_000, Math.min(options.timeoutMs, config.timeoutMs))
    });

    lastResponse = response;
    const status = response.status ?? "unknown";
    session = { ...session, lastStatus: status };
    await store.updateLoginSession(session);

    if (response.redirect_host) {
      session = {
        ...session,
        loginBaseUrl: response.redirect_host.startsWith("http")
          ? response.redirect_host
          : `https://${response.redirect_host}`
      };
      await store.updateLoginSession(session);
    }

    const token = response.bot_token ?? response.token;
    if ((status === "confirmed" || status === "success") && token) {
      const now = new Date().toISOString();
      const account: AccountRecord = {
        id: accountIdFromLogin(response),
        botToken: token,
        baseUrl: withDefaultBase(response, session),
        botId: response.ilink_bot_id ?? response.bot_id,
        userId: response.ilink_user_id ?? response.user_id,
        loginBaseUrl: session.loginBaseUrl,
        createdAt: now,
        updatedAt: now
      };
      await store.saveAccount(account, true);
      return { status, account, raw: response };
    }

    if (isFinalLoginStatus(status)) {
      return { status, raw: response };
    }

    await new Promise((resolve) => setTimeout(resolve, options.intervalMs));
  }

  return { status: lastResponse.status ?? "timeout", raw: lastResponse };
}

export interface PollMessagesOptions {
  readonly accountId?: string;
  readonly timeoutMs: number;
  readonly limit: number;
}

export interface PollMessagesResult {
  readonly account: AccountRecord;
  readonly messages: CachedMessage[];
  readonly raw: GetUpdatesResponse;
}

export async function pollMessages(
  store: StateStore,
  config: RuntimeConfig,
  options: PollMessagesOptions
): Promise<PollMessagesResult> {
  const account = await store.getAccount(options.accountId);
  const response: GetUpdatesResponse = await apiRequest<GetUpdatesResponse>({
    config,
    account,
    baseUrl: account.baseUrl,
    endpoint: botEndpoint(account.baseUrl, "getupdates"),
    body: {
      get_updates_buf: account.cursor ?? "",
      base_info: baseInfo(config)
    },
    timeoutMs: options.timeoutMs + 2_000
  }).catch((error) => {
    if (error instanceof Error && error.message === "WeChat API request timed out") {
      return {
        ret: 0,
        msgs: [],
        get_updates_buf: account.cursor
      } satisfies GetUpdatesResponse;
    }

    throw error;
  });

  const messages = collectUpdates(response)
    .slice(0, options.limit)
    .map((update) => normalizeMessage(account.id, update));

  await store.appendMessages(account.id, messages);
  for (const message of messages) {
    if (message.peerId && message.contextToken) {
      await store.saveContext(account.id, message.peerId, message.contextToken);
    }
  }

  const nextCursor = response.get_updates_buf ?? response.next_cursor ?? response.cursor;
  const updatedAccount = nextCursor
    ? { ...account, cursor: nextCursor, updatedAt: new Date().toISOString() }
    : account;
  if (nextCursor) {
    await store.updateAccount(updatedAccount);
  }

  return { account: updatedAccount, messages, raw: response };
}

export interface SendTextOptions {
  readonly accountId?: string;
  readonly to: string;
  readonly text: string;
  readonly contextToken?: string;
}

export async function sendText(
  store: StateStore,
  config: RuntimeConfig,
  options: SendTextOptions
): Promise<unknown> {
  const account = await store.getAccount(options.accountId);
  const contexts = await store.readContexts(account.id);
  const contextToken = options.contextToken ?? contexts[options.to]?.contextToken;
  if (!contextToken) {
    throw new Error(
      "contextToken is required for sendmessage. Poll messages first or pass contextToken explicitly."
    );
  }

  return apiRequest<unknown>({
    config,
    account,
    baseUrl: account.baseUrl,
    endpoint: botEndpoint(account.baseUrl, "sendmessage"),
    body: {
      msg: {
        from_user_id: account.userId ?? "",
        to_user_id: options.to,
        client_id: `wechat-mcp:${Date.now()}:${randomUUID()}`,
        message_type: 2,
        message_state: 2,
        context_token: contextToken,
        item_list: [
          {
            type: 1,
            text_item: {
              text: options.text
            }
          }
        ]
      },
      base_info: baseInfo(config)
    }
  });
}

export interface TypingOptions {
  readonly accountId?: string;
  readonly to: string;
  readonly typing: boolean;
  readonly contextToken?: string;
}

export async function sendTyping(
  store: StateStore,
  config: RuntimeConfig,
  options: TypingOptions
): Promise<unknown> {
  const account = await store.getAccount(options.accountId);
  const contexts = await store.readContexts(account.id);
  const contextToken = options.contextToken ?? contexts[options.to]?.contextToken;
  if (!contextToken) {
    throw new Error(
      "contextToken is required for typing. Poll messages first or pass contextToken explicitly."
    );
  }

  const configResponse = await apiRequest<{ typing_ticket?: string; ret?: number }>({
    config,
    account,
    baseUrl: account.baseUrl,
    endpoint: botEndpoint(account.baseUrl, "getconfig"),
    body: {
      ilink_user_id: options.to,
      context_token: contextToken,
      base_info: baseInfo(config)
    }
  });
  if (!configResponse.typing_ticket) {
    throw new Error("getconfig did not return typing_ticket.");
  }

  return apiRequest<unknown>({
    config,
    account,
    baseUrl: account.baseUrl,
    endpoint: botEndpoint(account.baseUrl, "sendtyping"),
    body: {
      ilink_user_id: options.to,
      typing_ticket: configResponse.typing_ticket,
      status: options.typing ? 1 : 2,
      base_info: baseInfo(config)
    }
  });
}

export async function notifyStart(
  store: StateStore,
  config: RuntimeConfig,
  accountId?: string
): Promise<unknown> {
  const account = await store.getAccount(accountId);
  return apiRequest<unknown>({
    config,
    account,
    baseUrl: account.baseUrl,
    endpoint: botEndpoint(account.baseUrl, "msg/notifystart"),
    body: {
      base_info: baseInfo(config)
    }
  });
}

export async function notifyStop(
  store: StateStore,
  config: RuntimeConfig,
  accountId?: string
): Promise<unknown> {
  const account = await store.getAccount(accountId);
  return apiRequest<unknown>({
    config,
    account,
    baseUrl: account.baseUrl,
    endpoint: botEndpoint(account.baseUrl, "msg/notifystop"),
    body: {
      base_info: baseInfo(config)
    }
  });
}

export function parseBool(value: unknown, fallback: boolean): boolean {
  return boolValue(value) ?? fallback;
}
