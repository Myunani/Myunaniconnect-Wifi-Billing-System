// Portal ya WiFi: kulipa kwa simu, kusubiri malipo, na kumpeleka mteja kwenye login ya kifaa
(function () {
  var go = document.querySelector('[data-go]');
  if (go) setTimeout(function () { location.href = go.getAttribute('data-go'); }, 1500);
  var auto = document.querySelector('form[data-auto]');
  if (auto) setTimeout(function () { auto.submit(); }, 1500);

  var form = document.getElementById('wf-pay');
  if (!form || form.hasAttribute('data-off')) return;
  var msg = document.getElementById('wf-msg'), btn = form.querySelector('button');
  var say = function (t, cls) { msg.textContent = t; msg.className = 'wf-msg ' + (cls || ''); };
  form.addEventListener('submit', function (e) {
    e.preventDefault();
    var pkg = form.querySelector('input[name=packageId]:checked');
    btn.disabled = true; say('Inatuma ombi la malipo…');
    fetch('/p/' + form.dataset.code + '/pay', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ packageId: pkg && pkg.value, phone: form.phone.value, network: form.network.value }) })
      .then(function (r) { return r.json(); }).then(function (r) {
        if (!r.ok) { say(r.error || 'Imeshindwa', 'bad'); btn.disabled = false; return; }
        say('Angalia simu yako, weka PIN kuthibitisha malipo…');
        var started = Date.now();
        var poll = function () {
          fetch('/p/status/' + r.reference).then(function (x) { return x.json(); }).then(function (s) {
            if (s.status === 'paid' && s.code) {
              say('Malipo yamepokelewa! Vocha yako ni ' + s.code + '. Inakuunganisha…', 'good');
              var c = document.getElementById('wf-connect'); c.code.value = s.code;
              setTimeout(function () { c.submit(); }, 1500); return;
            }
            if (s.status === 'failed') { say('Malipo hayakufanikiwa. Jaribu tena.', 'bad'); btn.disabled = false; return; }
            if (Date.now() - started > 180000) { say('Muda umeisha. Kama umelipa, wasiliana na mmiliki ukitaja namba ' + r.reference + '.', 'bad'); btn.disabled = false; return; }
            setTimeout(poll, 3000);
          }).catch(function () { setTimeout(poll, 4000); });
        };
        setTimeout(poll, 3000);
      }).catch(function () { say('Mtandao una shida, jaribu tena.', 'bad'); btn.disabled = false; });
  });
})();
