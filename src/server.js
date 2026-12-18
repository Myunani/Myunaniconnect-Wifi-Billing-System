require('dotenv').config();
require('./ops'); // kumbukumbu ya makosa ya karibuni (ukurasa wa Seva) ianze mapema
const path = require('path');
const express = require('express');
const session = require('express-session');
const PgSession = require('connect-pg-simple')(session);
const helmet = require('helmet');
const compression = require('compression');
const bcrypt = require('bcryptjs');
const { pool, migrate } = require('./db');
const web = require('./web');
const util = require('./util');

const isProd = process.env.NODE_ENV === 'production';
if (isProd && (process.env.SESSION_SECRET || '').length < 32) {
  console.error('Weka SESSION_SECRET (herufi 32 au zaidi) kabla ya kuendesha production.');
  process.exit(1);
}

const app = express();
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, '..', 'views'));
app.set('trust proxy', 1);
app.disable('x-powered-by');
const assetV = require('crypto').createHash('sha1').update(String(Date.now())).digest('hex').slice(0, 8);
Object.assign(app.locals, { ...util, assetV, brand: process.env.BRAND_NAME || 'Myunani Connect', LABEL: require('./vendors').LABEL });

app.use(helmet({
  contentSecurityPolicy: { directives: { 'script-src': ["'self'"], 'img-src': ["'self'", 'data:'], 'form-action': ["'self'"], 'frame-ancestors': ["'none'"] } },
  strictTransportSecurity: isProd ? { maxAge: 31536000 } : false,
}));
app.use(compression());
app.use((req, res, next) => { if (!/\.(css|js|svg|png|webp|ico)$/.test(req.path)) res.set('Cache-Control', 'no-store'); next(); });
app.use(express.static(path.join(__dirname, '..', 'public'), { setHeaders: (res) => res.set('Cache-Control', res.req.query.v ? 'public, max-age=31536000, immutable' : 'no-cache') }));
// nembo ya portal inakuja kama picha ndogo ndani ya fomu: kikomo kikubwa zaidi kwa njia hii tu
app.post('/app/portal', express.urlencoded({ extended: false, limit: '400kb' }));
app.use(express.urlencoded({ extended: false, limit: '100kb' }));
app.use(express.json({ limit: '100kb' }));
app.get('/ping', (req, res) => res.type('text').send('pong'));
// Maombi ya kivinjari yanayokwenda sambamba na kuingia yasiguse kikao: jibu lao lingerudisha kuki ya kikao cha zamani
app.get(['/favicon.ico', '/apple-touch-icon.png', '/apple-touch-icon-precomposed.png', '/robots.txt'], (req, res) =>
  (req.path === '/robots.txt' ? res.type('text').send('User-agent: *\nDisallow: /app\nDisallow: /admin\nDisallow: /p/\nDisallow: /setup/\n') : res.redirect(301, '/logo.webp')));

// Portal ya wateja wa WiFi, script za kuweka vifaa na webhook za malipo: hakuna session wala CSRF
app.use(require('./routes/portal'));
// faili lisilokuwepo (mf. .png, .js) linajibiwa hapa, kabla ya kikao
app.use((req, res, next) => (req.method === 'GET' && /\.[a-z0-9]{2,5}$/i.test(req.path) ? res.status(404).type('text').send('Haipo') : next()));

app.use(session({
  store: new PgSession({ pool, createTableIfMissing: true }),
  secret: process.env.SESSION_SECRET || 'dev-secret-change-me',
  name: isProd ? '__Host-mb.sid' : 'mb.sid',
  resave: false, saveUninitialized: false, rolling: true,
  cookie: { httpOnly: true, sameSite: 'lax', secure: isProd, maxAge: 8 * 3600e3 },
}));
app.use(web.saveFirst);
app.use(web.locals);
app.use(web.csrf);
app.use(require('./routes/public'));
app.use('/app', require('./routes/app'));
app.use('/admin', require('./routes/admin'));
app.use('/ai', require('./routes/ai'));

app.use((req, res) => res.status(404).render('error', { title: 'Haipatikani', message: 'Ukurasa haupo.' }));
app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).render('error', { title: 'Hitilafu', message: 'Kuna hitilafu imetokea. Jaribu tena.' });
});

// Admin wa kwanza kutoka env (ADMIN_EMAIL + ADMIN_PASSWORD). Kama admin yupo bila barua pepe (toleo la zamani
// lililoingia kwa simu), anapewa ADMIN_EMAIL ili aingie kwa barua pepe.
async function bootstrapAdmin() {
  const em = util.email(process.env.ADMIN_EMAIL), pw = process.env.ADMIN_PASSWORD;
  if (!em) return;
  const { rows: admins } = await pool.query("SELECT id, email FROM users WHERE role='admin' ORDER BY id");
  if (admins.length) {
    if (!admins.some((a) => a.email)) {
      const r = await pool.query('UPDATE users SET email=$2 WHERE id=$1 AND NOT EXISTS (SELECT 1 FROM users WHERE email=$2)', [admins[0].id, em]);
      if (r.rowCount) console.log('Admin sasa anaingia kwa barua pepe:', em);
    }
    return;
  }
  if (!pw) return;
  await pool.query("INSERT INTO users (role, name, email, phone, password_hash) VALUES ('admin', 'Myunani Admin', $1, $2, $3) ON CONFLICT DO NOTHING",
    [em, util.phone255(process.env.ADMIN_PHONE), await bcrypt.hash(pw, 11)]);
  console.log('Admin wa kwanza ameundwa:', em);
}

async function main() {
  await migrate();
  await bootstrapAdmin();
  const port = Number(process.env.PORT || 3000);
  app.listen(port, process.env.HOST || undefined, () => console.log(`Myunani Billing: http://${process.env.HOST || 'localhost'}:${port}`));
  if (process.env.RADIUS_ENABLED !== 'false') require('./radius/server').start();
  require('./jobs').start();
}
if (require.main === module) main().catch((e) => { console.error('Imeshindwa kuanza:', e.message); process.exit(1); });

module.exports = { app, main };
