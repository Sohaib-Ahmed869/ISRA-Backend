const { createError } = require('./httpError');
const { zonedMidnight } = require('./financialYear');

function parseDate(value, name) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw createError(400, `${name} must be a date`);
  return date;
}

// A plain day (2026-07-01) is a Sydney day; anything else is read as an exact time.
function rangeBound(value, name, { endOfDay = false } = {}) {
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value));
  if (day) {
    const [year, month, date] = day.slice(1).map(Number);
    return zonedMidnight(year, month, date + (endOfDay ? 1 : 0));
  }
  return parseDate(value, name);
}

// ?from= and ?to= as [from, to): `to` is a whole Sydney day, so 2026-12-08 includes that day.
// Both optional (all time).
function dateRange(query) {
  const from = query.from ? rangeBound(query.from, 'from') : undefined;
  const to = query.to ? rangeBound(query.to, 'to', { endOfDay: true }) : undefined;
  return { from, to };
}

module.exports = { parseDate, rangeBound, dateRange };
