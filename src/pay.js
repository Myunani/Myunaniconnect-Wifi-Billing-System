// Malipo ya simu kwa kila mpangaji: pesa zinaingia kwenye akaunti YAKE ya AzamPay au Selcom (Myunani haishiki pesa).
// Funguo zake zinafungwa (secret.js). Webhook: PUBLIC_URL/cb/<tenantId>/<provider>?key=<callback_key ya mpangaji>
const crypto = require('crypto');
const { pool } = require('./db');
const { request } = require('./http');
const secret = require('./secret');
const vouchers = require('./vouchers');
const { randomCode, phone255 } = require('./util');

const isProd = process.env.NODE_ENV === 'production';
const base = () => String(process.env.PUBLIC_URL || '').replace(/\/$/, '');
const PREFIXES = { Mpesa: ['74', '75', '76'], Tigo: ['65', '67', '71', '77'], Airtel: ['68', '69', '78'], Halopesa: ['61', '62'] };
const detectNetwork = (p) => { const x = String(p).replace(/^255/, '').slice(0, 2); return Object.keys(PREFIXES).find((k) => PREFIXES[k].includes(x)) || null; };

const tokens = new Map(); // tenantId -> { token, exp }
const azampay = {
  label: 'AzamPay',
  fields: [['appName', 'App name'], ['clientId', 'Client ID'], ['clientSecret', 'Client secret'], ['apiKey', 'API key']],
  ready: (c) => !!(c.appName && c.clientId && c.clientSecret && c.apiKey),
  urls: (c) => (c.live ? { auth: 'https://authenticator.azampay.co.tz', checkout: 'https://checkout.azampay.co.tz' }
    : { auth: 'https://authenticator-sandbox.azampay.co.tz', checkout: 'https://sandbox.azampay.co.tz' }),
  async token(t, c) {
    const k = t.id + ':' + c.clientId, hit = tokens.get(k);
    if (hit && Date.now() < hit.exp) return hit.token;
    const r = await request(`${azampay.urls(c).auth}/AppRegistration/GenerateToken`, { method: 'POST', body: { appName: c.appName, clientId: c.clientId, clientSecret: c.clientSecret } });
    const tok = r.json && r.json.data && r.json.data.accessToken;
    if (!tok) throw new Error(`AzamPay token (${r.status})`);
    tokens.set(k, { token: tok, exp: Date.now() + 50 * 60e3 });
    return tok;
  },
  async initiate(t, c, { reference, phone, amount, network }) {
    const provider = network || detectNetwork(phone);
    if (!provider) throw new Error('Chagua mtandao wa namba yako');
    const r = await request(`${azampay.urls(c).checkout}/azampay/mno/checkout`, {
      method: 'POST', headers: { Authorization: `Bearer ${await azampay.token(t, c)}`, 'X-API-Key': c.apiKey },
      body: { accountNumber: phone, amount: String(amount), currency: 'TZS', externalId: reference, provider, additionalProperties: { reference } },
    });
    if (!r.json || r.json.success !== true) throw new Error(`AzamPay: ${(r.json && r.json.message) || r.status}`);
    return { providerRef: r.json.transactionId };
  },
  parseCallback(b) {
    const reference = b && (b.utilityref || b.externalreference || b.externalId || (b.additionalProperties && b.additionalProperties.reference));
    if (!reference) return null;
    return { reference: String(reference), success: String(b.transactionstatus || '').toLowerCase() === 'success', amount: Number(b.amount), receipt: b.reference };
  },
};

async function selcomCall(c, method, path, data) {
  const ts = new Date(Date.now() + 3 * 3600e3).toISOString().slice(0, 19) + '+03:00';
  const keys = Object.keys(data);
  const signed = 'timestamp=' + ts + keys.map((k) => `&${k}=${data[k]}`).join('');
  const headers = { Authorization: 'SELCOM ' + Buffer.from(c.apiKey, 'ascii').toString('base64'), 'Digest-Method': 'HS256',
    Digest: crypto.createHmac('sha256', c.apiSecret).update(signed).digest('base64'), Timestamp: ts, 'Signed-Fields': keys.join(',') };
  const b = 'https://apigw.selcommobile.com/v1';
  const r = await request(method === 'GET' ? `${b}${path}?${new URLSearchParams(data)}` : `${b}${path}`, { method, headers, body: method === 'GET' ? undefined : data });
  if (!r.json) throw new Error(`Selcom ${path} (${r.status})`);
  return r.json;
}
const selOk = (j) => String(j.result || '').toUpperCase() === 'SUCCESS' || j.resultcode === '000';
const selcom = {
  label: 'Selcom',
  fields: [['apiKey', 'API key'], ['apiSecret', 'API secret'], ['vendor', 'Vendor (till)']],
  ready: (c) => !!(c.apiKey && c.apiSecret && c.vendor),
  async initiate(t, c, { reference, phone, amount }) {
    const hook = `${base()}/cb/${t.id}/selcom?key=${encodeURIComponent(t.callback_key)}`;
    const o = await selcomCall(c, 'POST', '/checkout/create-order-minimal', { vendor: c.vendor, order_id: reference, buyer_email: 'wifi@example.com',
      buyer_name: 'WiFi', buyer_phone: phone, amount, currency: 'TZS', no_of_items: 1, webhook: Buffer.from(hook).toString('base64'),
      buyer_remarks: 'WiFi', merchant_remarks: reference });
    if (!selOk(o)) throw new Error(`Selcom: ${o.message || 'order'}`);
    const p = await selcomCall(c, 'POST', '/checkout/wallet-payment', { transid: reference, order_id: reference, msisdn: phone });
    if (!selOk(p)) throw new Error(`Selcom: ${p.message || 'malipo'}`);
    return { providerRef: reference };
  },
  async parseCallback(b, t, c) {
    const reference = b && (b.order_id || b.transid);
    return reference ? { reference: String(reference), ...(await selcom.checkStatus(t, c, String(reference))) } : null;
  },
  async checkStatus(t, c, reference) {
    const s = await selcomCall(c, 'GET', '/checkout/order-status', { order_id: reference });
    const row = Array.isArray(s.data) ? s.data[0] : s.data;
    const st = String((row && row.payment_status) || '').toUpperCase();
    if (st === 'COMPLETED') return { success: true, amount: Number(row.amount), receipt: row.reference || row.transid };
    if (['CANCELLED', 'REJECTED', 'USERCANCELLED', 'FAILED'].includes(st)) return { success: false };
    return { pending: true };
  },
};

// majaribio tu (si production): inakubali yenyewe baada ya sekunde 3
const mock = {
  label: 'Majaribio', fields: [], ready: () => !isProd,
  async initiate(t, c, { reference }) {
    setTimeout(() => complete({ reference, success: true }).catch((e) => console.error('[mock]', e.message)), 3000);
    return { providerRef: 'MOCK' };
  },
  parseCallback: () => null,
};

const providers = { azampay, selcom, mock };
const config = (t) => secret.open(t.pay_config);
function active(t) {
  const p = providers[t.pay_provider];
  return p && p.ready(config(t)) ? p : null;
}

async function start(t, { phone, network, packageId, deviceId }) {
  const p = active(t);
  if (!p) throw new Error('Malipo kwa simu hayajawashwa. Nunua vocha kwa muuzaji.');
  const ph = phone255(phone);
  if (!ph) throw new Error('Namba ya simu si sahihi (mf. 0712 345 678).');
  const { rows: [pkg] } = await pool.query('SELECT * FROM packages WHERE id=$1 AND tenant_id=$2 AND active', [Number(packageId) || 0, t.id]);
  if (!pkg) throw new Error('Chagua kifurushi.');
  const reference = 'MB' + randomCode(14);
  await pool.query(`INSERT INTO payments (tenant_id, reference, phone, amount, package_id, device_id, provider) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [t.id, reference, ph, pkg.price, pkg.id, deviceId || null, t.pay_provider]);
  try {
    const NET = { Mpesa: 1, Tigo: 1, Airtel: 1, Halopesa: 1 };
    const r = await p.initiate(t, config(t), { reference, phone: ph, amount: pkg.price, network: NET[network] ? network : undefined });
    await pool.query('UPDATE payments SET provider_ref=$2 WHERE reference=$1', [reference, r.providerRef || null]);
    return reference;
  } catch (e) {
    await pool.query("UPDATE payments SET status='failed', error=$2 WHERE reference=$1", [reference, String(e.message).slice(0, 300)]);
    console.error('[pay]', t.id, reference, e.message);
    throw new Error('Ombi la malipo limeshindwa. Jaribu tena baada ya muda mfupi.');
  }
}

// Matokeo ya malipo: vocha inatolewa mara moja tu
const TIMEOUT = 'Muda umeisha', REJECTED = 'Imekataliwa na mmiliki';

// Mmiliki anathibitisha (au kukataa) malipo kwa mkono: mf. pesa imeingia kwenye akaunti yake lakini jibu la AzamPay/Selcom halikufika.
// Kuthibitisha kunatoa vocha mara moja tu (FOR UPDATE + voucher_id IS NULL) na kunahitaji namba ya muamala kama ushahidi.
class PayError extends Error {}
async function manual({ tenantId, paymentId, userId, approve, note }) {
  note = String(note || '').replace(/\s+/g, ' ').trim().slice(0, 100);
  if (approve && note.length < 4) throw new PayError('Weka namba ya muamala (kutoka SMS au taarifa ya AzamPay/Selcom) kuthibitisha kuwa pesa imeingia.');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: [p] } = await client.query('SELECT * FROM payments WHERE id=$1 AND tenant_id=$2 FOR UPDATE', [paymentId, tenantId]);
    if (!p) throw new PayError('Malipo hayo hayapo.');
    if (p.status === 'paid' || p.voucher_id) throw new PayError('Malipo haya yameshathibitishwa.');
    let voucher = null;
    if (approve) {
      voucher = await vouchers.create(client, p.tenant_id, p.package_id, { source: 'payment', userId });
      await client.query(`UPDATE payments SET status='paid', paid_at=now(), voucher_id=$2, manual_by=$3, manual_note=$4, error=NULL,
        provider_ref=COALESCE(provider_ref, $4) WHERE id=$1`, [p.id, voucher.id, userId, note]);
    } else {
      if (p.status !== 'pending') throw new PayError('Malipo yanayosubiri tu ndiyo yanakataliwa.');
      await client.query("UPDATE payments SET status='failed', error=$2, manual_by=$3, manual_note=$4 WHERE id=$1", [p.id, REJECTED, userId, note || null]);
    }
    await client.query('COMMIT');
    return { payment: p, voucher };
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally { client.release(); }
}

async function complete({ reference, success, amount, pending, receipt }) {
  if (!reference || pending) return;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: [p] } = await client.query('SELECT * FROM payments WHERE reference=$1 FOR UPDATE', [reference]);
    // jibu la "imefaulu" likichelewa baada ya muda kuisha (au mmiliki kukataa), mteja bado anapata vocha yake
    const late = p && p.status === 'failed' && !p.voucher_id && success && [TIMEOUT, REJECTED].includes(p.error);
    if (!p || (p.status !== 'pending' && !late)) { await client.query('ROLLBACK'); return; }
    let ok = !!success, err = null;
    if (ok && amount !== undefined && !Number.isNaN(amount) && amount < p.amount) { ok = false; err = `Kiasi ${amount} < ${p.amount}`; }
    if (!ok) await client.query("UPDATE payments SET status='failed', error=COALESCE($2,error) WHERE id=$1", [p.id, err]);
    else {
      const v = await vouchers.create(client, p.tenant_id, p.package_id, { source: 'payment' });
      await client.query("UPDATE payments SET status='paid', paid_at=now(), voucher_id=$2, provider_ref=COALESCE(provider_ref,$3) WHERE id=$1",
        [p.id, v.id, receipt ? String(receipt).slice(0, 100) : null]);
    }
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally { client.release(); }
}

async function pollPending() {
  const { rows } = await pool.query(`SELECT p.reference, t.* FROM payments p JOIN tenants t ON t.id=p.tenant_id
    WHERE p.status='pending' AND p.provider='selcom' AND p.created_at BETWEEN now()-interval '15 minutes' AND now()-interval '1 minute' LIMIT 50`);
  for (const r of rows) {
    try { await complete({ reference: r.reference, ...(await selcom.checkStatus(r, config(r), r.reference)) }); } catch (e) { console.error('[poll]', e.message); }
  }
  await pool.query("UPDATE payments SET status='failed', error=$1 WHERE status='pending' AND created_at < now()-interval '30 minutes'", [TIMEOUT]);
}

const safeEq = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y); };

module.exports = { providers, active, config, start, complete, manual, PayError, TIMEOUT, REJECTED, pollPending, safeEq, isProd };
