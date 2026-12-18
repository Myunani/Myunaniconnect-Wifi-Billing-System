// Watoa huduma wa AI kwa mpangilio: Claude (Anthropic) -> Gemini (Google) -> Groq (au mtoa huduma yeyote wa mtindo wa OpenAI).
// Mmoja akishindwa (ufunguo, kikomo, msongamano, mtandao), anayefuata anajaribiwa kwa ombi lilelile.
//
// Historia ya mazungumzo inahifadhiwa kwa muundo mmoja (usiotegemea mtoa huduma):
//   { role: 'user', text }
//   { role: 'note', text }                                   taarifa ya mfumo (mf. kitendo kimethibitishwa); inaunganishwa na ujumbe unaofuata
//   { role: 'assistant', text, calls: [{ id, name, input }], provider, raw }   raw = jibu halisi la mtoa huduma (linarudishwa kwake bila kubadilishwa)
//   { role: 'tool', results: [{ id, name, output }] }
//
// Mazingira (/etc/myunani-billing.env):
//   ANTHROPIC_API_KEY  (Claude, wa kwanza)   AI_MODEL (kawaida claude-opus-5-5)   AI_EFFORT (low|medium|high|xhigh|max; kawaida high)
//   GEMINI_API_KEY     (wa pili)              GEMINI_MODEL (hiari)
//   AI2_API_KEY        (wa tatu: Groq)        AI2_BASE_URL (kawaida https://api.groq.com/openai/v1)   AI2_MODEL (hiari)
const Anthropic = require('@anthropic-ai/sdk');

const MODEL = () => process.env.AI_MODEL || 'claude-opus-5-5';
const EFFORT = () => (['low', 'medium', 'high', 'xhigh', 'max'].includes(process.env.AI_EFFORT) ? process.env.AI_EFFORT : 'high');
const GEMINI_BASE = () => (process.env.GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta/models').replace(/\/+$/, '');
// flash kwanza: ni ya haraka na ina kikomo kikubwa kwenye free tier; pro ni polepole (inatumika tu kama nyingine zimekataliwa)
const GEMINI_MODELS = () => [...new Set([process.env.GEMINI_MODEL, 'gemini-2.5-flash', 'gemini-flash-latest', 'gemini-2.5-pro'].filter(Boolean))];
const GEMINI_TIMEOUT = () => Math.min(180, Math.max(15, Number(process.env.GEMINI_TIMEOUT) || 60)) * 1000;
const AI2_BASE = () => (process.env.AI2_BASE_URL || 'https://api.groq.com/openai/v1').replace(/\/+$/, '');
const AI2_MODELS = () => [...new Set([process.env.AI2_MODEL, 'openai/gpt-oss-120b', 'llama-3.3-70b-versatile'].filter(Boolean))];

class ProviderError extends Error {
  constructor(provider, status, message) { super(`${provider}: ${message}`); this.provider = provider; this.status = status; }
}
const short = (s) => String(s || '').replace(/[A-Za-z0-9_-]{30,}/g, '[…]').slice(0, 300);
let seq = 0;
const newId = () => `call_${Date.now().toString(36)}${(seq++).toString(36)}${Math.random().toString(36).slice(2, 8)}`;
const safeId = (id) => String(id || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64) || newId();
const asText = (o) => (typeof o === 'string' ? o : JSON.stringify(o));

// ujumbe wa "note" unaingizwa mwanzoni mwa ujumbe wa mtumiaji unaofuata (historia inabaki ileile kila ombi)
function withNotes(history) {
  const out = [];
  let pending = [];
  for (const m of history) {
    if (m.role === 'note') { pending.push(m.text); continue; }
    if (m.role === 'user' && pending.length) { out.push({ ...m, text: `${pending.map((t) => `[Taarifa ya mfumo] ${t}`).join('\n')}\n\n${m.text}` }); pending = []; continue; }
    out.push(m);
  }
  if (pending.length) out.push({ role: 'user', text: pending.map((t) => `[Taarifa ya mfumo] ${t}`).join('\n') });
  return out;
}

// ---------------------------------------------------------------- Claude
let client = null;
const claudeReady = () => Boolean(process.env.ANTHROPIC_API_KEY);
function claudeClient() {
  if (!client) client = new Anthropic({ timeout: 150_000, maxRetries: 2 });
  return client;
}

function toClaude(history) {
  const msgs = [];
  for (const m of withNotes(history)) {
    if (m.role === 'user') msgs.push({ role: 'user', content: [{ type: 'text', text: m.text }] });
    else if (m.role === 'assistant') {
      if (m.provider === 'claude' && Array.isArray(m.raw)) { msgs.push({ role: 'assistant', content: m.raw }); continue; }
      const content = [];
      if (m.text) content.push({ type: 'text', text: m.text });
      for (const c of m.calls || []) content.push({ type: 'tool_use', id: safeId(c.id), name: c.name, input: c.input || {} });
      if (!content.length) content.push({ type: 'text', text: '…' });
      msgs.push({ role: 'assistant', content });
    } else if (m.role === 'tool') {
      msgs.push({ role: 'user', content: m.results.map((r) => ({ type: 'tool_result', tool_use_id: safeId(r.id), content: asText(r.output), ...(r.error ? { is_error: true } : {}) })) });
    }
  }
  return msgs;
}

async function claude({ system, history, tools }) {
  let res;
  try {
    res = await claudeClient().beta.messages.create({
      model: MODEL(),
      max_tokens: 16000,
      // Claude akikataa ombi kwa sababu za usalama, API inajaribu modeli nyingine ya Claude yenyewe
      betas: ['server-side-fallback-2026-07-01', 'thinking-binding-controls-2026-08-01'],
      fallbacks: 'default',
      thinking: { type: 'adaptive', block_binding: { prefix_mismatch_behavior: 'drop_block' } },
      output_config: { effort: EFFORT() },
      cache_control: { type: 'ephemeral' },
      system: [{ type: 'text', text: system }],
      tools: tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.schema })),
      messages: toClaude(history),
    });
  } catch (e) {
    throw new ProviderError('claude', e.status || 0, short(e.error && e.error.error ? e.error.error.message : e.message));
  }
  if (res.stop_reason === 'refusal') throw new ProviderError('claude', 200, 'refusal');
  const text = res.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();
  const calls = res.content.filter((b) => b.type === 'tool_use').map((b) => ({ id: b.id, name: b.name, input: b.input || {} }));
  return { provider: 'claude', model: res.model, text, calls, raw: res.content, truncated: res.stop_reason === 'max_tokens' };
}

// ---------------------------------------------------------------- Gemini
const geminiReady = () => Boolean(process.env.GEMINI_API_KEY);
function geminiSchema(o) {
  if (Array.isArray(o)) return o.map(geminiSchema);
  if (!o || typeof o !== 'object') return o;
  const out = {};
  for (const [k, v] of Object.entries(o)) if (!['additionalProperties', '$schema'].includes(k)) out[k] = geminiSchema(v);
  return out;
}
function toGemini(history) {
  const contents = [];
  const push = (role, parts) => {
    const last = contents[contents.length - 1];
    if (last && last.role === role) last.parts.push(...parts); else contents.push({ role, parts });
  };
  for (const m of withNotes(history)) {
    if (m.role === 'user') push('user', [{ text: m.text }]);
    else if (m.role === 'assistant') {
      if (m.provider === 'gemini' && Array.isArray(m.raw)) { push('model', m.raw); continue; }
      // zana zilizoitwa na mtoa huduma mwingine zinaelezwa kwa maandishi (Gemini inahitaji saini zake kwa functionCall)
      const t = [m.text, ...(m.calls || []).map((c) => `[Nilitumia zana ${c.name} ${JSON.stringify(c.input || {})}]`)].filter(Boolean).join('\n');
      push('model', [{ text: t || '…' }]);
    } else if (m.role === 'tool') {
      const prev = history[history.indexOf(m) - 1];
      if (prev && prev.provider === 'gemini') push('user', m.results.map((r) => ({ functionResponse: { name: r.name, id: r.gid, response: { result: r.output } } })));
      else push('user', [{ text: m.results.map((r) => `[Matokeo ya zana ${r.name}] ${asText(r.output)}`).join('\n') }]);
    }
  }
  return contents;
}
async function geminiCall(model, body) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), GEMINI_TIMEOUT());
  try {
    const res = await fetch(`${GEMINI_BASE()}/${encodeURIComponent(model)}:generateContent`, {
      method: 'POST', signal: ctl.signal,
      headers: { 'content-type': 'application/json', 'x-goog-api-key': process.env.GEMINI_API_KEY },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new ProviderError('gemini', res.status, short((data.error && data.error.message) || res.statusText));
    return data;
  } catch (e) {
    if (e instanceof ProviderError) throw e;
    throw new ProviderError('gemini', 0, ctl.signal.aborted ? 'timeout' : short(e.message));
  } finally { clearTimeout(timer); }
}
async function gemini({ system, history, tools }) {
  const body = {
    system_instruction: { parts: [{ text: system }] },
    contents: toGemini(history),
    tools: [{ functionDeclarations: tools.map((t) => ({ name: t.name, description: t.description, parametersJsonSchema: geminiSchema(t.schema) })) }],
  };
  let data, lastErr;
  for (const model of GEMINI_MODELS()) {
    try { data = await geminiCall(model, body); break; } catch (e) {
      lastErr = e;
      // muda ukiisha, modeli nyingine ya Google itachelewa pia: mpe mtoa huduma anayefuata badala ya kusubiri tena
      if (e.message.endsWith('timeout')) throw e;
      if (![404, 429, 500, 502, 503, 504, 0].includes(e.status)) throw e;
    }
  }
  if (!data) throw lastErr;
  const cand = (data.candidates || [])[0];
  if (!cand || !cand.content) throw new ProviderError('gemini', 200, `hakuna jibu (${(cand && cand.finishReason) || (data.promptFeedback && data.promptFeedback.blockReason) || '-'})`);
  const parts = cand.content.parts || [];
  const text = parts.filter((p) => p.text && !p.thought).map((p) => p.text).join('').trim();
  const calls = parts.filter((p) => p.functionCall).map((p) => ({ id: newId(), gid: p.functionCall.id, name: p.functionCall.name, input: p.functionCall.args || {} }));
  return { provider: 'gemini', model: data.modelVersion, text, calls, raw: parts, truncated: cand.finishReason === 'MAX_TOKENS' };
}

// ---------------------------------------------------------------- Groq / OpenAI-compatible
const ai2Ready = () => Boolean(process.env.AI2_API_KEY);
function toOpenAI(system, history) {
  const msgs = [{ role: 'system', content: system }];
  for (const m of withNotes(history)) {
    if (m.role === 'user') msgs.push({ role: 'user', content: m.text });
    else if (m.role === 'assistant') {
      const calls = (m.calls || []).map((c) => ({ id: safeId(c.id), type: 'function', function: { name: c.name, arguments: JSON.stringify(c.input || {}) } }));
      msgs.push({ role: 'assistant', content: m.text || (calls.length ? null : '…'), ...(calls.length ? { tool_calls: calls } : {}) });
    } else if (m.role === 'tool') for (const r of m.results) msgs.push({ role: 'tool', tool_call_id: safeId(r.id), content: asText(r.output) });
  }
  return msgs;
}
async function ai2({ system, history, tools }) {
  let lastErr;
  for (const model of AI2_MODELS()) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 90_000);
    try {
      const res = await fetch(`${AI2_BASE()}/chat/completions`, {
        method: 'POST', signal: ctl.signal,
        headers: { 'content-type': 'application/json', authorization: `Bearer ${process.env.AI2_API_KEY}` },
        body: JSON.stringify({ model, max_tokens: 8000, messages: toOpenAI(system, history),
          tools: tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.schema } })) }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new ProviderError('groq', res.status, short((data.error && (data.error.message || data.error)) || res.statusText));
      const ch = (data.choices || [])[0] || {}, msg = ch.message || {};
      const calls = (msg.tool_calls || []).map((c) => {
        let input = {};
        try { input = JSON.parse((c.function && c.function.arguments) || '{}') || {}; } catch (e) { input = { _invalid_json: true }; }
        return { id: safeId(c.id), name: c.function && c.function.name, input };
      });
      return { provider: 'groq', model, text: String(msg.content || '').trim(), calls, raw: null, truncated: ch.finish_reason === 'length' };
    } catch (e) {
      lastErr = e instanceof ProviderError ? e : new ProviderError('groq', 0, ctl.signal.aborted ? 'timeout' : short(e.message));
      if (!(lastErr.status === 404 || (lastErr.status === 400 && /model/i.test(lastErr.message)))) throw lastErr;
    } finally { clearTimeout(timer); }
  }
  throw lastErr;
}

const CHAIN = [
  { name: 'claude', label: 'Claude', ready: claudeReady, call: claude },
  { name: 'gemini', label: 'Gemini', ready: geminiReady, call: gemini },
  { name: 'groq', label: 'Groq', ready: ai2Ready, call: ai2 },
];
const available = () => CHAIN.filter((p) => p.ready()).map((p) => p.label);

// Zamu moja ya AI: anajaribiwa wa kwanza aliye tayari, akishindwa anafuata mwingine
let testHook = null;
async function turn(opts) {
  if (testHook) return testHook(opts);
  const errs = [];
  for (const p of CHAIN) {
    if (!p.ready()) continue;
    try { return await p.call(opts); } catch (e) {
      errs.push(e.message);
      console.error(`[AI] ${p.label} imeshindwa, najaribu anayefuata:`, e.message);
    }
  }
  const err = new ProviderError('all', 0, errs.length ? errs.join(' | ') : 'hakuna ufunguo wa AI');
  err.none = !errs.length;
  throw err;
}

module.exports = { turn, available, ProviderError, toClaude, toGemini, toOpenAI, setTestHook: (fn) => { testHook = fn; }, newId };
