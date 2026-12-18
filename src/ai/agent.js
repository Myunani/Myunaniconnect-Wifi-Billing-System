// Mzunguko wa msaidizi: ujumbe wa mtumiaji -> AI -> zana -> AI ... hadi jibu la mwisho.
// Zana za kusoma zinaendeshwa mara moja. Zana za kuandika zinageuzwa kuwa "kitendo kinachosubiri" (ai_actions) ambacho
// mtumiaji anakithibitisha mwenyewe; confirm() inakitekeleza kwa ruhusa za kikao chake (si za AI).
const { pool } = require('../db');
const providers = require('./providers');
const tools = require('./tools');
const { systemPrompt } = require('./knowledge');
const U = require('../util');

const MAX_STEPS = 10;          // mizunguko ya zana kwa ujumbe mmoja
const MAX_HISTORY = 80;        // historia ikizidi, sehemu ya mwanzo inaachwa (mazungumzo mapya yanapendekezwa)
const ACTION_TTL_MIN = 30;     // kitendo kisipothibitishwa ndani ya dakika 30 kinaisha
const OUT_LIMIT = 14000;

class AgentError extends Error {}

const roleOf = (user) => (user.role === 'admin' ? 'admin' : user.role === 'owner' ? 'owner' : 'staff');
function ctxOf(user, extra = {}) {
  return { user, role: roleOf(user), tenantId: user.role === 'admin' ? null : user.tenant_id, ...extra };
}
const toolDefs = (role) => tools.forRole(role).map((t) => ({ name: t.name, description: t.description + (t.write ? ' [INAHITAJI UTHIBITISHO WA MTUMIAJI]' : ''), schema: t.schema }));

function clip(o) {
  const s = JSON.stringify(o);
  return s.length <= OUT_LIMIT ? o : { truncated: true, data: s.slice(0, OUT_LIMIT) };
}

async function thread(user, id) {
  if (id) {
    const { rows: [t] } = await pool.query('SELECT * FROM ai_threads WHERE id=$1 AND user_id=$2', [id, user.id]);
    if (t) return t;
  }
  const { rows: [t] } = await pool.query('SELECT * FROM ai_threads WHERE user_id=$1 ORDER BY updated_at DESC LIMIT 1', [user.id]);
  if (t) return t;
  return newThread(user);
}
async function newThread(user) {
  const { rows: [t] } = await pool.query('INSERT INTO ai_threads (user_id, tenant_id) VALUES ($1,$2) RETURNING *', [user.id, user.tenant_id || null]);
  return t;
}
const save = (t) => pool.query('UPDATE ai_threads SET messages=$2, updated_at=now() WHERE id=$1', [t.id, JSON.stringify(t.messages)]);

// historia inayotumwa kwa AI: ikiwa ndefu, inaanza kwenye ujumbe wa mtumiaji (si katikati ya mzunguko wa zana)
function window(messages) {
  if (messages.length <= MAX_HISTORY) return messages;
  let i = messages.length - MAX_HISTORY;
  while (i < messages.length && messages[i].role !== 'user') i++;
  return messages.slice(i);
}

async function expireOld() {
  await pool.query(`UPDATE ai_actions SET status='expired', decided_at=now() WHERE status='pending' AND created_at < now() - make_interval(mins => $1)`, [ACTION_TTL_MIN]);
}

// Ujumbe mmoja wa mtumiaji. progress(text) inaitwa AI ikitumia zana (kwa kuonyesha "inaangalia ...").
async function chat({ user, threadId, text, base, radiusIp, brand, progress = () => {} }) {
  text = String(text || '').trim().slice(0, 4000);
  if (!text) throw new AgentError('Andika ujumbe.');
  const ctx = ctxOf(user, { base, radiusIp });
  const t = await thread(user, threadId);
  const now = U.dateTime(new Date());
  t.messages.push({ role: 'user', text: `[${now}, saa za Afrika Mashariki]\n${text}`, display: text, at: new Date().toISOString() });
  const system = systemPrompt(ctx.role, { brand, base });
  const defs = toolDefs(ctx.role);
  const out = { replies: [], actions: [], provider: null };
  try {
    for (let step = 0; step < MAX_STEPS; step++) {
      const r = await providers.turn({ system, history: window(t.messages), tools: defs });
      out.provider = r.provider;
      t.messages.push({ role: 'assistant', text: r.text, calls: r.calls, provider: r.provider, raw: r.raw, at: new Date().toISOString() });
      if (r.text) out.replies.push(r.text);
      if (!r.calls.length) break;
      const results = [];
      for (const c of r.calls) {
        const tl = tools.byName.get(c.name);
        const res = { id: c.id, gid: c.gid, name: c.name };
        if (!tl || !tl.roles.includes(ctx.role)) { results.push({ ...res, output: { error: `Zana "${c.name}" haipatikani kwa mtumiaji huyu.` }, error: true }); continue; }
        progress(`Inatumia: ${c.name}`);
        try {
          if (!tl.write) res.output = clip(await tl.run(ctx, c.input || {}));
          else {
            const prep = await tl.prepare(ctx, c.input || {});
            const { rows: [a] } = await pool.query(`INSERT INTO ai_actions (thread_id, user_id, tenant_id, tool, input, summary) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
              [t.id, user.id, ctx.tenantId, tl.name, JSON.stringify(prep.input), prep.summary]);
            out.actions.push({ id: a.id, summary: prep.summary, status: 'pending' });
            res.output = { status: 'pending_confirmation', action_id: a.id, summary: prep.summary,
              note: 'Bado HAKIJATEKELEZWA. Mtumiaji ameonyeshwa kadi yenye kitufe "Thibitisha".' };
          }
        } catch (e) {
          if (!(e instanceof tools.ToolError)) console.error('[AI zana]', c.name, e.message);
          res.output = { error: e instanceof tools.ToolError ? e.message : 'Hitilafu ya ndani wakati wa kuendesha zana.' };
          res.error = true;
        }
        results.push(res);
      }
      t.messages.push({ role: 'tool', results });
      if (step === MAX_STEPS - 1) out.replies.push('(Nimesimama hapa: kazi ni ndefu. Niambie niendelee.)');
    }
  } catch (e) {
    await save(t);
    if (e instanceof providers.ProviderError) {
      throw new AgentError(e.none
        ? (ctx.role === 'admin' ? 'AI bado haijawashwa: weka ANTHROPIC_API_KEY (au GEMINI_API_KEY / AI2_API_KEY) kwenye /etc/myunani-billing.env kisha washa upya mfumo.' : 'Msaidizi wa AI bado hajawashwa na Myunani Connect.')
        : 'AI haipatikani kwa sasa (watoa huduma wote wameshindwa). Jaribu tena baada ya dakika moja.');
    }
    throw e;
  }
  await save(t);
  return { threadId: t.id, ...out };
}

async function decide({ user, actionId, confirm, base, radiusIp }) {
  await expireOld();
  const ctx = ctxOf(user, { base, radiusIp });
  // kitendo kinachukuliwa mara moja tu: pending -> done/cancelled kwa swali moja (kubofya mara mbili hakukirudii)
  const { rows: [a] } = await pool.query(`UPDATE ai_actions SET status=CASE WHEN $3 THEN 'done' ELSE 'cancelled' END, decided_at=now()
    WHERE id=$1 AND user_id=$2 AND status='pending' RETURNING *`, [actionId, user.id, !!confirm]);
  if (!a) {
    const { rows: [old] } = await pool.query('SELECT status FROM ai_actions WHERE id=$1 AND user_id=$2', [actionId, user.id]);
    throw new AgentError(!old ? 'Kitendo hakipo.' : old.status === 'expired' ? 'Muda wa kitendo hiki umeisha. Muombe msaidizi akiandae upya.' : 'Kitendo hiki tayari kimeshughulikiwa.');
  }
  const tl = tools.byName.get(a.tool);
  let result, note;
  if (!confirm) {
    note = `Mtumiaji AMEGHAIRI kitendo #${a.id} (${a.summary}). Hakijatekelezwa.`;
    result = { status: 'cancelled', message: 'Kitendo kimeghairiwa.' };
  } else if (!tl || !tl.roles.includes(ctx.role) || (ctx.tenantId || null) !== (a.tenant_id || null)) {
    await pool.query("UPDATE ai_actions SET status='failed', result=$2 WHERE id=$1", [a.id, 'Hairuhusiwi']);
    throw new AgentError('Huna ruhusa ya kitendo hiki.');
  } else {
    try {
      const r = await tl.execute(ctx, a.input);
      await pool.query('UPDATE ai_actions SET result=$2, link=$3 WHERE id=$1', [a.id, r.message, r.link || null]);
      note = `Kitendo #${a.id} (${a.summary}) KIMETEKELEZWA: ${r.message}${r.link ? ` Ukurasa: ${r.link}` : ''}`;
      result = { status: 'done', message: r.message, link: r.link || null, reveal: r.reveal || null, tenantName: r.tenantName };
    } catch (e) {
      const msg = e instanceof tools.ToolError || e.name === 'OpsError' ? e.message : 'Hitilafu ya ndani: kitendo hakijakamilika.';
      if (!(e instanceof tools.ToolError)) console.error('[AI kitendo]', a.tool, e.message);
      await pool.query("UPDATE ai_actions SET status='failed', result=$2 WHERE id=$1", [a.id, msg]);
      note = `Kitendo #${a.id} (${a.summary}) KIMESHINDWA: ${msg}`;
      result = { status: 'failed', message: msg };
    }
  }
  const { rows: [t] } = await pool.query('SELECT * FROM ai_threads WHERE id=$1', [a.thread_id]);
  if (t) { t.messages.push({ role: 'note', text: note, at: new Date().toISOString() }); await save(t); }
  return { id: a.id, ...result };
}

// Mazungumzo kwa ajili ya kuonyesha kwenye ukurasa (bila maelezo ya ndani)
async function view(user, threadId) {
  await expireOld();
  const t = await thread(user, threadId);
  const acts = (await pool.query('SELECT id, summary, status, result, link FROM ai_actions WHERE thread_id=$1 ORDER BY id', [t.id])).rows;
  const byId = new Map(acts.map((a) => [a.id, a]));
  const items = [];
  for (const m of t.messages) {
    if (m.role === 'user') items.push({ who: 'user', text: m.display || m.text });
    else if (m.role === 'assistant' && m.text) items.push({ who: 'ai', text: m.text });
    else if (m.role === 'tool') {
      for (const r of m.results) if (r.output && r.output.status === 'pending_confirmation') { const a = byId.get(r.output.action_id); if (a) items.push({ who: 'action', ...a }); }
    }
  }
  return { threadId: t.id, items };
}

module.exports = { chat, decide, view, newThread, AgentError, ctxOf };
