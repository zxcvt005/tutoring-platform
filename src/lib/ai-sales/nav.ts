import type { AiSalesAvitoNavItem } from "@/lib/ai-sales/types";

export const AI_SALES_BASE = "/direkciya/ai-agent";
export const AI_SALES_AVITO_BASE = `${AI_SALES_BASE}/avito`;

export const aiSalesAvitoNavItems: AiSalesAvitoNavItem[] = [
  { href: AI_SALES_AVITO_BASE, label: "Обзор" },
  { href: `${AI_SALES_AVITO_BASE}/dialogs`, label: "Диалоги" },
  { href: `${AI_SALES_AVITO_BASE}/funnels`, label: "Воронки" },
  { href: `${AI_SALES_AVITO_BASE}/knowledge`, label: "База знаний агента" },
  { href: `${AI_SALES_AVITO_BASE}/behavior`, label: "Поведение" },
  { href: `${AI_SALES_AVITO_BASE}/telegram`, label: "Telegram" },
  { href: `${AI_SALES_AVITO_BASE}/analytics`, label: "Аналитика" },
];

export function isAiSalesAvitoHome(pathname: string): boolean {
  return pathname === AI_SALES_AVITO_BASE;
}

export function isAiSalesAvitoPath(pathname: string): boolean {
  return (
    pathname === AI_SALES_AVITO_BASE ||
    pathname.startsWith(`${AI_SALES_AVITO_BASE}/`)
  );
}
