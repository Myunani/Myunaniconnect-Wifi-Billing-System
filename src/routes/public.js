// Ukurasa wa mbele, kujisajili kwa mpangaji mpya, kuingia na kutoka
const express = require('express');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { rateLimit } = require('express-rate-limit');
const { pool } = require('../db');
const { flash } = require('../web');
const { phone255 } = require('../util');

const router = express.Router();
const slow = rateLimit({ windowMs: 15 * 60e3, limit: 20, standardHeaders: true, legacyHeaders: false,
  handler: (req, res) => res.status(429).render('error', { title: 'Subiri kidogo', message: 'Majaribio mengi mno. Jaribu tena baada ya dakika 15.' }) });
const home = (u) => (u.role === 'admin' ? '/admin' : '/app');
const safeNext = (n) => (/^\/(app|admin)(\/|$)/.test(String(n || '')) ? String(n) : null);

router.get('/', (req, res) => {
  if (req.session.user) return res.redirect(home(req.session.user));
  res.render('public/landing', { title: 'WiFi Billing ya kukodisha' });
});

router.get('/login', (req, res) => {
  if (req.session.user) return res.redirect(home(req.session.user));
  res.render('public/login', { title: 'Ingia', next: safeNext(req.query.next) || '', phone: '' });
});

router.post('/login', slow, async (req, res, next) => {
  try {
    const phone = phone255(req.body.phone);
    const { rows: [u] } = phone ? await pool.query(`SELECT u.*, t.status tenant_status, t.name tenant_name FROM users u
      LEFT JOIN tenants t ON t.id=u.tenant_id WHERE u.phone=$1`, [phone]) : { rows: [] };
    const ok = u && u.active && await bcrypt.compare(String(req.body.password || ''), u.password_hash);
    if (!ok) {
      await bcrypt.hash('x', 4); // muda sawa hata namba isipokuwepo
      return res.status(401).render('public/login', { title: 'Ingia', next: safeNext(req.body.next) || '', phone: req.body.phone || '', error: 'Namba ya simu au nenosiri si sahihi.' });
    }
    req.session.regenerate((err) => {
      if (err) return next(err);
      req.session.user = { id: u.id, role: u.role, name: u.name, tenant_id: u.tenant_id, tenant_name: u.tenant_name };
      pool.query('UPDATE users SET last_login=now() WHERE id=$1', [u.id]).catch(() => {});
      res.redirect(safeNext(req.body.next) || home(u));
    });
  } catch (e) { next(e); }
});

router.post('/logout', (req, res) => req.session.destroy(() => res.redirect('/login')));

router.get('/signup', (req, res) => res.render('public/signup', { title: 'Jisajili', b: {} }));

router.post('/signup', slow, async (req, res, next) => {
  const b = req.body || {};
  const fail = (error) => res.status(400).render('public/signup', { title: 'Jisajili', b, error });
  const business = String(b.business || '').trim().slice(0, 80), name = String(b.name || '').trim().slice(0, 80);
  const phone = phone255(b.phone), pw = String(b.password || '');
  if (business.length < 2) return fail('Andika jina la biashara yako ya WiFi.');
  if (name.length < 2) return fail('Andika jina lako.');
  if (!phone) return fail('Namba ya simu si sahihi (mf. 0712 345 678).');
  if (pw.length < 8) return fail('Nenosiri liwe na herufi 8 au zaidi.');
  if (pw !== String(b.password2 || '')) return fail('Manenosiri hayafanani.');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const exists = await client.query('SELECT 1 FROM users WHERE phone=$1', [phone]);
    if (exists.rowCount) { await client.query('ROLLBACK'); return fail('Namba hii tayari ina akaunti. Ingia.'); }
    const pct = Number(process.env.DEFAULT_COMMISSION_PCT || 10);
    const { rows: [t] } = await client.query(`INSERT INTO tenants (name, phone, region, commission_pct, support_phone, callback_key)
      VALUES ($1,$2,$3,$4,$2,$5) RETURNING id`, [business, phone, String(b.region || '').trim().slice(0, 60) || null, pct, crypto.randomBytes(24).toString('hex')]);
    const { rows: [u] } = await client.query(`INSERT INTO users (tenant_id, role, name, phone, password_hash, last_login) VALUES ($1,'owner',$2,$3,$4,now()) RETURNING id`,
      [t.id, name, phone, await bcrypt.hash(pw, 11)]);
    await client.query('COMMIT');
    // anaingia moja kwa moja
    req.session.regenerate((err) => {
      if (err) return next(err);
      req.session.user = { id: u.id, role: 'owner', name, tenant_id: t.id, tenant_name: business };
      flash(req, 'success', 'Karibu! Akaunti imeundwa. Anza kwa kuongeza kifaa chako na vifurushi.');
      res.redirect('/app');
    });
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    next(e);
  } finally { client.release(); }
});

module.exports = router;
