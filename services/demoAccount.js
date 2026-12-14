const { hashPassword } = require('./password');
const { getFxMicrosForCurrency } = require('./currency');
const { getMonthInTimeZone } = require('./time');
const { shiftMonth } = require('./analytics');

const DEMO_EMAIL = 'demo@ledgerhub.dev';
const DEMO_PASSWORD = 'Demo@1234';

/**
 * Ensures the pre-verified presentation demo account exists on fresh/local setups
 * where email/SMTP or external APIs may not be configured.
 */
function ensureDemoAccount(db, targetMonth = null) {
  const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(DEMO_EMAIL);
  if (existing) {
    return { created: false, userId: existing.id };
  }

  const currency = 'BDT';
  const fx = getFxMicrosForCurrency(currency);
  const month = targetMonth || getMonthInTimeZone('Asia/Dhaka');
  const prevMonth = shiftMonth(month, -1);
  const passHash = hashPassword(DEMO_PASSWORD);

  db.exec('BEGIN IMMEDIATE;');
  try {
    const insUser = db.prepare(
      `INSERT INTO users (name, email, password_hash, currency, timezone, email_verified_at, is_admin)
       VALUES (?, ?, ?, ?, ?, datetime('now'), 0)`
    );
    const demoId = Number(insUser.run('Demo Student', DEMO_EMAIL, passHash, currency, 'Asia/Dhaka').lastInsertRowid);

    const ensureRoommate = (name, email) => {
      const hit = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
      if (hit) return hit.id;
      return Number(insUser.run(name, email, passHash, currency, 'Asia/Dhaka').lastInsertRowid);
    };
    const roommateAId = ensureRoommate('Rifat Ahmed', 'roommate.a@ledgerhub.dev');
    const roommateBId = ensureRoommate('Tusar Khan', 'roommate.b@ledgerhub.dev');

    const insBudget = db.prepare('INSERT INTO budgets (user_id, month, limit_cents, currency) VALUES (?, ?, ?, ?)');
    insBudget.run(demoId, month, 1200000, currency);
    insBudget.run(demoId, prevMonth, 1200000, currency);

    const insExp = db.prepare(
      `INSERT INTO personal_expenses (user_id, amount_cents, currency, fx_rate_micros, category, note, expense_date)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    );
    insExp.run(demoId, 22000, currency, fx, 'Food & Drink', 'Hall Mess Lunch', `${month}-02`);
    insExp.run(demoId, 110000, currency, fx, 'Groceries', 'Weekly groceries', `${month}-04`);
    insExp.run(demoId, 65000, currency, fx, 'Textbooks & Study', 'Algorithms Textbook', `${month}-06`);
    insExp.run(demoId, 50000, currency, fx, 'Transport', 'Campus Bus Pass', `${month}-08`);
    insExp.run(demoId, 32000, currency, fx, 'Coffee & Snacks', 'Lab Team Coffee', `${month}-10`);
    insExp.run(demoId, 38000, currency, fx, 'Food & Drink', 'Kacchi & Mojo', `${month}-12`);
    insExp.run(demoId, 42000, currency, fx, 'Transport', 'Bus fare last month', `${prevMonth}-11`);
    insExp.run(demoId, 95000, currency, fx, 'Food & Drink', 'Mess meals last month', `${prevMonth}-18`);

    const goalId = Number(
      db
        .prepare('INSERT INTO goals (user_id, title, target_cents, currency) VALUES (?, ?, ?, ?)')
        .run(demoId, 'Laptop Savings Goal', 5000000, currency).lastInsertRowid
    );
    const insGc = db.prepare(
      `INSERT INTO goal_contributions (goal_id, user_id, amount_cents, currency, fx_rate_micros, note, contributed_date)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    );
    insGc.run(goalId, demoId, 300000, currency, fx, 'Prior savings', `${prevMonth}-22`);
    insGc.run(goalId, demoId, 250000, currency, fx, 'Monthly deposit', `${month}-09`);

    const insLoan = db.prepare(
      `INSERT INTO loans (user_id, direction, counterparty_name, amount_cents, repaid_cents, currency, fx_rate_micros, due_date, status, note)
       VALUES (?, ?, ?, ?, 0, ?, ?, ?, 'pending', ?)`
    );
    insLoan.run(demoId, 'lent', 'Reduan', 80000, currency, fx, `${month}-20`, 'Shared hostel supplies');
    insLoan.run(demoId, 'borrowed', 'Tariq', 35000, currency, fx, `${prevMonth}-25`, 'Bus fare');

    db.prepare(
      'INSERT INTO recurring_expenses (user_id, title, amount_cents, category, day_of_month) VALUES (?, ?, ?, ?, ?)'
    ).run(demoId, 'Hostel Seat Rent', 250000, 'Rent & Utilities', 5);

    const inviteHit = db.prepare('SELECT id FROM groups WHERE invite_code = ?').get('DEMO4B01');
    const inviteCode = inviteHit ? `DEMO${demoId}` : 'DEMO4B01';
    const grpId = Number(
      db
        .prepare('INSERT INTO groups (name, invite_code, base_currency, created_by) VALUES (?, ?, ?, ?)')
        .run('Hostel Flat 4B', inviteCode, currency, demoId).lastInsertRowid
    );
    const insMem = db.prepare('INSERT INTO group_members (group_id, user_id) VALUES (?, ?)');
    insMem.run(grpId, demoId);
    insMem.run(grpId, roommateAId);
    insMem.run(grpId, roommateBId);

    const se1 = Number(
      db
        .prepare(
          `INSERT INTO shared_expenses (group_id, paid_by, description, total_cents, currency, fx_rate_micros, split_type, status, expense_date)
           VALUES (?, ?, ?, ?, ?, ?, 'equal', 'confirmed', ?)`
        )
        .run(grpId, demoId, 'Hostel Wi-Fi & Electricity', 180000, currency, fx, `${month}-05`).lastInsertRowid
    );
    const insConfirmedSplit = db.prepare(
      `INSERT INTO shared_expense_splits (expense_id, user_id, share_cents, confirm_status, confirmed_at)
       VALUES (?, ?, ?, 'confirmed', datetime('now'))`
    );
    insConfirmedSplit.run(se1, demoId, 60000);
    insConfirmedSplit.run(se1, roommateAId, 60000);
    insConfirmedSplit.run(se1, roommateBId, 60000);

    const se2 = Number(
      db
        .prepare(
          `INSERT INTO shared_expenses (group_id, paid_by, description, total_cents, currency, fx_rate_micros, split_type, status, expense_date)
           VALUES (?, ?, ?, ?, ?, ?, 'equal', 'pending', ?)`
        )
        .run(grpId, roommateAId, 'Group Tea & Snacks', 60000, currency, fx, `${month}-12`).lastInsertRowid
    );
    db.prepare(
      `INSERT INTO shared_expense_splits (expense_id, user_id, share_cents, confirm_status)
       VALUES (?, ?, ?, 'pending')`
    ).run(se2, demoId, 20000);
    insConfirmedSplit.run(se2, roommateAId, 20000);
    insConfirmedSplit.run(se2, roommateBId, 20000);

    db.exec('COMMIT;');
    return { created: true, userId: demoId };
  } catch (err) {
    try {
      db.exec('ROLLBACK;');
    } catch {}
    throw err;
  }
}

module.exports = {
  DEMO_EMAIL,
  DEMO_PASSWORD,
  ensureDemoAccount,
};
