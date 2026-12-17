# Подключение Telegram-бота (ИИ-агент)

Секреты не коммитить. Токен бота только в env сервера.

## 1. Создать бота

1. В Telegram откройте [@BotFather](https://t.me/BotFather).
2. `/newbot` → имя и username.
3. Скопируйте **токен** (вид `123456:ABC…`).

## 2. Переменные окружения

Нужны значения на сервере приложения:

```env
TELEGRAM_BOT_TOKEN=токен_от_BotFather
TELEGRAM_WEBHOOK_SECRET=случайная_строка_не_короче_24_символов
APP_BASE_URL=https://neodinschool.ru
```

### Исходящий шлюз (egress)

Если `api.telegram.org` недоступен с Timeweb (timeout), добавьте EU VPS
(см. `infra/telegram-gateway/`):

```env
TELEGRAM_API_BASE=https://185.142.99.247:8443
TELEGRAM_GATEWAY_TOKEN=секрет_шлюза
TELEGRAM_GATEWAY_CA_PEM=-----BEGIN CERTIFICATE-----\n...\n-----END CERTIFICATE-----
```

### Входящий webhook (ingress)

Telegram не может достучаться до `neodinschool.ru` (Connection timed out).
Входящие updates идут через европейский VPS:

```
Telegram → https://tg-hook.neodinschool.ru/api/telegram/webhook
       → VPS (Caddy + neodin-tg-ingress)
       → https://neodinschool.ru/api/telegram/webhook
```

DNS:

```
A  tg-hook.neodinschool.ru  →  185.142.99.247
```

На VPS: `sudo bash install-ingress.sh` (Let's Encrypt + systemd).  
На Неодине:

```env
TELEGRAM_WEBHOOK_PUBLIC_BASE=https://tg-hook.neodinschool.ru
```

Секреты шлюза не коммитить. Avito и прочие API через шлюз не направлять.

`TELEGRAM_WEBHOOK_SECRET` сгенерируйте сами (**только** `A–Z a–z 0–9 _ -`, длина 24–256 — так требует Telegram `secret_token`). Подойдёт:

```bash
node -e "console.log(require('crypto').randomBytes(24).toString('base64url'))"
```

Не используйте обычный `base64` (`+`, `/`, `=`) и пароли со спецсимволами — `setWebhook` отклонит секрет.

**Локально:** добавьте в `.env.local`, перезапустите `npm run dev` / `npm run start:local`.  
**Timeweb:** панель App Platform → Environment → сохранить → **перезапустить** приложение.

`TELEGRAM_WEBHOOK_PUBLIC_BASE` (или fallback `APP_BASE_URL`) обязан быть **публичным `https://`**.  
`http://localhost` / `127.0.0.1` для webhook не подходят.

## 3. Миграция БД (вручную)

Нужна миграция `drizzle/0062_ai_sales_telegram.sql` (только `CREATE … IF NOT EXISTS`, без `DROP`).

**Не применяйте вслепую.** Порядок для Timeweb:

1. Убедиться, что в деплое уже есть файл `drizzle/0062_ai_sales_telegram.sql` и запись в `drizzle/meta/_journal.json`.
2. Сделать backup / убедиться, что есть снимок БД по вашей практике.
3. Накатить **только** эту миграцию привычным способом, например:

```bash
npm run db:migrate
```

Повторный `db:migrate` безопасен (журнал Drizzle).  
Если мигратор недоступен в контейнере — выполните SQL из `0062_…` вручную в Managed Postgres и отметьте применение так, как вы обычно синхронизируете журнал.

Локально — тем же `npm run db:migrate`, когда будете готовы.

## 4. Регистрация webhook и привязка

1. Войдите в Дирекцию → **ИИ-агент** → **Telegram**.
2. Убедитесь, что «Токен бота» и «Webhook secret» отмечены как заданные, egress и `TELEGRAM_WEBHOOK_PUBLIC_BASE` заданы.
3. Нажмите **Зарегистрировать webhook** (URL вида `https://tg-hook.neodinschool.ru/api/telegram/webhook`).
4. Проверьте `getWebhookInfo`: URL новый, без ошибки доставки.
5. **Сгенерировать код привязки** → откройте deep link или отправьте боту `/start …` (код одноразовый, TTL 30 минут).
6. В кабинете статус привязки станет «Подключено».
7. **Отправить тестовое уведомление** — сообщение должно прийти в Telegram через egress.

## 5. Безопасность (как устроено в коде)

- Ingress передаёт `X-Telegram-Bot-Api-Secret-Token` без изменений; тело не логируется.
- `POST /api/telegram/webhook` на Неодине проверяет secret.
- Команды и callback — только для привязанного `telegram_user_id` (кроме `/start` с валидным кодом).
- Код привязки хранится как sha256; в UI сырой код один раз; consume атомарный.
- Повторные webhook: дедуп по `update_id`; при сбое обработки claim снимается и отдаётся HTTP 500, чтобы Telegram повторил.
- Токен бота не отдаётся в UI и не попадает в клиентский бандл.

## 6. Что пока не сделано

- Авито / LLM / карточки черновиков с кнопками Approve — следующий этап.
- Callback от привязанного пользователя пока отвечает «черновиков нет».
