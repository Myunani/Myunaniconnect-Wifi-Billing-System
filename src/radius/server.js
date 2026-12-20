// Seva ya RADIUS (UDP 1812 auth, 1813 accounting). Kifaa chochote (MikroTik, Omada, Ruijie) kinatuma maombi HAPA:
// router haihitaji IP ya umma wala port forwarding.
const dgram = require('dgram');
const R = require('./packet');
const devices = require('../devices');
const omada = require('../omada');
const vouchers = require('../vouchers');

const { A, CODE } = R;
const log = (...a) => { if (process.env.RADIUS_DEBUG) console.log('[radius]', ...a); };
// takwimu tangu mfumo ulipowaka (ukurasa wa Seva na uchunguzi wa AI)
const S = { listening: [], failed: [], accept: 0, reject: 0, unknown: 0, acct: 0, last_at: null, last_unknown_ip: null };
const stats = () => ({ ...S, enabled: process.env.RADIUS_ENABLED !== 'false' });

// AP aliyopo mteja: Called-Station-Id (MAC ya AP:SSID), IP ya AP kutoka NAS-IP-Address
function apOf(p) {
  const ap = devices.parseCalled(R.str(p, A.CALLED_STATION_ID));
  if (ap) ap.ip = R.ip(p, A.NAS_IP) || null;
  return ap;
}

// Omada iliyo kwenye controller ya Myunani (site yake inajulikana): kasi inawekwa kwa Open API ya controller
const hosted = (d) => d.vendor === 'omada' && !!(d.options || {}).omadaSite && omada.enabled();

function rateAttrs(device, v, secondsLeft) {
  const out = [R.attr(A.SESSION_TIMEOUT, secondsLeft), R.attr(A.ACCT_INTERIM_INTERVAL, 60)];
  const unit = (s) => (/^\d+(\.\d+)?$/.test(String(s || '').trim()) ? String(s).trim() + 'M' : s); // namba tupu = Mbps
  const up = unit(v.rate_up), down = unit(v.rate_down);
  const bps = (s) => { const m = String(s || '').match(/^(\d+(?:\.\d+)?)([kKmM]?)$/); if (!m) return 0; return Math.round(Number(m[1]) * ({ k: 1e3, m: 1e6 }[m[2].toLowerCase()] || 1e6)); };
  if (up || down) {
    // MikroTik: "rx/tx" kwa mtazamo wa router = upload/download ya mteja
    if (device.vendor === 'mikrotik') out.push(R.vsa(R.VENDOR.MIKROTIK, R.MT.RATE_LIMIT, `${up || down}/${down || up}`));
    else {
      // Omada: WISPr kwa bps ilifanya EAP110 ikwame ("configuration failure"), hivyo kwa Omada ni hiari ya kifaa (majaribio):
      // off (chaguo-msingi) | bps | kbps
      const o = device.options || {};
      const mode = device.vendor === 'omada' ? (hosted(device) ? 'off' : (o.omadaRate || 'off')) : 'bps';
      const val = (s) => (mode === 'kbps' ? Math.max(1, Math.round(bps(s) / 1000)) : bps(s));
      if (mode !== 'off') {
        if (bps(up)) out.push(R.vsa(R.VENDOR.WISPR, R.WISPR.BANDWIDTH_MAX_UP, val(up)));
        if (bps(down)) out.push(R.vsa(R.VENDOR.WISPR, R.WISPR.BANDWIDTH_MAX_DOWN, val(down)));
      }
    }
  }
  if (v.data_mb) {
    const left = Math.max(1, v.data_mb * 1048576 - Number(v.bytes_used || 0));
    if (device.vendor === 'mikrotik') {
      out.push(R.vsa(R.VENDOR.MIKROTIK, R.MT.TOTAL_LIMIT, left % 4294967296));
      if (left >= 4294967296) out.push(R.vsa(R.VENDOR.MIKROTIK, R.MT.TOTAL_LIMIT_GIGAWORDS, Math.floor(left / 4294967296)));
    }
  }
  return out;
}

async function handleAuth(msg, rinfo) {
  const p = R.decode(msg);
  if (p.code !== CODE.ACCESS_REQUEST && p.code !== CODE.STATUS_SERVER) return null;
  const hasMA = p.attrs.some((a) => a.type === A.MESSAGE_AUTHENTICATOR);
  const pap = p.attrs.some((a) => a.type === A.USER_PASSWORD);
  const username = R.str(p, A.USER_NAME) || '';
  // Pakiti inathibitishwa kwa siri ya kifaa: Message-Authenticator, au PAP inayofunguka kuwa vocha yenyewe
  const d = await devices.identify(R.str(p, A.NAS_IDENTIFIER), rinfo.address, (dev) => {
    if (hasMA) return R.verifyMessageAuth(p, dev.secret) === true;
    if (pap) { const pw = R.decryptPap(p, dev.secret); return !!pw && pw.toUpperCase().replace(/[^A-Z0-9]/g, '') === username.toUpperCase().replace(/[^A-Z0-9]/g, ''); }
    // CHAP bila Message-Authenticator: hakuna cha kuthibitisha kwa siri; NAS-Identifier au IP iliyozoeleka tu
    return dev.code === String(R.str(p, A.NAS_IDENTIFIER) || '').trim().toUpperCase() || dev.last_ip === rinfo.address;
  });
  if (!d) { S.unknown++; S.last_unknown_ip = rinfo.address; log('haijulikani', rinfo.address, R.str(p, A.NAS_IDENTIFIER)); return null; }
  devices.markRadius(d, rinfo.address);
  devices.markAp(d, apOf(p));
  S.last_at = new Date().toISOString();
  if (p.code === CODE.STATUS_SERVER) return R.response(p, CODE.ACCESS_ACCEPT, [], d.secret);

  const plain = pap ? R.decryptPap(p, d.secret) : null;
  const check = (code) => {
    if (pap) return !!plain && plain.toUpperCase().replace(/[^A-Z0-9]/g, '') === code;
    return R.checkChap(p, code) || R.checkChap(p, code.toLowerCase()) || R.checkChap(p, username);
  };
  const r = await vouchers.authorize(d, username, check, R.str(p, A.CALLING_STATION_ID));
  log(d.code, username, r.ok ? 'ACCEPT' : 'REJECT ' + r.reason);
  if (r.ok) S.accept++; else S.reject++;
  if (!r.ok) return R.response(p, CODE.ACCESS_REJECT, [R.attr(A.REPLY_MESSAGE, r.reason)], d.secret);
  if (hosted(d)) omada.applyRate(d.options.omadaSite, R.str(p, A.CALLING_STATION_ID), r.voucher.rate_up, r.voucher.rate_down);
  return R.response(p, CODE.ACCESS_ACCEPT, rateAttrs(d, r.voucher, r.secondsLeft), d.secret);
}

async function handleAcct(msg, rinfo) {
  const p = R.decode(msg);
  if (p.code !== CODE.ACCOUNTING_REQUEST) return null;
  const d = await devices.identify(R.str(p, A.NAS_IDENTIFIER), rinfo.address, (dev) => R.verifyAccounting(p, dev.secret));
  if (!d) { S.unknown++; S.last_unknown_ip = rinfo.address; log('acct haijulikani', rinfo.address); return null; }
  devices.markRadius(d, rinfo.address);
  const ap = apOf(p);
  devices.markAp(d, ap);
  S.acct++; S.last_at = new Date().toISOString();
  const g = (o, gw) => (R.u32(p, o) || 0) + (R.u32(p, gw) || 0) * 4294967296;
  await vouchers.account(d, {
    status: R.u32(p, A.ACCT_STATUS_TYPE), sessionId: R.str(p, A.ACCT_SESSION_ID), username: R.str(p, A.USER_NAME),
    mac: R.str(p, A.CALLING_STATION_ID), ip: R.ip(p, A.FRAMED_IP), apMac: ap ? ap.mac : null,
    bytesIn: g(A.ACCT_INPUT_OCTETS, A.ACCT_INPUT_GIGAWORDS), bytesOut: g(A.ACCT_OUTPUT_OCTETS, A.ACCT_OUTPUT_GIGAWORDS),
  });
  // Accounting-Start: mteja sasa yupo kwenye controller, weka kasi tena (ya kwanza inaweza kuwa ilikuta hajaonekana)
  if (hosted(d) && R.u32(p, A.ACCT_STATUS_TYPE) === 1) {
    const v = await vouchers.find(d.tenant_id, R.str(p, A.USER_NAME)).catch(() => null);
    if (v) omada.applyRate(d.options.omadaSite, R.str(p, A.CALLING_STATION_ID), v.rate_up, v.rate_down, [1e3, 10e3]);
  }
  return R.response(p, CODE.ACCOUNTING_RESPONSE, [], d.secret);
}

function listen(port, handler, host) {
  const sock = dgram.createSocket('udp4');
  // jibu la mwisho kwa kila (ip, port, id): kifaa kikituma tena (retransmit), kinapata jibu lile lile bila kuhesabu mara mbili
  const recent = new Map();
  sock.on('message', (msg, rinfo) => {
    const key = `${rinfo.address}:${rinfo.port}:${msg[1]}:${msg.subarray(4, 20).toString('hex')}`;
    const prev = recent.get(key);
    if (prev) { if (prev !== 'busy') sock.send(prev, rinfo.port, rinfo.address); return; }
    recent.set(key, 'busy');
    if (recent.size > 20000) recent.clear();
    handler(msg, rinfo).then((out) => {
      if (out) { recent.set(key, out); sock.send(out, rinfo.port, rinfo.address); } else recent.delete(key);
      setTimeout(() => recent.delete(key), 30e3).unref();
    }).catch((e) => { recent.delete(key); console.error('[radius]', e.message); });
  });
  sock.on('error', (e) => { if (!S.failed.includes(port)) S.failed.push(port); console.error(`[radius] port ${port}:`, e.message); });
  sock.on('listening', () => { if (!S.listening.includes(port)) S.listening.push(port); });
  sock.bind(port, host);
  return sock;
}

function start() {
  const host = process.env.RADIUS_HOST || '0.0.0.0';
  const auth = Number(process.env.RADIUS_AUTH_PORT || 1812), acct = Number(process.env.RADIUS_ACCT_PORT || 1813);
  const socks = [listen(auth, handleAuth, host), listen(acct, handleAcct, host)];
  console.log(`RADIUS: auth ${auth}/udp, accounting ${acct}/udp`);
  return socks;
}

module.exports = { start, handleAuth, handleAcct, stats };
