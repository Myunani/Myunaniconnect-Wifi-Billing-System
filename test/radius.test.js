// Majaribio ya RADIUS: NAS ya kuigiza (MikroTik/Omada) inatuma maombi halisi ya UDP
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL || 'postgres://billing:billing@localhost/billing_test';
process.env.RADIUS_AUTH_PORT = '18120'; process.env.RADIUS_ACCT_PORT = '18130'; process.env.RADIUS_HOST = '127.0.0.1';
const test = require('node:test');
const assert = require('node:assert');
const dgram = require('dgram');
const crypto = require('crypto');
const { pool, migrate } = require('../src/db');
const R = require('../src/radius/packet');
const devices = require('../src/devices');
const vouchers = require('../src/vouchers');
const radius = require('../src/radius/server');
const { A, CODE } = R;

let socks, tenant, dev, dev2, pkg, pkgData;
const send = (port, pkt) => new Promise((res) => {
  const s = dgram.createSocket('udp4'); const t = setTimeout(() => { s.close(); res(null); }, 1500);
  s.on('message', (m) => { clearTimeout(t); s.close(); res(m); }); s.send(pkt, port, '127.0.0.1');
});
const auth = async (d, user, pass, { mac = 'AA:BB:CC:DD:EE:01', nasId = d.code, chap = false, ma = true } = {}) => {
  const attrs = [[A.USER_NAME, user], [A.CALLING_STATION_ID, mac]];
  if (nasId) attrs.push([A.NAS_IDENTIFIER, nasId]);
  if (chap) { const id = Buffer.from([7]); const ch = crypto.randomBytes(16);
    attrs.push([A.CHAP_PASSWORD, Buffer.concat([id, crypto.createHash('md5').update(Buffer.concat([id, Buffer.from(pass), ch])).digest()])], [A.CHAP_CHALLENGE, ch]);
  } else attrs.push([A.USER_PASSWORD, pass]);
  const req = R.request(CODE.ACCESS_REQUEST, crypto.randomInt(256), attrs, d.secret, { messageAuth: ma });
  const resp = await send(18120, req);
  if (!resp) return null;
  assert.ok(R.verifyResponse(resp, req.subarray(4, 20), d.secret), 'response authenticator');
  const p = R.decode(resp); assert.strictEqual(R.verifyMessageAuth({ ...p, raw: (() => { const c = Buffer.from(resp); req.subarray(4, 20).copy(c, 4); return c; })() }, d.secret), true, 'message-authenticator');
  return p;
};

test.before(async () => {
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  await migrate();
  tenant = (await pool.query("INSERT INTO tenants (name, phone, status, callback_key) VALUES ('Test WiFi','255700000001','active','k') RETURNING id")).rows[0].id;
  dev = await devices.get(tenant, await devices.create(tenant, { vendor: 'mikrotik', name: 'R1' }));
  dev2 = await devices.get(tenant, await devices.create(tenant, { vendor: 'omada', name: 'O1' }));
  pkg = (await pool.query("INSERT INTO packages (tenant_id,name,price,minutes,rate_up,rate_down) VALUES ($1,'Saa 1',500,60,'2M','4M') RETURNING id", [tenant])).rows[0].id;
  pkgData = (await pool.query("INSERT INTO packages (tenant_id,name,price,minutes,data_mb,devices_max) VALUES ($1,'1GB',1000,1440,1024,2) RETURNING id", [tenant])).rows[0].id;
  socks = radius.start();
});
test.after(async () => { socks.forEach((s) => s.close()); await pool.end(); });

test('PAP: vocha sahihi inakubaliwa na muda unaanza', async () => {
  const v = await vouchers.create(pool, tenant, pkg);
  const p = await auth(dev, v.code, v.code);
  assert.strictEqual(p.code, CODE.ACCESS_ACCEPT);
  const st = R.u32(p, A.SESSION_TIMEOUT); assert.ok(st > 3500 && st <= 3600, 'session-timeout ' + st);
  const vsa = R.get(p, A.VSA); assert.ok(vsa && vsa.readUInt32BE(0) === R.VENDOR.MIKROTIK && vsa.subarray(6).toString() === '2M/4M');
  const { rows: [x] } = await pool.query('SELECT status, macs, device_id FROM vouchers WHERE id=$1', [v.id]);
  assert.strictEqual(x.status, 'active'); assert.deepStrictEqual(x.macs, ['AA:BB:CC:DD:EE:01']); assert.strictEqual(x.device_id, dev.id);
});

test('password mbaya / vocha isiyopo / kifaa kingine', async () => {
  const v = await vouchers.create(pool, tenant, pkg);
  assert.strictEqual((await auth(dev, v.code, 'XXXX')).code, CODE.ACCESS_REJECT);
  assert.strictEqual((await auth(dev, 'NOPE99', 'NOPE99')).code, CODE.ACCESS_REJECT);
  assert.strictEqual((await auth(dev, v.code, v.code)).code, CODE.ACCESS_ACCEPT);
  const other = await auth(dev, v.code, v.code, { mac: '11:22:33:44:55:66' });
  assert.strictEqual(other.code, CODE.ACCESS_REJECT);
  assert.match(R.str(other, A.REPLY_MESSAGE), /kifaa kingine/);
});

test('vocha ya vifaa 2 + data limit + WISPr kwa Omada', async () => {
  const v = await vouchers.create(pool, tenant, pkgData);
  assert.strictEqual((await auth(dev2, v.code, v.code, { mac: '00:00:00:00:00:01' })).code, CODE.ACCESS_ACCEPT);
  assert.strictEqual((await auth(dev2, v.code, v.code, { mac: '00:00:00:00:00:02' })).code, CODE.ACCESS_ACCEPT);
  assert.strictEqual((await auth(dev2, v.code, v.code, { mac: '00:00:00:00:00:03' })).code, CODE.ACCESS_REJECT);
  const m = await auth(dev, v.code, v.code, { mac: '00:00:00:00:00:01' });
  const vs = m.attrs.filter((a) => a.type === A.VSA).map((a) => a.value.readUInt32BE(0) + ':' + a.value[4]);
  assert.ok(vs.includes('14988:17'), 'Mikrotik-Total-Limit');
});

test('CHAP (MikroTik http-chap) inakubaliwa', async () => {
  const v = await vouchers.create(pool, tenant, pkg);
  assert.strictEqual((await auth(dev, v.code, v.code, { chap: true })).code, CODE.ACCESS_ACCEPT);
  assert.strictEqual((await auth(dev, v.code, 'BADPW1', { chap: true })).code, CODE.ACCESS_REJECT);
});

test('siri isiyo sahihi: hakuna jibu', async () => {
  const v = await vouchers.create(pool, tenant, pkg);
  assert.strictEqual(await auth({ ...dev, secret: 'wrong-secret' }, v.code, v.code), null);
});

test('bila NAS-Identifier: kifaa kinatambuliwa kwa siri yake', async () => {
  const v = await vouchers.create(pool, tenant, pkg);
  const p = await auth(dev2, v.code, v.code, { nasId: null });
  assert.strictEqual(p.code, CODE.ACCESS_ACCEPT);
  const { rows: [x] } = await pool.query('SELECT device_id FROM vouchers WHERE id=$1', [v.id]);
  assert.strictEqual(x.device_id, dev2.id);
});

test('mpangaji aliyesimamishwa: Reject', async () => {
  const v = await vouchers.create(pool, tenant, pkg);
  await pool.query("UPDATE tenants SET status='suspended' WHERE id=$1", [tenant]);
  const p = await auth(dev, v.code, v.code);
  await pool.query("UPDATE tenants SET status='active' WHERE id=$1", [tenant]);
  assert.strictEqual(p.code, CODE.ACCESS_REJECT);
});

test('accounting: data inahesabiwa na vocha ya data inaisha', async () => {
  const v = await vouchers.create(pool, tenant, pkgData);
  await auth(dev, v.code, v.code);
  const acct = (status, inB) => {
    const req = R.request(CODE.ACCOUNTING_REQUEST, 9, [[A.ACCT_STATUS_TYPE, status], [A.ACCT_SESSION_ID, 's-1'], [A.USER_NAME, v.code],
      [A.NAS_IDENTIFIER, dev.code], [A.ACCT_INPUT_OCTETS, inB], [A.ACCT_OUTPUT_OCTETS, 0], [A.ACCT_INPUT_GIGAWORDS, 0]], dev.secret);
    return send(18130, req).then((r) => { assert.ok(r && R.verifyResponse(r, req.subarray(4, 20), dev.secret)); });
  };
  await acct(1, 0); await acct(3, 600 * 1048576); await acct(3, 1100 * 1048576);
  const { rows: [x] } = await pool.query('SELECT bytes_used FROM vouchers WHERE id=$1', [v.id]);
  assert.strictEqual(Number(x.bytes_used), 1100 * 1048576);
  const p = await auth(dev, v.code, v.code);
  assert.strictEqual(p.code, CODE.ACCESS_REJECT); assert.match(R.str(p, A.REPLY_MESSAGE), /Data/);
});

test('kasi ya download/upload inahesabiwa kutoka Interim-Update', async () => {
  const v = await vouchers.create(pool, tenant, pkg);
  const ok = await auth(dev, v.code, v.code);
  assert.strictEqual(R.u32(ok, A.ACCT_INTERIM_INTERVAL), 60);
  const acct = (status, up, down) => {
    const req = R.request(CODE.ACCOUNTING_REQUEST, crypto.randomInt(256), [[A.ACCT_STATUS_TYPE, status], [A.ACCT_SESSION_ID, 'spd-1'],
      [A.USER_NAME, v.code], [A.NAS_IDENTIFIER, dev.code], [A.ACCT_INPUT_OCTETS, up], [A.ACCT_OUTPUT_OCTETS, down]], dev.secret);
    return send(18130, req).then((r) => assert.ok(r));
  };
  const row = async () => (await pool.query("SELECT rate_up, rate_down, rate_at FROM sessions WHERE acct_id='spd-1'")).rows[0];
  await acct(1, 0, 0);
  assert.strictEqual((await row()).rate_down, null); // bado inapimwa
  await pool.query("UPDATE sessions SET updated_at=now()-interval '60 seconds' WHERE acct_id='spd-1'");
  await acct(3, 60 * 25000, 60 * 500000); // dakika 1: 200 kbps up, 4 Mbps down
  let r = await row();
  assert.ok(Math.abs(Number(r.rate_up) - 25000) < 300, 'upload ' + r.rate_up);
  assert.ok(Math.abs(Number(r.rate_down) - 500000) < 6000, 'download ' + r.rate_down);
  const util = require('../src/util');
  assert.match(util.speed(r.rate_down), /^4(\.0)? Mbps$/); assert.match(util.speed(r.rate_up), /^200 kbps$/);
  await acct(3, 60 * 25000, 60 * 500000); // taarifa mbili haraka: kasi haibadiliki
  assert.strictEqual(Number((await row()).rate_down), Number(r.rate_down));
  await acct(2, 60 * 25000, 60 * 500000);
  r = await row(); assert.strictEqual(r.rate_down, null); assert.strictEqual(r.rate_at, null);
});

test('muda ukiisha: Reject', async () => {
  const v = await vouchers.create(pool, tenant, pkg);
  await auth(dev, v.code, v.code);
  await pool.query("UPDATE vouchers SET expires_at=now()-interval '1 second' WHERE id=$1", [v.id]);
  assert.strictEqual((await auth(dev, v.code, v.code)).code, CODE.ACCESS_REJECT);
  await vouchers.housekeeping();
  const { rows: [x] } = await pool.query('SELECT status FROM vouchers WHERE id=$1', [v.id]);
  assert.strictEqual(x.status, 'expired');
});
