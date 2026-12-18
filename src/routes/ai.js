// Msaidizi wa AI (/ai): ukurasa wa mazungumzo kwa admin, mmiliki na muuzaji.
// Jibu la AI linaweza kuchukua dakika: POST /ai/chat inaanzisha kazi na kurudisha mara moja; kivinjari kinauliza
// GET /ai/jobs/:id kila sekunde chache (hakuna ombi refu linalokatwa na nginx).
const express = require('express');
const crypto = require('crypto');
const { rateLimit } = require('express-rate-limit');
const { need } = require('../web');
const agent = require('../ai/agent');
const providers = require('../ai/providers');
const { int } = require('../util');

const router = express.Router();
router.use(need('admin', 'owner', 'staff'));

const base = (req) => String(process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
async function radiusIp(req) {
  if (process.env.RADIUS_PUBLIC_IP) return process.env.RADIUS_PUBLIC_IP;
  try { return (await require('dns').promises.lookup(new URL(base(req)).hostname, { family: 4 })).address; } catch (e) { return '(IP ya seva)'; }
}
const sessionUser = (req) => req.session.user;
const brand = () => process.env.BRAND_NAME || 'Myunani Connect';
// kwa kila mtumiaji: ujumbe 30 kwa dakika 10 (AI ina gharama)
const slow = rateLimit({ windowMs: 10 * 60e3, limit: 30, standardHeaders: true, legacyHeaders: false, keyGenerator: (req) => 'u' + req.session.user.id,
  handler: (req, res) => res.status(429).json({ ok: false, error: 'Ujumbe mwingi mno. Subiri dakika chache.' }) });

// kazi zinazoendelea (kwenye kumbukumbu ya mchakato huu)
const jobs = new Map();
const busy = new Set();
setInterval(() => { const old = Date.now() - 15 * 60e3; for (const [k, j] of jobs) if (j.at < old) jobs.delete(k); }, 60e3).unref();

router.get('/', async (req, res, next) => {
  try {
    const v = await agent.view(sessionUser(req), int(req.query.t) || null);
    res.render('ai', { title: 'Msaidizi wa AI', items: v.items, threadId: v.threadId, ready: providers.available() });
  } catch (e) { next(e); }
});

router.post('/new', async (req, res, next) => {
  try {
    const t = await agent.newThread(sessionUser(req));
    res.redirect('/ai?t=' + t.id);
  } catch (e) { next(e); }
});

router.post('/chat', slow, async (req, res) => {
  const user = sessionUser(req);
  if (busy.has(user.id)) return res.status(409).json({ ok: false, error: 'Subiri jibu la ujumbe uliopita kwanza.' });
  const text = String((req.body && req.body.text) || '').trim();
  if (!text) return res.status(400).json({ ok: false, error: 'Andika ujumbe.' });
  const id = crypto.randomBytes(12).toString('hex');
  const job = { at: Date.now(), user: user.id, state: 'running', progress: 'Inafikiri…' };
  jobs.set(id, job);
  busy.add(user.id);
  const opts = { user, threadId: int(req.body.thread) || null, text, base: base(req), radiusIp: await radiusIp(req), brand: brand(), progress: (p) => { job.progress = p; } };
  agent.chat(opts).then((r) => Object.assign(job, { state: 'done', result: r }))
    .catch((e) => {
      if (!(e instanceof agent.AgentError)) console.error('[AI]', e);
      Object.assign(job, { state: 'error', error: e instanceof agent.AgentError ? e.message : 'Hitilafu imetokea. Jaribu tena.' });
    })
    .finally(() => busy.delete(user.id));
  res.json({ ok: true, job: id });
});

router.get('/jobs/:id', (req, res) => {
  const j = jobs.get(String(req.params.id));
  if (!j || j.user !== sessionUser(req).id) return res.status(404).json({ ok: false, error: 'Kazi haipo.' });
  res.set('Cache-Control', 'no-store');
  if (j.state === 'running') return res.json({ ok: true, state: 'running', progress: j.progress });
  jobs.delete(String(req.params.id));
  if (j.state === 'error') return res.json({ ok: false, state: 'error', error: j.error });
  res.json({ ok: true, state: 'done', ...j.result });
});

router.post('/actions/:id', async (req, res) => {
  try {
    const confirm = req.body && (req.body.decision === 'confirm');
    const r = await agent.decide({ user: sessionUser(req), actionId: int(req.params.id), confirm, base: base(req), radiusIp: await radiusIp(req) });
    if (r.tenantName && req.session.user.tenant_id) req.session.user.tenant_name = r.tenantName;
    res.json({ ok: true, ...r });
  } catch (e) {
    if (!(e instanceof agent.AgentError)) console.error('[AI]', e);
    res.status(e instanceof agent.AgentError ? 400 : 500).json({ ok: false, error: e instanceof agent.AgentError ? e.message : 'Hitilafu imetokea.' });
  }
});

module.exports = router;
