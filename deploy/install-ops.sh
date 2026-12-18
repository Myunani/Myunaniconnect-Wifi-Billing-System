#!/usr/bin/env bash
# Inaweka scripts za seva kwenye /usr/local/lib/myunani-billing (za root, programu haiwezi kuzibadilisha),
# na msaidizi wa seva (systemd path + service) unaopokea maombi ya backup / sasisha / washa upya kutoka kwa mfumo.
# Inaitwa na setup.sh na update.sh.
set -euo pipefail
APP_DIR="${APP_DIR:-/opt/myunani-billing}"
APP_USER="${APP_USER:-billing}"
LIB=/usr/local/lib/myunani-billing
install -d -m 755 -o root -g root "$LIB"
# faili jipya kisha mv (inode mpya): script inayoendesha sasa hivi (mf. ops.sh wakati wa "Sasisha") haiharibiki
for f in ops.sh backup.sh update.sh install-ops.sh; do
  install -m 755 -o root -g root "$APP_DIR/deploy/$f" "$LIB/.$f.new" && mv -f "$LIB/.$f.new" "$LIB/$f"
done
install -d -m 755 -o root -g root /var/lib/myunani-billing
install -d -m 750 -o "$APP_USER" -g "$APP_USER" /var/lib/myunani-billing/ops
install -d -m 755 -o root -g root /var/lib/myunani-billing/ops-status
install -m 644 "$APP_DIR/deploy/myunani-billing-ops.path" /etc/systemd/system/myunani-billing-ops.path
install -m 644 "$APP_DIR/deploy/myunani-billing-ops.service" /etc/systemd/system/myunani-billing-ops.service
# backup ya usiku inatumia nakala ya root ya script
cat > /etc/cron.d/myunani-billing-backup <<CRON
30 2 * * * root bash $LIB/ops.sh backup >> /var/log/myunani-billing-backup.log 2>&1
CRON
systemctl daemon-reload
systemctl enable --now myunani-billing-ops.path >/dev/null
echo "Msaidizi wa seva yuko tayari (backup / sasisha / washa upya kutoka ukurasa wa Seva)."
