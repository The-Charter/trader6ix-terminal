import "server-only";
import { randomUUID } from "node:crypto";
import { formatUnits } from "ethers";
import { ApiError, badRequest, unavailable } from "@/server/http/errors";
import type { AuthenticatedUser } from "@/server/auth/types";
import { setCircleWallet } from "@/server/users/repository";
import {
  CIRCLE_BLOCKCHAIN,
  CircleApiError,
  createSession,
  ensureUser,
  findWallet,
  getTransaction,
  listWalletTransactions,
  startContractExecution,
  startWalletSetup,
  type CircleSession,
  type CircleTransaction,
} from "./client";

export interface CircleWalletStatus extends CircleSession {
  /** The user's wallet on the active network, once it exists. */
  wallet: { address: string } | null;
  /** Present while the one-time PIN + wallet setup still has to run. */
  setupChallengeId: string | null;
}

/**
 * Circle failures the user can act on keep Circle's message; anything else is
 * an outage as far as the caller is concerned, and the detail stays in our logs.
 */
function toApiError(err: unknown, what: string): ApiError {
  if (err instanceof ApiError) return err;
  if (err instanceof CircleApiError) {
    console.error(`[circle] ${what}: ${err.message} (status ${err.status}${err.code ? `, code ${err.code}` : ""})`);
    if (err.status >= 400 && err.status < 500 && err.status !== 401 && err.status !== 403) {
      return badRequest(err.message.replace(/^Circle \S+ \S+ failed: /, ""));
    }
  } else {
    console.error(`[circle] ${what}:`, err instanceof Error ? err.message : err);
  }
  return unavailable("The wallet service is temporarily unavailable. Try again in a moment.");
}

/**
 * Everything the browser needs to work with the user's Circle wallet: a fresh
 * session, the wallet if it exists, or the challenge that creates it.
 */
export async function walletStatus(user: AuthenticatedUser): Promise<CircleWalletStatus> {
  try {
    await ensureUser(user.id);
    const session = await createSession(user.id);

    if (user.circleWallet) {
      return { ...session, wallet: { address: user.circleWallet.address }, setupChallengeId: null };
    }

    const existing = await findWallet(session.userToken);
    if (existing) {
      await setCircleWallet(user.id, {
        id: existing.id,
        address: existing.address,
        blockchain: existing.blockchain,
      });
      return { ...session, wallet: { address: existing.address }, setupChallengeId: null };
    }

    const setupChallengeId = await startWalletSetup(session.userToken);
    if (!setupChallengeId) {
      // Set up already, yet no wallet on this network. Circle's testnet and
      // mainnet are separate, so this only happens if setup was abandoned
      // half-way; Circle finishes creating the wallet shortly after.
      throw unavailable(`Your wallet on ${CIRCLE_BLOCKCHAIN} is still being created. Try again in a moment.`);
    }
    return { ...session, wallet: null, setupChallengeId };
  } catch (err) {
    throw toApiError(err, "wallet status");
  }
}

export interface ExecutionStart extends CircleSession {
  challengeId: string;
  /** Our reference for the transaction, used to find it once the user approves. */
  refId: string;
}

/** Prepares a transaction from the user's Circle wallet for them to approve with their PIN. */
export async function startExecution(
  user: AuthenticatedUser,
  tx: { to: string; data: string; value: string }
): Promise<ExecutionStart> {
  if (!user.circleWallet) throw badRequest("Set up your wallet before sending a transaction.");
  try {
    const session = await createSession(user.id);
    const refId = randomUUID();
    const challengeId = await startContractExecution(session.userToken, {
      walletId: user.circleWallet.id,
      contractAddress: tx.to,
      callData: tx.data,
      // Circle takes the native amount in whole USDC; transactions carry 18-decimal wei.
      amount: formatUnits(BigInt(tx.value), 18),
      refId,
    });
    return { ...session, challengeId, refId };
  } catch (err) {
    throw toApiError(err, "start execution");
  }
}

export interface ExecutionStatus {
  /** Circle's transaction state, or null while it is not listed yet. */
  state: string | null;
  txHash: string | null;
  error: string | null;
}

/** Looks up the transaction the user approved, by our reference. */
export async function executionStatus(user: AuthenticatedUser, refId: string): Promise<ExecutionStatus> {
  if (!user.circleWallet) throw badRequest("No wallet is set up for this account.");
  try {
    const session = await createSession(user.id);
    // The list omits refId, so look up the newest few contract calls in full,
    // in parallel; the one being waited for is almost always the newest.
    const candidates = (await listWalletTransactions(session.userToken, user.circleWallet.id))
      .filter((tx) => tx.operation === "CONTRACT_EXECUTION")
      .slice(0, 3);
    const details = await Promise.all(
      candidates.map((candidate) => getTransaction(session.userToken, candidate.id).catch(() => null))
    );
    const match: CircleTransaction | null = details.find((tx) => tx?.refId === refId) ?? null;
    if (!match) return { state: null, txHash: null, error: null };
    return { state: match.state, txHash: match.txHash ?? null, error: match.errorReason ?? null };
  } catch (err) {
    throw toApiError(err, "execution status");
  }
}
