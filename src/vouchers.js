// Vocha: kutengeneza, kuidhinisha (RADIUS Access-Request) na kuhesabu matumizi (accounting).
const { pool } = require('./db');
const { randomCode, normCode, normMac } = require('./util');

async function create(db, tenantId, packageId, { source = 'manual', userId = null, batch = null } = {}) {
  const { rows: [p] } = await db.query('SELECT id, price FROM packages WHERE id=$1 AND tenant_id=$2', [packageId, tenantId]);
  if (!p) throw new Error('Kifurushi hakipo');
  for (let i = 0; i < 8; i++) {
    const code = randomCode(i < 4 ? 6 : 8);
    const r = await db.query(`INSERT INTO vouchers (tenant_id, code, package_id, price, source, created_by, batch)
      VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (tenant_id, code) DO NOTHING RETURNING id, code`,
    [tenantId, code, p.id, p.price, source, userId, batch]);
    if (r.rowCount) return r.rows[0];
  }
  throw new Error('Imeshindwa kutengeneza vocha');
}

const VSQL = `SELECT v.*, p.name package_name, p.minutes, p.data_mb, p.rate_up, p.rate_down, p.devices_max, p.group_id pkg_group, g.name group_name
  FROM vouchers v JOIN packages p ON p.id = v.package_id LEFT JOIN roaming_groups g ON g.id = p.group_id`;

async function find(tenantId, code) {
  const { rows: [v] } = await pool.query(`${VSQL} WHERE v.tenant_id=$1 AND v.code=$2`, [tenantId, normCode(code)]);
  return v || null;
}

// Hali ya vocha kabla ya kumpeleka mteja kwenye kifaa (ujumbe mzuri kwenye portal)
function problem(v, mac, device) {
  if (!v) return 'Vocha hii haipo. Hakikisha umeiandika sawasawa.';
  if (v.status === 'void') return 'Vocha hii imefutwa.';
  if (v.status === 'expired' || (v.expires_at && new Date(v.expires_at) <= new Date())) return 'Muda wa vocha hii umeisha.';
  if (v.data_mb && Number(v.bytes_used) >= v.data_mb * 1048576) return 'Data ya vocha hii imekwisha.';
  const m = normMac(mac);
  if (m && v.macs.length >= v.devices_max && !v.macs.includes(m)) return 'Vocha hii inatumika kwenye kifaa kingine.';
  // roaming group: kifurushi cha eneo fulani kinafanya kazi kwenye vifaa/AP za eneo hilo tu
  if (device && v.pkg_group && Number(v.pkg_group) !== Number(device.group_id)) return `Vocha hii inatumika eneo la ${v.group_name || 'jingine'} tu.`;
  return null;
}

// RADIUS: inarudisha { ok, voucher, secondsLeft } au { ok:false, reason }. Vocha inaanza kuhesabu muda hapa.
async function authorize(device, username, passwordOk, mac) {
  const code = normCode(username);
  if (!code) return { ok: false, reason: 'Hakuna vocha' };
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: [t] } = await client.query('SELECT status FROM tenants WHERE id=$1', [device.tenant_id]);
    if (!t || t.status !== 'active') { await client.query('ROLLBACK'); return { ok: false, reason: 'Huduma imesimamishwa. Wasiliana na mmiliki wa WiFi.' }; }
    const { rows: [v] } = await client.query(`${VSQL} WHERE v.tenant_id=$1 AND v.code=$2 FOR UPDATE OF v`, [device.tenant_id, code]);
    if (!v || !passwordOk(v.code)) { await client.query('ROLLBACK'); return { ok: false, reason: 'Vocha si sahihi' }; }
    const m = normMac(mac);
    const why = problem(v, m, device);
    if (why) {
      if (v.status === 'active' && v.expires_at && new Date(v.expires_at) <= new Date()) await client.query("UPDATE vouchers SET status='expired' WHERE id=$1", [v.id]);
      await client.query('COMMIT');
      return { ok: false, reason: why };
    }
    const macs = m && !v.macs.includes(m) ? [...v.macs, m] : v.macs;
    const { rows: [u] } = await client.query(`UPDATE vouchers SET
        status='active', activated_at=COALESCE(activated_at, now()),
        expires_at=COALESCE(expires_at, now() + make_interval(mins => $2)),
        device_id=COALESCE(device_id, $3), macs=$4
      WHERE id=$1 RETURNING activated_at, expires_at`, [v.id, v.minutes, device.id, macs]);
    await client.query('COMMIT');
    const secondsLeft = Math.max(1, Math.floor((new Date(u.expires_at) - Date.now()) / 1000));
    return { ok: true, voucher: { ...v, ...u, macs }, secondsLeft };
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally { client.release(); }
}

// Accounting: Start / Interim-Update / Stop (1/3/2), Accounting-On/Off (7/8)
async function account(device, a) {
  if (a.status === 7 || a.status === 8) {
    await pool.query('UPDATE sessions SET stopped_at=now() WHERE device_id=$1 AND stopped_at IS NULL', [device.id]);
    return;
  }
  if (!a.sessionId) return;
  const code = normCode(a.username);
  const { rows: [v] } = code
    ? await pool.query('SELECT id FROM vouchers WHERE tenant_id=$1 AND code=$2', [device.tenant_id, code])
    : { rows: [] };
  await pool.query(`INSERT INTO sessions (tenant_id, device_id, voucher_id, acct_id, username, mac, ip, bytes_in, bytes_out, stopped_at, ap_mac)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9, CASE WHEN $10 THEN now() END, $11)
    ON CONFLICT (device_id, acct_id) DO UPDATE SET updated_at=now(),
      -- kasi = tofauti ya byte / sekunde tangu taarifa iliyopita (SET inasoma thamani za zamani za safu)
      rate_up = CASE WHEN $10 THEN NULL WHEN EXCLUDED.bytes_in >= sessions.bytes_in AND now() - sessions.updated_at >= interval '5 seconds'
        THEN ((EXCLUDED.bytes_in - sessions.bytes_in) / extract(epoch FROM now() - sessions.updated_at))::bigint ELSE sessions.rate_up END,
      rate_down = CASE WHEN $10 THEN NULL WHEN EXCLUDED.bytes_out >= sessions.bytes_out AND now() - sessions.updated_at >= interval '5 seconds'
        THEN ((EXCLUDED.bytes_out - sessions.bytes_out) / extract(epoch FROM now() - sessions.updated_at))::bigint ELSE sessions.rate_down END,
      rate_at = CASE WHEN $10 THEN NULL WHEN now() - sessions.updated_at >= interval '5 seconds' THEN now() ELSE sessions.rate_at END,
      bytes_in=GREATEST(sessions.bytes_in, EXCLUDED.bytes_in), bytes_out=GREATEST(sessions.bytes_out, EXCLUDED.bytes_out),
      ip=COALESCE(EXCLUDED.ip, sessions.ip), ap_mac=COALESCE(EXCLUDED.ap_mac, sessions.ap_mac), stopped_at=COALESCE(sessions.stopped_at, EXCLUDED.stopped_at)`,
  [device.tenant_id, device.id, v ? v.id : null, String(a.sessionId).slice(0, 100), code || null, normMac(a.mac) || null, a.ip || null,
    a.bytesIn || 0, a.bytesOut || 0, a.status === 2, a.apMac || null]);
  if (v) {
    await pool.query(`UPDATE vouchers SET bytes_used=(SELECT COALESCE(sum(bytes_in + bytes_out),0) FROM sessions WHERE voucher_id=$1)
      WHERE id=$1`, [v.id]);
  }
}

// Kila dakika: vocha zilizopita muda -> expired; vikao visivyosasishwa dakika 20 -> vimefungwa
async function housekeeping() {
  await pool.query("UPDATE vouchers SET status='expired' WHERE status='active' AND expires_at <= now()");
  await pool.query("UPDATE sessions SET stopped_at=updated_at WHERE stopped_at IS NULL AND updated_at < now() - interval '20 minutes'");
}

module.exports = { create, find, problem, authorize, account, housekeeping };
