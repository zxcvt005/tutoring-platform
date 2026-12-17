"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";

import { IntegrationStatusBadge } from "@/components/ai-sales/integration-status-badge";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { IntegrationStatus } from "@/lib/ai-sales/types";
import { apiPlatform } from "@/lib/store/api-client";

function newIdempotencyKey(): string {
  return crypto.randomUUID();
}

type TelegramStatus = {
  bot: {
    configured: boolean;
    hasBotToken: boolean;
    hasWebhookSecret: boolean;
    webhookSecretLongEnough: boolean;
    webhookSecretCharsetOk?: boolean;
    botTokenFormatOk?: boolean;
    missingKeys: string[];
    username: string | null;
    telegramApiError?: string | null;
  };
  webhook: {
    appBaseUrlConfigured: boolean;
    expectedUrl: string | null;
    registeredUrl: string | null;
    pendingUpdateCount: number | null;
    lastErrorMessage: string | null;
    matchesExpected: boolean;
  };
  operator:
    | {
        linked: true;
        telegramUsername: string | null;
        telegramUserId: string;
        notificationsEnabled: boolean;
        linkedAt: string;
        role: string;
      }
    | { linked: false };
  pendingLink: { expiresAt: string } | null;
};

type LinkTokenResult = {
  command: string;
  deepLink: string | null;
  expiresAt: string;
  botUsername: string | null;
};

function statusFromConfigured(ok: boolean): IntegrationStatus {
  return ok ? "connected" : "not_connected";
}

export function AiSalesTelegramWorkspace() {
  const [status, setStatus] = useState<TelegramStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [linkResult, setLinkResult] = useState<LinkTokenResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await apiPlatform<TelegramStatus>(
        "getAiSalesTelegramStatus"
      );
      setStatus(data);
      if (data.operator.linked) {
        setLinkResult(null);
      }
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Не удалось загрузить статус Telegram"
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function run(
    label: string,
    fn: () => Promise<unknown>,
    opts?: { idempotent?: boolean }
  ) {
    setBusy(true);
    try {
      await fn();
      toast.success(label);
      await load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Ошибка");
    } finally {
      setBusy(false);
    }
    void opts;
  }

  const notificationsEnabled =
    status?.operator.linked === true
      ? status.operator.notificationsEnabled
      : true;

  return (
    <div className="space-y-5">
      <PageHeader
        title="Telegram"
        description="Привязка владельца и тестовые уведомления для подтверждения черновиков ИИ."
        actions={
          <Button variant="outline" size="sm" disabled={busy} onClick={() => void load()}>
            Обновить статус
          </Button>
        }
      />

      {error ? (
        <div className="rounded-xl border border-destructive/30 bg-destructive/10 px-3.5 py-2.5 text-sm text-destructive">
          {error}
        </div>
      ) : null}

      {loading && !status ? (
        <p className="text-sm text-muted-foreground">Загрузка…</p>
      ) : null}

      {status ? (
        <>
          <section className="panel space-y-4 rounded-xl border border-border/70 px-4 py-5 sm:px-5">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-display text-lg font-semibold tracking-tight">
                Статус бота
              </h2>
              <IntegrationStatusBadge
                status={statusFromConfigured(status.bot.configured)}
              />
            </div>
            <dl className="grid gap-3 text-sm sm:grid-cols-2">
              <div>
                <dt className="text-muted-foreground">Токен бота</dt>
                <dd className="mt-0.5 font-medium">
                  {status.bot.hasBotToken ? "Задан в env" : "Не задан"}
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Webhook secret</dt>
                <dd className="mt-0.5 font-medium">
                  {status.bot.hasWebhookSecret
                    ? status.bot.webhookSecretCharsetOk === false
                      ? "Неверный формат (нужны A–Z a–z 0–9 _ -)"
                      : status.bot.webhookSecretLongEnough
                        ? "Задан"
                        : "Слишком короткий (меньше 24)"
                    : "Не задан"}
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Username бота</dt>
                <dd className="mt-0.5 font-medium">
                  {status.bot.username
                    ? `@${status.bot.username}`
                    : "—"}
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Не хватает ключей</dt>
                <dd className="mt-0.5 font-medium">
                  {status.bot.missingKeys.length
                    ? status.bot.missingKeys.join(", ")
                    : "—"}
                </dd>
              </div>
            </dl>
            {status.bot.telegramApiError ? (
              <p className="text-sm text-destructive">
                {status.bot.telegramApiError}
              </p>
            ) : null}
            {!status.bot.configured ? (
              <p className="text-sm text-muted-foreground">
                Добавьте{" "}
                <code className="rounded bg-muted px-1.5 py-0.5 text-xs">
                  TELEGRAM_BOT_TOKEN
                </code>{" "}
                (вид <code className="text-xs">123456:AA…</code>) и{" "}
                <code className="rounded bg-muted px-1.5 py-0.5 text-xs">
                  TELEGRAM_WEBHOOK_SECRET
                </code>{" "}
                (24–256 символов: только латиница, цифры, <code className="text-xs">_-</code>)
                в env Timeweb /{" "}
                <code className="rounded bg-muted px-1.5 py-0.5 text-xs">
                  .env.local
                </code>
                , затем перезапустите приложение.
              </p>
            ) : null}
          </section>

          <section className="panel space-y-4 rounded-xl border border-border/70 px-4 py-5 sm:px-5">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-display text-lg font-semibold tracking-tight">
                Webhook
              </h2>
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
            <dl className="grid gap-3 text-sm sm:grid-cols-2">
              <div>
                <dt className="text-muted-foreground">Ожидаемый URL</dt>
                <dd className="mt-0.5 break-all font-medium">
                  {status.webhook.expectedUrl ?? "Задайте APP_BASE_URL"}
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Зарегистрирован у Telegram</dt>
                <dd className="mt-0.5 break-all font-medium">
                  {status.webhook.registeredUrl || "—"}
                </dd>
              </div>
              {status.webhook.lastErrorMessage ? (
                <div className="sm:col-span-2">
                  <dt className="text-muted-foreground">Последняя ошибка Telegram</dt>
                  <dd className="mt-0.5 font-medium text-destructive">
                    {status.webhook.lastErrorMessage}
                  </dd>
                </div>
              ) : null}
            </dl>
            <Button
              variant="outline"
              disabled={busy || !status.bot.configured}
              onClick={() =>
                void run("Webhook зарегистрирован", () =>
                  apiPlatform(
                    "registerAiSalesTelegramWebhook",
                    {},
                    newIdempotencyKey()
                  )
                )
              }
            >
              Зарегистрировать webhook
            </Button>
            <p className="text-xs text-muted-foreground">
              Нужен публичный HTTPS (`APP_BASE_URL`). С localhost Telegram не
              достучится — для локальной проверки используйте туннель или стенд
              Timeweb.
            </p>
          </section>

          <section className="panel space-y-4 rounded-xl border border-border/70 px-4 py-5 sm:px-5">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-display text-lg font-semibold tracking-tight">
                Привязка владельца
              </h2>
              <IntegrationStatusBadge
                status={statusFromConfigured(status.operator.linked)}
              />
            </div>

            {status.operator.linked ? (
              <div className="space-y-3 text-sm">
                <p>
                  Привязан{" "}
                  <span className="font-medium">
                    {status.operator.telegramUsername
                      ? `@${status.operator.telegramUsername}`
                      : `id ${status.operator.telegramUserId}`}
                  </span>
                  {" · "}
                  {new Date(status.operator.linkedAt).toLocaleString("ru-RU")}
                </p>
                <label className="flex items-center gap-2">
                  <Checkbox
                    checked={notificationsEnabled}
                    disabled={busy}
                    onCheckedChange={(v) => {
                      const enabled = v === true;
                      void run(
                        enabled
                          ? "Уведомления включены"
                          : "Уведомления выключены",
                        () =>
                          apiPlatform("setAiSalesTelegramNotifications", {
                            enabled,
                          })
                      );
                    }}
                  />
                  Присылать уведомления в Telegram
                </label>
                <div className="flex flex-wrap gap-2">
                  <Button
                    disabled={busy || !notificationsEnabled}
                    onClick={() =>
                      void run("Тестовое сообщение отправлено", () =>
                        apiPlatform(
                          "sendAiSalesTelegramTest",
                          {},
                          newIdempotencyKey()
                        )
                      )
                    }
                  >
                    Отправить тестовое уведомление
                  </Button>
                  <Button
                    variant="outline"
                    disabled={busy}
                    onClick={() =>
                      void run("Telegram отвязан", () =>
                        apiPlatform("unlinkAiSalesTelegram")
                      )
                    }
                  >
                    Отвязать аккаунт
                  </Button>
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                <p className="text-sm text-muted-foreground">
                  Сгенерируйте одноразовый код, откройте бота в Telegram и
                  отправьте команду{" "}
                  <code className="rounded bg-muted px-1.5 py-0.5 text-xs">
                    /start …
                  </code>{" "}
                  (или нажмите deep link). Код действует 30 минут.
                </p>
                <Button
                  disabled={busy || !status.bot.configured}
                  onClick={() => {
                    setBusy(true);
                    void (async () => {
                      try {
                        const result = await apiPlatform<LinkTokenResult>(
                          "createAiSalesTelegramLinkToken",
                          {},
                          newIdempotencyKey()
                        );
                        setLinkResult(result);
                        toast.success("Код привязки создан");
                        await load();
                      } catch (e) {
                        toast.error(
                          e instanceof Error ? e.message : "Не удалось создать код"
                        );
                      } finally {
                        setBusy(false);
                      }
                    })();
                  }}
                >
                  Сгенерировать код привязки
                </Button>
                {linkResult ? (
                  <div className="space-y-2 rounded-xl border border-border/70 bg-muted/20 px-3.5 py-3">
                    <div className="grid gap-1.5">
                      <Label htmlFor="tg-link-cmd">Команда для бота</Label>
                      <Input
                        id="tg-link-cmd"
                        readOnly
                        value={linkResult.command}
                        onFocus={(e) => e.currentTarget.select()}
                      />
                    </div>
                    {linkResult.deepLink ? (
                      <p className="text-sm">
                        Или откройте:{" "}
                        <a
                          className="font-medium underline-offset-2 hover:underline"
                          href={linkResult.deepLink}
                          target="_blank"
                          rel="noreferrer"
                        >
                          {linkResult.deepLink}
                        </a>
                      </p>
                    ) : null}
                    <p className="text-xs text-muted-foreground">
                      Действует до{" "}
                      {new Date(linkResult.expiresAt).toLocaleString("ru-RU")}
                    </p>
                  </div>
                ) : status.pendingLink ? (
                  <p className="text-sm text-muted-foreground">
                    Есть активный код до{" "}
                    {new Date(status.pendingLink.expiresAt).toLocaleString(
                      "ru-RU"
                    )}
                    . Сырой токен показывается только сразу после генерации —
                    при необходимости создайте новый.
                  </p>
                ) : null}
              </div>
            )}
          </section>

          <section className="panel rounded-xl border border-border/70 px-4 py-5 sm:px-5">
            <h2 className="font-display text-lg font-semibold tracking-tight">
              Ожидают подтверждения
            </h2>
            <p className="mt-2 text-sm text-muted-foreground">
              Очередь черновиков пуста. Карточки с кнопками появятся после
              подключения Авито и генерации ответов. Нажатия от
              непривязанных аккаунтов бот отклоняет.
            </p>
          </section>
        </>
      ) : null}
    </div>
  );
}
