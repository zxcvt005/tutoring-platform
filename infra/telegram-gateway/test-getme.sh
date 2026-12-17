#!/usr/bin/env bash
# Usage on VPS: BOT_TOKEN='123:ABC' bash test-getme.sh
# Does not print the bot token.
set -euo pipefail
if [[ -z "${BOT_TOKEN:-}" ]]; then
  echo "Set BOT_TOKEN env (not logged)." >&2
  exit 1
fi
set -a
# shellcheck disable=SC1091
source /etc/neodin-tg-gateway/gateway.env
set +a
tmp=$(mktemp)
code=$(curl -sk -o "$tmp" -w "%{http_code}" -X POST "https://127.0.0.1:8443/bot${BOT_TOKEN}/getMe" \
  -H "Authorization: Bearer ${GATEWAY_TOKEN}" \
  -H "Content-Type: application/json" -d '{}')
node -e 'const fs=require("fs"); const j=JSON.parse(fs.readFileSync(process.argv[1],"utf8")); const r=j.result||{}; console.log(JSON.stringify({http:Number(process.argv[2]), ok:j.ok===true, is_bot:r.is_bot===true, username:r.username||null, id:typeof r.id==="number"?r.id:null, description:j.description||null}));' "$tmp" "$code"
rm -f "$tmp"
