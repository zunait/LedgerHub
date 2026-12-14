const express = require('express');
const { getDb } = require('../db/database');
const { requireAuth } = require('../middleware/auth');
const { createRateLimiter } = require('../middleware/rateLimit');
const { buildUserVoiceContext, parseVoiceCommand } = require('../services/voiceCopilot');
const { createSseSession, pushSseAudio, endSseSession } = require('../services/voiceLiveRelay');

const router = express.Router();

const voiceLimiter = createRateLimiter({
  bucket: 'voice-copilot',
  max: () => {
    const envVal = Number(process.env.RATE_LIMIT_VOICE_MAX);
    return Number.isInteger(envVal) && envVal > 0 ? envVal : 40;
  },
  keyFn: (req) => `user:${req.user?.id || req.ip}`,
});

const liveAudioLimiter = createRateLimiter({
  bucket: 'voice-live-audio',
  max: 1200,
  keyFn: (req) => `user:${req.user?.id || req.ip}`,
});

router.use(requireAuth);

router.get('/context', (req, res) => {
  const db = getDb();
  return res.json(buildUserVoiceContext(db, req.user));
});

router.get('/live/stream', (req, res) => {
  createSseSession(req.user.id, res);
});

router.post('/live/:sessionId/audio', liveAudioLimiter, (req, res) => {
  const data = typeof req.body?.data === 'string' ? req.body.data : '';
  const mimeType = typeof req.body?.mimeType === 'string' ? req.body.mimeType : 'audio/pcm;rate=16000';
  if (!data) {
    return res.status(400).json({ error: 'Audio chunk required' });
  }
  try {
    pushSseAudio(req.user.id, req.params.sessionId, data, mimeType);
    return res.json({ ok: true });
  } catch (err) {
    return res.status(err?.status || 404).json({ error: err?.message || 'Live session ended' });
  }
});

router.post('/live/:sessionId/end', async (req, res) => {
  await endSseSession(req.user.id, req.params.sessionId);
  return res.json({ ok: true });
});

router.post('/parse', voiceLimiter, async (req, res) => {
  const transcript = typeof req.body?.transcript === 'string' ? req.body.transcript : '';
  const audioBase64 = typeof req.body?.audioBase64 === 'string' ? req.body.audioBase64 : '';
  const mimeType = typeof req.body?.mimeType === 'string' ? req.body.mimeType : 'audio/webm';

  if (audioBase64 && audioBase64.length > 2_500_000) {
    return res.status(400).json({ error: 'Audio recording is too long. Please keep clips under 30 seconds.' });
  }

  try {
    const db = getDb();
    const result = await parseVoiceCommand(db, req.user, {
      transcript,
      audioBase64,
      mimeType,
    });
    return res.json(result);
  } catch (err) {
    const status = err?.status && err.status >= 400 ? err.status : 500;
    return res.status(status).json({ error: err?.message || 'Could not understand voice command' });
  }
});

module.exports = router;
