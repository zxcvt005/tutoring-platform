#!/usr/bin/env bash
set -euo pipefail
echo "service=$(systemctl is-active neodin-tg-gateway)"
curl -sS http://127.0.0.1:18080/health; echo
curl -sk https://127.0.0.1:8443/health; echo
curl -sS -o /dev/null -w "telegram_direct_http=%{http_code}\n" --connect-timeout 10 https://api.telegram.org/ || echo "telegram_direct_fail"
# Auth should fail without token
code=$(curl -sk -o /tmp/gw_auth.json -w "%{http_code}" -X POST "https://127.0.0.1:8443/bot0:fake/getMe" -H "Content-Type: application/json" -d '{}')
echo "gateway_no_auth_http=$code body=$(cat /tmp/gw_auth.json)"
# With gateway token but fake bot — expect Telegram 401 JSON or similar via upstream
set -a
# shellcheck disable=SC1091
source /etc/neodin-tg-gateway/gateway.env
set +a
code2=$(curl -sk -o /tmp/gw_auth2.json -w "%{http_code}" -X POST "https://127.0.0.1:8443/bot0:fake/getMe" \
  -H "Authorization: Bearer ${GATEWAY_TOKEN}" \
  -H "Content-Type: application/json" -d '{}')
echo "gateway_bad_bot_http=$code2"
# Do not print upstream body if it might contain secrets; only ok/error_code keys
node -e 'const j=require("fs").readFileSync("/tmp/gw_auth2.json","utf8"); try{const o=JSON.parse(j); console.log(JSON.stringify({ok:o.ok,error_code:o.error_code,description:o.description||o.error||null}));}catch(e){console.log("non_json");}'
