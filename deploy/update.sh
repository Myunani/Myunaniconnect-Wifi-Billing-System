#!/usr/bin/env bash
# Kusasisha kwa toleo jipya kutoka GitHub:  sudo bash /opt/myunani-billing/deploy/update.sh
set -euo pipefail
APP_DIR=/opt/myunani-billing
bash "$APP_DIR/deploy/backup.sh"
git -c safe.directory="$APP_DIR" -C "$APP_DIR" pull --ff-only
chown -R billing:billing "$APP_DIR"
sudo -u billing bash -c "cd '$APP_DIR' && npm ci --omit=dev --no-audit --no-fund"
install -m 644 "$APP_DIR/deploy/myunani-billing.service" /etc/systemd/system/myunani-billing.service
systemctl daemon-reload
systemctl restart myunani-billing
sleep 3
if systemctl is-active --quiet myunani-billing && curl -fsS http://127.0.0.1:3000/ping >/dev/null; then
  echo "✅ Imesasishwa: $(git -c safe.directory="$APP_DIR" -C "$APP_DIR" log -1 --format='%h %s')"
else
  journalctl -u myunani-billing -n 40 --no-pager; echo "❌ Mfumo haukuwaka baada ya kusasisha."; exit 1
fi
