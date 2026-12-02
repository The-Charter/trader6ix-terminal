import "server-only";
import { randomUUID } from "node:crypto";
import { IS_ARC_MAINNET } from "@/lib/arc-network";

/**
 * Server-side client for Circle user-controlled wallets (PIN method).
 *
 * The API key stays on the server. The browser only ever receives a short-lived
 * per-user session (`userToken` + `encryptionKey`) and a challenge id, which it
 * hands to Circle's Web SDK so the user approves with their PIN. Circle cannot
 * move funds without that approval, and neither can we: the wallets are
 * non-custodial.
 *
 * Circle's userId is our own users.id, so a Circle user maps to exactly one of
 * our accounts and the mapping needs no extra table.
 */

const API_BASE = "https://api.circle.com/v1/w3s";

/** Circle's code for the active Arc network. Testnet keys only work with ARC-TESTNET. */
export const CIRCLE_BLOCKCHAIN = IS_ARC_MAINNET ? "ARC" : "ARC-TESTNET";

/** Circle error codes this integration branches on. */
export const CIRCLE_ERRORS = {
  USER_ALREADY_EXISTS: 155101,
  USER_ALREADY_INITIALIZED: 155106,
} as const;

export class CircleApiError extends Error {
  readonly status: number;
  readonly code?: number;

  constructor(message: string, status: number, code?: number) {
    super(message);
    this.name = "CircleApiError";
    this.status = status;
    this.code = code;
  }
}

function requireApiKey(): string {
  const key = process.env.CIRCLE_API_KEY;
  if (!key) {
    throw new CircleApiError("Missing CIRCLE_API_KEY. Add it to the server environment (never NEXT_PUBLIC_).", 500);
  }
  return key;
}

interface CircleRequestOptions {
  method?: "GET" | "POST";
  body?: unknown;
  /** The user's session token, for calls made on that user's behalf. */
  userToken?: string;
}

async function circleFetch<T>(path: string, options: CircleRequestOptions = {}): Promise<T> {
  const { method = "GET", body, userToken } = options;
  const apiKey = requireApiKey();

  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: "application/json",
        ...(userToken ? { "X-User-Token": userToken } : {}),
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    });
  } catch (err) {
    throw new CircleApiError(`Could not reach Circle: ${err instanceof Error ? err.message : "network error"}`, 502);
  }

  const text = await response.text();
  let parsed: { data?: T; code?: unknown; message?: unknown } | null = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
  }

  if (!response.ok) {
    const code = typeof parsed?.code === "number" ? parsed.code : undefined;
    const message = typeof parsed?.message === "string" ? parsed.message : `HTTP ${response.status}`;
    // Never include the Authorization header, the key or a user token in a message.
    throw new CircleApiError(`Circle ${method} ${path.split("?")[0]} failed: ${message}`, response.status, code);
  }

  return (parsed?.data ?? ({} as T)) as T;
}

export interface CircleSession {
  userToken: string;
  encryptionKey: string;
}

export interface CircleWallet {
  id: string;
  address: string;
  blockchain: string;
  state: string;
  accountType?: string;
}

export interface CircleTransaction {
  id: string;
  state: string;
  operation?: string;
  txHash?: string;
  /** Only returned by `getTransaction`; the list endpoint leaves it out. */
  refId?: string;
  contractAddress?: string;
  createDate?: string;
  errorReason?: string;
}

/** Creates the Circle user for `userId`. A user that already exists is fine. */
export async function ensureUser(userId: string): Promise<void> {
  try {
    await circleFetch("/users", { method: "POST", body: { userId } });
  } catch (err) {
    if (err instanceof CircleApiError && err.code === CIRCLE_ERRORS.USER_ALREADY_EXISTS) return;
    throw err;
  }
}

/** A short-lived session for one user (Circle documents about 60 minutes). */
export async function createSession(userId: string): Promise<CircleSession> {
  const data = await circleFetch<{ userToken?: string; encryptionKey?: string }>("/users/token", {
    method: "POST",
    body: { userId },
  });
  if (!data.userToken || !data.encryptionKey) {
    throw new CircleApiError("Circle returned an incomplete user session.", 502);
  }
  return { userToken: data.userToken, encryptionKey: data.encryptionKey };
}

/**
 * Starts the one-time setup: the user sets a PIN and security questions, and
 * Circle creates an EOA wallet on the active Arc network. Returns null when the
 * user has already done this.
 */
export async function startWalletSetup(userToken: string): Promise<string | null> {
  try {
    const data = await circleFetch<{ challengeId?: string }>("/user/initialize", {
      method: "POST",
      userToken,
      body: { idempotencyKey: randomUUID(), accountType: "EOA", blockchains: [CIRCLE_BLOCKCHAIN] },
    });
    if (!data.challengeId) throw new CircleApiError("Circle did not return a setup challenge.", 502);
    return data.challengeId;
  } catch (err) {
    if (err instanceof CircleApiError && err.code === CIRCLE_ERRORS.USER_ALREADY_INITIALIZED) return null;
    throw err;
  }
}

/** The user's live wallet on the active network, if they have one. */
export async function findWallet(userToken: string): Promise<CircleWallet | null> {
  const data = await circleFetch<{ wallets?: CircleWallet[] }>(
    `/wallets?blockchain=${encodeURIComponent(CIRCLE_BLOCKCHAIN)}&pageSize=10`,
    { userToken }
  );
  return (data.wallets ?? []).find((wallet) => wallet.state === "LIVE" && wallet.blockchain === CIRCLE_BLOCKCHAIN) ?? null;
}

/**
 * Prepares a contract call for the user to approve. `amount` is the native value
 * in whole USDC units (Circle's format), "0" for plain token calls.
 */
export async function startContractExecution(
  userToken: string,
  input: { walletId: string; contractAddress: string; callData: string; amount: string; refId: string }
): Promise<string> {
  const data = await circleFetch<{ challengeId?: string }>("/user/transactions/contractExecution", {
    method: "POST",
    userToken,
    body: {
      idempotencyKey: randomUUID(),
      walletId: input.walletId,
      contractAddress: input.contractAddress,
      callData: input.callData,
      ...(input.amount !== "0" ? { amount: input.amount } : {}),
      feeLevel: "MEDIUM",
      refId: input.refId,
    },
  });
  if (!data.challengeId) throw new CircleApiError("Circle did not return a transaction challenge.", 502);
  return data.challengeId;
}

/** Recent transactions from the user's wallet, newest first. These carry no `refId`. */
export async function listWalletTransactions(userToken: string, walletId: string): Promise<CircleTransaction[]> {
  const data = await circleFetch<{ transactions?: CircleTransaction[] }>(
    `/transactions?walletIds=${encodeURIComponent(walletId)}&pageSize=10&order=DESC`,
    { userToken }
  );
  return data.transactions ?? [];
}

/** One transaction in full, including the `refId` it was created with. */
export async function getTransaction(userToken: string, id: string): Promise<CircleTransaction | null> {
  const data = await circleFetch<{ transaction?: CircleTransaction }>(`/transactions/${encodeURIComponent(id)}`, {
    userToken,
  });
  return data.transaction ?? null;
}
