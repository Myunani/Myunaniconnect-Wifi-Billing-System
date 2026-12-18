// Muonekano wa portal ya WiFi ambao mmiliki anaubadilisha: maandishi, mandhari, sehemu za kuonyesha na nembo.
// Kila thamani inakaguliwa hapa (inatumika kuhifadhi na kwa onyesho la moja kwa moja), kwa hiyo template inapokea data safi tu.
const THEMES = ['light', 'dark'];
const HEADERS = ['plain', 'banner'];
const SHAPES = ['round', 'square'];
const DEF = { welcome: '', notice: '', footer: '', theme: 'light', header: 'banner', shape: 'round', show_pay: true, show_voucher: true, show_help: true, show_phone: true };

const txt = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
const pick = (v, list, d) => (list.includes(v) ? v : d);
const color = (v) => (/^#[0-9a-f]{6}$/i.test(v || '') ? String(v).toUpperCase() : null);

// src: fomu (checkbox ikikosekana = imezimwa) au JSON iliyohifadhiwa (thamani isiyokuwepo = chaguo-msingi)
function normalize(src, fromForm) {
  const s = src || {};
  const bool = (k) => (fromForm ? s[k] === '1' || s[k] === 'on' : s[k] === undefined ? DEF[k] : !!s[k]);
  const o = {
    welcome: txt(s.welcome, 140), notice: txt(s.notice, 240), footer: txt(s.footer, 120),
    theme: pick(s.theme, THEMES, DEF.theme), header: pick(s.header, HEADERS, DEF.header), shape: pick(s.shape, SHAPES, DEF.shape),
    show_pay: bool('show_pay'), show_voucher: bool('show_voucher'), show_help: bool('show_help'), show_phone: bool('show_phone'),
  };
  // mteja lazima awe na njia ya kuingia: vocha haiwezi kufichwa pamoja na malipo
  if (!o.show_pay && !o.show_voucher) o.show_voucher = true;
  return o;
}

// Nembo: picha ndogo (kivinjari kinaipunguza kwanza). Tunakubali PNG/JPEG/WEBP tu, kwa kuangalia baiti za mwanzo, si jina la faili.
const MAX_LOGO = 200 * 1024;
function sniff(buf) {
  if (buf.length > 8 && buf[0] === 0x89 && buf.toString('ascii', 1, 4) === 'PNG') return 'image/png';
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length > 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}
function logoFromDataUrl(s) {
  const m = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(s || ''));
  if (!m) throw new Error('Picha ya nembo si sahihi. Tumia PNG, JPG au WEBP.');
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length > MAX_LOGO) throw new Error('Nembo ni kubwa mno (zaidi ya KB 200).');
  const type = sniff(buf);
  if (!type) throw new Error('Faili hili si picha ya PNG, JPG au WEBP.');
  return { buf, type };
}

module.exports = { DEF, THEMES, HEADERS, SHAPES, normalize, color, txt, logoFromDataUrl, sniff, MAX_LOGO };
