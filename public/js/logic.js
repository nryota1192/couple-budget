// 繰越計算ロジック(純粋関数のみ・DOM/ストレージ非依存)
//
// 月は "YYYY-MM"、日付は "YYYY-MM-DD" の文字列で扱う(辞書順=時系列順)。
// 項目(category):
//   { id, name, type: 'fixed'|'utility'|'variable'|'savings'|'personal',
//     active: bool, sortOrder: number,
//     budgets: [{ from: "YYYY-MM", amount: number }]  // from昇順。fromの月以降に適用
//   }
// 支出(expense): { id, date: "YYYY-MM-DD", month?: "YYYY-MM", categoryId, amount, memo, createdAt }
//   month は「どの月の予算から出すか」(計上月)。省略時は date の月。
//   例: 9月に届いた8月分の電気代 → date="2026-09-10", month="2026-08"

export function monthOfDate(dateStr) {
  return dateStr.slice(0, 7);
}

// 家計として使った額。他の人の分を立て替えた分(advance)は
// あとで返ってくるお金なので、最初から予算に計上しない。
export function householdAmount(e) {
  return e.amount - (e.advance ?? 0);
}

// 家計のお財布から出る項目かどうか。
// 'personal'(こころ/りょうたが自分のお金で買うもの)は家計の予算ではないので、
// 予算・支出・残りのどの合計にも入れない。買い物リストに並べるためだけの項目。
export function isHouseholdCategory(category) {
  return category.type !== 'personal';
}

// バックアップJSONの検証。壊れたファイルで家計簿を上書きしないための門番。
// 戻り値: { ok: true, data } | { ok: false, error }
export function validateBackup(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    return { ok: false, error: 'バックアップファイルの形式ではありません' };
  }
  const { settings, expenses } = obj;
  if (!settings || typeof settings !== 'object') {
    return { ok: false, error: '設定情報が見つかりません' };
  }
  if (!/^\d{4}-\d{2}$/.test(settings.startMonth ?? '')) {
    return { ok: false, error: '開始月が見つかりません' };
  }
  if (!Array.isArray(settings.categories) || settings.categories.length === 0) {
    return { ok: false, error: '項目の情報が見つかりません' };
  }
  for (const c of settings.categories) {
    if (!c?.id || !c?.name || !Array.isArray(c.budgets) || c.budgets.length === 0) {
      return { ok: false, error: '項目の形式が壊れています' };
    }
  }
  if (!Array.isArray(expenses)) {
    return { ok: false, error: '支出の情報が見つかりません' };
  }
  const ids = new Set(settings.categories.map((c) => c.id));
  for (const e of expenses) {
    if (!e?.id || !/^\d{4}-\d{2}-\d{2}$/.test(e.date ?? '') || !Number.isFinite(e.amount)) {
      return { ok: false, error: '支出データの形式が壊れています' };
    }
    if (!ids.has(e.categoryId)) {
      return { ok: false, error: `支出の項目「${e.categoryId}」がバックアップ内に見つかりません` };
    }
  }
  return { ok: true, data: { settings, expenses } };
}

// その支出がどの月の予算に計上されるか
export function expenseMonth(expense) {
  return expense.month ?? monthOfDate(expense.date);
}

export function nextMonth(month) {
  const [y, m] = month.split('-').map(Number);
  const ny = m === 12 ? y + 1 : y;
  const nm = m === 12 ? 1 : m + 1;
  return `${ny}-${String(nm).padStart(2, '0')}`;
}

export function prevMonth(month) {
  const [y, m] = month.split('-').map(Number);
  const py = m === 1 ? y - 1 : y;
  const pm = m === 1 ? 12 : m - 1;
  return `${py}-${String(pm).padStart(2, '0')}`;
}

// start〜end(両端含む)の月リスト
export function monthRange(start, end) {
  const months = [];
  for (let m = start; m <= end; m = nextMonth(m)) {
    months.push(m);
    if (months.length > 1200) break; // 暴走ガード(100年)
  }
  return months;
}

// その月に適用される予算額(budgetsはfrom昇順前提)
export function effectiveBudget(category, month) {
  // 最初のエントリより前の月は、その項目がまだ存在しない = 予算0。
  // (途中の月から項目を追加したとき、過去月に予算が付いてしまうのを防ぐ)
  let amount = 0;
  for (const b of category.budgets) {
    if (b.from <= month) amount = b.amount;
    else break;
  }
  return amount;
}

// その月にこの項目を表示すべきか(予算も支出も繰越も無い月は、まだ存在しない項目)
export function isActiveInMonth(row) {
  return row.budget !== 0 || row.spent !== 0 || row.carryIn !== 0;
}

// 予算変更: month以降の予算をamountにする(過去月は保持)
export function setBudgetFrom(category, month, amount) {
  const budgets = category.budgets
    .filter((b) => b.from !== month)
    .filter((b) => b.from < month || b.amount !== undefined); // 将来分も一旦残す
  budgets.push({ from: month, amount });
  budgets.sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0));
  // monthより後の変更予定は上書きの意図とみなして削除
  return budgets.filter((b) => b.from <= month);
}

// 指定月だけ予算を変更する(翌月からは、これまでの予算に自動で戻る)。
// 例: 共通費10,000円を8月だけ20,000円に → [{8月:20,000}, {9月:10,000}]
export function setBudgetForMonth(category, month, amount) {
  const restore = effectiveBudget(category, nextMonth(month)); // 変更前に「戻し先」を確定させる
  const budgets = setBudgetFrom(category, month, amount);
  budgets.push({ from: nextMonth(month), amount: restore });
  return budgets;
}

// 指定月のサマリを計算する。
// 戻り値: { month, rows, totals }
//   rows: [{ category, budget, carryIn, available, spent, remaining, entryCount }]
//     available = budget + carryIn / remaining = available - spent(翌月への繰越)
//   totals: {
//     budget: 全項目の当月予算合計,
//     spent: 当月支出合計(固定費の自動計上を含む),
//     spendableRemaining: 光熱費+変動費の残り合計,
//     savingsBalance: 積立項目の累計残高,
//   }
export function computeMonthSummary(settings, expenses, month) {
  const start = settings.startMonth;
  const target = month < start ? start : month;
  const months = monthRange(start, target);

  // 月×項目ごとの支出合計・件数を事前集計
  const spentMap = new Map();
  const countMap = new Map();
  for (const e of expenses) {
    const key = `${expenseMonth(e)}|${e.categoryId}`;
    spentMap.set(key, (spentMap.get(key) ?? 0) + householdAmount(e));
    countMap.set(key, (countMap.get(key) ?? 0) + 1);
  }

  const categories = [...settings.categories].sort((a, b) => a.sortOrder - b.sortOrder);
  const rows = [];
  for (const cat of categories) {
    let carry = 0;
    let row = null;
    for (const m of months) {
      const budget = effectiveBudget(cat, m);
      const spent = cat.type === 'fixed'
        ? budget
        : (spentMap.get(`${m}|${cat.id}`) ?? 0);
      const available = budget + carry;
      const remaining = available - spent;
      if (m === target) {
        row = {
          category: cat,
          budget,
          carryIn: carry,
          available,
          spent,
          remaining,
          entryCount: countMap.get(`${m}|${cat.id}`) ?? 0,
        };
      }
      carry = remaining;
    }
    rows.push(row);
  }

  const active = rows.filter((r) => r.category.active && isHouseholdCategory(r.category));
  const totals = {
    budget: active.reduce((s, r) => s + r.budget, 0),
    spent: active.reduce((s, r) => s + r.spent, 0),
    spendableRemaining: active
      .filter((r) => r.category.type === 'utility' || r.category.type === 'variable')
      .reduce((s, r) => s + r.remaining, 0),
    savingsBalance: active
      .filter((r) => r.category.type === 'savings')
      .reduce((s, r) => s + r.remaining, 0),
  };

  return { month: target, rows, totals };
}

// 請求が未入力のまま忘れられている月を探す。
// 水道のように2ヶ月に1回しか請求が来ない項目は、カレンダー上かならず空の月ができる。
// その空月を入力漏れと誤解しないよう、前後の月に請求が入っていれば催促しない
// (翌月がまだ当月なら、請求が届いていないだけなので同じく催促しない)。
// counts: Map<計上月, その項目の件数>
export function missingBillMonths(category, counts, startMonth, homeMonth) {
  const out = [];
  if (!category.active || category.type !== 'utility') return out;
  const every = category.billingEveryMonths ?? 1;
  const n = (m) => counts.get(m) ?? 0;
  for (let m = startMonth; m < homeMonth; m = nextMonth(m)) {
    if (n(m) > 0) continue;
    if (every > 1) {
      if (n(prevMonth(m)) > 0) continue;
      const nx = nextMonth(m);
      if (nx >= homeMonth || n(nx) > 0) continue;
    }
    out.push(m);
  }
  return out;
}

// ---------- 買い物リスト ----------
// 品目: { id, name, categoryId, checked, by, createdAt, checkedAt }

// 買い物リストで選べる項目。家賃・保険(固定費)や光熱費は店で買うものではないので除く。
// 個人の買い物(personal)は家計の予算には入らないが、一緒に買い出しへ行くので並べる
const SHOPPABLE_TYPES = new Set(['variable', 'savings', 'personal']);
export function shoppingCategories(categories) {
  return [...categories]
    .filter((c) => c.active && SHOPPABLE_TYPES.has(c.type))
    .sort((a, b) => a.sortOrder - b.sortOrder);
}

// 項目ごとにまとめ、各項目内は「未チェックが上・チェック済みが下」、それぞれ追加した順。
// 項目が無効化・削除された品目は最後の「その他」(category=null)に集める
export function groupShoppingItems(items, categories) {
  const cats = shoppingCategories(categories);
  const byId = new Map(cats.map((c) => [c.id, { category: c, items: [] }]));
  const other = { category: null, items: [] };
  for (const item of items) {
    (byId.get(item.categoryId) ?? other).items.push(item);
  }
  const order = (a, b) => (a.checked === b.checked
    ? (a.createdAt ?? 0) - (b.createdAt ?? 0)
    : a.checked ? 1 : -1);
  const groups = [...byId.values(), other]
    .filter((g) => g.items.length > 0)
    .map((g) => ({ ...g, items: [...g.items].sort(order) }));
  return groups;
}

// 買った品目を支出のメモにまとめる。メモ欄の上限(60文字)に収める
export function shoppingMemo(items, max = 60) {
  const text = items.map((i) => String(i.name ?? '').trim()).filter(Boolean).join('、');
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}
