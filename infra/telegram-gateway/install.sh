#!/usr/bin/env bash
# Установка узкого Telegram HTTPS-шлюза на Ubuntu (Timeweb NL VPS).
# Запуск: sudo bash install.sh
set -euo pipefail

APP_DIR=/opt/neodin-tg-gateway
ETC_DIR=/etc/neodin-tg-gateway
TLS_DIR="$ETC_DIR/tls"
SERVICE_USER=tgateway
GATEWAY_IP="${GATEWAY_IP:-185.142.99.247}"
# Inbound IP основного приложения Неодин (Timeweb). Outbound может совпадать.
NEODIN_CIDR="${NEODIN_CIDR:-72.56.8.122/32}"

if [[ "$(id -u)" -ne 0 ]]; then
  echo "Run as root" >&2
  exit 1
fi

export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get install -y --no-install-recommends ca-certificates curl openssl

if ! command -v node >/dev/null 2>&1; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y --no-install-recommends nodejs
fi

id -u "$SERVICE_USER" >/dev/null 2>&1 || useradd --system --home "$APP_DIR" --shell /usr/sbin/nologin "$SERVICE_USER"

mkdir -p "$APP_DIR" "$TLS_DIR"
cp -f "$(dirname "$0")/server.mjs" "$APP_DIR/server.mjs"
chown -R "$SERVICE_USER:$SERVICE_USER" "$APP_DIR"
chmod 750 "$APP_DIR"
chmod 640 "$APP_DIR/server.mjs"

if [[ ! -f "$TLS_DIR/cert.pem" || ! -f "$TLS_DIR/key.pem" ]]; then
  openssl req -x509 -newkey rsa:2048 -sha256 -days 825 -nodes \
    -keyout "$TLS_DIR/key.pem" \
    -out "$TLS_DIR/cert.pem" \
    -subj "/CN=neodin-tg-gateway/O=Neodin/C=NL" \
    -addext "subjectAltName=IP:${GATEWAY_IP}"
fi
chmod 640 "$TLS_DIR/key.pem" "$TLS_DIR/cert.pem"
chown -R root:"$SERVICE_USER" "$TLS_DIR"
chmod 750 "$TLS_DIR"

ENV_FILE="$ETC_DIR/gateway.env"
if [[ ! -f "$ENV_FILE" ]]; then
  TOKEN="$(openssl rand -base64 32 | tr -d '=+/' | cut -c1-40)"
  cat >"$ENV_FILE" <<EOF
PORT=8443
BIND=0.0.0.0
GATEWAY_TOKEN=${TOKEN}
GATEWAY_ALLOW_CIDRS=${NEODIN_CIDR}
TLS_CERT=${TLS_DIR}/cert.pem
TLS_KEY=${TLS_DIR}/key.pem
UPSTREAM_TIMEOUT_MS=20000
EOF
  chmod 640 "$ENV_FILE"
  chown root:"$SERVICE_USER" "$ENV_FILE"
  echo "Created $ENV_FILE (token generated once; not printed again)."
else
  echo "Keeping existing $ENV_FILE"
fi

cat >/etc/systemd/system/neodin-tg-gateway.service <<'EOF'
[Unit]
Description=Neodin Telegram HTTPS gateway
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=tgateway
Group=tgateway
EnvironmentFile=/etc/neodin-tg-gateway/gateway.env
WorkingDirectory=/opt/neodin-tg-gateway
ExecStart=/usr/bin/node /opt/neodin-tg-gateway/server.mjs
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

systemctl daemon-reload
systemctl enable neodin-tg-gateway.service
systemctl restart neodin-tg-gateway.service

# Firewall: keep SSH; gateway only on 8443 from Neodin app IP
if command -v ufw >/dev/null 2>&1; then
  ufw allow OpenSSH || true
  # Prefer specific source IP for gateway port
  NEODIN_IP="${NEODIN_CIDR%/*}"
  ufw delete allow 8443/tcp 2>/dev/null || true
  ufw allow from "$NEODIN_IP" to any port 8443 proto tcp comment 'Neodin TG gateway' || true
  # Keep 80/443 closed for this host unless already needed elsewhere
  ufw --force enable || true
  ufw status numbered || true
fi

echo "---- health (local) ----"
curl -sS http://127.0.0.1:18080/health || true
echo
echo "---- getMe via gateway smoke (needs TELEGRAM_BOT_TOKEN in env to test) ----"
echo "Install done."
echo "Export CA for Neodin:"
echo "  cat $TLS_DIR/cert.pem"
echo "Read gateway token (root only):"
echo "  sudo grep ^GATEWAY_TOKEN= $ENV_FILE"
