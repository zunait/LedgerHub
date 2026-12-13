const crypto = require('node:crypto');

const GOOGLE_AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
const GOOGLE_USERINFO_ENDPOINT = 'https://openidconnect.googleapis.com/v1/userinfo';

const LOGIN_SCOPES = ['openid', 'email', 'profile'];
const GMAIL_SCOPES = ['openid', 'email', 'https://www.googleapis.com/auth/gmail.readonly'];

function getSecretKeyMaterial() {
  const secret =
    process.env.GMAIL_TOKEN_SECRET ||
    process.env.SESSION_SECRET ||
    `ledgerhub-dev-${process.env.DB_PATH || 'local'}`;
  return crypto.scryptSync(secret, 'ledgerhub-oauth-v1', 32);
}

function isGoogleConfigured() {
  const clientId = String(process.env.GOOGLE_CLIENT_ID || '').trim();
  const clientSecret = String(process.env.GOOGLE_CLIENT_SECRET || '').trim();
  return {
    configured: Boolean(clientId && clientSecret),
    clientId,
    clientSecret,
  };
}

function resolveCallbackUrl(req) {
  const configured = String(process.env.APP_BASE_URL || '').trim().replace(/\/+$/, '');
  if (configured) {
    return `${configured}/api/auth/google/callback`;
  }
  const proto = req.get('x-forwarded-proto') || req.protocol || 'http';
  const host = req.get('x-forwarded-host') || req.get('host') || '127.0.0.1:3000';
  return `${proto}://${host}/api/auth/google/callback`;
}

function signState(payload) {
  const data = {
    ...payload,
    nonce: crypto.randomBytes(12).toString('hex'),
    exp: Date.now() + 10 * 60 * 1000,
  };
  const encoded = Buffer.from(JSON.stringify(data), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSecretKeyMaterial())
    .update(encoded)
    .digest('base64url');
  return `${encoded}.${sig}`;
}

function verifyState(stateToken) {
  if (typeof stateToken !== 'string' || !stateToken.includes('.')) return null;
  const [encoded, sig] = stateToken.split('.');
  if (!encoded || !sig) return null;
  const expected = crypto
    .createHmac('sha256', getSecretKeyMaterial())
    .update(encoded)
    .digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;

  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    if (!parsed || typeof parsed.exp !== 'number' || parsed.exp < Date.now()) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function encryptToken(plaintext) {
  if (!plaintext) return null;
  const iv = crypto.randomBytes(12);
  const key = getSecretKeyMaterial();
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64url')}.${tag.toString('base64url')}.${encrypted.toString('base64url')}`;
}

function decryptToken(ciphertext) {
  if (typeof ciphertext !== 'string') return null;
  const parts = ciphertext.split('.');
  if (parts.length !== 3) return null;
  try {
    const [ivB64, tagB64, dataB64] = parts;
    const key = getSecretKeyMaterial();
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      key,
      Buffer.from(ivB64, 'base64url')
    );
    decipher.setAuthTag(Buffer.from(tagB64, 'base64url'));
    const plain = Buffer.concat([
      decipher.update(Buffer.from(dataB64, 'base64url')),
      decipher.final(),
    ]);
    return plain.toString('utf8');
  } catch {
    return null;
  }
}

function buildGoogleAuthUrl({ req, purpose = 'login', userId = null, scopes = LOGIN_SCOPES, offline = false }) {
  const cfg = isGoogleConfigured();
  if (!cfg.configured) {
    throw new Error('Google OAuth is not configured');
  }
  const redirectUri = resolveCallbackUrl(req);
  const state = signState({ purpose, userId });
  const params = new URLSearchParams({
    client_id: cfg.clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: scopes.join(' '),
    state,
    include_granted_scopes: 'true',
  });
  if (offline) {
    params.set('access_type', 'offline');
    params.set('prompt', 'consent');
  } else {
    params.set('prompt', 'select_account');
  }
  return `${GOOGLE_AUTH_ENDPOINT}?${params.toString()}`;
}

async function exchangeGoogleCode({ req, code }) {
  const cfg = isGoogleConfigured();
  const redirectUri = resolveCallbackUrl(req);
  const body = new URLSearchParams({
    code,
    client_id: cfg.clientId,
    client_secret: cfg.clientSecret,
    redirect_uri: redirectUri,
    grant_type: 'authorization_code',
  });
  const res = await fetch(GOOGLE_TOKEN_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(json.error_description || json.error || 'Failed to exchange Google OAuth code');
  }
  return json;
}

async function refreshGoogleAccessToken(refreshToken) {
  const cfg = isGoogleConfigured();
  if (!cfg.configured || !refreshToken) {
    throw new Error('Missing Google credentials or refresh token');
  }
  const body = new URLSearchParams({
    refresh_token: refreshToken,
    client_id: cfg.clientId,
    client_secret: cfg.clientSecret,
    grant_type: 'refresh_token',
  });
  const res = await fetch(GOOGLE_TOKEN_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json.access_token) {
    throw new Error(json.error_description || json.error || 'Failed to refresh Gmail access token');
  }
  return json;
}

async function fetchGoogleUserInfo(accessToken) {
  const res = await fetch(GOOGLE_USERINFO_ENDPOINT, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json.email) {
    throw new Error(json.error_description || 'Could not load Google user profile');
  }
  return json;
}

module.exports = {
  LOGIN_SCOPES,
  GMAIL_SCOPES,
  isGoogleConfigured,
  resolveCallbackUrl,
  signState,
  verifyState,
  encryptToken,
  decryptToken,
  buildGoogleAuthUrl,
  exchangeGoogleCode,
  refreshGoogleAccessToken,
  fetchGoogleUserInfo,
};
