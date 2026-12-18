#!/usr/bin/env bash
# Kusasisha kwa toleo jipya kutoka GitHub:  sudo bash /opt/myunani-billing/deploy/update.sh
# (Pia inaendeshwa na kitufe "Sasisha mfumo" kwenye ukurasa wa Seva, kupitia nakala ya root /usr/local/lib/myunani-billing.)
set -euo pipefail
APP_DIR=/opt/myunani-billing
APP_USER=billing
LIB=/usr/local/lib/myunani-billing
G() { git -c safe.directory="$APP_DIR" -C "$APP_DIR" "$@"; }
if [ -f "$LIB/backup.sh" ]; then bash "$LIB/backup.sh"; else bash "$APP_DIR/deploy/backup.sh"; fi
BRANCH="$(G rev-parse --abbrev-ref HEAD)"
G fetch --quiet origin "$BRANCH"
# msimbo unalingana na GitHub kabisa (mabadiliko ya mkono kwenye seva yanaondolewa)
G reset --hard --quiet "origin/$BRANCH"
# msimbo ni wa root: programu (mtumiaji billing) inausoma tu, haiwezi kuubadilisha
chown -R root:root "$APP_DIR"
chmod -R a+rX,go-w "$APP_DIR"
(cd "$APP_DIR" && npm ci --omit=dev --ignore-scripts --no-audit --no-fund --loglevel=error)
install -m 644 "$APP_DIR/deploy/myunani-billing.service" /etc/systemd/system/myunani-billing.service
APP_DIR="$APP_DIR" APP_USER="$APP_USER" bash "$APP_DIR/deploy/install-ops.sh"
systemctl daemon-reload
systemctl restart myunani-billing
sleep 3
if systemctl is-active --quiet myunani-billing && curl -fsS http://127.0.0.1:3000/ping >/dev/null; then
  echo "✅ Imesasishwa: $(G log -1 --format='%h %s')"
else
  journalctl -u myunani-billing -n 40 --no-pager; echo "❌ Mfumo haukuwaka baada ya kusasisha."; exit 1
fi
