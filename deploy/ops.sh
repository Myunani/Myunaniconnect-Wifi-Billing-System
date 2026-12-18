#!/usr/bin/env bash
# Msaidizi wa seva (root): anaendeshwa na systemd (myunani-billing-ops.path) mfumo ukiomba kazi kwenye ukurasa wa "Seva"
# au kupitia AI. Kazi TATU tu zinakubaliwa: backup | update | restart. Hakuna amri nyingine inayopokelewa kutoka kwa programu.
#   Kumbuka: script hii inanakiliwa kwenda /usr/local/lib/myunani-billing/ (ya root) na update.sh; nakala hiyo ndiyo inayoendeshwa.
#   Pia: bash ops.sh backup   (cron ya usiku inatumia hivi)
set -uo pipefail
LIB=/usr/local/lib/myunani-billing
REQ=/var/lib/myunani-billing/ops/request
OUT_DIR=/var/lib/myunani-billing/ops-status
STATUS="$OUT_DIR/status.json"
LOG="$OUT_DIR/last.log"
install -d -m 755 -o root -g root "$OUT_DIR"

op="${1:-}"
if [ -z "$op" ]; then
  # ombi kutoka kwa programu: faili la kawaida tu (si symlink), neno moja tu
  if [ -L "$REQ" ] || { [ -e "$REQ" ] && [ ! -f "$REQ" ]; }; then rm -rf "$REQ"; exit 1; fi
  [ -f "$REQ" ] || exit 0
  op="$(head -c 16 "$REQ" | tr -cd 'a-z')"
  rm -f "$REQ"
fi

write_status() { # state op started finished
  STATE="$1" OP="$2" STARTED="$3" FINISHED="$4" LOGFILE="$LOG" BDIR=/var/backups/myunani-billing node -e '
    const fs = require("fs");
    let out = ""; try { out = fs.readFileSync(process.env.LOGFILE, "utf8").split("\n").slice(-40).join("\n").slice(-6000); } catch (e) {}
    let backups = []; try { backups = fs.readdirSync(process.env.BDIR).filter((f) => /^billing-.*\.dump$/.test(f)).sort().reverse().slice(0, 5); } catch (e) {}
    const s = { op: process.env.OP, state: process.env.STATE, started_at: process.env.STARTED, finished_at: process.env.FINISHED || null, output: out, backups };
    fs.writeFileSync(process.argv[1] + ".tmp", JSON.stringify(s)); fs.renameSync(process.argv[1] + ".tmp", process.argv[1]);
  ' "$STATUS"
  chmod 644 "$STATUS"
}

now() { date -Is; }
case "$op" in
  backup|update|restart) ;;
  *) : > "$LOG"; write_status invalid "-" "$(now)" "$(now)"; exit 1 ;;
esac

started="$(now)"
: > "$LOG"
write_status running "$op" "$started" ""
case "$op" in
  backup)  bash "$LIB/backup.sh" >>"$LOG" 2>&1 ;;
  update)  bash "$LIB/update.sh" >>"$LOG" 2>&1 ;;
  restart) { systemctl restart myunani-billing && sleep 3 && systemctl is-active myunani-billing && echo "✅ Mfumo umewashwa upya."; } >>"$LOG" 2>&1 ;;
esac
rc=$?
write_status "$([ $rc = 0 ] && echo ok || echo failed)" "$op" "$started" "$(now)"
exit $rc
