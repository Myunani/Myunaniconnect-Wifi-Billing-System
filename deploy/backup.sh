#!/usr/bin/env bash
# Backup ya database (kila usiku kupitia cron). Inahifadhi siku 14 za mwisho.
#   sudo bash /opt/myunani-billing/deploy/backup.sh
# Kumbuka: bila SEAL_KEY ya /etc/myunani-billing.env, siri za vifaa na funguo za malipo kwenye backup hazifunguki.
set -euo pipefail
DIR=/var/backups/myunani-billing
KEEP_DAYS="${KEEP_DAYS:-14}"
install -d -m 750 -o postgres -g postgres "$DIR"
FILE="$DIR/billing-$(date +%F-%H%M).dump"
sudo -u postgres pg_dump -Fc --no-owner --no-acl billing -f "$FILE"
chmod 640 "$FILE"
find "$DIR" -name 'billing-*.dump' -mtime +"$KEEP_DAYS" -delete
echo "$(date '+%F %T') backup: $FILE ($(du -h "$FILE" | cut -f1))"
