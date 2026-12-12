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

  function makeIcon(name, className = '') {
    return h('span', {
      className: `material-symbols-outlined ${className}`.trim(),
      attrs: { 'aria-hidden': 'true' },
      text: name,
    });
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
      padding: '10px 14px',
      border: '1px solid var(--border-subtle)',
      borderRadius: 'var(--radius-default)',
      font: 'inherit',
      fontSize: 'max(1rem, 1em)',
      color: 'var(--text-primary)',
      backgroundColor: 'var(--bg-card)',
      width: '100%',
    });
    return selectEl;
  }

  function getBalanceClass(cents) {
    if (cents > 0) return 'text-positive';
    if (cents < 0) return 'text-negative';
    return 'text-muted';
  }

  function getExpenseBadgeClass(status) {
    if (status === 'confirmed') return 'badge badge-confirmed';
    if (status === 'rejected') return 'badge badge-rejected';
    return 'badge badge-pending';
  }

  function formatStatusLabel(status, { isBillBadge = false } = {}) {
    if (status === 'confirmed') return isBillBadge ? 'Approved' : 'Approved';
    if (status === 'rejected') return 'Disputed';
    return isBillBadge ? 'Needs approval' : 'Waiting';
  }

  function makeStatusTag(status) {
    return h(
      'span',
      { className: getExpenseBadgeClass(status) },
      formatStatusLabel(status, { isBillBadge: true })
    );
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
      placeholder: 'e.g. Apartment 4B',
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
            marginTop: '4px',
            flexWrap: 'wrap',
          },
        },
        cancelBtn,
        submitBtn
      )
    );

    window.LedgerUtils.openDialog('New Group', form);
    nameInput.focus();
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
      placeholder: 'e.g. UGYZXY0G',
      attrs: { required: true, maxlength: 16, autocomplete: 'off' },
      style: {
        textTransform: 'uppercase',
        letterSpacing: '0.06em',
        fontFamily: 'var(--font-mono)',
      },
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
            marginTop: '4px',
            flexWrap: 'wrap',
          },
        },
        cancelBtn,
        submitBtn
      )
    );

    window.LedgerUtils.openDialog('Join by Code', form);
    codeInput.focus();
  }

  function openSplitExpenseDialog(group, members, containerEl, ctx, options = {}) {
    const adjustmentFor = options && options.adjustmentFor ? options.adjustmentFor : null;
    const { formatCents, getTodayDate } = window.LedgerUtils;
    const errorBox = h('div', {
      className: 'alert alert-error hidden',
      attrs: { role: 'alert' },
    });

    const descInput = h('input', {
      id: 'split-description',
      name: 'description',
      type: 'text',
      value: adjustmentFor ? `Adjustment: ${adjustmentFor.description}`.slice(0, 120) : '',
      placeholder: 'e.g. December Internet Bill',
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
      { className: 'segmented tab-row' },
      equalBtn,
      customBtn
    );

    const equalPreview = h('div', {
      className: 'tabular-nums',
      style: {
        padding: '10px 12px',
        borderRadius: 'var(--radius-default)',
        backgroundColor: 'var(--bg-muted)',
        color: 'var(--text-secondary)',
        fontSize: '0.875rem',
        fontWeight: '600',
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
            padding: '8px 12px',
            borderRadius: 'var(--radius-default)',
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
        borderRadius: 'var(--radius-default)',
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
          minHeight: '40px',
          padding: '8px 10px',
          border: '1px solid var(--border-subtle)',
          borderRadius: 'var(--radius-default)',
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
      h('div', { className: 'ledger-divide' }, ...customRows.map((r) => r.row)),
      customRemainingBanner
    );

    function updateEqualPreview() {
      const totalCents = parseAmountInput(totalInput.value, false);
      const checkedCount = participantCheckboxes.filter((p) => p.cb.checked).length;

      if (checkedCount === 0) {
        equalPreview.textContent = 'Select at least 1 participant.';
        equalPreview.style.backgroundColor = 'var(--negative-bg)';
        equalPreview.style.color = 'var(--on-negative-bg)';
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
        customRemainingBanner.style.color = 'var(--on-negative-bg)';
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
        customRemainingBanner.textContent = `${formatCents(0)} left to assign`;
        customRemainingBanner.style.backgroundColor = 'var(--positive-bg)';
        customRemainingBanner.style.color = 'var(--on-positive-bg)';
      } else if (diff > 0) {
        customRemainingBanner.textContent = `${formatCents(diff)} left to assign`;
        customRemainingBanner.style.backgroundColor = 'var(--negative-bg)';
        customRemainingBanner.style.color = 'var(--on-negative-bg)';
      } else {
        customRemainingBanner.textContent = `${formatCents(Math.abs(diff))} over total`;
        customRemainingBanner.style.backgroundColor = 'var(--negative-bg)';
        customRemainingBanner.style.color = 'var(--on-negative-bg)';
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
      'Save & Request Approval'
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
              setInlineError(errorBox, `Enter a valid total amount greater than ${formatCents(0)}.`);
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
              ...(adjustmentFor ? { adjustment_for_id: adjustmentFor.id } : {}),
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
                    `Enter a valid amount for ${r.member.name} (or leave blank for ${formatCents(0)}).`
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
              setInlineError(errorBox, err.message || 'Could not save shared bill.');
              submitBtn.disabled = false;
              submitBtn.textContent = 'Save & Request Approval';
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
          h(
            'label',
            { attrs: { for: 'split-total' } },
            `Total Amount (${window.LedgerUtils.getCurrencySymbol()})`
          ),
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
            marginTop: '4px',
            flexWrap: 'wrap',
          },
        },
        cancelBtn,
        submitBtn
      )
    );

    window.LedgerUtils.openDialog(
      adjustmentFor ? `Adjustment Bill — ${group.name}` : `Add & Split Bill — ${group.name}`,
      form
    );
    descInput.focus();
  }

  function renderTopBar(groups, selectedGroupId, containerEl, ctx) {
    let selectorEl = null;
    if (groups.length > 0 && groups.length <= 4) {
      selectorEl = h(
        'div',
        { className: 'pill-row' },
        ...groups.map((g) => {
          const isSelected = g.id === selectedGroupId;
          return h(
            'button',
            {
              type: 'button',
              className: isSelected ? 'pill-btn active' : 'pill-btn',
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
    } else if (groups.length > 4) {
      const select = styleSelectLikeInput(
        h(
          'select',
          {
            id: 'group-selector-dropdown',
            attrs: { 'aria-label': 'Select group' },
            style: { minWidth: '220px', maxWidth: '320px', minHeight: '38px', padding: '6px 12px' },
            on: {
              change: async (e) => {
                const nextId = Number(e.target.value);
                if (ctx && ctx.state) ctx.state.selectedGroupId = nextId;
                await render(containerEl, ctx);
              },
            },
          },
            ...groups.map((g) =>
              h('option', { value: String(g.id) }, `${g.name} (${g.memberCount} ${g.memberCount === 1 ? 'member' : 'members'})`)
            )
        )
      );
      select.value = String(selectedGroupId);
      selectorEl = select;
    }

    const leftBlock = h(
      'div',
      { style: { display: 'flex', alignItems: 'center', gap: '16px', flexWrap: 'wrap' } },
      h('h2', { className: 'page-title', style: { margin: '0' } }, 'Groups'),
      selectorEl
    );

    const actions = h(
      'div',
      { style: { display: 'flex', gap: '10px', flexWrap: 'wrap' } },
      h(
        'button',
        {
          type: 'button',
          className: 'btn btn-secondary',
          on: { click: () => openJoinGroupDialog(containerEl, ctx) },
        },
        'Join by Code'
      ),
      h(
        'button',
        {
          type: 'button',
          className: 'btn btn-primary',
          on: { click: () => openNewGroupDialog(containerEl, ctx) },
        },
        makeIcon('add'),
        h('span', {}, 'New Group')
      )
    );

    return h('div', { className: 'dashboard-header' }, leftBlock, actions);
  }

  function renderEmptyGroupsState(containerEl, ctx) {
    return h(
      'section',
      {
        className: 'card empty-state',
        style: { maxWidth: '520px', margin: '12px auto' },
      },
      h('h3', { className: 'section-title', style: { marginBottom: '8px' } }, 'No groups yet'),
      h(
        'p',
        { className: 'muted', style: { margin: '0 0 20px 0' } },
        'Create a group for roommates or trips, or join an existing one with an invite code.'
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
          makeIcon('add'),
          h('span', {}, 'New Group')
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

  function openAddMemberDialog(group, containerEl, ctx) {
    const { announce, closeDialog } = window.LedgerUtils;
    const errorBox = h('div', {
      className: 'alert alert-error hidden',
      attrs: { role: 'alert' },
    });
    const emailInput = h('input', {
      id: 'add-member-email',
      name: 'email',
      type: 'email',
      placeholder: 'friend@university.edu',
      attrs: { required: true, inputmode: 'email' },
    });
    const submitBtn = h('button', { className: 'btn btn-primary', type: 'submit' }, 'Add Friend');
    const cancelBtn = h(
      'button',
      { className: 'btn btn-secondary', type: 'button', on: { click: () => closeDialog() } },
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
            const email = emailInput.value.trim();
            if (!email) {
              setInlineError(errorBox, "Please enter your friend's email.");
              emailInput.focus();
              return;
            }
            submitBtn.disabled = true;
            submitBtn.textContent = 'Adding...';
            try {
              const res = await window.LedgerApi.addGroupMemberByEmail(group.id, email);
              closeDialog();
              announce(`Added ${res.member?.name || email} to ${group.name}`, 'success');
              await triggerRefresh(containerEl, ctx);
            } catch (err) {
              setInlineError(errorBox, err.message || 'Could not add friend.');
              submitBtn.disabled = false;
              submitBtn.textContent = 'Add Friend';
            }
          },
        },
      },
      errorBox,
      h(
        'div',
        { className: 'field' },
        h('label', { attrs: { for: 'add-member-email' } }, 'Registered Account Email'),
        emailInput,
        h('span', { className: 'field-hint' }, `Or share invite code ${group.invite_code}.`)
      ),
      h(
        'div',
        { style: { display: 'flex', justifyContent: 'flex-end', gap: '10px', flexWrap: 'wrap' } },
        cancelBtn,
        submitBtn
      )
    );

    window.LedgerUtils.openDialog(`Add Member — ${group.name}`, form);
    emailInput.focus();
  }

  function renderGroupSummaryCard(group, members, balances, containerEl, ctx) {
    const { formatSignedCents, announce } = window.LedgerUtils;
    const balanceByUser = new Map((balances || []).map((b) => [b.userId, b.netCents]));

    const copyBtn = h(
      'button',
      {
        type: 'button',
        className: 'invite-btn tabular-nums',
        attrs: { 'aria-label': `Copy invite code ${group.invite_code}` },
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
      h('span', {}, `Invite code: ${group.invite_code}`),
      makeIcon('content_copy')
    );

    const isOwner = group.my_role === 'owner' || group.created_by === ctx?.user?.id;
    const rotateBtn = isOwner
      ? h(
          'button',
          {
            type: 'button',
            className: 'btn btn-secondary btn-sm',
            on: {
              click: async () => {
                rotateBtn.disabled = true;
                try {
                  const res = await window.LedgerApi.rotateInviteCode(group.id);
                  announce(`New invite code: ${res.invite_code}`, 'success');
                  await triggerRefresh(containerEl, ctx);
                } catch (err) {
                  announce(err.message || 'Could not rotate code.', 'error');
                  rotateBtn.disabled = false;
                }
              },
            },
          },
          'Rotate Code'
        )
      : null;

    const memberRows = members.map((member) => {
      const net = balanceByUser.get(member.id) ?? 0;
      const isSelf = member.id === ctx?.user?.id;
      const memberIsOwner = member.role === 'owner' || member.id === group.created_by;

      const ownerControls = [];
      if (isOwner && !isSelf) {
        const makeOwnerBtn = h(
          'button',
          {
            type: 'button',
            className: 'chip-btn',
            on: {
              click: async () => {
                makeOwnerBtn.disabled = true;
                try {
                  await window.LedgerApi.transferGroupOwnership(group.id, member.id);
                  announce(`Transferred ownership to ${member.name}`, 'success');
                  await triggerRefresh(containerEl, ctx);
                } catch (err) {
                  announce(err.message || 'Could not transfer ownership.', 'error');
                  makeOwnerBtn.disabled = false;
                }
              },
            },
          },
          'Make Owner'
        );
        ownerControls.push(makeOwnerBtn);

        if (net === 0) {
          const removeBtn = h(
            'button',
            {
              type: 'button',
              className: 'chip-btn',
              style: { color: 'var(--negative)' },
              on: {
                click: async () => {
                  removeBtn.disabled = true;
                  try {
                    await window.LedgerApi.removeGroupMember(group.id, member.id);
                    announce(`Removed ${member.name}`, 'info');
                    await triggerRefresh(containerEl, ctx);
                  } catch (err) {
                    announce(err.message || 'Could not remove member.', 'error');
                    removeBtn.disabled = false;
                  }
                },
              },
            },
            'Remove'
          );
          ownerControls.push(removeBtn);
        }
      }

      return h(
        'div',
        {
          style: {
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '8px',
            flexWrap: 'wrap',
            padding: '10px 0',
          },
        },
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
          h('span', { style: { fontWeight: isSelf ? '600' : '400' } }, isSelf ? `${member.name} (You)` : member.name),
          memberIsOwner ? h('span', { className: 'badge badge-neutral', style: { fontSize: '0.6875rem' } }, 'Owner') : null,
          ...ownerControls
        ),
        h(
          'span',
          {
            className: `tabular-nums ${getBalanceClass(net)}`,
            style: { fontWeight: '600' },
          },
          formatSignedCents(net)
        )
      );
    });

    const addMemberBtn = h(
      'button',
      {
        type: 'button',
        className: 'btn btn-soft btn-sm',
        on: { click: () => openAddMemberDialog(group, containerEl, ctx) },
      },
      '+ Add Friend'
    );

    const leaveBtn = h(
      'button',
      {
        type: 'button',
        className: 'btn btn-danger-ghost btn-sm',
        on: {
          click: async () => {
            leaveBtn.disabled = true;
            leaveBtn.textContent = 'Leaving...';
            try {
              await window.LedgerApi.leaveGroup(group.id);
              if (ctx && ctx.state) ctx.state.selectedGroupId = null;
              announce(`Left "${group.name}"`, 'info');
              await triggerRefresh(containerEl, ctx);
            } catch (err) {
              announce(err.message || 'Could not leave group.', 'error');
              leaveBtn.disabled = false;
              leaveBtn.textContent = 'Leave Group';
            }
          },
        },
      },
      'Leave Group'
    );

    return h(
      'article',
      {
        className: 'card card-textured',
        style: { display: 'flex', flexDirection: 'column', gap: '16px', height: '100%' },
      },
      window.LedgerUtils.waveOverlay('rgba(49, 46, 129, 0.045)'),
      h(
        'header',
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
          {},
          h('h3', { className: 'section-title', text: group.name }),
          h(
            'p',
            { className: 'muted', style: { margin: '2px 0 0 0', fontSize: '0.75rem' } },
            `${members.length} ${members.length === 1 ? 'member' : 'members'}`
          )
        ),
        copyBtn
      ),
      h('div', { className: 'ledger-divide' }, ...memberRows),
      h(
        'div',
        { style: { display: 'flex', gap: '8px', flexWrap: 'wrap', marginTop: 'auto', paddingTop: '6px' } },
        addMemberBtn,
        rotateBtn,
        leaveBtn
      )
    );
  }

  function renderWhoPaysWhomCard(groupId, simplifiedTransfers, history, containerEl, ctx) {
    const { formatCents, announce } = window.LedgerUtils;
    const myId = ctx?.user?.id;

    const transfersBody =
      simplifiedTransfers.length === 0
        ? h(
            'div',
            { className: 'alert alert-success' },
            makeIcon('check_circle'),
            h('span', {}, 'Everyone is settled up!')
          )
        : h(
            'div',
            { style: { display: 'flex', flexDirection: 'column', gap: '10px' } },
            ...simplifiedTransfers.map((transfer) => {
              const fromLabel = transfer.fromUserId === myId ? `${transfer.fromName} (You)` : transfer.fromName;
              const toLabel = transfer.toUserId === myId ? `${transfer.toName} (You)` : transfer.toName;
              const settleBtn = h(
                'button',
                {
                  type: 'button',
                  className: 'btn btn-primary btn-sm',
                },
                'Mark Paid'
              );
              settleBtn.addEventListener('click', async () => {
                settleBtn.disabled = true;
                settleBtn.textContent = 'Recording...';
                try {
                  await window.LedgerApi.createSettlement({
                    group_id: groupId,
                    payer_id: transfer.fromUserId,
                    receiver_id: transfer.toUserId,
                    amount_cents: transfer.amountCents,
                    note: 'Settled via LedgerHub',
                  });
                  announce(
                    `Marked paid: ${transfer.fromName} to ${transfer.toName} (${formatCents(transfer.amountCents)})`,
                    'success'
                  );
                  await triggerRefresh(containerEl, ctx);
                } catch (err) {
                  announce(err.message || 'Failed to record payment.', 'error');
                  settleBtn.disabled = false;
                  settleBtn.textContent = 'Mark Paid';
                }
              });

              return h(
                'div',
                {
                  className: 'sub-tile',
                  style: {
                    padding: '12px 14px',
                    border: '1px solid var(--border-subtle)',
                    flexWrap: 'wrap',
                  },
                },
                h(
                  'div',
                  {
                    style: {
                      display: 'flex',
                      alignItems: 'center',
                      gap: '6px',
                      flexWrap: 'wrap',
                      minWidth: '0',
                      fontWeight: '600',
                    },
                  },
                  h('span', {}, fromLabel),
                  h('span', { className: 'muted', style: { fontWeight: '400' } }, 'pays'),
                  h('span', {}, toLabel),
                  h(
                    'span',
                    {
                      className: 'tabular-nums',
                      style: {
                        fontFamily: 'var(--font-headline)',
                        color: 'var(--accent-primary)',
                        fontWeight: '700',
                        marginLeft: '4px',
                      },
                    },
                    formatCents(transfer.amountCents)
                  )
                ),
                settleBtn
              );
            })
          );

    const historyContent =
      history.length === 0
        ? h(
            'p',
            { className: 'muted', style: { margin: '10px 0 0 0', fontSize: '0.8125rem' } },
            'No settlements recorded yet.'
          )
        : h(
            'div',
            { style: { marginTop: '10px', display: 'flex', flexDirection: 'column', gap: '8px' } },
            ...history.map((item) =>
              h(
                'div',
                { className: 'sub-tile' },
                h(
                  'div',
                  {},
                  h('p', { style: { margin: '0', fontWeight: '500' } }, `${item.payer_name} paid ${item.receiver_name}`),
                  h(
                    'p',
                    { className: 'muted tabular-nums', style: { margin: '2px 0 0 0', fontSize: '0.75rem' } },
                    item.note ? `${item.note} · ${formatShortDate(item.settled_at, true)}` : formatShortDate(item.settled_at, true)
                  )
                ),
                h(
                  'span',
                  { className: 'tabular-nums', style: { fontWeight: '600' } },
                  formatCents(item.amount_cents)
                )
              )
            )
          );

    const historyDetails = h(
      'details',
      {
        style: {
          borderTop: '1px solid var(--border-hairline)',
          paddingTop: '12px',
        },
      },
      h(
        'summary',
        {
          style: {
            cursor: 'pointer',
            fontWeight: '600',
            fontSize: '0.75rem',
            color: 'var(--text-secondary)',
          },
        },
        `Settlement History (${history.length})`
      ),
      historyContent
    );

    return h(
      'article',
      {
        id: 'who-pays-whom-card',
        className: 'card card-textured',
        style: {
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
          gap: '16px',
          height: '100%',
        },
      },
      window.LedgerUtils.waveOverlay('rgba(11, 79, 70, 0.05)'),
      h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: '14px' } },
        h(
          'header',
          {},
          h('h3', { className: 'section-title' }, 'Who Pays Whom'),
          h(
            'p',
            { className: 'muted', style: { margin: '2px 0 0 0', fontSize: '0.75rem' } },
            'Calculated automatically from approved bills. Click Mark Paid after money is sent.'
          )
        ),
        transfersBody
      ),
      historyDetails
    );
  }

  function renderExpenseRow(groupId, expense, group, containerEl, ctx, members = []) {
    const { formatCents, announce } = window.LedgerUtils;
    const mySplit = (expense.splits || []).find((s) => s.user_id === ctx?.user?.id);
    const payerBase = expense.paid_by === ctx?.user?.id ? 'You' : expense.paid_by_name;
    const payerLabel = expense.paid_by_former ? `${payerBase} (Former member)` : payerBase;
    const dateLabel = formatShortDate(expense.expense_date, true);
    const splitKind = expense.split_type === 'custom' ? 'Custom split' : 'Equal split';

    const shareChips = (expense.splits || []).map((split) => {
      const isSelf = split.user_id === ctx?.user?.id;
      const baseName = isSelf ? `${split.name} (You)` : split.name;
      const nameLabel = split.is_former_member ? `${baseName} (Former member)` : baseName;
      const statusClass =
        split.confirm_status === 'confirmed'
          ? 'text-positive'
          : split.confirm_status === 'rejected'
            ? 'text-negative'
            : 'text-warning';

      return h(
        'span',
        { className: 'share-chip tabular-nums' },
        `${nameLabel}: ${formatCents(split.share_cents)} · `,
        h(
          'span',
          { className: statusClass, style: { fontWeight: '600' } },
          formatStatusLabel(split.confirm_status)
        )
      );
    });

    let actionRow = null;
    if (mySplit) {
      const pendingCount = (expense.splits || []).filter((s) => s.confirm_status === 'pending').length;

      async function handleConfirm(status, buttonsToDisable) {
        buttonsToDisable.forEach((b) => {
          b.disabled = true;
        });
        try {
          await window.LedgerApi.confirmSharedExpense(groupId, expense.id, status);
          announce(
            status === 'confirmed' ? 'Share approved' : 'Bill disputed',
            status === 'confirmed' ? 'success' : 'info'
          );
          await triggerRefresh(containerEl, ctx);
        } catch (err) {
          announce(err.message || 'Could not update approval.', 'error');
          await triggerRefresh(containerEl, ctx);
        }
      }

      if (expense.status === 'confirmed') {
        const settleLink = h(
          'button',
          {
            type: 'button',
            className: 'btn btn-soft btn-sm',
            on: {
              click: () => {
                document.getElementById('who-pays-whom-card')?.scrollIntoView({ behavior: 'smooth' });
              },
            },
          },
          'View Who Pays Whom'
        );

        let thirdBtn;
        if (expense.is_locked) {
          thirdBtn = h(
            'button',
            {
              type: 'button',
              className: 'btn btn-secondary btn-sm',
              on: {
                click: () => openSplitExpenseDialog(group, members, containerEl, ctx, { adjustmentFor: expense }),
              },
            },
            '+ Adjustment'
          );
        } else {
          const disputeBtn = h(
            'button',
            {
              type: 'button',
              className: 'btn btn-ghost btn-sm',
              style: { color: 'var(--negative)' },
            },
            'Dispute'
          );
          disputeBtn.addEventListener('click', () => handleConfirm('rejected', [settleLink, disputeBtn]));
          thirdBtn = disputeBtn;
        }

        actionRow = h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
          h(
            'span',
            { className: 'text-positive', style: { fontSize: '0.75rem', fontWeight: '600' } },
            expense.is_locked ? 'Settled & locked' : 'Included in group balance'
          ),
          settleLink,
          thirdBtn
        );
      } else {
        const approveBtn = h(
          'button',
          {
            type: 'button',
            className: 'btn btn-primary btn-sm',
            disabled: mySplit.confirm_status === 'confirmed',
          },
          mySplit.confirm_status === 'confirmed' ? 'You Approved' : 'Approve My Share'
        );
        const disputeBtn = h(
          'button',
          {
            type: 'button',
            className: 'btn btn-secondary btn-sm',
            disabled: mySplit.confirm_status === 'rejected',
            style: mySplit.confirm_status === 'rejected' ? {} : { color: 'var(--negative)' },
          },
          mySplit.confirm_status === 'rejected' ? 'Disputed' : 'Dispute'
        );

        approveBtn.addEventListener('click', () => handleConfirm('confirmed', [approveBtn, disputeBtn]));
        disputeBtn.addEventListener('click', () => handleConfirm('rejected', [approveBtn, disputeBtn]));

        const statusHint =
          mySplit.confirm_status === 'confirmed' && pendingCount > 0
            ? h(
                'span',
                { className: 'muted', style: { fontSize: '0.75rem' } },
                `Waiting for ${pendingCount} ${pendingCount === 1 ? 'member' : 'members'}`
              )
            : null;

        const canDeleteBill =
          expense.status !== 'confirmed' &&
          (expense.paid_by === ctx?.user?.id || group?.created_by === ctx?.user?.id);
        const delBillBtn = canDeleteBill
          ? h(
              'button',
              {
                type: 'button',
                className: 'btn btn-danger-ghost btn-sm',
                on: {
                  click: async () => {
                    delBillBtn.disabled = true;
                    try {
                      await window.LedgerApi.deleteSharedExpense(groupId, expense.id);
                      announce('Shared bill deleted.', 'info');
                      await triggerRefresh(containerEl, ctx);
                    } catch (err) {
                      announce(err.message || 'Could not delete bill.', 'error');
                      delBillBtn.disabled = false;
                    }
                  },
                },
              },
              'Delete'
            )
          : null;

        actionRow = h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
          statusHint,
          approveBtn,
          disputeBtn,
          delBillBtn
        );
      }
    }

    return h(
      'article',
      { style: { padding: '16px 0', display: 'flex', flexDirection: 'column', gap: '12px' } },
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
            { style: { display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' } },
            h('h4', { style: { margin: '0', fontSize: '1rem', fontWeight: '600' } }, expense.description),
            makeStatusTag(expense.status),
            expense.is_locked ? h('span', { className: 'badge badge-neutral', style: { fontSize: '0.6875rem' } }, 'Locked') : null,
            expense.adjustment_for_id ? h('span', { className: 'badge badge-pending', style: { fontSize: '0.6875rem' } }, 'Adjustment') : null
          ),
          h(
            'p',
            { className: 'muted', style: { margin: '4px 0 0 0', fontSize: '0.75rem' } },
            `Paid by ${payerLabel} on ${dateLabel} · ${splitKind}`
          )
        ),
        h(
          'span',
          {
            className: 'tabular-nums',
            style: { fontFamily: 'var(--font-headline)', fontSize: '1.125rem', fontWeight: '600' },
          },
          formatCents(expense.total_cents)
        )
      ),
      h(
        'div',
        {
          style: {
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '12px',
            flexWrap: 'wrap',
          },
        },
        h(
          'div',
          { style: { display: 'flex', flexWrap: 'wrap', gap: '8px' } },
          ...shareChips
        ),
        actionRow
      )
    );
  }

  function renderSharedExpensesSection(group, members, expenses, containerEl, ctx) {
    const myPendingCount = expenses.filter(
      (exp) =>
        exp.status !== 'rejected' &&
        (exp.splits || []).some((s) => s.user_id === ctx?.user?.id && s.confirm_status === 'pending')
    ).length;

    const approveAllBtn =
      myPendingCount > 0
        ? h(
            'button',
            {
              type: 'button',
              className: 'btn btn-soft btn-sm',
              on: {
                click: async () => {
                  approveAllBtn.disabled = true;
                  approveAllBtn.textContent = 'Approving...';
                  try {
                    const res = await window.LedgerApi.approveAllGroupExpenses(group.id);
                    window.LedgerUtils.announce(
                      `Approved ${res.approvedCount || myPendingCount} pending splits`,
                      'success'
                    );
                    await triggerRefresh(containerEl, ctx);
                  } catch (err) {
                    window.LedgerUtils.announce(err.message || 'Could not approve bills.', 'error');
                    approveAllBtn.disabled = false;
                    approveAllBtn.textContent = `Approve All (${myPendingCount})`;
                  }
                },
              },
            },
            `Approve All (${myPendingCount})`
          )
        : null;

    const header = h(
      'header',
      { className: 'kpi-head', style: { flexWrap: 'wrap' } },
      h(
        'div',
        {},
        h('h3', { className: 'section-title' }, 'Shared Bills'),
        h(
          'p',
          { className: 'muted', style: { margin: '2px 0 0 0', fontSize: '0.75rem' } },
          '1. Add a bill & pick split · 2. Each member approves · 3. Pay & Mark Paid above.'
        )
      ),
      h(
        'div',
        { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } },
        approveAllBtn,
        h(
          'button',
          {
            type: 'button',
            className: 'btn btn-primary',
            on: { click: () => openSplitExpenseDialog(group, members, containerEl, ctx) },
          },
          makeIcon('add'),
          h('span', {}, 'Add Shared Bill')
        )
      )
    );

    const body =
      expenses.length === 0
        ? h(
            'div',
            { className: 'empty-state' },
            h(
              'p',
              { className: 'muted', style: { margin: '0 0 14px 0' } },
              'No shared bills in this group yet.'
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'btn btn-primary btn-sm',
                on: { click: () => openSplitExpenseDialog(group, members, containerEl, ctx) },
              },
              makeIcon('add'),
              h('span', {}, 'Add Shared Bill')
            )
          )
        : h(
            'div',
            { className: 'ledger-divide' },
            ...expenses.map((expense) =>
              renderExpenseRow(group.id, expense, group, containerEl, ctx, members)
            )
          );

    return h(
      'section',
      {
        className: 'card card-textured',
        style: { display: 'flex', flexDirection: 'column', gap: '12px' },
      },
      window.LedgerUtils.waveOverlay('rgba(13, 148, 136, 0.04)'),
      header,
      body
    );
  }

  async function render(containerEl, ctx) {
    if (!containerEl) return;
    if (containerEl.childElementCount === 0) {
      containerEl.replaceChildren(
        h('div', { className: 'card muted' }, 'Loading groups...')
      );
    }

    try {
      const { groups = [] } = await window.LedgerApi.getGroups();

      if (groups.length === 0) {
        if (ctx && ctx.state) ctx.state.selectedGroupId = null;
        const stack = h(
          'div',
          { style: { display: 'flex', flexDirection: 'column', gap: '24px' } },
          renderTopBar(groups, null, containerEl, ctx),
          renderEmptyGroupsState(containerEl, ctx)
        );
        containerEl.replaceChildren(stack);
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

      const topRow = h(
        'div',
        { className: 'grid-2' },
        renderWhoPaysWhomCard(
          selectedGroupId,
          settlements.simplifiedTransfers || [],
          settlements.history || [],
          containerEl,
          ctx
        ),
        renderGroupSummaryCard(
          detail.group,
          detail.members || [],
          settlements.balances || [],
          containerEl,
          ctx
        )
      );

      const stack = h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: '24px' } },
        renderTopBar(groups, selectedGroupId, containerEl, ctx),
        topRow,
        renderSharedExpensesSection(
          detail.group,
          detail.members || [],
          detail.expenses || [],
          containerEl,
          ctx
        )
      );

      containerEl.replaceChildren(stack);
    } catch (err) {
      containerEl.replaceChildren(
        h(
          'div',
          { className: 'card' },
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
              style: { marginTop: '12px' },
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
