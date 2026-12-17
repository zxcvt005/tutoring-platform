#!/usr/bin/env bash
# Ingress Telegram → Неодин + Caddy (Let's Encrypt) на tg-hook.neodinschool.ru
# Не трогает egress-шлюз на :8443.
set -euo pipefail

DOMAIN="${DOMAIN:-tg-hook.neodinschool.ru}"
UPSTREAM_URL="${UPSTREAM_URL:-https://neodinschool.ru/api/telegram/webhook}"
APP_DIR=/opt/neodin-tg-ingress
ETC_DIR=/etc/neodin-tg-ingress
SERVICE_USER=tingress
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"

if [[ "$(id -u)" -ne 0 ]]; then
  echo "Run as root" >&2
  exit 1
fi

export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get install -y --no-install-recommends ca-certificates curl debian-keyring debian-archive-keyring apt-transport-https

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js required (install egress gateway first)" >&2
  exit 1
fi

if ! command -v caddy >/dev/null 2>&1; then
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | tee /etc/apt/sources.list.d/caddy-stable.list
  apt-get update -y
  apt-get install -y caddy
fi

id -u "$SERVICE_USER" >/dev/null 2>&1 || useradd --system --home "$APP_DIR" --shell /usr/sbin/nologin "$SERVICE_USER"

mkdir -p "$APP_DIR" "$ETC_DIR"
cp -f "$SCRIPT_DIR/ingress.mjs" "$APP_DIR/ingress.mjs"
chown -R "$SERVICE_USER:$SERVICE_USER" "$APP_DIR"
chmod 750 "$APP_DIR"
chmod 640 "$APP_DIR/ingress.mjs"

ENV_FILE="$ETC_DIR/ingress.env"
if [[ ! -f "$ENV_FILE" ]]; then
  cat >"$ENV_FILE" <<EOF
INGRESS_PORT=8080
INGRESS_BIND=127.0.0.1
INGRESS_PATH=/api/telegram/webhook
INGRESS_UPSTREAM_URL=${UPSTREAM_URL}
INGRESS_UPSTREAM_TIMEOUT_MS=20000
INGRESS_MAX_BODY=1000000
EOF
  chmod 640 "$ENV_FILE"
  chown root:"$SERVICE_USER" "$ENV_FILE"
else
  echo "Keeping existing $ENV_FILE"
fi

cat >/etc/systemd/system/neodin-tg-ingress.service <<'EOF'
[Unit]
Description=Neodin Telegram webhook ingress
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=tingress
Group=tingress
EnvironmentFile=/etc/neodin-tg-ingress/ingress.env
WorkingDirectory=/opt/neodin-tg-ingress
ExecStart=/usr/bin/node /opt/neodin-tg-ingress/ingress.mjs
Restart=on-failure
RestartSec=3
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=

[Install]
WantedBy=multi-user.target
EOF

cat >/etc/caddy/Caddyfile <<EOF
${DOMAIN} {
	encode gzip
	log {
		output file /var/log/caddy/tg-hook-access.log
		format filter {
			wrap json
			fields {
				request>headers>X-Telegram-Bot-Api-Secret-Token delete
				request>headers>Authorization delete
				request>headers>Cookie delete
			}
		}
	}

	@webhook {
		path /api/telegram/webhook
		method POST
	}
	handle @webhook {
		reverse_proxy 127.0.0.1:8080
	}

	handle /health {
		reverse_proxy 127.0.0.1:8080
	}

	handle {
		respond "not found" 404
	}
}
EOF

mkdir -p /var/log/caddy
systemctl daemon-reload
systemctl enable neodin-tg-ingress.service
systemctl restart neodin-tg-ingress.service
systemctl enable caddy
systemctl reload caddy || systemctl restart caddy

# Keep SSH + allow HTTP/HTTPS for LE and Telegram; do not touch 8443 rule
if command -v ufw >/dev/null 2>&1; then
  ufw allow OpenSSH || true
  ufw allow 80/tcp || true
  ufw allow 443/tcp || true
  ufw status numbered || true
fi

echo "---- local ingress health ----"
curl -sS http://127.0.0.1:8080/health || true
echo
echo "---- caddy status ----"
systemctl is-active caddy || true
systemctl is-active neodin-tg-ingress || true
echo "Install ingress done for ${DOMAIN}"
echo "If LE fails, wait for DNS A ${DOMAIN} → this host, then: systemctl reload caddy"
