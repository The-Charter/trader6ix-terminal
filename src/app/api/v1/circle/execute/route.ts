import { withApi } from "@/server/http/with-api";
import { executeHandler } from "@/server/circle/controller";
import { corsPreflight } from "@/server/http/cors";

export const dynamic = "force-dynamic";

/** Prepares a transaction from the caller's Circle wallet for them to approve with their PIN. */
export const POST = withApi(executeHandler, { auth: true, idempotent: true, rateLimit: { limit: 30 } });

/** Answers the CORS preflight; Next's own OPTIONS answer carries no CORS headers. */
export const OPTIONS = corsPreflight;
