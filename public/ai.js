// Msaidizi wa AI: kutuma ujumbe, kusubiri jibu (kazi inaulizwa kila sekunde chache), na kuthibitisha/kughairi vitendo.
(function () {
  var box = document.getElementById('chat');
  if (!box) return;
  var msgs = document.getElementById('msgs'), form = document.getElementById('ask'), q = document.getElementById('q'), send = document.getElementById('send');
  var csrf = box.getAttribute('data-csrf'), thread = box.getAttribute('data-thread');

  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  // markdown ndogo na salama: maandishi yanalindwa kwanza (esc), kisha **bold**, `code`, ```block```, orodha, vichwa, viungo vya ndani
  function inline(s) {
    return s.replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
      .replace(/(^|[\s(])(\/(?:app|admin|account|ai)(?:\/[\w\-?=&.#%]*)*)/g, '$1<a href="$2">$2</a>');
  }
  function md(text) {
    var parts = String(text).split(/```[a-z]*\n?/), html = '';
    parts.forEach(function (p, i) {
      if (i % 2) { html += '<pre><code>' + esc(p.replace(/\n$/, '')) + '</code></pre>'; return; }
      var lines = esc(p).split('\n'), list = null;
      var close = function () { if (list) { html += '</' + list + '>'; list = null; } };
      var para = [];
      var flush = function () { if (para.length) { html += '<p>' + para.map(inline).join('<br>') + '</p>'; para = []; } };
      lines.forEach(function (l) {
        var m;
        if ((m = l.match(/^\s*[-*•]\s+(.*)$/))) { flush(); if (list !== 'ul') { close(); html += '<ul>'; list = 'ul'; } html += '<li>' + inline(m[1]) + '</li>'; }
        else if ((m = l.match(/^\s*\d+[.)]\s+(.*)$/))) { flush(); if (list !== 'ol') { close(); html += '<ol>'; list = 'ol'; } html += '<li>' + inline(m[1]) + '</li>'; }
        else if ((m = l.match(/^#{1,4}\s+(.*)$/))) { flush(); close(); html += '<h4>' + inline(m[1]) + '</h4>'; }
        else if (!l.trim()) { flush(); close(); }
        else { close(); para.push(l); }
      });
      flush(); close();
    });
    return html;
  }
  function render(el) { el.innerHTML = md(el.textContent); }
  Array.prototype.forEach.call(msgs.querySelectorAll('[data-md="1"]'), render);

  function bottom() { msgs.scrollTop = msgs.scrollHeight; }
  function add(cls, text, isMd) {
    var d = document.createElement('div');
    d.className = 'msg ' + cls;
    if (isMd) d.innerHTML = md(text); else d.textContent = text;
    msgs.appendChild(d); bottom();
    return d;
  }
  function actionCard(a) {
    var d = document.createElement('div');
    d.className = 'msg action pending';
    d.setAttribute('data-action', a.id);
    d.innerHTML = '<b>Kitendo kinachosubiri uthibitisho</b><p>' + esc(a.summary) + '</p>' +
      '<div class="row-btns"><button type="button" class="btn primary small" data-decide="confirm">✓ Thibitisha</button><button type="button" class="btn small" data-decide="cancel">Ghairi</button></div>';
    msgs.appendChild(d); bottom();
  }
  function post(url, body) {
    return fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf, Accept: 'application/json' }, body: JSON.stringify(body), credentials: 'same-origin' })
      .then(function (r) { return r.json().catch(function () { return { ok: false, error: r.status === 403 ? 'Muda wa ukurasa umeisha: onyesha upya ukurasa (refresh).' : 'Hitilafu ya mtandao.' }; }); });
  }
  function busy(on) { send.disabled = on; q.disabled = on; send.textContent = on ? 'Subiri…' : 'Tuma'; }

  function poll(job, wait, tries) {
    fetch('/ai/jobs/' + job, { headers: { Accept: 'application/json' }, credentials: 'same-origin' }).then(function (r) { return r.json(); }).then(function (r) {
      if (r.state === 'running') { wait.textContent = r.progress || 'Inafikiri'; setTimeout(function () { poll(job, wait, 0); }, 1500); return; }
      wait.remove(); busy(false);
      if (!r.ok) { add('err', r.error || 'Hitilafu imetokea.'); return; }
      if (r.threadId) thread = String(r.threadId);
      (r.replies || []).forEach(function (t) { add('ai', t, true); });
      (r.actions || []).forEach(actionCard);
      q.focus();
    }).catch(function () {
      if (tries < 5) { setTimeout(function () { poll(job, wait, tries + 1); }, 3000); return; }
      wait.remove(); busy(false); add('err', 'Mtandao umekatika. Onyesha upya ukurasa kuona jibu.');
    });
  }

  function ask(text) {
    text = String(text || '').trim();
    if (!text) return;
    var intro = msgs.querySelector('.intro'); if (intro) intro.remove();
    add('user', text);
    q.value = ''; busy(true);
    var wait = add('wait', 'Inafikiri');
    post('/ai/chat', { text: text, thread: thread }).then(function (r) {
      if (!r.ok) { wait.remove(); busy(false); add('err', r.error || 'Hitilafu imetokea.'); return; }
      poll(r.job, wait, 0);
    }).catch(function () { wait.remove(); busy(false); add('err', 'Mtandao umekatika. Jaribu tena.'); });
  }

  form.addEventListener('submit', function (e) { e.preventDefault(); ask(q.value); });
  q.addEventListener('keydown', function (e) { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); ask(q.value); } });
  msgs.addEventListener('click', function (e) {
    var idea = e.target.closest('[data-idea]');
    if (idea) { ask(idea.getAttribute('data-idea')); return; }
    var b = e.target.closest('[data-decide]');
    if (!b) return;
    var card = b.closest('[data-action]'), decision = b.getAttribute('data-decide');
    Array.prototype.forEach.call(card.querySelectorAll('button'), function (x) { x.disabled = true; });
    b.textContent = decision === 'confirm' ? 'Inatekeleza…' : 'Inaghairi…';
    post('/ai/actions/' + card.getAttribute('data-action'), { decision: decision }).then(function (r) {
      var btns = card.querySelector('.row-btns'); if (btns) btns.remove();
      var p = document.createElement('p'); p.className = 'res';
      if (!r.ok) { card.className = 'msg action failed'; p.textContent = r.error || 'Hitilafu imetokea.'; card.appendChild(p); return; }
      card.className = 'msg action ' + r.status;
      var label = { done: 'Kimetekelezwa', failed: 'Kimeshindwa', cancelled: 'Kimeghairiwa' }[r.status] || r.status;
      p.innerHTML = '<span class="pill ' + (r.status === 'done' ? 'good' : r.status === 'failed' ? 'bad' : '') + '">' + label + '</span> ' + esc(r.message || '') +
        (r.link ? ' <a href="' + esc(r.link) + '">Fungua →</a>' : '');
      card.appendChild(p);
      if (r.reveal) { var s = document.createElement('p'); s.className = 'reveal'; s.textContent = r.reveal; card.appendChild(s); }
      bottom();
    });
  });
  bottom();
})();
