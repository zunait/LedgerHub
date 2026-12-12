/**
 * Timezone-aware date and month utilities using Intl.DateTimeFormat.
 */
function isValidTimeZone(tz) {
  if (typeof tz !== 'string' || !tz.trim() || tz.trim().length > 64) {
    return false;
  }
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz.trim() }).format(new Date());
    return true;
  } catch {
    return false;
  }
}

function normalizeTimeZone(tz) {
  if (isValidTimeZone(tz)) return tz.trim();
  return 'UTC';
}

/**
 * Formats a Date object as YYYY-MM-DD in the user's configured timezone.
 */
function getDateInTimeZone(timeZone = 'UTC', date = new Date()) {
  const safeTz = normalizeTimeZone(timeZone);
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: safeTz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);

  const map = {};
  for (const p of parts) {
    map[p.type] = p.value;
  }
  return `${map.year}-${map.month}-${map.day}`;
}

/**
 * Returns current YYYY-MM string in the user's configured timezone.
 */
function getMonthInTimeZone(timeZone = 'UTC', date = new Date()) {
  return getDateInTimeZone(timeZone, date).slice(0, 7);
}

/**
 * Returns calendar day bounds for a YYYY-MM month relative to the user's timezone.
 */
function getMonthDateBounds(month, timeZone = 'UTC') {
  const [yearNum, monthNum] = String(month).split('-').map(Number);
  const daysInMonth = new Date(Date.UTC(yearNum, monthNum, 0)).getUTCDate();
  const today = getDateInTimeZone(timeZone);
  const currentMonth = today.slice(0, 7);
  const currentDay = Number(today.slice(8, 10));

  let daysElapsed = daysInMonth;
  if (month === currentMonth) {
    daysElapsed = Math.max(1, currentDay);
  } else if (month > currentMonth) {
    daysElapsed = 0;
  }

  return {
    today,
    currentMonth,
    daysInMonth,
    daysElapsed,
  };
}

module.exports = {
  isValidTimeZone,
  normalizeTimeZone,
  getDateInTimeZone,
  getMonthInTimeZone,
  getMonthDateBounds,
};
