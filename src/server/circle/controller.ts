import "server-only";
import type { NextRequest } from "next/server";
import { z } from "zod";
import { jsonOk } from "@/server/http/responses";
import { parseJson } from "@/server/http/validation";
import { ApiError, badRequest } from "@/server/http/errors";
import type { RequestContext } from "@/server/http/context";
import * as service from "./service";

const executeSchema = z.object({
  to: z.string().regex(/^0x[a-fA-F0-9]{40}$/, "to must be a 0x address"),
  data: z.string().regex(/^0x[a-fA-F0-9]{8,}$/, "data must be hex call data"),
  // Tower sends wei as decimal or 0x-hex; BigInt() reads both.
  value: z
    .string()
    .regex(/^(0x[0-9a-fA-F]+|\d+)$/, "value must be wei, as a decimal or 0x-hex number")
    .optional(),
});

const REF_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function requireUser(ctx: RequestContext) {
  if (!ctx.user) throw new ApiError("UNAUTHORIZED", "Authentication required.");
  return ctx.user;
}

export async function sessionHandler(_req: NextRequest, ctx: RequestContext) {
  return jsonOk(await service.walletStatus(requireUser(ctx)));
}

export async function executeHandler(req: NextRequest, ctx: RequestContext) {
  const { to, data, value } = await parseJson(req, executeSchema);
  return jsonOk(await service.startExecution(requireUser(ctx), { to, data, value: value ?? "0" }), 201);
}

export async function transactionHandler(req: NextRequest, ctx: RequestContext) {
  const refId = req.nextUrl.searchParams.get("refId") ?? "";
  if (!REF_ID.test(refId)) throw badRequest("refId must be the reference returned when the transaction started.");
  return jsonOk(await service.executionStatus(requireUser(ctx), refId));
}
