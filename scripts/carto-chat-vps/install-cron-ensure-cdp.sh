#!/usr/bin/env bash
# Installe un cron toutes les 5 min : relance Chromium CDP si :9222 est down.
# À lancer UNE fois sur le Contabo carto (SSH ou VNC) :
#   bash /opt/glowup-casting-worker/scripts/carto-chat-vps/install-cron-ensure-cdp.sh
set -euo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)"
SCRIPT="$DIR/ensure-chrome-cdp.sh"
LOG="/var/log/carto-chrome-cdp.log"

if [[ ! -f "$SCRIPT" ]]; then
  echo "ensure-chrome-cdp.sh introuvable à $SCRIPT" >&2
  exit 1
fi
chmod +x "$SCRIPT"

# Cron root : toutes les 2 min (Xvfb + Chrome CDP).
# Plus serré qu’avant (*/5) : après migration Contabo le display tombe souvent.
CRON_LINE="*/2 * * * * CARTO_CHAT_DISPLAY=\${CARTO_CHAT_DISPLAY:-:1} CARTO_CHAT_PROFILE_DIR=\${CARTO_CHAT_PROFILE_DIR:-/root/snap/chromium/common/chromium} /bin/bash '$SCRIPT' >>'$LOG' 2>&1"
TMP="$(mktemp)"
crontab -l 2>/dev/null | grep -v 'ensure-chrome-cdp.sh' >"$TMP" || true
echo "$CRON_LINE" >>"$TMP"
crontab "$TMP"
rm -f "$TMP"

touch "$LOG"
echo "OK cron installé (*/5) → $SCRIPT"
echo "Log : $LOG"
crontab -l | grep ensure-chrome-cdp || true
