const UNITS_PER_USD = {
  USD: 1.0,
  BDT: 120.0,
  EUR: 0.92,
  GBP: 0.79,
  INR: 84.5,
  PKR: 278.0,
  CAD: 1.39,
  AUD: 1.54,
  SGD: 1.34,
  MYR: 4.45,
  AED: 3.67,
  SAR: 3.75,
};

const SUPPORTED_CURRENCIES = new Set(Object.keys(UNITS_PER_USD));

/**
 * Validates and normalizes an ISO 4217 currency code supported by LedgerHub.
 */
function normalizeCurrency(code) {
  if (typeof code !== 'string') return null;
  const upper = code.trim().toUpperCase();
  return SUPPORTED_CURRENCIES.has(upper) ? upper : null;
}

/**
 * Returns deterministic integer micro-units per 1 USD (1 USD = 1_000_000 micros).
 */
function getFxMicrosForCurrency(code) {
  const normalized = normalizeCurrency(code) || 'USD';
  return Math.round(UNITS_PER_USD[normalized] * 1_000_000);
}

/**
 * Converts integer minor units between currencies using the stored transaction FX snapshot.
 */
function convertCents(amountCents, fromCurrency, toCurrency, storedFromFxMicros = null) {
  const raw = Math.round(Number(amountCents || 0));
  if (!raw) return 0;

  const fromCode = normalizeCurrency(fromCurrency) || 'USD';
  const toCode = normalizeCurrency(toCurrency) || fromCode;
  if (fromCode === toCode) return raw;

  const fromMicros =
    Number.isInteger(storedFromFxMicros) && storedFromFxMicros > 0
      ? storedFromFxMicros
      : getFxMicrosForCurrency(fromCode);
  const toMicros = getFxMicrosForCurrency(toCode);

  return Math.round((raw * toMicros) / fromMicros);
}

function getAllFxRates() {
  const rates = {};
  for (const code of SUPPORTED_CURRENCIES) {
    rates[code] = {
      unitsPerUsd: UNITS_PER_USD[code],
      fxRateMicros: getFxMicrosForCurrency(code),
    };
  }
  return rates;
}

module.exports = {
  SUPPORTED_CURRENCIES,
  normalizeCurrency,
  getFxMicrosForCurrency,
  convertCents,
  getAllFxRates,
};
