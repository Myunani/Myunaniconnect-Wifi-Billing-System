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
const auth = async (d, user, pass, { mac = 'AA:BB:CC:DD:EE:01', nasId = d.code, chap = false, ma = true, extra = [] } = {}) => {
  const attrs = [[A.USER_NAME, user], [A.CALLING_STATION_ID, mac], ...extra];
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

test('malipo: kuthibitisha/kukataa kwa mkono, na jibu linalochelewa', async () => {
  const pay = require('../src/pay');
  const owner = (await pool.query("INSERT INTO users (role,name,email,tenant_id,password_hash) VALUES ('owner','O','o@x.tz',$1,'x') RETURNING id", [tenant])).rows[0].id;
  const mk = async (ref, status = 'pending', error = null) => (await pool.query(`INSERT INTO payments (tenant_id,reference,phone,amount,package_id,provider,status,error)
    VALUES ($1,$2,'255754111222',500,$3,'azampay',$4,$5) RETURNING id`, [tenant, ref, pkg, status, error])).rows[0].id;
  const row = async (id) => (await pool.query('SELECT p.*, v.code, v.source FROM payments p LEFT JOIN vouchers v ON v.id=p.voucher_id WHERE p.id=$1', [id])).rows[0];
  // thibitisha bila namba ya muamala: inakataliwa
  const a = await mk('MBTESTAAAAAAAAAA');
  await assert.rejects(pay.manual({ tenantId: tenant, paymentId: a, userId: owner, approve: true, note: '' }), /namba ya muamala/);
  // mpangaji mwingine hawezi
  const other = (await pool.query("INSERT INTO tenants (name, phone, status, callback_key) VALUES ('X','255700000009','active','k2') RETURNING id")).rows[0].id;
  await assert.rejects(pay.manual({ tenantId: other, paymentId: a, userId: owner, approve: true, note: 'QLT7XK2P9' }), /hayapo/);
  // thibitisha: vocha moja, mara moja tu (hata ikiitwa mara mbili kwa pamoja)
  const res = await Promise.allSettled([1, 2].map(() => pay.manual({ tenantId: tenant, paymentId: a, userId: owner, approve: true, note: 'QLT7XK2P9' })));
  assert.strictEqual(res.filter((r) => r.status === 'fulfilled').length, 1);
  let r = await row(a);
  assert.strictEqual(r.status, 'paid'); assert.ok(r.code); assert.strictEqual(r.source, 'payment'); assert.strictEqual(r.manual_note, 'QLT7XK2P9');
  // jibu la mtoa huduma likifika baadaye: hakuna vocha ya pili
  await pay.complete({ reference: 'MBTESTAAAAAAAAAA', success: true, amount: 500 });
  assert.strictEqual((await pool.query("SELECT count(*)::int n FROM payments WHERE reference='MBTESTAAAAAAAAAA' AND voucher_id IS NOT NULL")).rows[0].n, 1);
  assert.strictEqual((await row(a)).code, r.code);
  // kukataa: pending tu; failed iliyosababishwa na kiasi kidogo haiokolewi na jibu la baadaye
  const b = await mk('MBTESTBBBBBBBBBB');
  await pay.manual({ tenantId: tenant, paymentId: b, userId: owner, approve: false });
  r = await row(b); assert.strictEqual(r.status, 'failed'); assert.strictEqual(r.error, pay.REJECTED);
  await assert.rejects(pay.manual({ tenantId: tenant, paymentId: b, userId: owner, approve: false }), /yanayosubiri tu/);
  // ...lakini jibu la "imefaulu" likichelewa baada ya kukataliwa au muda kuisha, mteja anapata vocha
  await pay.complete({ reference: 'MBTESTBBBBBBBBBB', success: true, amount: 500 });
  r = await row(b); assert.strictEqual(r.status, 'paid'); assert.ok(r.code);
  const c = await mk('MBTESTCCCCCCCCCC', 'failed', pay.TIMEOUT);
  await pay.complete({ reference: 'MBTESTCCCCCCCCCC', success: true, amount: 500 });
  assert.strictEqual((await row(c)).status, 'paid');
  const d = await mk('MBTESTDDDDDDDDDD', 'failed', 'Kiasi 100 < 500');
  await pay.complete({ reference: 'MBTESTDDDDDDDDDD', success: true, amount: 500 });
  assert.strictEqual((await row(d)).status, 'failed');
  // failed (muda umeisha) inaweza kuthibitishwa kwa mkono
  const e = await mk('MBTESTEEEEEEEEEE', 'failed', pay.TIMEOUT);
  await pay.manual({ tenantId: tenant, paymentId: e, userId: owner, approve: true, note: 'SMS-1234' });
  assert.strictEqual((await row(e)).status, 'paid');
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

test('AP za Omada zinaonekana zenyewe kutoka Called-Station-Id (MikroTik hapana)', async () => {
  assert.deepStrictEqual(devices.parseCalled('a0-b1-c2-d3-e4-f5:Kivungu WiFi'), { mac: 'A0:B1:C2:D3:E4:F5', ssid: 'Kivungu WiFi' });
  assert.strictEqual(devices.parseCalled('hotspot1'), null);
  assert.strictEqual(devices.parseCalled('00-00-00-00-00-00'), null);
  const v = await vouchers.create(pool, tenant, pkg);
  const extra = [[A.CALLED_STATION_ID, 'A0-B1-C2-D3-E4-F5:Kivungu WiFi'], [A.NAS_IP, Buffer.from([10, 0, 0, 7])]];
  assert.strictEqual((await auth(dev2, v.code, v.code, { mac: 'AA:BB:CC:DD:EE:51', extra })).code, CODE.ACCESS_ACCEPT);
  const v2 = await vouchers.create(pool, tenant, pkg);
  await auth(dev, v2.code, v2.code, { mac: 'AA:BB:CC:DD:EE:52', extra: [[A.CALLED_STATION_ID, 'B0-B1-C2-D3-E4-F5:x']] });
  await new Promise((r) => setTimeout(r, 200));
  const { rows } = await pool.query('SELECT device_id, mac, ssid, ip FROM access_points WHERE tenant_id=$1', [tenant]);
  assert.deepStrictEqual(rows, [{ device_id: dev2.id, mac: 'A0:B1:C2:D3:E4:F5', ssid: 'Kivungu WiFi', ip: '10.0.0.7' }]);
});

test('roaming: kifurushi cha eneo moja kinakataliwa eneo lingine', async () => {
  const g1 = (await pool.query("INSERT INTO roaming_groups (tenant_id, name) VALUES ($1,'Kivungu') RETURNING id", [tenant])).rows[0].id;
  const g2 = (await pool.query("INSERT INTO roaming_groups (tenant_id, name) VALUES ($1,'Magomeni') RETURNING id", [tenant])).rows[0].id;
  const pk = (await pool.query('INSERT INTO packages (tenant_id,name,price,minutes,group_id) VALUES ($1,\'Eneo\',500,60,$2) RETURNING id', [tenant, g1])).rows[0].id;
  await pool.query('UPDATE devices SET group_id=$2 WHERE id=$1', [dev.id, g1]);
  await pool.query('UPDATE devices SET group_id=$2 WHERE id=$1', [dev2.id, g2]);
  await devices.reload();
  const v = await vouchers.create(pool, tenant, pk);
  assert.strictEqual((await auth(dev2, v.code, v.code, { mac: 'AA:BB:CC:DD:EE:61' })).code, CODE.ACCESS_REJECT);
  assert.strictEqual((await auth(dev, v.code, v.code, { mac: 'AA:BB:CC:DD:EE:61' })).code, CODE.ACCESS_ACCEPT);
  const vo = await vouchers.find(tenant, v.code);
  assert.match(vouchers.problem(vo, 'AA:BB:CC:DD:EE:61', { ...dev2, group_id: g2 }) || '', /Kivungu/);
  await pool.query('UPDATE devices SET group_id=NULL WHERE tenant_id=$1', [tenant]); await devices.reload();
});

test('portal: mipangilio inasafishwa na nembo inakaguliwa kwa baiti', () => {
  const portalcfg = require('../src/portalcfg');
  const o = portalcfg.normalize({ welcome: '  Karibu\n<b>!</b> ', theme: 'evil', show_pay: '1' }, true);
  assert.strictEqual(o.welcome, 'Karibu <b>!</b>'); assert.strictEqual(o.theme, 'light');
  assert.strictEqual(o.show_voucher, false); assert.strictEqual(o.show_help, false);
  assert.strictEqual(portalcfg.normalize({}, true).show_voucher, true, 'njia ya kuingia haifichwi yote');
  assert.strictEqual(portalcfg.normalize({}).show_help, true);
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(20)]);
  assert.strictEqual(portalcfg.logoFromDataUrl('data:image/png;base64,' + png.toString('base64')).type, 'image/png');
  assert.throws(() => portalcfg.logoFromDataUrl('data:image/png;base64,' + Buffer.from('<svg onload=x>').toString('base64')), /si picha/);
  assert.throws(() => portalcfg.logoFromDataUrl('data:image/svg+xml;base64,AAAA'), /si sahihi/);
  assert.throws(() => portalcfg.logoFromDataUrl('data:image/png;base64,' + Buffer.alloc(210 * 1024).toString('base64')), /kubwa/);
});
