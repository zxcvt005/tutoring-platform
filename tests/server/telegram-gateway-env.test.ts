import { describe, expect, it } from "vitest";
import {
  readTelegramApiBase,
  readTelegramGatewayCaPem,
  readTelegramGatewayToken,
} from "@/server/telegram/env";

describe("telegram gateway env", () => {
  it("reads TELEGRAM_API_BASE without trailing slash", () => {
    expect(
      readTelegramApiBase({
        TELEGRAM_API_BASE: "https://185.142.99.247:8443/",
      })
    ).toBe("https://185.142.99.247:8443");
  });

  it("expands escaped newlines in TELEGRAM_GATEWAY_CA_PEM", () => {
    const pem = readTelegramGatewayCaPem({
      TELEGRAM_GATEWAY_CA_PEM:
        "-----BEGIN CERTIFICATE-----\\nABC\\n-----END CERTIFICATE-----",
    });
    expect(pem).toContain("\nABC\n");
    expect(pem.startsWith("-----BEGIN CERTIFICATE-----")).toBe(true);
  });

  it("strips wrapping quotes from gateway token and CA PEM", () => {
    expect(
      readTelegramGatewayToken({ TELEGRAM_GATEWAY_TOKEN: '"secret"' })
    ).toBe("secret");
    const pem = readTelegramGatewayCaPem({
      TELEGRAM_GATEWAY_CA_PEM:
        '"-----BEGIN CERTIFICATE-----\\nABC\\n-----END CERTIFICATE-----"',
    });
    expect(pem.startsWith("-----BEGIN CERTIFICATE-----")).toBe(true);
  });

  it("reads gateway token", () => {
    expect(
      readTelegramGatewayToken({ TELEGRAM_GATEWAY_TOKEN: "  secret  " })
    ).toBe("secret");
  });
});
