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

module.exports = { enabled, cfg, request, api, setRate, applyRate, unauth, sites, createSite, adopt, adoptResult, kbps, omadaMac };
