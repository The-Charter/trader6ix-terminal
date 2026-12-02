"use client";

/**
 * The Circle user-controlled wallet a Google user trades from.
 *
 * The server owns the Circle API key and hands the browser a short-lived
 * session plus a challenge id; Circle's Web SDK then shows its own PIN window,
 * so the PIN never touches our code. Every transaction needs that approval —
 * the wallet is non-custodial, for us as much as for Circle.
 *
 * Flow: sign in with Google → `refreshCircleWallet` → no wallet yet →
 * `setUpCircleWallet` (set PIN + security questions, Circle creates the Arc
 * wallet) → the session's `wallet` becomes the Circle address. Swaps go through
 * `sendWithCircle`: our server prepares the call, the user approves it with
 * their PIN, and we wait for Circle to report the transaction hash.
 */

import type { W3SSdk } from "@circle-fin/w3s-pw-web-sdk";
import { apiJson } from "@/components/trader6ix/api-client";
import { readSession, writeSession } from "@/components/trader6ix/session";

export const CIRCLE_APP_ID = process.env.NEXT_PUBLIC_CIRCLE_APP_ID ?? "";

interface CircleSession {
  userToken: string;
  encryptionKey: string;
}

interface WalletStatus extends CircleSession {
  wallet: { address: string } | null;
  setupChallengeId: string | null;
}

interface ExecutionStart extends CircleSession {
  challengeId: string;
  refId: string;
}

interface ExecutionStatus {
  state: string | null;
  txHash: string | null;
  error: string | null;
}

/** Circle error codes worth a sentence the user can act on. */
const CIRCLE_MESSAGES: Record<number, string> = {
  155701: "You cancelled the approval.",
  155112: "That PIN was incorrect.",
  155119: "Your PIN is locked after too many attempts. Try again later.",
  155201: "Not enough USDC in your wallet for the network fee.",
  155202: "Not enough balance for this transaction.",
};

let sdkPromise: Promise<W3SSdk> | null = null;

/** Circle's SDK touches `window` when it loads, so it is imported on first use only. */
function loadSdk(): Promise<W3SSdk> {
  if (!CIRCLE_APP_ID) return Promise.reject(new Error("Circle wallets are not configured (NEXT_PUBLIC_CIRCLE_APP_ID)."));
  sdkPromise ??= import("@circle-fin/w3s-pw-web-sdk")
    .then(({ W3SSdk }) => new W3SSdk({ appSettings: { appId: CIRCLE_APP_ID } }))
    .catch((err) => {
      sdkPromise = null;
      throw err;
    });
  return sdkPromise;
}

/** Shows Circle's window for one challenge and resolves once the user has approved it. */
async function approve(session: CircleSession, challengeId: string): Promise<void> {
  const sdk = await loadSdk();
  sdk.setAuthentication({ userToken: session.userToken, encryptionKey: session.encryptionKey });
  await new Promise<void>((resolve, reject) => {
    sdk.execute(challengeId, (error, result) => {
      if (error) {
        const known = error.code !== undefined ? CIRCLE_MESSAGES[error.code] : undefined;
        reject(new Error(known ?? error.message ?? "The approval did not complete."));
        return;
      }
      if (result?.status === "COMPLETE" || result?.status === "IN_PROGRESS" || result?.status === "PENDING") {
        resolve();
        return;
      }
      reject(new Error(result?.status === "EXPIRED" ? "The approval expired. Try again." : "The approval did not complete."));
    });
  });
}

/** Records the Circle wallet as the session's trading wallet. */
function rememberWallet(address: string): void {
  const current = readSession();
  if (current?.walletKind === "circle" && current.wallet !== address) {
    writeSession({ ...current, wallet: address });
  }
}

/** Asks the server for the user's Circle wallet; records it when it exists. */
export async function refreshCircleWallet(): Promise<WalletStatus> {
  const status = await apiJson<WalletStatus>("/api/v1/circle/session", { method: "POST", noIdempotencyKey: true });
  if (status.wallet) rememberWallet(status.wallet.address);
  return status;
}

/**
 * One-time setup: the user sets a PIN and security questions in Circle's
 * window, then Circle creates their Arc wallet. Returns the wallet address.
 */
export async function setUpCircleWallet(): Promise<string> {
  const status = await refreshCircleWallet();
  if (status.wallet) return status.wallet.address;
  if (!status.setupChallengeId) throw new Error("Wallet setup is not available right now. Try again in a moment.");

  await approve(status, status.setupChallengeId);

  // Circle creates the wallet just after the PIN is set; give it a few seconds.
  for (let attempt = 0; attempt < 10; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    const next = await refreshCircleWallet().catch(() => null);
    if (next?.wallet) return next.wallet.address;
  }
  throw new Error("Your wallet is still being created. Refresh in a moment.");
}

const DONE = new Set(["COMPLETE", "CONFIRMED"]);
const FAILED = new Set(["FAILED", "DENIED", "CANCELLED"]);

/**
 * Sends one transaction from the user's Circle wallet: the server prepares it,
 * the user approves it with their PIN, and this resolves with the on-chain hash.
 */
export async function sendWithCircle(tx: { to: string; data: string; value?: string }): Promise<string> {
  const start = await apiJson<ExecutionStart>("/api/v1/circle/execute", {
    method: "POST",
    body: JSON.stringify({ to: tx.to, data: tx.data, value: tx.value ?? "0" }),
  });

  await approve(start, start.challengeId);

  // Arc settles in about a second; Circle lists the transaction shortly after.
  for (let attempt = 0; attempt < 40; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, attempt < 5 ? 800 : 1_500));
    const status = await apiJson<ExecutionStatus>(
      `/api/v1/circle/transaction?refId=${encodeURIComponent(start.refId)}`
    ).catch(() => null);
    if (!status?.state) continue;
    if (FAILED.has(status.state)) {
      throw new Error(status.error ? `Transaction failed: ${status.error}` : "The transaction failed.");
    }
    if (status.txHash && DONE.has(status.state)) return status.txHash;
  }
  throw new Error("The transaction was approved but has not confirmed yet. Check Portfolio in a moment.");
}
