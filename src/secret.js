// Siri (RADIUS secret za vifaa, funguo za malipo za wapangaji) zinafungwa kwa AES-256-GCM kabla ya kuingia database,
// hivyo backup au mtu anayesoma database haoni siri hizo. Ufunguo: SEAL_KEY (au SESSION_SECRET).
const crypto = require('crypto');

const key = () => crypto.createHash('sha256')
  .update('myunani-billing:' + (process.env.SEAL_KEY || process.env.SESSION_SECRET || 'dev-secret-change-me')).digest();

function seal(obj) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const data = Buffer.concat([c.update(JSON.stringify(obj || {}), 'utf8'), c.final()]);
  return ['v1', iv.toString('base64url'), c.getAuthTag().toString('base64url'), data.toString('base64url')].join('.');
}

function open(txt) {
  try {
    const [v, iv, tag, data] = String(txt || '').split('.');
    if (v !== 'v1') return {};
    const d = crypto.createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64url'));
    d.setAuthTag(Buffer.from(tag, 'base64url'));
    return JSON.parse(Buffer.concat([d.update(Buffer.from(data, 'base64url')), d.final()]).toString('utf8'));
  } catch (e) { return {}; } // ufunguo umebadilika: password iwekwe upya
}

module.exports = { seal, open };
