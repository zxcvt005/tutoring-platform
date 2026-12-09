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
import { confirmPasswordReset } from "@/server/services/password-reset-service";

const bodySchema = z.object({
  token: z.string().min(10).max(200),
  password: z.string().min(10).max(200),
  passwordConfirm: z.string().min(10).max(200),
});

export async function POST(request: Request) {
  try {
    assertMutatingRequest(request);
    const body = parseBody(bodySchema, await readJsonBody(request));
    const meta = getClientMeta(request);
    const db = getDb();
    const result = await confirmPasswordReset(db, {
      token: body.token,
      password: body.password,
      passwordConfirm: body.passwordConfirm,
      ip: meta.ip,
    });
    return NextResponse.json(result);
  } catch (err) {
    return jsonError(err);
  }
}
