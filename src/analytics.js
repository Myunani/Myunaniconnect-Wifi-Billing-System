// Takwimu za biashara: mapato (vocha zilizoanza kutumika) na wateja (vifaa tofauti vilivyounganishwa).
// tenantId = null -> wapangaji wote (super admin). Siku zinahesabiwa kwa saa za Afrika Mashariki.
const { pool } = require('./db');

const TZ = 'Africa/Dar_es_Salaam';
const DAY = `(now() AT TIME ZONE '${TZ}')::date`;
// mwanzo wa siku/wiki/mwezi kwa saa za TZ, ukirudishwa kama timestamptz
const START = {
  today: `(date_trunc('day', now() AT TIME ZONE '${TZ}') AT TIME ZONE '${TZ}')`,
  yesterday: `((date_trunc('day', now() AT TIME ZONE '${TZ}') - interval '1 day') AT TIME ZONE '${TZ}')`,
  week: `(date_trunc('week', now() AT TIME ZONE '${TZ}') AT TIME ZONE '${TZ}')`,
  month: `(date_trunc('month', now() AT TIME ZONE '${TZ}') AT TIME ZONE '${TZ}')`,
  prevMonth: `((date_trunc('month', now() AT TIME ZONE '${TZ}') - interval '1 month') AT TIME ZONE '${TZ}')`,
};
const scope = (alias, tenantId) => (tenantId == null ? 'TRUE' : `${alias}.tenant_id = ${Number(tenantId)}`);

async function overview(tenantId) {
  const v = scope('v', tenantId), s = scope('s', tenantId);
  // mapato na idadi ya vocha kwa vipindi; "jana_sasa" = jana hadi saa hii (ulinganisho wa haki)
  const sumIn = (from, to) => `COALESCE(sum(v.price) FILTER (WHERE v.activated_at >= ${from}${to ? ` AND v.activated_at < ${to}` : ''}), 0)::bigint`;
  const cntIn = (from, to) => `count(*) FILTER (WHERE v.activated_at >= ${from}${to ? ` AND v.activated_at < ${to}` : ''})::int`;
  const { rows: [m] } = await pool.query(`SELECT
      ${sumIn(START.today)} today, ${cntIn(START.today)} today_n,
      COALESCE(sum(v.price) FILTER (WHERE v.activated_at >= ${START.today} AND v.source='payment'), 0)::bigint today_mobile,
      ${sumIn(START.yesterday, START.today)} yesterday, ${cntIn(START.yesterday, START.today)} yesterday_n,
      ${sumIn(START.yesterday, `now() - interval '1 day'`)} yesterday_so_far,
      ${sumIn(START.week)} week, ${cntIn(START.week)} week_n,
      ${sumIn(`${START.week} - interval '7 days'`, `now() - interval '7 days'`)} prev_week_so_far,
      ${sumIn(START.month)} AS month, ${cntIn(START.month)} month_n,
      ${sumIn(START.prevMonth, `now() - interval '1 month'`)} prev_month_so_far
    FROM vouchers v WHERE ${v} AND v.activated_at >= ${START.prevMonth} - interval '7 days'`);

  // wateja = vifaa tofauti (MAC) vilivyoanza kikao; vikao visivyo na MAC vinahesabiwa kwa vocha
  const who = "COALESCE(s.mac, 'v:' || s.username, 's:' || s.id)";
  const { rows: [c] } = await pool.query(`SELECT
      count(DISTINCT ${who}) FILTER (WHERE s.started_at >= ${START.today})::int today,
      count(DISTINCT ${who}) FILTER (WHERE s.started_at >= ${START.yesterday} AND s.started_at < ${START.today})::int yesterday,
      count(DISTINCT ${who}) FILTER (WHERE s.started_at >= ${START.week})::int week,
      count(DISTINCT ${who}) FILTER (WHERE s.started_at >= ${START.month})::int AS month,
      count(*) FILTER (WHERE s.stopped_at IS NULL)::int online
    FROM sessions s WHERE ${s} AND (s.started_at >= ${START.month} OR s.started_at >= ${START.yesterday} OR s.stopped_at IS NULL)`);

  // kwa saa: leo na jana (saa 0-23)
  const { rows: hrs } = await pool.query(`SELECT (activated_at < ${START.today}) is_y,
      extract(hour FROM activated_at AT TIME ZONE '${TZ}')::int h, sum(price)::bigint amt, count(*)::int n
    FROM vouchers v WHERE ${v} AND activated_at >= ${START.yesterday} GROUP BY 1, 2`);
  const hourly = { today: Array(24).fill(0), yesterday: Array(24).fill(0) };
  hrs.forEach((r) => { hourly[r.is_y ? 'yesterday' : 'today'][r.h] = Number(r.amt); });
  const { rows: [{ h: nowHour }] } = await pool.query(`SELECT extract(hour FROM now() AT TIME ZONE '${TZ}')::int h`);

  // siku 30: mapato, vocha, wateja
  const { rows: days } = await pool.query(`WITH d AS (SELECT generate_series(${DAY} - 29, ${DAY}, interval '1 day')::date AS day)
    SELECT d.day, COALESCE(r.amt, 0)::bigint amt, COALESCE(r.n, 0)::int n, COALESCE(k.n, 0)::int customers FROM d
    LEFT JOIN (SELECT (activated_at AT TIME ZONE '${TZ}')::date AS day, sum(price) amt, count(*) n FROM vouchers v
      WHERE ${v} AND activated_at >= ${START.today} - interval '29 days' GROUP BY 1) r ON r.day = d.day
    LEFT JOIN (SELECT (started_at AT TIME ZONE '${TZ}')::date AS day, count(DISTINCT ${who}) n FROM sessions s
      WHERE ${s} AND started_at >= ${START.today} - interval '29 days' GROUP BY 1) k ON k.day = d.day
    ORDER BY d.day`);

  // mwezi huu: kwa kifurushi na kwa kifaa
  const { rows: packages } = await pool.query(`SELECT p.name, count(*)::int n, sum(v.price)::bigint amt FROM vouchers v
    JOIN packages p ON p.id = v.package_id WHERE ${v} AND v.activated_at >= ${START.month} GROUP BY p.name ORDER BY amt DESC LIMIT 8`);
  const { rows: devices } = await pool.query(`SELECT COALESCE(d.name, 'Bila kifaa') name, count(*)::int n, sum(v.price)::bigint amt FROM vouchers v
    LEFT JOIN devices d ON d.id = v.device_id WHERE ${v} AND v.activated_at >= ${START.month} GROUP BY 1 ORDER BY amt DESC LIMIT 10`);

  const N = (x) => Number(x || 0);
  return {
    revenue: { today: N(m.today), today_mobile: N(m.today_mobile), yesterday: N(m.yesterday), yesterday_so_far: N(m.yesterday_so_far),
      week: N(m.week), prev_week_so_far: N(m.prev_week_so_far), month: N(m.month), prev_month_so_far: N(m.prev_month_so_far) },
    vouchers: { today: m.today_n, yesterday: m.yesterday_n, week: m.week_n, month: m.month_n },
    customers: c,
    hourly, nowHour,
    days: days.map((r) => ({ day: r.day, amt: N(r.amt), n: r.n, customers: r.customers })),
    packages: packages.map((r) => ({ ...r, amt: N(r.amt) })),
    devices: devices.map((r) => ({ ...r, amt: N(r.amt) })),
  };
}

// mabadiliko kwa asilimia (null kama hakuna msingi)
const change = (now, before) => (before > 0 ? Math.round(((now - before) / before) * 100) : null);

module.exports = { overview, change };
