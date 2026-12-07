const { TIME_ZONE } = require('../config/constants');
const { createError } = require('./httpError');

// Australian financial year: 1 July to 30 June, in Sydney time. Written as "2025-26".

// Minutes that `zone` is ahead of UTC at `date`.
function offsetMinutes(date, zone = TIME_ZONE) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(date);
  const v = Object.fromEntries(parts.map((part) => [part.type, Number(part.value)]));
  const asUtc = Date.UTC(v.year, v.month - 1, v.day, v.hour, v.minute, v.second);
  return Math.round((asUtc - Math.floor(date.getTime() / 1000) * 1000) / 60000);
}

// The UTC instant of midnight at the start of year/month/day in Sydney (month from 1).
function zonedMidnight(year, month, day, zone = TIME_ZONE) {
  const guess = Date.UTC(year, month - 1, day);
  let utc = guess - offsetMinutes(new Date(guess), zone) * 60000;
  // Daylight saving can move the offset between the guess and the answer.
  const second = guess - offsetMinutes(new Date(utc), zone) * 60000;
  if (second !== utc) utc = second;
  return new Date(utc);
}

// Year, month (1 to 12) and day of `date` in Sydney.
function zonedParts(date, zone = TIME_ZONE) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const v = Object.fromEntries(parts.map((part) => [part.type, Number(part.value)]));
  return { year: v.year, month: v.month, day: v.day };
}

// The year the financial year containing `date` starts in.
function fyStartYear(date = new Date()) {
  const { year, month } = zonedParts(date);
  return month >= 7 ? year : year - 1;
}

const fyLabel = (startYear) => `${startYear}-${String((startYear + 1) % 100).padStart(2, '0')}`;
const fyOf = (date = new Date()) => fyLabel(fyStartYear(date));

// "2025-26" -> { fy, start, end } where end is the first instant of the next financial year.
function parseFy(value) {
  const match = /^(\d{4})-(\d{2})$/.exec(String(value || ''));
  const start = match ? Number(match[1]) : NaN;
  if (!match || (start + 1) % 100 !== Number(match[2])) {
    throw createError(400, 'Financial year must look like 2025-26');
  }
  return {
    fy: fyLabel(start),
    start: zonedMidnight(start, 7, 1),
    end: zonedMidnight(start + 1, 7, 1),
  };
}

// "2025-26" -> "2025 to 26", as shown to people.
const fyDisplay = (fy) => fy.replace('-', ' to ');

// Mongo expression: the financial year label of a date field, in Sydney time.
function fyExpression(field) {
  const parts = { $dateToParts: { date: field, timezone: TIME_ZONE } };
  const startYear = {
    $cond: [{ $gte: [`$$p.month`, 7] }, `$$p.year`, { $subtract: [`$$p.year`, 1] }],
  };
  return {
    $let: {
      vars: { p: parts },
      in: {
        $let: {
          vars: { s: startYear },
          in: {
            $concat: [
              { $toString: '$$s' },
              '-',
              {
                $substrCP: [
                  { $toString: { $add: [{ $mod: [{ $add: ['$$s', 1] }, 100] }, 100] } },
                  1,
                  2,
                ],
              },
            ],
          },
        },
      },
    },
  };
}

module.exports = {
  offsetMinutes,
  zonedMidnight,
  zonedParts,
  fyStartYear,
  fyLabel,
  fyOf,
  parseFy,
  fyDisplay,
  fyExpression,
};
