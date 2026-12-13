const net = require('node:net');
const tls = require('node:tls');
const crypto = require('node:crypto');
const { logEvent } = require('./logger');

const testOutbox = [];

function getMailerStatus() {
  if (process.env.RESEND_API_KEY) {
    return { configured: true, transport: 'resend' };
  }
  if (process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS) {
    return { configured: true, transport: 'smtp' };
  }
  if (process.env.MAIL_WEBHOOK_URL) {
    return { configured: true, transport: 'webhook' };
  }
  return { configured: false, transport: 'unconfigured' };
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function buildEmailContent({ type, token, baseUrl }) {
  const cleanBase = (baseUrl || process.env.APP_BASE_URL || 'http://127.0.0.1:3000').replace(/\/+$/, '');
  if (type === 'signup-otp') {
    const subject = `Your LedgerHub verification code: ${token}`;
    const text = `Welcome to LedgerHub!\n\nYour 6-digit account verification code is: ${token}\n\nEnter this code on the Create Account screen to verify your email and finish signing up. This code expires in 15 minutes.`;
    const html = `
  <div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;max-width:520px;margin:24px auto;padding:24px;border:1px solid #d5e1dd;border-radius:16px;background:#ffffff;color:#0f2420;">
    <div style="font-weight:800;font-size:18px;color:#0B4F46;margin-bottom:12px;">LedgerHub</div>
    <h2 style="margin:0 0 10px 0;font-size:20px;">Verify your email address</h2>
    <p style="margin:0 0 18px 0;line-height:1.55;color:#415853;font-size:14px;">Enter this 6-digit verification code in LedgerHub to finish creating your account. It expires in 15 minutes.</p>
    <div style="padding:16px 20px;border-radius:12px;background:#f4f8f6;border:1px solid #cfe0db;font-family:monospace;font-size:28px;font-weight:800;letter-spacing:8px;text-align:center;color:#0B4F46;">
      ${escapeHtml(token)}
    </div>
    <p style="margin:16px 0 0 0;font-size:12px;color:#6c807b;">If you did not request this code, you can ignore this email safely.</p>
  </div>`.trim();
    return { subject, text, html };
  }

  const isVerify = type === 'verify-email';
  const subject = isVerify
    ? 'Verify your LedgerHub email address'
    : 'Reset your LedgerHub password';
  const actionUrl = isVerify
    ? `${cleanBase}/?verify_token=${encodeURIComponent(token)}`
    : `${cleanBase}/?reset_token=${encodeURIComponent(token)}`;
  const actionLabel = isVerify ? 'Verify Email Now' : 'Reset Password Now';
  const heading = isVerify ? 'Confirm your email' : 'Password reset request';
  const intro = isVerify
    ? 'Click the button below or paste your verification code in LedgerHub -> More -> Verify Email. This token expires in 15 minutes.'
    : 'Click the button below or paste this reset code into the LedgerHub password recovery form. This token expires in 15 minutes.';

  const text = `${heading}\n\n${intro}\n\nToken: ${token}\nDirect link: ${actionUrl}\n\nIf you did not request this, you can safely ignore this email.`;
  const html = `
  <div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;max-width:520px;margin:24px auto;padding:24px;border:1px solid #d5e1dd;border-radius:16px;background:#ffffff;color:#0f2420;">
    <div style="font-weight:800;font-size:18px;color:#0B4F46;margin-bottom:12px;">LedgerHub</div>
    <h2 style="margin:0 0 10px 0;font-size:20px;">${escapeHtml(heading)}</h2>
    <p style="margin:0 0 18px 0;line-height:1.55;color:#415853;font-size:14px;">${escapeHtml(intro)}</p>
    <p style="margin:0 0 18px 0;">
      <a href="${escapeHtml(actionUrl)}" style="display:inline-block;padding:11px 20px;border-radius:999px;background:#0B4F46;color:#ffffff;text-decoration:none;font-weight:700;font-size:14px;">${escapeHtml(actionLabel)}</a>
    </p>
    <div style="padding:12px 14px;border-radius:10px;background:#f4f8f6;border:1px solid #d5e1dd;font-family:monospace;font-size:13px;word-break:break-all;color:#071A17;">
      ${escapeHtml(token)}
    </div>
    <p style="margin:16px 0 0 0;font-size:12px;color:#6c807b;">If you did not request this email, you can ignore it safely.</p>
  </div>`.trim();

  return { subject, text, html };
}

function createSmtpSession(socket) {
  let buffer = '';
  let waiter = null;

  const tryResolve = () => {
    if (!waiter) return;
    const lines = buffer.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (/^\d{3} /.test(line)) {
        const consumed = lines.slice(0, i + 1).join('\r\n');
        const rest = lines.slice(i + 1).join('\r\n');
        buffer = rest;
        const { resolve } = waiter;
        waiter = null;
        resolve({ code: Number(line.slice(0, 3)), raw: consumed.trim() });
        return;
      }
    }
  };

  socket.on('data', (chunk) => {
    buffer += chunk.toString('utf8');
    tryResolve();
  });
  socket.on('error', (err) => {
    if (waiter) {
      const { reject } = waiter;
      waiter = null;
      reject(err);
    }
  });
  socket.on('timeout', () => {
    if (waiter) {
      const { reject } = waiter;
      waiter = null;
      reject(new Error('SMTP connection timed out'));
    }
  });

  const nextResponse = () =>
    new Promise((resolve, reject) => {
      waiter = { resolve, reject };
      tryResolve();
    });

  const command = async (cmd, expectedCodes) => {
    if (cmd !== null) {
      socket.write(`${cmd}\r\n`);
    }
    const resp = await nextResponse();
    const allowed = Array.isArray(expectedCodes) ? expectedCodes : [expectedCodes];
    if (!allowed.includes(resp.code)) {
      throw new Error(`SMTP unexpected reply ${resp.code}: ${resp.raw}`);
    }
    return resp;
  };

  return { command, socket };
}

function encodeBase64(val) {
  return Buffer.from(String(val), 'utf8').toString('base64');
}

function dotStuff(str) {
  return String(str).replace(/\r?\n/g, '\r\n').replace(/^\./gm, '..');
}

function extractEmailAddress(raw) {
  const match = String(raw || '').match(/<([^>]+)>/);
  return (match ? match[1] : String(raw || '')).trim();
}

async function sendViaSmtp({ toEmail, subject, text, html }) {
  const host = String(process.env.SMTP_HOST || '').trim();
  const port = Number(process.env.SMTP_PORT || 465);
  const secure = process.env.SMTP_SECURE ? process.env.SMTP_SECURE === 'true' : port === 465;
  const user = String(process.env.SMTP_USER || '').trim();
  let pass = String(process.env.SMTP_PASS || '').trim();
  if (host === 'smtp.gmail.com' && /^[a-z0-9]{4}( [a-z0-9]{4}){3}$/i.test(pass)) {
    pass = pass.replace(/\s+/g, '');
  }
  const fromHeader = process.env.MAIL_FROM || `LedgerHub <${user}>`;
  const fromEnvelope = extractEmailAddress(fromHeader) || user;
  const ehloHost = host.replace(/[^a-zA-Z0-9.-]/g, '') || 'localhost';

  const rawSocket = secure
    ? tls.connect({ host, port, servername: host })
    : net.connect({ host, port });
  rawSocket.setTimeout(15000);

  let session = createSmtpSession(rawSocket);
  await new Promise((resolve, reject) => {
    rawSocket.once(secure ? 'secureConnect' : 'connect', resolve);
    rawSocket.once('error', reject);
  });

  try {
    await session.command(null, 220);
    await session.command(`EHLO ${ehloHost}`, 250);

    if (!secure && port !== 25) {
      try {
        await session.command('STARTTLS', 220);
        const tlsSock = tls.connect({ socket: rawSocket, servername: host });
        tlsSock.setTimeout(15000);
        session = createSmtpSession(tlsSock);
        await new Promise((resolve, reject) => {
          tlsSock.once('secureConnect', resolve);
          tlsSock.once('error', reject);
        });
        await session.command(`EHLO ${ehloHost}`, 250);
      } catch {
        // Fallback only if STARTTLS is unsupported on plain port.
      }
    }

    await session.command('AUTH LOGIN', 334);
    await session.command(encodeBase64(user), 334);
    await session.command(encodeBase64(pass), 235);

    await session.command(`MAIL FROM:<${fromEnvelope}>`, 250);
    await session.command(`RCPT TO:<${extractEmailAddress(toEmail)}>`, [250, 251]);
    await session.command('DATA', 354);

    const boundary = `lh-${crypto.randomBytes(12).toString('hex')}`;
    const mimeBody = [
      `From: ${fromHeader}`,
      `To: <${extractEmailAddress(toEmail)}>`,
      `Subject: =?UTF-8?B?${encodeBase64(subject)}?=`,
      'MIME-Version: 1.0',
      `Content-Type: multipart/alternative; boundary="${boundary}"`,
      '',
      `--${boundary}`,
      'Content-Type: text/plain; charset="UTF-8"',
      'Content-Transfer-Encoding: base64',
      '',
      encodeBase64(text),
      `--${boundary}`,
      'Content-Type: text/html; charset="UTF-8"',
      'Content-Transfer-Encoding: base64',
      '',
      encodeBase64(html),
      `--${boundary}--`,
    ].join('\r\n');

    await session.command(`${dotStuff(mimeBody)}\r\n.`, 250);
    await session.command('QUIT', 221).catch(() => {});
  } finally {
    session.socket.destroy();
  }
}

async function sendViaResend({ toEmail, subject, text, html }) {
  const from = process.env.MAIL_FROM || 'LedgerHub <onboarding@resend.dev>';
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
    },
    body: JSON.stringify({
      from,
      to: [toEmail],
      subject,
      text,
      html,
    }),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Resend API error (${res.status}): ${errText.slice(0, 160)}`);
  }
}

/**
 * Dispatches transactional verification or password-reset messages without leaking tokens to logs.
 */
async function sendTransactionalMessage({ type, toEmail, userId, token, baseUrl }) {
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

  const content = buildEmailContent({ type, token, baseUrl });

  if (process.env.RESEND_API_KEY) {
    try {
      await sendViaResend({ toEmail, ...content });
      logEvent('info', 'transactional_message_sent', { type, userId, transport: 'resend' });
      return { delivered: true, transport: 'resend' };
    } catch (err) {
      logEvent('error', 'transactional_message_failed', { type, userId, transport: 'resend', error: err.message });
      return { delivered: false, transport: 'resend', error: err.message };
    }
  }

  if (process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS) {
    try {
      await sendViaSmtp({ toEmail, ...content });
      logEvent('info', 'transactional_message_sent', { type, userId, transport: 'smtp' });
      return { delivered: true, transport: 'smtp' };
    } catch (err) {
      logEvent('error', 'transactional_message_failed', { type, userId, transport: 'smtp', error: err.message });
      return { delivered: false, transport: 'smtp', error: err.message };
    }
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
      body: JSON.stringify({ type, toEmail, userId, token, ...content }),
    });
    return { delivered: res.ok, transport: 'webhook' };
  }

  logEvent('info', 'transactional_message_queued', { type, userId, transport: 'unconfigured' });
  return { delivered: false, transport: 'unconfigured' };
}

function getTestOutbox() {
  return testOutbox;
}

function clearTestOutbox() {
  testOutbox.length = 0;
}

module.exports = {
  sendTransactionalMessage,
  getMailerStatus,
  buildEmailContent,
  getTestOutbox,
  clearTestOutbox,
};
