const REDACT_KEYS = new Set([
  'password',
  'current_password',
  'new_password',
  'password_hash',
  'token',
  'csrf_token',
  'cookie',
  'authorization',
  'hf_api_token',
]);

/**
 * Recursively strips sensitive credential fields from log metadata.
 */
function redactMeta(value, depth = 0) {
  if (depth > 4 || value === null || value === undefined) return value;
  if (typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((item) => redactMeta(item, depth + 1));

  const cleaned = {};
  for (const [key, val] of Object.entries(value)) {
    if (REDACT_KEYS.has(key.toLowerCase())) {
      cleaned[key] = '[REDACTED]';
    } else {
      cleaned[key] = redactMeta(val, depth + 1);
    }
  }
  return cleaned;
}

/**
 * Emits a structured single-line JSON log entry without leaking secrets or tokens.
 */
function logEvent(level, message, meta = {}) {
  const isTest = Boolean(process.env.NODE_TEST_CONTEXT) || process.env.NODE_ENV === 'test';
  if (isTest && process.env.LOG_HTTP !== '1' && level !== 'error') {
    return;
  }

  const entry = {
    timestamp: new Date().toISOString(),
    level,
    message,
    ...redactMeta(meta),
  };
  const line = JSON.stringify(entry);
  if (level === 'error') {
    console.error(line);
  } else {
    console.log(line);
  }
}

module.exports = {
  logEvent,
  redactMeta,
};
