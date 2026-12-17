import { describe, expect, it } from "vitest";

import {
  AI_SALES_AVITO_BASE,
  AI_SALES_BASE,
  aiSalesAvitoNavItems,
  isAiSalesAvitoHome,
  isAiSalesAvitoPath,
} from "@/lib/ai-sales/nav";
import { direkciyaNavItems } from "@/lib/cabinet-nav";

describe("ai-sales navigation", () => {
  it("exposes Avito subsection routes under ИИ-агент", () => {
    expect(AI_SALES_BASE).toBe("/direkciya/ai-agent");
    expect(AI_SALES_AVITO_BASE).toBe("/direkciya/ai-agent/avito");
    expect(aiSalesAvitoNavItems.map((i) => i.label)).toEqual([
      "Обзор",
      "Диалоги",
      "Воронки",
      "База знаний агента",
      "Поведение",
      "Telegram",
      "Аналитика",
    ]);
  });

  it("detects overview vs nested paths", () => {
    expect(isAiSalesAvitoHome(AI_SALES_AVITO_BASE)).toBe(true);
    expect(isAiSalesAvitoHome(`${AI_SALES_AVITO_BASE}/dialogs`)).toBe(false);
    expect(isAiSalesAvitoPath(`${AI_SALES_AVITO_BASE}/funnels`)).toBe(true);
    expect(isAiSalesAvitoPath("/direkciya/knowledge")).toBe(false);
  });

  it("keeps school knowledge separate from agent knowledge route", () => {
    expect(direkciyaNavItems.some((i) => i.href === "/direkciya/knowledge")).toBe(
      true
    );
    expect(
      aiSalesAvitoNavItems.some(
        (i) => i.href === `${AI_SALES_AVITO_BASE}/knowledge`
      )
    ).toBe(true);
    expect(
      aiSalesAvitoNavItems.every((i) => i.href !== "/direkciya/knowledge")
    ).toBe(true);
  });
});
