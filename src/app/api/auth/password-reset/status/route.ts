import { NextResponse } from "next/server";

import { getDb } from "@/server/db/runtime";
import { jsonError } from "@/server/errors";
import { getPasswordResetTokenStatus } from "@/server/services/password-reset-service";

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const token = url.searchParams.get("token") ?? "";
    const db = getDb();
    const result = await getPasswordResetTokenStatus(db, token);
    return NextResponse.json(result);
  } catch (err) {
    return jsonError(err);
  }
}
