# Развёртывание в Timeweb Cloud

**Не создавать платные ресурсы и не публиковать приложение без явного разрешения владельца репозитория.**

## Что готово в коде

- PostgreSQL + Drizzle (миграции в `drizzle/`, включая `login_attempts`)
- Cookie-сессии (`tp_session`, httpOnly, Secure в production, SameSite=Lax)
- CSRF (double-submit `tp_csrf` + `x-csrf-token`) и проверка Origin
- Ограничение попыток входа (rate limit в БД)
- bcrypt (12 rounds), политика пароля ≥10 + буквы и цифры
- Демо-вход и переключатель тестовых аккаунтов **выключены** и локально, и в production. `ALLOW_DEMO_LOGIN` и `ALLOW_OPEN_TEST_LOGIN` их не включают.
- Страницы `/login` и `/setup` (первый администратор по `BOOTSTRAP_ADMIN_TOKEN`)
- Дирекция → «Доступ»: создание/отключение пользователей организации
- CLI: `npm run auth:bootstrap-admin`

## Рекомендуемая схема Timeweb

1. **Managed PostgreSQL** (UTF-8).
2. **App / Node (SSR)** — в панели App Platform:
   - **Команда сборки:** `npm ci && npm run build`
   - **Команда запуска:** `npm start`
3. HTTPS-домен → укажите его в `APP_BASE_URL`.

`npm start` уже поднимает Next через `scripts/start-with-russian-ca.mjs`: перед стартом скачивает Root/Sub CA Минцифры с официального источника Госуслуг и задаёт `NODE_EXTRA_CA_CERTS` (нужно для TLS к `enter.tochka.com`). Отдельно выставлять `NODE_EXTRA_CA_CERTS` в панели **не обязательно**, если команда запуска — `npm start`. Не задавайте `NODE_TLS_REJECT_UNAUTHORIZED=0`.

`npm ci` быстрее и детерминированнее, чем `npm install`, при наличии `package-lock.json`. Ставьте **полный** набор зависимостей (включая `devDependencies`): `next build` нуждается в них. **Не** используйте `npm ci --omit=dev` — сборка падает без CSS из `shadcn` (`@import "shadcn/tailwind.css"` в `globals.css`) и без части `@types/*`.

**Важно:** `shadcn`, `@tailwindcss/postcss`, `tailwindcss` и `typescript` должны оставаться в `dependencies` (нужны на этапе Production build). Не удаляйте их из dependencies.

**Миграции и первый директор:** `npm run db:migrate` и `npm run auth:bootstrap-admin` запускают `node scripts/*.mjs`. Им нужны только пакеты из `dependencies` (`drizzle-orm`, `postgres`, `bcryptjs`). Пакет `tsx` — devDependency и в production-контейнере отсутствует. Это ожидаемо: ставить его в работающий контейнер не нужно.

**DATABASE_URL:** логин и пароль в URL должны быть **percent-encoded** (`encodeURIComponent`). Символы `@ # / : ? %` и пробел в пароле без кодирования ломают разбор (Invalid URL). Пример пароля `p@ss#1` → `p%40ss%231` в строке URL. Скрипт миграции передаёт в postgres.js объект опций, не склеивая URL заново; секреты в логах не печатаются.

## Переменные окружения (production)

| Переменная | Обязательно | Описание |
|------------|-------------|----------|
| `DATABASE_URL` | да | URL Postgres (SSL по требованиям Timeweb) |
| `NODE_ENV` | да | `production` |
| `APP_BASE_URL` | да | `https://zxcvt005-tutoring-platform-302f.twc1.net` (без path; scheme+host) |
| `BOOTSTRAP_ADMIN_TOKEN` | при первом запуске | ≥24 символа; **удалить после создания директора** |
| `ALLOW_DEMO_LOGIN` | нет | не включает вход. Можно не задавать |
| `ALLOW_OPEN_TEST_LOGIN` | нет | не снимает `/login` и не включает демо-аккаунты |
| `ALLOWED_ORIGINS` | нет | только если нужен **доп.** Origin; для текущего домена Timeweb **не нужен** |
| `NEXT_PUBLIC_DATA_MODE` | нет | `api` |
| `CHAT_STORAGE_DRIVER` | для чата | `s3` в production. Локальный диск контейнера не хранит вложения после деплоя. |
| `S3_ENDPOINT` | для чата | Например `https://s3.twcstorage.ru` |
| `S3_REGION` | для чата | Обычно `ru-1` |
| `S3_BUCKET` | для чата | Имя бакета Object Storage |
| `S3_ACCESS_KEY_ID` | для чата | Ключ доступа бакета |
| `S3_SECRET_ACCESS_KEY` | для чата | Секрет бакета |
| `S3_FORCE_PATH_STYLE` | нет | `1` (path-style, по умолчанию) |
| `LIVEKIT_URL` | для видеозвонков | `wss://…` (self-host или LiveKit Cloud). Без `NEXT_PUBLIC_`. |
| `LIVEKIT_API_KEY` | для видеозвонков | API key LiveKit. Только сервер. |
| `LIVEKIT_API_SECRET` | для видеозвонков | API secret LiveKit. Только сервер. |
| `PRIVATE_CALLS_PASSWORD` | для `/private-calls` | Пароль хоста личного приёма (≥24). |
| `PRIVATE_CALLS_SECRET` | для `/private-calls` | Секрет cookie хоста (≥24). |
| `AVITO_CLIENT_ID` | для «РНП Авито» / ИИ-агент | Client ID OAuth-приложения Avito. Только сервер. |
| `AVITO_CLIENT_SECRET` | для «РНП Авито» / ИИ-агент | Client secret Avito. Только сервер. |
| `AVITO_USER_ID` | для «РНП Авито» / ИИ-агент | Числовой ID пользователя Avito (например `178228957`). Без него sync вернёт «не настроен». |
| `AVITO_WEBHOOK_SECRET` | для ИИ-агент Диалоги | Path-secret webhook Messenger (24–128: `A–Z a–z 0–9 _ -`). |
| `AVITO_ALLOW_OUTBOUND` | нет | `1` — разрешить ручную отправку в Avito; по умолчанию выкл. |
| `TELEGRAM_BOT_TOKEN` | для «ИИ-агент → Telegram» | Токен бота от @BotFather. Только сервер. |
| `TELEGRAM_WEBHOOK_SECRET` | для «ИИ-агент → Telegram» | Случайная строка ≥24 символов; Telegram шлёт её в `X-Telegram-Bot-Api-Secret-Token`. |
| `TELEGRAM_API_BASE` | для Telegram через EU VPS | `https://185.142.99.247:8443` (egress). |
| `TELEGRAM_GATEWAY_TOKEN` | для Telegram egress | Bearer из `/etc/neodin-tg-gateway/gateway.env`. |
| `TELEGRAM_GATEWAY_CA_PEM` | для Telegram egress | PEM self-signed cert шлюза (можно с `\n`). |
| `TELEGRAM_WEBHOOK_PUBLIC_BASE` | для Telegram ingress | `https://tg-hook.neodinschool.ru` (без path). |
| `TOCHKA_JWT` / `TOCHKA_CUSTOMER_CODE` / `TOCHKA_MERCHANT_ID` | для оплаты | Эквайринг Точки. TLS к банку чинит `npm start` (сертификаты Минцифры → `NODE_EXTRA_CA_CERTS`), отдельно CA в env не нужны |
| `NODE_TLS_REJECT_UNAUTHORIZED` | нет | **Не задавать** (и не ставить `0`) |

Секреты только в панели Timeweb. Не коммитить `.env.local` / реальные токены.

**LiveKit на App Platform:** задайте именно `LIVEKIT_URL` / `LIVEKIT_API_KEY` / `LIVEKIT_API_SECRET`. Имена `LIVEKIT_CLOUD_*` код **не** читает (это локальный шаблон отката в `.env.example`). После сохранения env перезапустите приложение. Значения секретов в UI/логи клиента не попадают.

**Avito на App Platform:** успешный OAuth в консоли Avito или проверка API «вручную» **не** подставляют переменные в процесс `npm start`. Задайте в env **работающего** приложения все три ключа с точными именами выше (`AVITO_USER_ID` — только цифры). После сохранения env **перезапустите** приложение. В разделе «РНП Авито» диагностика показывает, какие ключи видны процессу (без значений секретов). Если sync пишет «не настроен», хотя OAuth в консоли ок — почти всегда не хватает переменной в runtime или не был рестарт.

**Telegram (ИИ-агент):** задайте `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET` (≥24), egress (`TELEGRAM_API_BASE` / `TELEGRAM_GATEWAY_*`) и `TELEGRAM_WEBHOOK_PUBLIC_BASE=https://tg-hook.neodinschool.ru`, перезапустите, накатите `0062_ai_sales_telegram`, затем «Зарегистрировать webhook». DNS `tg-hook` → `185.142.99.247` и ingress на VPS обязательны. Подробнее: `docs/ai-sales-telegram-setup.md`, `infra/telegram-gateway/README.md`.

**Библиотека диалогов ИИ-агента:** после деплоя кода накатите `drizzle/0064_ai_sales_dialog_library.sql` (вручную). UI: Дирекция → ИИ-агент → База знаний → вкладка «Библиотека диалогов».

## Object Storage (вложения чата и теории)

Диск контейнера App Platform не сохраняет файлы. В production код всегда требует S3 и не пишет на локальный диск, даже если заданы `CHAT_STORAGE_DRIVER=local` или `CHAT_STORAGE_ALLOW_LOCAL=1`.

В панели Timeweb Cloud:

1. «Object Storage» → создать бакет (регион `ru-1`).
2. Создать ключ доступа к бакету (Access Key + Secret).
3. В env приложения задать переменные из таблицы выше. Секрет ключа в чат и git не копировать.
4. Перед первым открытым тестом загрузить существующие вложения с ключами как в локальной БД (`chats/org_school_qa/...`).
5. После редеплоя: открыть чат → скачать старое фото → загрузить новое → перезапустить приложение → оба файла открываются.

Локально `CHAT_STORAGE_DRIVER` не задавать (или `local` / `auto`): без S3-переменных код пишет в `uploads/chat`.

**Не** запускайте `npm run db:seed` на публичном проде (демо-пароли).

## Чеклист первого деплоя (когда будет разрешение)

1. Создать Postgres → сохранить `DATABASE_URL`.
2. Создать приложение, задать env (включая длинный `BOOTSTRAP_ADMIN_TOKEN`).
3. One-off / SSH / release command в каталоге `/app`:
   ```bash
   npm run db:migrate
   ```
   Скрипт — `node scripts/db-migrate.mjs` (без `tsx`; `tsx` в production не ставится).
   Обычный `npm run db:seed` / `db:seed:school` на Timeweb **не** запускать.
   Повторный `db:migrate` безопасен (журнал Drizzle).
   Миграции не запускаются автоматически при `npm start` — применяйте вручную после деплоя.

## Тестовое наполнение школы на БД Timeweb

Платформа в разработке, реальных пользователей нет. Для заполнения **только** организации `org_school_qa` (остальные org и таблицы не дропаются) есть отдельный сценарий. Он **не** меняет `NODE_ENV` и **не** ослабляет локальный `db:seed:school`.

Нужен деплой коммита с `scripts/db-seed-school-timeweb.ts` (иначе `MODULE_NOT_FOUND`). В консоли `/app`:

```bash
cd /app
test -f scripts/db-seed-school-timeweb.ts || { echo "Нужен редеплой с GitHub main"; exit 1; }
npm run db:migrate
ALLOW_TIMEWEB_TEST_SEED=1 TIMEWEB_TEST_SEED_ORG=org_school_qa npm run db:seed:school:timeweb
```

Успех: строка `Timeweb school seed OK`. Пересоздаётся только `org_school_qa`. Вход: `/login` (демо-вход в production выключен).

4. Открыть `https://…/setup` **или** CLI в `/app` (после деплоя, где есть `scripts/auth-bootstrap-admin.mjs`):
   ```bash
   npm run auth:bootstrap-admin -- --email you@school.example --password '…' --name 'Директор' --org 'Школа'
   ```
   Скрипт читает `BOOTSTRAP_ADMIN_TOKEN` из окружения приложения, создаёт одну организацию и одного директора и не запускает seed.
5. Удалить / сменить `BOOTSTRAP_ADMIN_TOKEN` в env и перезапустить app.
6. Войти на `/login`, в Дирекции → «Доступ» создать преподавателей и учеников.
7. Проверить: чужой assignment id → 403; демо `/api/auth/demo` → 403; кабинеты без cookie → редирект на login.

## Чего документ не делает

- Не создаёт инстансы Timeweb
- Не публикует приложение
- Не содержит реальных учётных данных
