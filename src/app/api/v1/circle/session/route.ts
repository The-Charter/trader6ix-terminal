import { withApi } from "@/server/http/with-api";
import { sessionHandler } from "@/server/circle/controller";
import { corsPreflight } from "@/server/http/cors";

export const dynamic = "force-dynamic";

/** A fresh Circle session for the caller, plus their wallet or the setup challenge. */
export const POST = withApi(sessionHandler, { auth: true, idempotent: false, rateLimit: { limit: 30 } });

/** Answers the CORS preflight; Next's own OPTIONS answer carries no CORS headers. */
export const OPTIONS = corsPreflight;
