const crypto = require('crypto');

const TZ = process.env.APP_TZ || 'Africa/Dar_es_Salaam';
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // bila 0/O/1/I/L (zinachanganya)

function randomCode(len, alphabet = ALPHABET) {
  const b = crypto.randomBytes(len);
  let s = '';
  for (let i = 0; i < len; i++) s += alphabet[b[i] % alphabet.length];
  return s;
}
const digits = (len) => randomCode(len, '0123456789');
const normCode = (c) => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 24);
const normMac = (m) => {
  const h = String(m || '').replace(/[^0-9a-f]/gi, '').toUpperCase();
  return h.length === 12 ? h.match(/../g).join(':') : '';
};
const int = (v, d = 0) => { const n = parseInt(String(v ?? '').replace(/[, ]/g, ''), 10); return Number.isFinite(n) ? n : d; };

function money(n) { return 'Tsh ' + Number(n || 0).toLocaleString('en-US', { maximumFractionDigits: 0 }); }
function dateTime(d) {
  if (!d) return '-';
  return new Date(d).toLocaleString('en-GB', { timeZone: TZ, day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}
function dateOnly(d) { return d ? new Date(d).toLocaleDateString('en-GB', { timeZone: TZ, day: '2-digit', month: 'short', year: 'numeric' }) : '-'; }
function ago(d) {
  if (!d) return null;
  const s = Math.max(0, (Date.now() - new Date(d)) / 1000);
  if (s < 90) return 'sasa hivi';
  if (s < 3600) return `dakika ${Math.round(s / 60)} zilizopita`;
  if (s < 86400) return `saa ${Math.round(s / 3600)} zilizopita`;
  return `siku ${Math.round(s / 86400)} zilizopita`;
}
function duration(min) {
  if (min % 43200 === 0) return `Mwezi ${min / 43200}`;
  if (min % 10080 === 0) return `Wiki ${min / 10080}`;
  if (min % 1440 === 0) return `Siku ${min / 1440}`;
  if (min % 60 === 0) return `Saa ${min / 60}`;
  return `Dakika ${min}`;
}
function bytes(n) {
  n = Number(n || 0);
  if (n >= 1073741824) return (n / 1073741824).toFixed(2) + ' GB';
  if (n >= 1048576) return (n / 1048576).toFixed(1) + ' MB';
  return Math.round(n / 1024) + ' KB';
}
// byte kwa sekunde -> "2.4 Mbps" / "350 kbps" (kasi inapimwa kwa bit)
function speed(bps) {
  if (bps == null) return '-';
  const b = Number(bps) * 8;
  if (b >= 1e6) return (b / 1e6).toFixed(b >= 1e7 ? 0 : 1) + ' Mbps';
  return Math.round(b / 1e3) + ' kbps';
}
// 0712 345 678 / +255712345678 / 712345678 -> 255712345678 ('' kama si namba ya simu ya TZ)
function phone255(p) {
  let s = String(p || '').replace(/\D/g, '');
  if (/^0[67]\d{8}$/.test(s)) s = '255' + s.slice(1);
  else if (/^[67]\d{8}$/.test(s)) s = '255' + s;
  return /^255[67]\d{8}$/.test(s) ? s : '';
}
const nicePhone = (p) => { const s = phone255(p); return s ? '0' + s.slice(3).replace(/^(\d{3})(\d{3})(\d{3})$/, '$1 $2 $3') : String(p || ''); };

const MONTHS = ['Januari', 'Februari', 'Machi', 'Aprili', 'Mei', 'Juni', 'Julai', 'Agosti', 'Septemba', 'Oktoba', 'Novemba', 'Desemba'];
// 'YYYY-MM-DD' au Date (aina DATE ya Postgres) -> "Machi 2026"
function monthName(m) {
  if (!m) return '';
  const [y, mo] = m instanceof Date ? [m.getFullYear(), m.getMonth()] : [Number(String(m).slice(0, 4)), Number(String(m).slice(5, 7)) - 1];
  return `${MONTHS[mo]} ${y}`;
}

// barua pepe: herufi ndogo, bila nafasi; null kama si sahihi
function email(v) {
  const e = String(v || '').trim().toLowerCase();
  return e.length <= 120 && /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/.test(e) ? e : null;
}

// Ada ya mpangaji kwa maneno: "10%" au "Tsh 20,000 kwa mwezi"
const feeLabel = (t) => (t.billing_mode === 'fixed' ? `${money(t.fixed_fee)} kwa mwezi` : `${Number(t.commission_pct)}% ya mauzo`);

module.exports = { TZ, monthName, email, feeLabel, randomCode, digits, normCode, normMac, int, money, dateTime, dateOnly, ago, duration, bytes, speed, phone255, nicePhone };
