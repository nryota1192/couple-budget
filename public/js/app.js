import { createStore } from './store.js';
import { defaultSettings, migrateSettings, iconFor, TYPE_LABELS } from './defaults.js';
import {
  computeMonthSummary,
  monthRange,
  nextMonth,
  prevMonth,
  monthOfDate,
  expenseMonth,
  householdAmount,
  isActiveInMonth,
  setBudgetFrom,
  setBudgetForMonth,
  effectiveBudget,
  validateBackup,
  shoppingCategories,
  groupShoppingItems,
  shoppingMemo,
  isHouseholdCategory,
  missingBillMonths,
} from './logic.js';

const $app = document.getElementById('app');
const $toast = document.getElementById('toast');
const UNLOCK_KEY = 'coupleBudget.unlockHash';
// 「誰が入力したか」は端末ごとに持つ(二人が同じ買い物を二重入力したときに気づけるように)
const MEMBER_KEY = 'coupleBudget.memberName';
const memberName = () => localStorage.getItem(MEMBER_KEY) ?? '';

let store;
const ui = {
  historyMonth: null,
  reportMonth: null,
  addCat: null,
  // 買い物リストから支出入力へ移ったときの引き継ぎ(保存に成功したら品目をリストから消す)
  addMemo: null,
  shoppingIds: null,
  shoppingCat: 'food', // 買い物リストで最後に選んだ項目
};

// 入力途中のフォームがあるか。相方の更新でストアが変わっても、
// 入力中の画面を作り直して打った内容を消さないために使う
let formDirty = false;
const FORM_VIEWS = ['add', 'edit', 'settings'];

// ---------- ユーティリティ ----------
const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));

const yen = (n) => `${n.toLocaleString('ja-JP')}円`;

function todayStr() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
const currentMonth = () => todayStr().slice(0, 7);

function monthLabel(m) {
  const [y, mo] = m.split('-');
  return `${y}年${Number(mo)}月`;
}

async function sha256(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

let toastTimer;
function toast(msg) {
  $toast.textContent = msg;
  $toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $toast.classList.remove('show'), 1800);
}

const settings = () => store.getData().settings;
const expenses = () => store.getData().expenses;
// りょうたが出す額。未設定の家計簿は折半だった前提で、こころさんと同額とみなす
const ownFund = () => settings().ownFund ?? settings().monthlyFund ?? 0;
// ボーナスなど、その月だけの臨時入金(予算合計との比較表示にだけ使う)
const extraFund = (month) => settings().extraFunds?.[month] ?? 0;
// 表示上の「今月」(開始月より前なら開始月)
const homeMonth = () => {
  const m = currentMonth();
  return m < settings().startMonth ? settings().startMonth : m;
};

// 計上月として選べる月(開始月〜今月)。新しい月が先頭
const selectableMonths = () =>
  monthRange(settings().startMonth, homeMonth()).reverse();

// ---------- ルーティング ----------
function route() {
  const h = location.hash.replace(/^#\/?/, '');
  const [view, arg] = h.split('/');
  return { view: view || 'home', arg };
}
const go = (path) => { location.hash = path; };

let migrationRan = false;

function render() {
  const error = store.getError();
  if (error) return renderError(error);
  const data = store.getData();
  if (!data || !data.settings) return renderSetup();
  if (!migrationRan) {
    migrationRan = true;
    const migrated = structuredClone(data.settings);
    if (migrateSettings(migrated)) store.saveSettings(migrated);
  }
  if (localStorage.getItem(UNLOCK_KEY) !== data.settings.pinHash) {
    return renderLock();
  }
  const { view, arg } = route();
  if (view === 'add') renderAdd(null);
  else if (view === 'edit') renderAdd(arg);
  else if (view === 'history') renderHistory();
  else if (view === 'report') renderReport();
  else if (view === 'shopping') renderShopping();
  else if (view === 'settings') renderSettings();
  else renderHome();
}

// ---------- 読み込み失敗 ----------
// 黙って空の家計簿(全項目0円)を出すと、壊れているのか本当に0円なのか分からない
function renderError(message) {
  $app.innerHTML = `
    <div class="gate">
      <h1>読み込めませんでした</h1>
      <div class="card notice" style="text-align:left">
        <div><b>${esc(message)}</b></div>
        <p class="note">
          通信状況を確かめて開き直してください。何度も出る場合は、共有URL(?h=…付き)が
          正しいかご確認ください。<b>この画面のまま新しい家計簿を作らないでください</b>
          (別々の家計簿になってしまいます)。
        </p>
        <button class="btn primary" id="reload-btn">開き直す</button>
      </div>
    </div>`;
  document.getElementById('reload-btn').addEventListener('click', () => location.reload());
}

// ---------- 初期設定 ----------
function renderSetup() {
  $app.innerHTML = `
    <div class="gate">
      <h1>ふたり家計簿</h1>
      <p>同棲費用の項目別予算・繰越を管理します</p>
      ${store.mode === 'cloud' ? `
        <div class="card notice" style="text-align:left">
          <div><b>すでに家計簿がある場合はこちら</b></div>
          <p class="note">
            ここで新しく作ると<b>相手とは別の家計簿</b>になり、入力が共有されません。
            パートナーの設定画面から共有URLをコピーして貼り付けてください。
          </p>
          <div class="field">
            <input id="join-url" type="text" inputmode="url" placeholder="共有URLを貼り付け" />
          </div>
          <button class="btn primary" id="join-btn">この家計簿に参加する</button>
        </div>` : ''}
      <div class="card">
        <div class="field">
          <label>共通PIN(4〜6桁の数字)を決めてください</label>
          <input id="pin1" type="password" inputmode="numeric" maxlength="6" autocomplete="off" />
        </div>
        <div class="field">
          <label>もう一度入力</label>
          <input id="pin2" type="password" inputmode="numeric" maxlength="6" autocomplete="off" />
        </div>
        ${store.mode === 'cloud' ? `
          <label class="confirm-row">
            <input type="checkbox" id="confirm-new" />
            <span>新しい家計簿を作ります(既存の家計簿とは別になります)</span>
          </label>` : ''}
        <div class="pin-error" id="pin-error"></div>
        <button class="btn ghost" id="start-btn">新しく作る</button>
        <p class="note" style="margin-top:12px">
          開始月: 2026年8月 / 項目10個・予算合計200,000円(世帯総額)で作成します(あとで設定から変更できます)。
          ${store.mode === 'local' ? '現在はこの端末のみに保存されます。二人での共有はFirebase設定後に有効になります。' : ''}
        </p>
      </div>
    </div>`;

  const joinBtn = document.getElementById('join-btn');
  if (joinBtn) joinBtn.addEventListener('click', () => {
    const input = document.getElementById('join-url').value.trim();
    const id = (input.match(/[?&]h=([0-9a-f]{16,})/i) ?? input.match(/^([0-9a-f]{16,})$/i))?.[1];
    if (!id) { toast('共有URLが正しくありません'); return; }
    location.href = `${location.pathname}?h=${id}`;
  });
  document.getElementById('start-btn').addEventListener('click', async () => {
    const p1 = document.getElementById('pin1').value.trim();
    const p2 = document.getElementById('pin2').value.trim();
    const err = document.getElementById('pin-error');
    const confirmNew = document.getElementById('confirm-new');
    if (confirmNew && !confirmNew.checked) {
      err.textContent = '新しく作る場合はチェックを入れてください(通常は上の「参加する」を使います)';
      return;
    }
    if (!/^\d{4,6}$/.test(p1)) { err.textContent = 'PINは4〜6桁の数字にしてください'; return; }
    if (p1 !== p2) { err.textContent = '2回の入力が一致しません'; return; }
    const s = defaultSettings();
    s.pinHash = await sha256(p1);
    await store.createHousehold(s);
    localStorage.setItem(UNLOCK_KEY, s.pinHash);
    go('home');
    render();
  });
}

// ---------- PINロック ----------
function renderLock() {
  $app.innerHTML = `
    <div class="gate">
      <h1>ふたり家計簿</h1>
      <p>PINを入力してください</p>
      <div class="card">
        <div class="field">
          <input id="pin" type="password" inputmode="numeric" maxlength="6" autocomplete="off" autofocus />
        </div>
        <div class="pin-error" id="pin-error"></div>
        <button class="btn primary" id="unlock-btn">開く</button>
      </div>
    </div>`;
  const tryUnlock = async () => {
    const hash = await sha256(document.getElementById('pin').value.trim());
    if (hash === settings().pinHash) {
      localStorage.setItem(UNLOCK_KEY, hash);
      render();
    } else {
      document.getElementById('pin-error').textContent = 'PINが違います';
    }
  };
  document.getElementById('unlock-btn').addEventListener('click', tryUnlock);
  document.getElementById('pin').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') tryUnlock();
  });
}

// ---------- 共通ナビ ----------
const ICONS = {
  home: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V21h14V9.5"/></svg>',
  history: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 6h16M4 12h16M4 18h10"/></svg>',
  report: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 20V10M10 20V4M16 20v-7M21 20H3"/></svg>',
  shopping: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 4h2l2.4 11.2a1 1 0 0 0 1 .8h8.8a1 1 0 0 0 1-.8L20 8H6.2"/><circle cx="9.5" cy="20" r="1.3"/><circle cx="17" cy="20" r="1.3"/></svg>',
  settings: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19 12a7 7 0 0 0-.1-1.2l2-1.6-2-3.4-2.4 1a7 7 0 0 0-2-1.2L14 3h-4l-.5 2.6a7 7 0 0 0-2 1.2l-2.4-1-2 3.4 2 1.6a7 7 0 0 0 0 2.4l-2 1.6 2 3.4 2.4-1a7 7 0 0 0 2 1.2L10 21h4l.5-2.6a7 7 0 0 0 2-1.2l2.4 1 2-3.4-2-1.6c.1-.4.1-.8.1-1.2Z"/></svg>',
};

// 未チェックの品目数(下部メニューのバッジ用)
const openShoppingCount = () => (store.getShopping?.() ?? []).filter((i) => !i.checked).length;

function navHtml(active) {
  const btn = (id, label, badge = '') => `
    <button class="nav-btn ${active === id ? 'active' : ''}" data-nav="${id}">
      ${ICONS[id]}<span>${label}</span>${badge}
    </button>`;
  const count = openShoppingCount();
  const badge = `<i class="nav-badge num" ${count ? '' : 'hidden'}>${count}</i>`;
  // レポートは使う頻度が低いので、履歴画面の上部から開く形にし、枠を買い物リストに譲った
  return `
    <nav class="bottom-nav"><div class="inner">
      ${btn('home', 'ホーム')}
      ${btn('shopping', '買い物', badge)}
      <button class="nav-btn add-btn" data-nav="add" aria-label="支出を入力">
        <span class="fab">+</span><span class="lbl">入力</span>
      </button>
      ${btn('history', '履歴')}
      ${btn('settings', '設定')}
    </div></nav>`;
}

// 画面を作り直さずにバッジの数字だけ更新する(入力途中の画面を守るとき用)
function updateNavBadge() {
  const el = $app.querySelector('[data-nav="shopping"] .nav-badge');
  if (!el) return;
  const count = openShoppingCount();
  el.textContent = String(count);
  el.hidden = count === 0;
}

function bindNav() {
  $app.querySelectorAll('[data-nav]').forEach((el) =>
    el.addEventListener('click', () => go(el.dataset.nav)));
}

// ---------- ホーム ----------
function catCard(row, isCurrentMonth) {
  const { category: cat } = row;
  const badges = [];
  if (cat.type === 'fixed') badges.push('<span class="badge muted">自動計上</span>');
  if (cat.type === 'savings') badges.push('<span class="badge good">積立</span>');
  if (cat.type === 'utility' && row.entryCount === 0) {
    // 当月分の請求は翌月に届くので「未入力」ではなく「請求待ち」
    badges.push(isCurrentMonth
      ? '<span class="badge muted">請求待ち</span>'
      : '<span class="badge warn">未入力</span>');
  }
  if (row.remaining < 0) badges.push('<span class="badge danger">超過</span>');

  const ratio = row.available > 0 ? Math.min(row.spent / row.available, 1) : (row.spent > 0 ? 1 : 0);
  const over = row.spent > row.available;
  const remainingLabel = cat.type === 'savings' ? '残高 ' : '';
  const carryNote = row.carryIn !== 0
    ? `予算${yen(row.budget)}${row.carryIn > 0 ? '+' : '−'}繰越${yen(Math.abs(row.carryIn))}`
    : `予算${yen(row.budget)}`;

  return `
    <div class="card cat-card">
      <div class="cat-top">
        <span class="cat-icon">${iconFor(cat)}</span>
        <span class="cat-name">${esc(cat.name)}</span>
        ${badges.join('')}
        <span class="cat-remaining num ${row.remaining < 0 ? 'negative' : ''}">${remainingLabel}${yen(row.remaining)}</span>
      </div>
      <div class="cat-meta num">
        <span>使える ${yen(row.available)}(${carryNote})</span>
        <span>使った ${yen(row.spent)}</span>
      </div>
      ${cat.type === 'fixed' ? '' : `<div class="meter"><i class="${over ? 'over' : ''}" style="width:${(ratio * 100).toFixed(1)}%"></i></div>`}
    </div>`;
}

// 過去月で実額が未入力の光熱費(請求待ちのまま忘れられているもの)
function pendingUtilities() {
  const home = homeMonth();
  const out = [];
  for (const cat of settings().categories) {
    const counts = new Map();
    for (const e of expenses()) {
      if (e.categoryId !== cat.id) continue;
      const m = expenseMonth(e);
      counts.set(m, (counts.get(m) ?? 0) + 1);
    }
    for (const m of missingBillMonths(cat, counts, settings().startMonth, home)) {
      out.push({ month: m, name: cat.name });
    }
  }
  return out.sort((a, b) => (a.month < b.month ? -1 : a.month > b.month ? 1 : 0));
}

function renderHome() {
  const month = homeMonth();
  const summary = computeMonthSummary(settings(), expenses(), month);
  const t = summary.totals;
  const askName = !memberName() && !sessionStorage.getItem('coupleBudget.nameAsked');
  const namePromptHtml = !askName ? '' : `
    <div class="card">
      <div class="field" style="margin-bottom:8px">
        <label>この端末は誰が使いますか?(履歴に表示され、二重入力に気づけます)</label>
        <input id="member-input" type="text" maxlength="10" placeholder="例: りょうた" />
      </div>
      <div class="btn-row">
        <button class="btn primary" id="member-save">保存</button>
        <button class="btn ghost" id="member-skip">あとで</button>
      </div>
    </div>`;
  const pending = pendingUtilities();
  const pendingHtml = pending.length === 0 ? '' : `
    <div class="card notice">
      <div><b>未入力の請求が${pending.length}件</b></div>
      <div class="note">${pending.slice(0, 4).map((p) => `${monthLabel(p.month)}分の${esc(p.name)}`).join('、')}${pending.length > 4 ? ` ほか${pending.length - 4}件` : ''}</div>
      <button class="btn ghost" data-nav="add" style="margin-top:10px">請求を入力する</button>
    </div>`;
  const groups = [
    ['変動費', 'variable'],
    ['光熱費', 'utility'],
    ['積立', 'savings'],
    ['固定費(自動計上)', 'fixed'],
  ];
  $app.innerHTML = `
    <header class="app-header">
      <h1>ふたり家計簿</h1>
      <span class="month">${monthLabel(month)}</span>
    </header>
    <div class="card summary-card">
      <div class="label">今月の残り(変動費+光熱費)</div>
      <div class="big num ${t.spendableRemaining < 0 ? 'negative' : ''}">${yen(t.spendableRemaining)}</div>
      <div class="summary-sub num">
        <div>積立残高<b>${yen(t.savingsBalance)}</b></div>
        <div>今月の支出<b>${yen(t.spent)}</b></div>
        <div>今月の予算<b>${yen(t.budget)}</b></div>
      </div>
    </div>
    ${namePromptHtml}
    ${pendingHtml}
    ${groups.map(([label, type]) => {
      const rows = summary.rows.filter((r) =>
        r.category.active && r.category.type === type && isActiveInMonth(r));
      if (!rows.length) return '';
      return `<div class="section-title">${label}</div>`
        + rows.map((r) => catCard(r, month === currentMonth())).join('');
    }).join('')}
    ${navHtml('home')}`;

  if (askName) {
    document.getElementById('member-save').addEventListener('click', () => {
      const name = document.getElementById('member-input').value.trim();
      if (!name) { toast('名前を入力してください'); return; }
      localStorage.setItem(MEMBER_KEY, name);
      toast(`この端末を「${name}」として記録します`);
      render();
    });
    document.getElementById('member-skip').addEventListener('click', () => {
      sessionStorage.setItem('coupleBudget.nameAsked', '1');
      render();
    });
  }
  bindNav();
}

// ---------- 支出入力 / 編集 ----------
// 計上月の初期値。光熱費は請求が翌月に届くので前月を既定にする
function defaultMonthFor(catId) {
  const cat = settings().categories.find((c) => c.id === catId);
  const home = homeMonth();
  if (cat?.type === 'utility') {
    const prev = prevMonth(home);
    if (prev >= settings().startMonth) return prev;
  }
  return home;
}

function renderAdd(editId) {
  const editing = editId ? expenses().find((e) => e.id === editId) : null;
  if (editId && !editing) { go('history'); return; }
  const cats = [...settings().categories]
    .filter((c) => c.active && c.type !== 'fixed' && isHouseholdCategory(c))
    .sort((a, b) => a.sortOrder - b.sortOrder);
  const months = selectableMonths();

  let currentCat = editing ? editing.categoryId : ui.addCat;
  let currentMonth = editing ? expenseMonth(editing) : defaultMonthFor(currentCat);
  let monthTouched = Boolean(editing);

  $app.innerHTML = `
    <header class="app-header">
      <h1>${editing ? '支出を編集' : '支出を入力'}</h1>
    </header>
    ${!editing && ui.shoppingIds?.length ? `
      <div class="card notice">
        <b>買い物リストの${ui.shoppingIds.length}品を記録します</b>
        <p class="note" style="margin-bottom:0">レシートの金額を入れて記録すると、この品目はリストから消えます。</p>
      </div>` : ''}
    <div class="card">
      <div class="field">
        <label>項目</label>
        ${[
          ['ふだんの買い物', 'variable'],
          ['毎月の請求', 'utility'],
          ['積立', 'savings'],
        ].map(([groupLabel, type]) => {
          const group = cats.filter((c) => c.type === type);
          if (!group.length) return '';
          return `
            <div class="chip-group">
              <div class="chip-group-label">${groupLabel}</div>
              <div class="chips">
                ${group.map((c) => `
                  <button class="chip ${currentCat === c.id ? 'selected' : ''}" data-cat="${c.id}">
                    <span class="chip-icon">${iconFor(c)}</span>
                    <span class="chip-name">${esc(c.name)}</span>
                    <small class="num"></small>
                  </button>`).join('')}
              </div>
            </div>`;
        }).join('')}
      </div>
      <div class="field">
        <label>計上月(どの月の予算から出すか)</label>
        <select id="month">
          ${months.map((m) => `<option value="${m}">${monthLabel(m)}分</option>`).join('')}
        </select>
        <p class="note" id="month-hint" style="margin:6px 0 0"></p>
      </div>
      <div class="field">
        <label>金額(円)</label>
        <input id="amount" class="amount num" type="number" inputmode="numeric" min="1" step="1"
          placeholder="0" value="${editing ? editing.amount : ''}" />
      </div>
      <div class="field">
        <label class="confirm-row" style="margin:0">
          <input type="checkbox" id="advance-check" ${(editing?.advance ?? 0) > 0 ? 'checked' : ''} />
          <span>他の人の分を立て替えて一緒に払った</span>
        </label>
        <div id="advance-box" style="${(editing?.advance ?? 0) > 0 ? '' : 'display:none'}">
          <input id="advance" class="num" type="number" inputmode="numeric" min="1" step="1"
            placeholder="うち立て替えた金額(円)" value="${editing?.advance || ''}" style="text-align:right" />
          <p class="note" style="margin:6px 0 0">
            立替分は予算から差し引かれません。履歴画面の「未精算の立替」に載り、
            返してもらったら精算済みにできます。
          </p>
        </div>
      </div>
      <div class="field">
        <label>日付(支払日・購入日)</label>
        <input id="date" type="date" value="${editing ? editing.date : todayStr()}" />
      </div>
      <div class="field">
        <label>メモ(任意)</label>
        <input id="memo" type="text" maxlength="60" placeholder="例: スーパーで買い出し" value="${editing ? esc(editing.memo) : esc(ui.addMemo ?? '')}" />
      </div>
      <button class="btn primary" id="save-btn"></button>
      ${editing ? '<button class="btn danger-ghost" id="delete-btn">この支出を削除</button>' : ''}
    </div>
    ${navHtml('add')}`;

  const $month = document.getElementById('month');
  const $hint = document.getElementById('month-hint');

  const refresh = () => {
    $month.value = currentMonth;
    const summary = computeMonthSummary(settings(), expenses(), currentMonth);
    $app.querySelectorAll('[data-cat]').forEach((el) => {
      el.classList.toggle('selected', el.dataset.cat === currentCat);
      const row = summary.rows.find((r) => r.category.id === el.dataset.cat);
      el.querySelector('small').textContent = `残${(row?.remaining ?? 0).toLocaleString('ja-JP')}`;
    });
    const cat = settings().categories.find((c) => c.id === currentCat);
    $hint.textContent = cat?.type === 'utility'
      ? '請求は翌月に届くので、使った月を選んでください(既定は前月)。'
      : `${monthLabel(currentMonth)}の予算から差し引かれます。`;
    // どの項目に付けるのかをボタンにも出して、押し間違いに気づけるようにする
    const $save = document.getElementById('save-btn');
    $save.textContent = cat
      ? `${iconFor(cat)} ${cat.name}に${editing ? '更新' : '記録'}する`
      : '項目を選んでください';
    $save.disabled = !cat;
  };

  $app.querySelectorAll('[data-cat]').forEach((el) =>
    el.addEventListener('click', () => {
      currentCat = el.dataset.cat;
      ui.addCat = currentCat;
      if (!monthTouched) currentMonth = defaultMonthFor(currentCat);
      refresh();
    }));

  $month.addEventListener('change', () => {
    currentMonth = $month.value;
    monthTouched = true;
    refresh();
  });
  refresh();

  document.getElementById('advance-check').addEventListener('change', (ev) => {
    document.getElementById('advance-box').style.display = ev.target.checked ? '' : 'none';
  });

  document.getElementById('save-btn').addEventListener('click', async () => {
    const amount = Math.floor(Number(document.getElementById('amount').value));
    const date = document.getElementById('date').value;
    const memo = document.getElementById('memo').value.trim();
    if (!currentCat) { toast('項目を選んでください'); return; }
    if (!Number.isFinite(amount) || amount <= 0) { toast('金額を入力してください'); return; }
    if (!date) { toast('日付を入力してください'); return; }
    const advChecked = document.getElementById('advance-check').checked;
    const advance = advChecked ? Math.floor(Number(document.getElementById('advance').value)) : 0;
    if (advChecked && (!Number.isFinite(advance) || advance <= 0)) {
      toast('立て替えた金額を入力してください'); return;
    }
    if (advance > amount) { toast('立替分が支払金額を超えています'); return; }
    const record = {
      id: editing ? editing.id : crypto.randomUUID(),
      date,
      month: currentMonth,
      categoryId: currentCat,
      amount,
      memo,
      // 入力者は最初に記録した人のまま(編集しても書き換えない)
      by: editing ? (editing.by ?? '') : memberName(),
      createdAt: editing ? editing.createdAt : Date.now(),
      ...(advance > 0 ? { advance, advanceSettled: editing?.advanceSettled ?? false } : {}),
    };
    if (editing) await store.updateExpense(record);
    else await store.addExpense(record);
    // 支出の保存に成功してから、買い物リストの品目を消す(保存に失敗したら品目は残る)
    const boughtIds = !editing ? ui.shoppingIds : null;
    let shoppingNote = '';
    if (boughtIds?.length) {
      try {
        await store.deleteShoppingItems(boughtIds);
        shoppingNote = '・リストから消しました';
      } catch {
        shoppingNote = '(リストからは消せませんでした)';
      }
    }
    ui.addCat = null;
    ui.addMemo = null;
    ui.shoppingIds = null;
    formDirty = false;
    ui.historyMonth = record.month;
    ui.reportMonth = record.month;
    toast(editing ? '更新しました' : `${monthLabel(record.month)}分に記録しました${shoppingNote}`);
    // 今月分ならホームで残額を確認、過去月分はその月の履歴へ
    go(!editing && record.month === homeMonth() ? 'home' : 'history');
  });

  const del = document.getElementById('delete-btn');
  if (del) del.addEventListener('click', async () => {
    if (!confirm('この支出を削除しますか?')) return;
    await store.deleteExpense(editing.id);
    toast('削除しました');
    go('history');
  });
  bindNav();
}

// ---------- 履歴 ----------
function renderHistory() {
  const month = ui.historyMonth ?? homeMonth();
  ui.historyMonth = month;
  const catOf = (id) => settings().categories.find((c) => c.id === id);
  const catName = (id) => catOf(id)?.name ?? '(削除済み項目)';
  const catIcon = (id) => { const c = catOf(id); return c ? iconFor(c) : '•'; };
  const list = expenses()
    .filter((e) => expenseMonth(e) === month)
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : b.createdAt - a.createdAt));
  const total = list.reduce((s, e) => s + householdAmount(e), 0);
  const byDate = new Map();
  for (const e of list) {
    if (!byDate.has(e.date)) byDate.set(e.date, []);
    byDate.get(e.date).push(e);
  }
  const canPrev = month > settings().startMonth;
  const canNext = month < currentMonth();

  // 未精算の立替は月をまたいで残るので、表示中の月に関係なく全件出す
  const outstanding = expenses()
    .filter((e) => (e.advance ?? 0) > 0 && !e.advanceSettled)
    .sort((a, b) => (a.date < b.date ? -1 : 1));

  $app.innerHTML = `
    <header class="app-header"><h1>履歴</h1><span class="month num">支出計 ${yen(total)}</span></header>
    <button class="btn ghost" data-nav="report" style="margin-bottom:12px">📊 月次レポートを見る</button>
    ${outstanding.length === 0 ? '' : `
      <div class="card notice">
        <div><b>未精算の立替 ${outstanding.length}件・${yen(outstanding.reduce((t, e) => t + e.advance, 0))}</b></div>
        ${outstanding.map((e) => `
          <div class="advance-row">
            <div class="info">
              <div class="cat num">${yen(e.advance)}<span class="type" style="display:inline;margin-left:6px">${esc(catName(e.categoryId))}分</span></div>
              <div class="memo">${Number(e.date.slice(5, 7))}/${Number(e.date.slice(8, 10))}${e.memo ? ' · ' + esc(e.memo) : ''}${e.by ? ' · ' + esc(e.by) : ''}</div>
            </div>
            <button class="btn ghost btn-small" data-settle="${e.id}">精算済みにする</button>
          </div>`).join('')}
      </div>`}
    <div class="month-nav">
      <button id="m-prev" ${canPrev ? '' : 'disabled'}>‹</button>
      <b>${monthLabel(month)}</b>
      <button id="m-next" ${canNext ? '' : 'disabled'}>›</button>
    </div>
    ${list.length === 0 ? '<div class="empty">この月の入力はまだありません</div>' : ''}
    ${[...byDate.entries()].map(([date, rows]) => `
      <div class="date-head">
        ${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}(${'日月火水木金土'[new Date(date + 'T00:00').getDay()]})
        ${monthOfDate(date) !== month ? '<span class="badge muted">別月に支払</span>' : ''}
      </div>
      ${rows.map((e) => {
        const sub = [e.by, e.memo].filter(Boolean).map(esc).join(' · ');
        const adv = (e.advance ?? 0) > 0
          ? `<span class="badge ${e.advanceSettled ? 'muted' : 'warn'}">${e.advanceSettled ? '立替 精算済' : `立替 ${yen(e.advance)}`}</span>`
          : '';
        return `
        <div class="exp-row" data-edit="${e.id}">
          <span class="exp-icon">${catIcon(e.categoryId)}</span>
          <div class="info">
            <div class="cat">${esc(catName(e.categoryId))} ${adv}</div>
            ${sub ? `<div class="memo">${sub}</div>` : ''}
          </div>
          <div class="amt num">${yen(e.amount)}</div>
        </div>`;
      }).join('')}
    `).join('')}
    ${navHtml('history')}`;

  document.getElementById('m-prev').addEventListener('click', () => {
    ui.historyMonth = prevMonth(month); render();
  });
  document.getElementById('m-next').addEventListener('click', () => {
    ui.historyMonth = nextMonth(month); render();
  });
  $app.querySelectorAll('[data-edit]').forEach((el) =>
    el.addEventListener('click', () => go(`edit/${el.dataset.edit}`)));
  $app.querySelectorAll('[data-settle]').forEach((el) =>
    el.addEventListener('click', async (ev) => {
      ev.stopPropagation();
      const e = expenses().find((x) => x.id === el.dataset.settle);
      if (!e) return;
      await store.updateExpense({ ...e, advanceSettled: true });
      toast('精算済みにしました');
    }));
  bindNav();
}

// ---------- 買い物リスト ----------
function renderShopping() {
  // 品目名を打っている途中に相方の更新で作り直しても、入力とカーソルを失わないよう控えておく
  const prevInput = document.getElementById('shop-name');
  const keep = prevInput
    ? {
      value: prevInput.value,
      focused: document.activeElement === prevInput,
      start: prevInput.selectionStart,
      end: prevInput.selectionEnd,
    }
    : null;

  const cats = shoppingCategories(settings().categories);
  if (!cats.some((c) => c.id === ui.shoppingCat)) ui.shoppingCat = cats[0]?.id ?? null;
  const items = store.getShopping();
  const groups = groupShoppingItems(items, settings().categories);
  const checkedCount = items.filter((i) => i.checked).length;
  const shopError = store.getShoppingError();
  const summary = computeMonthSummary(settings(), expenses(), homeMonth());
  const remainingOf = (id) => summary.rows.find((r) => r.category.id === id)?.remaining;

  $app.innerHTML = `
    <header class="app-header">
      <h1>買い物リスト</h1>
      <span class="month num">${items.length - checkedCount}件</span>
    </header>
    ${shopError ? `<div class="card notice"><b>${esc(shopError)}</b>
      <p class="note" style="margin-bottom:0">家計簿の入力は通常どおり使えます。</p></div>` : ''}
    <div class="card">
      <form id="shop-form" class="shop-add" autocomplete="off">
        <input id="shop-name" type="text" maxlength="40" placeholder="買うものを追加(例: 牛乳)" enterkeyhint="done" />
        <button class="btn primary" type="submit">追加</button>
      </form>
      <div class="chips shop-cats">
        ${cats.map((c) => `
          <button type="button" class="chip chip-small ${ui.shoppingCat === c.id ? 'selected' : ''}" data-shopcat="${c.id}">
            <span class="chip-icon">${iconFor(c)}</span><span class="chip-name">${esc(c.name)}</span>
          </button>`).join('')}
      </div>
    </div>
    ${groups.length === 0 ? '<div class="empty">リストは空です。買うものを追加しましょう</div>' : ''}
    ${groups.map((g) => {
      const checked = g.items.filter((i) => i.checked);
      // 個人の買い物には家計の予算が無いので「残り」は出さない
      const remaining = g.category && isHouseholdCategory(g.category)
        ? remainingOf(g.category.id) : undefined;
      return `
        <div class="section-title shop-group-title">
          <span>${g.category ? `${iconFor(g.category)} ${esc(g.category.name)}` : 'その他'}</span>
          ${remaining === undefined ? '' : `<span class="num ${remaining < 0 ? 'neg' : ''}">残り ${yen(remaining)}</span>`}
        </div>
        <div class="card shop-card">
          ${g.items.map((i) => `
            <div class="shop-item ${i.checked ? 'done' : ''}">
              <button type="button" class="shop-check" data-toggle="${i.id}" aria-pressed="${i.checked}"
                aria-label="${esc(i.name)}を${i.checked ? '未購入に戻す' : '購入済みにする'}">
                <span class="box">${i.checked ? '✓' : ''}</span>
                <span class="shop-name">${esc(i.name)}</span>
              </button>
              ${i.by ? `<span class="shop-by">${esc(i.by)}</span>` : ''}
              <button type="button" class="shop-del" data-remove="${i.id}" aria-label="${esc(i.name)}を削除">✕</button>
            </div>`).join('')}
          ${checked.length && g.category && isHouseholdCategory(g.category) ? `
            <button type="button" class="btn ghost btn-small shop-record" data-record="${g.category.id}">
              ✓の${checked.length}品を${esc(g.category.name)}に記録する
            </button>` : ''}
        </div>`;
    }).join('')}
    ${checkedCount ? `
      <button type="button" class="btn danger-ghost" id="shop-clear">チェック済み${checkedCount}品をリストから消す</button>` : ''}
    ${navHtml('shopping')}`;

  const input = document.getElementById('shop-name');
  if (keep) {
    input.value = keep.value;
    if (keep.focused) {
      input.focus();
      input.setSelectionRange(keep.start ?? input.value.length, keep.end ?? input.value.length);
    }
  }

  document.getElementById('shop-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const name = input.value.trim();
    if (!name) { input.focus(); return; }
    if (!ui.shoppingCat) { toast('項目を選んでください'); return; }
    input.value = ''; // 連続して追加しやすいよう、先に空けてフォーカスを残す
    input.focus();
    try {
      await store.addShoppingItem({
        id: crypto.randomUUID(),
        name,
        categoryId: ui.shoppingCat,
        checked: false,
        by: memberName(),
        createdAt: Date.now(),
        checkedAt: null,
      });
    } catch {
      input.value = name; // 失敗したら打った内容を戻す
      toast('追加できませんでした。通信状況を確認してください');
    }
  });

  $app.querySelectorAll('[data-shopcat]').forEach((el) =>
    el.addEventListener('click', () => {
      ui.shoppingCat = el.dataset.shopcat;
      $app.querySelectorAll('[data-shopcat]').forEach((c) =>
        c.classList.toggle('selected', c.dataset.shopcat === ui.shoppingCat));
      input.focus();
    }));

  $app.querySelectorAll('[data-toggle]').forEach((el) =>
    el.addEventListener('click', async () => {
      const item = store.getShopping().find((x) => x.id === el.dataset.toggle);
      if (!item) return;
      try {
        await store.setShoppingChecked(item.id, !item.checked);
      } catch {
        toast('更新できませんでした');
      }
    }));

  $app.querySelectorAll('[data-remove]').forEach((el) =>
    el.addEventListener('click', async () => {
      try {
        await store.deleteShoppingItems([el.dataset.remove]);
      } catch {
        toast('削除できませんでした');
      }
    }));

  const clearBtn = document.getElementById('shop-clear');
  if (clearBtn) clearBtn.addEventListener('click', async () => {
    const ids = store.getShopping().filter((i) => i.checked).map((i) => i.id);
    if (!confirm(`チェック済みの${ids.length}品をリストから消しますか?`)) return;
    try {
      await store.deleteShoppingItems(ids);
      toast(`${ids.length}品を消しました`);
    } catch {
      toast('消せませんでした');
    }
  });

  // ✓を付けた品目を、その項目の支出として入力画面へ引き継ぐ
  $app.querySelectorAll('[data-record]').forEach((el) =>
    el.addEventListener('click', () => {
      const picked = store.getShopping()
        .filter((i) => i.checked && i.categoryId === el.dataset.record)
        .sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0));
      if (!picked.length) return;
      ui.addCat = el.dataset.record;
      ui.addMemo = shoppingMemo(picked);
      ui.shoppingIds = picked.map((i) => i.id);
      go('add');
    }));

  bindNav();
}

// ---------- 月次レポート ----------
function renderReport() {
  const month = ui.reportMonth ?? homeMonth();
  ui.reportMonth = month;
  const summary = computeMonthSummary(settings(), expenses(), month);
  const rows = summary.rows.filter((r) =>
    r.category.active && isHouseholdCategory(r.category) && isActiveInMonth(r));
  const sum = (f) => rows.reduce((s, r) => s + f(r), 0);
  const canPrev = month > settings().startMonth;
  const canNext = month < currentMonth();
  const cell = (v) => `<td class="num ${v < 0 ? 'negative' : ''}">${v.toLocaleString('ja-JP')}</td>`;

  $app.innerHTML = `
    <header class="app-header"><h1>月次レポート</h1><span class="month"><a href="#history">‹ 履歴へ</a></span></header>
    <div class="month-nav">
      <button id="m-prev" ${canPrev ? '' : 'disabled'}>‹</button>
      <b>${monthLabel(month)}</b>
      <button id="m-next" ${canNext ? '' : 'disabled'}>›</button>
    </div>
    <div class="table-wrap">
      <table class="report">
        <thead><tr>
          <th>項目</th><th>予算</th><th>繰越</th><th>支出</th><th>翌月へ</th>
        </tr></thead>
        <tbody>
          ${rows.map((r) => `
            <tr>
              <td>${esc(r.category.name)}</td>
              ${cell(r.budget)}${cell(r.carryIn)}${cell(r.spent)}${cell(r.remaining)}
            </tr>`).join('')}
        </tbody>
        <tfoot><tr>
          <td>合計</td>
          ${cell(sum((r) => r.budget))}${cell(sum((r) => r.carryIn))}${cell(sum((r) => r.spent))}${cell(sum((r) => r.remaining))}
        </tr></tfoot>
      </table>
    </div>
    <p class="note">単位: 円。「繰越」は前月からの持ち越し、「翌月へ」は翌月に持ち越す額です。マイナスは使いすぎ(翌月の使える額から差し引き)。固定費は毎月自動で全額消化として計算しています。</p>
    ${navHtml('history')}`;

  document.getElementById('m-prev').addEventListener('click', () => {
    ui.reportMonth = prevMonth(month); render();
  });
  document.getElementById('m-next').addEventListener('click', () => {
    ui.reportMonth = nextMonth(month); render();
  });
  bindNav();
}

// ---------- 設定 ----------
function renderSettings() {
  const month = homeMonth();
  // 個人の買い物は予算を持たないので、予算欄には出さない
  const cats = [...settings().categories]
    .filter(isHouseholdCategory)
    .sort((a, b) => a.sortOrder - b.sortOrder);
  $app.innerHTML = `
    <header class="app-header"><h1>設定</h1><span class="month">${monthLabel(month)}以降に適用</span></header>
    <div class="section-title">項目別の月予算</div>
    <div class="card">
      ${cats.map((c) => `
        <div class="setting-row">
          <span class="name">${esc(c.name)}<span class="type">${TYPE_LABELS[c.type]}</span></span>
          <input class="num" type="number" inputmode="numeric" min="0" step="500"
            data-budget="${c.id}" value="${effectiveBudget(c, month)}" />
        </div>`).join('')}
      <div class="sum-note" id="sum-note"></div>
      <label class="confirm-row">
        <input type="radio" name="budget-scope" value="forever" checked />
        <span>${monthLabel(month)}以降ずっと変更する</span>
      </label>
      <label class="confirm-row">
        <input type="radio" name="budget-scope" value="once" />
        <span>${monthLabel(month)}だけ変更する(来月は今の予算に自動で戻る)</span>
      </label>
      <button class="btn primary" id="save-budgets">予算を保存</button>
    </div>
    <div class="section-title">毎月の入金</div>
    <div class="card">
      <div class="field">
        <label>こころさんから預かる金額(月)</label>
        <input id="fund-input" class="num" type="number" inputmode="numeric" min="0" step="1000"
          value="${settings().monthlyFund ?? 0}" style="text-align:right" />
      </div>
      <div class="field">
        <label>りょうたが出す金額(月)</label>
        <input id="own-input" class="num" type="number" inputmode="numeric" min="0" step="1000"
          value="${ownFund()}" style="text-align:right" />
      </div>
      <div class="field">
        <label>臨時の入金(${monthLabel(month)}だけ・ボーナスなど)</label>
        <input id="extra-input" class="num" type="number" inputmode="numeric" min="0" step="1000"
          value="${extraFund(month)}" style="text-align:right" />
      </div>
      <button class="btn ghost" id="save-fund">入金額を保存</button>
      <p class="note" style="margin-bottom:0">メイン画面には表示されません。予算合計との比較の目安に使います。折半でなくても構いません。</p>
    </div>
    <div class="section-title">この端末の使用者</div>
    <div class="card">
      <div class="field">
        <label>名前(入力した支出の履歴に表示されます)</label>
        <input id="member-input2" type="text" maxlength="10" placeholder="例: りょうた" value="${esc(memberName())}" />
      </div>
      <button class="btn ghost" id="member-save2">名前を保存</button>
      <p class="note" style="margin-bottom:0">端末ごとの設定です。相手のスマホでは相手の名前を設定してください。</p>
    </div>
    <div class="section-title">PIN変更</div>
    <div class="card">
      <div class="field">
        <label>新しいPIN(4〜6桁)</label>
        <input id="new-pin" type="password" inputmode="numeric" maxlength="6" autocomplete="off" />
      </div>
      <button class="btn ghost" id="save-pin">PINを変更</button>
    </div>
    <div class="section-title">データ</div>
    <div class="card">
      <p class="note" style="margin-top:0">
        ${store.mode === 'cloud'
          ? 'この<b>共有URL</b>をパートナーに送ってください。二人が同じURLを開くことで家計簿が共有されます。<br>' +
            `<span style="word-break:break-all" id="share-url">${esc(store.shareUrl ? store.shareUrl() : '')}</span>`
          : '現在この端末のみに保存されています(ローカルモード)。二人のスマホで共有するにはFirebaseの設定が必要です(READMEの手順参照)。'}
      </p>
      ${store.mode === 'cloud' ? '<button class="btn ghost" id="copy-btn" style="margin-bottom:10px">共有URLをコピー</button>' : ''}
      <button class="btn ghost" id="export-btn" style="margin-bottom:10px">バックアップをダウンロード(JSON)</button>
      <input type="file" id="restore-file" accept="application/json,.json" style="display:none" />
      <button class="btn ghost" id="restore-btn">バックアップから復元</button>
      <p class="note" style="margin-bottom:0">復元すると現在の支出はすべて置き換わります(PINは今のまま変わりません)。</p>
    </div>
    ${navHtml('settings')}`;

  const inputs = [...$app.querySelectorAll('[data-budget]')];
  const note = document.getElementById('sum-note');
  const fundInputs = ['fund-input', 'own-input', 'extra-input'].map((id) => document.getElementById(id));
  const num = (el) => Math.floor(Number(el.value)) || 0;
  const updateSum = () => {
    const total = inputs.reduce((s, i) => s + num(i), 0);
    const income = fundInputs.reduce((s, i) => s + num(i), 0);
    const diff = income - total;
    // 入金と予算が食い違うのは異常ではない(余らせる月も、ボーナスを積立に回す月もある)。
    // 事実だけを出して、警告色は付けない
    note.innerHTML = `予算合計 <b class="num">${yen(total)}</b> / ${monthLabel(month)}の入金 ${yen(income)}`
      + (diff === 0 ? '<br>ぴったり同額です'
        : diff > 0 ? `<br>入金のほうが ${yen(diff)} 多い` : `<br>予算のほうが ${yen(-diff)} 多い`);
  };
  [...inputs, ...fundInputs].forEach((i) => i.addEventListener('input', updateSum));
  updateSum();

  document.getElementById('save-budgets').addEventListener('click', async () => {
    const scope = $app.querySelector('input[name="budget-scope"]:checked').value;
    const s = structuredClone(settings());
    for (const input of inputs) {
      const cat = s.categories.find((c) => c.id === input.dataset.budget);
      const val = Math.floor(Number(input.value));
      if (!Number.isFinite(val) || val < 0) { toast(`${cat.name}の金額が不正です`); return; }
      if (effectiveBudget(cat, month) !== val) {
        cat.budgets = scope === 'once'
          ? setBudgetForMonth(cat, month, val)
          : setBudgetFrom(cat, month, val);
      }
    }
    await store.saveSettings(s);
    toast(scope === 'once' ? `予算を保存しました(${monthLabel(month)}のみ)` : '予算を保存しました');
  });

  document.getElementById('save-fund').addEventListener('click', async () => {
    const val = Math.floor(Number(document.getElementById('fund-input').value));
    const own = Math.floor(Number(document.getElementById('own-input').value));
    const extra = Math.floor(Number(document.getElementById('extra-input').value));
    if ([val, own, extra].some((v) => !Number.isFinite(v) || v < 0)) {
      toast('入金額が不正です'); return;
    }
    const s = structuredClone(settings());
    s.monthlyFund = val;
    s.ownFund = own;
    s.extraFunds = { ...(s.extraFunds ?? {}) };
    if (extra > 0) s.extraFunds[month] = extra;
    else delete s.extraFunds[month];
    await store.saveSettings(s);
    toast('入金額を保存しました');
  });

  document.getElementById('save-pin').addEventListener('click', async () => {
    const pin = document.getElementById('new-pin').value.trim();
    if (!/^\d{4,6}$/.test(pin)) { toast('PINは4〜6桁の数字にしてください'); return; }
    const s = structuredClone(settings());
    s.pinHash = await sha256(pin);
    await store.saveSettings(s);
    localStorage.setItem(UNLOCK_KEY, s.pinHash);
    document.getElementById('new-pin').value = '';
    toast('PINを変更しました(相手の端末は再入力が必要です)');
  });

  document.getElementById('member-save2').addEventListener('click', () => {
    const name = document.getElementById('member-input2').value.trim();
    if (name) localStorage.setItem(MEMBER_KEY, name);
    else localStorage.removeItem(MEMBER_KEY);
    toast(name ? `「${name}」として記録します` : '名前を消しました');
  });

  const restoreFile = document.getElementById('restore-file');
  document.getElementById('restore-btn').addEventListener('click', () => restoreFile.click());
  restoreFile.addEventListener('change', async () => {
    const file = restoreFile.files[0];
    restoreFile.value = ''; // 同じファイルを選び直せるように
    if (!file) return;
    let parsed;
    try {
      parsed = JSON.parse(await file.text());
    } catch {
      toast('ファイルを読み取れませんでした');
      return;
    }
    const result = validateBackup(parsed);
    if (!result.ok) { toast(result.error); return; }
    const ok = confirm(
      `現在の支出${expenses().length}件を、バックアップの${result.data.expenses.length}件で置き換えます。\n`
      + '元に戻せません。実行しますか?');
    if (!ok) return;
    const next = structuredClone(result.data);
    next.settings.pinHash = settings().pinHash; // 復元でロックアウトしないよう今のPINを維持
    await store.replaceAll(next);
    toast(`復元しました(支出${next.expenses.length}件)`);
    go('home');
  });

  const copyBtn = document.getElementById('copy-btn');
  if (copyBtn) copyBtn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(store.shareUrl());
      toast('共有URLをコピーしました');
    } catch {
      toast('コピーできませんでした。URLを長押しで選択してください');
    }
  });

  document.getElementById('export-btn').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(store.getData(), null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `couple-budget-${todayStr()}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  });
  bindNav();
}

// ---------- 起動 ----------
async function main() {
  store = await createStore();
  await store.init();
  // 動作確認用: localhost でだけ、相方の操作(ストアの変更)をコンソールから再現できるようにする
  if (['localhost', '127.0.0.1'].includes(location.hostname)) {
    window.__coupleBudget = { store, render };
  }
  // 入力・選択・チェックのどれかを触ったら「入力途中」とみなす
  const markDirty = (ev) => {
    if (FORM_VIEWS.includes(route().view) && ev.target.matches('input, select, textarea')) {
      formDirty = true;
    }
  };
  $app.addEventListener('input', markDirty);
  $app.addEventListener('change', markDirty);

  window.addEventListener('hashchange', () => {
    formDirty = false;
    // 支出入力から離れたら、買い物リストからの引き継ぎは取り消す(次に普通に入力したとき残らないように)
    if (route().view !== 'add') {
      ui.addMemo = null;
      ui.shoppingIds = null;
    }
    render();
  });

  // 相方の操作などでストアが変わったとき。入力途中のフォームは作り直さず、バッジだけ更新する
  store.subscribe(() => {
    if (formDirty && FORM_VIEWS.includes(route().view)) {
      updateNavBadge();
      return;
    }
    render();
  });
  render();
}
main();
