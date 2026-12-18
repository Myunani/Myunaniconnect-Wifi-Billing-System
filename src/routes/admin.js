// Admin wa Myunani Connect: wapangaji (kuidhinisha, kusimamisha, asilimia), ankara za kamisheni, uchunguzi wa vifaa
const express = require('express');
const { pool } = require('../db');
const { need, flash } = require('../web');
const invoices = require('../invoices');
const devices = require('../devices');
const { int } = require('../util');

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
    const users = (await pool.query('SELECT id, name, phone, role, active, last_login FROM users WHERE tenant_id=$1 ORDER BY role, name', [id])).rows;
    const devs = (await pool.query('SELECT * FROM devices WHERE tenant_id=$1 ORDER BY id', [id])).rows;
    const inv = (await pool.query('SELECT * FROM invoices WHERE tenant_id=$1 ORDER BY month DESC LIMIT 24', [id])).rows;
    const month = (await invoices.sales(await invoices.thisMonth(), id))[0];
    res.render('admin/tenant', { title: t.name, t, users, devs, inv, month });
  } catch (e) { next(e); }
});

router.post('/tenants/:id', async (req, res, next) => {
  try {
    const id = int(req.params.id);
    const status = ['pending', 'active', 'suspended'].includes(req.body.status) ? req.body.status : null;
    const pct = Number(req.body.commission_pct);
    if (!status || !(pct >= 0 && pct <= 100)) { flash(req, 'error', 'Hali au asilimia si sahihi.'); return res.redirect('/admin/tenants/' + id); }
    await pool.query(`UPDATE tenants SET status=$2, commission_pct=$3, note=$4,
      approved_at=CASE WHEN $2='active' THEN COALESCE(approved_at, now()) ELSE approved_at END WHERE id=$1`,
    [id, status, pct, String(req.body.note || '').trim().slice(0, 500) || null]);
    await devices.reload();
    flash(req, 'success', 'Mpangaji amesasishwa.');
    res.redirect('/admin/tenants/' + id);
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

module.exports = router;
