import { appendFile, chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { loadConfig, type RuntimeConfig } from "./config.js";
import { isRecord, stringValue } from "./json.js";
import type {
  AccountRecord,
  CachedMessage,
  ContextEntry,
  LoginSession,
  StoredState
} from "./types.js";

const stateFileName = "state.json";

export class StateStore {
  readonly config: RuntimeConfig;

  constructor(config: RuntimeConfig = loadConfig()) {
    this.config = config;
  }

  private get statePath(): string {
    return path.join(this.config.stateDir, stateFileName);
  }

  private get sessionsDir(): string {
    return path.join(this.config.stateDir, "login-sessions");
  }

  private get messagesDir(): string {
    return path.join(this.config.stateDir, "messages");
  }

  private get contextsDir(): string {
    return path.join(this.config.stateDir, "contexts");
  }

  private get processedDir(): string {
    return path.join(this.config.stateDir, "processed");
  }

  async ensure(): Promise<void> {
    await mkdir(this.config.stateDir, { recursive: true, mode: 0o700 });
    await mkdir(this.sessionsDir, { recursive: true, mode: 0o700 });
    await mkdir(this.messagesDir, { recursive: true, mode: 0o700 });
    await mkdir(this.contextsDir, { recursive: true, mode: 0o700 });
    await mkdir(this.processedDir, { recursive: true, mode: 0o700 });
    await chmod(this.config.stateDir, 0o700).catch(() => undefined);
  }

  async readState(): Promise<StoredState> {
    await this.ensure();
    try {
      const text = await readFile(this.statePath, "utf8");
      const parsed = JSON.parse(text) as unknown;
      if (!isRecord(parsed) || !isRecord(parsed.accounts)) {
        return { accounts: {} };
      }

      const accounts: Record<string, AccountRecord> = {};
      for (const [id, value] of Object.entries(parsed.accounts)) {
        if (!isRecord(value)) {
          continue;
        }

        const botToken = stringValue(value.botToken);
        const baseUrl = stringValue(value.baseUrl);
        const loginBaseUrl = stringValue(value.loginBaseUrl);
        const createdAt = stringValue(value.createdAt);
        const updatedAt = stringValue(value.updatedAt);
        if (!botToken || !baseUrl || !loginBaseUrl || !createdAt || !updatedAt) {
          continue;
        }

        accounts[id] = {
          id,
          displayName: stringValue(value.displayName),
          botToken,
          baseUrl,
          botId: stringValue(value.botId),
          userId: stringValue(value.userId),
          loginBaseUrl,
          createdAt,
          updatedAt,
          cursor: stringValue(value.cursor)
        };
      }

      return {
        accounts,
        defaultAccountId: stringValue(parsed.defaultAccountId)
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return { accounts: {} };
      }

      throw error;
    }
  }

  async writeState(state: StoredState): Promise<void> {
    await this.ensure();
    const tempPath = `${this.statePath}.${process.pid}.${Date.now()}.tmp`;
    await writeFile(tempPath, `${JSON.stringify(state, null, 2)}\n`, {
      mode: 0o600
    });
    await rename(tempPath, this.statePath);
    await chmod(this.statePath, 0o600).catch(() => undefined);
  }

  async saveAccount(account: AccountRecord, makeDefault = true): Promise<void> {
    const state = await this.readState();
    const accounts = { ...state.accounts, [account.id]: account };
    await this.writeState({
      accounts,
      defaultAccountId:
        makeDefault || !state.defaultAccountId ? account.id : state.defaultAccountId
    });
  }

  async updateAccount(account: AccountRecord): Promise<void> {
    const state = await this.readState();
    if (!state.accounts[account.id]) {
      throw new Error(`Unknown WeChat account: ${account.id}`);
    }

    await this.writeState({
      ...state,
      accounts: { ...state.accounts, [account.id]: account }
    });
  }

  async setDefaultAccount(accountId: string): Promise<AccountRecord> {
    const state = await this.readState();
    const account = state.accounts[accountId];
    if (!account) {
      throw new Error(`Unknown WeChat account: ${accountId}`);
    }

    await this.writeState({ ...state, defaultAccountId: accountId });
    return account;
  }

  async getAccount(accountId?: string): Promise<AccountRecord> {
    const state = await this.readState();
    const resolvedId = accountId ?? state.defaultAccountId;
    if (!resolvedId) {
      throw new Error("No WeChat account is logged in. Run wechat_login_start first.");
    }

    const account = state.accounts[resolvedId];
    if (!account) {
      throw new Error(`Unknown WeChat account: ${resolvedId}`);
    }

    return account;
  }

  async saveLoginSession(session: Omit<LoginSession, "sessionKey">): Promise<LoginSession> {
    await this.ensure();
    const saved: LoginSession = {
      ...session,
      sessionKey: randomUUID()
    };
    await writeFile(
      path.join(this.sessionsDir, `${saved.sessionKey}.json`),
      `${JSON.stringify(saved, null, 2)}\n`,
      { mode: 0o600 }
    );
    return saved;
  }

  async readLoginSession(sessionKey: string): Promise<LoginSession> {
    const text = await readFile(path.join(this.sessionsDir, `${sessionKey}.json`), "utf8");
    return JSON.parse(text) as LoginSession;
  }

  async updateLoginSession(session: LoginSession): Promise<void> {
    await writeFile(
      path.join(this.sessionsDir, `${session.sessionKey}.json`),
      `${JSON.stringify(session, null, 2)}\n`,
      { mode: 0o600 }
    );
  }

  async appendMessages(accountId: string, messages: CachedMessage[]): Promise<void> {
    if (messages.length === 0) {
      return;
    }

    await this.ensure();
    const lines = messages.map((message) => JSON.stringify(message)).join("\n");
    await appendFile(path.join(this.messagesDir, `${accountId}.jsonl`), `${lines}\n`, {
      mode: 0o600
    });
  }

  async readRecentMessages(accountId: string, limit: number): Promise<CachedMessage[]> {
    try {
      const text = await readFile(path.join(this.messagesDir, `${accountId}.jsonl`), "utf8");
      return text
        .trimEnd()
        .split("\n")
        .filter(Boolean)
        .slice(-limit)
        .map((line) => JSON.parse(line) as CachedMessage);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return [];
      }

      throw error;
    }
  }

  async saveContext(accountId: string, peerId: string, contextToken: string): Promise<void> {
    await this.ensure();
    const contexts = await this.readContexts(accountId);
    contexts[peerId] = {
      peerId,
      contextToken,
      updatedAt: new Date().toISOString()
    };
    await writeFile(
      path.join(this.contextsDir, `${accountId}.json`),
      `${JSON.stringify(contexts, null, 2)}\n`,
      { mode: 0o600 }
    );
  }

  async readContexts(accountId: string): Promise<Record<string, ContextEntry>> {
    try {
      const text = await readFile(path.join(this.contextsDir, `${accountId}.json`), "utf8");
      const parsed = JSON.parse(text) as unknown;
      if (!isRecord(parsed)) {
        return {};
      }

      const contexts: Record<string, ContextEntry> = {};
      for (const [peerId, value] of Object.entries(parsed)) {
        if (!isRecord(value)) {
          continue;
        }

        const contextToken = stringValue(value.contextToken);
        const updatedAt = stringValue(value.updatedAt);
        if (!contextToken || !updatedAt) {
          continue;
        }

        contexts[peerId] = { peerId, contextToken, updatedAt };
      }
      return contexts;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return {};
      }

      throw error;
    }
  }

  async readProcessedMessageIds(accountId: string): Promise<Set<string>> {
    try {
      const text = await readFile(path.join(this.processedDir, `${accountId}.json`), "utf8");
      const parsed = JSON.parse(text) as unknown;
      if (!Array.isArray(parsed)) {
        return new Set();
      }

      return new Set(parsed.filter((value): value is string => typeof value === "string"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return new Set();
      }

      throw error;
    }
  }

  async rememberProcessedMessageIds(
    accountId: string,
    ids: Iterable<string>,
    maxEntries = 2_000
  ): Promise<void> {
    await this.ensure();
    const existing = await this.readProcessedMessageIds(accountId);
    for (const id of ids) {
      existing.delete(id);
      existing.add(id);
    }

    const retained = [...existing].slice(-maxEntries);
    await writeFile(
      path.join(this.processedDir, `${accountId}.json`),
      `${JSON.stringify(retained, null, 2)}\n`,
      { mode: 0o600 }
    );
  }
}

export function accountIdFromLogin(response: {
  readonly ilink_bot_id?: string;
  readonly bot_id?: string;
  readonly ilink_user_id?: string;
  readonly user_id?: string;
}): string {
  const raw =
    response.ilink_bot_id ??
    response.bot_id ??
    response.ilink_user_id ??
    response.user_id ??
    randomUUID();
  return raw.replace(/[^a-zA-Z0-9_.:-]/g, "_");
}
