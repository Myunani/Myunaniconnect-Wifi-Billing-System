// Kurasa za umma bila session:
//  /p/<code>             portal ya mteja wa WiFi (kifaa kinamleta hapa): chagua kifurushi -> lipa kwa simu, au weka vocha
//  /setup/<token>/...     script na login.html za kuweka MikroTik kwa mstari mmoja
//  /cb/<tenant>/<prov>    webhook za malipo za mpangaji
const express = require('express');
const dns = require('dns').promises;
const { rateLimit, ipKeyGenerator } = require('express-rate-limit');
const { pool } = require('../db');
const vendorsMod = require('../vendors');
const vouchers = require('../vouchers');
const pay = require('../pay');
const devices = require('../devices');
const secret = require('../secret');
const portalcfg = require('../portalcfg');
const omada = require('../omada');
const { duration, phone255, normCode, normMac } = require('../util');

const router = express.Router();
const { vendors } = vendorsMod;
// wateja wa kituo kimoja wanaonekana kwa IP moja ya router (NAT): vikomo ni vikubwa kiasi
const limit = (n, json) => rateLimit({ windowMs: 10 * 60e3, limit: n, standardHeaders: true, legacyHeaders: false,
  handler: (req, res) => (json ? res.status(429).json({ ok: false, error: 'Maombi mengi mno. Subiri dakika chache.' }) : res.status(429).send('Maombi mengi mno. Subiri dakika chache.')) });
const sameOrigin = (req, res, next) => {
  const s = req.get('sec-fetch-site');
  if (s && s !== 'same-origin' && s !== 'none') return res.status(403).json({ ok: false, error: 'Ombi batili' });
  next();
};
const base = (req) => String(process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
const enc = (o) => Buffer.from(JSON.stringify(o || {})).toString('base64url');
const dec = (s) => { try { const o = JSON.parse(Buffer.from(String(s || '').slice(0, 6000), 'base64url').toString()); return o && typeof o === 'object' && !Array.isArray(o) ? o : {}; } catch (e) { return {}; } };

const PORTAL_CSP = (formOrigin) => `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; form-action 'self'${formOrigin ? ' ' + formOrigin : ''}; frame-ancestors 'none'; base-uri 'self'; object-src 'none'`;
function render(res, view, data, formOrigin) {
  res.set({ 'Content-Security-Policy': PORTAL_CSP(formOrigin), 'Cache-Control': 'no-store' }).render(view, data);
}

async function loadDevice(code) {
  if (!/^MC-[A-Z0-9]{6}$/i.test(String(code || ''))) return null;
  const { rows: [d] } = await pool.query(`SELECT d.*, t.name tenant_name, t.status tenant_status, t.support_phone, t.portal_title, t.portal_color,
      t.pay_provider, t.pay_config, t.callback_key, t.portal, t.portal_logo_at FROM devices d JOIN tenants t ON t.id=d.tenant_id WHERE d.code=$1`, [String(code).toUpperCase()]);
  if (!d) return null;
  d.tenant = { id: d.tenant_id, name: d.tenant_name, status: d.tenant_status, support_phone: d.support_phone, pay_provider: d.pay_provider,
    pay_config: d.pay_config, callback_key: d.callback_key };
  return d;
}

// Omada: apMac/ssidName; Ruijie/Reyee: ap_mac/apmac/ssid (majina yanatofautiana kwa toleo)
function apFromQuery(q) {
  const get = (...ks) => { for (const k of Object.keys(q)) if (ks.includes(k.toLowerCase())) return String(q[k]).slice(0, 80); return null; };
  const ap = devices.parseCalled(get('apmac', 'ap_mac', 'apmacaddr', 'ap'));
  if (ap) { ap.ssid = get('ssidname', 'ssid', 'ssid_name') || ap.ssid; ap.name = get('apname', 'ap_name'); }
  return ap;
}

const seenPortal = new Map();
function markPortal(d, query) {
  const now = Date.now();
  if (now - (seenPortal.get(d.id) || 0) < 60e3) return;
  seenPortal.set(d.id, now);
  // vigezo vya kifaa (kwa uchunguzi wa Admin): bila thamani ndefu
  const q = Object.fromEntries(Object.entries(query).slice(0, 30).map(([k, v]) => [String(k).slice(0, 40), String(v).slice(0, 120)]));
  pool.query('UPDATE devices SET portal_seen_at=now(), last_portal_query=$2 WHERE id=$1', [d.id, q]).catch(() => {});
}

const ERR = { 'invalid username or password': 'Vocha si sahihi', 'user ': 'Vocha si sahihi', 'radius server is not responding': 'Mfumo haujajibu, jaribu tena.' };
const niceError = (e) => { if (!e) return ''; const s = String(e).slice(0, 200); const k = Object.keys(ERR).find((x) => s.toLowerCase().startsWith(x)); return k ? ERR[k] : s; };

async function packagesOf(tenantId) {
  return (await pool.query('SELECT id, name, price, minutes, data_mb, devices_max FROM packages WHERE tenant_id=$1 AND active ORDER BY sort, price, id', [tenantId])).rows;
}

// Data ya ukurasa wa portal: inatumika na portal halisi na onyesho la moja kwa moja la mmiliki (cfg = mipangilio isiyohifadhiwa bado)
async function viewModel(d, extra, cfg) {
  const p = pay.active(d.tenant);
  const ui = cfg ? cfg.ui : portalcfg.normalize(d.portal);
  const color = (cfg && cfg.color) || portalcfg.color(d.portal_color) || '#E8620F';
  const title = (cfg ? cfg.title : d.portal_title) || d.tenant_name;
  return { d, packages: await packagesOf(d.tenant_id), duration, canPay: !!p, mock: p === pay.providers.mock,
    off: d.tenant.status !== 'active', title, color, ui, preview: false,
    logo: d.portal_logo_at ? `/p/${d.code}/logo?v=${new Date(d.portal_logo_at).getTime().toString(36)}` : null,
    ctx: '', help: { sent: false, err: '', voucher: '' }, error: '', ...extra };
}

// Nembo ya mpangaji (picha iliyokaguliwa wakati wa kupakiwa); nosniff inatoka kwa helmet
router.get('/p/:code/logo', limit(2000), async (req, res, next) => {
  try {
    if (!/^MC-[A-Z0-9]{6}$/i.test(req.params.code)) return res.status(404).end();
    const { rows: [t] } = await pool.query('SELECT t.portal_logo, t.portal_logo_type FROM devices d JOIN tenants t ON t.id=d.tenant_id WHERE d.code=$1', [req.params.code.toUpperCase()]);
    if (!t || !t.portal_logo || !portalcfg.sniff(t.portal_logo)) return res.status(404).end();
    res.set({ 'Content-Type': portalcfg.sniff(t.portal_logo), 'Cache-Control': req.query.v ? 'public, max-age=31536000, immutable' : 'no-cache',
      'Content-Security-Policy': "default-src 'none'", 'Cross-Origin-Resource-Policy': 'same-origin' }).send(t.portal_logo);
  } catch (e) { next(e); }
});

router.get('/p/:code', limit(600), async (req, res, next) => {
  try {
    const d = await loadDevice(req.params.code);
    if (!d) return res.status(404).render('error', { title: 'Haipatikani', message: 'WiFi hii haijasajiliwa.' });
    markPortal(d, req.query);
    devices.markAp(d, apFromQuery(req.query));
    const v = vendors[d.vendor];
    const ctx = v.ctx(req.query);
    const help = { sent: req.query.sent === '1', err: String(req.query.herr || '').slice(0, 120), voucher: normCode(req.query.mcv || '') || '' };
    render(res, 'portal/index', await viewModel(d, { ctx: enc(ctx), help, error: niceError(req.query.err || v.error(ctx)) }));
  } catch (e) { next(e); }
});

router.post('/p/:code/pay', limit(60, true), sameOrigin, async (req, res) => {
  try {
    if (!req.is('application/json')) return res.status(415).json({ ok: false, error: 'Ombi batili' });
    const d = await loadDevice(req.params.code);
    if (!d || d.tenant.status !== 'active') return res.status(404).json({ ok: false, error: 'WiFi hii haipatikani' });
    const b = req.body || {};
    const reference = await pay.start(d.tenant, { phone: b.phone, network: b.network, packageId: b.packageId, deviceId: d.id });
    res.json({ ok: true, reference });
  } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

router.get('/p/status/:ref', limit(2000, true), async (req, res) => {
  const ref = String(req.params.ref || '');
  if (!/^MB[A-Z0-9]{14}$/.test(ref)) return res.status(404).json({ ok: false });
  const { rows: [p] } = await pool.query('SELECT p.status, v.code FROM payments p LEFT JOIN vouchers v ON v.id=p.voucher_id WHERE p.reference=$1', [ref]);
  if (!p) return res.status(404).json({ ok: false });
  res.set('Cache-Control', 'no-store').json({ ok: true, status: p.status, code: p.status === 'paid' ? p.code : undefined });
});

// Mteja ameweka vocha (au amelipia): ikague, kisha mpeleke kwenye login ya kifaa (kifaa kinauliza RADIUS yetu)
router.post('/p/:code/go', limit(200), async (req, res, next) => {
  try {
    const s = req.get('sec-fetch-site');
    if (s && s !== 'same-origin' && s !== 'none') return res.status(403).send('Ombi batili');
    const d = await loadDevice(req.params.code);
    if (!d) return res.status(404).render('error', { title: 'Haipatikani', message: 'WiFi hii haijasajiliwa.' });
    const ctx = dec(req.body.ctx);
    const v = vendors[d.vendor];
    const code = String(req.body.code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    // mcv: vocha iliyokataliwa, ili fomu ya "Una shida?" iijaze yenyewe
    const back = (msg) => res.redirect(303, `/p/${d.code}?${new URLSearchParams({ ...ctx, err: msg, error: '', mcv: code.slice(0, 20) })}`);
    if (d.tenant.status !== 'active') return back('Huduma imesimamishwa. Wasiliana na mmiliki wa WiFi.');
    const vo = await vouchers.find(d.tenant_id, code);
    const why = vouchers.problem(vo, v.mac(ctx), d);
    if (why) return back(why);
    const out = v.login(d, ctx, vo.code);
    if (!out) {
      // hatujui login ya kifaa (mf. mteja amefungua portal moja kwa moja): mwonyeshe vocha aiweke kwenye ukurasa wa WiFi
      return render(res, 'portal/handoff', { d, code: vo.code, form: null, redirect: null, manual: true, voucher: vo, duration, portalUi: portalcfg.normalize });
    }
    const origin = out.form ? new URL(out.form.action).origin : null;
    render(res, 'portal/handoff', { d, code: vo.code, form: out.form || null, redirect: out.redirect || null, manual: false, voucher: vo, duration, portalUi: portalcfg.normalize }, origin);
  } catch (e) { next(e); }
});

// EAP iliyo kwenye Omada controller ya Myunani: fomu ya handoff inakuja hapa (HTTPS halali), nasi tunaipeleka kwa
// controller iliyo kwenye seva hii (/portal/radius/browserauth). Controller inauliza RADIUS yetu, kisha inamfungulia mteja.
const OMADA_FIELDS = ['clientMac', 'clientIp', 'apMac', 'gatewayMac', 'ssidName', 'radioId', 'vid', 'originUrl', 'authType', 'username', 'password'];
router.post('/omada/auth/:code', limit(200), async (req, res, next) => {
  try {
    const s = req.get('sec-fetch-site');
    if (s && s !== 'same-origin' && s !== 'none') return res.status(403).send('Ombi batili');
    const d = await loadDevice(req.params.code);
    if (!d || d.vendor !== 'omada' || !(d.options || {}).omadaSite || !omada.enabled()) return res.status(404).render('error', { title: 'Haipatikani', message: 'WiFi hii haijasajiliwa.' });
    const b = req.body || {};
    const f = Object.fromEntries(OMADA_FIELDS.filter((k) => b[k] !== undefined && b[k] !== '').map((k) => [k, String(b[k]).slice(0, 300)]));
    f.authType = '2';
    const ctx = { clientMac: f.clientMac, clientIp: f.clientIp, apMac: f.apMac, gatewayMac: f.gatewayMac, ssidName: f.ssidName, radioId: f.radioId, vid: f.vid, redirectUrl: f.originUrl };
    const back = (msg) => res.redirect(303, `/p/${d.code}?${new URLSearchParams({ ...Object.fromEntries(Object.entries(ctx).filter(([, v]) => v)), err: msg, mcv: String(f.username || '').slice(0, 20) })}`);
    let r;
    try {
      r = await omada.request('POST', `${omada.cfg().portal}/portal/radius/browserauth`, new URLSearchParams(f).toString(),
        { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Forwarded-For': req.ip });
    } catch (e) { console.error('Omada portal', e.message); return back('Imeshindikana kuwasiliana na mfumo wa WiFi. Jaribu tena.'); }
    const loc = r.headers.location;
    const ok = (r.json && r.json.errorCode === 0) || (r.status >= 300 && r.status < 400 && loc);
    if (!ok) {
      console.error('Omada browserauth', d.code, r.status, r.json ? `${r.json.errorCode} ${r.json.msg}` : r.text.slice(0, 120));
      return back('Vocha imekubaliwa lakini WiFi haikuweza kukufungulia. Jaribu tena baada ya sekunde chache.');
    }
    // Imefunguliwa: mpeleke alikokuwa anaenda (http/https tu)
    const dest = [loc, f.originUrl].find((u) => /^https?:\/\//i.test(String(u || '')));
    res.redirect(303, dest || 'http://neverssl.com/');
  } catch (e) { next(e); }
});

// Mteja ana shida ya kuunganisha: anatuma ujumbe kwa mmiliki (namba yake ya simu ni lazima ili apigiwe).
// Mfumo unaambatanisha uchunguzi: hali ya vocha aliyoiweka na malipo yake ya karibuni.
const msgLimit = rateLimit({ windowMs: 60 * 60e3, limit: 6, standardHeaders: true, legacyHeaders: false,
  keyGenerator: (req) => `${ipKeyGenerator(req.ip)}|${String(req.params.code || '').toUpperCase()}`,
  handler: (req, res) => res.status(429).send('Umetuma ujumbe mingi. Subiri kidogo, mmiliki ataujibu uliotuma.') });
router.post('/p/:code/msg', limit(200), msgLimit, async (req, res, next) => {
  try {
    const s = req.get('sec-fetch-site');
    if (s && s !== 'same-origin' && s !== 'none') return res.status(403).send('Ombi batili');
    const d = await loadDevice(req.params.code);
    if (!d) return res.status(404).render('error', { title: 'Haipatikani', message: 'WiFi hii haijasajiliwa.' });
    const b = req.body || {};
    const ctx = dec(b.ctx);
    const v = vendors[d.vendor];
    const voucher = normCode(b.voucher || '') || null;
    const back = (q) => res.redirect(303, `/p/${d.code}?${new URLSearchParams({ ...ctx, ...q })}#msaada`);
    if (b.website) return back({ sent: '1' }); // mtego wa roboti: tunajifanya imefaulu
    const phone = phone255(b.phone);
    const body = String(b.body || '').replace(/\s+/g, ' ').trim().slice(0, 500);
    // kosa la fomu: rudisha pia kosa la kuunganisha alilokuwa ameliona, lisipotee kwenye ujumbe
    const keep = { mcv: voucher || '', err: String(b.error || '').slice(0, 200) };
    if (!phone) return back({ herr: 'Weka namba sahihi ya simu (mf. 0712 345 678).', ...keep });
    if (body.length < 3) return back({ herr: 'Andika ujumbe wako kwa ufupi.', ...keep });
    // kifaa kimoja kisijaze ujumbe: zaidi ya 40 kwa saa = puuza kimya
    const { rows: [c] } = await pool.query("SELECT count(*)::int n FROM portal_messages WHERE device_id=$1 AND created_at > now() - interval '1 hour'", [d.id]);
    if (c.n >= 40) return back({ sent: '1' });
    const mac = normMac(v.mac(ctx)) || null;
    const notes = [];
    if (voucher) {
      const vo = await vouchers.find(d.tenant_id, voucher);
      const why = vouchers.problem(vo, mac);
      notes.push(`Vocha ${voucher}: ${why || (vo.status === 'active' ? 'iko sawa, inatumika' : 'iko sawa, haijaanza kutumika')}` +
        (vo ? ` (${vo.status}${vo.expires_at ? ', inaisha ' + new Date(vo.expires_at).toLocaleString('sw-TZ', { timeZone: 'Africa/Dar_es_Salaam' }) : ''})` : ''));
    }
    const { rows: [pm] } = await pool.query(`SELECT p.status, p.amount, p.reference, p.created_at, v.code FROM payments p LEFT JOIN vouchers v ON v.id=p.voucher_id
      WHERE p.tenant_id=$1 AND p.phone=$2 AND p.created_at > now() - interval '24 hours' ORDER BY p.created_at DESC LIMIT 1`, [d.tenant_id, phone]);
    if (pm) notes.push(`Malipo ya mwisho ya namba hii (saa 24): Tsh ${pm.amount}, ${{ paid: 'yamelipwa', failed: 'yameshindikana', pending: 'yanasubiri' }[pm.status] || pm.status}` +
      `${pm.code ? ', vocha ' + pm.code : ''}, kumb. ${pm.reference}`);
    else notes.push('Hakuna malipo ya simu kutoka namba hii saa 24 zilizopita.');
    if (d.tenant.status !== 'active') notes.push('Akaunti ya mpangaji haiko "active": wateja wote wanakataliwa.');
    await pool.query(`INSERT INTO portal_messages (tenant_id, device_id, phone, voucher, body, mac, error, diagnosis) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [d.tenant_id, d.id, phone, voucher, body, mac, String(b.error || '').slice(0, 200) || null, notes.join('\n')]);
    back({ sent: '1' });
  } catch (e) { next(e); }
});

// ---- Kuweka MikroTik: mstari mmoja kwenye Terminal unapakua script hii
async function deviceByToken(token) {
  if (!/^[A-Z0-9]{32}$/.test(String(token || ''))) return null;
  const { rows: [d] } = await pool.query('SELECT * FROM devices WHERE setup_token=$1', [token]);
  return d ? { ...d, secret: secret.open(d.secret).s || '' } : null;
}
async function radiusIp(req) {
  if (process.env.RADIUS_PUBLIC_IP) return process.env.RADIUS_PUBLIC_IP;
  try { return (await dns.lookup(new URL(base(req)).hostname, { family: 4 })).address; } catch (e) { return '127.0.0.1'; }
}
router.get('/setup/:token.rsc', limit(60), async (req, res, next) => {
  try {
    const d = await deviceByToken(req.params.token);
    if (!d || d.vendor !== 'mikrotik') return res.status(404).type('text').send('# haipo');
    const b = base(req);
    res.type('text/plain').set('Cache-Control', 'no-store')
      .send(vendorsMod.mikrotikScript(d, { base: b, host: new URL(b).hostname, radiusIp: await radiusIp(req) }));
  } catch (e) { next(e); }
});
router.get('/setup/:token/ttl.rsc', limit(60), async (req, res, next) => {
  try {
    const d = await deviceByToken(req.params.token);
    if (!d) return res.status(404).type('text').send('# haipo');
    res.type('text/plain').set('Cache-Control', 'no-store').send(vendorsMod.tetherScript(d, req.query.lan));
  } catch (e) { next(e); }
});
router.get('/setup/:token/login.html', limit(120), async (req, res, next) => {
  try {
    const d = await deviceByToken(req.params.token);
    if (!d) return res.status(404).type('text').send('haipo');
    res.type('text/html').set('Cache-Control', 'no-store').send(vendorsMod.mikrotikLoginHtml(d, base(req)));
  } catch (e) { next(e); }
});
router.get('/setup/:token/done', limit(60), async (req, res, next) => {
  try {
    const d = await deviceByToken(req.params.token);
    if (!d) return res.status(404).end();
    const ver = String(req.query.v || '').slice(0, 40);
    await pool.query(`UPDATE devices SET options = options || jsonb_build_object('scriptAt', now()::text, 'routeros', $2::text), last_ip=COALESCE(last_ip,$3) WHERE id=$1`,
      [d.id, ver, String(req.ip || '').replace(/^::ffff:/, '')]);
    res.type('text').send('ok');
  } catch (e) { next(e); }
});

// ---- Webhook za malipo (kwa kila mpangaji)
router.post('/cb/:tenant/:provider', async (req, res) => {
  try {
    const { rows: [t] } = await pool.query('SELECT * FROM tenants WHERE id=$1', [Number(req.params.tenant) || 0]);
    const p = pay.providers[req.params.provider];
    if (!t || !p || p === pay.providers.mock || t.pay_provider !== req.params.provider || !pay.safeEq(req.query.key || '', t.callback_key)) {
      return res.status(403).json({ ok: false });
    }
    const parsed = await p.parseCallback(req.body || {}, t, pay.config(t));
    if (parsed) {
      const { rows: [own] } = await pool.query('SELECT 1 FROM payments WHERE reference=$1 AND tenant_id=$2', [parsed.reference, t.id]);
      if (own) await pay.complete(parsed);
    }
  } catch (e) { console.error('[cb]', req.params.tenant, e.message); }
  res.json({ ok: true });
});

module.exports = router;
module.exports.viewModel = viewModel;
module.exports.loadDevice = loadDevice;
module.exports.PORTAL_CSP = PORTAL_CSP;
