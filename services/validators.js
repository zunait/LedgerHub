const { getMonthInTimeZone } = require('./time');

const MONTH_REGEX = /^\d{4}-(0[1-9]|1[0-2])$/;
const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Parses a positive safe integer from a route param, query string, or JSON number.
 * Returns null if missing, non-numeric, zero, negative, or non-integer.
 */
function parsePositiveInt(raw) {
  if (typeof raw === 'number') {
    return Number.isSafeInteger(raw) && raw > 0 ? raw : null;
  }
  const str = String(raw ?? '').trim();
  if (!/^\d+$/.test(str)) return null;
  const num = Number(str);
  return Number.isSafeInteger(num) && num > 0 ? num : null;
}

/**
 * Checks whether a value is a valid YYYY-MM calendar month string.
 */
function isValidMonth(value) {
  return typeof value === 'string' && MONTH_REGEX.test(value);
}

/**
 * Checks whether a value is a real calendar date formatted as YYYY-MM-DD.
 */
function isValidDate(value) {
  if (typeof value !== 'string' || !DATE_REGEX.test(value)) {
    return false;
  }
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

/**
 * Resolves an optional YYYY-MM query/body parameter, defaulting to today's month
 * in the user's configured timezone.
 */
function resolveMonthQuery(rawMonth, timezone = 'UTC') {
  if (rawMonth === undefined || rawMonth === '') {
    return { month: getMonthInTimeZone(timezone), error: null };
  }
  if (!isValidMonth(rawMonth)) {
    return { month: null, error: 'Invalid month format. Expected YYYY-MM' };
  }
  return { month: rawMonth, error: null };
}

module.exports = {
  parsePositiveInt,
  isValidMonth,
  isValidDate,
  resolveMonthQuery,
};
