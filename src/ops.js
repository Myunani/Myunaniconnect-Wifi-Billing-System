// Seva: hali ya mfumo (kwa ukurasa wa "Seva" na kwa AI ya admin) na maombi ya kazi za root (backup, sasisha, washa upya).
//
// Mfumo unaendeshwa na mtumiaji "billing" asiye na ruhusa za root, na hakuna shell inayotolewa kwa mtu wala AI.
// Kazi tatu tu zinaruhusiwa: programu inaandika jina la kazi kwenye OPS_DIR/request, systemd (myunani-billing-ops.path)
// inaona faili hilo na kuendesha /usr/local/lib/myunani-billing/ops.sh kama root. Script hiyo inakubali maneno matatu tu
// (backup | update | restart) na kuandika matokeo kwenye OPS_STATUS (faili ambalo programu inaweza kusoma tu).
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { pool } = require('./db');

const OPS = ['backup', 'update', 'restart'];
const LABEL = { backup: 'Backup ya database', update: 'Sasisha mfumo', restart: 'Washa upya mfumo' };
const REQ_DIR = () => process.env.OPS_DIR || '/var/lib/myunani-billing/ops';
const STATUS_FILE = () => process.env.OPS_STATUS || '/var/lib/myunani-billing/ops-status/status.json';
const APP_DIR = path.join(__dirname, '..');
const started = Date.now();

// ---- Makosa ya karibuni (kumbukumbu ya ndani, tangu mfumo ulipowaka): kwa ukurasa wa Seva na uchunguzi wa AI
const errors = [];
// funguo ndefu, namba za simu na barua pepe zinafichwa kabla ya kuhifadhiwa
const redact = (s) => String(s)
  .replace(/[A-Za-z0-9+/_=-]{28,}/g, '[siri]')
  .replace(/\b(255|0)([67]\d)\d{5}(\d{2})\b/g, '$1$2*****$3')
  .replace(/[^\s@]+@[^\s@]+\.[a-z]{2,}/gi, '[barua pepe]');
const origError = console.error.bind(console);
console.error = (...a) => {
  try {
    const text = a.map((x) => (x instanceof Error ? x.stack || x.message : typeof x === 'string' ? x : JSON.stringify(x))).join(' ');
    errors.push({ at: new Date().toISOString(), text: redact(text).slice(0, 500) });
    if (errors.length > 60) errors.shift();
  } catch (e) { /* usizuie ujumbe */ }
  origError(...a);
};
const recentErrors = (n = 20) => errors.slice(-n).reverse();

function run(cmd, args, timeout = 8000) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout, cwd: APP_DIR, env: { ...process.env, HOME: os.tmpdir(), GIT_TERMINAL_PROMPT: '0' } },
      (err, stdout) => resolve(err ? null : String(stdout).trim()));
  });
}
const git = (...a) => run('git', ['-c', `safe.directory=${APP_DIR}`, '-C', APP_DIR, ...a]);

async function version() {
  const line = await git('log', '-1', '--format=%h|%s|%cI');
  if (!line) return { commit: null };
  const [commit, subject, date] = line.split('|');
  return { commit, subject, date };
}

// Toleo jipya lipo GitHub? (ombi la mtandao: linaangaliwa tu linapoombwa)
async function latest() {
  const out = await git('ls-remote', 'origin', 'refs/heads/main');
  return out ? out.split(/\s+/)[0].slice(0, 7) : null;
}

function readStatus() {
  try { return JSON.parse(fs.readFileSync(STATUS_FILE(), 'utf8')); } catch (e) { return null; }
}
// msaidizi wa root (ops.sh + systemd path) amewekwa kwenye seva hii?
const runnerReady = () => fs.existsSync(path.dirname(STATUS_FILE())) && fs.existsSync(REQ_DIR());

async function status({ checkLatest = false } = {}) {
  const out = { at: new Date().toISOString() };
  out.app = { uptime_s: Math.round((Date.now() - started) / 1000), node: process.version, env: process.env.NODE_ENV || 'development', ...(await version()) };
  if (checkLatest) {
    out.app.latest = await latest();
    out.app.update_available = !!(out.app.latest && out.app.commit && out.app.latest !== out.app.commit);
  }
  const mem = { total: os.totalmem(), free: os.freemem() };
  out.machine = { hostname: os.hostname(), load: os.loadavg().map((x) => Math.round(x * 100) / 100), cpus: os.cpus().length,
    mem_used_pct: Math.round((1 - mem.free / mem.total) * 100), mem_total_mb: Math.round(mem.total / 1048576), uptime_s: Math.round(os.uptime()) };
  try {
    const s = fs.statfsSync('/');
    out.machine.disk_used_pct = Math.round((1 - s.bavail / s.blocks) * 100);
    out.machine.disk_free_gb = Math.round((s.bavail * s.bsize) / 1073741824 * 10) / 10;
  } catch (e) { /* hakuna statfs */ }
  try {
    const t0 = Date.now();
    const { rows: [d] } = await pool.query(`SELECT pg_database_size(current_database())::bigint size,
      (SELECT count(*) FROM tenants)::int tenants, (SELECT count(*) FROM devices)::int devices,
      (SELECT count(*) FROM devices WHERE radius_seen_at > now() - interval '15 minutes')::int devices_live,
      (SELECT count(*) FROM sessions WHERE stopped_at IS NULL)::int online,
      (SELECT COALESCE(sum(rate_down),0) FROM sessions WHERE stopped_at IS NULL AND rate_at > now() - interval '11 minutes')::bigint rate_down,
      (SELECT COALESCE(sum(rate_up),0) FROM sessions WHERE stopped_at IS NULL AND rate_at > now() - interval '11 minutes')::bigint rate_up,
      (SELECT count(*) FROM payments WHERE status='pending' AND created_at < now() - interval '15 minutes')::int stuck_payments`);
    out.db = { ok: true, ms: Date.now() - t0, size_mb: Math.round(Number(d.size) / 1048576 * 10) / 10, ...d };
    delete out.db.size;
  } catch (e) { out.db = { ok: false, error: redact(e.message).slice(0, 200) }; }
  out.radius = require('./radius/server').stats();
  out.runner = { installed: runnerReady(), last: readStatus() };
  out.errors_since_start = errors.length;
  return out;
}

class OpsError extends Error { constructor(m) { super(m); this.name = 'OpsError'; } }

// Omba kazi ya root. Inarudisha mara moja; matokeo yanaonekana kwenye status().runner.last
function request(op) {
  if (!OPS.includes(op)) throw new OpsError('Kazi hiyo hairuhusiwi.');
  if (!runnerReady()) throw new OpsError('Msaidizi wa seva bado haujawekwa. Endesha update.sh mara moja kwenye seva (angalia README).');
  const last = readStatus();
  if (last && last.state === 'running' && Date.now() - new Date(last.started_at) < 20 * 60e3) throw new OpsError(`Kazi "${LABEL[last.op] || last.op}" bado inaendelea. Subiri imalize.`);
  const dir = REQ_DIR(), tmp = path.join(dir, `.request-${process.pid}-${Date.now()}`);
  fs.writeFileSync(tmp, op + '\n', { mode: 0o640 });
  fs.renameSync(tmp, path.join(dir, 'request'));
  return { op, label: LABEL[op], requested_at: new Date().toISOString() };
}

module.exports = { OPS, LABEL, status, request, recentErrors, redact, OpsError, readStatus, runnerReady };
