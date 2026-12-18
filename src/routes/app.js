// Upande wa mpangaji (/app): kila swali lina tenant_id ya aliyeingia, hivyo hakuna anayeona data za mwingine.
const express = require('express');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { pool } = require('../db');
const { need, flash } = require('../web');
const devices = require('../devices');
const vouchers = require('../vouchers');
const pay = require('../pay');
const secret = require('../secret');
const invoices = require('../invoices');
const { int, phone255, nicePhone, randomCode, email: toEmail } = require('../util');

const router = express.Router();
router.use(need('owner', 'staff'));
const owner = need('owner');
const T = (req) => req.session.user.tenant_id;
const base = (req) => String(process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
const TZ = "'Africa/Dar_es_Salaam'";

router.use(async (req, res, next) => {
  try {
    const { rows: [t] } = await pool.query('SELECT * FROM tenants WHERE id=$1', [T(req)]);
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
    const sessions = (await pool.query(`SELECT s.*, (s.rate_at > now() - interval '11 minutes') fresh, d.name device, p.name pkg, p.rate_up pkg_up, p.rate_down pkg_down, v.expires_at
      FROM sessions s LEFT JOIN devices d ON d.id=s.device_id
      LEFT JOIN vouchers v ON v.id=s.voucher_id LEFT JOIN packages p ON p.id=v.package_id
      WHERE s.tenant_id=$1 AND s.stopped_at IS NULL ORDER BY COALESCE(s.rate_down, 0) DESC, s.started_at DESC LIMIT 100`, [t])).rows;
    res.render('app/dashboard', { title: 'Dashibodi', today, month, online, counts, sessions });
  } catch (e) { next(e); }
});

// ---------- Vifaa
router.get('/devices', owner, async (req, res, next) => {
  try {
    const rows = (await pool.query('SELECT * FROM devices WHERE tenant_id=$1 ORDER BY id', [T(req)])).rows;
    res.render('app/devices', { title: 'Vifaa', rows });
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
    res.render('app/device', { title: d.name, d, base: b, host: new URL(b).hostname, radiusIp: await radiusIp(req),
      command: `/tool fetch url="${b}/setup/${d.setup_token}.rsc" dst-path=myunani.rsc; :delay 2s; /import myunani.rsc` });
  } catch (e) { next(e); }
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
    await pool.query('UPDATE devices SET name=$3, location=$4 WHERE id=$1 AND tenant_id=$2', [int(req.params.id), T(req), name, String(req.body.location || '').trim().slice(0, 80) || null]);
    flash(req, 'success', 'Imehifadhiwa.');
    res.redirect(`/app/devices/${int(req.params.id)}`);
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
    const rows = (await pool.query('SELECT * FROM packages WHERE tenant_id=$1 ORDER BY active DESC, sort, price, id', [T(req)])).rows;
    res.render('app/packages', { title: 'Vifurushi', rows });
  } catch (e) { next(e); }
});
const UNITS = { min: 1, hour: 60, day: 1440, week: 10080, month: 43200 };
router.post('/packages', owner, async (req, res, next) => {
  try {
    const b = req.body;
    const name = String(b.name || '').trim().slice(0, 50), price = int(b.price), minutes = int(b.amount) * (UNITS[b.unit] || 0);
    const dataMb = b.data_gb ? Math.round(Number(b.data_gb) * 1024) : null;
    const rate = (s) => { s = String(s || '').trim().toUpperCase(); return /^\d+(\.\d+)?[KM]?$/.test(s) ? s : null; };
    const devicesMax = Math.min(10, Math.max(1, int(b.devices_max, 1)));
    let err = null;
    if (name.length < 2) err = 'Andika jina la kifurushi (mf. Saa 24).';
    else if (price < 50 || price > 10e6) err = 'Weka bei sahihi.';
    else if (minutes < 1 || minutes > 366 * 1440) err = 'Weka muda sahihi.';
    else if (dataMb !== null && !(dataMb > 0)) err = 'Kikomo cha data si sahihi.';
    if (err) { flash(req, 'error', err); return res.redirect('/app/packages'); }
    await pool.query(`INSERT INTO packages (tenant_id, name, price, minutes, data_mb, rate_up, rate_down, devices_max) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [T(req), name, price, minutes, dataMb, rate(b.rate_up), rate(b.rate_down), devicesMax]);
    flash(req, 'success', `Kifurushi "${name}" kimeongezwa.`);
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
    const r = await pool.query("UPDATE vouchers SET status='void' WHERE id=$1 AND tenant_id=$2 AND status='unused' RETURNING code", [int(req.params.id), T(req)]);
    flash(req, r.rowCount ? 'success' : 'error', r.rowCount ? `Vocha ${r.rows[0].code} imefutwa.` : 'Vocha iliyokwisha tumika haifutwi.');
    res.redirect('/app/vouchers?status=unused');
  } catch (e) { next(e); }
});

// ---------- Malipo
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
    const color = /^#[0-9a-f]{6}$/i.test(b.portal_color || '') ? b.portal_color : null;
    let provider = ['none', 'azampay', 'selcom', 'mock'].includes(b.pay_provider) ? b.pay_provider : 'none';
    if (provider === 'mock' && pay.isProd) provider = 'none';
    // funguo mpya zinachukua nafasi ya za zamani; kisanduku kikiachwa wazi, ya zamani inabaki
    const old = secret.open(t.pay_config), cfg = provider === t.pay_provider ? { ...old } : {};
    for (const [k] of (pay.providers[provider] || { fields: [] }).fields) { const v = String(b['pay_' + k] || '').trim(); if (v) cfg[k] = v.slice(0, 300); }
    if (provider === 'azampay') cfg.live = b.pay_live === '1';
    await pool.query(`UPDATE tenants SET name=$2, support_phone=$3, portal_title=$4, portal_color=$5, pay_provider=$6, pay_config=$7 WHERE id=$1`,
      [t.id, name, phone255(b.support_phone) || null, String(b.portal_title || '').trim().slice(0, 60) || null, color, provider, secret.seal(cfg)]);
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
