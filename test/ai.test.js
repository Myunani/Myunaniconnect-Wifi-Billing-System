// Msaidizi wa AI: ruhusa za zana kwa kila aina ya mtumiaji, na historia kwa kila mtoa huduma (bila mtandao wala database).
const test = require('node:test');
const assert = require('node:assert');
const tools = require('../src/ai/tools');
const P = require('../src/ai/providers');
const ops = require('../src/ops');

test('zana kwa kila aina ya mtumiaji', () => {
  const names = (r) => tools.forRole(r).map((t) => t.name);
  const admin = names('admin'), owner = names('owner'), staff = names('staff');
  assert.ok(admin.includes('server_update') && admin.includes('set_tenant_status'));
  assert.ok(!owner.some((n) => n.startsWith('server_') || n === 'set_tenant_status' || n === 'list_tenants'));
  assert.deepStrictEqual(staff.sort(), ['business_overview', 'create_vouchers', 'customer_messages', 'find_voucher', 'list_packages', 'list_vouchers', 'online_users']);
  for (const t of tools.all) {
    assert.strictEqual(t.schema.type, 'object', t.name);
    if (t.write) assert.ok(typeof t.prepare === 'function' && typeof t.execute === 'function', t.name);
    else assert.ok(typeof t.run === 'function', t.name);
  }
});

const history = [
  { role: 'user', text: 'habari' },
  { role: 'assistant', provider: 'claude', text: 'sawa', calls: [{ id: 'toolu_1', name: 'list_packages', input: {} }],
    raw: [{ type: 'thinking', thinking: '', signature: 's' }, { type: 'text', text: 'sawa' }, { type: 'tool_use', id: 'toolu_1', name: 'list_packages', input: {} }] },
  { role: 'tool', results: [{ id: 'toolu_1', name: 'list_packages', output: { packages: [] } }] },
  { role: 'assistant', provider: 'groq', text: '', calls: [{ id: 'call.x/1', name: 'create_vouchers', input: { package_id: 1, count: 2 } }] },
  { role: 'tool', results: [{ id: 'call.x/1', name: 'create_vouchers', output: { status: 'pending_confirmation' } }] },
  { role: 'assistant', provider: 'groq', text: 'Bonyeza Thibitisha', calls: [] },
  { role: 'note', text: 'Kitendo #1 KIMETEKELEZWA' },
  { role: 'user', text: 'asante' },
];

test('Claude: jibu lake linarudishwa bila kubadilishwa, la wengine linageuzwa', () => {
  const m = P.toClaude(history);
  assert.strictEqual(m[1].content[0].type, 'thinking');
  assert.deepStrictEqual(m[3].content, [{ type: 'tool_use', id: 'callx1', name: 'create_vouchers', input: { package_id: 1, count: 2 } }]);
  assert.strictEqual(m[4].content[0].tool_use_id, 'callx1');
  const last = m[m.length - 1].content[0].text;
  assert.ok(last.startsWith('[Taarifa ya mfumo] Kitendo #1 KIMETEKELEZWA') && last.endsWith('asante'));
  // historia ileile inatoa maombi yaleyale (append-only, kwa prompt cache na thinking blocks)
  assert.deepStrictEqual(P.toClaude(history), m);
});

test('Gemini: zana za watoa huduma wengine zinaelezwa kwa maandishi', () => {
  const c = P.toGemini(history);
  assert.ok(c.every((x, i) => i === 0 || x.role !== c[i - 1].role), 'roles zinapishana');
  assert.ok(JSON.stringify(c).includes('[Nilitumia zana create_vouchers'));
  assert.ok(!JSON.stringify(c).includes('functionCall'));
});

test('OpenAI/Groq: tool_calls na majibu ya zana', () => {
  const m = P.toOpenAI('sys', history);
  assert.strictEqual(m[0].role, 'system');
  const a = m.find((x) => x.tool_calls && x.tool_calls[0].function.name === 'create_vouchers');
  assert.strictEqual(JSON.parse(a.tool_calls[0].function.arguments).count, 2);
  assert.ok(m.some((x) => x.role === 'tool' && x.tool_call_id === 'callx1'));
});

test('makosa ya seva yanaficha siri', () => {
  const s = ops.redact('key sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA simu 255712345678 mail juma@example.com');
  assert.ok(!s.includes('AAAAAAAAAAAA') && !s.includes('juma@example.com') && !s.includes('255712345678'), s);
});
