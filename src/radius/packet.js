// RADIUS (RFC 2865/2866/3579) bila maktaba ya nje: kusoma/kuandika pakiti, PAP, CHAP, Message-Authenticator.
const crypto = require('crypto');

const CODE = { ACCESS_REQUEST: 1, ACCESS_ACCEPT: 2, ACCESS_REJECT: 3, ACCOUNTING_REQUEST: 4, ACCOUNTING_RESPONSE: 5, STATUS_SERVER: 12 };
const A = {
  USER_NAME: 1, USER_PASSWORD: 2, CHAP_PASSWORD: 3, NAS_IP: 4, NAS_PORT: 5, SERVICE_TYPE: 6, FRAMED_IP: 8, REPLY_MESSAGE: 18,
  CLASS: 25, VSA: 26, SESSION_TIMEOUT: 27, IDLE_TIMEOUT: 28, CALLED_STATION_ID: 30, CALLING_STATION_ID: 31, NAS_IDENTIFIER: 32,
  ACCT_STATUS_TYPE: 40, ACCT_INPUT_OCTETS: 42, ACCT_OUTPUT_OCTETS: 43, ACCT_SESSION_ID: 44, ACCT_SESSION_TIME: 46,
  ACCT_TERMINATE_CAUSE: 49, ACCT_INPUT_GIGAWORDS: 52, ACCT_OUTPUT_GIGAWORDS: 53, CHAP_CHALLENGE: 60, MESSAGE_AUTHENTICATOR: 80,
  ACCT_INTERIM_INTERVAL: 85,
};
const VENDOR = { MIKROTIK: 14988, WISPR: 14122 };
const MT = { RATE_LIMIT: 8, TOTAL_LIMIT: 17, TOTAL_LIMIT_GIGAWORDS: 18 };
const WISPR = { BANDWIDTH_MAX_UP: 7, BANDWIDTH_MAX_DOWN: 8, SESSION_TERMINATE_TIME: 9 };

const md5 = (...parts) => crypto.createHash('md5').update(Buffer.concat(parts.map((p) => (Buffer.isBuffer(p) ? p : Buffer.from(p))))).digest();
const hmac = (secret, buf) => crypto.createHmac('md5', secret).update(buf).digest();

function decode(buf) {
  if (buf.length < 20) throw new Error('pakiti fupi');
  const len = buf.readUInt16BE(2);
  if (len < 20 || len > buf.length || len > 4096) throw new Error('urefu si sahihi');
  const p = { code: buf[0], id: buf[1], length: len, authenticator: buf.subarray(4, 20), attrs: [], raw: buf.subarray(0, len) };
  let o = 20;
  while (o < len) {
    const type = buf[o], l = buf[o + 1];
    if (l < 2 || o + l > len) throw new Error('attribute mbovu');
    p.attrs.push({ type, value: buf.subarray(o + 2, o + l), offset: o });
    o += l;
  }
  return p;
}

const get = (p, type) => { const a = p.attrs.find((x) => x.type === type); return a ? a.value : null; };
const str = (p, type) => { const v = get(p, type); return v ? v.toString('utf8').replace(/\0+$/, '') : null; };
const u32 = (p, type) => { const v = get(p, type); return v && v.length === 4 ? v.readUInt32BE(0) : null; };
const ip = (p, type) => { const v = get(p, type); return v && v.length === 4 ? [...v].join('.') : null; };

function decryptPap(p, secret) {
  const c = get(p, A.USER_PASSWORD);
  if (!c || c.length % 16 || c.length > 128) return null;
  const out = Buffer.alloc(c.length);
  let prev = p.authenticator;
  for (let i = 0; i < c.length; i += 16) {
    const b = md5(Buffer.from(secret), prev);
    for (let j = 0; j < 16; j++) out[i + j] = c[i + j] ^ b[j];
    prev = c.subarray(i, i + 16);
  }
  return out.toString('utf8').replace(/\0+$/, '');
}

function checkChap(p, password) {
  const c = get(p, A.CHAP_PASSWORD);
  if (!c || c.length !== 17) return false;
  const challenge = get(p, A.CHAP_CHALLENGE) || p.authenticator;
  const expect = md5(c.subarray(0, 1), Buffer.from(password), challenge);
  return crypto.timingSafeEqual(expect, c.subarray(1));
}

// Message-Authenticator ya ombi (Access-Request / Status-Server): HMAC-MD5 ya pakiti yote, sehemu yake ikiwa sifuri
function verifyMessageAuth(p, secret) {
  const ma = p.attrs.find((x) => x.type === A.MESSAGE_AUTHENTICATOR);
  if (!ma || ma.value.length !== 16) return null; // haipo
  const copy = Buffer.from(p.raw);
  copy.fill(0, ma.offset + 2, ma.offset + 18);
  return crypto.timingSafeEqual(hmac(secret, copy), ma.value);
}

// Accounting-Request: Request Authenticator = MD5(code+id+len+sifuri16+attrs+secret)
function verifyAccounting(p, secret) {
  const copy = Buffer.from(p.raw);
  copy.fill(0, 4, 20);
  return crypto.timingSafeEqual(md5(copy, Buffer.from(secret)), p.authenticator);
}

function attr(type, value) {
  let v;
  if (Buffer.isBuffer(value)) v = value;
  else if (typeof value === 'number') { v = Buffer.alloc(4); v.writeUInt32BE(Math.max(0, Math.min(0xffffffff, Math.floor(value))), 0); }
  else v = Buffer.from(String(value), 'utf8');
  if (v.length > 253) v = v.subarray(0, 253);
  return Buffer.concat([Buffer.from([type, v.length + 2]), v]);
}
function vsa(vendor, type, value) {
  const inner = attr(type, value);
  const head = Buffer.alloc(4); head.writeUInt32BE(vendor, 0);
  return attr(A.VSA, Buffer.concat([head, inner]));
}

// Jibu: Message-Authenticator kwanza (kinga ya Blast-RADIUS), kisha Response Authenticator
function response(req, code, attrs, secret) {
  const ma = Buffer.concat([Buffer.from([A.MESSAGE_AUTHENTICATOR, 18]), Buffer.alloc(16)]);
  const body = Buffer.concat([ma, ...attrs]);
  const len = 20 + body.length;
  const pkt = Buffer.concat([Buffer.from([code, req.id, len >> 8, len & 255]), req.authenticator, body]);
  hmac(secret, pkt).copy(pkt, 22);
  md5(pkt.subarray(0, 4), req.authenticator, pkt.subarray(20), Buffer.from(secret)).copy(pkt, 4);
  return pkt;
}

// ---- kwa majaribio (NAS ya kuigiza)
function request(code, id, attrs, secret, { messageAuth = true } = {}) {
  let auth = code === CODE.ACCOUNTING_REQUEST ? Buffer.alloc(16) : crypto.randomBytes(16);
  const list = attrs.map(([t, v]) => (t === A.USER_PASSWORD ? null : attr(t, v))).filter(Boolean);
  const pw = attrs.find(([t]) => t === A.USER_PASSWORD);
  if (pw) {
    const plain = Buffer.alloc(Math.ceil(Math.max(1, Buffer.byteLength(pw[1])) / 16) * 16);
    Buffer.from(pw[1]).copy(plain);
    const out = Buffer.alloc(plain.length); let prev = auth;
    for (let i = 0; i < plain.length; i += 16) {
      const b = md5(Buffer.from(secret), prev);
      for (let j = 0; j < 16; j++) out[i + j] = plain[i + j] ^ b[j];
      prev = out.subarray(i, i + 16);
    }
    list.unshift(attr(A.USER_PASSWORD, out));
  }
  if (messageAuth && code !== CODE.ACCOUNTING_REQUEST) list.unshift(Buffer.concat([Buffer.from([A.MESSAGE_AUTHENTICATOR, 18]), Buffer.alloc(16)]));
  const body = Buffer.concat(list);
  const len = 20 + body.length;
  const pkt = Buffer.concat([Buffer.from([code, id, len >> 8, len & 255]), auth, body]);
  if (code === CODE.ACCOUNTING_REQUEST) { md5(pkt, Buffer.from(secret)).copy(pkt, 4); auth = pkt.subarray(4, 20); }
  else if (messageAuth) hmac(secret, pkt).copy(pkt, 22);
  return pkt;
}
function verifyResponse(resp, reqAuth, secret) {
  const copy = Buffer.from(resp); reqAuth.copy(copy, 4);
  return md5(copy, Buffer.from(secret)).equals(resp.subarray(4, 20));
}

module.exports = { CODE, A, VENDOR, MT, WISPR, decode, get, str, u32, ip, decryptPap, checkChap, verifyMessageAuth, verifyAccounting, attr, vsa, response, request, verifyResponse };
