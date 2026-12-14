/**
 * Shared DOM, currency, date, dialog, and toast utilities for LedgerHub.
 * Strictly avoids innerHTML to keep all rendering XSS-safe.
 */
(function () {
  const CURRENCIES = [
    { code: 'BDT', symbol: '৳', label: 'Bangladeshi Taka', locale: 'en-US' },
  ];

  let activeCurrencyCode = 'BDT';
  try {
    window.localStorage.removeItem('ledgerhub_currency');
  } catch {
    // Ignore storage restrictions.
  }

  function getSupportedCurrencies() {
    return CURRENCIES.map((c) => ({ ...c }));
  }

  function getCurrency() {
    return activeCurrencyCode;
  }

  function getCurrencySymbol() {
    return '৳';
  }

  function setCurrency() {
    activeCurrencyCode = 'BDT';
    return 'BDT';
  }

  const BOOLEAN_PROPS = new Set([
    'disabled',
    'checked',
    'selected',
    'hidden',
    'required',
    'readOnly',
    'readonly',
    'multiple',
    'open',
  ]);

  const FORBIDDEN_PROPS = new Set([
    'innerHTML',
    'outerHTML',
    'dangerouslySetInnerHTML',
  ]);

  let dialogWired = false;

  function formatOpticalCents(cents, { signed = false } = {}) {
    const numeric = Number(cents);
    const safe = Number.isFinite(numeric) ? Math.round(numeric) : 0;
    const abs = Math.abs(safe);
    const whole = Math.floor(abs / 100).toLocaleString('en-US');
    const frac = String(abs % 100).padStart(2, '0');
    const sign = safe < 0 ? '-' : signed && safe > 0 ? '+' : '';
    const sym = getCurrencySymbol();

    return el(
      'span',
      { className: 'tabular-nums' },
      el('span', { className: 'amt-sym', textContent: `${sign}${sym}` }),
      whole,
      el('span', { className: 'amt-dec', textContent: `.${frac}` })
    );
  }

  const CATEGORY_DEFS = {
    'Food & Drink': {
      sq: 'sq-mint',
      tag: 't-mint',
      wave: 'rgba(13, 148, 136, 0.05)',
      color: '#0B4F46',
      paths: [
        'M3 2v7c0 1.1.9 2 2 2h4a2 2 0 0 0 2-2V2',
        'M7 2v20',
        'M21 15V2a5 5 0 0 0-5 5v6c0 1.1.9 2 2 2h3Zm0 0v7',
      ],
    },
    'Coffee & Snacks': {
      sq: 'sq-amber',
      tag: 't-amber',
      wave: 'rgba(180, 83, 9, 0.05)',
      color: '#B45309',
      paths: [
        'M17 8h1a4 4 0 1 1 0 8h-1',
        'M3 8h14v9a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4Z',
        'M6 2v3',
        'M10 2v3',
        'M14 2v3',
      ],
    },
    Groceries: {
      sq: 'sq-mint',
      tag: 't-mint',
      wave: 'rgba(13, 148, 136, 0.05)',
      color: '#0D9488',
      paths: [
        'M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4Z',
        'M3 6h18',
        'M16 10a4 4 0 0 1-8 0',
      ],
    },
    Transport: {
      sq: 'sq-indigo',
      tag: 't-indigo',
      wave: 'rgba(49, 46, 129, 0.05)',
      color: '#312E81',
      paths: [
        'M8 6v6',
        'M15 6v6',
        'M2 12h19.6',
        'M18 18h3s.5-1.7.8-2.8c.1-.4.2-.8.2-1.2 0-.4-.1-.8-.2-1.2l-1.4-5C20.1 6.8 19.1 6 18 6H4a2 2 0 0 0-2 2v10h3',
        'M7 18a2 2 0 1 0 4 0 2 2 0 1 0-4 0',
        'M15 18a2 2 0 1 0 4 0 2 2 0 1 0-4 0',
      ],
    },
    'Textbooks & Study': {
      sq: 'sq-rose',
      tag: 't-rose',
      wave: 'rgba(190, 18, 60, 0.05)',
      color: '#BE123C',
      paths: [
        'M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z',
        'M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z',
      ],
    },
    'Rent & Utilities': {
      sq: 'sq-indigo',
      tag: 't-indigo',
      wave: 'rgba(49, 46, 129, 0.05)',
      color: '#4338CA',
      paths: [
        'M3 10a2 2 0 0 1 .709-1.528l7-6a2 2 0 0 1 2.582 0l7 6A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z',
        'M9 21v-6a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v6',
      ],
    },
    Entertainment: {
      sq: 'sq-rose',
      tag: 't-rose',
      wave: 'rgba(190, 18, 60, 0.05)',
      color: '#DB2777',
      paths: [
        'M2 9a3 3 0 0 1 0 6v2a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-2a3 3 0 0 1 0-6V7a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2Z',
        'M13 5v2',
        'M13 11v2',
        'M13 17v2',
      ],
    },
    Health: {
      sq: 'sq-mint',
      tag: 't-mint',
      wave: 'rgba(11, 79, 70, 0.05)',
      color: '#059669',
      paths: [
        'M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z',
      ],
    },
    'Art & Art Supplies': {
      sq: 'sq-amber',
      tag: 't-amber',
      wave: 'rgba(180, 83, 9, 0.05)',
      color: '#D97706',
      paths: [
        'M12 22a1 1 0 0 1 0-20 10 9 0 0 1 10 9 5 5 0 0 1-5 5h-2.25a1.75 1.75 0 0 0-1.4 2.8l.3.4a1.75 1.75 0 0 1-1.4 2.8Z',
        'M7.5 10.5h.01',
        'M10.5 7.5h.01',
        'M14.5 7.5h.01',
        'M17.5 10.5h.01',
      ],
    },
    Other: {
      sq: 'sq-amber',
      tag: 't-amber',
      wave: 'rgba(180, 83, 9, 0.045)',
      color: '#64748B',
      paths: [
        'M12 2H2v10l9.29 9.29c.94.94 2.48.94 3.42 0l6.58-6.58c.94-.94.94-2.48 0-3.42L12 2Z',
        'M7 7h.01',
      ],
    },
  };

  function getCategoryMeta(category) {
    if (category && CATEGORY_DEFS[category]) {
      return CATEGORY_DEFS[category];
    }
    const lower = String(category || '').toLowerCase();
    if (lower === 'food & dining' || lower.includes('food & drink')) return CATEGORY_DEFS['Food & Drink'];
    if (lower.includes('art')) return CATEGORY_DEFS['Art & Art Supplies'];
    return CATEGORY_DEFS.Other;
  }

  function makeCategoryIcon(category, size = 19) {
    const meta = getCategoryMeta(category);
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', String(size));
    svg.setAttribute('height', String(size));
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    for (const d of meta.paths) {
      const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      p.setAttribute('d', d);
      svg.appendChild(p);
    }
    return svg;
  }

  function waveOverlay(fillColor = 'rgba(11, 79, 70, 0.05)') {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 160 120');
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.setAttribute('aria-hidden', 'true');
    svg.classList.add('tile-wave');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', 'M76 120C92 84 120 64 160 54v66H76ZM0 32C28 26 48 14 62 0H0v32Z');
    path.setAttribute('fill', fillColor);
    svg.appendChild(path);
    return svg;
  }

  function updatePendingBadge(count) {
    const num = Math.max(0, Number(count) || 0);
    const bellBadge = document.getElementById('bell-count');
    if (bellBadge) {
      bellBadge.textContent = String(num);
      bellBadge.classList.toggle('hidden', num === 0);
    }
    document.querySelectorAll('[data-view="groups"]').forEach((btn) => {
      btn.classList.toggle('has-alert', num > 0);
    });
  }

  function formatCents(cents) {
    const numeric = Number(cents);
    const safe = Number.isFinite(numeric) ? Math.round(numeric) : 0;
    const abs = Math.abs(safe);
    const whole = Math.floor(abs / 100).toLocaleString('en-US');
    const frac = String(abs % 100).padStart(2, '0');
    return `${safe < 0 ? '-' : ''}৳${whole}.${frac}`;
  }

  function formatSignedCents(cents) {
    const numeric = Number(cents);
    if (!Number.isFinite(numeric)) {
      return formatCents(0);
    }
    const rounded = Math.round(numeric);
    if (rounded > 0) {
      return `+${formatCents(rounded)}`;
    }
    if (rounded < 0) {
      return `-${formatCents(Math.abs(rounded))}`;
    }
    return formatCents(0);
  }

  function parseDollarsToCents(str, { allowZero = false } = {}) {
    if (str === null || str === undefined) {
      return null;
    }
    const raw = String(str).trim();
    if (!raw) {
      return null;
    }

    const stripped = raw
      .replace(
        /^(?:CA\$|A\$|S\$|[$৳€£₹]|RM|Rs\.?|USD|BDT|EUR|GBP|INR|PKR|CAD|AUD|SGD|MYR|AED|SAR)\s*/i,
        ''
      )
      .replace(/,/g, '')
      .trim();
    if (!/^(?:\d+(?:\.\d{1,2})?|\.\d{1,2})$/.test(stripped)) {
      return null;
    }

    const [wholePart = '0', fracPart = ''] = stripped.split('.');
    const whole = Number(wholePart || '0');
    const frac = Number(fracPart.padEnd(2, '0'));
    const cents = whole * 100 + frac;

    if (!Number.isSafeInteger(cents)) {
      return null;
    }
    if (allowZero ? cents < 0 : cents <= 0) {
      return null;
    }
    return cents;
  }

  let activeTimeZone = 'UTC';
  try {
    activeTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    activeTimeZone = 'UTC';
  }

  function setTimeZone(tz) {
    if (typeof tz !== 'string' || !tz.trim()) return activeTimeZone;
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: tz.trim() }).format(new Date());
      activeTimeZone = tz.trim();
    } catch {
      // Keep current timezone if invalid
    }
    return activeTimeZone;
  }

  function getTimeZone() {
    return activeTimeZone;
  }

  function getTodayDate() {
    try {
      const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: activeTimeZone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).formatToParts(new Date());
      const map = {};
      for (const p of parts) map[p.type] = p.value;
      return `${map.year}-${map.month}-${map.day}`;
    } catch {
      return new Date().toISOString().slice(0, 10);
    }
  }

  function getCurrentMonth() {
    return getTodayDate().slice(0, 7);
  }

  function populateMonthSelect(selectEl, selectedMonth) {
    if (!selectEl) return;
    const anchor = /^\d{4}-\d{2}$/.test(selectedMonth || '') ? selectedMonth : getCurrentMonth();
    const fmt = new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });

    if (selectEl.options.length === 0) {
      const [baseY, baseM] = getCurrentMonth().split('-').map(Number);
      for (let offset = 6; offset >= -24; offset--) {
        const d = new Date(Date.UTC(baseY, baseM - 1 + offset, 1));
        const val = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
        selectEl.appendChild(el('option', { value: val, textContent: fmt.format(d) }));
      }
    }

    if (!Array.from(selectEl.options).some((opt) => opt.value === anchor)) {
      const [y, m] = anchor.split('-').map(Number);
      const label = fmt.format(new Date(Date.UTC(y, m - 1, 1)));
      selectEl.prepend(el('option', { value: anchor, textContent: label }));
    }

    selectEl.value = anchor;
  }

  function isPlainObject(val) {
    return (
      val !== null &&
      typeof val === 'object' &&
      !(val instanceof Node) &&
      !Array.isArray(val)
    );
  }

  function appendChildSafe(parent, child) {
    if (child === null || child === undefined || typeof child === 'boolean') {
      return;
    }
    if (Array.isArray(child)) {
      for (const nested of child) {
        appendChildSafe(parent, nested);
      }
      return;
    }
    if (child instanceof Node) {
      parent.appendChild(child);
      return;
    }
    parent.appendChild(document.createTextNode(String(child)));
  }

  function applyProp(node, key, value) {
    if (value === undefined || value === null || FORBIDDEN_PROPS.has(key)) {
      return;
    }

    if (key === 'className' || key === 'class') {
      node.className = String(value);
      return;
    }

    if (key === 'text' || key === 'textContent') {
      node.textContent = String(value);
      return;
    }

    if (key === 'htmlFor' || key === 'for') {
      node.setAttribute('for', String(value));
      return;
    }

    if (key === 'dataset' && isPlainObject(value)) {
      for (const [dataKey, dataVal] of Object.entries(value)) {
        if (dataVal !== undefined && dataVal !== null) {
          node.dataset[dataKey] = String(dataVal);
        }
      }
      return;
    }

    if (key === 'attrs' && isPlainObject(value)) {
      for (const [attrKey, attrVal] of Object.entries(value)) {
        if (attrVal !== undefined && attrVal !== null && attrVal !== false) {
          node.setAttribute(attrKey, attrVal === true ? '' : String(attrVal));
        }
      }
      return;
    }

    if (key === 'style') {
      if (isPlainObject(value)) {
        Object.assign(node.style, value);
      } else {
        node.setAttribute('style', String(value));
      }
      return;
    }

    if (key === 'on' && isPlainObject(value)) {
      for (const [eventName, handler] of Object.entries(value)) {
        if (typeof handler === 'function') {
          node.addEventListener(eventName, handler);
        }
      }
      return;
    }

    if (/^on[A-Z]/.test(key) && typeof value === 'function') {
      node.addEventListener(key.slice(2).toLowerCase(), value);
      return;
    }

    if (BOOLEAN_PROPS.has(key)) {
      const propName = key === 'readonly' ? 'readOnly' : key;
      node[propName] = Boolean(value);
      return;
    }

    if (key === 'value') {
      node.value = String(value);
      return;
    }

    if (typeof value === 'boolean' && !key.startsWith('aria-') && !key.startsWith('data-')) {
      if (value) {
        node.setAttribute(key, '');
      }
      return;
    }

    node.setAttribute(key, String(value));
  }

  function el(tag, props = null, ...children) {
    const node = document.createElement(tag);
    let childList = children;

    if (props !== null && props !== undefined) {
      if (isPlainObject(props)) {
        for (const [key, value] of Object.entries(props)) {
          applyProp(node, key, value);
        }
      } else {
        childList = [props, ...children];
      }
    }

    for (const child of childList) {
      appendChildSafe(node, child);
    }

    return node;
  }

  function makeToastIcon(kind) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', '14');
    svg.setAttribute('height', '14');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2.5');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute(
      'd',
      kind === 'error' || kind === 'warning' ? 'M12 8v5M12 16.5h.01' : 'M5 13l4 4L19 7'
    );
    svg.appendChild(path);
    return el('span', { className: 'toast-badge', 'aria-hidden': 'true' }, svg);
  }

  function announce(message, kind = 'info') {
    const region = document.getElementById('toast-region');
    if (!region || !message) {
      return;
    }

    const safeKind = ['info', 'success', 'warning', 'error'].includes(kind)
      ? kind
      : 'info';

    region.replaceChildren();

    const toast = el(
      'div',
      {
        className: `toast toast-${safeKind} toast-entering`,
        role: 'status',
        title: 'Tap or swipe to dismiss',
      },
      makeToastIcon(safeKind),
      el('span', { className: 'toast-message' }, String(message))
    );

    let closed = false;
    let startX = 0;
    let startY = 0;
    let deltaX = 0;
    let deltaY = 0;
    let timerId = 0;
    const hideDelay = safeKind === 'error' ? 3200 : 2400;

    function scheduleHide(delay = hideDelay) {
      window.clearTimeout(timerId);
      timerId = window.setTimeout(() => dismissToast('up'), delay);
    }

    function dismissToast(dir = 'up') {
      if (closed) return;
      closed = true;
      window.clearTimeout(timerId);
      toast.classList.remove('toast-dragging', 'toast-entering');
      toast.style.transform = '';
      toast.style.opacity = '';
      const cls = dir === 'left' ? 'toast-leaving-left' : dir === 'right' ? 'toast-leaving-right' : 'toast-leaving';
      toast.classList.add(cls);
      window.setTimeout(() => {
        if (toast.parentNode) toast.remove();
      }, 240);
    }

    toast.addEventListener('click', () => {
      if (Math.abs(deltaX) < 6 && Math.abs(deltaY) < 6) dismissToast('up');
    });
    toast.addEventListener('touchstart', (e) => {
      e.stopPropagation();
      window.clearTimeout(timerId);
      if (e.touches && e.touches.length === 1) {
        startX = e.touches[0].clientX;
        startY = e.touches[0].clientY;
        deltaX = 0;
        deltaY = 0;
        toast.classList.add('toast-dragging');
      }
    }, { passive: true });
    toast.addEventListener('touchmove', (e) => {
      e.stopPropagation();
      if (!e.touches || e.touches.length !== 1) return;
      deltaX = e.touches[0].clientX - startX;
      deltaY = e.touches[0].clientY - startY;
      if (Math.abs(deltaX) >= Math.abs(deltaY)) {
        toast.style.transform = `translate3d(${deltaX}px, 0, 0) rotate(${(deltaX * 0.025).toFixed(2)}deg)`;
        toast.style.opacity = String(Math.max(0.25, 1 - Math.abs(deltaX) / 140));
      } else if (deltaY < 0) {
        toast.style.transform = `translate3d(0, ${Math.max(-40, deltaY)}px, 0)`;
        toast.style.opacity = String(Math.max(0.35, 1 + deltaY / 50));
      }
    }, { passive: true });
    toast.addEventListener('touchend', (e) => {
      e.stopPropagation();
      toast.classList.remove('toast-dragging');
      if (deltaX <= -45) {
        dismissToast('left');
      } else if (deltaX >= 45) {
        dismissToast('right');
      } else if (deltaY <= -16) {
        dismissToast('up');
      } else {
        toast.style.transform = '';
        toast.style.opacity = '';
        scheduleHide(1800);
      }
    }, { passive: true });

    region.appendChild(toast);
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        if (!closed) toast.classList.remove('toast-entering');
      });
    });
    scheduleHide(hideDelay);
  }

  function ensureDialogWired() {
    if (dialogWired) {
      return;
    }
    const dialog = document.getElementById('app-dialog');
    const closeBtn = document.getElementById('app-dialog-close');
    if (!dialog) {
      return;
    }

    if (closeBtn) {
      closeBtn.addEventListener('click', () => closeDialog());
    }

    dialog.addEventListener('click', (event) => {
      if (event.target === dialog) {
        closeDialog();
      }
    });

    dialog.addEventListener('cancel', (event) => {
      event.preventDefault();
      closeDialog();
    });

    dialogWired = true;
  }

  function openDialog(title, contentEl) {
    const dialog = document.getElementById('app-dialog');
    const titleEl = document.getElementById('app-dialog-title');
    const bodyEl = document.getElementById('app-dialog-body');
    if (!dialog || !titleEl || !bodyEl) {
      return;
    }

    ensureDialogWired();
    titleEl.textContent = title ? String(title) : '';
    bodyEl.replaceChildren();
    appendChildSafe(bodyEl, contentEl);

    if (typeof dialog.showModal === 'function') {
      if (!dialog.open) {
        dialog.showModal();
      }
    } else {
      dialog.setAttribute('open', '');
    }
    titleEl.setAttribute('tabindex', '-1');
    titleEl.focus({ preventScroll: true });
  }

  function formatShortDate(raw, includeYear = false) {
    if (!raw || typeof raw !== 'string') return '';
    const datePart = raw.includes('T') ? raw.slice(0, 10) : raw.slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(datePart)) return raw;
    const [year, month, day] = datePart.split('-').map(Number);
    const date = new Date(Date.UTC(year, month - 1, day));
    const opts = { month: 'short', day: 'numeric', timeZone: 'UTC' };
    if (includeYear) opts.year = 'numeric';
    return new Intl.DateTimeFormat('en-US', opts).format(date);
  }

  function makeIcon(name, className = '') {
    const cls = className ? `material-symbols-outlined ${className}` : 'material-symbols-outlined';
    return el('span', { className: cls, 'aria-hidden': 'true', textContent: name });
  }

  function makeField(labelText, inputEl, hintText = null) {
    const forId = inputEl?.id || undefined;
    const label = el('label', forId ? { htmlFor: forId, textContent: labelText } : { textContent: labelText });
    const hint = hintText ? el('span', { className: 'field-hint', textContent: hintText }) : null;
    return el('div', { className: 'field' }, label, inputEl, hint);
  }

  function setFormError(errorBox, msg) {
    if (!errorBox) return;
    if (!msg) {
      errorBox.textContent = '';
      errorBox.classList.add('hidden');
      return;
    }
    errorBox.textContent = msg;
    errorBox.classList.remove('hidden');
  }

  function closeDialog() {
    const dialog = document.getElementById('app-dialog');
    const bodyEl = document.getElementById('app-dialog-body');
    if (!dialog) {
      return;
    }

    if (typeof dialog.close === 'function' && dialog.open) {
      dialog.close();
    } else {
      dialog.removeAttribute('open');
    }

    if (bodyEl) {
      bodyEl.replaceChildren();
    }
  }

  /**
   * Opens a confirmation dialog before running a destructive action.
   */
  function confirmDialog({
    title = 'Confirm action',
    message = 'Are you sure you want to continue?',
    confirmLabel = 'Delete',
    confirmBusyLabel = 'Deleting...',
    confirmClass = 'btn btn-danger-ghost',
    onConfirm,
    onCancel,
  }) {
    const errorBox = el('div', { className: 'alert alert-error hidden', role: 'alert' });
    const cancelBtn = el('button', {
      type: 'button',
      className: 'btn btn-secondary',
      textContent: 'Cancel',
      onClick: () => {
        if (typeof onCancel === 'function') onCancel();
        else closeDialog();
      },
    });
    const confirmBtn = el('button', {
      type: 'button',
      className: confirmClass,
      textContent: confirmLabel,
      onClick: async () => {
        setFormError(errorBox, '');
        cancelBtn.disabled = true;
        confirmBtn.disabled = true;
        confirmBtn.textContent = confirmBusyLabel;
        try {
          if (typeof onConfirm === 'function') {
            await onConfirm();
          }
          closeDialog();
        } catch (err) {
          setFormError(errorBox, err?.message || 'Action failed.');
          cancelBtn.disabled = false;
          confirmBtn.disabled = false;
          confirmBtn.textContent = confirmLabel;
        }
      },
    });

    const content = el(
      'div',
      { className: 'form-stack' },
      errorBox,
      el('p', { className: 'muted', style: 'margin: 0; line-height: 1.5;', textContent: message }),
      el('div', { className: 'modal-actions' }, cancelBtn, confirmBtn)
    );
    openDialog(title, content);
    cancelBtn.focus();
  }

  function renderAvatar(node, user, fallback = 'S') {
    if (!node) return;
    if (user && typeof user.avatar_url === 'string' && user.avatar_url.startsWith('data:image/')) {
      const img = el('img', { src: user.avatar_url, alt: '', className: 'avatar-img' });
      node.replaceChildren(img);
      return;
    }
    const label = String(user?.name || fallback || 'S').trim();
    node.replaceChildren(document.createTextNode(label.charAt(0).toUpperCase() || 'S'));
  }

  function cloneTemplate(templateId) {
    const tpl = document.getElementById(templateId);
    if (!tpl || !tpl.content || !tpl.content.firstElementChild) {
      throw new Error(`Missing HTML template: #${templateId}`);
    }
    return tpl.content.firstElementChild.cloneNode(true);
  }

  const EXPENSE_CATEGORIES = [
    'Food & Drink',
    'Coffee & Snacks',
    'Groceries',
    'Transport',
    'Textbooks & Study',
    'Rent & Utilities',
    'Entertainment',
    'Health',
    'Other',
  ];

  window.LedgerViews = window.LedgerViews || {};
  window.LedgerUtils = {
    EXPENSE_CATEGORIES,
    cloneTemplate,
    formatCents,
    formatSignedCents,
    formatOpticalCents,
    parseDollarsToCents,
    getCurrency,
    setCurrency,
    getCurrencySymbol,
    getSupportedCurrencies,
    setTimeZone,
    getTimeZone,
    getTodayDate,
    getCurrentMonth,
    populateMonthSelect,
    formatShortDate,
    el,
    makeIcon,
    makeField,
    setFormError,
    renderAvatar,
    getCategoryMeta,
    makeCategoryIcon,
    waveOverlay,
    updatePendingBadge,
    announce,
    openDialog,
    closeDialog,
    confirmDialog,
  };
})();
