import { describe, expect, it } from "vitest";

import { diagnoseAvitoEnv } from "@/server/avito/env";
import { verifyAvitoWebhookPathSecret } from "@/server/services/ai-sales-avito-service";

describe("ai-sales avito env/webhook guards", () => {
  it("diagnoses webhook secret format without leaking values", () => {
    const d = diagnoseAvitoEnv({
      AVITO_CLIENT_ID: "id",
      AVITO_CLIENT_SECRET: "secret-value",
      AVITO_USER_ID: "123",
      AVITO_WEBHOOK_SECRET: "short",
    });
    expect(d.configured).toBe(true);
    expect(d.hasWebhookSecret).toBe(true);
    expect(d.webhookSecretFormatOk).toBe(false);
    expect(JSON.stringify(d)).not.toContain("secret-value");
    expect(JSON.stringify(d)).not.toContain("short");
  });

  it("verifies webhook path secret with timing-safe compare", () => {
    process.env.AVITO_WEBHOOK_SECRET = "x".repeat(24);
    expect(verifyAvitoWebhookPathSecret("x".repeat(24))).toBe(true);
    expect(verifyAvitoWebhookPathSecret("y".repeat(24))).toBe(false);
    expect(verifyAvitoWebhookPathSecret(null)).toBe(false);
    delete process.env.AVITO_WEBHOOK_SECRET;
  });
});
