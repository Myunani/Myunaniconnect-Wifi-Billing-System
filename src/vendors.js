// Aina za vifaa: jinsi ya kuviunganisha (adopt) na jinsi portal inavyomrudisha mteja kwenye kifaa baada ya kuchagua vocha.
// Vifaa vyote vinathibitisha vocha kwa RADIUS yetu, hivyo hakuna kifaa kinachohitaji IP ya umma.

const LABEL = { mikrotik: 'MikroTik', omada: 'TP-Link Omada', ruijie: 'Ruijie / Reyee' };

// Vigezo vya kifaa vinavyobaki ndani ya ctx (vinatumwa tena kwa kifaa wakati wa login)
const pick = (q, keys) => Object.fromEntries(keys.filter((k) => q[k] !== undefined && q[k] !== '').map((k) => [k, String(q[k]).slice(0, 300)]));

function isLocalHost(h) {
  h = String(h || '').replace(/^\[|\]$/g, '').toLowerCase();
  const m = h.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (m) {
    const [a, b] = [Number(m[1]), Number(m[2])];
    return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || (a === 1 && b === 1);
  }
  return !h.includes('.') || /\.(lan|local|home|hotspot|wifi|login)$/.test(h);
}
// Mteja anatumwa tu kwenye login ya ndani ya mtandao wa hotspot (au jina lililowekwa kwenye kifaa):
// link iliyobadilishwa na mtu mwingine haiwezi kupeleka vocha ya mteja kwenye tovuti ya nje.
function safeLogin(url, device) {
  let u;
  try { u = new URL(url); } catch (e) { return null; }
  if (!/^https?:$/.test(u.protocol)) return null;
  const allow = String((device.options || {}).loginHost || '').toLowerCase();
  if (isLocalHost(u.hostname) || (allow && u.hostname.toLowerCase() === allow)) return u;
  return null;
}
const fill = (tpl, q) => String(tpl).replace(/\{(\w+)\}/g, (_, k) => encodeURIComponent(q[k] || ''));

const vendors = {
  mikrotik: {
    ctx: (q) => pick(q, ['mac', 'ip', 'link-login-only', 'link-orig', 'error', 'chap-id', 'chap-challenge']),
    mac: (c) => c.mac,
    error: (c) => c.error,
    // GET kwenye login ya hotspot: ukurasa wa HTTPS ukituma FOMU kwenda http://10.x Chrome huonyesha onyo
    login(device, c, code) {
      const u = safeLogin(c['link-login-only'], device);
      if (!u) return null;
      u.search = new URLSearchParams({ username: code, password: code, dst: c['link-orig'] || '', popup: 'true' }).toString();
      return { redirect: u.toString() };
    },
  },
  omada: {
    // Omada External Portal: clientMac, apMac/gatewayMac, ssidName, radioId, vid, site, redirectUrl, target, targetPort, scheme
    ctx: (q) => pick(q, ['clientMac', 'clientIp', 'apMac', 'gatewayMac', 'ssidName', 'radioId', 'vid', 'site', 'redirectUrl', 'originUrl', 'target', 'targetPort', 'scheme', 't']),
    mac: (c) => c.clientMac,
    error: () => null,
    login(device, c, code) {
      const o = device.options || {};
      const fields = { clientMac: c.clientMac, clientIp: c.clientIp, apMac: c.apMac, gatewayMac: c.gatewayMac, ssidName: c.ssidName,
        radioId: c.radioId, vid: c.vid, originUrl: c.originUrl || c.redirectUrl, authType: '2', username: code, password: code };
      const clean = Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined));
      // EAP iliyo kwenye controller ya Myunani: fomu inakuja kwenye seva hii (cheti halali), nayo inaipeleka kwa controller
      const base = String(process.env.PUBLIC_URL || '').replace(/\/$/, '');
      if (o.omadaSite && base) return { form: { action: `${base}/omada/auth/${encodeURIComponent(device.code)}`, method: 'POST', fields: clean } };
      // Controller ya mpangaji mwenyewe (5.3.1+ na v6): fomu ya HTML kwenda /portal/radius/browserauth.
      // /portal/radius/auth ya zamani inataka JSON (fomu hupata -1001 "Invalid request parameters").
      const tpl = o.loginUrl || '{scheme}://{target}:{targetPort}/portal/radius/browserauth';
      const q = { scheme: c.scheme || 'https', target: c.target, targetPort: c.targetPort || (c.scheme === 'http' ? '8088' : '8843'), ...c };
      if (!o.loginUrl && !c.target) return null;
      const u = safeLogin(fill(tpl, q), device);
      if (!u) return null;
      return { form: { action: u.toString(), method: 'POST', fields: clean } };
    },
  },
  ruijie: {
    // Ruijie/Reyee External Portal: majina ya vigezo yanatofautiana kwa modeli; yote yanahifadhiwa
    ctx: (q) => pick(q, Object.keys(q).slice(0, 30)),
    mac: (c) => c.mac || c.usermac || c.sta_mac || c.client_mac,
    error: (c) => c.errmsg || c.error,
    login(device, c, code) {
      const o = device.options || {};
      const raw = o.loginUrl ? fill(o.loginUrl, c) : (c.loginurl || c.login_url || c.loginUrl
        || (c.gw_address ? `http://${c.gw_address}:${c.gw_port || '2060'}/login` : null));
      if (!raw) return null;
      const u = safeLogin(raw, device);
      if (!u) return null;
      const fields = { ...(o.passthrough === false ? {} : c) };
      fields[o.userField || 'username'] = code;
      fields[o.passField || 'password'] = code;
      return { form: { action: u.toString(), method: (o.method || 'POST').toUpperCase() === 'GET' ? 'GET' : 'POST', fields } };
    },
  },
};

// ---- MikroTik: script moja (RouterOS 7) inayowekwa kwa kubandika mstari mmoja kwenye Terminal
function mikrotikScript(device, { base, host, radiusIp }) {
  const q = (s) => String(s).replace(/["\\$]/g, (c) => '\\' + c);
  const C = 'myunani-billing';
  return `# Myunani Connect WiFi Billing - ${q(device.name)} (${device.code})
# Script hii: inaunganisha hotspot yako na RADIUS ya Myunani, inaruhusu ukurasa wa malipo kabla ya kulipa,
# na kuweka ukurasa wa login unaompeleka mteja kwenye portal yako.
:if ([:len [/ip hotspot find]] = 0) do={
  :put "HAKUNA HOTSPOT: kwanza tengeneza hotspot (IP > Hotspot > Hotspot Setup), kisha bandika mstari tena."
  :error "hotspot haipo"
}
/radius remove [find comment="${C}"]
/radius add service=hotspot address=${radiusIp} secret="${q(device.secret)}" authentication-port=1812 accounting-port=1813 timeout=3s comment="${C}"
/ip hotspot profile set [find] use-radius=yes radius-accounting=yes radius-interim-update=received login-by=http-pap,http-chap,cookie
# KASI: router isiminye kasi. Kikomo pekee ni kile cha kifurushi (Mikrotik-Rate-Limit kutoka RADIUS); kifurushi bila kasi = kasi kamili.
# Profaili za watumiaji: hakuna rate-limit, hakuna web proxy (transparent-proxy inapunguza kasi sana), vifaa vinadhibitiwa na RADIUS.
:foreach u in=[/ip hotspot user profile find] do={
  :do { /ip hotspot user profile unset $u rate-limit } on-error={}
  :do { /ip hotspot user profile set $u transparent-proxy=no shared-users=unlimited } on-error={}
}
:if ([:len [/queue simple find dynamic=no disabled=no]] > 0) do={
  :put "ONYO: router ina simple queue zako mwenyewe (Queues). Kama kasi ya wateja ni ndogo kuliko intaneti yako, ziangalie: script hii haizigusi."
}
# KUZUIA KUSHARE HOTSPOT YA SIMU: pakiti kwenda kwa mteja zinapewa TTL=1; simu ikizisambaza kwa simu nyingine zinakufa.
/ip firewall mangle remove [find comment="${C}-ttl"]
:do { /ipv6 firewall mangle remove [find comment="${C}-ttl"] } on-error={}
${(device.options || {}).noTether ? `:foreach h in=[/ip hotspot find] do={
  :local i [/ip hotspot get $h interface]
  /ip firewall mangle add chain=postrouting out-interface=$i action=change-ttl new-ttl=set:1 passthrough=yes comment="${C}-ttl"
  :do { /ipv6 firewall mangle add chain=postrouting out-interface=$i action=change-hop-limit new-hop-limit=set:1 passthrough=yes comment="${C}-ttl" } on-error={}
}
:put "Kuzuia kushare hotspot: IMEWASHWA"` : ':put "Kuzuia kushare hotspot: kimezimwa (kiwashe kwenye ukurasa wa kifaa)"'}
/ip hotspot walled-garden remove [find comment="${C}"]
/ip hotspot walled-garden add dst-host="${q(host)}" comment="${C}"
/ip hotspot walled-garden ip remove [find comment="${C}"]
/ip hotspot walled-garden ip add dst-address=${radiusIp} action=accept comment="${C}"
:foreach p in=[/ip hotspot profile find] do={
  :local dir [/ip hotspot profile get $p html-directory]
  :if ([:len $dir] = 0) do={ :set dir "hotspot" }
  /tool fetch url="${q(base)}/setup/${device.setup_token}/login.html" dst-path=($dir . "/login.html") output=file
}
:local idn [/system identity get name]
:if ([:typeof [:find $idn "${q(device.code)}"]] = "nil") do={ /system identity set name=("${q(device.code)}-" . $idn) }
:delay 1s
:do { /tool fetch url=("${q(base)}/setup/${device.setup_token}/done?v=" . [/system resource get version]) output=none } on-error={}
:put "TAYARI: ${q(device.name)} imeunganishwa na Myunani Connect WiFi Billing."
`;
}

// MikroTik iliyo gateway mbele ya AP za Omada/Ruijie: inaweka TTL=1 kwenye mtandao wa wateja (AP hizo zenyewe haziwezi).
// lan = jina la interface inayokwenda kwenye AP (kwa kawaida "bridge").
function tetherScript(device, lan) {
  const C = 'myunani-billing';
  const i = /^[A-Za-z0-9_.-]{1,40}$/.test(String(lan || '')) ? lan : 'bridge';
  return `# Myunani Connect - zuia kushare hotspot ya simu (${device.code}) kwenye interface "${i}"
:if ([:len [/interface find name="${i}"]] = 0) do={ :put "HAKUNA interface ${i}: badilisha jina kwenye ukurasa wa kifaa."; :error "interface haipo" }
/ip firewall mangle remove [find comment="${C}-ttl-gw"]
/ip firewall mangle add chain=postrouting out-interface="${i}" action=change-ttl new-ttl=set:1 passthrough=yes comment="${C}-ttl-gw"
:do { /ipv6 firewall mangle remove [find comment="${C}-ttl-gw"]; /ipv6 firewall mangle add chain=postrouting out-interface="${i}" action=change-hop-limit new-hop-limit=set:1 passthrough=yes comment="${C}-ttl-gw" } on-error={}
:put "TAYARI: simu zilizounganishwa kupitia ${i} haziwezi kusambaza intaneti kwa hotspot."
`;
}

function mikrotikLoginHtml(device, base) {
  const url = `${base}/p/${device.code}?mac=$(mac-esc)&ip=$(ip)&link-login-only=$(link-login-only-esc)&link-orig=$(link-orig-esc)&error=$(error-esc)`;
  return `<!DOCTYPE html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="refresh" content="0;url=${url}"><title>WiFi</title></head>
<body style="font-family:sans-serif;text-align:center;padding:40px">
<p>Inafungua ukurasa wa WiFi...</p><p><a href="${url}">Bofya hapa kama haufunguki</a></p>
</body></html>
`;
}

module.exports = { LABEL, vendors, safeLogin, isLocalHost, mikrotikScript, mikrotikLoginHtml, tetherScript };
