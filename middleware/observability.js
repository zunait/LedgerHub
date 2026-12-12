const crypto = require('node:crypto');
const { logEvent } = require('../services/logger');

const metrics = {
  startedAt: new Date().toISOString(),
  totalRequests: 0,
  serverErrors: 0,
};

/**
 * Attaches a unique requestId header and records structured request/latency logs.
 */
function observabilityMiddleware(req, res, next) {
  const incomingId = req.get('x-request-id');
  const requestId =
    typeof incomingId === 'string' && incomingId.trim().length > 0 && incomingId.trim().length <= 64
      ? incomingId.trim()
      : crypto.randomUUID();

  req.requestId = requestId;
  res.setHeader('X-Request-Id', requestId);

  const startNs = process.hrtime.bigint();
  metrics.totalRequests += 1;

  res.on('finish', () => {
    const durationMs = Number(process.hrtime.bigint() - startNs) / 1e6;
    if (res.statusCode >= 500) {
      metrics.serverErrors += 1;
    }

    if (req.originalUrl.startsWith('/api')) {
      logEvent(res.statusCode >= 500 ? 'error' : 'info', 'http_request', {
        requestId,
        method: req.method,
        route: req.originalUrl.split('?')[0],
        status: res.statusCode,
        durationMs: Number(durationMs.toFixed(2)),
        userId: req.user?.id || null,
      });
    }
  });

  next();
}

function getObservabilityMetrics() {
  return {
    ...metrics,
    uptimeSec: Math.round(process.uptime()),
  };
}

module.exports = {
  observabilityMiddleware,
  getObservabilityMetrics,
};
