// The guide is local to each shop on this PC, just like its printer setup.
const dashboardTour = (() => {
  const steps = [
    {
      target: '#summary-grid .stat-card',
      title: 'Your day at the counter',
      description: 'Start here to see how many orders came in today. The cards beside it show pages printed and earnings. Each order’s status is in the list below.',
    },
    {
      target: '.sidebar-status',
      title: 'Check that you’re ready to print',
      description: 'Status shows your internet connection, printer and print engine. Use the gear here to choose a printer or run a test print.',
    },
    {
      target: '[data-page="queue"]',
      title: 'Follow a print job',
      description: 'Open Print queue to see what’s waiting or printing. If a job needs approval or a retry, you’ll find the button beside it.',
    },
    {
      target: '[data-page="history"]',
      title: 'Find an earlier order',
      description: 'Open History and choose a date range to find a customer’s order. You can also filter by status or export the list.',
    },
    {
      target: '[data-page="stats"]',
      title: 'See how the month is going',
      description: 'Stats shows your monthly totals and daily charts for orders and revenue.',
    },
    {
      target: '[data-page="settings"]',
      title: 'Set up your counter',
      description: 'Open Settings to download the QR poster customers scan to send files. This is also where you set prices and choose your printers.',
    },
  ];
  const dialog = document.getElementById('dashboard-tour');
  const card = dialog.querySelector('.tour-card');
  const highlight = dialog.querySelector('.tour-highlight');
  const launcher = document.getElementById('dashboard-guide');
  const next = document.getElementById('tour-next');
  const back = document.getElementById('tour-back');
  const observer = new ResizeObserver(position);
  let index = 0;
  let target;
  let enabled = false;
  let newSetup = false;
  let dashboardReady = false;
  let shopKey;
  let pending;

  function configure(auth) {
    close();
    enabled = Boolean(auth.paired && !auth.diagnosticsOnly);
    newSetup = Boolean(auth.onboardingPending);
    dashboardReady = false;
    shopKey = null;
    pending = undefined;
    updateLauncher(state.page);
    identifyShop(auth.shopId);
  }

  function updateLauncher(page) {
    launcher.hidden = !enabled || page !== 'dashboard';
    if (dashboardReady && !launcher.hidden) showIfPending();
  }

  function identifyShop(id) {
    // Code-paired agents first learn the shop ID from the dashboard response.
    if (!enabled || !id || shopKey) return;
    shopKey = 'sip-dashboard-tour:' + id;
    // A manual tour can finish before a slow dashboard identifies a paired shop.
    try {
      const saved = localStorage.getItem(shopKey);
      pending ??= saved === null ? newSetup : saved === 'pending';
      localStorage.setItem(shopKey, pending ? 'pending' : 'done');
    } catch { pending ??= newSetup; }
    if (dashboardReady) showIfPending();
  }

  function showIfPending() {
    dashboardReady = true;
    if (pending && !launcher.hidden && !dialog.open) start();
  }

  function start() {
    if (!enabled || !dashboardReady || dialog.open) return;
    index = 0;
    dialog.showModal();
    render();
    next.focus();
    window.addEventListener('resize', position);
    document.addEventListener('scroll', position, true);
  }

  function render() {
    const step = steps[index];
    target = document.querySelector(step.target);
    document.getElementById('tour-count').textContent = 'Step ' + (index + 1) + ' of ' + steps.length;
    document.getElementById('tour-title').textContent = step.title;
    document.getElementById('tour-description').textContent = step.description;
    if (index === 0 && document.activeElement === back) next.focus();
    back.hidden = index === 0;
    next.textContent = index === steps.length - 1 ? 'Finish' : 'Next';
    target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    observer.disconnect();
    // The header and status banners can change height while the guide is open.
    for (const element of [target, card, document.querySelector('.layout')]) observer.observe(element);
    position();
  }

  function position() {
    if (!dialog.open || !target) return;
    const rect = target.getBoundingClientRect();
    const padding = 4;
    Object.assign(highlight.style, {
      left: (rect.left - padding) + 'px', top: (rect.top - padding) + 'px',
      width: (rect.width + 2 * padding) + 'px', height: (rect.height + 2 * padding) + 'px',
    });
    const gap = 14;
    const { width, height } = card.getBoundingClientRect();
    const beside = rect.right + width + 2 * gap <= innerWidth;
    const left = beside ? rect.right + gap : rect.left;
    let top = beside ? rect.top + (rect.height - height) / 2 : rect.bottom + gap;
    if (!beside && top + height + gap > innerHeight && rect.top >= height + gap * 2) top = rect.top - height - gap;
    card.style.left = Math.max(gap, Math.min(left, innerWidth - width - gap)) + 'px';
    card.style.top = Math.max(gap, Math.min(top, innerHeight - height - gap)) + 'px';
  }

  function close() {
    dashboardReady = false;
    if (!dialog.open) return;
    observer.disconnect();
    window.removeEventListener('resize', position);
    document.removeEventListener('scroll', position, true);
    dialog.close();
  }

  function finish() {
    pending = false;
    try { if (shopKey) localStorage.setItem(shopKey, 'done'); } catch {}
    close();
    dashboardReady = true;
    launcher.focus({ preventScroll: true });
  }

  launcher.addEventListener('click', start);
  next.addEventListener('click', () => {
    if (index === steps.length - 1) return finish();
    index++;
    render();
  });
  back.addEventListener('click', () => { index--; render(); });
  document.getElementById('tour-skip').addEventListener('click', finish);
  dialog.addEventListener('cancel', event => { event.preventDefault(); finish(); });
  return { configure, identifyShop, updateLauncher, showIfPending, close };
})();
