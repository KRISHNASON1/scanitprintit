// Only the active shop's open Payouts view holds transfer data.
const payoutView = (() => {
  const el = name => document.getElementById('payout-' + name);
  const money = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' });
  const date = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric' });
  const day = value => date.format(new Date(value + 'T00:00:00+05:30'));
  const amount = paise => {
    if (!Number.isSafeInteger(paise) || paise < 0) throw new Error('Invalid payout amount');
    return money.format(paise / 100);
  };
  let active = false;
  let page = 1;
  let generation = 0;
  let timer;
  let pending;

  function clear(message) {
    for (const name of ['summary', 'table', 'footer']) el(name).hidden = true;
    for (const name of ['rows', 'due', 'review', 'day', 'earned', 'earlier', 'sent', 'updated', 'page']) el(name).replaceChildren();
    el('message').className = message ? 'empty-state' : '';
    el('message').textContent = message;
  }

  function render(data) {
    el('due').textContent = amount(data.outstandingPaise);
    el('review').textContent = data.inReviewPaise
      ? 'Includes ' + amount(data.inReviewPaise) + ' under review' : 'All unpaid earnings';
    el('earned').textContent = amount(data.todayPaise);
    el('day').textContent = day(data.day) + ' · IST';
    el('earlier').textContent = amount(data.earlierPaise);
    el('sent').textContent = amount(data.sentPaise);
    const rows = data.transfers.map(transfer => {
      const tr = document.createElement('tr');
      tr.insertCell().textContent = day(transfer.transferDay);
      const value = tr.insertCell();
      value.className = 'primary';
      value.textContent = amount(transfer.amountPaise);
      const reference = tr.insertCell();
      reference.className = 'reference';
      reference.textContent = transfer.reference;
      const through = tr.insertCell();
      through.textContent = day(transfer.throughDay);
      const count = document.createElement('div');
      count.className = 'stat-sub';
      count.textContent = transfer.orders + (transfer.orders === 1 ? ' order' : ' orders');
      through.append(count);
      const status = document.createElement('span');
      status.className = 'badge badge-info';
      status.textContent = 'Sent';
      tr.insertCell().append(status);
      return tr;
    });
    el('rows').replaceChildren(...rows);
    el('summary').hidden = el('footer').hidden = false;
    el('table').hidden = !rows.length;
    el('message').className = rows.length ? '' : 'empty-state';
    el('message').textContent = rows.length ? '' : 'No transfers recorded yet. Unpaid earnings carry forward each day.';
    el('updated').textContent = 'Updated ' + new Date().toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata' }) + ' IST';
    const pages = Math.ceil(data.total / data.pageSize);
    el('pages').hidden = pages <= 1;
    el('page').textContent = 'Page ' + page + ' of ' + pages;
    el('prev').disabled = page <= 1;
    el('next').disabled = page >= pages;
  }

  async function load(request) {
    el('refresh').disabled = el('prev').disabled = el('next').disabled = true;
    try {
      const result = await window.api.getPayouts(page);
      if (request !== generation) return;
      if (result?.page !== page || result.error) throw new Error('Payouts unavailable');
      render(result);
      return 'ok';
    } catch {
      if (request !== generation) return;
      clear('Could not load payouts. Check your connection and refresh.');
      el('message').classList.add('error');
      page = 1;
      return 'error';
    } finally {
      if (request === generation) {
        pending = null;
        el('refresh').disabled = false;
      }
    }
  }

  function refresh() {
    if (active) return pending ??= load(generation);
  }
  function refreshVisible() {
    if (!document.hidden) void refresh();
  }
  function setActive(value) {
    active = value;
    generation++;
    clearInterval(timer);
    pending = null;
    page = 1;
    clear(active ? 'Loading payouts…' : '');
    if (active) {
      void refresh();
      timer = setInterval(refreshVisible, 30000);
    }
  }
  el('refresh').onclick = refresh;
  el('prev').onclick = () => { page--; void refresh(); };
  el('next').onclick = () => { page++; void refresh(); };
  document.addEventListener('visibilitychange', refreshVisible);
  window.addEventListener('focus', refreshVisible);
  window.addEventListener('online', refreshVisible);
  return { setActive, refresh };
})();
