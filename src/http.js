// HTTP(S) kwa routers na watoa huduma za malipo. Routers nyingi zina cheti cha self-signed (insecure: true).
const http = require('http');
const https = require('https');

function request(url, { method = 'GET', headers = {}, body, insecure = false, cookies, timeout = 15000 } = {}) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(url); } catch (e) { return reject(new Error('Anwani si sahihi: ' + url)); }
    if (!/^https?:$/.test(u.protocol)) return reject(new Error('Anwani lazima ianze na http:// au https://'));
    const lib = u.protocol === 'https:' ? https : http;
    const data = body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body));
    const h = { Accept: 'application/json', ...headers };
    if (data !== undefined) { h['Content-Type'] = h['Content-Type'] || 'application/json'; h['Content-Length'] = Buffer.byteLength(data); }
    if (cookies && cookies.size) h.Cookie = [...cookies].map(([k, v]) => `${k}=${v}`).join('; ');
    const req = lib.request(u, { method, headers: h, rejectUnauthorized: !insecure, timeout }, (res) => {
      let buf = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { if (buf.length < 2e6) buf += c; });
      res.on('end', () => {
        if (cookies) for (const c of [].concat(res.headers['set-cookie'] || [])) {
          const [kv] = c.split(';'); const i = kv.indexOf('=');
          if (i > 0) cookies.set(kv.slice(0, i).trim(), kv.slice(i + 1).trim());
        }
        let json; try { json = buf ? JSON.parse(buf) : undefined; } catch (e) { /* si JSON */ }
        resolve({ status: res.statusCode, headers: res.headers, text: buf.slice(0, 500), json });
      });
    });
    req.on('timeout', () => req.destroy(new Error(`Muda umeisha (${u.host})`)));
    req.on('error', reject);
    if (data !== undefined) req.write(data);
    req.end();
  });
}

module.exports = { request };
