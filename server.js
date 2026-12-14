const path = require('node:path');
const { loadEnvFile } = require('./services/env');
loadEnvFile();
const express = require('express');
const { initDb, getDb } = require('./db/database');
const { securityHeaders } = require('./middleware/security');
const { observabilityMiddleware, getObservabilityMetrics } = require('./middleware/observability');
const { logEvent } = require('./services/logger');

const authRoutes = require('./routes/auth');
const expenseRoutes = require('./routes/expenses');
const groupRoutes = require('./routes/groups');
const settlementRoutes = require('./routes/settlements');
const loanRoutes = require('./routes/loans');
const goalRoutes = require('./routes/goals');
const insightRoutes = require('./routes/insights');
const recurringRoutes = require('./routes/recurring');
const notificationRoutes = require('./routes/notifications');
const demoRoutes = require('./routes/demo');
const auditRoutes = require('./routes/audit');
const gmailRoutes = require('./routes/gmail');
const voiceRoutes = require('./routes/voice');
const { attachVoiceRelay } = require('./services/voiceLiveRelay');

const app = express();
const PORT = process.env.PORT || 3000;
const APP_BUILD_ID = '20261214-v52';

app.set('trust proxy', 1);
initDb();

app.use(observabilityMiddleware);
app.use(securityHeaders);
app.use((req, res, next) => {
  res.setHeader('X-LedgerHub-Build', APP_BUILD_ID);
  next();
});
app.use(express.json({ limit: '3mb' }));
app.use(
  express.static(path.join(__dirname, 'public'), {
    setHeaders(res) {
      res.setHeader('Cache-Control', 'no-cache');
    },
  })
);

app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', app: 'LedgerHub' });
});

app.get('/api/health/live', (req, res) => {
  res.json({ status: 'ok', app: 'LedgerHub', ...getObservabilityMetrics() });
});

app.get('/api/health/ready', (req, res) => {
  try {
    const db = getDb();
    const probe = db.prepare('SELECT 1 AS ok').get();
    const migrations = db
      .prepare('SELECT id FROM schema_migrations ORDER BY id DESC LIMIT 1')
      .get();
    if (!probe || probe.ok !== 1) {
      return res.status(503).json({ status: 'not_ready', db: 'failed' });
    }
    return res.json({
      status: 'ready',
      db: 'ok',
      latestMigration: migrations?.id || null,
    });
  } catch (err) {
    return res.status(503).json({ status: 'not_ready', db: 'error' });
  }
});

app.use('/api/auth', authRoutes);
app.use('/api/expenses', expenseRoutes);
app.use('/api/groups', groupRoutes);
app.use('/api/settlements', settlementRoutes);
app.use('/api/loans', loanRoutes);
app.use('/api/goals', goalRoutes);
app.use('/api/insights', insightRoutes);
app.use('/api/recurring', recurringRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/demo', demoRoutes);
app.use('/api/audit', auditRoutes);
app.use('/api/gmail', gmailRoutes);
app.use('/api/voice', voiceRoutes);

app.use((err, req, res, next) => {
  logEvent('error', 'unhandled_error', {
    requestId: req.requestId || null,
    route: req.originalUrl,
    error: err?.message || String(err),
  });
  res.status(500).json({ error: 'Internal server error', requestId: req.requestId || null });
});

app.attachVoiceRelay = attachVoiceRelay;

if (require.main === module) {
  const httpServer = app.listen(PORT, () => {
    logEvent('info', 'server_started', { port: PORT });
  });
  attachVoiceRelay(httpServer);
}

module.exports = app;
