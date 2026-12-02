/**
 * Shared DOM, currency, date, dialog, and toast utilities for LedgerHub.
 * Strictly avoids innerHTML to keep all rendering XSS-safe.
 */
(function () {
  const currencyFormatter = new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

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

  function formatCents(cents) {
    const numeric = Number(cents);
    if (!Number.isFinite(numeric)) {
      return '$0.00';
    }
    const rounded = Math.round(numeric);
    const normalized = rounded === 0 ? 0 : rounded;
    return currencyFormatter.format(normalized / 100);
  }

  function formatSignedCents(cents) {
    const numeric = Number(cents);
    if (!Number.isFinite(numeric)) {
      return '$0.00';
    }
    const rounded = Math.round(numeric);
    if (rounded > 0) {
      return `+${formatCents(rounded)}`;
    }
    if (rounded < 0) {
      return `-${formatCents(Math.abs(rounded))}`;
    }
    return '$0.00';
  }

  function parseDollarsToCents(str, { allowZero = false } = {}) {
    if (str === null || str === undefined) {
      return null;
    }
    const raw = String(str).trim();
    if (!raw) {
      return null;
    }

    const stripped = raw.replace(/^\$\s*/, '').replace(/,/g, '').trim();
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

  function getTodayDate() {
    return new Date().toISOString().slice(0, 10);
  }

  function getCurrentMonth() {
    return new Date().toISOString().slice(0, 7);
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

  function announce(message, kind = 'info') {
    const region = document.getElementById('toast-region');
    if (!region || !message) {
      return;
    }

    const safeKind = ['info', 'success', 'warning', 'error'].includes(kind)
      ? kind
      : 'info';

    while (region.children.length >= 4) {
      region.firstElementChild.remove();
    }

    const toast = el(
      'div',
      { className: `toast toast-${safeKind}` },
      el('span', { className: 'toast-message' }, String(message))
    );

    region.appendChild(toast);

    window.setTimeout(() => {
      toast.classList.add('toast-leaving');
      window.setTimeout(() => {
        if (toast.parentNode) {
          toast.remove();
        }
      }, 200);
    }, 3800);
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

  window.LedgerViews = window.LedgerViews || {};
  window.LedgerUtils = {
    formatCents,
    formatSignedCents,
    parseDollarsToCents,
    getTodayDate,
    getCurrentMonth,
    el,
    announce,
    openDialog,
    closeDialog,
  };
})();
