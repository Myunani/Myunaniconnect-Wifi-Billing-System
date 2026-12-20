#!/usr/bin/env bash
# Controller ya Omada inayoendeshwa na Myunani Connect (kama SwiftNode): EAP za wapangaji zinaelekezwa hapa kwa
# "Inform URL" = IP ya seva hii, na billing inaweka speed ya kila vocha kupitia Omada Open API.
#
#   sudo bash /opt/myunani-billing/deploy/omada.sh
#
# Inafanya:
#   1. swap ya 2 GB kama RAM ni ndogo (controller inahitaji ~1.5 GB)
#   2. inasakinisha docker na kuendesha mbentley/omada-controller:6 (data inabaki kwenye volume "omada-data")
#   3. inafungua port za Omada kwenye ufw (29810-29817 kwa EAP, 8088/8843 portal, 8043 ukurasa wa admin)
#   4. mara ya kwanza tu: inaweka admin, akaunti ya vifaa na "Open API application" bila kubofya chochote
#   5. inaandika OMADA_CID / OMADA_CLIENT_ID / OMADA_CLIENT_SECRET kwenye /etc/myunani-billing.env na kuwasha billing upya
#
# Nywila ya admin wa controller inahifadhiwa kwenye /root/omada-admin.txt (root tu). Haichapishwi hapa.
# Ni salama kuendesha tena: kama controller imeshawekwa haiguswi, inasasisha image tu.
set -euo pipefail

ENV_FILE=${ENV_FILE:-/etc/myunani-billing.env}
NAME=${OMADA_CONTAINER:-omada}
IMAGE=${OMADA_IMAGE:-mbentley/omada-controller:6}
CRED_FILE=${OMADA_CRED_FILE:-/root/omada-admin.txt}
TZ_NAME=${OMADA_TZ_NAME:-Africa/Dar_es_Salaam}
VOL=${OMADA_VOLUME_PREFIX:-omada}
BASE=https://127.0.0.1:8043

[ "$(id -u)" = 0 ] || { echo "Endesha kwa sudo: sudo bash $0"; exit 1; }
say() { echo; echo "==> $*"; }
json() { python3 -c 'import json,sys
d=json.load(sys.stdin)
for k in sys.argv[1].split("."): d=d.get(k) if isinstance(d,dict) else None
print("" if d is None else d)' "$1"; }

# ---- 1. RAM / swap
mem_mb=$(awk '/MemTotal/{print int($2/1024)}' /proc/meminfo)
if [ "$mem_mb" -lt 1800 ] && [ "${OMADA_FORCE:-}" != 1 ]; then
  echo "Seva ina RAM ${mem_mb} MB tu. Controller ya Omada inahitaji takriban 1.5 GB peke yake, na billing pamoja na database"
  echo "zingekosa nafasi. Ongeza RAM kwanza (Vultr: Settings > Change Plan, angalau 2 GB), kisha endesha script hii tena."
  exit 1
fi
swap_mb=$(awk '/SwapTotal/{print int($2/1024)}' /proc/meminfo)
if [ $((mem_mb + swap_mb)) -lt 3500 ] && [ ! -f /swapfile-omada ]; then
  say "RAM ${mem_mb} MB + swap ${swap_mb} MB ni ndogo: naongeza swap ya 2 GB"
  fallocate -l 2G /swapfile-omada || dd if=/dev/zero of=/swapfile-omada bs=1M count=2048
  chmod 600 /swapfile-omada && mkswap /swapfile-omada >/dev/null && swapon /swapfile-omada
  grep -q swapfile-omada /etc/fstab || echo '/swapfile-omada none swap sw 0 0' >> /etc/fstab
fi
avail_gb=$(df -BG --output=avail /var/lib | tail -1 | tr -dc 0-9)
[ "${avail_gb:-0}" -ge 4 ] || { echo "Nafasi ya disk ni ${avail_gb} GB tu; controller inahitaji angalau 4 GB."; exit 1; }

# ---- 2. docker + controller
if ! command -v docker >/dev/null; then
  say "Nasakinisha docker"
  apt-get update -q && DEBIAN_FRONTEND=noninteractive apt-get install -y -q docker.io
  systemctl enable --now docker
fi
say "Napakua $IMAGE (inaweza kuchukua dakika chache)"
docker pull -q "$IMAGE" >/dev/null
if docker inspect "$NAME" >/dev/null 2>&1; then
  if [ "$(docker inspect -f '{{.Image}}' "$NAME")" != "$(docker image inspect -f '{{.Id}}' "$IMAGE")" ]; then
    say "Image mpya: nawasha controller upya (data inabaki)"
    docker rm -f "$NAME" >/dev/null
  else
    docker start "$NAME" >/dev/null
  fi
fi
if ! docker inspect "$NAME" >/dev/null 2>&1; then
  docker run -d --name "$NAME" --restart unless-stopped --network host --stop-timeout 60 \
    -e TZ="$TZ_NAME" -e MANAGE_HTTPS_PORT=8043 -e PORTAL_HTTP_PORT=8088 -e PORTAL_HTTPS_PORT=8843 \
    -v "$VOL-data":/opt/tplink/EAPController/data -v "$VOL-logs":/opt/tplink/EAPController/logs \
    "$IMAGE" >/dev/null
fi

# ---- 3. firewall
if command -v ufw >/dev/null && ufw status | grep -q 'Status: active'; then
  say "Nafungua port za Omada kwenye ufw"
  ufw allow 29810/udp >/dev/null; ufw allow 29811:29817/tcp >/dev/null
  ufw allow 8088/tcp >/dev/null; ufw allow 8843/tcp >/dev/null; ufw allow 8043/tcp >/dev/null
fi

say "Nasubiri controller iwake (mara ya kwanza ni dakika 2-5)"
for i in $(seq 1 120); do
  info=$(curl -sk --max-time 5 "$BASE/api/info" || true)
  [ -n "$(echo "$info" | json result.omadacId 2>/dev/null)" ] && break
  sleep 5
done
cid=$(echo "$info" | json result.omadacId 2>/dev/null || true)
[ -n "$cid" ] || { echo "Controller haikuwaka. Angalia: docker logs --tail 50 $NAME"; exit 1; }
configured=$(echo "$info" | json result.configured 2>/dev/null || true)

# ---- 4. kuweka controller mara ya kwanza
gen() { python3 -c 'import secrets,string
pools=[string.ascii_uppercase,string.ascii_lowercase,string.digits,"@#%*"]
out=""
while len(out)<20:
    c=secrets.choice(pools[len(out)%4])
    if not out or c!=out[-1]: out+=c
print(out)'; }
post() { curl -sk --max-time 30 -H 'Content-Type: application/json' "$@"; }

if [ "$configured" != "True" ] && [ "$configured" != "true" ]; then
  say "Naweka controller mara ya kwanza"
  admin_pass=$(gen); dev_pass=$(gen)
  umask 077
  printf 'Omada controller (https://IP-YA-SEVA:8043)\nadmin: admin\nnywila: %s\n\nAkaunti ya vifaa (EAP): myunani / %s\n' "$admin_pass" "$dev_pass" > "$CRED_FILE"
  r=$(post -X POST "$BASE/api/v2/anon/local/register" -d "{\"username\":\"admin\",\"password\":\"$admin_pass\"}")
  [ "$(echo "$r" | json errorCode)" = 0 ] || { echo "Kusajili admin kumeshindwa: $(echo "$r" | json msg)"; exit 1; }
  r=$(post -X POST "$BASE/api/v2/anon/cmd/wizardConfigForLocal" -d "{\"orgName\":\"Myunani Connect\",\"region\":\"Tanzania\",\"timeZone\":\"UTC\",\"language\":1,\"expImprove\":false,\"username\":\"myunani\",\"password\":\"$dev_pass\",\"networkConfig\":{\"enable\":true,\"name\":\"network\",\"devices\":[]}}")
  [ "$(echo "$r" | json errorCode)" = 0 ] || { echo "Wizard imeshindwa: $(echo "$r" | json msg)"; exit 1; }
  sleep 5
else
  admin_pass=$(sed -n 's/^nywila: //p' "$CRED_FILE" 2>/dev/null || true)
fi

if grep -q '^OMADA_CLIENT_SECRET=.\+' "$ENV_FILE" 2>/dev/null && grep -q "^OMADA_CID=$cid\$" "$ENV_FILE"; then
  say "Funguo za Open API zipo tayari kwenye $ENV_FILE"
else
  [ -n "${admin_pass:-}" ] || { echo "Controller imeshawekwa lakini $CRED_FILE haina nywila ya admin. Tengeneza Open API app (Client Credentials, Admin, sites zote) kwenye ukurasa wa controller na uweke OMADA_CID/OMADA_CLIENT_ID/OMADA_CLIENT_SECRET kwenye $ENV_FILE."; exit 1; }
  say "Natengeneza funguo za Open API kwa billing"
  jar=$(mktemp); trap 'rm -f "$jar"' EXIT
  r=$(post -c "$jar" -X POST "$BASE/$cid/api/v2/login" -d "{\"username\":\"admin\",\"password\":\"$admin_pass\"}")
  tok=$(echo "$r" | json result.token)
  [ -n "$tok" ] || { echo "Kuingia kwenye controller kumeshindwa: $(echo "$r" | json msg)"; exit 1; }
  r=$(post -b "$jar" -H "Csrf-Token: $tok" -X POST "$BASE/$cid/api/v2/open-api/applications" \
    -d '{"name":"myunani-billing","mode":1,"permission":{"roleId":"admin_id","sitePrivilege":0}}')
  client_id=$(echo "$r" | json result.clientId); client_secret=$(echo "$r" | json result.clientSecret)
  [ -n "$client_id" ] && [ -n "$client_secret" ] || { echo "Open API app haikutengenezwa: $(echo "$r" | json msg)"; exit 1; }
  touch "$ENV_FILE"
  sed -i '/^OMADA_CID=/d;/^OMADA_CLIENT_ID=/d;/^OMADA_CLIENT_SECRET=/d' "$ENV_FILE"
  printf 'OMADA_CID=%s\nOMADA_CLIENT_ID=%s\nOMADA_CLIENT_SECRET=%s\n' "$cid" "$client_id" "$client_secret" >> "$ENV_FILE"
  if systemctl list-unit-files myunani-billing.service >/dev/null 2>&1; then systemctl restart myunani-billing; fi
fi

ip=$(curl -s --max-time 5 https://api.ipify.org 2>/dev/null || hostname -I | awk '{print $1}')
say "Tayari. Controller ya Omada inafanya kazi."
cat <<EOF

  Ukurasa wa controller : https://$ip:8043   (cheti si rasmi: bofya Advanced > Proceed)
  Admin                 : angalia kwa  sudo cat $CRED_FILE   (USIBANDIKE nywila popote)
  Inform URL ya EAP     : $ip

Hatua zinazofuata:
  1. Billing > Vifaa > (kifaa cha Omada) > "Unganisha EAP": weka MAC na akaunti ya EAP.
  2. Kwenye EAP (au Omada app): Forget kwenye controller ya zamani, kisha weka Inform URL = $ip.
EOF
