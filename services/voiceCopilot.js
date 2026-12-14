const { getDateInTimeZone } = require('./time');
const { isValidDate } = require('./validators');
const {
  ALLOWED_CATEGORIES,
  normalizeCategory,
  parseGeminiJsonText,
  callGeminiWithFallback,
} = require('./gmailSync');

function buildUserVoiceContext(db, user) {
  const today = getDateInTimeZone(user.timezone || 'UTC');
  const groups = db
    .prepare(
      `SELECT g.id, g.name
       FROM group_members gm
       JOIN groups g ON g.id = gm.group_id
       WHERE gm.user_id = ? AND gm.left_at IS NULL
       ORDER BY g.id DESC`
    )
    .all(user.id);

  const memberStmt = db.prepare(
    `SELECT u.id, u.name, u.email
     FROM group_members gm
     JOIN users u ON u.id = gm.user_id
     WHERE gm.group_id = ? AND gm.left_at IS NULL
     ORDER BY u.id ASC`
  );

  const groupContext = groups.map((g) => ({
    id: g.id,
    name: g.name,
    members: memberStmt.all(g.id).map((m) => ({ id: m.id, name: m.name })),
  }));

  const goals = db
    .prepare('SELECT id, title, target_cents FROM goals WHERE user_id = ? ORDER BY id DESC')
    .all(user.id);

  return {
    today,
    userId: user.id,
    userName: user.name,
    currency: user.currency || 'BDT',
    categories: ALLOWED_CATEGORIES,
    groups: groupContext,
    goals,
  };
}

function toCentsOrNull(val) {
  const num = Number(val);
  if (!Number.isFinite(num) || num <= 0 || num > 100_000_000) return null;
  return Math.round(num * 100);
}

function normalizeSharedExpense(raw, ctx) {
  const groups = ctx.groups || [];
  let matchedGroup = groups.find((g) => Number(g.id) === Number(raw.group_id));
  if (!matchedGroup && typeof raw.group_name === 'string' && raw.group_name.trim()) {
    const q = raw.group_name.trim().toLowerCase();
    matchedGroup = groups.find((g) => g.name.toLowerCase().includes(q) || q.includes(g.name.toLowerCase()));
  }
  if (!matchedGroup && groups.length === 1) {
    matchedGroup = groups[0];
  }

  const members = matchedGroup ? matchedGroup.members : [];
  const memberIds = new Set(members.map((m) => m.id));
  let paidBy = Number(raw.paid_by);
  if (!memberIds.has(paidBy)) {
    paidBy = memberIds.has(ctx.userId) ? ctx.userId : members[0]?.id || ctx.userId;
  }

  const totalCents = toCentsOrNull(raw.total_amount ?? raw.amount);
  const splitType = raw.split_type === 'custom' ? 'custom' : 'equal';
  const rawSplits = Array.isArray(raw.splits) ? raw.splits : [];

  const splits = [];
  for (const s of rawSplits) {
    let uid = Number(s.user_id);
    if (!memberIds.has(uid) && typeof s.name === 'string' && s.name.trim()) {
      const nq = s.name.trim().toLowerCase();
      const hit = members.find(
        (m) => m.name.toLowerCase().includes(nq) || nq.includes(m.name.toLowerCase())
      );
      if (hit) uid = hit.id;
    }
    if (!memberIds.has(uid) || splits.some((x) => x.user_id === uid)) continue;
    const shareCents = toCentsOrNull(s.share_amount ?? s.amount);
    splits.push({
      user_id: uid,
      name: members.find((m) => m.id === uid)?.name || 'Member',
      share_cents: shareCents ?? 0,
    });
  }

  let participantIds = Array.isArray(raw.participant_ids)
    ? raw.participant_ids.map(Number).filter((id) => memberIds.has(id))
    : [];
  if (participantIds.length === 0 && splits.length > 0) {
    participantIds = splits.map((s) => s.user_id);
  }
  if (participantIds.length === 0 && splitType === 'equal') {
    participantIds = members.map((m) => m.id);
  }

  const missingFields = [];
  if (!matchedGroup) missingFields.push('group_id');
  if (!totalCents) missingFields.push('total_cents');
  if (!String(raw.description || '').trim()) missingFields.push('description');
  if (splitType === 'custom' && matchedGroup && totalCents) {
    const sum = splits.reduce((acc, s) => acc + s.share_cents, 0);
    if (splits.length === 0 || sum !== totalCents) {
      missingFields.push('splits');
    }
  }

  return {
    action: 'create_shared_expense',
    group_id: matchedGroup ? matchedGroup.id : null,
    group_name: matchedGroup ? matchedGroup.name : raw.group_name || '',
    description: String(raw.description || '').trim().slice(0, 120),
    total_cents: totalCents,
    paid_by: paidBy,
    split_type: splitType,
    participant_ids: participantIds,
    splits,
    expense_date: isValidDate(raw.expense_date) ? raw.expense_date : ctx.today,
    missingFields,
  };
}

function normalizeParsedAction(parsed, ctx, transcript = '') {
  const action = String(parsed?.action || 'create_expense').trim();

  if (action === 'navigate') {
    const allowedViews = ['overview', 'personal', 'groups', 'loans', 'more'];
    const view = allowedViews.includes(parsed.view) ? parsed.view : 'overview';
    return {
      action: 'navigate',
      view,
      group_id: parsed.group_id ? Number(parsed.group_id) : null,
      missingFields: [],
      summary: parsed.summary || `Open ${view}`,
    };
  }

  if (action === 'create_shared_expense') {
    const norm = normalizeSharedExpense(parsed, ctx);
    return {
      ...norm,
      summary: parsed.summary || norm.description || 'Shared group bill',
    };
  }

  if (action === 'create_loan') {
    const direction = parsed.direction === 'borrowed' ? 'borrowed' : 'lent';
    const amountCents = toCentsOrNull(parsed.amount);
    const friend = String(parsed.counterparty_name || '').trim().slice(0, 80);
    const dueDate = isValidDate(parsed.due_date) ? parsed.due_date : '';
    const missingFields = [];
    if (!friend) missingFields.push('counterparty_name');
    if (!amountCents) missingFields.push('amount_cents');
    if (!dueDate) missingFields.push('due_date');
    return {
      action: 'create_loan',
      direction,
      counterparty_name: friend,
      amount_cents: amountCents,
      due_date: dueDate || ctx.today,
      note: String(parsed.note || '').trim().slice(0, 160),
      missingFields,
      summary: parsed.summary || `${direction === 'lent' ? 'Lent to' : 'Borrowed from'} ${friend || 'friend'}`,
    };
  }

  if (action === 'create_group_loan') {
    const groups = ctx.groups || [];
    const matchedGroup = groups.find((g) => Number(g.id) === Number(parsed.group_id)) || (groups.length === 1 ? groups[0] : null);
    const members = matchedGroup ? matchedGroup.members.filter((m) => m.id !== ctx.userId) : [];
    let friend = members.find((m) => Number(m.id) === Number(parsed.friend_id));
    if (!friend && typeof parsed.friend_name === 'string' && parsed.friend_name.trim()) {
      const fq = parsed.friend_name.trim().toLowerCase();
      friend = members.find((m) => m.name.toLowerCase().includes(fq) || fq.includes(m.name.toLowerCase()));
    }
    const amountCents = toCentsOrNull(parsed.amount);
    const missingFields = [];
    if (!matchedGroup) missingFields.push('group_id');
    if (!friend) missingFields.push('friend_id');
    if (!amountCents) missingFields.push('amount_cents');
    return {
      action: 'create_group_loan',
      group_id: matchedGroup ? matchedGroup.id : null,
      friend_id: friend ? friend.id : null,
      mode: parsed.mode === 'lend' ? 'lend' : 'borrow',
      amount_cents: amountCents,
      note: String(parsed.note || '').trim().slice(0, 160),
      missingFields,
      summary: parsed.summary || 'Group QR loan request',
    };
  }

  if (action === 'contribute_goal') {
    const goals = ctx.goals || [];
    let matchedGoal = goals.find((g) => Number(g.id) === Number(parsed.goal_id));
    if (!matchedGoal && typeof parsed.goal_title === 'string' && parsed.goal_title.trim()) {
      const gq = parsed.goal_title.trim().toLowerCase();
      matchedGoal = goals.find((g) => g.title.toLowerCase().includes(gq) || gq.includes(g.title.toLowerCase()));
    }
    if (!matchedGoal && goals.length === 1) matchedGoal = goals[0];
    const amountCents = toCentsOrNull(parsed.amount);
    const missingFields = [];
    if (!matchedGoal) missingFields.push('goal_id');
    if (!amountCents) missingFields.push('amount_cents');
    return {
      action: 'contribute_goal',
      goal_id: matchedGoal ? matchedGoal.id : null,
      amount_cents: amountCents,
      contributed_date: isValidDate(parsed.contributed_date) ? parsed.contributed_date : ctx.today,
      note: String(parsed.note || '').trim().slice(0, 140),
      missingFields,
      summary: parsed.summary || `Save to ${matchedGoal?.title || 'goal'}`,
    };
  }

  // Default: create_expense
  const amountCents = toCentsOrNull(parsed?.amount);
  const category = parsed?.category ? normalizeCategory(parsed.category) : '';
  const missingFields = [];
  if (!amountCents) missingFields.push('amount_cents');
  if (!category) missingFields.push('category');
  return {
    action: 'create_expense',
    amount_cents: amountCents,
    category: category || 'Other',
    expense_date: isValidDate(parsed?.expense_date) ? parsed.expense_date : ctx.today,
    note: String(parsed?.note || transcript || '').trim().slice(0, 200),
    is_recurring: Boolean(parsed?.is_recurring),
    day_of_month: Math.min(31, Math.max(1, Number(parsed?.day_of_month) || Number(ctx.today.slice(8, 10)) || 1)),
    missingFields,
    summary: parsed?.summary || 'Personal expense',
  };
}

/**
 * Uses Gemini 3.5 Flash-Lite (with 3.1 Flash-Lite fallback) to convert voice transcript/audio into a validated LedgerHub action.
 */
async function parseVoiceCommand(db, user, input = {}, options = {}) {
  const transcript = typeof input.transcript === 'string' ? input.transcript.trim() : '';
  const audioBase64 = typeof input.audioBase64 === 'string' ? input.audioBase64.trim() : '';
  const mimeType = typeof input.mimeType === 'string' ? input.mimeType.trim() : 'audio/webm';

  if (!transcript && !audioBase64) {
    const err = new Error('Speak or type a command first.');
    err.status = 400;
    throw err;
  }

  const ctx = buildUserVoiceContext(db, user);

  if (typeof options.parseFn === 'function') {
    const customParsed = await options.parseFn({ transcript, audioBase64, ctx });
    return {
      transcript: customParsed.transcript || transcript,
      modelUsed: customParsed.modelUsed || 'mock-voice-parser',
      context: ctx,
      parsed: normalizeParsedAction(customParsed, ctx, transcript),
    };
  }

  const instructionPrompt = [
    'You are the LedgerHub Voice Assistant parser. Users may speak English, Bengali, or mixed Banglish.',
    'Convert the user command into STRICT JSON using ONE of these actions:',
    '',
    '1) "create_expense":',
    '  { "action": "create_expense", "amount": number|null, "category": one of categories, "expense_date": "YYYY-MM-DD", "note": string, "is_recurring": boolean, "day_of_month": number, "summary": string }',
    '2) "create_shared_expense": (use when splitting with a group or multiple friends)',
    '  { "action": "create_shared_expense", "group_id": number|null, "group_name": string, "description": string, "total_amount": number|null, "paid_by": number, "split_type": "equal"|"custom", "participant_ids": [number], "splits": [{"user_id": number, "name": string, "share_amount": number}], "expense_date": "YYYY-MM-DD", "summary": string }',
    '3) "create_loan": (informal IOU outside a group)',
    '  { "action": "create_loan", "direction": "lent"|"borrowed", "counterparty_name": string, "amount": number|null, "due_date": "YYYY-MM-DD"|"", "note": string, "summary": string }',
    '4) "create_group_loan": (QR loan inside a group)',
    '  { "action": "create_group_loan", "group_id": number|null, "friend_id": number|null, "friend_name": string, "mode": "borrow"|"lend", "amount": number|null, "note": string, "summary": string }',
    '5) "contribute_goal":',
    '  { "action": "contribute_goal", "goal_id": number|null, "goal_title": string, "amount": number|null, "contributed_date": "YYYY-MM-DD", "note": string, "summary": string }',
    '6) "navigate":',
    '  { "action": "navigate", "view": "overview"|"personal"|"groups"|"loans"|"more", "group_id": number|null, "summary": string }',
    '',
    'Rules:',
    `- Today is ${ctx.today}. Current user is "${ctx.userName}" (user_id: ${ctx.userId}).`,
    `- Categories: ${JSON.stringify(ctx.categories)}.`,
    `- User's Groups & Members: ${JSON.stringify(ctx.groups)}.`,
    `- User's Goals: ${JSON.stringify(ctx.goals)}.`,
    '- If the user says "I paid" / "me", match paid_by or split user_id to current user_id.',
    '- Leave numbers null or strings empty if NOT spoken by the user so the confirmation screen asks the user to complete them.',
    '- Include optional "transcript" string if input was audio.',
    transcript ? `\nSpoken transcript: "${transcript}"` : '\nTranscribe the attached audio accurately and parse it.',
  ].join('\n');

  const parts = [{ text: instructionPrompt }];
  if (audioBase64) {
    parts.push({ inline_data: { mime_type: mimeType, data: audioBase64 } });
  }

  const { payload, usedModel } = await callGeminiWithFallback({
    contents: [{ role: 'user', parts }],
    generationConfig: { temperature: 0.1, maxOutputTokens: 480, responseMimeType: 'application/json' },
    fetchFn: options.fetchFn,
  });

  const rawText = payload?.candidates?.[0]?.content?.parts?.[0]?.text || '';
  const rawJson = parseGeminiJsonText(rawText);
  const resolvedTranscript = rawJson.transcript || transcript;

  return {
    transcript: resolvedTranscript,
    modelUsed: usedModel,
    context: ctx,
    parsed: normalizeParsedAction(rawJson, ctx, resolvedTranscript),
  };
}

module.exports = {
  buildUserVoiceContext,
  normalizeParsedAction,
  parseVoiceCommand,
};
