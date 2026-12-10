#!/usr/bin/env bash
# Remonte Xvfb + Chrome CDP + PM2 carto. À lancer UNIQUEMENT sur le VPS Contabo.
# Usage: bash /opt/glowup-casting-worker/scripts/carto-chat-vps/recover-now.sh
set -euo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$DIR"

SECRET="$(grep -E '^CARTO_CHAT_VPS_SECRET=' .env 2>/dev/null | head -1 | cut -d= -f2- | tr -d '"' || true)"
DISPLAY_NUM="${CARTO_CHAT_DISPLAY:-:1}"
# Profil login réel Contabo (snap) — /opt/chatgpt-profile est vide et illisible par snap.
PROFILE="${CARTO_CHAT_PROFILE_DIR:-/root/snap/chromium/common/chromium}"
BIN="$(command -v google-chrome || command -v chromium-browser || command -v chromium || true)"
BIN="${BIN:-chromium-browser}"

echo "==> stop worker + chrome + xvfb"
pm2 stop carto-chat-vps >/dev/null 2>&1 || true
pkill -f 'remote-debugging-port=9222' 2>/dev/null || true
pkill Xvfb 2>/dev/null || true
sleep 1

echo "==> Xvfb $DISPLAY_NUM"
command -v Xvfb >/dev/null || apt-get install -y -qq xvfb
Xvfb "$DISPLAY_NUM" -screen 0 1920x1080x24 -ac >/tmp/xvfb.log 2>&1 &
sleep 2
export DISPLAY="$DISPLAY_NUM"
unset XAUTHORITY || true
mkdir -p "$PROFILE"

# .env : display + profile stables
grep -q '^CARTO_CHAT_DISPLAY=' .env 2>/dev/null \
  && sed -i "s|^CARTO_CHAT_DISPLAY=.*|CARTO_CHAT_DISPLAY=$DISPLAY_NUM|" .env \
  || echo "CARTO_CHAT_DISPLAY=$DISPLAY_NUM" >> .env
grep -q '^CARTO_CHAT_PROFILE_DIR=' .env 2>/dev/null \
  && sed -i "s|^CARTO_CHAT_PROFILE_DIR=.*|CARTO_CHAT_PROFILE_DIR=$PROFILE|" .env \
  || echo "CARTO_CHAT_PROFILE_DIR=$PROFILE" >> .env

echo "==> Chrome CDP bin=$BIN profile=$PROFILE"
"$BIN" --no-sandbox --disable-setuid-sandbox \
  --remote-debugging-port=9222 --remote-allow-origins='*' \
  --user-data-dir="$PROFILE" --no-first-run \
  --disable-dev-shm-usage --window-size=1920,1080 \
  https://chatgpt.com/ >>/tmp/chrome-carto.log 2>&1 &

echo "==> wait CDP"
ok=0
for i in $(seq 1 30); do
  if curl -fsS --max-time 2 http://127.0.0.1:9222/json/version >/dev/null 2>&1; then
    echo "CDP_OK after ${i}s"
    ok=1
    break
  fi
  sleep 1
done
if [[ "$ok" -ne 1 ]]; then
  echo "CDP_FAIL — tail /tmp/chrome-carto.log:" >&2
  tail -40 /tmp/chrome-carto.log >&2 || true
  exit 1
fi

echo "==> pm2 startOrReload"
pm2 startOrReload ecosystem.config.cjs --update-env
pm2 save >/dev/null 2>&1 || true

echo "==> wait :3847 (peut prendre 60–90s le temps d’ouvrir les onglets)"
for i in $(seq 1 90); do
  code="$(curl -sS -m 5 -o /tmp/carto-health.json -w '%{http_code}' \
    ${SECRET:+-H "Authorization: Bearer $SECRET"} \
    http://127.0.0.1:3847/health || true)"
  if [[ "$code" == "200" ]]; then
    python3 - <<'PY'
import json
d=json.load(open("/tmp/carto-health.json"))
# status timeout mid-boot = pas encore prêt
if d.get("error") and "timeout" in str(d.get("error")).lower():
  raise SystemExit(2)
slots=(d.get("slots") or {}).get("total") or 0
print("HEALTH ok=", d.get("ok"), "loggedIn=", d.get("loggedIn"), "slots=", d.get("slots"), "blocked=", d.get("blocked"))
if slots <= 0 and d.get("loggedIn") is not True:
  raise SystemExit(2)
PY
    rc=$?
    if [[ "$rc" -eq 0 ]]; then
      exit 0
    fi
  fi
  if (( i % 10 == 0 )); then
    echo "… encore en boot (${i}s) pm2=$(pm2 jlist 2>/dev/null | python3 -c 'import sys,json;a=json.load(sys.stdin);print(next((x.get(\"pm2_env\",{}).get(\"status\") for x in a if x.get(\"name\")==\"carto-chat-vps\"),\"?\"))' 2>/dev/null || echo '?')"
  fi
  sleep 1
done

echo "HEALTH still down — pm2 logs:" >&2
pm2 logs carto-chat-vps --lines 40 --nostream >&2 || true
exit 1
