const crypto = require('node:crypto');
const { loadActiveSession } = require('../middleware/auth');
const { logEvent } = require('./logger');

const WS_MAGIC = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const GEMINI_LIVE_WS_URL =
  'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';

function getTranscribeModel() {
  return (
    String(process.env.GEMINI_TRANSCRIBE_MODEL || 'gemini-transcribe-live-1').trim() ||
    'gemini-transcribe-live-1'
  );
}

function encodeWsFrame(opcode, dataBuffer) {
  const payload = Buffer.isBuffer(dataBuffer) ? dataBuffer : Buffer.from(String(dataBuffer || ''), 'utf8');
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

function createFrameDecoder(onFrame) {
  let buf = Buffer.alloc(0);
  let fragmentedOpcode = null;
  let fragmentedChunks = [];

  return (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    while (buf.length >= 2) {
      const b0 = buf[0];
      const b1 = buf[1];
      const fin = Boolean(b0 & 0x80);
      const opcode = b0 & 0x0f;
      const masked = Boolean(b1 & 0x80);
      let payloadLen = b1 & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (buf.length < 4) return;
        payloadLen = buf.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (buf.length < 10) return;
        const bigLen = buf.readBigUInt64BE(2);
        if (bigLen > 2n * 1024n * 1024n) {
          throw new Error('Frame too large');
        }
        payloadLen = Number(bigLen);
        offset = 10;
      }

      const maskLen = masked ? 4 : 0;
      if (buf.length < offset + maskLen + payloadLen) return;

      const maskKey = masked ? buf.subarray(offset, offset + 4) : null;
      offset += maskLen;
      const rawPayload = Buffer.from(buf.subarray(offset, offset + payloadLen));
      buf = buf.subarray(offset + payloadLen);

      if (masked && maskKey) {
        for (let i = 0; i < rawPayload.length; i += 1) {
          rawPayload[i] ^= maskKey[i % 4];
        }
      }

      if (opcode >= 0x8) {
        onFrame({ opcode, payload: rawPayload });
      } else if (opcode !== 0 && fin) {
        onFrame({ opcode, payload: rawPayload });
      } else if (opcode !== 0 && !fin) {
        fragmentedOpcode = opcode;
        fragmentedChunks = [rawPayload];
      } else if (opcode === 0 && fragmentedOpcode !== null) {
        fragmentedChunks.push(rawPayload);
        if (fin) {
          onFrame({ opcode: fragmentedOpcode, payload: Buffer.concat(fragmentedChunks) });
          fragmentedOpcode = null;
          fragmentedChunks = [];
        }
      }
    }
  };
}

function sendJson(socket, obj) {
  if (!socket.destroyed) {
    socket.write(encodeWsFrame(0x1, JSON.stringify(obj)));
  }
}

/**
 * Shared upstream session to Gemini Live (`gemini-transcribe-live-1`).
 * Used by both RFC 6455 `/ws/voice-transcribe` and HTTP+SSE `/api/voice/live/*`.
 */
function createGeminiLiveBridge({ createUpstream, onEvent, onClose } = {}) {
  const apiKey = String(process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) {
    const err = new Error('GEMINI_API_KEY is not configured');
    err.status = 503;
    throw err;
  }

  const model = getTranscribeModel();
  const makeWs = createUpstream || ((url) => new WebSocket(url));
  const upstream = makeWs(`${GEMINI_LIVE_WS_URL}?key=${encodeURIComponent(apiKey)}`);

  let upstreamReady = false;
  let closed = false;
  const queuedFrames = [];

  const close = () => {
    if (closed) return;
    closed = true;
    try {
      if (upstream.readyState === WebSocket.OPEN || upstream.readyState === WebSocket.CONNECTING) {
        upstream.close();
      }
    } catch {}
    onClose?.();
  };

  upstream.onopen = () => {
    upstream.send(
      JSON.stringify({
        setup: {
          model: `models/${model}`,
          generationConfig: { responseModalities: ['TEXT'] },
          inputAudioTranscription: {},
        },
      })
    );
  };

  upstream.onmessage = async (ev) => {
    if (closed) return;
    try {
      const raw = ev.data instanceof Blob ? await ev.data.text() : String(ev.data || '');
      const msg = JSON.parse(raw);

      if (msg.error) {
        onEvent?.({
          type: 'error',
          message: msg.error.message || 'Gemini Live transcription rejected the stream.',
        });
        return;
      }

      if (msg.setupComplete !== undefined) {
        upstreamReady = true;
        onEvent?.({ type: 'ready', model });
        while (queuedFrames.length > 0) {
          upstream.send(JSON.stringify(queuedFrames.shift()));
        }
        return;
      }

      const sc = msg?.serverContent;
      const interimTx = sc?.interimInputTranscription?.text;
      if (typeof interimTx === 'string' && interimTx) {
        onEvent?.({ type: 'interim', text: interimTx });
      }

      const inTx = sc?.inputTranscription?.text;
      if (typeof inTx === 'string' && inTx) {
        onEvent?.({ type: 'transcript', text: inTx, source: 'input' });
      }

      const parts = sc?.modelTurn?.parts;
      if (Array.isArray(parts)) {
        for (const p of parts) {
          if (typeof p?.text === 'string' && p.text) {
            onEvent?.({ type: 'transcript', text: p.text, source: 'model' });
          }
        }
      }

      if (sc?.turnComplete || sc?.generationComplete) {
        onEvent?.({ type: 'turn_complete' });
      }
    } catch {
      // Ignore malformed upstream chunks safely
    }
  };

  upstream.onerror = () => {
    if (!closed) {
      onEvent?.({ type: 'error', message: 'Live transcription connection error.' });
    }
  };

  upstream.onclose = (ev) => {
    if (!closed && ev?.reason) {
      onEvent?.({ type: 'error', message: ev.reason });
    }
    close();
  };

  const enqueueOrSend = (frame) => {
    if (closed) return;
    if (upstreamReady && upstream.readyState === WebSocket.OPEN) {
      upstream.send(JSON.stringify(frame));
    } else if (queuedFrames.length < 60) {
      queuedFrames.push(frame);
    }
  };

  const sendAudio = (base64Data, mimeType = 'audio/pcm;rate=16000') => {
    if (!base64Data || closed) return;
    enqueueOrSend({
      realtimeInput: {
        mediaChunks: [{ mimeType, data: base64Data }],
      },
    });
  };

  const endAudio = () => {
    if (closed) return;
    enqueueOrSend({ realtimeInput: { audioStreamEnd: true } });
  };

  return { model, sendAudio, endAudio, close };
}

/**
 * Attaches an authenticated RFC 6455 WebSocket relay on `/ws/voice-transcribe`
 * bridging browser 16kHz PCM audio to Gemini `gemini-transcribe-live-1`.
 */
function attachVoiceRelay(httpServer, options = {}) {
  const pathTarget = '/ws/voice-transcribe';

  httpServer.on('upgrade', (req, socket) => {
    const cleanUrl = String(req.url || '').split('?')[0];
    if (cleanUrl !== pathTarget) {
      return;
    }

    const session = loadActiveSession(req);
    if (!session) {
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    const key = req.headers['sec-websocket-key'];
    if (!key) {
      socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    if (!String(process.env.GEMINI_API_KEY || '').trim()) {
      socket.write('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    const accept = crypto.createHash('sha1').update(`${key}${WS_MAGIC}`).digest('base64');
    socket.write(
      [
        'HTTP/1.1 101 Switching Protocols',
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Accept: ${accept}`,
        '',
        '',
      ].join('\r\n')
    );

    const closeSocket = () => {
      if (!socket.destroyed) {
        try {
          socket.write(encodeWsFrame(0x8, Buffer.alloc(0)));
        } catch {}
        socket.destroy();
      }
    };

    const bridge = createGeminiLiveBridge({
      createUpstream: options.createUpstream,
      onEvent: (evt) => sendJson(socket, evt),
      onClose: closeSocket,
    });

    logEvent('info', 'voice_live_ws_connected', {
      userId: session.user?.id || null,
      model: bridge.model,
    });

    const decode = createFrameDecoder(({ opcode, payload }) => {
      if (opcode === 0x8) {
        bridge.close();
        return;
      }
      if (opcode === 0x9) {
        if (!socket.destroyed) socket.write(encodeWsFrame(0xa, payload));
        return;
      }
      if (opcode === 0x2) {
        bridge.sendAudio(payload.toString('base64'));
        return;
      }
      if (opcode === 0x1) {
        try {
          const msg = JSON.parse(payload.toString('utf8'));
          if (msg.type === 'audio' && typeof msg.data === 'string') {
            bridge.sendAudio(msg.data, msg.mimeType || 'audio/pcm;rate=16000');
          } else if (msg.type === 'end_audio') {
            bridge.endAudio();
          }
        } catch {
          // Ignore invalid JSON from client
        }
      }
    });

    socket.on('data', (chunk) => {
      try {
        decode(chunk);
      } catch {
        bridge.close();
      }
    });
    socket.on('error', () => bridge.close());
    socket.on('close', () => bridge.close());
  });
}

// HTTP + SSE live session registry for HTTPS reverse proxies that strip WebSocket Upgrade headers
const sseSessions = new Map();

function writeSseEvent(res, obj) {
  if (!res.writableEnded && !res.destroyed) {
    res.write(`data: ${JSON.stringify(obj)}\n\n`);
  }
}

function createSseSession(userId, res, options = {}) {
  const sessionId = crypto.randomUUID();
  res.status(200);
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  let cleaned = false;
  let endingResolve = null;

  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    const rec = sseSessions.get(sessionId);
    if (rec) {
      clearInterval(rec.pingTimer);
      clearTimeout(rec.maxTimer);
      sseSessions.delete(sessionId);
    }
    if (!res.writableEnded) {
      try {
        res.end();
      } catch {}
    }
    endingResolve?.();
  };

  let bridge;
  try {
    bridge = createGeminiLiveBridge({
      createUpstream: options.createUpstream,
      onEvent: (evt) => {
        writeSseEvent(res, evt);
        if (evt.type === 'turn_complete' && endingResolve) {
          setTimeout(() => {
            bridge.close();
            cleanup();
          }, 80);
        }
      },
      onClose: cleanup,
    });
  } catch (err) {
    writeSseEvent(res, { type: 'error', message: err?.message || 'Gemini Live unavailable' });
    res.end();
    return null;
  }

  const pingTimer = setInterval(() => {
    if (!res.writableEnded && !res.destroyed) {
      res.write(': keepalive\n\n');
    }
  }, 15000);
  const maxTimer = setTimeout(() => {
    bridge.close();
    cleanup();
  }, 10 * 60 * 1000);

  sseSessions.set(sessionId, {
    userId,
    bridge,
    res,
    pingTimer,
    maxTimer,
    setEndingResolver: (fn) => {
      endingResolve = fn;
    },
    cleanup,
  });

  logEvent('info', 'voice_live_sse_started', {
    userId,
    model: bridge.model,
    sessionId,
  });

  writeSseEvent(res, { type: 'session', sessionId, model: bridge.model });

  res.on('close', () => {
    bridge.close();
    cleanup();
  });

  return sessionId;
}

function pushSseAudio(userId, sessionId, base64Data, mimeType) {
  const rec = sseSessions.get(sessionId);
  if (!rec || rec.userId !== userId) {
    const err = new Error('Live voice session not found or expired');
    err.status = 404;
    throw err;
  }
  rec.bridge.sendAudio(base64Data, mimeType || 'audio/pcm;rate=16000');
}

function endSseSession(userId, sessionId) {
  const rec = sseSessions.get(sessionId);
  if (!rec || rec.userId !== userId) {
    return Promise.resolve();
  }
  rec.bridge.endAudio();
  return new Promise((resolve) => {
    const fallbackTimer = setTimeout(() => {
      rec.bridge.close();
      rec.cleanup();
      resolve();
    }, 1200);
    rec.setEndingResolver(() => {
      clearTimeout(fallbackTimer);
      resolve();
    });
  });
}

module.exports = {
  attachVoiceRelay,
  createGeminiLiveBridge,
  createSseSession,
  pushSseAudio,
  endSseSession,
};
