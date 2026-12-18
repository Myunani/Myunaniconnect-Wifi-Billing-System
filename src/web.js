// Vitu vya pamoja vya kurasa: kuingia, ruhusa, CSRF, ujumbe wa mara moja
const crypto = require('crypto');

function csrf(req, res, next) {
  if (!req.session.csrf) req.session.csrf = crypto.randomBytes(24).toString('hex');
  res.locals.csrf = req.session.csrf;
  if (['POST', 'PUT', 'DELETE'].includes(req.method)) {
    const tok = (req.body && req.body._csrf) || req.get('x-csrf-token');
    if (!tok || tok !== req.session.csrf) return res.status(403).render('error', { title: 'Ombi batili', message: 'Muda wa fomu umeisha. Rudi nyuma, onyesha upya ukurasa na ujaribu tena.' });
  }
  next();
}

function flash(req, type, text) { req.session.flash = { type, text }; }


function locals(req, res, next) {
  res.locals.user = req.session.user || null;
  res.locals.flash = req.session.flash || null;
  res.locals.path = req.path.replace(/\/+$/, '') || '/'; // njia kamili (mf. /app/devices), kwa kuangazia menyu
  delete req.session.flash;
  next();
}

const need = (...roles) => (req, res, next) => {
  const u = req.session.user;
  if (!u) return res.redirect('/login?next=' + encodeURIComponent(req.originalUrl));
  if (!roles.includes(u.role)) return res.status(403).render('error', { title: 'Hairuhusiwi', message: 'Huna ruhusa ya ukurasa huu.' });
  next();
};

// express-session hutuma vichwa vya redirect kabla kikao hakijahifadhiwa; kivinjari kikifuata haraka,
// ombi linalofuata hukuta kikao cha zamani (kuingia au ujumbe kupotea). Hapa kikao kinahifadhiwa kwanza.
function saveFirst(req, res, next) {
  const redirect = res.redirect.bind(res);
  res.redirect = (...a) => (req.session ? req.session.save((e) => (e ? next(e) : redirect(...a))) : redirect(...a));
  next();
}

class UserError extends Error {}

module.exports = { csrf, flash, saveFirst, locals, need, UserError };
