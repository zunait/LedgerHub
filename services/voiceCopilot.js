const { getDateInTimeZone, getMonthInTimeZone } = require('./time');
const { isValidDate, isValidMonth } = require('./validators');
const {
  ALLOWED_CATEGORIES,
  normalizeCategory,
  parseGeminiJsonText,
  callGeminiWithFallback,
} = require('./gmailSync');

function buildUserVoiceContext(db, user) {
  const tz = user.timezone || 'UTC';
  const today = getDateInTimeZone(tz);
  const currentMonth = getMonthInTimeZone(tz);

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

  const recentGroupExpenses = db
    .prepare(
      `SELECT se.id, se.group_id, g.name AS group_name, se.description, se.total_cents, se.expense_date, se.status
       FROM shared_expenses se
       JOIN groups g ON g.id = se.group_id
       JOIN group_members gm ON gm.group_id = se.group_id AND gm.user_id = ? AND gm.left_at IS NULL
       WHERE se.voided_at IS NULL
       ORDER BY se.id DESC
       LIMIT 15`
    )
    .all(user.id);

  const goals = db
    .prepare('SELECT id, title, target_cents, version FROM goals WHERE user_id = ? ORDER BY id DESC')
    .all(user.id);

  const recentExpenses = db
    .prepare(
      `SELECT id, amount_cents, category, expense_date, note, version
       FROM personal_expenses
       WHERE user_id = ? AND voided_at IS NULL
       ORDER BY expense_date DESC, id DESC
       LIMIT 20`
    )
    .all(user.id);

  const activeLoans = db
    .prepare(
      `SELECT id, direction, counterparty_name, amount_cents, repaid_cents, due_date, status, note, version
       FROM loans
       WHERE user_id = ? AND voided_at IS NULL
       ORDER BY CASE WHEN status = 'repaid' THEN 1 ELSE 0 END ASC, id DESC
       LIMIT 20`
    )
    .all(user.id);

  const budgetRow = db
    .prepare('SELECT month, limit_cents FROM budgets WHERE user_id = ? AND month = ?')
    .get(user.id, currentMonth);

  return {
    today,
    currentMonth,
    userId: user.id,
    userName: user.name,
    currency: user.currency || 'BDT',
    categories: ALLOWED_CATEGORIES,
    groups: groupContext,
    recentGroupExpenses,
    goals,
    recentExpenses,
    activeLoans,
    budget: budgetRow || { month: currentMonth, limit_cents: null },
  };
}

function toCentsOrNull(val, { allowZero = false } = {}) {
  if (val === null || val === undefined || val === '') return null;
  const num = Number(val);
  if (!Number.isFinite(num) || num > 100_000_000) return null;
  if (allowZero ? num < 0 : num <= 0) return null;
  return Math.round(num * 100);
}

function normalizeSingleExpense(raw, ctx, fallbackNote = '') {
  const amountCents = toCentsOrNull(raw?.amount);
  const category = raw?.category ? normalizeCategory(raw.category) : '';
  const missingFields = [];
  if (!amountCents) missingFields.push('amount_cents');
  if (!category) missingFields.push('category');
  const expenseDate = isValidDate(raw?.expense_date) ? raw.expense_date : ctx.today;
  return {
    action: 'create_expense',
    amount_cents: amountCents,
    category: category || 'Other',
    expense_date: expenseDate,
    note: String(raw?.note ?? fallbackNote ?? '').trim().slice(0, 200),
    is_recurring: Boolean(raw?.is_recurring),
    day_of_month: Math.min(31, Math.max(1, Number(raw?.day_of_month) || Number(expenseDate.slice(8, 10)) || 1)),
    missingFields,
    summary: raw?.summary || 'Personal expense',
  };
}

function matchExpense(raw, ctx) {
  const list = ctx.recentExpenses || [];
  let hit = list.find((e) => Number(e.id) === Number(raw.expense_id));
  if (!hit) {
    const q = String(raw.search_note || raw.target_note || raw.note || raw.category || '')
      .trim()
      .toLowerCase();
    if (q) {
      hit =
        list.find((e) => (e.note || '').toLowerCase().includes(q) || q.includes((e.note || '').toLowerCase())) ||
        list.find((e) => e.category.toLowerCase().includes(q) || q.includes(e.category.toLowerCase()));
    }
    if (!hit && raw.match_amount) {
      const targetCents = toCentsOrNull(raw.match_amount);
      if (targetCents) hit = list.find((e) => e.amount_cents === targetCents);
    }
  }
  return hit || null;
}

function matchLoan(raw, ctx) {
  const list = ctx.activeLoans || [];
  let hit = list.find((l) => Number(l.id) === Number(raw.loan_id));
  if (!hit && typeof raw.counterparty_name === 'string' && raw.counterparty_name.trim()) {
    const fq = raw.counterparty_name.trim().toLowerCase();
    hit = list.find(
      (l) => l.counterparty_name.toLowerCase().includes(fq) || fq.includes(l.counterparty_name.toLowerCase())
    );
  }
  return hit || null;
}

function matchGoal(raw, ctx) {
  const goals = ctx.goals || [];
  let hit = goals.find((g) => Number(g.id) === Number(raw.goal_id));
  if (!hit && typeof raw.goal_title === 'string' && raw.goal_title.trim()) {
    const gq = raw.goal_title.trim().toLowerCase();
    hit = goals.find((g) => g.title.toLowerCase().includes(gq) || gq.includes(g.title.toLowerCase()));
  }
  if (!hit && goals.length === 1) hit = goals[0];
  return hit || null;
}

function matchGroup(raw, ctx) {
  const groups = ctx.groups || [];
  let matched = groups.find((g) => Number(g.id) === Number(raw.group_id));
  if (!matched && typeof raw.group_name === 'string' && raw.group_name.trim()) {
    const q = raw.group_name.trim().toLowerCase();
    matched = groups.find((g) => g.name.toLowerCase().includes(q) || q.includes(g.name.toLowerCase()));
  }
  if (!matched && groups.length === 1) matched = groups[0];
  return matched || null;
}

function normalizeSharedExpense(raw, ctx) {
  const matchedGroup = matchGroup(raw, ctx);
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

function normalizeSingleAction(parsed, ctx, transcript = '') {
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

  if (action === 'create_group') {
    const name = String(parsed.name || parsed.group_name || '').trim().slice(0, 80);
    return {
      action: 'create_group',
      name,
      missingFields: name ? [] : ['name'],
      summary: parsed.summary || `Create group ${name || ''}`.trim(),
    };
  }

  if (action === 'delete_shared_expense') {
    const list = ctx.recentGroupExpenses || [];
    let hit = list.find((e) => Number(e.id) === Number(parsed.expense_id));
    if (!hit) {
      const q = String(parsed.description || parsed.search_note || '').trim().toLowerCase();
      if (q) {
        hit = list.find((e) => (e.description || '').toLowerCase().includes(q) || q.includes((e.description || '').toLowerCase()));
      }
    }
    return {
      action: 'delete_shared_expense',
      expense_id: hit ? hit.id : null,
      group_id: hit ? hit.group_id : matchGroup(parsed, ctx)?.id || null,
      missingFields: hit ? [] : ['expense_id'],
      summary: parsed.summary || `Delete shared bill ${hit?.description || ''}`.trim(),
    };
  }

  if (action === 'set_budget') {
    const month = isValidMonth(parsed.month) ? parsed.month : ctx.currentMonth;
    const limitCents = toCentsOrNull(parsed.limit_amount ?? parsed.amount, { allowZero: true });
    return {
      action: 'set_budget',
      month,
      limit_cents: limitCents,
      missingFields: limitCents === null ? ['limit_cents'] : [],
      summary: parsed.summary || `Set ${month} budget`,
    };
  }

  if (action === 'update_expense') {
    const matched = matchExpense(parsed, ctx);
    const amountCents = toCentsOrNull(parsed.amount) || (matched ? matched.amount_cents : null);
    const category = parsed.category
      ? normalizeCategory(parsed.category)
      : matched
        ? matched.category
        : 'Other';
    const missingFields = [];
    if (!matched) missingFields.push('expense_id');
    if (!amountCents) missingFields.push('amount_cents');
    return {
      action: 'update_expense',
      expense_id: matched ? matched.id : null,
      amount_cents: amountCents,
      category,
      expense_date: isValidDate(parsed.expense_date)
        ? parsed.expense_date
        : matched?.expense_date || ctx.today,
      note:
        parsed.note !== undefined && parsed.note !== ''
          ? String(parsed.note).trim().slice(0, 200)
          : matched?.note || '',
      missingFields,
      summary: parsed.summary || `Update ${matched?.category || 'expense'}`,
    };
  }

  if (action === 'delete_expense') {
    const matched = matchExpense(parsed, ctx);
    return {
      action: 'delete_expense',
      expense_id: matched ? matched.id : null,
      missingFields: matched ? [] : ['expense_id'],
      summary: parsed.summary || `Delete ${matched?.note || matched?.category || 'expense'}`,
    };
  }

  if (action === 'update_loan' || action === 'repay_loan' || action === 'delete_loan') {
    const matched = matchLoan(parsed, ctx);
    const missingFields = matched ? [] : ['loan_id'];
    if (action === 'delete_loan') {
      return {
        action: 'delete_loan',
        loan_id: matched ? matched.id : null,
        missingFields,
        summary: parsed.summary || `Delete loan with ${matched?.counterparty_name || 'friend'}`,
      };
    }
    if (action === 'repay_loan') {
      const remaining = matched ? Math.max(0, matched.amount_cents - Number(matched.repaid_cents || 0)) : null;
      const repayCents = toCentsOrNull(parsed.repay_amount ?? parsed.amount) || remaining;
      if (!repayCents) missingFields.push('amount_cents');
      return {
        action: 'repay_loan',
        loan_id: matched ? matched.id : null,
        amount_cents: repayCents,
        note: String(parsed.note || '').trim().slice(0, 160),
        missingFields,
        summary: parsed.summary || `Record repayment for ${matched?.counterparty_name || 'loan'}`,
      };
    }
    const direction =
      parsed.direction === 'lent' || parsed.direction === 'borrowed'
        ? parsed.direction
        : matched?.direction || 'lent';
    const amountCents = toCentsOrNull(parsed.amount) || matched?.amount_cents || null;
    if (!amountCents) missingFields.push('amount_cents');
    return {
      action: 'update_loan',
      loan_id: matched ? matched.id : null,
      direction,
      counterparty_name: String(parsed.counterparty_name || matched?.counterparty_name || '').trim().slice(0, 80),
      amount_cents: amountCents,
      due_date: isValidDate(parsed.due_date) ? parsed.due_date : matched?.due_date || ctx.today,
      note:
        parsed.note !== undefined && parsed.note !== ''
          ? String(parsed.note).trim().slice(0, 160)
          : matched?.note || '',
      missingFields,
      summary: parsed.summary || `Update loan with ${matched?.counterparty_name || 'friend'}`,
    };
  }

  if (action === 'update_goal' || action === 'delete_goal') {
    const matched = matchGoal(parsed, ctx);
    const missingFields = matched ? [] : ['goal_id'];
    if (action === 'delete_goal') {
      return {
        action: 'delete_goal',
        goal_id: matched ? matched.id : null,
        missingFields,
        summary: parsed.summary || `Delete goal ${matched?.title || ''}`.trim(),
      };
    }
    const title = String(parsed.new_title || parsed.title || matched?.title || '').trim().slice(0, 80);
    const targetCents = toCentsOrNull(parsed.target_amount ?? parsed.amount) || matched?.target_cents || null;
    if (!title) missingFields.push('title');
    if (!targetCents) missingFields.push('target_cents');
    return {
      action: 'update_goal',
      goal_id: matched ? matched.id : null,
      title,
      target_cents: targetCents,
      missingFields,
      summary: parsed.summary || `Update goal ${title}`,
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
    const matchedGroup = matchGroup(parsed, ctx);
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
    const matchedGoal = matchGoal(parsed, ctx);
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

  return normalizeSingleExpense(parsed, ctx, transcript);
}

function normalizeParsedAction(parsed, ctx, transcript = '') {
  const rawList = Array.isArray(parsed?.actions)
    ? parsed.actions
    : Array.isArray(parsed?.items)
      ? parsed.items.map((it) => ({ action: 'create_expense', ...it }))
      : null;

  if (rawList && rawList.length > 1) {
    const actions = rawList.slice(0, 12).map((item) => normalizeSingleAction(item, ctx, ''));
    const hasMissing = actions.some((a) => (a.missingFields || []).length > 0);
    return {
      action: 'batch',
      actions,
      missingFields: hasMissing ? ['actions'] : [],
      summary: parsed?.summary || `${actions.length} actions`,
    };
  }

  if (rawList && rawList.length === 1) {
    return normalizeSingleAction(rawList[0], ctx, transcript);
  }

  return normalizeSingleAction(parsed, ctx, transcript);
}

/**
 * Uses Gemini 3.5 Flash-Lite (with 3.1 Flash-Lite fallback) to convert voice transcript/audio into validated LedgerHub action(s).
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
    'Convert the user command into STRICT JSON using EITHER a single action object OR a "batch" of multiple actions.',
    '',
    'CRITICAL MULTI-ACTION RULE:',
    '- If the user mentions 2 or more items or mixed actions in one message (for example: rickshaw 50 + kacchi 150 + coke 70 + lent 500 to Rifat), return:',
    '  { "action": "batch", "actions": [ <action1>, <action2>, ... ], "summary": string }',
    '- Preserve EVERY single expense, loan, group split, update, or delete mentioned. NEVER drop non-expense items like loans!',
    '',
    'Supported single action schemas:',
    '1) "create_expense": { "action": "create_expense", "amount": number|null, "category": one of categories, "expense_date": "YYYY-MM-DD", "note": string, "is_recurring": boolean, "day_of_month": number, "summary": string }',
    '2) "update_expense": { "action": "update_expense", "expense_id": number|null, "search_note": string, "amount": number|null, "category": one of categories|"", "expense_date": "YYYY-MM-DD"|"", "note": string, "summary": string }',
    '3) "delete_expense": { "action": "delete_expense", "expense_id": number|null, "search_note": string, "match_amount": number|null, "summary": string }',
    '4) "set_budget": { "action": "set_budget", "month": "YYYY-MM", "limit_amount": number|null, "summary": string }',
    '5) "create_group": { "action": "create_group", "name": string, "summary": string }',
    '6) "create_shared_expense": { "action": "create_shared_expense", "group_id": number|null, "group_name": string, "description": string, "total_amount": number|null, "paid_by": number, "split_type": "equal"|"custom", "participant_ids": [number], "splits": [{"user_id": number, "name": string, "share_amount": number}], "expense_date": "YYYY-MM-DD", "summary": string }',
    '7) "delete_shared_expense": { "action": "delete_shared_expense", "group_id": number|null, "expense_id": number|null, "description": string, "summary": string }',
    '8) "create_loan": { "action": "create_loan", "direction": "lent"|"borrowed", "counterparty_name": string, "amount": number|null, "due_date": "YYYY-MM-DD"|"", "note": string, "summary": string }',
    '9) "update_loan": { "action": "update_loan", "loan_id": number|null, "counterparty_name": string, "direction": "lent"|"borrowed"|"", "amount": number|null, "due_date": "YYYY-MM-DD"|"", "note": string, "summary": string }',
    '10) "repay_loan": { "action": "repay_loan", "loan_id": number|null, "counterparty_name": string, "repay_amount": number|null, "note": string, "summary": string }',
    '11) "delete_loan": { "action": "delete_loan", "loan_id": number|null, "counterparty_name": string, "summary": string }',
    '12) "create_group_loan": { "action": "create_group_loan", "group_id": number|null, "friend_id": number|null, "friend_name": string, "mode": "borrow"|"lend", "amount": number|null, "note": string, "summary": string }',
    '13) "contribute_goal" | "update_goal" | "delete_goal":',
    '  - contribute_goal: { "action": "contribute_goal", "goal_id": number|null, "goal_title": string, "amount": number|null, "contributed_date": "YYYY-MM-DD", "note": string, "summary": string }',
    '  - update_goal: { "action": "update_goal", "goal_id": number|null, "goal_title": string, "new_title": string, "target_amount": number|null, "summary": string }',
    '  - delete_goal: { "action": "delete_goal", "goal_id": number|null, "goal_title": string, "summary": string }',
    '14) "navigate": { "action": "navigate", "view": "overview"|"personal"|"groups"|"loans"|"more", "group_id": number|null, "summary": string }',
    '',
    'Context Rules:',
    `- Today is ${ctx.today}. Current month is ${ctx.currentMonth}. Current user is "${ctx.userName}" (user_id: ${ctx.userId}).`,
    `- Categories: ${JSON.stringify(ctx.categories)}.`,
    `- User's Groups & Members: ${JSON.stringify(ctx.groups)}.`,
    `- Recent Group Bills: ${JSON.stringify(ctx.recentGroupExpenses)}.`,
    `- User's Goals: ${JSON.stringify(ctx.goals)}.`,
    `- Recent Personal Expenses: ${JSON.stringify(ctx.recentExpenses)}.`,
    `- User's Loans: ${JSON.stringify(ctx.activeLoans)}.`,
    `- Current Budget: ${JSON.stringify(ctx.budget)}.`,
    '- If the user says "I paid" / "me", match paid_by or split user_id to current user_id.',
    '- Leave numbers null or strings empty if NOT spoken by the user so the confirmation screen highlights missing fields cleanly.',
    transcript ? `\nSpoken transcript: "${transcript}"` : '\nTranscribe the attached audio accurately and parse it.',
  ].join('\n');

  const parts = [{ text: instructionPrompt }];
  if (audioBase64) {
    parts.push({ inline_data: { mime_type: mimeType, data: audioBase64 } });
  }

  const { payload, usedModel } = await callGeminiWithFallback({
    contents: [{ role: 'user', parts }],
    generationConfig: { temperature: 0.1, maxOutputTokens: 1400, responseMimeType: 'application/json' },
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
