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
  // chaguo linaloonyesha sehemu husika tu (mf. aina ya ada: asilimia au fixed)
  document.querySelectorAll('select[data-switch]').forEach(function (sel) {
    var form = sel.form;
    var apply = function () { form.querySelectorAll('[data-when]').forEach(function (el) { el.hidden = el.getAttribute('data-when') !== sel.value; }); };
    sel.addEventListener('change', apply); apply();
  });
})();
