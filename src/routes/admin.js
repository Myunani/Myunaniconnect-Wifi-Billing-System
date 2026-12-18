// Admin wa Myunani Connect: wapangaji (kuidhinisha, kusimamisha, asilimia), ankara za kamisheni, uchunguzi wa vifaa
const express = require('express');
const { pool } = require('../db');
const { need, flash } = require('../web');
const invoices = require('../invoices');
const devices = require('../devices');
const ops = require('../ops');
const bcrypt = require('bcryptjs');
const { int, email: toEmail } = require('../util');

const router = express.Router();
router.use(need('admin'));

router.get('/', async (req, res, next) => {
  try {
    const month = await invoices.thisMonth();
    const sales = new Map((await invoices.sales(month)).map((r) => [r.tenant_id, r]));
    const rows = (await pool.query(`SELECT t.*,
        (SELECT count(*) FROM devices d WHERE d.tenant_id=t.id)::int devices,
        (SELECT count(*) FROM devices d WHERE d.tenant_id=t.id AND d.radius_seen_at > now()-interval '15 minutes')::int live,
        (SELECT COALESCE(sum(amount),0) FROM invoices i WHERE i.tenant_id=t.id AND i.status='due')::int due
      FROM tenants t ORDER BY (t.status='pending') DESC, t.created_at DESC`)).rows.map((t) => ({ ...t, m: sales.get(t.id) || { sales: 0, amount: 0, vouchers: 0 } }));
    const totals = rows.reduce((a, t) => ({ sales: a.sales + t.m.sales, fee: a.fee + t.m.amount, due: a.due + t.due }), { sales: 0, fee: 0, due: 0 });
    res.render('admin/tenants', { title: 'Wapangaji', rows, totals });
  } catch (e) { next(e); }
});

router.get('/tenants/:id', async (req, res, next) => {
  try {
    const id = int(req.params.id);
    const { rows: [t] } = await pool.query('SELECT * FROM tenants WHERE id=$1', [id]);
    if (!t) return res.redirect('/admin');
    const users = (await pool.query('SELECT id, name, email, phone, role, active, last_login FROM users WHERE tenant_id=$1 ORDER BY role, name', [id])).rows;
    const devs = (await pool.query('SELECT * FROM devices WHERE tenant_id=$1 ORDER BY id', [id])).rows;
    const inv = (await pool.query('SELECT * FROM invoices WHERE tenant_id=$1 ORDER BY month DESC LIMIT 24', [id])).rows;
    const month = (await invoices.sales(await invoices.thisMonth(), id))[0];
    res.render('admin/tenant', { title: t.name, t, users, devs, inv, month });
  } catch (e) { next(e); }
});

router.post('/tenants/:id', async (req, res, next) => {
  try {
    const id = int(req.params.id);
    const b = req.body;
    const status = ['pending', 'active', 'suspended'].includes(b.status) ? b.status : null;
    const mode = b.billing_mode === 'fixed' ? 'fixed' : 'percent';
    const pct = Number(b.commission_pct), fixed = Number(b.fixed_fee || 0);
    if (!status || !(pct >= 0 && pct <= 100) || !(Number.isInteger(fixed) && fixed >= 0 && fixed <= 10e6) || (mode === 'fixed' && !fixed)) {
      flash(req, 'error', mode === 'fixed' && !fixed ? 'Weka kiasi cha ada ya kila mwezi.' : 'Hali, asilimia au kiasi si sahihi.');
      return res.redirect('/admin/tenants/' + id);
    }
    await pool.query(`UPDATE tenants SET status=$2, billing_mode=$3, commission_pct=$4, fixed_fee=$5, note=$6,
      approved_at=CASE WHEN $2='active' THEN COALESCE(approved_at, now()) ELSE approved_at END WHERE id=$1`,
    [id, status, mode, pct, fixed, String(b.note || '').trim().slice(0, 500) || null]);
    await devices.reload();
    flash(req, 'success', 'Mpangaji amesasishwa.');
    res.redirect('/admin/tenants/' + id);
  } catch (e) { next(e); }
});

// Kumsaidia mtumiaji wa mpangaji: barua pepe mpya na/au nenosiri jipya la muda (mf. aliyesahau)
router.post('/users/:id', async (req, res, next) => {
  try {
    const { rows: [u] } = await pool.query("SELECT id, tenant_id FROM users WHERE id=$1 AND role <> 'admin'", [int(req.params.id)]);
    if (!u) return res.redirect('/admin');
    const back = '/admin/tenants/' + u.tenant_id;
    const raw = String(req.body.email || '').trim(), em = toEmail(raw), pw = String(req.body.password || '');
    if (raw && !em) { flash(req, 'error', 'Barua pepe si sahihi.'); return res.redirect(back); }
    if (pw && pw.length < 8) { flash(req, 'error', 'Nenosiri liwe na herufi 8 au zaidi.'); return res.redirect(back); }
    if (!em && !pw) return res.redirect(back);
    try {
      if (em) await pool.query('UPDATE users SET email=$2 WHERE id=$1', [u.id, em]);
    } catch (e) {
      if (e.code === '23505') { flash(req, 'error', 'Barua pepe hiyo tayari inatumiwa na akaunti nyingine.'); return res.redirect(back); }
      throw e;
    }
    if (pw) {
      await pool.query('UPDATE users SET password_hash=$2 WHERE id=$1', [u.id, await bcrypt.hash(pw, 11)]);
      await pool.query("DELETE FROM session WHERE (sess->'user'->>'id')::int = $1", [u.id]);
    }
    flash(req, 'success', pw ? 'Imesasishwa. Mpe nenosiri hilo jipya, kisha amwambie alibadilishe kwenye "Akaunti yangu".' : 'Barua pepe imesasishwa.');
    res.redirect(back);
  } catch (e) { next(e); }
});

// Uchunguzi: mipangilio ya ziada ya portal ya kifaa (Omada/Ruijie zenye majina tofauti ya vigezo)
router.post('/devices/:id/options', async (req, res, next) => {
  try {
    const id = int(req.params.id);
    const { rows: [d] } = await pool.query('SELECT tenant_id, options FROM devices WHERE id=$1', [id]);
    if (!d) return res.redirect('/admin');
    const keep = { scriptAt: d.options.scriptAt, routeros: d.options.routeros };
    const o = {};
    for (const k of ['loginUrl', 'loginHost', 'userField', 'passField', 'method']) {
      const v = String(req.body[k] || '').trim().slice(0, 300);
      if (v) o[k] = v;
    }
    if (req.body.passthrough === '0') o.passthrough = false;
    await pool.query('UPDATE devices SET options=$2 WHERE id=$1', [id, { ...keep, ...o }]);
    flash(req, 'success', 'Mipangilio ya kifaa imehifadhiwa.');
    res.redirect('/admin/tenants/' + d.tenant_id + '#d' + id);
  } catch (e) { next(e); }
});

router.get('/invoices', async (req, res, next) => {
  try {
    const st = ['due', 'paid', 'waived'].includes(req.query.status) ? req.query.status : 'due';
    const rows = (await pool.query(`SELECT i.*, t.name tenant, t.phone FROM invoices i JOIN tenants t ON t.id=i.tenant_id
      WHERE i.status=$1 ORDER BY i.month DESC, t.name LIMIT 500`, [st])).rows;
    res.render('admin/invoices', { title: 'Ankara', rows, st });
  } catch (e) { next(e); }
});
router.post('/invoices/close', async (req, res, next) => {
  try {
    await invoices.closeLastMonth();
    flash(req, 'success', 'Ankara za mwezi uliopita zimetengenezwa (zilizokuwepo hazijaguswa).');
    res.redirect('/admin/invoices');
  } catch (e) { next(e); }
});
router.post('/invoices/:id', async (req, res, next) => {
  try {
    const status = ['due', 'paid', 'waived'].includes(req.body.status) ? req.body.status : 'paid';
    await pool.query(`UPDATE invoices SET status=$2, paid_note=$3, paid_at=CASE WHEN $2='paid' THEN now() END WHERE id=$1`,
      [int(req.params.id), status, String(req.body.note || '').trim().slice(0, 200) || null]);
    flash(req, 'success', 'Ankara imesasishwa.');
    res.redirect(String(req.body.back || '').startsWith('/admin') ? req.body.back : '/admin/invoices');
  } catch (e) { next(e); }
});

// ---------- Seva: hali, backup, sasisha, washa upya (kupitia msaidizi wa root; hakuna shell)
// Wateja walio hewani na AP kwa wapangaji wote (inajisasisha kila sekunde 30)
router.get('/online', async (req, res, next) => {
  try {
    const F = "s.rate_at > now() - interval '11 minutes'";
    const { rows: [tot] } = await pool.query(`SELECT count(*)::int n, COALESCE(sum(rate_down) FILTER (WHERE ${F}),0)::bigint down,
        COALESCE(sum(rate_up) FILTER (WHERE ${F}),0)::bigint up, count(DISTINCT tenant_id)::int tenants
      FROM sessions s WHERE stopped_at IS NULL`);
    const { rows: [ap] } = await pool.query(`SELECT count(*) FILTER (WHERE last_seen > now() - interval '15 minutes')::int live, count(*)::int total FROM access_points`);
    const { rows: [dv] } = await pool.query(`SELECT count(*) FILTER (WHERE radius_seen_at > now() - interval '15 minutes')::int live, count(*)::int total FROM devices`);
    const byTenant = (await pool.query(`SELECT t.id, t.name, count(s.id)::int n,
        COALESCE(sum(s.rate_down) FILTER (WHERE ${F}),0)::bigint down, COALESCE(sum(s.rate_up) FILTER (WHERE ${F}),0)::bigint up,
        (SELECT count(*) FROM access_points a WHERE a.tenant_id=t.id AND a.last_seen > now() - interval '15 minutes')::int aps,
        (SELECT count(*) FROM devices d WHERE d.tenant_id=t.id AND d.radius_seen_at > now() - interval '15 minutes')::int devs
      FROM tenants t LEFT JOIN sessions s ON s.tenant_id=t.id AND s.stopped_at IS NULL
      GROUP BY t.id ORDER BY n DESC, t.name LIMIT 200`)).rows;
    const sessions = (await pool.query(`SELECT s.*, (${F}) fresh, t.name tenant, d.name device, a.name ap_name, p.name pkg FROM sessions s
      JOIN tenants t ON t.id=s.tenant_id LEFT JOIN devices d ON d.id=s.device_id
      LEFT JOIN access_points a ON a.device_id=s.device_id AND a.mac=s.ap_mac
      LEFT JOIN vouchers v ON v.id=s.voucher_id LEFT JOIN packages p ON p.id=v.package_id
      WHERE s.stopped_at IS NULL ORDER BY COALESCE(s.rate_down,0) DESC, s.started_at DESC LIMIT 300`)).rows;
    res.render('admin/online', { title: 'Hewani sasa', tot, ap, dv, byTenant, sessions });
  } catch (e) { next(e); }
});

router.get('/server', async (req, res, next) => {
  try {
    res.render('admin/server', { title: 'Seva', s: await ops.status({ checkLatest: req.query.check === '1' }), LABEL: ops.LABEL, errs: ops.recentErrors(15) });
  } catch (e) { next(e); }
});
router.post('/server/:op', (req, res) => {
  try {
    const r = ops.request(String(req.params.op));
    flash(req, 'success', `Ombi la "${r.label}" limetumwa. Onyesha upya ukurasa baada ya dakika moja kuona matokeo.`);
  } catch (e) {
    if (!(e instanceof ops.OpsError)) console.error('[seva]', e.message);
    flash(req, 'error', e instanceof ops.OpsError ? e.message : 'Ombi halikutumwa: ' + e.message);
  }
  res.redirect('/admin/server');
});

module.exports = router;
