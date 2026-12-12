const { logEvent } = require('./logger');

const testOutbox = [];

/**
 * Dispatches transactional verification or password-reset messages without leaking tokens to logs.
 */
async function sendTransactionalMessage({ type, toEmail, userId, token }) {
  const isTest = Boolean(process.env.NODE_TEST_CONTEXT) || process.env.NODE_ENV === 'test';
  if (isTest) {
    testOutbox.push({
      type,
      toEmail,
      userId,
      token,
      queuedAt: new Date().toISOString(),
    });
    return { delivered: true, transport: 'test-outbox' };
  }

  const webhookUrl = process.env.MAIL_WEBHOOK_URL;
  if (webhookUrl) {
    const res = await fetch(webhookUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(process.env.MAIL_WEBHOOK_SECRET
          ? { Authorization: `Bearer ${process.env.MAIL_WEBHOOK_SECRET}` }
          : {}),
      },
      body: JSON.stringify({ type, toEmail, userId, token }),
    });
    return { delivered: res.ok, transport: 'webhook' };
  }

  logEvent('info', 'transactional_message_queued', { type, userId, transport: 'noop' });
  return { delivered: true, transport: 'noop' };
}

function getTestOutbox() {
  return testOutbox;
}

function clearTestOutbox() {
  testOutbox.length = 0;
}

module.exports = {
  sendTransactionalMessage,
  getTestOutbox,
  clearTestOutbox,
};
