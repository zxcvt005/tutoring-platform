# Telegram HTTPS gateway (Timeweb NL VPS)

Узкий исходящий шлюз Неодин → `api.telegram.org`.  
Входящий webhook Telegram остаётся на основном домене Неодина.

## Установка на VPS

```bash
# из каталога с server.mjs и install.sh
sudo bash install.sh
```

По умолчанию:

- слушает `0.0.0.0:8443` (HTTPS, self-signed SAN IP);
- пользователь `tgateway`, systemd `neodin-tg-gateway`;
- allowlist IP приложения Неодин: `72.56.8.122/32`;
- Bearer `GATEWAY_TOKEN` в `/etc/neodin-tg-gateway/gateway.env`.

## Проверки на VPS

```bash
systemctl status neodin-tg-gateway --no-pager
curl -sS http://127.0.0.1:18080/health
# getMe (подставьте токен бота; не логируйте его):
source /etc/neodin-tg-gateway/gateway.env
curl -sk -X POST "https://127.0.0.1:8443/bot${TELEGRAM_BOT_TOKEN}/getMe" \
  -H "Authorization: Bearer ${GATEWAY_TOKEN}" \
  -H "Content-Type: application/json" \
  -d '{}'
```

## Env на основном приложении Неодин (Timeweb)

```env
TELEGRAM_API_BASE=https://185.142.99.247:8443
TELEGRAM_GATEWAY_TOKEN=<из gateway.env>
TELEGRAM_GATEWAY_CA_PEM=<PEM из /etc/neodin-tg-gateway/tls/cert.pem, можно с \n>
```

`TELEGRAM_BOT_TOKEN` и `TELEGRAM_WEBHOOK_SECRET` не менять.
