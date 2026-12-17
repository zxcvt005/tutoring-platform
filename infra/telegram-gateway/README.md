# Telegram HTTPS gateway + ingress (Timeweb NL VPS)

Два независимых сервиса на одном VPS `185.142.99.247`:

1. **Egress** `neodin-tg-gateway` — Неодин → `api.telegram.org` (порт **8443**).
2. **Ingress** `neodin-tg-ingress` + Caddy — Telegram → VPS → webhook Неодина.

Не открытый прокси: egress только для allowlist IP + Bearer; ingress только `POST /api/telegram/webhook` на фиксированный upstream.

## Egress (исходящий шлюз)

```bash
sudo bash install.sh
```

- слушает `0.0.0.0:8443` (HTTPS, self-signed SAN IP);
- пользователь `tgateway`, systemd `neodin-tg-gateway`;
- allowlist IP приложения Неодин: `72.56.8.122/32`;
- Bearer `GATEWAY_TOKEN` в `/etc/neodin-tg-gateway/gateway.env`.

Проверки:

```bash
systemctl status neodin-tg-gateway --no-pager
curl -sS http://127.0.0.1:18080/health
```

Env на Неодине (Timeweb):

```env
TELEGRAM_API_BASE=https://185.142.99.247:8443
TELEGRAM_GATEWAY_TOKEN=<из gateway.env>
TELEGRAM_GATEWAY_CA_PEM=<PEM из /etc/neodin-tg-gateway/tls/cert.pem, можно с \n>
```

## Ingress (входящий webhook)

Требуется DNS:

```
A  tg-hook.neodinschool.ru  →  185.142.99.247
```

Установка (после появления DNS, иначе Let's Encrypt не выдаст сертификат):

```bash
sudo bash install-ingress.sh
```

- Caddy слушает 443 на `tg-hook.neodinschool.ru` (Let's Encrypt);
- reverse_proxy только `POST /api/telegram/webhook` → `127.0.0.1:8080`;
- `neodin-tg-ingress` форвардит на `https://neodinschool.ru/api/telegram/webhook`
  с заголовком `X-Telegram-Bot-Api-Secret-Token`;
- тело и секреты не логируются;
- автозапуск через systemd + Caddy.

Env на Неодине:

```env
TELEGRAM_WEBHOOK_PUBLIC_BASE=https://tg-hook.neodinschool.ru
```

После деплоя кода и env — «Зарегистрировать webhook» в кабинете (или
`registerAiSalesTelegramWebhook`). Telegram должен видеть URL
`https://tg-hook.neodinschool.ru/api/telegram/webhook` без ошибок доставки.

`TELEGRAM_BOT_TOKEN` и `TELEGRAM_WEBHOOK_SECRET` не менять.
