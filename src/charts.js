// Grafu bila maktaba ya nje (CSP: script ya ndani tu). Alama zinachorwa kwa HTML + SVG inayonyooka (preserveAspectRatio=none,
// mistari isiyonenepa), maandishi ni HTML ya kawaida ili yasome vizuri kwenye simu. Kila grafu ina: maelezo (legend),
// tooltip ya kugusa/kupitisha kipanya (public/app.js), na jedwali la data kwa wasioona rangi/skrini.
const { money } = require('./util');

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const attr = (o) => esc(JSON.stringify(o));
const pct = (x) => `${Math.round(x * 1000) / 10}%`;

// alama "nzuri" za mhimili: 0, hatua 1/2/2.5/5 x 10^k, takriban 4
function ticks(max) {
  if (!(max > 0)) return { top: 1, list: [0] };
  const raw = max / 4, p = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((k) => k * p).find((s) => s >= raw);
  const top = Math.ceil(max / step) * step;
  const list = []; for (let y = 0; y <= top + 1e-9; y += step) list.push(y);
  return { top, list };
}
const short = (n) => (n >= 1e6 ? `${+(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${+(n / 1e3).toFixed(1)}k` : String(Math.round(n)));

function grid(t, fmt = short) {
  return t.list.map((y) => `<div class="viz-gl${y === 0 ? ' base' : ''}" style="bottom:${pct(y / t.top)}"><span>${esc(fmt(y))}</span></div>`).join('');
}
function table(caption, head, rows) {
  return `<details class="viz-table"><summary>Onyesha kama jedwali</summary><div class="scroll"><table><caption class="sr-only">${esc(caption)}</caption>
    <tr>${head.map((h, i) => `<th${i ? ' class="r"' : ''}>${esc(h)}</th>`).join('')}</tr>
    ${rows.map((r) => `<tr>${r.map((c, i) => `<td${i ? ' class="r"' : ''}>${esc(c)}</td>`).join('')}</tr>`).join('')}</table></div></details>`;
}

// Leo dhidi ya jana: mapato yaliyojilimbikiza saa kwa saa. Mstari wa leo unaishia saa ya sasa.
function todayVsYesterday({ today, yesterday, nowHour }) {
  const cum = (a) => a.reduce((o, x, i) => { o.push((o[i] || 0) + x); return o; }, [0]); // pointi 25: 00:00 .. 24:00
  const T = cum(today).slice(0, nowHour + 2), Y = cum(yesterday);
  const t = ticks(Math.max(T[T.length - 1], Y[24], 1));
  const path = (a) => a.map((v, i) => `${i ? 'L' : 'M'}${(i / 24) * 1000},${300 - (v / t.top) * 300}`).join(' ');
  const end = T.length - 1, endV = T[end];
  const hh = (h) => `${String(h % 24).padStart(2, '0')}:00`;
  const points = Array.from({ length: 24 }, (_, i) => ({
    t: `Hadi saa ${hh(i + 1)}`, x: (i + 1) / 24,
    rows: [...(i + 1 <= end ? [['Leo', money(T[i + 1]), 'a']] : []), ['Jana', money(Y[i + 1]), 'b']],
  }));
  const xl = [0, 6, 12, 18, 24].map((h) => `<span style="left:${pct(h / 24)}">${hh(h)}</span>`).join('');
  return `<figure class="viz" data-viz="${attr({ kind: 'line', points })}" aria-label="Mapato ya leo dhidi ya jana, saa kwa saa">
  <div class="viz-legend"><span class="key a"></span>Leo <b>${esc(money(endV))}</b><span class="key b"></span>Jana muda huu <b>${esc(money(Y[end]))}</b>
    <span class="muted">· jana yote ${esc(money(Y[24]))}</span></div>
  <div class="viz-plot">${grid(t)}
    <svg viewBox="0 0 1000 300" preserveAspectRatio="none" aria-hidden="true">
      <path class="ln b" d="${path(Y)}"/><path class="ln a" d="${path(T)}"/>
    </svg>
    <i class="viz-dot a" style="left:${pct(end / 24)};bottom:${pct(endV / t.top)}"></i>
    <em class="viz-end${end / 24 > 0.8 ? ' r' : ''}" style="left:${pct(end / 24)};bottom:${pct(endV / t.top)}">${esc(money(endV))}</em>
    <div class="viz-hit" style="--n:24">${points.map((_, i) => `<b data-i="${i}"></b>`).join('')}</div>
  </div>
  <div class="viz-x">${xl}</div>
  ${table('Mapato kwa saa', ['Saa', 'Leo (jumla)', 'Jana (jumla)'], points.map((p, i) => [p.t.replace('Hadi saa ', ''), i + 1 <= end ? money(T[i + 1]) : '-', money(Y[i + 1])]))}
</figure>`;
}

// Nguzo za siku (siku 30): leo ina rangi kamili, nyingine rangi hafifu ya hue ile ile
const DAYS = ['Jpi', 'Jtt', 'Jnn', 'Jtn', 'Alh', 'Iju', 'Jms'];
const dname = (d) => { const x = new Date(d); return `${DAYS[x.getUTCDay()]} ${x.getUTCDate()}/${x.getUTCMonth() + 1}`; };
function dailyBars(days, { key, label, fmt, tone }) {
  const t = ticks(Math.max(...days.map((d) => d[key]), 1));
  const points = days.map((d, i) => ({ t: i === days.length - 1 ? `Leo (${dname(d.day)})` : dname(d.day),
    rows: [['Mapato', money(d.amt), key === 'amt' ? 'a' : ''], ['Vocha', String(d.n)], ['Wateja', String(d.customers), key === 'customers' ? 'a' : '']] }));
  const xl = days.map((d, i) => (i % 7 === (days.length - 1) % 7 ? `<span style="left:${pct((i + 0.5) / days.length)}">${i === days.length - 1 ? 'Leo' : esc(dname(d.day).split(' ')[1])}</span>` : '')).join('');
  return `<figure class="viz viz-${tone}" data-viz="${attr({ kind: 'bar', points })}" aria-label="${esc(label)}, siku 30">
  <div class="viz-plot">${grid(t, fmt === 'int' ? (y) => String(Math.round(y)) : short)}
    <div class="viz-bars" style="--n:${days.length}">${days.map((d, i) => `<i class="${i === days.length - 1 ? 'now' : ''}" style="height:${pct(d[key] / t.top)}"></i>`).join('')}</div>
    <div class="viz-hit" style="--n:${days.length}">${days.map((_, i) => `<b data-i="${i}"></b>`).join('')}</div>
  </div>
  <div class="viz-x">${xl}</div>
  ${table(label, ['Siku', 'Mapato', 'Vocha', 'Wateja'], days.map((d) => [dname(d.day), money(d.amt), d.n, d.customers]).reverse())}
</figure>`;
}

// Mgawanyo (kifurushi / kifaa): mistari ya mlalo yenye thamani kando, bila rangi nyingi (hue moja)
function ranked(rows, { empty = 'Bado hakuna mauzo mwezi huu.' } = {}) {
  if (!rows.length) return `<p class="muted small">${esc(empty)}</p>`;
  const max = Math.max(...rows.map((r) => r.amt), 1), total = rows.reduce((a, r) => a + r.amt, 0) || 1;
  return `<ul class="ranked">${rows.map((r) => `<li><span class="nm">${esc(r.name)}</span><span class="vl">${esc(money(r.amt))}<small>${r.n} · ${Math.round((r.amt / total) * 100)}%</small></span>
    <span class="tr"><i style="width:${pct(r.amt / max)}"></i></span></li>`).join('')}</ul>`;
}

module.exports = { todayVsYesterday, dailyBars, ranked, ticks };
