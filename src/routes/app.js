// Upande wa mpangaji (/app): kila swali lina tenant_id ya aliyeingia, hivyo hakuna anayeona data za mwingine.
const express = require('express');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { pool } = require('../db');
const { need, flash } = require('../web');
const devices = require('../devices');
const omada = require('../omada');
const vouchers = require('../vouchers');
const pay = require('../pay');
const secret = require('../secret');
const invoices = require('../invoices');
const analytics = require('../analytics');
const charts = require('../charts');
const portalcfg = require('../portalcfg');
const { int, phone255, nicePhone, randomCode, email: toEmail } = require('../util');

const router = express.Router();
router.use(need('owner', 'staff'));
const owner = need('owner');
const T = (req) => req.session.user.tenant_id;
const base = (req) => String(process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
const TZ = "'Africa/Dar_es_Salaam'";

router.use(async (req, res, next) => {
  try {
    const { rows: [t] } = await pool.query('SELECT t.*, NULL::bytea portal_logo FROM tenants t WHERE id=$1', [T(req)]);
    if (!t) return req.session.destroy(() => res.redirect('/login'));
    res.locals.tenant = t;
    res.locals.isOwner = req.session.user.role === 'owner';
    res.locals.newMessages = (await pool.query("SELECT count(*)::int n FROM portal_messages WHERE tenant_id=$1 AND status='new'", [t.id])).rows[0].n;
    next();
  } catch (e) { next(e); }
});

// ---------- Dashibodi
router.get('/', async (req, res, next) => {
  try {
    const t = T(req);
    const q = async (sql) => (await pool.query(sql, [t])).rows[0];
    const today = await q(`SELECT COALESCE(sum(price),0)::int s, count(*)::int n FROM vouchers WHERE tenant_id=$1
      AND (activated_at AT TIME ZONE ${TZ})::date = (now() AT TIME ZONE ${TZ})::date`);
    const month = (await invoices.sales(await invoices.thisMonth(), t))[0] || { sales: 0, vouchers: 0, amount: 0 };
    // kasi inayoonekana ni ya taarifa ya karibuni tu (Interim kila dakika 1; router za zamani dakika 5)
    const online = await q(`SELECT count(*)::int n,
      sum(rate_down) FILTER (WHERE rate_at > now() - interval '11 minutes')::bigint down,
      sum(rate_up) FILTER (WHERE rate_at > now() - interval '11 minutes')::bigint up
      FROM sessions WHERE tenant_id=$1 AND stopped_at IS NULL`);
    const counts = await q(`SELECT (SELECT count(*) FROM devices WHERE tenant_id=$1)::int devices,
      (SELECT count(*) FROM devices WHERE tenant_id=$1 AND radius_seen_at > now() - interval '15 minutes')::int live,
      (SELECT count(*) FROM packages WHERE tenant_id=$1 AND active)::int packages,
      (SELECT count(*) FROM vouchers WHERE tenant_id=$1 AND status='unused')::int unused`);
    const sessions = (await pool.query(`SELECT s.*, (s.rate_at > now() - interval '11 minutes') fresh, d.name device, p.name pkg, p.rate_up pkg_up, p.rate_down pkg_down, v.expires_at, ap.name ap_name
      FROM sessions s LEFT JOIN devices d ON d.id=s.device_id LEFT JOIN access_points ap ON ap.device_id=s.device_id AND ap.mac=s.ap_mac
      LEFT JOIN vouchers v ON v.id=s.voucher_id LEFT JOIN packages p ON p.id=v.package_id
      WHERE s.tenant_id=$1 AND s.stopped_at IS NULL ORDER BY COALESCE(s.rate_down, 0) DESC, s.started_at DESC LIMIT 100`, [t])).rows;
    const a = await analytics.overview(t);
    res.render('app/dashboard', { title: 'Dashibodi', today, month, online, counts, sessions, a, charts, change: analytics.change });
  } catch (e) { next(e); }
});

// ---------- Vifaa
router.get('/devices', owner, async (req, res, next) => {
  try {
    const rows = (await pool.query(`SELECT d.*, g.name group_name,
        (SELECT count(*) FROM access_points a WHERE a.device_id=d.id)::int aps,
        (SELECT count(*) FROM access_points a WHERE a.device_id=d.id AND a.last_seen > now() - interval '15 minutes')::int aps_live,
        (SELECT count(*) FROM sessions s WHERE s.device_id=d.id AND s.stopped_at IS NULL)::int online
      FROM devices d LEFT JOIN roaming_groups g ON g.id=d.group_id WHERE d.tenant_id=$1 ORDER BY g.name NULLS LAST, d.id`, [T(req)])).rows;
    const groups = (await pool.query('SELECT * FROM roaming_groups WHERE tenant_id=$1 ORDER BY name', [T(req)])).rows;
    res.render('app/devices', { title: 'Vifaa', rows, groups });
  } catch (e) { next(e); }
});
router.get('/devices/new', owner, (req, res) => res.render('app/device-new', { title: 'Ongeza kifaa', vendor: req.query.vendor || '' }));
router.post('/devices', owner, async (req, res, next) => {
  try {
    const vendor = ['mikrotik', 'omada', 'ruijie'].includes(req.body.vendor) ? req.body.vendor : null;
    const name = String(req.body.name || '').trim().slice(0, 60);
    if (!vendor) { flash(req, 'error', 'Chagua aina ya kifaa.'); return res.redirect('/app/devices/new'); }
    if (name.length < 2) { flash(req, 'error', 'Kipe kifaa jina (mf. Hotspot ya Stendi).'); return res.redirect('/app/devices/new?vendor=' + vendor); }
    const id = await devices.create(T(req), { vendor, name, location: String(req.body.location || '').trim().slice(0, 80) });
    res.redirect(`/app/devices/${id}`);
  } catch (e) { next(e); }
});

async function radiusIp(req) {
  if (process.env.RADIUS_PUBLIC_IP) return process.env.RADIUS_PUBLIC_IP;
  try { return (await require('dns').promises.lookup(new URL(base(req)).hostname, { family: 4 })).address; } catch (e) { return '(IP ya seva)'; }
}
router.get('/devices/:id', owner, async (req, res, next) => {
  try {
    const d = await devices.get(T(req), int(req.params.id));
    if (!d) return res.redirect('/app/devices');
    const b = base(req);
    const aps = (await pool.query(`SELECT a.*, (a.last_seen > now() - interval '15 minutes') live,
        (SELECT count(*) FROM sessions s WHERE s.device_id=a.device_id AND s.ap_mac=a.mac AND s.stopped_at IS NULL)::int online
      FROM access_points a WHERE a.device_id=$1 ORDER BY live DESC, a.last_seen DESC LIMIT 500`, [d.id])).rows;
    const groups = (await pool.query('SELECT * FROM roaming_groups WHERE tenant_id=$1 ORDER BY name', [T(req)])).rows;
    const lan = /^[A-Za-z0-9_.-]{1,40}$/.test((d.options || {}).tetherLan || '') ? d.options.tetherLan : 'bridge';
    const { rows: [tn] } = await pool.query('SELECT name FROM tenants WHERE id=$1', [T(req)]);
    res.render('app/device', { title: d.name, d, aps, groups, base: b, host: new URL(b).hostname, radiusIp: await radiusIp(req), tenantName: (tn && tn.name) || '',
      command: `/tool fetch url="${b}/setup/${d.setup_token}.rsc" dst-path=myunani.rsc; :delay 2s; /import myunani.rsc`,
      ttlCommand: `/tool fetch url="${b}/setup/${d.setup_token}/ttl.rsc?lan=${lan}" dst-path=myunani-ttl.rsc; :delay 2s; /import myunani-ttl.rsc`, lan,
      omadaHosted: omada.enabled(),
      omadaAccount: (d.options || {}).omadaAccount ? secret.open(d.options.omadaAccount) : null });
  } catch (e) { next(e); }
});

// ---------- Omada: unganisha EAP kwenye controller ya Myunani (site ya kifaa hiki inaundwa mara ya kwanza)
// Akaunti ya EAP baada ya adopt: Omada inaibadilisha iwe akaunti ya site (10+ herufi, kubwa/ndogo/namba/alama, bila herufi mbili mfululizo)
function deviceAccountPassword() {
  const sets = ['ABCDEFGHJKLMNPQRSTUVWXYZ', 'abcdefghijkmnpqrstuvwxyz', '23456789', '@#$%&*'];
  const out = [];
  for (let i = 0; i < 14; i++) {
    const set = sets[i % 4];
    let c; do { c = set[crypto.randomInt(set.length)]; } while (out.length && out[out.length - 1] === c);
    out.push(c);
  }
  return out.join('');
}
// SSID, RADIUS profile, portal na ruhusa za kabla ya vocha kwenye site ya kifaa (controller ya Myunani)
const ssidName = (s) => String(s || '').trim().replace(/[^\x20-\x7e]/g, '').slice(0, 32);
async function provisionWifi(req, d, site, ssid) {
  const b = base(req), o = d.options || {};
  await omada.provision(site, { ssid, oldSsid: o.omadaSsid, nasId: d.code, secret: d.secret, radiusIp: await radiusIp(req),
    portalUrl: `${b}/p/${d.code}`, host: new URL(b).hostname });
  await pool.query(`UPDATE devices SET options = options || $3::jsonb WHERE id=$1 AND tenant_id=$2`,
    [d.id, T(req), JSON.stringify({ omadaSsid: ssid, omadaWifiAt: new Date().toISOString() })]);
  await devices.reload();
}
router.post('/devices/:id/omada-wifi', owner, async (req, res, next) => {
  const id = int(req.params.id);
  const back = (type, msg) => { flash(req, type, msg); res.redirect(`/app/devices/${id}#omada`); };
  try {
    const d = await devices.get(T(req), id);
    if (!d || d.vendor !== 'omada' || !(d.options || {}).omadaSite || !omada.enabled()) return res.redirect(`/app/devices/${id}`);
    const ssid = ssidName(req.body.ssid);
    if (ssid.length < 2) return back('error', 'Andika jina la WiFi (herufi 2 hadi 32, bila emoji).');
    await provisionWifi(req, d, d.options.omadaSite, ssid);
    back('success', `WiFi "${ssid}" na ukurasa wa vocha vimewekwa kwenye EAP. Ndani ya dakika 1-2 simu zitaiona.`);
  } catch (e) {
    if (e.code !== undefined || /^Omada/.test(e.message)) return back('error', `Omada: ${e.message}`);
    next(e);
  }
});
router.post('/devices/:id/omada-pair', owner, async (req, res, next) => {
  const id = int(req.params.id);
  const back = (type, msg) => { flash(req, type, msg); res.redirect(`/app/devices/${id}#omada`); };
  try {
    if (!omada.enabled()) return back('error', 'Controller ya Myunani haijawashwa bado. Wasiliana na Myunani Connect.');
    const d = await devices.get(T(req), id);
    if (!d || d.vendor !== 'omada') return res.redirect('/app/devices');
    const mac = String(req.body.mac || '').toUpperCase().replace(/[^0-9A-F]/g, '');
    if (mac.length !== 12) return back('error', 'Weka MAC sahihi ya EAP (iko kwenye lebo nyuma yake, mf. C0-3A-55-FE-53-5E).');
    const username = String(req.body.username || '').trim().slice(0, 64), password = String(req.body.password || '').slice(0, 64);
    if (!username || !password) return back('error', 'Weka username na password za EAP.');
    const o = d.options || {};
    const ssid = ssidName(req.body.ssid) || o.omadaSsid;
    if (!ssid || ssid.length < 2) return back('error', 'Andika jina la WiFi ambalo wateja wataliona (herufi 2 hadi 32).');
    let site = o.omadaSite;
    if (!site) {
      const { rows: [t] } = await pool.query('SELECT name FROM tenants WHERE id=$1', [T(req)]);
      const pass = deviceAccountPassword();
      site = await omada.createSite(`${(t && t.name) || 'Mpangaji'} - ${d.name} (${d.code})`, 'myunani', pass);
      await pool.query(`UPDATE devices SET options = options || $3::jsonb WHERE id=$1 AND tenant_id=$2`,
        [id, T(req), JSON.stringify({ omadaSite: site, omadaAccount: secret.seal({ u: 'myunani', p: pass }) })]);
      await devices.reload();
    }
    // WiFi na portal vinawekwa kwenye site kabla ya EAP kufika: ikiunganishwa inapokea mipangilio yote
    let wifiErr = null;
    if (ssid !== o.omadaSsid || !o.omadaWifiAt) {
      try { await provisionWifi(req, { ...d, options: { ...o, omadaSite: site } }, site, ssid); } catch (e) { wifiErr = e.message; console.error('Omada WiFi', d.code, e.message); }
    }
    try { await omada.adopt(site, mac, username, password); } catch (e) {
      const m = e.code === -39000 ? 'Controller haijaiona EAP hii bado. Hakikisha umeweka Inform URL kwenye EAP (hatua ya 1), subiri dakika 1-2, kisha jaribu tena.'
        : `Omada imekataa: ${e.message}`;
      return back('error', m);
    }
    const aps = [...new Set([...(o.omadaAps || []), mac.replace(/(..)(?!$)/g, '$1-')])];
    await pool.query(`UPDATE devices SET options = options || $3::jsonb WHERE id=$1 AND tenant_id=$2`, [id, T(req), JSON.stringify({ omadaAps: aps })]);
    if (wifiErr) return back('error', `EAP imeanza kuunganishwa, lakini WiFi/portal haikuwekwa (${wifiErr}). Bofya "Weka WiFi" hapa chini kujaribu tena.`);
    back('success', `EAP imeanza kuunganishwa na WiFi "${ssid}" imewekwa. Ndani ya dakika 1-3 itakuwa tayari. Kisha jaribu vocha kwa simu.`);
  } catch (e) {
    if (e.code !== undefined) return back('error', `Omada: ${e.message}`);
    next(e);
  }
});
router.get('/devices/:id/status', owner, async (req, res, next) => {
  try {
    const { rows: [d] } = await pool.query(`SELECT radius_seen_at, portal_seen_at, options->>'scriptAt' script_at, options->>'routeros' routeros
      FROM devices WHERE id=$1 AND tenant_id=$2`, [int(req.params.id), T(req)]);
    if (!d) return res.status(404).json({ ok: false });
    const live = (x) => !!x && Date.now() - new Date(x) < 15 * 60e3;
    res.set('Cache-Control', 'no-store').json({ ok: true, script: !!d.script_at, routeros: d.routeros, radius: !!d.radius_seen_at, radiusLive: live(d.radius_seen_at),
      portal: !!d.portal_seen_at, radiusAt: d.radius_seen_at, portalAt: d.portal_seen_at });
  } catch (e) { next(e); }
});
router.post('/devices/:id', owner, async (req, res, next) => {
  try {
    const name = String(req.body.name || '').trim().slice(0, 60);
    if (name.length < 2) { flash(req, 'error', 'Kipe kifaa jina.'); return res.redirect(`/app/devices/${int(req.params.id)}`); }
    const gid = int(req.body.group_id) || null;
    if (gid && !(await pool.query('SELECT 1 FROM roaming_groups WHERE id=$1 AND tenant_id=$2', [gid, T(req)])).rowCount) { flash(req, 'error', 'Eneo hilo halipo.'); return res.redirect(`/app/devices/${int(req.params.id)}`); }
    const lan = String(req.body.tether_lan || 'bridge').trim();
    const opts = { noTether: req.body.no_tether === 'on', tetherLan: /^[A-Za-z0-9_.-]{1,40}$/.test(lan) ? lan : 'bridge' };
    if (req.body.omada_rate !== undefined) opts.omadaRate = ['bps', 'kbps'].includes(req.body.omada_rate) ? req.body.omada_rate : 'off';
    const { rows: [old] } = await pool.query('SELECT vendor, options FROM devices WHERE id=$1 AND tenant_id=$2', [int(req.params.id), T(req)]);
    if (!old) return res.redirect('/app/devices');
    await pool.query('UPDATE devices SET name=$3, location=$4, group_id=$5, options = options || $6::jsonb WHERE id=$1 AND tenant_id=$2',
      [int(req.params.id), T(req), name, String(req.body.location || '').trim().slice(0, 80) || null, gid, JSON.stringify(opts)]);
    await devices.reload();
    const changed = old.vendor === 'mikrotik' && !!(old.options || {}).noTether !== opts.noTether;
    flash(req, 'success', changed ? 'Imehifadhiwa. Bandika tena mstari wa MikroTik (hatua ya 2) ili mabadiliko ya kuzuia kushare yafanye kazi kwenye router.' : 'Imehifadhiwa.');
    res.redirect(`/app/devices/${int(req.params.id)}`);
  } catch (e) { next(e); }
});
// AP: jina rahisi (mf. "Stendi - Kaskazini")
router.post('/devices/:id/aps/:ap', owner, async (req, res, next) => {
  try {
    await pool.query('UPDATE access_points SET name=$4 WHERE id=$1 AND device_id=$2 AND tenant_id=$3',
      [int(req.params.ap), int(req.params.id), T(req), String(req.body.name || '').trim().slice(0, 60) || null]);
    res.redirect(`/app/devices/${int(req.params.id)}#aps`);
  } catch (e) { next(e); }
});
router.post('/devices/:id/aps/:ap/delete', owner, async (req, res, next) => {
  try {
    await pool.query('DELETE FROM access_points WHERE id=$1 AND device_id=$2 AND tenant_id=$3', [int(req.params.ap), int(req.params.id), T(req)]);
    res.redirect(`/app/devices/${int(req.params.id)}#aps`);
  } catch (e) { next(e); }
});
// ---------- Maeneo (roaming groups)
router.post('/groups', owner, async (req, res, next) => {
  try {
    const name = String(req.body.name || '').trim().slice(0, 40);
    if (name.length < 2) { flash(req, 'error', 'Lipe eneo jina (mf. Kivungu).'); return res.redirect('/app/devices#maeneo'); }
    await pool.query('INSERT INTO roaming_groups (tenant_id, name) VALUES ($1,$2) ON CONFLICT DO NOTHING', [T(req), name]);
    flash(req, 'success', `Eneo "${name}" limeongezwa. Sasa chagua eneo kwenye kila kifaa.`);
    res.redirect('/app/devices#maeneo');
  } catch (e) { next(e); }
});
router.post('/groups/:id/delete', owner, async (req, res, next) => {
  try {
    const r = await pool.query('DELETE FROM roaming_groups WHERE id=$1 AND tenant_id=$2 RETURNING name', [int(req.params.id), T(req)]);
    await devices.reload();
    if (r.rowCount) flash(req, 'success', `Eneo "${r.rows[0].name}" limeondolewa. Vifaa na vifurushi vyake sasa ni vya maeneo yote.`);
    res.redirect('/app/devices#maeneo');
  } catch (e) { next(e); }
});

router.post('/devices/:id/delete', owner, async (req, res, next) => {
  try {
    const r = await pool.query('DELETE FROM devices WHERE id=$1 AND tenant_id=$2 RETURNING name', [int(req.params.id), T(req)]);
    await devices.reload();
    if (r.rowCount) flash(req, 'success', `Kifaa "${r.rows[0].name}" kimeondolewa.`);
    res.redirect('/app/devices');
  } catch (e) { next(e); }
});

// ---------- Vifurushi
router.get('/packages', owner, async (req, res, next) => {
  try {
    const rows = (await pool.query(`SELECT p.*, g.name group_name,
        (SELECT count(*) FROM vouchers v WHERE v.package_id=p.id AND v.activated_at >= date_trunc('month', now()))::int sold_month,
        (SELECT count(*) FROM vouchers v WHERE v.package_id=p.id AND v.status='unused')::int unused
      FROM packages p LEFT JOIN roaming_groups g ON g.id=p.group_id WHERE p.tenant_id=$1 ORDER BY p.active DESC, p.sort, p.price, p.id`, [T(req)])).rows;
    const groups = (await pool.query('SELECT * FROM roaming_groups WHERE tenant_id=$1 ORDER BY name', [T(req)])).rows;
    res.render('app/packages', { title: 'Vifurushi', rows, groups });
  } catch (e) { next(e); }
});
const UNITS = { min: 1, hour: 60, day: 1440, week: 10080, month: 43200 };
// fomu ya kifurushi (kuongeza na kuhariri): inarudisha { v } au { err }
async function packageForm(req) {
  const b = req.body;
  const name = String(b.name || '').trim().slice(0, 50), price = int(b.price), minutes = int(b.amount) * (UNITS[b.unit] || 0);
  const dataMb = b.data_gb ? Math.round(Number(b.data_gb) * 1024) : null;
  const rate = (s) => { s = String(s || '').trim().toUpperCase().replace(/\s*(MBPS|MB)$/, 'M').replace(/\s*(KBPS|KB)$/, 'K'); return /^\d+(\.\d+)?[KM]?$/.test(s) ? (/[KM]$/.test(s) ? s : s + 'M') : null; };
  const devicesMax = Math.min(10, Math.max(1, int(b.devices_max, 1)));
  const gid = int(b.group_id) || null;
  if (name.length < 2) return { err: 'Andika jina la kifurushi (mf. Saa 24).' };
  if (price < 50 || price > 10e6) return { err: 'Weka bei sahihi.' };
  if (minutes < 1 || minutes > 366 * 1440) return { err: 'Weka muda sahihi.' };
  if (dataMb !== null && !(dataMb > 0)) return { err: 'Kikomo cha data si sahihi.' };
  if (gid && !(await pool.query('SELECT 1 FROM roaming_groups WHERE id=$1 AND tenant_id=$2', [gid, T(req)])).rowCount) return { err: 'Eneo hilo halipo.' };
  return { v: [name, price, minutes, dataMb, rate(b.rate_up), rate(b.rate_down), devicesMax, gid] };
}
router.post('/packages/:id/edit', owner, async (req, res, next) => {
  try {
    const f = await packageForm(req);
    if (f.err) { flash(req, 'error', f.err); return res.redirect('/app/packages'); }
    const r = await pool.query(`UPDATE packages SET name=$3, price=$4, minutes=$5, data_mb=$6, rate_up=$7, rate_down=$8, devices_max=$9, group_id=$10
      WHERE id=$1 AND tenant_id=$2`, [int(req.params.id), T(req), ...f.v]);
    flash(req, r.rowCount ? 'success' : 'error', r.rowCount ? `"${f.v[0]}" kimesasishwa. Bei mpya inatumika kwa vocha mpya; vocha zilizopo zinabaki na bei yake.` : 'Kifurushi hakipo.');
    res.redirect('/app/packages');
  } catch (e) { next(e); }
});
router.post('/packages', owner, async (req, res, next) => {
  try {
    const f = await packageForm(req);
    if (f.err) { flash(req, 'error', f.err); return res.redirect('/app/packages'); }
    await pool.query(`INSERT INTO packages (tenant_id, name, price, minutes, data_mb, rate_up, rate_down, devices_max, group_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [T(req), ...f.v]);
    flash(req, 'success', `Kifurushi "${f.v[0]}" kimeongezwa.`);
    res.redirect('/app/packages');
  } catch (e) { next(e); }
});
router.post('/packages/:id/toggle', owner, async (req, res, next) => {
  try {
    await pool.query('UPDATE packages SET active=NOT active WHERE id=$1 AND tenant_id=$2', [int(req.params.id), T(req)]);
    res.redirect('/app/packages');
  } catch (e) { next(e); }
});

// ---------- Vocha
router.get('/vouchers', async (req, res, next) => {
  try {
    const st = ['unused', 'active', 'expired', 'void'].includes(req.query.status) ? req.query.status : null;
    const q = String(req.query.q || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 20);
    const rows = (await pool.query(`SELECT v.*, p.name pkg, d.name device FROM vouchers v JOIN packages p ON p.id=v.package_id
      LEFT JOIN devices d ON d.id=v.device_id WHERE v.tenant_id=$1 AND ($2::text IS NULL OR v.status=$2) AND ($3 = '' OR v.code LIKE $3 || '%')
      ORDER BY v.created_at DESC, v.id DESC LIMIT 300`, [T(req), st, q])).rows;
    const packages = (await pool.query('SELECT id, name, price FROM packages WHERE tenant_id=$1 AND active ORDER BY sort, price', [T(req)])).rows;
    const batches = (await pool.query(`SELECT v.batch, min(v.created_at) at, count(*)::int n, min(p.name) pkg FROM vouchers v JOIN packages p ON p.id=v.package_id
      WHERE v.tenant_id=$1 AND batch IS NOT NULL GROUP BY v.batch ORDER BY min(v.created_at) DESC LIMIT 10`, [T(req)])).rows;
    res.render('app/vouchers', { title: 'Vocha', rows, packages, batches, st, q });
  } catch (e) { next(e); }
});
router.post('/vouchers', async (req, res, next) => {
  try {
    const n = Math.min(500, Math.max(1, int(req.body.count, 1)));
    const pkg = int(req.body.package_id);
    const { rows: [p] } = await pool.query('SELECT id FROM packages WHERE id=$1 AND tenant_id=$2 AND active', [pkg, T(req)]);
    if (!p) { flash(req, 'error', 'Chagua kifurushi.'); return res.redirect('/app/vouchers'); }
    const batch = randomCode(8);
    for (let i = 0; i < n; i++) await vouchers.create(pool, T(req), pkg, { userId: req.session.user.id, batch });
    flash(req, 'success', `Vocha ${n} zimetengenezwa.`);
    res.redirect('/app/vouchers/print?batch=' + batch);
  } catch (e) { next(e); }
});
router.get('/vouchers/print', async (req, res, next) => {
  try {
    const batch = String(req.query.batch || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
    const rows = (await pool.query(`SELECT v.code, p.name pkg, p.price, p.minutes FROM vouchers v JOIN packages p ON p.id=v.package_id
      WHERE v.tenant_id=$1 AND v.batch=$2 ORDER BY v.id`, [T(req), batch])).rows;
    res.render('app/print', { title: 'Chapisha vocha', rows, batch });
  } catch (e) { next(e); }
});
router.post('/vouchers/:id/void', owner, async (req, res, next) => {
  try {
    // Vocha inayotumika pia inafutwa: haiingii tena. Mauzo yake yanabaki kwenye takwimu (activated_at haibadiliki).
    const r = await pool.query(`UPDATE vouchers v SET status='void' FROM vouchers o WHERE v.id=o.id AND v.id=$1 AND v.tenant_id=$2
      AND v.status IN ('unused','active') RETURNING v.code, o.status AS was, v.macs, v.device_id`, [int(req.params.id), T(req)]);
    const x = r.rows[0];
    // EAP kwenye Omada controller ya Myunani: mteja aliye hewani anatolewa sasa hivi
    let kicked = false;
    if (x && x.was === 'active' && x.device_id && (x.macs || []).length && omada.enabled()) {
      const { rows: [dv] } = await pool.query('SELECT options FROM devices WHERE id=$1 AND tenant_id=$2', [x.device_id, T(req)]);
      const site = dv && (dv.options || {}).omadaSite;
      if (site) kicked = await omada.unauth(site, x.macs).then(() => true, (e) => { console.error('Omada unauth', e.message); return false; });
    }
    flash(req, x ? 'success' : 'error', !x ? 'Vocha hii haipo au imekwisha isha muda wake.'
      : x.was === 'active' && kicked ? `Vocha ${x.code} imefutwa na mteja ametolewa hewani.`
      : x.was === 'active' ? `Vocha ${x.code} imefutwa. Haitaingia tena. Kama mteja yuko hewani sasa, mtoe kwenye kifaa (Omada: Clients → Unauthorize; MikroTik: IP → Hotspot → Active → Remove), la sivyo ataendelea mpaka muda wa vocha uishe.`
      : `Vocha ${x.code} imefutwa.`);
    res.redirect('/app/vouchers?status=' + (x && x.was === 'active' ? 'active' : 'unused'));
  } catch (e) { next(e); }
});

// ---------- Malipo
// ---------- Takwimu: mapato na wateja (siku 30, kwa kifurushi, kwa kifaa)
router.get('/reports', owner, async (req, res, next) => {
  try {
    const a = await analytics.overview(T(req));
    res.render('app/reports', { title: 'Takwimu', a, charts, change: analytics.change });
  } catch (e) { next(e); }
});

// ---------- Ujumbe wa wateja kutoka kwenye portal (mmiliki na wauzaji wote wanaona, ili yeyote amsaidie mteja)
router.get('/messages', async (req, res, next) => {
  try {
    const all = req.query.all === '1';
    const { rows } = await pool.query(`SELECT m.*, d.name device, u.name done_name FROM portal_messages m LEFT JOIN devices d ON d.id=m.device_id
      LEFT JOIN users u ON u.id=m.done_by WHERE m.tenant_id=$1 ${all ? '' : "AND (m.status='new' OR m.done_at > now() - interval '24 hours')"}
      ORDER BY (m.status='new') DESC, m.created_at DESC LIMIT 200`, [T(req)]);
    res.render('app/messages', { title: 'Ujumbe wa wateja', rows, all });
  } catch (e) { next(e); }
});
router.post('/messages/:id/done', async (req, res, next) => {
  try {
    const r = await pool.query("UPDATE portal_messages SET status='done', done_by=$3, done_at=now() WHERE id=$1 AND tenant_id=$2 AND status='new'",
      [int(req.params.id), T(req), req.session.user.id]);
    flash(req, r.rowCount ? 'success' : 'warn', r.rowCount ? 'Imewekwa kuwa imeshughulikiwa.' : 'Ujumbe huu ulishashughulikiwa.');
    res.redirect('/app/messages');
  } catch (e) { next(e); }
});

router.get('/payments', owner, async (req, res, next) => {
  try {
    const st = ['pending', 'failed', 'paid'].includes(req.query.status) ? req.query.status : null;
    const rows = (await pool.query(`SELECT p.*, k.name pkg, v.code, u.name manual_name FROM payments p JOIN packages k ON k.id=p.package_id
      LEFT JOIN vouchers v ON v.id=p.voucher_id LEFT JOIN users u ON u.id=p.manual_by
      WHERE p.tenant_id=$1 AND ($2::text IS NULL OR p.status=$2) ORDER BY p.id DESC LIMIT 300`, [T(req), st])).rows;
    const { rows: [c] } = await pool.query(`SELECT count(*) FILTER (WHERE status='pending')::int pending,
      count(*) FILTER (WHERE status='failed' AND created_at > now() - interval '7 days')::int failed FROM payments WHERE tenant_id=$1`, [T(req)]);
    res.render('app/payments', { title: 'Malipo ya simu', rows, st, c });
  } catch (e) { next(e); }
});
// Thibitisha/kataa kwa mkono: mmiliki ameona (au hajaona) pesa kwenye akaunti yake ya AzamPay/Selcom
router.post('/payments/:id/:action', owner, async (req, res, next) => {
  if (!['approve', 'reject'].includes(req.params.action)) return next();
  const back = `/app/payments${['pending', 'failed'].includes(req.body.st) ? '?status=' + req.body.st : ''}`;
  try {
    const approve = req.params.action === 'approve';
    const r = await pay.manual({ tenantId: T(req), paymentId: int(req.params.id), userId: req.session.user.id, approve, note: req.body.note });
    flash(req, 'success', approve
      ? `Malipo ${r.payment.reference} yamethibitishwa. Vocha ya mteja: ${r.voucher.code}. Mtumie kwa SMS/WhatsApp (${nicePhone(r.payment.phone)}).`
      : `Malipo ${r.payment.reference} yamekataliwa.`);
    res.redirect(back);
  } catch (e) {
    if (e instanceof pay.PayError) { flash(req, 'error', e.message); return res.redirect(back); }
    next(e);
  }
});

// ---------- Wauzaji (staff)
router.get('/staff', owner, async (req, res, next) => {
  try {
    const rows = (await pool.query('SELECT id, name, email, phone, role, active, last_login FROM users WHERE tenant_id=$1 ORDER BY role, name', [T(req)])).rows;
    res.render('app/staff', { title: 'Wauzaji', rows });
  } catch (e) { next(e); }
});
router.post('/staff', owner, async (req, res, next) => {
  try {
    const name = String(req.body.name || '').trim().slice(0, 60), em = toEmail(req.body.email), pw = String(req.body.password || '');
    if (name.length < 2 || !em || pw.length < 8) { flash(req, 'error', 'Jaza jina, barua pepe sahihi na nenosiri la herufi 8 au zaidi.'); return res.redirect('/app/staff'); }
    const r = await pool.query(`INSERT INTO users (tenant_id, role, name, email, password_hash) VALUES ($1,'staff',$2,$3,$4) ON CONFLICT DO NOTHING`,
      [T(req), name, em, await bcrypt.hash(pw, 11)]);
    flash(req, r.rowCount ? 'success' : 'error', r.rowCount ? `${name} ameongezwa. Anaingia kwa ${em} na nenosiri ulilompa.` : 'Barua pepe hii tayari ina akaunti.');
    res.redirect('/app/staff');
  } catch (e) { next(e); }
});
router.post('/staff/:id/toggle', owner, async (req, res, next) => {
  try {
    await pool.query("UPDATE users SET active=NOT active WHERE id=$1 AND tenant_id=$2 AND role='staff'", [int(req.params.id), T(req)]);
    res.redirect('/app/staff');
  } catch (e) { next(e); }
});

// ---------- Ukurasa wa WiFi (captive portal): muonekano unaobadilishwa na mmiliki, na onyesho la moja kwa moja
const portalForm = (b) => ({ ui: portalcfg.normalize(b, true), color: portalcfg.color(b.portal_color), title: portalcfg.txt(b.portal_title, 60) || null });
router.get('/portal', owner, async (req, res, next) => {
  try {
    const t = res.locals.tenant;
    const { rows: devs } = await pool.query('SELECT code, name FROM devices WHERE tenant_id=$1 ORDER BY id', [t.id]);
    res.render('app/portal', { title: 'Ukurasa wa WiFi', ui: portalcfg.normalize(t.portal), devs, MAX_LOGO: portalcfg.MAX_LOGO,
      logo: t.portal_logo_at && devs[0] ? `/p/${devs[0].code}/logo?v=${new Date(t.portal_logo_at).getTime().toString(36)}` : null });
  } catch (e) { next(e); }
});
router.post('/portal', owner, async (req, res, next) => {
  try {
    const t = res.locals.tenant, b = req.body;
    const f = portalForm(b);
    let logo = null;
    if (b.logo_data) {
      try { logo = portalcfg.logoFromDataUrl(b.logo_data); } catch (e) { flash(req, 'error', e.message); return res.redirect('/app/portal'); }
    }
    await pool.query('UPDATE tenants SET portal=$2, portal_title=$3, portal_color=$4 WHERE id=$1', [t.id, f.ui, f.title, f.color]);
    if (logo) await pool.query('UPDATE tenants SET portal_logo=$2, portal_logo_type=$3, portal_logo_at=now() WHERE id=$1', [t.id, logo.buf, logo.type]);
    else if (b.logo_remove === '1') await pool.query('UPDATE tenants SET portal_logo=NULL, portal_logo_type=NULL, portal_logo_at=NULL WHERE id=$1', [t.id]);
    flash(req, 'success', 'Ukurasa wa WiFi umehifadhiwa. Wateja wanauona sasa hivi.');
    res.redirect('/app/portal');
  } catch (e) { next(e); }
});
// Onyesho: ukurasa halisi wa portal kwa mipangilio iliyo kwenye fomu (bado haijahifadhiwa), ndani ya iframe ya ukurasa huu tu
router.get('/portal/preview', owner, async (req, res, next) => {
  try {
    const t = res.locals.tenant;
    const portal = require('./portal');
    const { rows: [dv] } = await pool.query('SELECT code FROM devices WHERE tenant_id=$1 AND ($2::text IS NULL OR code=$2) ORDER BY id LIMIT 1', [t.id, req.query.device || null]);
    let d = dv && await portal.loadDevice(dv.code);
    if (!d) d = { id: 0, code: 'MC-DEMO00', name: 'Kifaa chako', location: null, tenant_id: t.id, tenant_name: t.name, support_phone: t.support_phone,
      portal_title: t.portal_title, portal_color: t.portal_color, portal: t.portal, portal_logo_at: null, tenant: { status: t.status, pay_provider: t.pay_provider, pay_config: t.pay_config } };
    const cfg = req.query.live === '1' ? portalForm(req.query) : null;
    const vm = await portal.viewModel(d, { preview: true }, cfg);
    if (!dv && t.portal_logo_at) vm.logo = null;
    if (req.query.nologo === '1') vm.logo = null;
    res.set({ 'Content-Security-Policy': portal.PORTAL_CSP().replace("frame-ancestors 'none'", "frame-ancestors 'self'"), 'X-Frame-Options': 'SAMEORIGIN' })
      .render('portal/index', vm);
  } catch (e) { next(e); }
});

// ---------- Mipangilio (jina, portal, malipo)
router.get('/settings', owner, (req, res) => {
  const t = res.locals.tenant;
  const cfg = secret.open(t.pay_config);
  const masked = Object.fromEntries(Object.entries(cfg).map(([k, v]) => [k, k === 'live' ? v : v ? '••••' + String(v).slice(-4) : '']));
  res.render('app/settings', { title: 'Mipangilio', cfg: masked, providers: pay.providers, isProd: pay.isProd,
    callback: (p) => `${base(req)}/cb/${t.id}/${p}?key=${t.callback_key}` });
});
router.post('/settings', owner, async (req, res, next) => {
  try {
    const b = req.body, t = res.locals.tenant;
    const name = String(b.name || '').trim().slice(0, 80);
    if (name.length < 2) { flash(req, 'error', 'Andika jina la biashara.'); return res.redirect('/app/settings'); }
    let provider = ['none', 'azampay', 'selcom', 'mock'].includes(b.pay_provider) ? b.pay_provider : 'none';
    if (provider === 'mock' && pay.isProd) provider = 'none';
    // funguo mpya zinachukua nafasi ya za zamani; kisanduku kikiachwa wazi, ya zamani inabaki
    const old = secret.open(t.pay_config), cfg = provider === t.pay_provider ? { ...old } : {};
    for (const [k] of (pay.providers[provider] || { fields: [] }).fields) { const v = String(b['pay_' + k] || '').trim(); if (v) cfg[k] = v.slice(0, 300); }
    if (provider === 'azampay') cfg.live = b.pay_live === '1';
    await pool.query(`UPDATE tenants SET name=$2, support_phone=$3, pay_provider=$4, pay_config=$5 WHERE id=$1`,
      [t.id, name, phone255(b.support_phone) || null, provider, secret.seal(cfg)]);
    req.session.user.tenant_name = name;
    flash(req, 'success', 'Mipangilio imehifadhiwa.');
    res.redirect('/app/settings');
  } catch (e) { next(e); }
});
router.post('/settings/rotate-key', owner, async (req, res, next) => {
  try {
    await pool.query('UPDATE tenants SET callback_key=$2 WHERE id=$1', [T(req), crypto.randomBytes(24).toString('hex')]);
    flash(req, 'success', 'Ufunguo wa callback umebadilishwa. Sasisha URL ya callback kwa mtoa huduma wako wa malipo.');
    res.redirect('/app/settings');
  } catch (e) { next(e); }
});

// ---------- Ada ya Myunani (kamisheni)
router.get('/billing', owner, async (req, res, next) => {
  try {
    const month = (await invoices.sales(await invoices.thisMonth(), T(req)))[0];
    const rows = (await pool.query('SELECT * FROM invoices WHERE tenant_id=$1 ORDER BY month DESC LIMIT 24', [T(req)])).rows;
    res.render('app/billing', { title: 'Ada ya Myunani', month, rows, payInfo: process.env.MYUNANI_PAY_INFO || '' });
  } catch (e) { next(e); }
});

module.exports = router;
