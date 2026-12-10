#!/usr/bin/env bash
# Relance Xvfb + Chromium CDP si :9222 est down (cron / manuel).
# Usage (sur le VPS) :
#   bash scripts/carto-chat-vps/ensure-chrome-cdp.sh
set -euo pipefail

DISPLAY_NUM="${CARTO_CHAT_DISPLAY:-:1}"
# Profil login Contabo (snap) — ne pas utiliser /opt/chatgpt-profile (vide).
PROFILE="${CARTO_CHAT_PROFILE_DIR:-/root/snap/chromium/common/chromium}"
BIN="${CARTO_CHAT_CHROME_BIN:-}"
CDP_URL="${CARTO_CHAT_CDP_URL:-http://127.0.0.1:9222}"
DISP_N="${DISPLAY_NUM#:}"
XSOCK="/tmp/.X11-unix/X${DISP_N}"

if [[ -z "$BIN" ]]; then
  for c in chromium-browser chromium google-chrome; do
    if command -v "$c" >/dev/null 2>&1; then BIN="$c"; break; fi
  done
fi
BIN="${BIN:-chromium-browser}"

ensure_xvfb() {
  if [[ -S "$XSOCK" ]]; then
    echo "Xvfb OK ($DISPLAY_NUM)"
    return 0
  fi
  if ! command -v Xvfb >/dev/null 2>&1; then
    echo "Xvfb manquant — apt-get install -y xvfb" >&2
    return 1
  fi
  echo "Xvfb down — spawn $DISPLAY_NUM"
  pkill Xvfb 2>/dev/null || true
  sleep 1
  nohup Xvfb "$DISPLAY_NUM" -screen 0 1920x1080x24 -ac >/tmp/xvfb.log 2>&1 &
  for i in $(seq 1 20); do
    if [[ -S "$XSOCK" ]]; then
      echo "Xvfb UP after ${i}s"
      return 0
    fi
    sleep 1
  done
  echo "FAIL: Xvfb toujours down — voir /tmp/xvfb.log" >&2
  tail -20 /tmp/xvfb.log >&2 || true
  return 1
}

if curl -fsS --max-time 3 "${CDP_URL%/}/json/version" >/dev/null 2>&1; then
  echo "CDP OK ($CDP_URL)"
  exit 0
fi

ensure_xvfb

echo "CDP down — spawn $BIN profile=$PROFILE DISPLAY=$DISPLAY_NUM"
mkdir -p "$PROFILE"
pkill -f 'remote-debugging-port=9222' 2>/dev/null || true
sleep 1

export DISPLAY="$DISPLAY_NUM"
# Xvfb -ac : pas d'XAUTHORITY (sinon Chrome refuse / Missing X)
unset XAUTHORITY || true

nohup "$BIN" \
  --no-sandbox \
  --disable-setuid-sandbox \
  --remote-debugging-port=9222 \
  --remote-allow-origins='*' \
  --user-data-dir="$PROFILE" \
  --no-first-run \
  --disable-gpu \
  --disable-dev-shm-usage \
  --window-size=1920,1080 \
  https://chatgpt.com/ \
  >>/tmp/chrome-carto.log 2>&1 &

for i in $(seq 1 25); do
  if curl -fsS --max-time 2 "${CDP_URL%/}/json/version" >/dev/null 2>&1; then
    echo "CDP UP after ${i}s"
    exit 0
  fi
  sleep 1
done

echo "FAIL: CDP toujours down — voir /tmp/chrome-carto.log" >&2
tail -30 /tmp/chrome-carto.log >&2 || true
exit 1
