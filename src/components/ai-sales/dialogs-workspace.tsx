"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";

import { EmptyState } from "@/components/empty-state";
import { IntegrationStatusBadge } from "@/components/ai-sales/integration-status-badge";
import { PageHeader } from "@/components/layout/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { IntegrationStatus } from "@/lib/ai-sales/types";
import { apiPlatform } from "@/lib/store/api-client";
import { cn } from "@/lib/utils";

function newIdempotencyKey(): string {
  return crypto.randomUUID();
}

type AvitoStatus = {
  env: {
    configured: boolean;
    hasClientId: boolean;
    hasClientSecret: boolean;
    hasUserId: boolean;
    userIdIsNumeric: boolean;
    hasWebhookSecret: boolean;
    webhookSecretFormatOk: boolean;
    allowOutbound: boolean;
    missingKeys: string[];
  };
  webhook: {
    expectedUrl: string | null;
    registeredUrl: string | null;
    registeredAt: string | null;
    matchesExpected: boolean;
  };
  sync: {
    lastSyncAt: string | null;
    lastError: string | null;
    conversationCount: number;
  };
};

type DialogRow = {
  id: string;
  avitoChatId: string;
  chatType: string;
  status: string;
  owner: string;
  agentPaused: boolean;
  counterpartName: string | null;
  counterpartUserId: string | null;
  itemId: string | null;
  itemTitle: string | null;
  itemUrl: string | null;
  itemPrice: string | null;
  lastMessageAt: string | null;
  lastMessagePreview: string | null;
  lastDirection: string | null;
};

type DialogMessage = {
  id: string;
  direction: string;
  messageType: string;
  textBody: string | null;
  authorId: string | null;
  avitoCreatedAt: string;
  isRead: boolean;
  source: string;
};

function statusFromConfigured(ok: boolean): IntegrationStatus {
  return ok ? "connected" : "not_connected";
}

export function AiSalesDialogsWorkspace() {
  const [status, setStatus] = useState<AvitoStatus | null>(null);
  const [dialogs, setDialogs] = useState<DialogRow[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<{
    dialog: DialogRow;
    messages: DialogMessage[];
  } | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadStatusAndList = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [st, list] = await Promise.all([
        apiPlatform<AvitoStatus>("getAiSalesAvitoStatus"),
        apiPlatform<{ dialogs: DialogRow[] }>("listAiSalesAvitoDialogs"),
      ]);
      setStatus(st);
      setDialogs(list.dialogs);
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Не удалось загрузить диалоги Avito"
      );
    } finally {
      setLoading(false);
    }
  }, []);

  const loadDetail = useCallback(async (conversationId: string) => {
    const data = await apiPlatform<{
      dialog: DialogRow;
      messages: DialogMessage[];
    }>("getAiSalesAvitoDialog", { conversationId });
    setDetail(data);
  }, []);

  useEffect(() => {
    void loadStatusAndList();
  }, [loadStatusAndList]);

  useEffect(() => {
    if (!selectedId) {
      setDetail(null);
      return;
    }
    void loadDetail(selectedId).catch((e) => {
      toast.error(e instanceof Error ? e.message : "Ошибка загрузки диалога");
    });
  }, [selectedId, loadDetail]);

  async function run(label: string, action: string, payload?: unknown) {
    setBusy(true);
    try {
      await apiPlatform(action, payload ?? {}, newIdempotencyKey());
      toast.success(label);
      await loadStatusAndList();
      if (selectedId) await loadDetail(selectedId);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Ошибка");
    } finally {
      setBusy(false);
    }
  }

  const selected = detail?.dialog ?? null;
  const messages = detail?.messages ?? [];

  return (
    <div className="space-y-5">
      <PageHeader
        title="Диалоги"
        description="Реальные переписки Avito Messenger. ИИ не отвечает клиентам автоматически — только сохранение и просмотр."
        actions={
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => void loadStatusAndList()}
            >
              Обновить
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={busy || !status?.env.configured}
              onClick={() =>
                void run("Соединение с Avito проверено", "testAiSalesAvitoConnection")
              }
            >
              Проверить соединение
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={busy || !status?.env.configured}
              onClick={() =>
                void run("Webhook Avito зарегистрирован", "registerAiSalesAvitoWebhook")
              }
            >
              Зарегистрировать webhook
            </Button>
            <Button
              size="sm"
              disabled={busy || !status?.env.configured}
              onClick={() =>
                void run("Диалоги синхронизированы", "syncAiSalesAvitoDialogs")
              }
            >
              Синхронизировать
            </Button>
          </div>
        }
      />

      {error ? (
        <div className="rounded-xl border border-destructive/30 bg-destructive/10 px-3.5 py-2.5 text-sm text-destructive">
          {error}
        </div>
      ) : null}

      {status ? (
        <section className="panel space-y-3 rounded-xl border border-border/70 px-4 py-4 sm:px-5">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="font-display text-base font-semibold tracking-tight">
              Avito Messenger
            </h2>
            <IntegrationStatusBadge
              status={statusFromConfigured(status.env.configured)}
            />
            <IntegrationStatusBadge
              status={
                status.webhook.matchesExpected
                  ? "connected"
                  : status.webhook.registeredUrl
                    ? "error"
                    : "not_connected"
              }
            />
          </div>
          <dl className="grid gap-3 text-sm sm:grid-cols-3">
            <div>
              <dt className="text-muted-foreground">Ключи API</dt>
              <dd className="mt-0.5 font-medium">
                {status.env.configured
                  ? "Заданы"
                  : status.env.missingKeys.length
                    ? `Нет: ${status.env.missingKeys.join(", ")}`
                    : "Не настроены"}
              </dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Webhook secret</dt>
              <dd className="mt-0.5 font-medium">
                {status.env.webhookSecretFormatOk
                  ? "Задан"
                  : status.env.hasWebhookSecret
                    ? "Неверный формат"
                    : "Не задан"}
              </dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Исходящие</dt>
              <dd className="mt-0.5 font-medium">
                {status.env.allowOutbound
                  ? "Разрешены (AVITO_ALLOW_OUTBOUND=1)"
                  : "Выключены"}
              </dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Последняя синхронизация</dt>
              <dd className="mt-0.5 font-medium">
                {status.sync.lastSyncAt
                  ? new Date(status.sync.lastSyncAt).toLocaleString("ru-RU")
                  : "—"}
              </dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Диалогов в базе</dt>
              <dd className="mt-0.5 font-medium tabular-nums">
                {status.sync.conversationCount}
              </dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Webhook URL</dt>
              <dd className="mt-0.5 break-all font-medium">
                {status.webhook.registeredUrl ||
                  status.webhook.expectedUrl ||
                  "Задайте APP_BASE_URL и AVITO_WEBHOOK_SECRET"}
              </dd>
            </div>
          </dl>
          {status.sync.lastError ? (
            <p className="text-sm text-destructive">{status.sync.lastError}</p>
          ) : null}
          <p className="text-xs text-muted-foreground">
            Автоответов нет. Черновики ИИ и подтверждение в Telegram — следующий
            этап. Ручная отправка в Avito только при AVITO_ALLOW_OUTBOUND=1.
          </p>
        </section>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-[minmax(16rem,22rem)_minmax(0,1fr)]">
        <aside className="panel overflow-hidden rounded-xl border border-border/70">
          <div className="border-b border-border/70 px-4 py-3">
            <p className="text-sm font-medium">Список диалогов</p>
            <p className="text-xs text-muted-foreground">
              {loading ? "Загрузка…" : `${dialogs.length} в базе`}
            </p>
          </div>
          {dialogs.length === 0 ? (
            <div className="px-3 py-8">
              <EmptyState
                title="Диалогов пока нет"
                description="Проверьте соединение и нажмите «Синхронизировать», либо дождитесь webhook от Avito."
              />
            </div>
          ) : (
            <ul className="max-h-[36rem] divide-y divide-border/60 overflow-y-auto">
              {dialogs.map((d) => (
                <li key={d.id}>
                  <button
                    type="button"
                    onClick={() => setSelectedId(d.id)}
                    className={cn(
                      "w-full px-4 py-3 text-left transition-colors hover:bg-muted/40",
                      selectedId === d.id && "bg-muted/50"
                    )}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <p className="truncate text-sm font-medium">
                        {d.counterpartName ||
                          (d.counterpartUserId
                            ? `Клиент ${d.counterpartUserId}`
                            : "Клиент Avito")}
                      </p>
                      <span className="shrink-0 text-[0.65rem] text-muted-foreground tabular-nums">
                        {d.lastMessageAt
                          ? new Date(d.lastMessageAt).toLocaleString("ru-RU", {
                              day: "2-digit",
                              month: "2-digit",
                              hour: "2-digit",
                              minute: "2-digit",
                            })
                          : ""}
                      </span>
                    </div>
                    <p className="mt-0.5 truncate text-xs text-muted-foreground">
                      {d.itemTitle || "Без объявления"}
                    </p>
                    <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">
                      {d.lastMessagePreview || "—"}
                    </p>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </aside>

        <section className="panel min-h-[28rem] overflow-hidden rounded-xl border border-border/70">
          {!selected ? (
            <div className="flex h-full min-h-[28rem] items-center justify-center px-6">
              <EmptyState
                title="Выберите диалог"
                description="Слева — чаты из Avito после синхронизации или webhook."
              />
            </div>
          ) : (
            <div className="flex h-full min-h-[28rem] flex-col">
              <div className="flex flex-col gap-3 border-b border-border/70 px-4 py-3 sm:flex-row sm:items-start sm:justify-between">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="font-display text-lg font-semibold tracking-tight">
                      {selected.counterpartName || "Клиент Avito"}
                    </h2>
                    <Badge variant="secondary">
                      {selected.owner === "human" ? "У человека" : "ИИ-ассистент"}
                    </Badge>
                    {selected.agentPaused ? (
                      <Badge variant="outline">На паузе</Badge>
                    ) : null}
                  </div>
                  <p className="text-sm text-muted-foreground">
                    {selected.itemTitle ? (
                      selected.itemUrl ? (
                        <a
                          href={selected.itemUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="underline-offset-2 hover:underline"
                        >
                          {selected.itemTitle}
                          {selected.itemPrice ? ` · ${selected.itemPrice}` : ""}
                        </a>
                      ) : (
                        <>
                          {selected.itemTitle}
                          {selected.itemPrice ? ` · ${selected.itemPrice}` : ""}
                        </>
                      )
                    ) : (
                      "Объявление не указано API"
                    )}
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    onClick={() =>
                      void run("Статус диалога обновлён", "updateAiSalesAvitoDialogControl", {
                        conversationId: selected.id,
                        agentPaused: !selected.agentPaused,
                      })
                    }
                  >
                    {selected.agentPaused ? "Снять паузу" : "Приостановить агента"}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    onClick={() =>
                      void run("Владелец диалога обновлён", "updateAiSalesAvitoDialogControl", {
                        conversationId: selected.id,
                        owner:
                          selected.owner === "human" ? "ai_assisted" : "human",
                      })
                    }
                  >
                    {selected.owner === "human" ? "Вернуть ИИ" : "Забрать себе"}
                  </Button>
                </div>
              </div>

              <div className="flex-1 space-y-3 overflow-y-auto px-4 py-4">
                {messages.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    Сообщений пока нет. Запустите синхронизацию истории.
                  </p>
                ) : (
                  messages.map((m) => (
                    <div
                      key={m.id}
                      className={cn(
                        "max-w-[85%] rounded-2xl px-3.5 py-2.5 text-sm",
                        m.direction === "out"
                          ? "ml-auto bg-primary/10"
                          : "bg-muted/60"
                      )}
                    >
                      <p className="whitespace-pre-wrap break-words">
                        {m.textBody || `[${m.messageType}]`}
                      </p>
                      <p className="mt-1 text-[0.65rem] text-muted-foreground tabular-nums">
                        {m.direction === "out" ? "Исходящее" : "Входящее"}
                        {" · "}
                        {new Date(m.avitoCreatedAt).toLocaleString("ru-RU")}
                        {" · "}
                        {m.source}
                      </p>
                    </div>
                  ))
                )}
              </div>

              <div className="border-t border-border/70 px-4 py-3 text-xs text-muted-foreground">
                Отправка клиенту через API доступна только вручную и только при
                AVITO_ALLOW_OUTBOUND=1. Автоматической отправки нет.
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
