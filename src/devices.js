// Orodha ya vifaa kwa RADIUS (kwenye kumbukumbu, inasasishwa kila sekunde 30) na alama ya "kifaa kimeonekana".
const { pool } = require('./db');
const secret = require('./secret');
const { randomCode } = require('./util');

let byCode = new Map(), all = [], loadedAt = 0, loading = null;

async function reload() {
  const { rows } = await pool.query(`SELECT d.id, d.tenant_id, d.vendor, d.code, d.secret, d.last_ip, d.radius_seen_at, t.status tenant_status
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

module.exports = { identify, markRadius, create, get, reload: () => fresh(true) };
