// Ukurasa wa mbele, kujisajili kwa mpangaji mpya, kuingia na kutoka
const express = require('express');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { rateLimit } = require('express-rate-limit');
const { pool } = require('../db');
const { flash, need } = require('../web');
const { phone255, email: toEmail } = require('../util');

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
  res.render('public/login', { title: 'Ingia', next: safeNext(req.query.next) || '', email: '' });
});

router.post('/login', slow, async (req, res, next) => {
  try {
    const em = toEmail(req.body.email);
    const { rows: [u] } = em ? await pool.query(`SELECT u.*, t.status tenant_status, t.name tenant_name FROM users u
      LEFT JOIN tenants t ON t.id=u.tenant_id WHERE u.email=$1`, [em]) : { rows: [] };
    const ok = u && u.active && await bcrypt.compare(String(req.body.password || ''), u.password_hash);
    if (!ok) {
      await bcrypt.hash('x', 4); // muda sawa hata barua pepe isipokuwepo
      return res.status(401).render('public/login', { title: 'Ingia', next: safeNext(req.body.next) || '', email: String(req.body.email || '').slice(0, 120),
        error: 'Barua pepe au nenosiri si sahihi.' });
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
  const em = toEmail(b.email), phone = phone255(b.phone), pw = String(b.password || '');
  if (business.length < 2) return fail('Andika jina la biashara yako ya WiFi.');
  if (name.length < 2) return fail('Andika jina lako.');
  if (!em) return fail('Barua pepe si sahihi (mf. jina@gmail.com).');
  if (!phone) return fail('Namba ya simu si sahihi (mf. 0712 345 678).');
  if (pw.length < 8) return fail('Nenosiri liwe na herufi 8 au zaidi.');
  if (pw !== String(b.password2 || '')) return fail('Manenosiri hayafanani.');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const exists = await client.query('SELECT 1 FROM users WHERE email=$1', [em]);
    if (exists.rowCount) { await client.query('ROLLBACK'); return fail('Barua pepe hii tayari ina akaunti. Ingia.'); }
    const pct = Number(process.env.DEFAULT_COMMISSION_PCT || 10);
    const { rows: [t] } = await client.query(`INSERT INTO tenants (name, phone, email, region, commission_pct, support_phone, callback_key)
      VALUES ($1,$2,$3,$4,$5,$2,$6) RETURNING id`, [business, phone, em, String(b.region || '').trim().slice(0, 60) || null, pct, crypto.randomBytes(24).toString('hex')]);
    const { rows: [u] } = await client.query(`INSERT INTO users (tenant_id, role, name, email, phone, password_hash, last_login) VALUES ($1,'owner',$2,$3,$4,$5,now()) RETURNING id`,
      [t.id, name, em, phone, await bcrypt.hash(pw, 11)]);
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
    if (e.code === '23505') return fail('Barua pepe au namba hii tayari ina akaunti. Ingia.');
    next(e);
  } finally { client.release(); }
});

// Akaunti yangu: kubadilisha nenosiri (kila aliyeingia)
const anyUser = need('admin', 'owner', 'staff');
router.get('/account', anyUser, async (req, res, next) => {
  try {
    const { rows: [u] } = await pool.query('SELECT name, email, phone, role FROM users WHERE id=$1', [req.session.user.id]);
    res.render('public/account', { title: 'Akaunti yangu', me: u });
  } catch (e) { next(e); }
});
router.post('/account/password', anyUser, slow, async (req, res, next) => {
  try {
    const { rows: [u] } = await pool.query('SELECT password_hash FROM users WHERE id=$1', [req.session.user.id]);
    const pw = String(req.body.new_password || '');
    if (!u || !await bcrypt.compare(String(req.body.current_password || ''), u.password_hash)) flash(req, 'error', 'Nenosiri la sasa si sahihi.');
    else if (pw.length < 8) flash(req, 'error', 'Nenosiri jipya liwe na herufi 8 au zaidi.');
    else if (pw !== String(req.body.new_password2 || '')) flash(req, 'error', 'Manenosiri mapya hayafanani.');
    else {
      await pool.query('UPDATE users SET password_hash=$2 WHERE id=$1', [req.session.user.id, await bcrypt.hash(pw, 11)]);
      // vikao vingine vya mtumiaji huyu (vifaa vingine) vinatolewa nje
      await pool.query("DELETE FROM session WHERE (sess->'user'->>'id')::int = $1 AND sid <> $2", [req.session.user.id, req.sessionID]);
      flash(req, 'success', 'Nenosiri limebadilishwa.');
    }
    res.redirect('/account');
  } catch (e) { next(e); }
});

module.exports = router;
