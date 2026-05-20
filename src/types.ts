export interface AccountRecord {
  readonly id: string;
  readonly displayName?: string;
  readonly botToken: string;
  readonly baseUrl: string;
  readonly botId?: string;
  readonly userId?: string;
  readonly loginBaseUrl: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly cursor?: string;
}

export interface LoginSession {
  readonly sessionKey: string;
  readonly qrcode: string;
  readonly qrcodeUrl?: string;
  readonly loginBaseUrl: string;
  readonly botType: string;
  readonly createdAt: string;
  readonly lastStatus?: string;
}

export interface StoredState {
  readonly defaultAccountId?: string;
  readonly accounts: Record<string, AccountRecord>;
}

export interface WeChatApiError extends Error {
  readonly status?: number;
  readonly body?: string;
}

export interface LoginQrResponse {
  readonly errcode?: number;
  readonly errmsg?: string;
  readonly qrcode_img_content?: string;
  readonly qrcode?: string;
  readonly uuid?: string;
}

export interface LoginStatusResponse {
  readonly errcode?: number;
  readonly errmsg?: string;
  readonly status?: string;
  readonly bot_token?: string;
  readonly token?: string;
  readonly ilink_bot_id?: string;
  readonly bot_id?: string;
  readonly ilink_user_id?: string;
  readonly user_id?: string;
  readonly baseurl?: string;
  readonly base_url?: string;
  readonly redirect_host?: string;
}

export interface GetUpdatesResponse {
  readonly errcode?: number;
  readonly errmsg?: string;
  readonly ret?: number;
  readonly next_cursor?: string;
  readonly cursor?: string;
  readonly get_updates_buf?: string;
  readonly updates?: unknown[];
  readonly messages?: unknown[];
  readonly msgs?: unknown[];
  readonly longpolling_timeout_ms?: number;
}

export interface CachedMessage {
  readonly accountId: string;
  readonly messageId: string;
  readonly peerId?: string;
  readonly peerName?: string;
  readonly senderId?: string;
  readonly senderName?: string;
  readonly text?: string;
  readonly messageType?: string;
  readonly contextToken?: string;
  readonly raw: unknown;
  readonly receivedAt: string;
}

export interface ContextEntry {
  readonly peerId: string;
  readonly contextToken: string;
  readonly updatedAt: string;
}
