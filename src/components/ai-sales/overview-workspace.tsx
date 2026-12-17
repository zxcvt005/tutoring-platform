"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

import { IntegrationStatusBadge } from "@/components/ai-sales/integration-status-badge";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { AI_SALES_AVITO_BASE } from "@/lib/ai-sales/nav";
import type { IntegrationStatus } from "@/lib/ai-sales/types";
import { apiPlatform } from "@/lib/store/api-client";

type StatCard = {
  label: string;
  value: string;
  hint: string;
};

type TelegramStatusLite = {
  bot: { configured: boolean; username: string | null };
  operator: { linked: boolean };
  webhook: { matchesExpected: boolean };
};

type AvitoStatusLite = {
  env: { configured: boolean };
  webhook: { matchesExpected: boolean };
  sync: { conversationCount: number; lastSyncAt: string | null };
};

export function AiSalesOverviewWorkspace() {
  const [telegram, setTelegram] = useState<TelegramStatusLite | null>(null);
  const [avito, setAvito] = useState<AvitoStatusLite | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const [tgResult, avResult] = await Promise.allSettled([
        apiPlatform<TelegramStatusLite>("getAiSalesTelegramStatus"),
        apiPlatform<AvitoStatusLite>("getAiSalesAvitoStatus"),
      ]);
      if (cancelled) return;
      setTelegram(tgResult.status === "fulfilled" ? tgResult.value : null);
      setAvito(avResult.status === "fulfilled" ? avResult.value : null);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const telegramBotStatus: IntegrationStatus = telegram?.bot.configured
    ? "connected"
    : "not_connected";
  const telegramOwnerStatus: IntegrationStatus = telegram?.operator.linked
    ? "connected"
    : "not_connected";
  const avitoStatus: IntegrationStatus = avito?.env.configured
    ? avito.webhook.matchesExpected
      ? "connected"
      : "error"
    : "not_connected";

  const stats: StatCard[] = [
    {
      label: "Диалоги",
      value:
        avito != null ? String(avito.sync.conversationCount) : "—",
      hint: avito?.sync.lastSyncAt
        ? `Синхронизация ${new Date(avito.sync.lastSyncAt).toLocaleString("ru-RU")}`
        : "После синхронизации с Авито",
    },
    {
      label: "Черновики на подтверждении",
      value: "—",
      hint: "Очередь Telegram / сайта",
    },
    {
      label: "Telegram",
      value: telegram?.operator.linked
        ? "Привязан"
        : telegram?.bot.configured
          ? "Бот есть"
          : "Не настроен",
      hint: telegram?.bot.username
        ? `@${telegram.bot.username}`
        : "Раздел Telegram",
    },
  ];

  return (
    <div className="space-y-6">
      <PageHeader
        title="Обзор"
        description="Состояние интеграций и оперативный снимок ИИ-менеджера по Авито."
        actions={
          <Button
            nativeButton={false}
            render={<Link href={`${AI_SALES_AVITO_BASE}/dialogs`} />}
          >
            К диалогам
          </Button>
        }
      />

      <section className="grid gap-3 sm:grid-cols-3">
        {stats.map((stat) => (
          <div
            key={stat.label}
            className="panel rounded-xl border border-border/70 px-4 py-3"
          >
            <p className="text-[0.7rem] font-semibold tracking-[0.08em] text-muted-foreground uppercase">
              {stat.label}
            </p>
            <p className="font-display mt-2 text-3xl font-semibold tabular-nums tracking-tight">
              {stat.value}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">{stat.hint}</p>
          </div>
        ))}
      </section>

      <section className="panel overflow-hidden rounded-xl border border-border/70">
        <div className="border-b border-border/70 px-5 py-4">
          <h2 className="font-display text-lg font-semibold tracking-tight">
            Интеграции
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Авито: получение диалогов без автоответов. LLM — позже.
          </p>
        </div>
        <ul className="divide-y divide-border/70">
          <li className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <p className="font-medium">Авито Messenger API</p>
                <IntegrationStatusBadge status={avitoStatus} />
              </div>
              <p className="text-sm text-muted-foreground">
                {avito?.env.configured
                  ? avito.webhook.matchesExpected
                    ? "Ключи есть, webhook совпадает с ожидаемым."
                    : "Ключи есть — зарегистрируйте webhook и синхронизируйте диалоги."
                  : "Задайте AVITO_CLIENT_ID / SECRET / USER_ID в env."}
              </p>
            </div>
            <Button
              variant="outline"
              size="sm"
              nativeButton={false}
              render={<Link href={`${AI_SALES_AVITO_BASE}/dialogs`} />}
            >
              К диалогам
            </Button>
          </li>
          <li className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <p className="font-medium">Telegram-бот</p>
                <IntegrationStatusBadge status={telegramBotStatus} />
                {telegram?.operator.linked ? (
                  <IntegrationStatusBadge status={telegramOwnerStatus} />
                ) : null}
              </div>
              <p className="text-sm text-muted-foreground">
                {telegram?.operator.linked
                  ? "Владелец привязан. Можно слать тестовые уведомления."
                  : telegram?.bot.configured
                    ? telegram.webhook.matchesExpected
                      ? "Бот настроен — привяжите аккаунт в разделе Telegram."
                      : "Бот в env есть — зарегистрируйте webhook и привяжите аккаунт."
                    : "Задайте TELEGRAM_BOT_TOKEN и TELEGRAM_WEBHOOK_SECRET."}
              </p>
            </div>
            <Button
              variant="outline"
              size="sm"
              nativeButton={false}
              render={<Link href={`${AI_SALES_AVITO_BASE}/telegram`} />}
            >
              К настройкам
            </Button>
          </li>
          <li className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <p className="font-medium">Языковая модель</p>
                <IntegrationStatusBadge status="not_connected" />
              </div>
              <p className="text-sm text-muted-foreground">
                Генерация черновиков ответов отключена.
              </p>
            </div>
            <Button
              variant="outline"
              size="sm"
              nativeButton={false}
              render={<Link href={`${AI_SALES_AVITO_BASE}/behavior`} />}
            >
              К поведению
            </Button>
          </li>
        </ul>
      </section>

      <section className="panel overflow-hidden rounded-xl border border-border/70">
        <div className="border-b border-border/70 px-5 py-4">
          <h2 className="font-display text-lg font-semibold tracking-tight">
            Последние события
          </h2>
        </div>
        <div className="px-5 py-10 text-center">
          <p className="text-sm text-muted-foreground">
            Событий пока нет. Журнал заполнится после появления диалогов,
            черновиков и действий в Telegram.
          </p>
        </div>
      </section>
    </div>
  );
}
