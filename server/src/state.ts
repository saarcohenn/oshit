import { db } from './db.js'

/**
 * הלקוח עובד מול אובייקט מצב אחד לכל משק בית — אותו מבנה שהיה קודם ב-localStorage.
 * כאן הוא נקרא מהטבלאות ונכתב אליהן בעסקה אחת, כדי שהמעבר לשרת לא ידרוש
 * שכתוב של הלוגיקה בצד הלקוח.
 */
export interface HouseholdSettings {
  /** היום בחודש שבו נפתח מחזור חדש. 1 = חודש קלנדרי רגיל */
  cycleStartDay: number
}

export interface HouseholdState {
  settings: HouseholdSettings
  categories: unknown[]
  transactions: unknown[]
  budgets: unknown[]
  merchantRules: unknown[]
  importedFiles: string[]
  annotations: Record<string, unknown>
  incomes: unknown[]
  goals: unknown[]
  plannedChanges: unknown[]
  /** תנועות עובר ושב — ישות נפרדת מעסקאות הכרטיס */
  accountMovements: unknown[]
  /** מה שהמשתמש סיפר על הכסף שלו, ומה שהוא החליט */
  contextNotes: unknown[]
}

type Row = Record<string, any>

const nullIfEmpty = (v: unknown) => (v === '' || v === undefined ? null : v)
const bool = (v: unknown) => (v ? 1 : 0)

export function readVersion(householdId: string): number {
  const row = db.prepare('SELECT version FROM households WHERE id = ?').get(householdId) as
    | { version: number }
    | undefined
  return row?.version ?? 0
}

/**
 * ההופעות נשמרות כ-JSON בעמודה אחת. שורות שנכתבו לפני שהעמודה נוספה
 * מחזירות null, ואז המקור היחיד שידוע עליהן הוא שם הקובץ שממנו יובאו.
 */
function parseSightings(raw: unknown, source: unknown): unknown[] {
  if (typeof raw === 'string' && raw) {
    try {
      const parsed = JSON.parse(raw)
      if (Array.isArray(parsed)) return parsed
    } catch {
      // JSON פגום — עדיף ליפול למקור הישן מאשר להפיל את הקריאה כולה
    }
  }
  return source ? [{ file: String(source), format: 'unknown', importedAt: '' }] : []
}

export function readState(householdId: string): HouseholdState {
  const q = (sql: string) => db.prepare(sql).all(householdId) as Row[]

  const categories = q(
    `SELECT id, name, emoji, color, necessity, sort_order AS sortOrder, keywords,
            is_fallback AS isFallback
     FROM categories WHERE household_id = ? ORDER BY sort_order ASC`,
  ).map((c) => ({
    id: c.id,
    name: c.name,
    emoji: c.emoji,
    color: c.color,
    necessity: c.necessity,
    sortOrder: c.sortOrder,
    keywords: c.keywords ? String(c.keywords).split(',').filter(Boolean) : [],
    isFallback: !!c.isFallback,
  }))

  const transactions = q(
    `SELECT id, card, merchant, merchant_key AS merchantKey, date, charge_date AS chargeDate,
            amount, original_amount AS originalAmount, currency, kind,
            installment_current AS ic, installment_total AS it,
            category, necessity, source, sightings, manual, paid_via AS paidVia,
            one_off AS oneOff, person
     FROM transactions WHERE household_id = ?`,
  ).map((t) => ({
    id: t.id,
    card: t.card,
    merchant: t.merchant,
    merchantKey: t.merchantKey,
    date: t.date,
    chargeDate: t.chargeDate,
    amount: t.amount,
    originalAmount: t.originalAmount,
    currency: t.currency,
    kind: t.kind,
    installment: t.it ? { current: t.ic, total: t.it } : null,
    category: t.category,
    necessity: t.necessity,
    source: t.source,
    // עמודה שנוספה בדיעבד: שורות ישנות עדיין ריקות, ולכן נופלים למקור היחיד
    // שהיה ידוע עליהן. JSON פגום לא יפיל את הקריאה של כל משק הבית
    sightings: parseSightings(t.sightings, t.source),
    ...(t.manual ? { manual: true } : {}),
    ...(t.paidVia ? { paidVia: t.paidVia } : {}),
    ...(t.oneOff ? { oneOff: true } : {}),
    ...(t.person ? { person: t.person } : {}),
  }))

  const accountMovements = q(
    `SELECT id, date, value_date AS valueDate, description, amount, balance, reference,
            channel, kind, pending, one_off AS oneOff, person,
            imported_at AS importedAt, source_file AS sourceFile
     FROM account_movements WHERE household_id = ? ORDER BY date DESC`,
  ).map((m) => ({
    id: m.id,
    date: m.date,
    valueDate: m.valueDate || m.date,
    description: m.description,
    amount: m.amount,
    // יתרה ריקה היא מצב אמיתי בשורה האחרונה של המקטע העתידי
    balance: m.balance ?? null,
    reference: m.reference,
    channel: m.channel,
    kind: m.kind,
    pending: !!m.pending,
    oneOff: !!m.oneOff,
    importedAt: m.importedAt,
    sourceFile: m.sourceFile,
    ...(m.person ? { person: m.person } : {}),
  }))

  const annotations: Record<string, unknown> = {}
  for (const a of q(
    `SELECT transaction_id AS id, reference, note, goal_id AS goalId
     FROM annotations WHERE household_id = ?`,
  )) {
    annotations[a.id] = {
      ...(a.reference ? { reference: a.reference } : {}),
      ...(a.note ? { note: a.note } : {}),
      ...(a.goalId ? { goalId: a.goalId } : {}),
    }
  }

  const settingRows = q(`SELECT key, value FROM settings WHERE household_id = ?`)
  const settingMap = Object.fromEntries(settingRows.map((r) => [r.key, r.value]))

  return {
    settings: {
      cycleStartDay: Number(settingMap.cycleStartDay ?? 1) || 1,
    },
    categories,
    transactions,
    accountMovements,
    annotations,
    /*
     * רק תקציבים של קטגוריות שקיימות. לתקציב של קטגוריה שנמחקה אין שורה
     * בשום מסך, ולכן הוא לא יוצא מכאן — לא ללקוח, לא לייצוא ולא לסוכנים.
     * שורה כזו שכבר שמורה נמחקת בשמירה הבאה (ראו writeState).
     */
    budgets: q(
      `SELECT b.category, b.limit_amount AS "limit" FROM budgets b
       WHERE b.household_id = ?
         AND EXISTS (SELECT 1 FROM categories c WHERE c.household_id = b.household_id AND c.id = b.category)`,
    ),
    merchantRules: q(
      `SELECT merchant_key AS merchantKey, category, necessity, alias, frequency, store
       FROM merchant_rules WHERE household_id = ?`,
    ).map((r) => ({
      merchantKey: r.merchantKey,
      ...(r.category ? { category: r.category } : {}),
      ...(r.necessity ? { necessity: r.necessity } : {}),
      ...(r.alias ? { alias: r.alias } : {}),
      ...(r.frequency ? { frequency: r.frequency } : {}),
      ...(r.store ? { store: r.store } : {}),
    })),
    importedFiles: q(
      `SELECT file_name AS name FROM imported_files WHERE household_id = ? ORDER BY imported_at ASC`,
    ).map((f) => f.name),
    /*
     * בסדר השמירה (rowid): ‏writeState מכניס את השורות לפי הסדר של הלקוח.
     * בלי ORDER BY הן חזרו לפי המפתח הראשי, כלומר לפי המזהה האקראי, והכנסה
     * חדשה שנוספה בראש הרשימה קפצה למקום אחר בטעינה הבאה.
     */
    incomes: q(
      `SELECT id, name, amount, kind, month, from_month AS fromMonth, to_month AS toMonth, owner,
              bank_key AS bankKey
       FROM incomes WHERE household_id = ? ORDER BY rowid`,
    ).map((i) => ({
      id: i.id,
      name: i.name,
      amount: i.amount,
      kind: i.kind,
      ...(i.month ? { month: i.month } : {}),
      ...(i.fromMonth ? { fromMonth: i.fromMonth } : {}),
      ...(i.toMonth ? { toMonth: i.toMonth } : {}),
      ...(i.owner ? { owner: i.owner } : {}),
      ...(i.bankKey ? { bankKey: i.bankKey } : {}),
    })),
    goals: q(
      `SELECT id, name, emoji, target_amount AS targetAmount, paid_manual AS paidManual,
              linked_category AS linkedCategory, target_month AS targetMonth,
              target_date AS targetDate, note, done
       FROM goals WHERE household_id = ?`,
    ).map((g) => ({
      id: g.id,
      name: g.name,
      emoji: g.emoji,
      targetAmount: g.targetAmount,
      paidManual: g.paidManual,
      ...(g.linkedCategory ? { linkedCategory: g.linkedCategory } : {}),
      ...(g.targetMonth ? { targetMonth: g.targetMonth } : {}),
      ...(g.targetDate ? { targetDate: g.targetDate } : {}),
      ...(g.note ? { note: g.note } : {}),
      ...(g.done ? { done: true } : {}),
    })),
    plannedChanges: q(
      `SELECT id, name, current_monthly AS currentMonthly, future_monthly AS futureMonthly,
              from_month AS fromMonth, note
       FROM planned_changes WHERE household_id = ?`,
    ).map((c) => ({
      id: c.id,
      name: c.name,
      currentMonthly: c.currentMonthly,
      futureMonthly: c.futureMonthly,
      fromMonth: c.fromMonth,
      ...(c.note ? { note: c.note } : {}),
    })),
    contextNotes: q(
      `SELECT id, text, effect, from_month AS fromMonth, to_month AS toMonth, amount, category,
              merchant_key AS merchantKey, ref, source, created_at AS createdAt
       FROM context_notes WHERE household_id = ? ORDER BY rowid`,
    ).map((n) => ({
      id: n.id,
      text: n.text,
      effect: n.effect,
      source: n.source,
      createdAt: n.createdAt,
      ...(n.fromMonth ? { fromMonth: n.fromMonth } : {}),
      ...(n.toMonth ? { toMonth: n.toMonth } : {}),
      ...(n.amount != null ? { amount: n.amount } : {}),
      ...(n.category ? { category: n.category } : {}),
      ...(n.merchantKey ? { merchantKey: n.merchantKey } : {}),
      ...(n.ref ? { ref: n.ref } : {}),
    })),
  }
}

/**
 * כותב את מצב משק הבית במלואו.
 * ההחלפה מלאה ובתוך עסקה אחת: או שהכול נשמר או ששום דבר לא משתנה.
 *
 * expectedVersion הוא בקרת המקביליות: הלקוח שולח את הגרסה שעליה הוא נשען,
 * והכתיבה נדחית אם בינתיים מכשיר אחר שינה משהו. בלי זה, לשונית פתוחה
 * במכשיר אחד הייתה דורסת בשקט את מה שנעשה במכשיר השני — בדיוק
 * מה שהופך שיתוף בין מחשב לטלפון לבלתי אפשרי.
 */
export class VersionConflict extends Error {
  constructor(public current: number) {
    super('version conflict')
  }
}

export const writeState = db.transaction((
  householdId: string,
  state: Partial<HouseholdState>,
  expectedVersion?: number,
) => {
  const current = readVersion(householdId)
  if (expectedVersion !== undefined && expectedVersion !== current) {
    throw new VersionConflict(current)
  }
  const del = (table: string) =>
    db.prepare(`DELETE FROM ${table} WHERE household_id = ?`).run(householdId)

  if (state.settings) {
    del('settings')
    const ins = db.prepare(
      'INSERT INTO settings (household_id, key, value) VALUES (?, ?, ?)',
    )
    for (const [key, value] of Object.entries(state.settings as unknown as Record<string, unknown>)) {
      ins.run(householdId, key, String(value))
    }
  }

  if (state.categories) {
    del('categories')
    const ins = db.prepare(`
      INSERT INTO categories (id, household_id, name, emoji, color, necessity, sort_order, keywords, is_fallback)
      VALUES (@id, @householdId, @name, @emoji, @color, @necessity, @sortOrder, @keywords, @isFallback)`)
    ;(state.categories as Row[]).forEach((c, i) =>
      ins.run({
        id: c.id,
        householdId,
        name: c.name ?? c.id,
        emoji: c.emoji ?? '❓',
        color: c.color ?? '#9aa0a6',
        necessity: c.necessity ?? 'semi',
        sortOrder: c.sortOrder ?? i,
        keywords: Array.isArray(c.keywords) ? c.keywords.join(',') : (c.keywords ?? ''),
        isFallback: bool(c.isFallback),
      }),
    )
  }

  if (state.transactions) {
    del('transactions')
    const ins = db.prepare(`
      INSERT INTO transactions (id, household_id, card, merchant, merchant_key, date, charge_date,
        amount, original_amount, currency, kind, installment_current, installment_total,
        category, necessity, source, sightings, manual, paid_via, one_off, person)
      VALUES (@id, @householdId, @card, @merchant, @merchantKey, @date, @chargeDate,
        @amount, @originalAmount, @currency, @kind, @ic, @it,
        @category, @necessity, @source, @sightings, @manual, @paidVia, @oneOff, @person)`)
    for (const t of state.transactions as Row[]) {
      ins.run({
        id: t.id,
        householdId,
        card: t.card ?? '',
        merchant: t.merchant,
        merchantKey: t.merchantKey,
        date: t.date,
        chargeDate: t.chargeDate ?? t.date,
        amount: t.amount,
        originalAmount: t.originalAmount ?? t.amount,
        currency: t.currency ?? 'ILS',
        kind: t.kind ?? '',
        ic: t.installment?.current ?? null,
        it: t.installment?.total ?? null,
        category: t.category ?? 'other',
        necessity: t.necessity ?? 'semi',
        source: t.source ?? '',
        sightings: t.sightings ? JSON.stringify(t.sightings) : null,
        manual: bool(t.manual),
        paidVia: nullIfEmpty(t.paidVia),
        oneOff: bool(t.oneOff),
        person: nullIfEmpty(t.person),
      })
    }
  }

  if (state.accountMovements) {
    del('account_movements')
    const ins = db.prepare(`
      INSERT INTO account_movements (id, household_id, date, value_date, description, amount,
        balance, reference, channel, kind, pending, one_off, person, imported_at, source_file)
      VALUES (@id, @householdId, @date, @valueDate, @description, @amount,
        @balance, @reference, @channel, @kind, @pending, @oneOff, @person, @importedAt, @sourceFile)`)
    for (const m of state.accountMovements as Row[]) {
      ins.run({
        id: m.id,
        householdId,
        date: m.date,
        valueDate: m.valueDate ?? m.date,
        description: m.description ?? '',
        amount: m.amount ?? 0,
        balance: m.balance ?? null,
        reference: m.reference ?? '',
        channel: m.channel ?? '',
        kind: m.kind ?? 'expense',
        pending: bool(m.pending),
        oneOff: bool(m.oneOff),
        person: nullIfEmpty(m.person),
        importedAt: m.importedAt ?? '',
        sourceFile: m.sourceFile ?? '',
      })
    }
  }

  if (state.annotations) {
    del('annotations')
    const ins = db.prepare(`
      INSERT INTO annotations (household_id, transaction_id, reference, note, goal_id)
      VALUES (?, ?, ?, ?, ?)`)
    for (const [txId, raw] of Object.entries(state.annotations)) {
      const a = raw as Row
      if (!a) continue
      ins.run(householdId, txId, nullIfEmpty(a.reference), nullIfEmpty(a.note), nullIfEmpty(a.goalId))
    }
  }

  if (state.budgets) {
    del('budgets')
    const ins = db.prepare(
      'INSERT INTO budgets (household_id, category, limit_amount) VALUES (?, ?, ?)',
    )
    for (const b of state.budgets as Row[]) ins.run(householdId, b.category, b.limit)
  }

  /*
   * תקציב קיים רק לצד הקטגוריה שלו. לקוח שעוד רץ בגרסה ישנה, או גיבוי, יכולים
   * לשלוח תקציב של קטגוריה שנמחקה — והוא נמחק כאן במקום להישאר בטבלה. זה לא
   * רק סדר: קטגוריית ברירת מחדל שנמחקה חוזרת באותו מזהה בהחלפת סוג
   * (changeKind), והייתה חוזרת יחד עם התקציב הישן שלה.
   */
  if (state.categories || state.budgets) {
    db.prepare(
      `DELETE FROM budgets WHERE household_id = ?
         AND category NOT IN (SELECT id FROM categories WHERE household_id = ?)`,
    ).run(householdId, householdId)
  }

  if (state.merchantRules) {
    del('merchant_rules')
    const ins = db.prepare(`
      INSERT INTO merchant_rules (household_id, merchant_key, category, necessity, alias, frequency, store)
      VALUES (?, ?, ?, ?, ?, ?, ?)`)
    for (const r of state.merchantRules as Row[])
      ins.run(
        householdId,
        r.merchantKey,
        nullIfEmpty(r.category),
        nullIfEmpty(r.necessity),
        nullIfEmpty(r.alias),
        nullIfEmpty(r.frequency),
        nullIfEmpty(r.store),
      )
  }

  if (state.importedFiles) {
    del('imported_files')
    const ins = db.prepare(
      'INSERT OR IGNORE INTO imported_files (household_id, file_name) VALUES (?, ?)',
    )
    for (const f of state.importedFiles) ins.run(householdId, f)
  }

  if (state.incomes) {
    del('incomes')
    const ins = db.prepare(`
      INSERT INTO incomes (id, household_id, name, amount, kind, month, from_month, to_month, owner, bank_key)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    for (const i of state.incomes as Row[])
      ins.run(
        i.id,
        householdId,
        // name הוא NOT NULL: שורה שהגיעה בלי מקור לא מפילה את שמירת כל משק הבית
        i.name ?? '',
        i.amount ?? 0,
        i.kind ?? 'recurring',
        nullIfEmpty(i.month),
        nullIfEmpty(i.fromMonth),
        nullIfEmpty(i.toMonth),
        nullIfEmpty(i.owner),
        nullIfEmpty(i.bankKey),
      )
  }

  if (state.goals) {
    del('goals')
    const ins = db.prepare(`
      INSERT INTO goals (id, household_id, name, emoji, target_amount, paid_manual,
        linked_category, target_month, target_date, note, done)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    for (const g of state.goals as Row[])
      ins.run(
        g.id, householdId, g.name, g.emoji ?? '🎁', g.targetAmount ?? 0, g.paidManual ?? 0,
        nullIfEmpty(g.linkedCategory), nullIfEmpty(g.targetMonth), nullIfEmpty(g.targetDate),
        nullIfEmpty(g.note), bool(g.done),
      )
  }

  if (state.plannedChanges) {
    del('planned_changes')
    const ins = db.prepare(`
      INSERT INTO planned_changes (id, household_id, name, current_monthly, future_monthly, from_month, note)
      VALUES (?, ?, ?, ?, ?, ?, ?)`)
    for (const c of state.plannedChanges as Row[])
      ins.run(c.id, householdId, c.name, c.currentMonthly ?? 0, c.futureMonthly ?? 0, c.fromMonth, nullIfEmpty(c.note))
  }

  // לקוח מגרסה קודמת לא מכיר את השדה ולא שולח אותו — ואז מה ששמור נשאר
  if (state.contextNotes) {
    del('context_notes')
    const ins = db.prepare(`
      INSERT INTO context_notes (id, household_id, text, effect, from_month, to_month, amount,
        category, merchant_key, ref, source, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    for (const n of state.contextNotes as Row[])
      ins.run(
        n.id,
        householdId,
        n.text ?? '',
        n.effect ?? 'info',
        nullIfEmpty(n.fromMonth),
        nullIfEmpty(n.toMonth),
        n.amount ?? null,
        nullIfEmpty(n.category),
        nullIfEmpty(n.merchantKey),
        nullIfEmpty(n.ref),
        n.source ?? 'manual',
        n.createdAt ?? '',
      )
  }

  db.prepare('UPDATE households SET version = version + 1 WHERE id = ?').run(householdId)
  return current + 1
})
