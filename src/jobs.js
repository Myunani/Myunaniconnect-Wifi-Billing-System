// Kazi za nyuma: kuzima vocha zilizoisha, kuuliza malipo yaliyosubiri, ankara za kila mwezi
const vouchers = require('./vouchers');
const pay = require('./pay');
const invoices = require('./invoices');

function every(ms, fn, tag) {
  const run = () => fn().catch((e) => console.error(tag, e.message));
  setTimeout(run, 5000).unref();
  setInterval(run, ms).unref();
}

function start() {
  every(60e3, vouchers.housekeeping, '[vocha]');
  every(30e3, pay.pollPending, '[malipo]');
  every(3600e3, invoices.closeLastMonth, '[ankara]');
}

module.exports = { start };
