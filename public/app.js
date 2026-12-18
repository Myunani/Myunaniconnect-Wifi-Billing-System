// Myunani Billing: kunakili, kuthibitisha kufuta, kuchapisha, na hali ya kifaa (live)
(function () {
  document.querySelectorAll('[data-copy]').forEach(function (b) {
    b.addEventListener('click', function () {
      var t = document.getElementById(b.getAttribute('data-copy')).textContent;
      var done = function () { var o = b.textContent; b.textContent = 'Imenakiliwa ✓'; setTimeout(function () { b.textContent = o; }, 1600); };
      if (navigator.clipboard) navigator.clipboard.writeText(t).then(done, function () {}); else { var r = document.createRange(); r.selectNodeContents(document.getElementById(b.getAttribute('data-copy'))); getSelection().removeAllRanges(); getSelection().addRange(r); document.execCommand('copy'); done(); }
    });
  });
  document.querySelectorAll('form[data-confirm]').forEach(function (f) {
    f.addEventListener('submit', function (e) { if (!confirm(f.getAttribute('data-confirm'))) e.preventDefault(); });
  });
  document.querySelectorAll('[data-print]').forEach(function (b) { b.addEventListener('click', function () { print(); }); });

  var box = document.querySelector('[data-status]');
  if (box) {
    var set = function (k, ok, wait) { var el = box.querySelector('[data-k="' + k + '"]'); if (el) el.className = 'st ' + (ok ? 'ok' : wait ? 'wait' : ''); };
    var tick = function () {
      fetch(box.getAttribute('data-status'), { headers: { Accept: 'application/json' } }).then(function (r) { return r.json(); }).then(function (s) {
        set('script', s.script, !s.script);
        set('radius', s.radius, s.script && !s.radius || !box.querySelector('[data-k="script"]') && !s.radius);
        set('portal', s.portal, s.radius && !s.portal);
        var done = box.querySelector('[data-done]'); if (done) done.hidden = !(s.radius && s.portal);
        if (!(s.radius && s.portal)) setTimeout(tick, 4000);
      }).catch(function () { setTimeout(tick, 8000); });
    };
    tick();
  }
  // sehemu inayojisasisha (mf. wateja walio hewani): inasoma ukurasa ule ule na kubadilisha sehemu hiyo tu
  document.querySelectorAll('[data-refresh]').forEach(function (sec) {
    var every = Math.max(10, Number(sec.getAttribute('data-refresh')) || 30) * 1000;
    var tick = function () {
      if (document.hidden) return setTimeout(tick, every);
      fetch(location.href, { headers: { Accept: 'text/html' }, credentials: 'same-origin' }).then(function (r) {
        if (!r.ok || r.redirected) throw 0; return r.text();
      }).then(function (html) {
        var doc = new DOMParser().parseFromString(html, 'text/html');
        var fresh = doc.getElementById(sec.id); if (fresh) { sec.innerHTML = fresh.innerHTML; if (window.__initViz) window.__initViz(sec); }
        document.querySelectorAll('[data-live]').forEach(function (el) {
          var n = doc.querySelector('[data-live="' + el.getAttribute('data-live') + '"]'); if (n) el.textContent = n.textContent;
        });
      }).catch(function () {}).then(function () { setTimeout(tick, every); });
    };
    setTimeout(tick, every);
  });
  // grafu: tooltip ya kugusa/kupitisha kipanya (pointi zimo kwenye data-viz, zimetengenezwa na seva)
  var initViz = function (root) {
    (root || document).querySelectorAll('figure[data-viz]').forEach(function (fig) {
      if (fig._viz) return; fig._viz = 1;
      var d; try { d = JSON.parse(fig.getAttribute('data-viz')); } catch (e) { return; }
      var plot = fig.querySelector('.viz-plot'), hit = fig.querySelector('.viz-hit'); if (!plot || !hit) return;
      var tip = document.createElement('div'); tip.className = 'viz-tip'; tip.hidden = true; tip.setAttribute('role', 'status');
      var cross = document.createElement('div'); cross.className = 'viz-cross'; cross.hidden = true;
      plot.appendChild(cross); plot.appendChild(tip);
      var bars = fig.querySelectorAll('.viz-bars i');
      var esc = function (s) { var x = document.createElement('span'); x.textContent = s; return x.innerHTML; };
      var show = function (i) {
        var p = d.points[i]; if (!p) return;
        var n = d.points.length, x = d.kind === 'line' ? p.x : (i + 0.5) / n;
        tip.innerHTML = '<div class="tt">' + esc(p.t) + '</div>' + p.rows.map(function (r) {
          return '<div class="tr2"><span>' + (r[2] ? '<i class="k ' + r[2] + '"></i>' : '') + esc(r[0]) + '</span><b>' + esc(r[1]) + '</b></div>';
        }).join('');
        // tooltip ndani ya eneo la grafu, kando ya kielekezi (kushoto kikiwa nusu ya kulia)
        tip.style.left = (x * 100) + '%'; tip.style.top = '4px'; tip.classList.toggle('left', x > 0.5); tip.hidden = false;
        if (d.kind === 'line') { cross.style.left = (x * 100) + '%'; cross.hidden = false; }
        bars.forEach(function (b, k) { b.classList.toggle('hl', k === i); });
      };
      var hide = function () { tip.hidden = true; cross.hidden = true; bars.forEach(function (b) { b.classList.remove('hl'); }); };
      hit.addEventListener('mouseover', function (e) { if (e.target.dataset.i) show(+e.target.dataset.i); });
      hit.addEventListener('click', function (e) { if (e.target.dataset.i) show(+e.target.dataset.i); });
      hit.addEventListener('mouseleave', hide);
    });
  };
  initViz(); window.__initViz = initViz;
  // chaguo linaloonyesha sehemu husika tu (mf. aina ya ada: asilimia au fixed)
  document.querySelectorAll('select[data-switch]').forEach(function (sel) {
    var form = sel.form;
    var apply = function () { form.querySelectorAll('[data-when]').forEach(function (el) { el.hidden = el.getAttribute('data-when') !== sel.value; }); };
    sel.addEventListener('change', apply); apply();
  });
  // ---------- Mhariri wa ukurasa wa WiFi: onyesho la moja kwa moja + nembo inayopunguzwa kwenye kivinjari
  var pz = document.querySelector('form[data-portal-form]');
  if (pz) (function () {
    var frame = document.getElementById('pz-frame'), dev = document.getElementById('pz-dev');
    var data = document.getElementById('pz-logo-data'), rm = document.getElementById('pz-logo-remove');
    var timg = document.getElementById('pz-thumb-img'), tph = document.getElementById('pz-thumb-ph');
    var del = document.getElementById('pz-logo-del'), err = document.getElementById('pz-logo-err'), dirty = document.getElementById('pz-dirty');
    var max = +pz.getAttribute('data-max') || 200000, newLogo = null, timer;
    var url = function () {
      var q = new URLSearchParams();
      Array.prototype.forEach.call(pz.elements, function (el) {
        if (!el.name || el.name === '_csrf' || el.name.indexOf('logo_') === 0) return;
        if ((el.type === 'checkbox' || el.type === 'radio') && !el.checked) return;
        q.append(el.name, el.value);
      });
      q.set('live', '1');
      if (rm.value === '1') q.set('nologo', '1');
      if (dev) q.set('device', dev.value);
      return '/app/portal/preview?' + q.toString();
    };
    // nembo mpya (bado haijahifadhiwa) inawekwa moja kwa moja ndani ya onyesho
    var paintLogo = function () {
      var doc = frame.contentDocument; if (!doc || !newLogo) return;
      var im = doc.querySelector('.wf-logo'), b = doc.querySelector('.wf-badge');
      if (im) { im.src = newLogo; im.hidden = false; } if (b) b.hidden = true;
    };
    frame.addEventListener('load', paintLogo);
    var refresh = function () { clearTimeout(timer); timer = setTimeout(function () { frame.src = url(); }, 250); };
    var changed = function () { dirty.hidden = false; refresh(); };
    pz.addEventListener('input', changed); pz.addEventListener('change', function (e) { if (e.target.type !== 'file') changed(); });
    if (dev) dev.addEventListener('change', refresh);
    pz.querySelectorAll('[data-color]').forEach(function (b) {
      b.addEventListener('click', function () { document.getElementById('pz-color').value = b.getAttribute('data-color'); changed(); });
    });
    pz.addEventListener('submit', function () { dirty.hidden = true; window.onbeforeunload = null; });
    window.addEventListener('beforeunload', function (e) { if (!dirty.hidden) { e.preventDefault(); e.returnValue = ''; } });
    var showThumb = function (src) { timg.src = src || ''; timg.hidden = !src; tph.hidden = !!src; del.hidden = !src; };
    del.addEventListener('click', function () { newLogo = null; data.value = ''; rm.value = '1'; showThumb(null); document.getElementById('pz-file').value = ''; changed(); });
    document.getElementById('pz-file').addEventListener('change', function (e) {
      var f = e.target.files[0]; err.hidden = true; if (!f) return;
      if (!/^image\/(png|jpeg|webp)$/.test(f.type)) { err.textContent = 'Chagua picha ya PNG, JPG au WEBP.'; err.hidden = false; return; }
      var img = new Image(), fr = new FileReader();
      fr.onload = function () { img.src = fr.result; };
      img.onerror = function () { err.textContent = 'Picha hii haisomeki.'; err.hidden = false; };
      img.onload = function () {
        // ukubwa wa juu px 256: inatosha kwa skrini za simu, na ni nyepesi kwa mteja ambaye bado hana intaneti
        var s = Math.min(1, 256 / Math.max(img.width, img.height)), c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(img.width * s)); c.height = Math.max(1, Math.round(img.height * s));
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        var out = c.toDataURL('image/webp', 0.86);
        if (out.indexOf('data:image/webp') !== 0) out = c.toDataURL('image/png');
        if (out.length * 0.75 > max) { err.textContent = 'Picha ni kubwa mno hata baada ya kupunguzwa. Jaribu nyingine.'; err.hidden = false; return; }
        newLogo = out; data.value = out; rm.value = '0'; showThumb(out); changed();
      };
      fr.readAsDataURL(f);
    });
  })();
})();
