# Avito Messenger → ИИ-агент (Диалоги)

Секреты только в env сервера. Автоответов клиентам нет.

## Что реализовано

- OAuth `client_credentials` (тот же клиент, что «РНП Авито»)
- Список чатов, карточка чата, история сообщений V3
- Регистрация webhook V3 + приём на `/api/avito/webhook/<AVITO_WEBHOOK_SECRET>`
- Синхронизация в Postgres + UI «Диалоги»
- Техническая отправка текста через API **только** при `AVITO_ALLOW_OUTBOUND=1`

Не сделано: LLM-черновики, HITL approve → Avito, authorization_code flow с refresh_token в БД.

## Env

| Переменная | Нужно | Описание |
|------------|-------|----------|
| `AVITO_CLIENT_ID` | да | OAuth app |
| `AVITO_CLIENT_SECRET` | да | OAuth secret |
| `AVITO_USER_ID` | да | числовой user id кабинета |
| `AVITO_WEBHOOK_SECRET` | для webhook | 24–128, `A–Z a–z 0–9 _ -` |
| `APP_BASE_URL` | для webhook | публичный `https://…` |
| `AVITO_ALLOW_OUTBOUND` | нет | `1` — разрешить ручную отправку |

## Миграция

Файл: `drizzle/0063_ai_sales_avito_messenger.sql`

Таблицы: `ai_sales_avito_settings`, `ai_sales_avito_conversations`, `ai_sales_avito_messages`, `ai_sales_avito_webhook_events`.

На Timeweb в `/app` после деплоя кода:

```bash
npm run db:migrate
```

## Порядок на стенде

1. Убедиться, что у приложения Avito есть scopes Messenger (`messenger:read`, `messenger:write`) и подписка тарифа допускает Messenger API (Услуги: Расширенный+; Товары/Работа: Максимальный).
2. Задать env → перезапуск.
3. Применить миграцию `0063`.
4. Дирекция → ИИ-агент → Диалоги → «Проверить соединение» → «Зарегистрировать webhook» → «Синхронизировать».

## Безопасность webhook

Avito не шлёт отдельный secret header. URL содержит path-secret. Обработка в `after()` после HTTP 200. Дедуп по `event.id` и `avito_message_id`.
