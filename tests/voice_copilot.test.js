const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledgerhub-voice-test-'));
process.env.DB_PATH = path.join(tempDir, 'test-finance.db');
process.env.RATE_LIMIT_AUTH_MAX = '40';

const app = require('../server');
const { getDb, closeDb } = require('../db/database');
const { resetModelCooldowns } = require('../services/gmailSync');
const {
  buildUserVoiceContext,
  normalizeParsedAction,
  parseVoiceCommand,
} = require('../services/voiceCopilot');
const {
  attachVoiceRelay,
  createGeminiLiveBridge,
  createSseSession,
  pushSseAudio,
  endSseSession,
} = require('../services/voiceLiveRelay');

let server;
let baseUrl;
let portNum;

function extractCookie(res) {
  const setCookie = res.headers.get('set-cookie');
  return setCookie ? setCookie.split(';')[0] : '';
}

async function registerAndCookie(email, name, password = 'Password123!') {
  const res = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, name, password }),
  });
  assert.equal(res.status, 201);
  const body = await res.json();
  return { user: body.user, cookie: extractCookie(res), csrfToken: body.csrfToken };
}

function buildMaskedWsFrame(opcode, payloadBuf) {
  const maskKey = crypto.randomBytes(4);
  const len = payloadBuf.length;
  let header;
  if (len < 126) {
    header = Buffer.from([0x80 | opcode, 0x80 | len]);
  } else {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 0x80 | 126;
    header.writeUInt16BE(len, 2);
  }
  const masked = Buffer.from(payloadBuf);
  for (let i = 0; i < masked.length; i += 1) {
    masked[i] ^= maskKey[i % 4];
  }
  return Buffer.concat([header, maskKey, masked]);
}

test.before(async () => {
  await new Promise((resolve) => {
    server = app.listen(0, () => {
      portNum = server.address().port;
      baseUrl = `http://127.0.0.1:${portNum}`;
      resolve();
    });
  });
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
  closeDb();
  fs.rmSync(tempDir, { recursive: true, force: true });
});

test('Voice endpoints enforce authentication and validate non-empty input', async () => {
  const unauthCtx = await fetch(`${baseUrl}/api/voice/context`);
  assert.equal(unauthCtx.status, 401);

  const unauthParse = await fetch(`${baseUrl}/api/voice/parse`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ transcript: 'Spent 200 on coffee' }),
  });
  assert.equal(unauthParse.status, 401);

  const { cookie, csrfToken } = await registerAndCookie('voice-empty@example.com', 'Empty Tester');
  const emptyParse = await fetch(`${baseUrl}/api/voice/parse`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie, 'X-CSRF-Token': csrfToken },
    body: JSON.stringify({ transcript: '   ' }),
  });
  assert.equal(emptyParse.status, 400);
});

test('Voice context & normalization handle custom group splits, missing fields, loans, goals, and navigation', async () => {
  const alice = await registerAndCookie('alice-voice@example.com', 'Alice');
  const sam = await registerAndCookie('sam-voice@example.com', 'Sam');

  // Create group with Alice and Sam
  const grpRes = await fetch(`${baseUrl}/api/groups`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: alice.cookie, 'X-CSRF-Token': alice.csrfToken },
    body: JSON.stringify({ name: 'Flat 4B' }),
  });
  assert.equal(grpRes.status, 201);
  const { group } = await grpRes.json();

  const joinRes = await fetch(`${baseUrl}/api/groups/join`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: sam.cookie, 'X-CSRF-Token': sam.csrfToken },
    body: JSON.stringify({ invite_code: group.invite_code }),
  });
  assert.equal(joinRes.status, 200);

  // Create savings goal for Alice
  const goalRes = await fetch(`${baseUrl}/api/goals`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: alice.cookie, 'X-CSRF-Token': alice.csrfToken },
    body: JSON.stringify({ title: 'Laptop', target_cents: 5000000 }),
  });
  assert.equal(goalRes.status, 201);

  // Check GET /api/voice/context
  const ctxRes = await fetch(`${baseUrl}/api/voice/context`, {
    headers: { Cookie: alice.cookie },
  });
  assert.equal(ctxRes.status, 200);
  const ctx = await ctxRes.json();
  assert.equal(ctx.groups.length, 1);
  assert.equal(ctx.groups[0].name, 'Flat 4B');
  assert.equal(ctx.groups[0].members.length, 2);
  assert.equal(ctx.goals[0].title, 'Laptop');

  // Custom split matching names + exact sum
  const balancedSplit = normalizeParsedAction(
    {
      action: 'create_shared_expense',
      group_name: 'Flat 4B',
      description: 'Dinner order',
      total_amount: 600,
      split_type: 'custom',
      splits: [
        { name: 'Alice', share_amount: 200 },
        { name: 'Sam', share_amount: 400 },
      ],
    },
    ctx
  );
  assert.equal(balancedSplit.action, 'create_shared_expense');
  assert.equal(balancedSplit.group_id, group.id);
  assert.equal(balancedSplit.total_cents, 60000);
  assert.deepEqual(balancedSplit.missingFields, []);
  assert.equal(balancedSplit.splits.length, 2);

  // Mismatched custom split triggers missingFields: ['splits']
  const badSplit = normalizeParsedAction(
    {
      action: 'create_shared_expense',
      group_name: 'Flat 4B',
      description: 'Lunch',
      total_amount: 600,
      split_type: 'custom',
      splits: [
        { name: 'Alice', share_amount: 200 },
        { name: 'Sam', share_amount: 250 },
      ],
    },
    ctx
  );
  assert.ok(badSplit.missingFields.includes('splits'));

  // Missing due_date on loan flags due_date in missingFields
  const partialLoan = normalizeParsedAction(
    {
      action: 'create_loan',
      direction: 'lent',
      counterparty_name: 'Sam',
      amount: 500,
      due_date: '',
    },
    ctx
  );
  assert.equal(partialLoan.action, 'create_loan');
  assert.ok(partialLoan.missingFields.includes('due_date'));

  // Goal contribution normalization
  const goalContrib = normalizeParsedAction(
    {
      action: 'contribute_goal',
      goal_title: 'Laptop',
      amount: 1500,
    },
    ctx
  );
  assert.equal(goalContrib.action, 'contribute_goal');
  assert.equal(goalContrib.amount_cents, 150000);
  assert.deepEqual(goalContrib.missingFields, []);

  // Navigation normalization
  const nav = normalizeParsedAction({ action: 'navigate', view: 'groups' }, ctx);
  assert.deepEqual(nav, {
    action: 'navigate',
    view: 'groups',
    group_id: null,
    missingFields: [],
    summary: 'Open groups',
  });

  // Personal expense + parseVoiceCommand via fallback fetchFn (3.5 -> 3.1)
  process.env.GEMINI_API_KEY = 'fake-test-key';
  resetModelCooldowns();
  const calls = [];
  const parsed = await parseVoiceCommand(
    getDb(),
    alice.user,
    { transcript: 'Spent 350 on groceries yesterday' },
    {
      fetchFn: async (url) => {
        calls.push(url);
        if (url.includes('gemini-3.5-flash-lite')) {
          return new Response(JSON.stringify({ error: { message: 'Quota exceeded' } }), { status: 429 });
        }
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        action: 'create_expense',
                        amount: 350,
                        category: 'Groceries',
                        note: 'Weekly vegetables',
                      }),
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200 }
        );
      },
    }
  );
  assert.equal(calls.length, 2);
  assert.equal(parsed.modelUsed, 'gemini-3.1-flash-lite');
  assert.equal(parsed.parsed.action, 'create_expense');
  assert.equal(parsed.parsed.amount_cents, 35000);
  assert.equal(parsed.parsed.category, 'Groceries');
});

test('Voice normalization supports multi-category expenses, set_budget, update, repay, and delete actions', async () => {
  const user = await registerAndCookie('voice-crud@example.com', 'CRUD Tester');

  const exp1 = await fetch(`${baseUrl}/api/expenses`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: user.cookie, 'X-CSRF-Token': user.csrfToken },
    body: JSON.stringify({ amount_cents: 5000, category: 'Transport', expense_date: '2026-12-14', note: 'Rickshaw' }),
  }).then((r) => r.json());
  const loan1 = await fetch(`${baseUrl}/api/loans`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: user.cookie, 'X-CSRF-Token': user.csrfToken },
    body: JSON.stringify({ direction: 'lent', counterparty_name: 'Rafiq', amount_cents: 40000, due_date: '2026-12-20' }),
  }).then((r) => r.json());
  const goal1 = await fetch(`${baseUrl}/api/goals`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: user.cookie, 'X-CSRF-Token': user.csrfToken },
    body: JSON.stringify({ title: 'Phone', target_cents: 2500000 }),
  }).then((r) => r.json());

  const ctxRes = await fetch(`${baseUrl}/api/voice/context`, { headers: { Cookie: user.cookie } });
  assert.equal(ctxRes.status, 200);
  const ctx = await ctxRes.json();
  assert.equal(ctx.recentExpenses.length, 1);
  assert.equal(ctx.activeLoans.length, 1);
  assert.equal(ctx.goals.length, 1);

  const multi = normalizeParsedAction(
    {
      action: 'batch',
      actions: [
        { action: 'create_expense', amount: 50, category: 'Transport', note: 'Rickshaw fare' },
        { action: 'create_expense', amount: 150, category: 'Food & Drink', note: 'Kacchi' },
        { action: 'create_expense', amount: 70, category: 'Coffee & Snacks', note: 'Coca-Cola' },
        { action: 'create_loan', direction: 'lent', counterparty_name: 'Rifat', amount: 500, due_date: '' },
      ],
    },
    ctx
  );
  assert.equal(multi.action, 'batch');
  assert.equal(multi.actions.length, 4);
  assert.equal(multi.actions[0].category, 'Transport');
  assert.equal(multi.actions[1].category, 'Food & Drink');
  assert.equal(multi.actions[2].amount_cents, 7000);
  assert.equal(multi.actions[3].action, 'create_loan');
  assert.equal(multi.actions[3].counterparty_name, 'Rifat');
  assert.equal(multi.actions[3].amount_cents, 50000);
  assert.ok(multi.actions[3].missingFields.includes('due_date'));

  const newGrp = normalizeParsedAction({ action: 'create_group', name: 'Cox Trip' }, ctx);
  assert.equal(newGrp.action, 'create_group');
  assert.equal(newGrp.name, 'Cox Trip');

  const budgetNorm = normalizeParsedAction({ action: 'set_budget', limit_amount: 12000 }, ctx);
  assert.equal(budgetNorm.action, 'set_budget');
  assert.equal(budgetNorm.limit_cents, 1200000);

  const updExp = normalizeParsedAction({ action: 'update_expense', search_note: 'rickshaw', amount: 80 }, ctx);
  assert.equal(updExp.action, 'update_expense');
  assert.equal(updExp.expense_id, exp1.expense.id);
  assert.equal(updExp.amount_cents, 8000);

  const delExp = normalizeParsedAction({ action: 'delete_expense', search_note: 'rickshaw' }, ctx);
  assert.equal(delExp.action, 'delete_expense');
  assert.equal(delExp.expense_id, exp1.expense.id);

  const repayLoan = normalizeParsedAction({ action: 'repay_loan', counterparty_name: 'Rafiq', repay_amount: 150 }, ctx);
  assert.equal(repayLoan.action, 'repay_loan');
  assert.equal(repayLoan.loan_id, loan1.loan.id);
  assert.equal(repayLoan.amount_cents, 15000);

  const updLoan = normalizeParsedAction({ action: 'update_loan', counterparty_name: 'Rafiq', amount: 500 }, ctx);
  assert.equal(updLoan.action, 'update_loan');
  assert.equal(updLoan.loan_id, loan1.loan.id);
  assert.equal(updLoan.amount_cents, 50000);

  const delLoan = normalizeParsedAction({ action: 'delete_loan', counterparty_name: 'Rafiq' }, ctx);
  assert.equal(delLoan.action, 'delete_loan');
  assert.equal(delLoan.loan_id, loan1.loan.id);

  const updGoal = normalizeParsedAction({ action: 'update_goal', goal_title: 'Phone', target_amount: 30000 }, ctx);
  assert.equal(updGoal.action, 'update_goal');
  assert.equal(updGoal.goal_id, goal1.goal.id);
  assert.equal(updGoal.target_cents, 3000000);

  const delGoal = normalizeParsedAction({ action: 'delete_goal', goal_title: 'Phone' }, ctx);
  assert.equal(delGoal.action, 'delete_goal');
  assert.equal(delGoal.goal_id, goal1.goal.id);
});

test('RFC 6455 attachVoiceRelay rejects unauthenticated upgrade and relays audio + transcript', async () => {
  const { cookie } = await registerAndCookie('ws-relay@example.com', 'WS User');
  process.env.GEMINI_API_KEY = 'fake-ws-key';

  const sentToUpstream = [];
  let mockUpstream = null;

  const relayServer = http.createServer((req, res) => {
    res.writeHead(404);
    res.end();
  });

  attachVoiceRelay(relayServer, {
    createUpstream: () => {
      mockUpstream = {
        readyState: 1,
        send: (msg) => sentToUpstream.push(JSON.parse(msg)),
        close: () => {
          mockUpstream.readyState = 3;
        },
        onopen: null,
        onmessage: null,
        onerror: null,
        onclose: null,
      };
      setTimeout(() => mockUpstream.onopen?.(), 10);
      return mockUpstream;
    },
  });

  await new Promise((resolve) => relayServer.listen(0, resolve));
  const relayPort = relayServer.address().port;

  try {
    // 1) Unauthenticated upgrade must receive 401
    await new Promise((resolve, reject) => {
      const req = http.request({
        host: '127.0.0.1',
        port: relayPort,
        path: '/ws/voice-transcribe',
        headers: {
          Connection: 'Upgrade',
          Upgrade: 'websocket',
          'Sec-WebSocket-Key': crypto.randomBytes(16).toString('base64'),
          'Sec-WebSocket-Version': '13',
        },
      });
      req.on('response', (res) => {
        assert.equal(res.statusCode, 401);
        res.resume();
        resolve();
      });
      req.on('error', reject);
      req.end();
    });

    // 2) Authenticated upgrade relays queued/live audio frames and emits upstream transcripts
    const receivedFrames = [];
    await new Promise((resolve, reject) => {
      const req = http.request({
        host: '127.0.0.1',
        port: relayPort,
        path: '/ws/voice-transcribe',
        headers: {
          Connection: 'Upgrade',
          Upgrade: 'websocket',
          Cookie: cookie,
          'Sec-WebSocket-Key': crypto.randomBytes(16).toString('base64'),
          'Sec-WebSocket-Version': '13',
        },
      });
      req.on('upgrade', (_res, socket, head) => {
        let pending = head || Buffer.alloc(0);
        const parseServerFrames = (chunk) => {
          pending = Buffer.concat([pending, chunk]);
          while (pending.length >= 2) {
            const len = pending[1] & 0x7f;
            if (pending.length < 2 + len) return;
            const opcode = pending[0] & 0x0f;
            const payload = pending.subarray(2, 2 + len);
            pending = pending.subarray(2 + len);
            if (opcode === 0x1) {
              receivedFrames.push(JSON.parse(payload.toString('utf8')));
            }
          }
        };
        socket.on('data', parseServerFrames);

        setTimeout(() => {
          // Simulate upstream setupComplete
          mockUpstream.onmessage({ data: JSON.stringify({ setupComplete: {} }) });
          // Send masked PCM binary audio frame from client
          const pcm = Buffer.from([1, 2, 3, 4, 5, 6]);
          socket.write(buildMaskedWsFrame(0x2, pcm));
          // Simulate Gemini live interim + finalized transcription arriving
          mockUpstream.onmessage({
            data: JSON.stringify({
              serverContent: {
                interimInputTranscription: { text: 'Dinner' },
              },
            }),
          });
          mockUpstream.onmessage({
            data: JSON.stringify({
              serverContent: {
                inputTranscription: { text: 'Dinner 600' },
              },
            }),
          });
          setTimeout(() => {
            socket.write(buildMaskedWsFrame(0x8, Buffer.alloc(0)));
            socket.destroy();
            resolve();
          }, 40);
        }, 30);
      });
      req.on('error', reject);
      req.end();
    });

    assert.ok(sentToUpstream.some((m) => m.setup?.model === 'models/gemini-transcribe-live-1'));
    assert.ok(
      sentToUpstream.some(
        (m) => m.realtimeInput?.mediaChunks?.[0]?.data === Buffer.from([1, 2, 3, 4, 5, 6]).toString('base64')
      )
    );
    assert.ok(receivedFrames.some((f) => f.type === 'ready'));
    assert.ok(receivedFrames.some((f) => f.type === 'interim' && f.text === 'Dinner'));
    assert.ok(receivedFrames.some((f) => f.type === 'transcript' && f.text === 'Dinner 600'));
  } finally {
    await new Promise((resolve) => relayServer.close(resolve));
  }
});

test('HTTP+SSE Gemini Live bridge enforces auth and streams interim + final transcription', async () => {
  const unauthStream = await fetch(`${baseUrl}/api/voice/live/stream`);
  assert.equal(unauthStream.status, 401);

  const unauthAudio = await fetch(`${baseUrl}/api/voice/live/fake-id/audio`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ data: 'AA==' }),
  });
  assert.equal(unauthAudio.status, 401);

  process.env.GEMINI_API_KEY = 'fake-sse-key';
  const sent = [];
  let mockUpstream;
  const writtenChunks = [];
  const EventEmitter = require('node:events');
  const fakeRes = Object.assign(new EventEmitter(), {
    writableEnded: false,
    destroyed: false,
    headers: {},
    statusCode: 200,
    status(c) {
      this.statusCode = c;
      return this;
    },
    setHeader(k, v) {
      this.headers[k] = v;
    },
    flushHeaders() {},
    write(chunk) {
      writtenChunks.push(String(chunk));
    },
    end() {
      this.writableEnded = true;
    },
  });

  const sid = createSseSession(99, fakeRes, {
    createUpstream: () => {
      mockUpstream = {
        readyState: 1,
        send: (msg) => sent.push(JSON.parse(msg)),
        close: () => {
          mockUpstream.readyState = 3;
        },
      };
      setTimeout(() => mockUpstream.onopen?.(), 5);
      return mockUpstream;
    },
  });
  assert.ok(sid);

  await new Promise((r) => setTimeout(r, 20));
  mockUpstream.onmessage({ data: JSON.stringify({ setupComplete: {} }) });

  // Wrong user cannot push audio to someone else's live session
  assert.throws(() => pushSseAudio(100, sid, 'AQID'), /not found/i);

  pushSseAudio(99, sid, Buffer.from([10, 20, 30, 40]).toString('base64'));
  mockUpstream.onmessage({
    data: JSON.stringify({
      serverContent: { interimInputTranscription: { text: 'Lunch' } },
    }),
  });
  mockUpstream.onmessage({
    data: JSON.stringify({
      serverContent: { inputTranscription: { text: 'Lunch 500 taka' }, turnComplete: true },
    }),
  });

  await endSseSession(99, sid);
  const sseText = writtenChunks.join('');
  assert.match(sseText, /"type":"session"/);
  assert.match(sseText, /"type":"ready"/);
  assert.match(sseText, /"type":"interim","text":"Lunch"/);
  assert.match(sseText, /"type":"transcript","text":"Lunch 500 taka"/);
  assert.ok(sent.some((m) => m.setup?.model === 'models/gemini-transcribe-live-1'));
  assert.ok(sent.some((m) => m.realtimeInput?.audioStreamEnd === true));
});
