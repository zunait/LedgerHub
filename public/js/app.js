document.addEventListener('DOMContentLoaded', async () => {
  const badge = document.getElementById('health-badge');
  try {
    const res = await window.LedgerApi.health();
    if (res.status === 'ok') {
      badge.textContent = 'API Online';
      badge.className = 'badge badge-confirmed';
    }
  } catch (err) {
    badge.textContent = 'API Offline';
  }
});
