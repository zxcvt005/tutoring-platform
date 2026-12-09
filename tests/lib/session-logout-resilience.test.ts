import { describe, expect, it, vi } from "vitest";

/**
 * Выход при мёртвой сессии не должен зависеть от CSRF.
 * Проверяем контракт apiLogout: сеть/CSRF-сбой не пробрасывается наружу.
 */
describe("apiLogout resilience", () => {
  it("swallows CSRF and network failures so local cleanup can proceed", async () => {
    vi.resetModules();
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/auth/csrf")) {
        throw new Error("csrf unavailable");
      }
      if (url.includes("/api/auth/logout")) {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return new Response("{}", { status: 500 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const { apiLogout } = await import("@/lib/store/api-client");
    await expect(apiLogout()).resolves.toBeUndefined();
    expect(
      fetchMock.mock.calls.some((c) => String(c[0]).includes("/api/auth/logout"))
    ).toBe(true);

    vi.unstubAllGlobals();
  });
});
