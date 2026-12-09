import { NextResponse } from "next/server";
import { z } from "zod";

import { assertMutatingRequest } from "@/server/auth/csrf";
import { getDb } from "@/server/db/runtime";
import { jsonError } from "@/server/errors";
import {
  getClientMeta,
  parseBody,
  readJsonBody,
} from "@/server/http/request";
import { requestPasswordReset } from "@/server/services/password-reset-service";

const bodySchema = z.object({
  email: z.string().email().max(320),
});

export async function POST(request: Request) {
  try {
    assertMutatingRequest(request);
    const body = parseBody(bodySchema, await readJsonBody(request));
    const meta = getClientMeta(request);
    const db = getDb();
    const result = await requestPasswordReset(db, {
      email: body.email,
      ip: meta.ip,
      userAgent: meta.userAgent,
    });
    return NextResponse.json(result);
  } catch (err) {
    return jsonError(err);
  }
}
