# DESIGN.md — UI & Visual Design System

## 1. Design Philosophy
**Calm, trustworthy student fintech.**
Students will often open this on a phone right after splitting a meal or check it on a laptop at the end of the month. The UI should feel fast, clutter-free, and unmistakable at a glance:
- **Zero fluff:** Prioritize immediate actions (*+ Add Expense*, *Confirm*, *Settle Up*) and clear numbers over decorative widgets.
- **Scannable money states:** Consistently distinguish neutral spending, money owed *to* you (positive/emerald), money *you* owe (negative/coral), and budget warnings (amber/red).
- **Mobile-first, laptop-ready:** Works effortlessly on a 375px phone screen and scales cleanly to a 1200px desktop grid.

---

## 2. Color Palette (CSS Custom Properties)
Define these tokens at `:root` in `public/css/styles.css` so every page and Chart.js chart shares one palette:

```css
:root {
  /* Surfaces */
  --bg-page: #F8FAFC;
  --bg-card: #FFFFFF;
  --bg-muted: #F1F5F9;

  /* Borders & Dividers */
  --border-subtle: #E2E8F0;
  --border-strong: #CBD5E1;

  /* Text */
  --text-primary: #0F172A;
  --text-secondary: #475569;
  --text-muted: #64748B;

  /* Brand & Actions */
  --accent-primary: #2563EB;
  --accent-primary-hover: #1D4ED8;
  --accent-primary-soft: #EFF6FF;

  /* Semantic Financial States */
  --positive: #059669;
  --positive-bg: #ECFDF5;
  --negative: #DC2626;
  --negative-bg: #FEF2F2;
  --warning: #D97706;
  --warning-bg: #FFFBEB;

  /* Elevation & Shape */
  --radius-sm: 8px;
  --radius-md: 12px;
  --shadow-card: 0 1px 3px rgba(15, 23, 42, 0.06), 0 1px 2px rgba(15, 23, 42, 0.04);
}
```

---

## 3. Typography & Numeric Discipline
- **Font Stack:** `'Inter', system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif`
- **Tabular Figures:** Apply `font-variant-numeric: tabular-nums;` to **every** currency amount, ledger row, and split input so digits align vertically.
- **Scale:**
  - Page title: `1.5rem` (24px), weight `700`
  - Card title: `1rem` (16px), weight `600`
  - KPI hero figure: `1.75rem` (28px), weight `700`
  - Body / form label: `0.9375rem` (15px), weight `400` / `500`
  - Metadata / dates / badges: `0.8125rem` (13px)

---

## 4. Layout & Responsive Rules
- **Container:** Max width `1120px`, centered, `16px` horizontal padding on mobile, `24px` on desktop.
- **Navigation:**
  - **Mobile (`< 768px`):** Compact top header + sticky bottom tab bar (Dashboard, Personal, Groups, Loans) with `>= 44px` tap targets.
  - **Desktop (`>= 768px`):** Clean top navigation bar or left sidebar (`240px`) + multi-column CSS Grid (`grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 16px;`).
- **Forms & Quick Entry:**
  - Keep forms minimal: Amount, Category, Date, Note.
  - Shared expense modal/panel must have a clear segmented toggle: **Equal Split** vs. **Custom Amounts**, showing live remaining cents (`$0.00 left to assign`) before allowing submit.

---

## 5. Core Components & Patterns
1. **Dashboard Summary Cards:**
   - **Monthly Budget Card:** Spent / Limit, progress bar, and an in-app alert banner (amber at `>= 80%`, red at `>= 100%`).
   - **Group Net Balance Card:** Single net summary (`+$24.50 owed to you` or `-$15.00 you owe`).
   - **Upcoming Loans Card:** Count and total of active/overdue loans.
2. **Status Badges:**
   - `Pending` (amber pill) — awaiting group member confirmation; not yet counted in balances.
   - `Confirmed` (emerald pill) — active in group ledger & debt simplification.
   - `Settled` / `Repaid` (slate/green pill) — completed settlement or loan.
   - `Overdue` (red pill) — unpaid loan past its due date.
3. **Simplified Debt Cards ("Who Pays Whom"):**
   - Render each simplified payment as a clean horizontal row: `[Payer] -> [Amount] -> [Receiver]` + `[Mark Settled]` button.
4. **Chart.js Guidelines:**
   - Wrap every `<canvas>` inside a fixed-height container (`height: 260px` on mobile, `300px` on desktop) with `maintainAspectRatio: false`.
   - Use **Doughnut chart** for spending by category and **Bar chart** for monthly/daily spending comparison.
   - Match dataset colors to `--accent-primary`, `--positive`, `--warning`, `--negative`, and muted slate tones—avoid default neon Chart.js colors.
