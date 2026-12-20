// Omada Controller ya Myunani (kwenye VPS hii): Open API ya kuweka kasi ya kila mteja, kumtoa mteja, kuunda site ya
// mpangaji na ku-adopt EAP. Inawashwa na OMADA_CLIENT_ID/OMADA_CLIENT_SECRET (deploy/omada.sh inaziweka kwenye env).
// Imethibitishwa kwa Omada Software Controller 6.4: PATCH /clients/{mac}/ratelimit, POST /clients/batch/unauth,
// POST /sites, POST /devices/{mac}/start-adopt.
const https = require('https');
const http = require('http');

const cfg = () => ({
  url: String(process.env.OMADA_URL || 'https://127.0.0.1:8043').replace(/\/$/, ''),
  cid: process.env.OMADA_CID || '',
  id: process.env.OMADA_CLIENT_ID || '',
  secret: process.env.OMADA_CLIENT_SECRET || '',
  // anwani ya portal ya controller ndani ya VPS (fomu ya vocha inapelekwa hapa kupitia /omada/auth ya mfumo huu)
  portal: String(process.env.OMADA_PORTAL_URL || 'http://127.0.0.1:8088').replace(/\/$/, ''),
});
const enabled = () => { const c = cfg(); return !!(c.cid && c.id && c.secret); };

// Controller iko kwenye mashine hii hii na cheti chake ni self-signed: ruhusu hilo kwa 127.0.0.1/localhost tu
function request(method, url, body, headers = {}) {
  const u = new URL(url);
  const local = ['127.0.0.1', 'localhost', '::1'].includes(u.hostname);
  const lib = u.protocol === 'https:' ? https : http;
  const data = body === undefined ? null : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
  return new Promise((resolve, reject) => {
    const req = lib.request(u, {
      method, timeout: 10e3, rejectUnauthorized: !local,
      headers: { Accept: 'application/json', ...(data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {}), ...headers },
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null; try { json = JSON.parse(text); } catch (e) { /* si JSON */ }
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.on('timeout', () => req.destroy(new Error('Omada: muda umekwisha')));
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

let token = null, tokenUntil = 0, tokenP = null;
async function getToken(force) {
  if (!force && token && Date.now() < tokenUntil) return token;
  if (!tokenP) tokenP = (async () => {
    const c = cfg();
    const r = await request('POST', `${c.url}/openapi/authorize/token?grant_type=client_credentials`, { omadacId: c.cid, client_id: c.id, client_secret: c.secret });
    if (!r.json || r.json.errorCode !== 0) throw new Error(`Omada token: ${(r.json && r.json.msg) || r.status}`);
    token = r.json.result.accessToken;
    tokenUntil = Date.now() + Math.max(60, (r.json.result.expiresIn || 7200) - 300) * 1000;
    return token;
  })().finally(() => { tokenP = null; });
  return tokenP;
}

// Ombi la Open API; tokeni ikiisha muda (au kukataliwa) inaombwa upya mara moja
async function api(method, path, body) {
  if (!enabled()) throw new Error('Omada controller ya Myunani haijawekwa (OMADA_CLIENT_ID).');
  const c = cfg();
  for (let i = 0; i < 2; i++) {
    const t = await getToken(i > 0);
    const r = await request(method, `${c.url}/openapi/v1/${c.cid}${path}`, body, { Authorization: `AccessToken=${t}` });
    const code = r.json ? r.json.errorCode : null;
    if (i === 0 && (r.status === 401 || [-44112, -44113, -44106, -44111].includes(code))) continue;
    if (code !== 0) { const e = new Error((r.json && r.json.msg) || `Omada HTTP ${r.status}`); e.code = code; throw e; }
    return r.json.result;
  }
  throw new Error('Omada: tokeni imekataliwa');
}

const omadaMac = (m) => String(m || '').toUpperCase().replace(/[^0-9A-F]/g, '').replace(/(..)(?!$)/g, '$1-');
// "2M", "512k", "1.5M" -> Kbps; namba tupu ("2") = Mbps (Omada: 1-10485760 Kbps)
function kbps(s) {
  const m = String(s || '').trim().match(/^(\d+(?:\.\d+)?)\s*([kKmM]?)$/);
  if (!m) return 0;
  const v = Number(m[1]) * ({ k: 1, m: 1000 }[m[2].toLowerCase()] || 1000);
  return Math.min(10485760, Math.max(0, Math.round(v)));
}

// Kasi ya kifurushi kwa mteja mmoja (MAC). Bila kasi = ondoa kikomo (vocha iliyotangulia isimbakie).
async function setRate(siteId, mac, up, down) {
  const u = kbps(up), d = kbps(down);
  const body = (u || d)
    ? { enable: true, mode: 0, customRateLimit: { upEnable: !!u, upUnit: 1, upLimit: u || 1, downEnable: !!d, downUnit: 1, downLimit: d || 1 } }
    : { enable: false };
  return api('PATCH', `/sites/${encodeURIComponent(siteId)}/clients/${omadaMac(mac)}/ratelimit`, body);
}
const unauth = (siteId, macs) => api('POST', `/sites/${encodeURIComponent(siteId)}/clients/batch/unauth`, { macList: macs.map(omadaMac) });
const sites = async () => (await api('GET', '/sites?page=1&pageSize=1000')).data || [];
async function createSite(name, deviceUser, devicePass) {
  const r = await api('POST', '/sites', { name: String(name).slice(0, 64), region: process.env.OMADA_REGION || 'Tanzania',
    timeZone: process.env.OMADA_TZ || 'Africa/Nairobi', scenario: 'General', type: 0,
    deviceAccountSetting: { username: deviceUser, password: devicePass } });
  return r.siteId || r.id;
}
const adopt = (siteId, mac, username, password) =>
  api('POST', `/sites/${encodeURIComponent(siteId)}/devices/${omadaMac(mac)}/start-adopt`, { username, password });
const adoptResult = (siteId, mac) => api('GET', `/sites/${encodeURIComponent(siteId)}/devices/${omadaMac(mac)}/adopt-result`);

// Kasi inawekwa mteja akishajulikana na controller: mara baada ya RADIUS kukubali bado anaweza kuwa hajaonekana,
// hivyo inajaribiwa tena (na tena kwenye Accounting-Start). Makosa hayasimamishi huduma: yanaandikwa tu.
const pending = new Map();
function applyRate(siteId, mac, up, down, tries = [2e3, 8e3, 20e3]) {
  if (!enabled() || !siteId || !mac) return;
  const key = `${siteId}|${omadaMac(mac)}`;
  clearTimeout(pending.get(key));
  const run = (i) => pending.set(key, setTimeout(async () => {
    try { await setRate(siteId, mac, up, down); pending.delete(key); } catch (e) {
      if (i + 1 < tries.length) run(i + 1); else { pending.delete(key); console.error('Omada kasi', omadaMac(mac), e.message); }
    }
  }, tries[i]).unref());
  run(0);
}

// ---- WiFi ya wateja kwenye site: RADIUS profile + SSID wazi + portal (External RADIUS, External Web Portal) + ruhusa za
// kabla ya kuingia. Inaweza kuendeshwa mara nyingi: kilichopo kinasasishwa (kwa jina), kisichokuwepo kinatengenezwa.
// cfg: { ssid, nasId, secret, radiusIp, portalUrl (https://host/p/CODE), host, oldSsid }
const NAMES = { radius: 'Myunani RADIUS', portal: 'Myunani vocha' };
const list = (r) => (Array.isArray(r) ? r : (r && r.data) || []);
async function provision(siteId, c) {
  const S = `/sites/${encodeURIComponent(siteId)}`;
  // 1. RADIUS profile
  const rBody = { name: NAMES.radius, wirelessVlanAssignment: false, coaEnable: false, requireMessageAuthenticator: false,
    authServer: [{ radiusServerIp: c.radiusIp, radiusPort: 1812, radiusPwd: c.secret, radSecEnable: false }],
    radiusAccountingEnable: true, interimUpdateEnable: true, interimUpdateInterval: 300,
    acctServer: [{ accountingServerIp: c.radiusIp, accountingServerPort: 1813, accountingServerPwd: c.secret, radSecEnable: false }] };
  const rp = list(await api('GET', `${S}/profiles/radius`)).find((x) => x.name === NAMES.radius);
  let radiusId;
  if (rp) { radiusId = rp.id || rp.radiusProfileId; await api('PATCH', `${S}/profiles/radius/${radiusId}`, rBody); }
  else { const r = await api('POST', `${S}/profiles/radius`, rBody); radiusId = r.id || r.radiusProfileId; }
  // 2. SSID wazi (bila nywila) kwenye WLAN group ya kwanza
  const wlans = list(await api('GET', `${S}/wireless-network/wlans`));
  const wlan = wlans.find((w) => w.primary) || wlans[0];
  if (!wlan) throw new Error('Omada: site haina WLAN group');
  const W = `${S}/wireless-network/wlans/${wlan.wlanId || wlan.id}/ssids`;
  const ssids = list(await api('GET', `${W}?page=1&pageSize=100`));
  const basic = { name: c.ssid, band: 3, guestNetEnable: false, security: 0, broadcast: true, vlanEnable: false, mloEnable: false, pmfMode: 3,
    enable11r: false, hidePwd: false, greEnable: false };
  let ss = ssids.find((x) => x.name === c.ssid) || (c.oldSsid && ssids.find((x) => x.name === c.oldSsid));
  let ssidId;
  if (ss) { ssidId = ss.ssidId || ss.id; if (ss.name !== c.ssid) await api('PATCH', `${W}/${ssidId}/update-basic-config`, basic); }
  else { const r = await api('POST', W, { ...basic, deviceType: 1, ssidEnable: true, chooseDevices: 0 }); ssidId = r.ssidId || r.id; }
  // 3. Portal
  const u = new URL(c.portalUrl);
  const pBody = { name: NAMES.portal, enable: true, ssidList: [ssidId], networkList: [], authType: 2, httpsRedirectEnable: false, landingPage: 1,
    authTimeout: { customTimeout: 8, customTimeoutUnit: 2 },
    externalRadius: { radiusProfileId: radiusId, authMode: 1, nasId: c.nasId, portalCustom: 2, externalUrlScheme: u.protocol.replace(':', ''),
      externalUrl: u.host + u.pathname + u.search, disconnectReq: false } };
  const pt = list(await api('GET', `${S}/portals`)).find((x) => x.name === NAMES.portal);
  if (pt) await api('PATCH', `${S}/portal/${pt.id}`, pBody); else await api('POST', `${S}/portal`, pBody);
  // 4. Pre-Authentication Access: billing (na IP ya RADIUS/portal) zifunguke kabla ya vocha
  const ac = (await api('GET', `${S}/setting/access-control`)) || {};
  const pol = list(ac.preAuthAccessPolicies);
  const want = [{ type: 2, url: c.host }, { type: 1, ip: c.radiusIp, subnetMask: 32 }];
  for (const w of want) if (!pol.some((x) => x.type === w.type && (w.url ? x.url === w.url : x.ip === w.ip))) pol.push(w);
  await api('PATCH', `${S}/setting/access-control`, { preAuthAccessEnable: true, preAuthAccessPolicies: pol,
    freeAuthClientEnable: !!ac.freeAuthClientEnable, freeAuthClientPolicies: list(ac.freeAuthClientPolicies) });
  return { radiusId, ssidId };
}

module.exports = { provision, enabled, cfg, request, api, setRate, applyRate, unauth, sites, createSite, adopt, adoptResult, kbps, omadaMac };
