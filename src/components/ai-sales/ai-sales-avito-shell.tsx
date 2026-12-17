"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

import {
  AI_SALES_AVITO_BASE,
  aiSalesAvitoNavItems,
  isAiSalesAvitoHome,
} from "@/lib/ai-sales/nav";
import { cn } from "@/lib/utils";

export function AiSalesAvitoShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-1">
        <p className="text-[0.65rem] font-semibold tracking-[0.14em] text-muted-foreground uppercase">
          ИИ-агент · Авито
        </p>
        <p className="text-sm text-muted-foreground">
          Центр управления менеджером продаж. Интеграции пока не подключены —
          экраны готовы к данным backend.
        </p>
      </div>

      <nav
        aria-label="Разделы ИИ-агента Авито"
        className="flex gap-1 overflow-x-auto pb-1 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {aiSalesAvitoNavItems.map((item) => {
          const active = isAiSalesAvitoHome(item.href)
            ? pathname === AI_SALES_AVITO_BASE
            : pathname === item.href || pathname.startsWith(`${item.href}/`);
          return (
            <Link
              key={item.href}
              href={item.href}
              className={cn(
                "shrink-0 rounded-full px-3 py-1.5 text-sm transition-colors",
                active
                  ? "bg-sidebar-accent font-medium text-sidebar-accent-foreground"
                  : "text-muted-foreground hover:bg-muted/70 hover:text-foreground"
              )}
            >
              {item.label}
            </Link>
          );
        })}
      </nav>

      <div>{children}</div>
    </div>
  );
}
