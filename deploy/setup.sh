#!/usr/bin/env bash
# Kusimika Myunani WiFi Billing kwenye VPS mpya ya Ubuntu (22.04 au 24.04). Endesha kama root:
#   DOMAIN=billing.myunaniconnect.or.tz EMAIL=wewe@mfano.com bash deploy/setup.sh
# EMAIL ni ya cheti cha HTTPS na pia ndiyo admin anaingia nayo (au weka ADMIN_EMAIL tofauti).
# Inaweza kuendeshwa tena bila kuharibu kitu (haibadilishi siri zilizopo).
set -euo pipefail

DOMAIN="${DOMAIN:?Weka DOMAIN, mf. DOMAIN=billing.myunaniconnect.or.tz}"
EMAIL="${EMAIL:?Weka EMAIL ya cheti cha HTTPS}"
ADMIN_EMAIL="${ADMIN_EMAIL:-$EMAIL}"
ADMIN_PHONE="${ADMIN_PHONE:-}"
REPO="${REPO:-https://github.com/Myunani/Myunaniconnect-Wifi-Billing-System.git}"
BRANCH="${BRANCH:-main}"
APP_DIR=/opt/myunani-billing
APP_USER=billing
DB_NAME=billing
DB_USER=billing
ENV_FILE=/etc/myunani-billing.env
PG_VERSION=17

[ "$(id -u)" = 0 ] || { echo "Endesha kama root (sudo -i)."; exit 1; }
say() { printf '\n\033[1;33m==> %s\033[0m\n' "$*"; }

say "1/9 Kusasisha Ubuntu na kusimika vifaa vya msingi"
export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get upgrade -y
apt-get install -y curl git ca-certificates gnupg ufw nginx certbot python3-certbot-nginx unattended-upgrades openssl iproute2
timedatectl set-timezone Africa/Dar_es_Salaam || true

say "2/9 Node.js 22"
if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 22 ]; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
fi
node -v

say "3/9 PostgreSQL $PG_VERSION"
if ! command -v "/usr/lib/postgresql/$PG_VERSION/bin/postgres" >/dev/null 2>&1; then
  apt-get install -y postgresql-common
  /usr/share/postgresql-common/pgdg/apt.postgresql.org.sh -y
  apt-get install -y "postgresql-$PG_VERSION" "postgresql-client-$PG_VERSION"
fi
systemctl enable --now postgresql

say "4/9 Mtumiaji wa mfumo na msimbo"
id -u "$APP_USER" >/dev/null 2>&1 || useradd --system --create-home --home-dir "/home/$APP_USER" --shell /usr/sbin/nologin "$APP_USER"
# msimbo ni wa root (git inaendeshwa kama root); mfumo (mtumiaji billing) unausoma tu
if [ ! -d "$APP_DIR/.git" ]; then
  git clone --branch "$BRANCH" "$REPO" "$APP_DIR" || {
    echo "Imeshindwa kupakua msimbo kutoka $REPO. Angalia intaneti ya seva au anwani ya repo."; exit 1; }
fi
git -c safe.directory="$APP_DIR" -C "$APP_DIR" pull --ff-only
chown -R root:root "$APP_DIR"
chmod -R a+rX,go-w "$APP_DIR"
(cd "$APP_DIR" && npm ci --omit=dev --ignore-scripts --no-audit --no-fund --loglevel=error)

say "5/9 Database na faili la siri ($ENV_FILE)"
if [ ! -f "$ENV_FILE" ]; then
  DB_PASS="$(openssl rand -hex 24)"
  sudo -u postgres psql -v ON_ERROR_STOP=1 -q <<SQL
DO \$\$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '$DB_USER') THEN CREATE ROLE $DB_USER LOGIN PASSWORD '$DB_PASS';
  ELSE ALTER ROLE $DB_USER PASSWORD '$DB_PASS'; END IF;
END \$\$;
SQL
  sudo -u postgres psql -tAc "SELECT 1 FROM pg_database WHERE datname='$DB_NAME'" | grep -q 1 || sudo -u postgres createdb -O "$DB_USER" "$DB_NAME"
  # IP ambayo routers za wateja zitatuma RADIUS
  PUBLIC_IP="$(ip -4 route get 1.1.1.1 2>/dev/null | awk '{for(i=1;i<=NF;i++) if($i=="src") print $(i+1)}' | head -1)"
  ADMIN_PASS="$(openssl rand -base64 18 | tr -d '/+=' | cut -c1-16)"
  umask 077
  cat > "$ENV_FILE" <<ENV
NODE_ENV=production
HOST=127.0.0.1
PORT=3000
PUBLIC_URL=https://$DOMAIN
DATABASE_URL=postgresql://$DB_USER:$DB_PASS@127.0.0.1:5432/$DB_NAME
DATABASE_SSL=false
SESSION_SECRET=$(openssl rand -hex 32)
# Ufunguo wa kufungia siri za vifaa na funguo za malipo. USIUPOTEZE wala usiubadilishe (siri zilizopo zitashindwa kufunguka).
SEAL_KEY=$(openssl rand -hex 32)
RADIUS_HOST=0.0.0.0
RADIUS_PUBLIC_IP=$PUBLIC_IP
ADMIN_EMAIL=$ADMIN_EMAIL
ADMIN_PHONE=$ADMIN_PHONE
ADMIN_PASSWORD=$ADMIN_PASS
DEFAULT_COMMISSION_PCT=10
BRAND_NAME=Myunani Connect
# Maelezo ya jinsi wapangaji wanavyolipa ada (yanaonekana kwenye ukurasa wa "Ada ya Myunani")
MYUNANI_PAY_INFO=
TZ=Africa/Dar_es_Salaam
ENV
  chown root:"$APP_USER" "$ENV_FILE"; chmod 640 "$ENV_FILE"
  FIRST_ADMIN_PASS="$ADMIN_PASS"
else
  echo "$ENV_FILE ipo tayari: siri za zamani zinabaki."
fi

say "6/9 Huduma ya kudumu (systemd)"
install -m 644 "$APP_DIR/deploy/myunani-billing.service" /etc/systemd/system/myunani-billing.service
systemctl daemon-reload
systemctl enable myunani-billing
systemctl restart myunani-billing
sleep 3
systemctl is-active --quiet myunani-billing || { journalctl -u myunani-billing -n 40 --no-pager; echo "Mfumo haukuwaka. Angalia ujumbe hapo juu."; exit 1; }

say "7/9 Firewall: SSH, HTTP/HTTPS na RADIUS (1812-1813/udp)"
ufw allow OpenSSH >/dev/null
ufw allow 'Nginx Full' >/dev/null
ufw allow 1812:1813/udp >/dev/null
ufw --force enable >/dev/null

say "8/9 nginx + HTTPS ($DOMAIN)"
sed "s/__DOMAIN__/$DOMAIN/g" "$APP_DIR/deploy/nginx.conf" > /etc/nginx/sites-available/myunani-billing
ln -sf /etc/nginx/sites-available/myunani-billing /etc/nginx/sites-enabled/myunani-billing
rm -f /etc/nginx/sites-enabled/default
nginx -t && systemctl reload nginx
if certbot --nginx -d "$DOMAIN" --non-interactive --agree-tos -m "$EMAIL" --redirect; then
  echo "HTTPS imewekwa."
else
  echo "!! Cheti cha HTTPS kimeshindwa. Hakikisha DNS ya $DOMAIN inaelekeza kwenye IP ya seva hii, kisha endesha:"
  echo "   certbot --nginx -d $DOMAIN --redirect"
fi

say "9/9 Backup ya kila usiku na masasisho ya usalama"
install -d -m 750 -o postgres -g postgres /var/backups/myunani-billing
# scripts za root, backup ya kila usiku (cron) na msaidizi wa ukurasa wa "Seva"
APP_DIR="$APP_DIR" APP_USER="$APP_USER" bash "$APP_DIR/deploy/install-ops.sh"
dpkg-reconfigure -f noninteractive unattended-upgrades >/dev/null 2>&1 || true

echo
echo "================================================================"
echo " ✅ Myunani WiFi Billing iko tayari: https://$DOMAIN"
if [ -n "${FIRST_ADMIN_PASS:-}" ]; then
  echo " Admin: barua pepe=$ADMIN_EMAIL  nenosiri=$FIRST_ADMIN_PASS"
  echo " (Liandike sasa mahali salama. Linaonekana mara hii moja tu.)"
fi
echo " IP ya RADIUS: $(grep '^RADIUS_PUBLIC_IP=' "$ENV_FILE" | cut -d= -f2)  (kama si sahihi, ibadilishe kwenye $ENV_FILE)"
echo " Kusasisha baadaye:  bash $APP_DIR/deploy/update.sh"
echo "================================================================"
