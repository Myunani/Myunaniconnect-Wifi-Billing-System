// Kamisheni ya Myunani: asilimia ya thamani ya vocha zilizoanza kutumika (mauzo halisi) ndani ya mwezi, saa za Afrika Mashariki.
const { pool } = require('./db');

const TZ = "'Africa/Dar_es_Salaam'";

// Mauzo na ada ya mwezi (month = 'YYYY-MM-01'); tenantId null = wapangaji wote.
// mode 'percent': ada = asilimia ya thamani ya vocha zilizoanza kutumika mwezi huo.
// mode 'fixed': ada = kiasi maalum, kwa mpangaji aliyeidhinishwa kabla mwezi huo haujaisha.
async function sales(month, tenantId = null) {
  const { rows } = await pool.query(`SELECT t.id tenant_id, t.commission_pct pct, t.billing_mode mode, t.fixed_fee,
      (t.approved_at IS NOT NULL AND t.approved_at < ($1::date + interval '1 month') AT TIME ZONE ${TZ}) billable,
      COALESCE(sum(v.price), 0)::int sales, count(v.id)::int vouchers
    FROM tenants t LEFT JOIN vouchers v ON v.tenant_id = t.id AND v.activated_at IS NOT NULL
      AND date_trunc('month', v.activated_at AT TIME ZONE ${TZ}) = $1::date
    WHERE ($2::int IS NULL OR t.id = $2) GROUP BY t.id`, [month, tenantId]);
  return rows.map((r) => ({ ...r, amount: fee(r) }));
}
const fee = (r) => (r.mode === 'fixed' ? (r.billable ? r.fixed_fee : 0) : Math.round((r.sales * Number(r.pct)) / 100));

const thisMonth = async () => (await pool.query(`SELECT to_char(date_trunc('month', now() AT TIME ZONE ${TZ}), 'YYYY-MM-DD') m`)).rows[0].m;
const lastMonth = async () => (await pool.query(`SELECT to_char(date_trunc('month', now() AT TIME ZONE ${TZ}) - interval '1 month', 'YYYY-MM-DD') m`)).rows[0].m;

// Ankara za mwezi uliopita (zinatengenezwa mara moja; zilizopo haziguswi)
async function closeLastMonth() {
  const m = await lastMonth();
  for (const r of await sales(m)) {
    if (r.mode === 'fixed' ? !(r.billable && r.fixed_fee > 0) : !r.vouchers) continue;
    await pool.query(`INSERT INTO invoices (tenant_id, month, sales, vouchers, pct, mode, amount, status)
      VALUES ($1,$2,$3,$4,$5,$6,$7, CASE WHEN $7 = 0 THEN 'waived' ELSE 'due' END) ON CONFLICT (tenant_id, month) DO NOTHING`,
    [r.tenant_id, m, r.sales, r.vouchers, r.mode === 'fixed' ? 0 : r.pct, r.mode, r.amount]);
  }
}

module.exports = { sales, thisMonth, lastMonth, closeLastMonth };
