// Orodha ya vifaa kwa RADIUS (kwenye kumbukumbu, inasasishwa kila sekunde 30) na alama ya "kifaa kimeonekana".
const { pool } = require('./db');
const secret = require('./secret');
const { randomCode } = require('./util');

let byCode = new Map(), all = [], loadedAt = 0, loading = null;

async function reload() {
  const { rows } = await pool.query(`SELECT d.id, d.tenant_id, d.vendor, d.code, d.secret, d.last_ip, d.radius_seen_at, d.group_id, d.options, t.status tenant_status
    FROM devices d JOIN tenants t ON t.id = d.tenant_id`);
  all = rows.map((r) => ({ ...r, secret: secret.open(r.secret).s || '' })).filter((d) => d.secret);
  byCode = new Map(all.map((d) => [d.code.toUpperCase(), d]));
  loadedAt = Date.now();
}
async function fresh(force) {
  if (force || Date.now() - loadedAt > 30e3) {
    if (!loading) loading = reload().finally(() => { loading = null; });
    await loading;
  }
}

// Kifaa kinatambuliwa kwa NAS-Identifier (code yake). Kisipoituma, kwa IP iliyoonekana mwisho, kisha kwa kujaribu siri
// (verify = (device) => true/false, inathibitisha pakiti kwa siri ya kifaa hicho).
async function identify(nasId, srcIp, verify) {
  await fresh();
  const code = String(nasId || '').trim().toUpperCase();
  let d = code && byCode.get(code);
  if (!d && code && Date.now() - loadedAt > 3e3) { await fresh(true); d = byCode.get(code); } // kifaa kipya kimeongezwa sasa hivi
  if (d) return verify(d) ? d : null;
  const sameIp = all.filter((x) => x.last_ip === srcIp);
  for (const x of sameIp) if (verify(x)) return x;
  if (all.length <= 2000) for (const x of all) if (x.last_ip !== srcIp && verify(x)) return x;
  return null;
}

const seen = new Map();
function markRadius(d, ip) {
  const k = d.id, now = Date.now(), prev = seen.get(k);
  if (prev && prev.ip === ip && now - prev.at < 60e3) return;
  seen.set(k, { ip, at: now });
  d.last_ip = ip;
  pool.query('UPDATE devices SET radius_seen_at=now(), last_ip=$2 WHERE id=$1', [d.id, ip]).catch((e) => console.error('[devices]', e.message));
}

// AP iliyoonekana (Omada/Ruijie): Called-Station-Id "AA-BB-CC-DD-EE-FF:SSID" au vigezo vya portal. Mara moja kwa dakika kwa AP.
const MAC_RE = /^([0-9a-f]{2})[-:.]?([0-9a-f]{2})[-:.]?([0-9a-f]{2})[-:.]?([0-9a-f]{2})[-:.]?([0-9a-f]{2})[-:.]?([0-9a-f]{2})/i;
function parseCalled(s) {
  const m = String(s || '').trim().match(MAC_RE);
  if (!m) return null;
  const mac = m.slice(1, 7).join(':').toUpperCase();
  if (mac === '00:00:00:00:00:00' || mac === 'FF:FF:FF:FF:FF:FF') return null;
  const rest = String(s).trim().slice(m[0].length).replace(/^[:\s]+/, '');
  return { mac, ssid: rest.slice(0, 64) || null };
}
const apSeen = new Map();
function markAp(d, ap) {
  if (!ap || !ap.mac || !d || d.vendor === 'mikrotik') return;
  const k = `${d.id}|${ap.mac}`, now = Date.now();
  if (now - (apSeen.get(k) || 0) < 60e3) return;
  apSeen.set(k, now);
  if (apSeen.size > 50000) apSeen.clear();
  pool.query(`INSERT INTO access_points (tenant_id, device_id, mac, ssid, ip, name) VALUES ($1,$2,$3,$4,$5,$6)
    ON CONFLICT (device_id, mac) DO UPDATE SET last_seen=now(), ssid=COALESCE(EXCLUDED.ssid, access_points.ssid),
      ip=COALESCE(EXCLUDED.ip, access_points.ip), name=COALESCE(access_points.name, EXCLUDED.name)`,
  [d.tenant_id, d.id, ap.mac, ap.ssid ? String(ap.ssid).slice(0, 64) : null, ap.ip || null, ap.name ? String(ap.name).slice(0, 60) : null])
    .catch((e) => console.error('[ap]', e.message));
}

async function create(tenantId, { vendor, name, location, options }) {
  for (let i = 0; i < 5; i++) {
    const code = 'MC-' + randomCode(6);
    const r = await pool.query(`INSERT INTO devices (tenant_id, vendor, name, location, code, secret, setup_token, options)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING RETURNING id`,
    [tenantId, vendor, name, location || null, code, secret.seal({ s: randomCode(24) }), randomCode(32), options || {}]);
    if (r.rowCount) { await fresh(true); return r.rows[0].id; }
  }
  throw new Error('Imeshindwa kuongeza kifaa');
}

async function get(tenantId, id) {
  const { rows: [d] } = await pool.query('SELECT * FROM devices WHERE id=$1 AND tenant_id=$2', [id, tenantId]);
  return d ? { ...d, secret: secret.open(d.secret).s || '' } : null;
}

module.exports = { identify, markRadius, create, get, reload: () => fresh(true), parseCalled, markAp };
