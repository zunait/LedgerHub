(function () {
  window.LedgerViews = window.LedgerViews || {};

  const SHORT_MONTHS = [
    'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
    'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
  ];

  function h(tag, opts = {}, ...children) {
    const { className, attrs, style, on, text, ...domProps } = opts || {};
    const initProps = {};
    if (className) initProps.className = className;
    const safeChildren = children
      .flat()
      .filter((c) => c !== null && c !== undefined && c !== false);
    const node = window.LedgerUtils.el(tag, initProps, ...safeChildren);
    if (className && node.className !== className) {
      node.className = className;
    }
    if (text !== undefined && text !== null) {
      node.textContent = String(text);
    }
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v !== undefined && v !== null && v !== false) {
          node.setAttribute(k, v === true ? '' : String(v));
        }
      }
    }
    if (style && typeof style === 'object') {
      Object.assign(node.style, style);
    }
    for (const [k, v] of Object.entries(domProps)) {
      if (v !== undefined && v !== null) {
        node[k] = v;
      }
    }
    if (on) {
      for (const [evt, fn] of Object.entries(on)) {
        if (typeof fn === 'function') {
          node.addEventListener(evt, fn);
        }
      }
    }
    return node;
  }

  function parseAmountInput(raw, allowZero = false) {
    try {
      const cents = window.LedgerUtils.parseDollarsToCents(String(raw ?? '').trim(), { allowZero });
      if (Number.isInteger(cents) && (allowZero ? cents >= 0 : cents > 0)) {
        return cents;
      }
      return null;
    } catch {
      return null;
    }
  }

  function setInlineError(box, message) {
    if (!message) {
      box.textContent = '';
      box.classList.add('hidden');
      return;
    }
    box.textContent = message;
    box.classList.remove('hidden');
  }

  function formatShortDate(raw, includeYear = false) {
    if (!raw || typeof raw !== 'string') return '';
    const match = raw.slice(0, 10).match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!match) return raw;
    const year = Number(match[1]);
    const month = SHORT_MONTHS[Number(match[2]) - 1] || '';
    const day = Number(match[3]);
    return includeYear ? `${month} ${day}, ${year}` : `${month} ${day}`;
  }

  function styleSelectLikeInput(selectEl) {
    Object.assign(selectEl.style, {
      minHeight: '44px',
      padding: '8px 12px',
      border: '1px solid var(--border-strong)',
      borderRadius: 'var(--radius-sm)',
      font: 'inherit',
      fontSize: 'max(1rem, 1em)',
      color: 'var(--text-primary)',
      backgroundColor: 'var(--bg-card)',
      width: '100%',
    });
    return selectEl;
  }

  function getBalanceTextColor(cents) {
    if (cents > 0) return 'var(--positive)';
    if (cents < 0) return 'var(--negative)';
    return 'var(--text-muted)';
  }

  function getExpenseBadgeClass(status) {
    if (status === 'confirmed') return 'badge badge-confirmed';
    if (status === 'rejected') return 'badge badge-rejected';
    return 'badge badge-pending';
  }

  function formatStatusLabel(status) {
    if (status === 'confirmed') return 'Confirmed';
    if (status === 'rejected') return 'Rejected';
    return 'Pending';
  }

  function makeStatusTag(status) {
    return h('span', { className: getExpenseBadgeClass(status) }, formatStatusLabel(status));
  }

  async function copyText(text) {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return;
    }
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    document.body.removeChild(ta);
  }

  async function triggerRefresh(containerEl, ctx) {
    if (ctx && typeof ctx.refreshAll === 'function') {
      await ctx.refreshAll();
    } else {
      await render(containerEl, ctx);
    }
  }

  function openNewGroupDialog(containerEl, ctx) {
    const errorBox = h('div', {
      className: 'alert alert-error hidden',
      attrs: { role: 'alert' },
    });
    const nameInput = h('input', {
      id: 'new-group-name',
      name: 'name',
      type: 'text',
      placeholder: 'e.g. Maple St Apartment',
      attrs: { required: true, maxlength: 80, autocomplete: 'off' },
    });
    const submitBtn = h(
      'button',
      { className: 'btn btn-primary', type: 'submit' },
      'Create Group'
    );
    const cancelBtn = h(
      'button',
      {
        className: 'btn btn-secondary',
        type: 'button',
        on: { click: () => window.LedgerUtils.closeDialog() },
      },
      'Cancel'
    );

    const form = h(
      'form',
      {
        className: 'form-stack',
        on: {
          submit: async (event) => {
            event.preventDefault();
            setInlineError(errorBox, '');
            const name = nameInput.value.trim();
            if (!name) {
              setInlineError(errorBox, 'Please enter a group name.');
              nameInput.focus();
              return;
            }
            submitBtn.disabled = true;
            submitBtn.textContent = 'Creating...';
            try {
              const res = await window.LedgerApi.createGroup({ name });
              if (ctx && ctx.state && res.group) {
                ctx.state.selectedGroupId = res.group.id;
              }
              window.LedgerUtils.closeDialog();
              window.LedgerUtils.announce(`Created group "${name}"`, 'success');
              await triggerRefresh(containerEl, ctx);
            } catch (err) {
              setInlineError(errorBox, err.message || 'Failed to create group.');
              submitBtn.disabled = false;
              submitBtn.textContent = 'Create Group';
            }
          },
        },
      },
      errorBox,
      h(
        'div',
        { className: 'field' },
        h('label', { attrs: { for: 'new-group-name' } }, 'Group Name'),
        nameInput
      ),
      h(
        'div',
        {
          style: {
            display: 'flex',
            justifyContent: 'flex-end',
            gap: '10px',
            marginTop: '6px',
            flexWrap: 'wrap',
          },
        },
        cancelBtn,
        submitBtn
      )
    );

    window.LedgerUtils.openDialog('Create New Group', form);
  }

  function openJoinGroupDialog(containerEl, ctx) {
    const errorBox = h('div', {
      className: 'alert alert-error hidden',
      attrs: { role: 'alert' },
    });
    const codeInput = h('input', {
      id: 'join-group-code',
      name: 'invite_code',
      type: 'text',
      placeholder: 'e.g. A1B2C3D4',
      attrs: { required: true, maxlength: 16, autocomplete: 'off' },
      style: { textTransform: 'uppercase', letterSpacing: '0.06em' },
    });
    const submitBtn = h(
      'button',
      { className: 'btn btn-primary', type: 'submit' },
      'Join Group'
    );
    const cancelBtn = h(
      'button',
      {
        className: 'btn btn-secondary',
        type: 'button',
        on: { click: () => window.LedgerUtils.closeDialog() },
      },
      'Cancel'
    );

    const form = h(
      'form',
      {
        className: 'form-stack',
        on: {
          submit: async (event) => {
            event.preventDefault();
            setInlineError(errorBox, '');
            const inviteCode = codeInput.value.trim().toUpperCase();
            if (!inviteCode) {
              setInlineError(errorBox, 'Please enter an invite code.');
              codeInput.focus();
              return;
            }
            submitBtn.disabled = true;
            submitBtn.textContent = 'Joining...';
            try {
              const res = await window.LedgerApi.joinGroup({ invite_code: inviteCode });
              if (ctx && ctx.state && res.group) {
                ctx.state.selectedGroupId = res.group.id;
              }
              window.LedgerUtils.closeDialog();
              window.LedgerUtils.announce(
                `Joined "${res.group ? res.group.name : 'group'}"`,
                'success'
              );
              await triggerRefresh(containerEl, ctx);
            } catch (err) {
              setInlineError(errorBox, err.message || 'Could not join group.');
              submitBtn.disabled = false;
              submitBtn.textContent = 'Join Group';
            }
          },
        },
      },
      errorBox,
      h(
        'div',
        { className: 'field' },
        h('label', { attrs: { for: 'join-group-code' } }, 'Invite Code'),
        codeInput
      ),
      h(
        'div',
        {
          style: {
            display: 'flex',
            justifyContent: 'flex-end',
            gap: '10px',
            marginTop: '6px',
            flexWrap: 'wrap',
          },
        },
        cancelBtn,
        submitBtn
      )
    );

    window.LedgerUtils.openDialog('Join Group by Code', form);
  }

  function openSplitExpenseDialog(group, members, containerEl, ctx) {
    const { formatCents, getTodayDate } = window.LedgerUtils;
    const errorBox = h('div', {
      className: 'alert alert-error hidden',
      attrs: { role: 'alert' },
    });

    const descInput = h('input', {
      id: 'split-description',
      name: 'description',
      type: 'text',
      placeholder: 'e.g. Groceries, Utilities, Dinner',
      attrs: { required: true, maxlength: 120 },
    });

    const totalInput = h('input', {
      id: 'split-total',
      name: 'total',
      type: 'text',
      className: 'tabular-nums',
      placeholder: '0.00',
      attrs: { required: true, inputmode: 'decimal' },
    });

    const dateInput = h('input', {
      id: 'split-date',
      name: 'expense_date',
      type: 'date',
      value: getTodayDate(),
      attrs: { required: true },
    });

    const paidBySelect = styleSelectLikeInput(
      h(
        'select',
        { id: 'split-paid-by', name: 'paid_by' },
        ...members.map((m) =>
          h('option', { value: String(m.id) }, m.id === ctx?.user?.id ? `${m.name} (You)` : m.name)
        )
      )
    );
    const defaultPayer =
      members.find((m) => m.id === ctx?.user?.id)?.id || members[0]?.id;
    if (defaultPayer !== undefined) {
      paidBySelect.value = String(defaultPayer);
    }

    let splitType = 'equal';

    const equalBtn = h(
      'button',
      {
        type: 'button',
        className: 'tab-btn active',
        attrs: { 'aria-pressed': 'true' },
      },
      'Equal Split'
    );
    const customBtn = h(
      'button',
      {
        type: 'button',
        className: 'tab-btn',
        attrs: { 'aria-pressed': 'false' },
      },
      'Custom Amounts'
    );
    const segmentedRow = h(
      'div',
      {
        className: 'segmented tab-row',
        style: { marginBottom: '4px' },
      },
      equalBtn,
      customBtn
    );

    const equalPreview = h('div', {
      className: 'tabular-nums',
      style: {
        padding: '10px 12px',
        borderRadius: 'var(--radius-sm)',
        backgroundColor: 'var(--bg-muted)',
        color: 'var(--text-secondary)',
        fontSize: '0.875rem',
        fontWeight: '500',
      },
    });

    const participantCheckboxes = members.map((member) => {
      const cb = h('input', {
        type: 'checkbox',
        value: String(member.id),
        checked: true,
        style: { width: '18px', height: '18px', accentColor: 'var(--accent-primary)' },
      });
      const label = h(
        'label',
        {
          style: {
            display: 'flex',
            alignItems: 'center',
            gap: '10px',
            padding: '8px 10px',
            borderRadius: 'var(--radius-sm)',
            border: '1px solid var(--border-subtle)',
            cursor: 'pointer',
            backgroundColor: 'var(--bg-card)',
          },
        },
        cb,
        h('span', {}, member.id === ctx?.user?.id ? `${member.name} (You)` : member.name)
      );
      return { member, cb, label };
    });

    const equalPanel = h(
      'div',
      { className: 'form-stack', style: { gap: '10px' } },
      h(
        'div',
        {
          style: {
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))',
            gap: '8px',
          },
        },
        ...participantCheckboxes.map((p) => p.label)
      ),
      equalPreview
    );

    const customRemainingBanner = h('div', {
      className: 'tabular-nums',
      style: {
        padding: '10px 12px',
        borderRadius: 'var(--radius-sm)',
        fontSize: '0.875rem',
        fontWeight: '600',
      },
    });

    const customRows = members.map((member) => {
      const inputId = `custom-share-${member.id}`;
      const amountInput = h('input', {
        id: inputId,
        type: 'text',
        className: 'tabular-nums',
        placeholder: '0.00',
        attrs: { inputmode: 'decimal' },
        style: {
          minHeight: '42px',
          padding: '8px 10px',
          border: '1px solid var(--border-strong)',
          borderRadius: 'var(--radius-sm)',
          font: 'inherit',
          width: '120px',
          textAlign: 'right',
        },
      });
      const row = h(
        'div',
        {
          style: {
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '12px',
            padding: '8px 0',
            borderBottom: '1px solid var(--border-subtle)',
          },
        },
        h(
          'label',
          {
            attrs: { for: inputId },
            style: { fontWeight: '500', color: 'var(--text-primary)' },
          },
          member.id === ctx?.user?.id ? `${member.name} (You)` : member.name
        ),
        amountInput
      );
      return { member, amountInput, row };
    });

    const customPanel = h(
      'div',
      { className: 'form-stack hidden', style: { gap: '10px' } },
      h('div', { className: 'form-stack', style: { gap: '4px' } }, ...customRows.map((r) => r.row)),
      customRemainingBanner
    );

    function updateEqualPreview() {
      const totalCents = parseAmountInput(totalInput.value, false);
      const checkedCount = participantCheckboxes.filter((p) => p.cb.checked).length;

      if (checkedCount === 0) {
        equalPreview.textContent = 'Select at least 1 participant.';
        equalPreview.style.backgroundColor = 'var(--negative-bg)';
        equalPreview.style.color = 'var(--negative)';
        return;
      }

      equalPreview.style.backgroundColor = 'var(--bg-muted)';
      equalPreview.style.color = 'var(--text-secondary)';

      if (totalCents === null) {
        equalPreview.textContent = `${checkedCount} participant${checkedCount === 1 ? '' : 's'} selected`;
        return;
      }

      const floor = Math.floor(totalCents / checkedCount);
      const remainder = totalCents % checkedCount;
      if (remainder === 0) {
        equalPreview.textContent = `${formatCents(floor)} each (${checkedCount} people)`;
      } else {
        equalPreview.textContent = `~${formatCents(floor)} each (${remainder} pay ${formatCents(floor + 1)})`;
      }
    }

    function updateCustomPreview() {
      const totalCents = parseAmountInput(totalInput.value, false);
      let assignedSum = 0;
      let hasInvalid = false;

      for (const r of customRows) {
        const raw = r.amountInput.value.trim();
        if (raw === '') continue;
        const cents = parseAmountInput(raw, true);
        if (cents === null) {
          hasInvalid = true;
        } else {
          assignedSum += cents;
        }
      }

      if (hasInvalid) {
        customRemainingBanner.textContent = 'Enter valid non-negative dollar amounts for each member.';
        customRemainingBanner.style.backgroundColor = 'var(--negative-bg)';
        customRemainingBanner.style.color = 'var(--negative)';
        return;
      }

      if (totalCents === null) {
        customRemainingBanner.textContent = 'Enter a total amount above to assign shares.';
        customRemainingBanner.style.backgroundColor = 'var(--bg-muted)';
        customRemainingBanner.style.color = 'var(--text-secondary)';
        return;
      }

      const diff = totalCents - assignedSum;
      if (diff === 0) {
        customRemainingBanner.textContent = '$0.00 left to assign';
        customRemainingBanner.style.backgroundColor = 'var(--positive-bg)';
        customRemainingBanner.style.color = 'var(--positive)';
      } else if (diff > 0) {
        customRemainingBanner.textContent = `${formatCents(diff)} left to assign`;
        customRemainingBanner.style.backgroundColor = 'var(--negative-bg)';
        customRemainingBanner.style.color = 'var(--negative)';
      } else {
        customRemainingBanner.textContent = `${formatCents(Math.abs(diff))} over total`;
        customRemainingBanner.style.backgroundColor = 'var(--negative-bg)';
        customRemainingBanner.style.color = 'var(--negative)';
      }
    }

    function setSplitMode(nextMode) {
      splitType = nextMode;
      const isEqual = nextMode === 'equal';
      equalBtn.classList.toggle('active', isEqual);
      customBtn.classList.toggle('active', !isEqual);
      equalBtn.setAttribute('aria-pressed', String(isEqual));
      customBtn.setAttribute('aria-pressed', String(!isEqual));
      equalPanel.classList.toggle('hidden', !isEqual);
      customPanel.classList.toggle('hidden', isEqual);
      updateEqualPreview();
      updateCustomPreview();
    }

    equalBtn.addEventListener('click', () => setSplitMode('equal'));
    customBtn.addEventListener('click', () => setSplitMode('custom'));
    totalInput.addEventListener('input', () => {
      updateEqualPreview();
      updateCustomPreview();
    });
    for (const p of participantCheckboxes) {
      p.cb.addEventListener('change', updateEqualPreview);
    }
    for (const r of customRows) {
      r.amountInput.addEventListener('input', updateCustomPreview);
    }

    updateEqualPreview();
    updateCustomPreview();

    const submitBtn = h(
      'button',
      { className: 'btn btn-primary', type: 'submit' },
      'Save Split Expense'
    );
    const cancelBtn = h(
      'button',
      {
        className: 'btn btn-secondary',
        type: 'button',
        on: { click: () => window.LedgerUtils.closeDialog() },
      },
      'Cancel'
    );

    const form = h(
      'form',
      {
        className: 'form-stack',
        on: {
          submit: async (event) => {
            event.preventDefault();
            setInlineError(errorBox, '');

            const description = descInput.value.trim();
            if (!description) {
              setInlineError(errorBox, 'Description is required.');
              descInput.focus();
              return;
            }

            const totalCents = parseAmountInput(totalInput.value, false);
            if (totalCents === null) {
              setInlineError(errorBox, 'Enter a valid total amount greater than $0.00.');
              totalInput.focus();
              return;
            }

            const expenseDate = dateInput.value;
            if (!/^\d{4}-\d{2}-\d{2}$/.test(expenseDate)) {
              setInlineError(errorBox, 'Please choose a valid date.');
              dateInput.focus();
              return;
            }

            const paidBy = Number(paidBySelect.value);
            if (!Number.isInteger(paidBy) || paidBy <= 0) {
              setInlineError(errorBox, 'Select who paid for this expense.');
              return;
            }

            const payload = {
              description,
              total_cents: totalCents,
              split_type: splitType,
              expense_date: expenseDate,
              paid_by: paidBy,
            };

            if (splitType === 'equal') {
              const participantIds = participantCheckboxes
                .filter((p) => p.cb.checked)
                .map((p) => p.member.id);
              if (participantIds.length === 0) {
                setInlineError(errorBox, 'Select at least one participant for the equal split.');
                return;
              }
              payload.participant_ids = participantIds;
            } else {
              const splits = [];
              let sumCents = 0;
              for (const r of customRows) {
                const raw = r.amountInput.value.trim();
                const shareCents = raw === '' ? 0 : parseAmountInput(raw, true);
                if (shareCents === null) {
                  setInlineError(
                    errorBox,
                    `Enter a valid amount for ${r.member.name} (or leave blank for $0.00).`
                  );
                  r.amountInput.focus();
                  return;
                }
                sumCents += shareCents;
                splits.push({ user_id: r.member.id, share_cents: shareCents });
              }
              if (sumCents !== totalCents) {
                setInlineError(
                  errorBox,
                  `Custom shares must add up exactly to ${formatCents(totalCents)}.`
                );
                return;
              }
              payload.splits = splits;
            }

            submitBtn.disabled = true;
            submitBtn.textContent = 'Saving...';
            try {
              await window.LedgerApi.createSharedExpense(group.id, payload);
              window.LedgerUtils.closeDialog();
              window.LedgerUtils.announce('Shared expense added', 'success');
              await triggerRefresh(containerEl, ctx);
            } catch (err) {
              setInlineError(errorBox, err.message || 'Could not save shared expense.');
              submitBtn.disabled = false;
              submitBtn.textContent = 'Save Split Expense';
            }
          },
        },
      },
      errorBox,
      h(
        'div',
        { className: 'field' },
        h('label', { attrs: { for: 'split-description' } }, 'Description'),
        descInput
      ),
      h(
        'div',
        {
          style: {
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
            gap: '12px',
          },
        },
        h(
          'div',
          { className: 'field' },
          h('label', { attrs: { for: 'split-total' } }, 'Total Amount ($)'),
          totalInput
        ),
        h(
          'div',
          { className: 'field' },
          h('label', { attrs: { for: 'split-date' } }, 'Date'),
          dateInput
        )
      ),
      h(
        'div',
        { className: 'field' },
        h('label', { attrs: { for: 'split-paid-by' } }, 'Paid By'),
        paidBySelect
      ),
      h(
        'div',
        { className: 'field' },
        h('label', {}, 'Split Method'),
        segmentedRow
      ),
      equalPanel,
      customPanel,
      h(
        'div',
        {
          style: {
            display: 'flex',
            justifyContent: 'flex-end',
            gap: '10px',
            marginTop: '6px',
            flexWrap: 'wrap',
          },
        },
        cancelBtn,
        submitBtn
      )
    );

    window.LedgerUtils.openDialog(`Split Expense — ${group.name}`, form);
  }

  function renderTopBar(groups, selectedGroupId, containerEl, ctx) {
    let selectorEl;
    if (groups.length === 0) {
      selectorEl = null;
    } else if (groups.length <= 4) {
      selectorEl = h(
        'div',
        {
          style: {
            display: 'flex',
            flexWrap: 'wrap',
            gap: '8px',
            alignItems: 'center',
          },
        },
        ...groups.map((g) => {
          const isSelected = g.id === selectedGroupId;
          return h(
            'button',
            {
              type: 'button',
              className: isSelected ? 'btn btn-primary btn-sm' : 'btn btn-secondary btn-sm',
              attrs: { 'aria-pressed': String(isSelected) },
              on: {
                click: async () => {
                  if (g.id === selectedGroupId) return;
                  if (ctx && ctx.state) ctx.state.selectedGroupId = g.id;
                  await render(containerEl, ctx);
                },
              },
            },
            g.name
          );
        })
      );
    } else {
      const select = styleSelectLikeInput(
        h(
          'select',
          {
            id: 'group-selector-dropdown',
            attrs: { 'aria-label': 'Select group' },
            style: { minWidth: '220px', maxWidth: '320px' },
            on: {
              change: async (e) => {
                const nextId = Number(e.target.value);
                if (ctx && ctx.state) ctx.state.selectedGroupId = nextId;
                await render(containerEl, ctx);
              },
            },
          },
          ...groups.map((g) =>
            h('option', { value: String(g.id) }, `${g.name} (${g.memberCount} members)`)
          )
        )
      );
      select.value = String(selectedGroupId);
      selectorEl = select;
    }

    return h(
      'div',
      {
        className: 'dashboard-header',
        style: {
          display: 'flex',
          alignItems: 'flex-start',
          justifyContent: 'space-between',
          gap: '14px',
          flexWrap: 'wrap',
          marginBottom: '20px',
        },
      },
      h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: '10px', minWidth: '0' } },
        h('h2', { style: { margin: '0' } }, 'Groups'),
        selectorEl
      ),
      h(
        'div',
        { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } },
        h(
          'button',
          {
            type: 'button',
            className: 'btn btn-secondary btn-sm',
            on: { click: () => openJoinGroupDialog(containerEl, ctx) },
          },
          'Join by Code'
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'btn btn-primary btn-sm',
            on: { click: () => openNewGroupDialog(containerEl, ctx) },
          },
          '+ New Group'
        )
      )
    );
  }

  function renderEmptyGroupsState(containerEl, ctx) {
    return h(
      'section',
      {
        className: 'card empty-state',
        style: {
          textAlign: 'center',
          padding: '40px 24px',
          maxWidth: '540px',
          margin: '16px auto',
          boxShadow: 'none',
        },
      },
      h('h3', { style: { marginBottom: '8px' } }, 'No groups yet'),
      h(
        'p',
        { className: 'muted', style: { marginBottom: '20px' } },
        'Create a group for roommates or trips, or join with an invite code'
      ),
      h(
        'div',
        { style: { display: 'flex', justifyContent: 'center', gap: '10px', flexWrap: 'wrap' } },
        h(
          'button',
          {
            type: 'button',
            className: 'btn btn-primary',
            on: { click: () => openNewGroupDialog(containerEl, ctx) },
          },
          '+ New Group'
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'btn btn-secondary',
            on: { click: () => openJoinGroupDialog(containerEl, ctx) },
          },
          'Join by Code'
        )
      )
    );
  }

  function renderGroupHeaderCard(group, members, balances, ctx) {
    const { formatSignedCents, announce } = window.LedgerUtils;
    const balanceByUser = new Map((balances || []).map((b) => [b.userId, b.netCents]));

    const copyBtn = h(
      'button',
      {
        type: 'button',
        className: 'btn btn-secondary btn-sm tabular-nums',
        attrs: { 'aria-label': `Copy invite code ${group.invite_code}` },
        style: {
          fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
          letterSpacing: '0.03em',
          fontWeight: '500',
        },
        on: {
          click: async () => {
            try {
              await copyText(group.invite_code);
              announce(`Copied invite code ${group.invite_code}`, 'success');
            } catch {
              announce(`Invite code: ${group.invite_code}`, 'info');
            }
          },
        },
      },
      `Invite code: ${group.invite_code}`
    );

    const memberItems = members.map((member, index) => {
      const net = balanceByUser.get(member.id) ?? 0;
      const isSelf = member.id === ctx?.user?.id;
      const borderRight = index < members.length - 1 ? '1px solid var(--border-subtle)' : 'none';
      return h(
        'div',
        {
          style: {
            display: 'inline-flex',
            alignItems: 'baseline',
            gap: '6px',
            paddingRight: index < members.length - 1 ? '14px' : '0',
            borderRight,
            fontSize: '0.875rem',
          },
        },
        h(
          'span',
          { style: { fontWeight: isSelf ? '600' : '500', color: 'var(--text-primary)' } },
          isSelf ? `${member.name} (You)` : member.name
        ),
        h(
          'span',
          {
            className: 'tabular-nums',
            style: {
              fontWeight: '600',
              color: getBalanceTextColor(net),
            },
          },
          formatSignedCents(net)
        )
      );
    });

    return h(
      'section',
      {
        className: 'card',
        style: { marginBottom: '20px', boxShadow: 'none' },
      },
      h(
        'div',
        {
          style: {
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '12px',
            flexWrap: 'wrap',
            marginBottom: '14px',
          },
        },
        h(
          'div',
          {},
          h('h3', { style: { margin: '0 0 2px 0', fontSize: '1.125rem' } }, group.name),
          h(
            'span',
            { className: 'muted', style: { fontSize: '0.875rem' } },
            `${members.length} ${members.length === 1 ? 'member' : 'members'}`
          )
        ),
        copyBtn
      ),
      h(
        'div',
        {
          style: {
            display: 'flex',
            flexWrap: 'wrap',
            gap: '10px 14px',
            paddingTop: '12px',
            borderTop: '1px solid var(--border-subtle)',
          },
        },
        ...memberItems
      )
    );
  }

  function renderWhoPaysWhomCard(groupId, simplifiedTransfers, history, containerEl, ctx) {
    const { formatCents, announce } = window.LedgerUtils;

    const transfersBody =
      simplifiedTransfers.length === 0
        ? h(
            'p',
            {
              style: {
                margin: '0',
                padding: '14px 20px',
                color: 'var(--positive)',
                fontWeight: '500',
                fontSize: '0.9375rem',
              },
            },
            'Everyone is settled up!'
          )
        : h(
            'div',
            {},
            ...simplifiedTransfers.map((transfer, idx) => {
              const settleBtn = h(
                'button',
                {
                  type: 'button',
                  className: 'btn btn-secondary btn-sm',
                },
                'Mark Settled'
              );
              settleBtn.addEventListener('click', async () => {
                settleBtn.disabled = true;
                settleBtn.textContent = 'Settling...';
                try {
                  await window.LedgerApi.createSettlement({
                    group_id: groupId,
                    payer_id: transfer.fromUserId,
                    receiver_id: transfer.toUserId,
                    amount_cents: transfer.amountCents,
                    note: 'Settled via LedgerHub',
                  });
                  announce(
                    `Settled ${transfer.fromName} to ${transfer.toName} (${formatCents(transfer.amountCents)})`,
                    'success'
                  );
                  await triggerRefresh(containerEl, ctx);
                } catch (err) {
                  announce(err.message || 'Failed to record settlement.', 'error');
                  settleBtn.disabled = false;
                  settleBtn.textContent = 'Mark Settled';
                }
              });

              return h(
                'div',
                {
                  className: 'ledger-row',
                  style: {
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '12px',
                    flexWrap: 'wrap',
                    padding: '12px 20px',
                    borderBottom:
                      idx < simplifiedTransfers.length - 1
                        ? '1px solid var(--border-subtle)'
                        : 'none',
                  },
                },
                h(
                  'div',
                  {
                    style: {
                      display: 'flex',
                      alignItems: 'center',
                      gap: '8px',
                      flexWrap: 'wrap',
                      minWidth: '0',
                    },
                  },
                  h('span', { style: { fontWeight: '600' } }, transfer.fromName),
                  h('span', { className: 'muted', attrs: { 'aria-hidden': 'true' } }, '→'),
                  h(
                    'span',
                    {
                      className: 'tabular-nums',
                      style: { fontWeight: '700', color: 'var(--text-primary)' },
                    },
                    formatCents(transfer.amountCents)
                  ),
                  h('span', { className: 'muted', attrs: { 'aria-hidden': 'true' } }, '→'),
                  h('span', { style: { fontWeight: '600' } }, transfer.toName)
                ),
                settleBtn
              );
            })
          );

    const historyContent =
      history.length === 0
        ? h(
            'p',
            { className: 'muted', style: { margin: '10px 0 0 0', fontSize: '0.875rem' } },
            'No settlements recorded yet.'
          )
        : h(
            'div',
            { style: { marginTop: '10px' } },
            ...history.map((item, idx) =>
              h(
                'div',
                {
                  style: {
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '12px',
                    flexWrap: 'wrap',
                    padding: '8px 0',
                    borderBottom:
                      idx < history.length - 1 ? '1px solid var(--border-subtle)' : 'none',
                    fontSize: '0.875rem',
                  },
                },
                h(
                  'span',
                  { style: { color: 'var(--text-secondary)' } },
                  `${item.payer_name} paid ${item.receiver_name}`
                ),
                h(
                  'div',
                  { style: { display: 'flex', alignItems: 'center', gap: '12px' } },
                  h(
                    'span',
                    { className: 'tabular-nums', style: { fontWeight: '600' } },
                    formatCents(item.amount_cents)
                  ),
                  h(
                    'span',
                    { className: 'muted tabular-nums', style: { fontSize: '0.8125rem' } },
                    formatShortDate(item.settled_at, true)
                  )
                )
              )
            )
          );

    const historyDetails = h(
      'details',
      {
        style: {
          borderTop: '1px solid var(--border-subtle)',
          padding: '12px 20px',
        },
      },
      h(
        'summary',
        {
          style: {
            cursor: 'pointer',
            fontWeight: '500',
            fontSize: '0.875rem',
            color: 'var(--text-secondary)',
          },
        },
        `Settlement History (${history.length})`
      ),
      historyContent
    );

    return h(
      'section',
      {
        className: 'card ledger-list',
        style: { marginBottom: '20px', padding: '0', boxShadow: 'none' },
      },
      h(
        'div',
        {
          style: {
            padding: '16px 20px 12px 20px',
            borderBottom: '1px solid var(--border-subtle)',
          },
        },
        h('h3', { style: { margin: '0 0 2px 0' } }, 'Who Pays Whom'),
        h(
          'p',
          { className: 'muted', style: { margin: '0', fontSize: '0.875rem' } },
          'Minimum payments across confirmed expenses'
        )
      ),
      transfersBody,
      historyDetails
    );
  }

  function renderExpenseRow(groupId, expense, isLast, containerEl, ctx) {
    const { formatCents, announce } = window.LedgerUtils;
    const mySplit = (expense.splits || []).find((s) => s.user_id === ctx?.user?.id);
    const payerLabel = expense.paid_by === ctx?.user?.id ? 'You' : expense.paid_by_name;
    const dateLabel = formatShortDate(expense.expense_date, false);
    const splitKind = expense.split_type === 'custom' ? 'Custom split' : 'Equal split';

    const inlineShares = (expense.splits || []).map((split, idx) => {
      const isSelf = split.user_id === ctx?.user?.id;
      const nameLabel = isSelf ? 'You' : split.name;
      const statusDotColor =
        split.confirm_status === 'confirmed'
          ? 'var(--positive)'
          : split.confirm_status === 'rejected'
            ? 'var(--negative)'
            : 'var(--warning)';

      return h(
        'span',
        {
          style: {
            display: 'inline-flex',
            alignItems: 'center',
            gap: '5px',
            fontSize: '0.8125rem',
            color: 'var(--text-secondary)',
            paddingRight: idx < expense.splits.length - 1 ? '10px' : '0',
          },
        },
        h('span', {
          attrs: { 'aria-hidden': 'true' },
          style: {
            width: '6px',
            height: '6px',
            borderRadius: '999px',
            backgroundColor: statusDotColor,
            display: 'inline-block',
          },
        }),
        `${nameLabel} `,
        h('span', { className: 'tabular-nums', style: { fontWeight: '500', color: 'var(--text-primary)' } }, formatCents(split.share_cents)),
        h('span', { className: 'muted' }, `(${formatStatusLabel(split.confirm_status).toLowerCase()})`)
      );
    });

    let actionRow = null;
    if (mySplit) {
      const confirmBtn = h(
        'button',
        {
          type: 'button',
          className:
            mySplit.confirm_status === 'confirmed'
              ? 'btn btn-secondary btn-sm'
              : 'btn btn-primary btn-sm',
          disabled: mySplit.confirm_status === 'confirmed',
        },
        mySplit.confirm_status === 'confirmed' ? 'Confirmed' : 'Confirm'
      );
      const rejectBtn = h(
        'button',
        {
          type: 'button',
          className: 'btn btn-secondary btn-sm',
          disabled: mySplit.confirm_status === 'rejected',
          style:
            mySplit.confirm_status === 'rejected'
              ? {}
              : { color: 'var(--negative)' },
        },
        mySplit.confirm_status === 'rejected' ? 'Rejected' : 'Reject'
      );

      async function handleConfirm(status) {
        confirmBtn.disabled = true;
        rejectBtn.disabled = true;
        try {
          await window.LedgerApi.confirmSharedExpense(groupId, expense.id, status);
          announce(
            status === 'confirmed' ? 'Expense confirmed' : 'Expense rejected',
            status === 'confirmed' ? 'success' : 'info'
          );
          await triggerRefresh(containerEl, ctx);
        } catch (err) {
          announce(err.message || 'Could not update confirmation.', 'error');
          confirmBtn.disabled = mySplit.confirm_status === 'confirmed';
          rejectBtn.disabled = mySplit.confirm_status === 'rejected';
        }
      }

      confirmBtn.addEventListener('click', () => handleConfirm('confirmed'));
      rejectBtn.addEventListener('click', () => handleConfirm('rejected'));

      actionRow = h(
        'div',
        {
          style: {
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '10px',
            flexWrap: 'wrap',
            marginTop: '10px',
          },
        },
        h(
          'span',
          { className: 'muted', style: { fontSize: '0.8125rem' } },
          mySplit.confirm_status === 'pending'
            ? 'Awaiting your confirmation'
            : `Your share is ${mySplit.confirm_status}`
        ),
        h(
          'div',
          { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } },
          confirmBtn,
          rejectBtn
        )
      );
    }

    return h(
      'article',
      {
        className: 'ledger-row',
        style: {
          padding: '16px 20px',
          borderBottom: isLast ? 'none' : '1px solid var(--border-subtle)',
        },
      },
      h(
        'div',
        {
          style: {
            display: 'flex',
            alignItems: 'flex-start',
            justifyContent: 'space-between',
            gap: '12px',
            flexWrap: 'wrap',
          },
        },
        h(
          'div',
          { style: { minWidth: '0', flex: '1 1 220px' } },
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
            h('h4', { style: { margin: '0', fontSize: '1rem', fontWeight: '600' } }, expense.description),
            makeStatusTag(expense.status)
          ),
          h(
            'p',
            { className: 'muted', style: { margin: '4px 0 0 0', fontSize: '0.875rem' } },
            `Paid by ${payerLabel} on ${dateLabel}, ${splitKind}`
          )
        ),
        h(
          'div',
          {
            className: 'tabular-nums',
            style: { fontSize: '1.125rem', fontWeight: '700', color: 'var(--text-primary)' },
          },
          formatCents(expense.total_cents)
        )
      ),
      h(
        'div',
        {
          style: {
            display: 'flex',
            flexWrap: 'wrap',
            gap: '4px 10px',
            marginTop: '10px',
          },
        },
        ...inlineShares
      ),
      actionRow
    );
  }

  function renderSharedExpensesSection(group, members, expenses, containerEl, ctx) {
    const header = h(
      'div',
      {
        style: {
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '12px',
          flexWrap: 'wrap',
          marginBottom: '12px',
        },
      },
      h(
        'div',
        {},
        h('h3', { style: { margin: '0 0 2px 0' } }, 'Shared Expenses'),
        h(
          'span',
          { className: 'muted', style: { fontSize: '0.875rem' } },
          'Members confirm expenses before they enter group balances.'
        )
      ),
      h(
        'button',
        {
          type: 'button',
          className: 'btn btn-primary',
          on: { click: () => openSplitExpenseDialog(group, members, containerEl, ctx) },
        },
        '+ Split Expense'
      )
    );

    const listBody =
      expenses.length === 0
        ? h(
            'div',
            {
              className: 'card empty-state',
              style: { textAlign: 'center', padding: '28px 20px', boxShadow: 'none' },
            },
            h(
              'p',
              { className: 'muted', style: { margin: '0 0 14px 0' } },
              'No shared expenses in this group yet.'
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'btn btn-primary btn-sm',
                on: { click: () => openSplitExpenseDialog(group, members, containerEl, ctx) },
              },
              '+ Split Expense'
            )
          )
        : h(
            'div',
            { className: 'card ledger-list', style: { padding: '0', boxShadow: 'none' } },
            ...expenses.map((expense, idx) =>
              renderExpenseRow(
                group.id,
                expense,
                idx === expenses.length - 1,
                containerEl,
                ctx
              )
            )
          );

    return h('section', {}, header, listBody);
  }

  async function render(containerEl, ctx) {
    if (!containerEl) return;
    containerEl.replaceChildren(
      h('div', { className: 'card muted', style: { boxShadow: 'none' } }, 'Loading groups...')
    );

    try {
      const { groups = [] } = await window.LedgerApi.getGroups();

      if (groups.length === 0) {
        if (ctx && ctx.state) ctx.state.selectedGroupId = null;
        containerEl.replaceChildren(
          renderTopBar(groups, null, containerEl, ctx),
          renderEmptyGroupsState(containerEl, ctx)
        );
        return;
      }

      let selectedGroupId = ctx?.state?.selectedGroupId;
      if (!groups.some((g) => g.id === selectedGroupId)) {
        selectedGroupId = groups[0].id;
        if (ctx && ctx.state) ctx.state.selectedGroupId = selectedGroupId;
      }

      const [detail, settlements] = await Promise.all([
        window.LedgerApi.getGroupDetail(selectedGroupId),
        window.LedgerApi.getGroupSettlements(selectedGroupId),
      ]);

      containerEl.replaceChildren(
        renderTopBar(groups, selectedGroupId, containerEl, ctx),
        renderGroupHeaderCard(
          detail.group,
          detail.members || [],
          settlements.balances || [],
          ctx
        ),
        renderWhoPaysWhomCard(
          selectedGroupId,
          settlements.simplifiedTransfers || [],
          settlements.history || [],
          containerEl,
          ctx
        ),
        renderSharedExpensesSection(
          detail.group,
          detail.members || [],
          detail.expenses || [],
          containerEl,
          ctx
        )
      );
    } catch (err) {
      containerEl.replaceChildren(
        h(
          'div',
          { className: 'card', style: { boxShadow: 'none' } },
          h(
            'div',
            { className: 'alert alert-error', attrs: { role: 'alert' } },
            err.message || 'Unable to load groups.'
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'btn btn-secondary btn-sm',
              on: { click: () => render(containerEl, ctx) },
            },
            'Retry'
          )
        )
      );
    }
  }

  window.LedgerViews.groups = { render };
})();
