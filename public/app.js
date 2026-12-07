// Minimal vanilla front end. All money values are integer minor units from the API
// and are formatted here for display only.

const $ = (id) => document.getElementById(id);
const state = { accounts: [], me: null };

const money = new Intl.NumberFormat('en-HK', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmt = (minor, currency = 'HKD') => money.format((Number(minor) || 0) / 100);
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

async function api(path, options = {}) {
  const response = await fetch(path, {
    credentials: 'same-origin',
    headers: options.body ? { 'Content-Type': 'application/json' } : {},
    ...options,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const text = await response.text();
  const data = text ? JSON.parse(text) : {};
  if (!response.ok) throw new Error(data.error?.message || `Request failed (${response.status})`);
  return data;
}

function showAuth(message = '') {
  $('auth').classList.remove('hidden');
  $('app').classList.add('hidden');
  $('auth-err').textContent = message;
  $('who').textContent = '';
}

function showApp() {
  $('auth').classList.add('hidden');
  $('app').classList.remove('hidden');
  $('who').textContent = `${state.me.user.email} · ${state.me.org.name} (${state.me.org.baseCurrency})`;
}

async function loadMe() {
  state.me = await api('/api/me');
  if (!state.me.org) return showAuth('No organisation on this account');
  showApp();
  await Promise.all([loadAccounts(), loadSummary(), loadJournal(), loadTrialBalance()]);
}

async function loadAccounts() {
  state.accounts = (await api('/api/accounts')).accounts;
  $('accounts-body').innerHTML = state.accounts
    .map((a) => `<tr><td>${esc(a.code)}</td><td>${esc(a.name)}</td><td>${esc(a.type)}</td></tr>`)
    .join('');
  document.querySelectorAll('.je-account').forEach((select) => {
    const current = select.value;
    select.innerHTML = state.accounts
      .filter((a) => a.isActive)
      .map((a) => `<option value="${a.id}">${esc(a.code)} ${esc(a.name)}</option>`)
      .join('');
    if (current) select.value = current;
  });
}

async function loadSummary() {
  const summary = await api('/api/summary');
  const cur = state.me.org.baseCurrency;
  const tiles = [
    ['Journal entries', summary.entries],
    ['Accounts', summary.accounts],
    ['Income', fmt(summary.totalsMinor.income, cur)],
    ['Expenses', fmt(summary.totalsMinor.expense, cur)],
    ['Assets', fmt(summary.totalsMinor.assets, cur)],
    ['Liabilities', fmt(summary.totalsMinor.liabilities, cur)],
  ];
  $('summary').innerHTML = tiles.map(([k, v]) => `<div class="tile"><div class="k">${esc(k)}</div><div class="v">${esc(v)}</div></div>`).join('');
  $('balance-note').textContent = summary.balanced ? 'Ledger is balanced.' : 'Ledger is not balanced — investigate before continuing.';
  $('balance-note').className = summary.balanced ? 'muted ok' : 'err';
}

async function loadJournal() {
  const data = await api('/api/journal?limit=25');
  const canDelete = state.me?.user?.role === 'owner';
  $('journal-body').innerHTML = data.entries
    .map((entry) => {
      const debits = entry.lines.filter((l) => l.side === 'debit').reduce((sum, l) => sum + l.amountMinor, 0);
      const action = canDelete
        ? `<button class="link je-delete" data-id="${entry.id}" data-no="${entry.entryNo}">Delete</button>`
        : '';
      return `<tr><td>${entry.entryNo}</td><td>${esc(entry.date)}</td><td>${esc(entry.memo || entry.reference || '')}</td><td>${entry.lines.length}</td><td class="num">${fmt(debits, entry.currency)}</td><td>${action}</td></tr>`;
    })
    .join('');
  document.querySelectorAll('.je-delete').forEach((button) => {
    button.onclick = async () => {
      if (!confirm(`Delete entry #${button.dataset.no}? The deletion is written to the audit log.`)) return;
      try {
        await api(`/api/journal/${button.dataset.id}`, { method: 'DELETE' });
        await Promise.all([loadJournal(), loadSummary(), loadTrialBalance()]);
      } catch (error) {
        alert(error.message);
      }
    };
  });
}

async function loadTrialBalance() {
  const report = await api('/api/reports/trial-balance');
  $('tb-body').innerHTML = report.rows
    .map((row) => `<tr><td>${esc(row.code)}</td><td>${esc(row.name)}</td><td>${esc(row.type)}</td><td class="num">${row.debitMinor ? fmt(row.debitMinor) : ''}</td><td class="num">${row.creditMinor ? fmt(row.creditMinor) : ''}</td></tr>`)
    .join('');
  $('tb-note').textContent = `Debits ${fmt(report.debitTotal)} · Credits ${fmt(report.creditTotal)} · ${report.balanced ? 'balanced' : 'OUT OF BALANCE'}`;
  $('tb-note').className = report.balanced ? 'muted ok' : 'err';
}

function addLine(accountId = '', side = 'debit', amount = '', description = '') {
  const row = document.createElement('div');
  row.className = 'line-row';
  row.innerHTML = `
    <select class="je-account"></select>
    <select class="je-side"><option value="debit">Debit</option><option value="credit">Credit</option></select>
    <input class="je-amount" inputmode="decimal" placeholder="0.00">
    <input class="je-desc" placeholder="Description">
    <button class="link je-remove" title="Remove">✕</button>`;
  $('je-lines').append(row);
  const select = row.querySelector('.je-account');
  select.innerHTML = state.accounts
    .filter((a) => a.isActive)
    .map((a) => `<option value="${a.id}">${esc(a.code)} ${esc(a.name)}</option>`)
    .join('');
  if (accountId) select.value = accountId;
  row.querySelector('.je-side').value = side;
  row.querySelector('.je-amount').value = amount;
  row.querySelector('.je-desc').value = description;
  row.querySelector('.je-remove').onclick = () => row.remove();
}

async function postEntry() {
  $('je-err').textContent = '';
  const lines = [...document.querySelectorAll('#je-lines .line-row')].map((row) => ({
    accountId: row.querySelector('.je-account').value,
    side: row.querySelector('.je-side').value,
    amount: row.querySelector('.je-amount').value.trim(),
    description: row.querySelector('.je-desc').value.trim() || null,
  }));
  const payload = {
    date: $('je-date').value,
    memo: $('je-memo').value,
    reference: $('je-ref').value || null,
    lines,
  };
  try {
    await api('/api/journal', { method: 'POST', body: payload });
    $('je-memo').value = '';
    $('je-ref').value = '';
    $('je-lines').innerHTML = '';
    addLine(); addLine();
    await Promise.all([loadJournal(), loadSummary(), loadTrialBalance()]);
  } catch (error) {
    $('je-err').textContent = error.message;
  }
}

$('btn-login').onclick = async () => {
  $('auth-err').textContent = '';
  try {
    await api('/api/auth/login', { method: 'POST', body: { email: $('auth-email').value, pass: $('auth-pass').value } });
    await loadMe();
  } catch (error) {
    $('auth-err').textContent = error.message;
  }
};

$('btn-register').onclick = async () => {
  $('auth-err').textContent = '';
  try {
    await api('/api/auth/register', {
      method: 'POST',
      body: {
        email: $('auth-email').value,
        pass: $('auth-pass').value,
        orgName: $('auth-org').value,
        currency: $('auth-currency').value,
      },
    });
    await loadMe();
  } catch (error) {
    $('auth-err').textContent = error.message;
  }
};

$('btn-logout').onclick = async () => {
  await api('/api/auth/logout', { method: 'POST' }).catch(() => {});
  showAuth();
};

$('btn-add-line').onclick = () => addLine();
$('btn-post').onclick = postEntry;
$('btn-add-account').onclick = async () => {
  $('ac-err').textContent = '';
  try {
    await api('/api/accounts', { method: 'POST', body: { code: $('ac-code').value, name: $('ac-name').value, type: $('ac-type').value } });
    $('ac-code').value = ''; $('ac-name').value = '';
    await loadAccounts();
  } catch (error) {
    $('ac-err').textContent = error.message;
  }
};

const today = new Date().toISOString().slice(0, 10);
$('je-date').value = today;

api('/api/me').then((me) => {
  state.me = me;
  if (me.org) { showApp(); return Promise.all([loadAccounts(), loadSummary(), loadJournal(), loadTrialBalance()]); }
  showAuth();
  addLine(); addLine();
}).catch(() => { showAuth(); addLine(); addLine(); });
