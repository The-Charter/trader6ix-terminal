"use client";

import { useEffect, useState } from "react";
import { refreshCircleWallet, setUpCircleWallet } from "@/components/trader6ix/circle-wallet";

type SetupState = "checking" | "needs-setup" | "creating" | "error";

/**
 * Shown to a Google user who has no Circle wallet on this device yet.
 *
 * It first asks the server whether the wallet already exists (a returning user
 * on a new browser) — the session picks it up and the page re-renders with it.
 * Otherwise it offers the one-time setup: Circle's window asks for a PIN and
 * security questions, then creates the wallet.
 */
export function CircleWalletSetup() {
  const [state, setState] = useState<SetupState>("checking");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    refreshCircleWallet()
      .then((status) => {
        if (!cancelled && !status.wallet) setState("needs-setup");
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : "Could not reach the wallet service.");
        setState("error");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const create = async () => {
    setState("creating");
    setError(null);
    try {
      await setUpCircleWallet();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Wallet setup did not complete.");
      setState("needs-setup");
    }
  };

  if (state === "checking") {
    return (
      <div className="pf-connect">
        <h1>Loading your wallet…</h1>
        <p>Checking your Trader6ix wallet on Arc.</p>
      </div>
    );
  }

  if (state === "error") {
    return (
      <div className="pf-connect">
        <h1>Your wallet is unavailable</h1>
        <p>{error}</p>
        <button type="button" className="pf-connect-btn" onClick={() => window.location.reload()}>
          Try again
        </button>
      </div>
    );
  }

  return (
    <div className="pf-connect">
      <h1>Create your wallet</h1>
      <p>
        Your Trader6ix wallet on Arc is secured by Circle. You&rsquo;ll set a 6-digit PIN to approve
        every transaction, and only you can move your funds.
      </p>
      {error && <p className="pf-error">{error}</p>}
      <button type="button" className="pf-connect-btn" onClick={create} disabled={state === "creating"}>
        {state === "creating" ? "Setting up…" : "Create wallet"}
      </button>
    </div>
  );
}
