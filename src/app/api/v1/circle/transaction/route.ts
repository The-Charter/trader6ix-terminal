import { withApi } from "@/server/http/with-api";
import { transactionHandler } from "@/server/circle/controller";
import { corsPreflight } from "@/server/http/cors";

export const dynamic = "force-dynamic";

/** Where an approved Circle transaction is, looked up by the reference from /execute. */
export const GET = withApi(transactionHandler, { auth: true, rateLimit: { limit: 240 } });

/** Answers the CORS preflight; Next's own OPTIONS answer carries no CORS headers. */
export const OPTIONS = corsPreflight;
