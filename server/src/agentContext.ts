/**
 * ההקשר שסוכן ההוצאות מקבל — סיכומים בלבד.
 *
 * סער החליט שמנתוני ההוצאות יוצאים ל-Anthropic סכומים לפי קטגוריה וחודש,
 * ופריטים חריגים בלבד. כל מה שיוצא מכאן מגיע למודל, ולכן הפונקציה הזו היא
 * הגבול עצמו: אין כאן מזהי עסקאות, אין מחרוזות כרטיס מלאות, ושם של בית עסק
 * מופיע רק אם הפריט סומן כחריג. יש לזה בדיקה שמוודאת בדיוק את זה.
 *
 * ההקשר (contextNotes) הוא מה שהמשתמש כתב במילים שלו כדי שהסוכנים יבינו, ולכן
 * הטקסט שלו יוצא כמו שהוא. מה שהאפליקציה הוסיפה לידו — מפתח של בית עסק, תיאור
 * של תנועה בעו"ש — לא יוצא. יעדים, הכנסות ושינויים מתוכננים יוצאים רק אם הבעלים
 * הדליק את השיתוף שלהם (buildPlanContext).
 *
 * הכול כאן טהור — בלי מסד — כדי שאפשר יהיה לבדוק את הגבול על נתונים מומצאים.
 *
 * החישובים משכפלים את הלקוח בכוונה, כדי שהסוכן ידווח את אותם מספרים שהמסך
 * מציג: חודש לפי cycleMonth (client/src/lib/cycle.ts), עסקה אחרי כללי בית
 * העסק (payee.ts), וסיווג תנועות עו"ש לפי countsAsExpense (client/src/types.ts).
 * שינוי שם מחייב שינוי גם כאן.
 */

import { applyPayees, groupPayees } from './payee.js'

interface Tx {
  id: string
  card: string
  merchant: string
  merchantKey: string
  date: string
  chargeDate: string
  amount: number
  category: string
  manual?: boolean
  oneOff?: boolean
}

interface Movement {
  date: string
  description: string
  amount: number
  kind: string
  pending: boolean
  oneOff?: boolean
}

interface Rule {
  merchantKey: string
  category?: string
  alias?: string
  store?: string
}

interface Note {
  text: string
  effect: 'info' | 'one_time' | 'dismiss' | 'not_income'
  fromMonth?: string
  toMonth?: string
  amount?: number
  category?: string
  merchantKey?: string
  ref?: string
  createdAt?: string
}

interface Goal {
  id: string
  name: string
  targetAmount: number
  paidManual: number
  linkedCategory?: string
  targetMonth?: string
  targetDate?: string
  done?: boolean
}

export interface ContextState {
  settings: { cycleStartDay: number }
  categories: unknown[]
  transactions: unknown[]
  budgets: unknown[]
  merchantRules: unknown[]
  accountMovements: unknown[]
  contextNotes?: unknown[]
  incomes?: unknown[]
  goals?: unknown[]
  plannedChanges?: unknown[]
  annotations?: Record<string, unknown>
}

/** כמה חודשים אחורה. מספיק לראות מגמה, לא מספיק לשחזר את ההיסטוריה */
const WINDOW_MONTHS = 6
/** תקרת הפריטים החריגים. זה הערוץ היחיד שבו שם בית עסק יוצא — ולכן הוא חסום */
const MAX_FLAGGED = 15
/** חיוב בודד שגדול מפי-כמה מהחציון של הקטגוריה שלו */
const LARGE_FACTOR = 3
const LARGE_MIN_ILS = 1000
/** בית עסק חדש נחשב חריג רק מעל הסכום הזה — אחרת כל קפה חדש היה מסומן */
const NEW_MERCHANT_MIN_ILS = 300
/** מרווח הימים בין תאריך החיוב בקובץ הכרטיס לבין תאריך החיוב בעו"ש */
const SETTLEMENT_WINDOW_DAYS = 5
const ROUND_TOLERANCE_ILS = 1
/** כמה הערות הקשר יוצאות, ובאיזה אורך. החדשות קודם */
const MAX_NOTES = 40
const MAX_NOTE_TEXT = 500

const NEUTRAL_KINDS = ['card_settlement', 'transfer', 'investment']

const round = (n: number) => Math.round(n * 100) / 100

/** כמו cycleMonth בלקוח, אבל עם יום ההתחלה כפרמטר ולא כמצב מודול */
export function cycleMonth(isoDate: string, cycleStartDay: number): string {
  const [y, m, d] = isoDate.split('-').map(Number)
  if (!y || !m) return isoDate.slice(0, 7)
  if (cycleStartDay <= 1 || (d ?? 1) >= cycleStartDay) return `${y}-${String(m).padStart(2, '0')}`
  const prev = m === 1 ? { y: y - 1, m: 12 } : { y, m: m - 1 }
  return `${prev.y}-${String(prev.m).padStart(2, '0')}`
}

/** ארבע הספרות האחרונות — כמו cardLast4 ב-client/src/lib/identity.ts */
export function cardLast4(card: string): string {
  const digits = String(card ?? '').replace(/\D/g, '')
  return digits.length >= 4 ? digits.slice(-4) : ''
}

function countsAsExpense(m: Movement): boolean {
  return !m.pending && m.amount < 0 && !NEUTRAL_KINDS.includes(m.kind)
}

const MONTH_NAMES = new Set([
  'ינואר', 'פברואר', 'מרץ', 'מרס', 'אפריל', 'מאי', 'יוני', 'יולי', 'אוגוסט', 'ספטמבר', 'אוקטובר', 'נובמבר', 'דצמבר',
])

/** המפתח של מקור הכנסה — כמו incomeKey ב-client/src/lib/income.ts */
export function incomeKey(description: string): string {
  const words = description
    .toLowerCase()
    .replace(/[^\p{L}\s]+/gu, ' ')
    .split(/\s+/)
    .filter((w) => w && !MONTH_NAMES.has(w) && !MONTH_NAMES.has(w.replace(/^[בלמה]/, '')))
  return words.join(' ') || description.trim().toLowerCase()
}

/** העברה בין חשבונות שלכם או הלוואה — כמו notIncomeByName בלקוח */
const OWN_MONEY = /ח\.?\s?נוסף|חשבון נוסף|בין חשבונות|העברה עצמית|הלוואה|הלואה/

/** מה נספר כהכנסה במשק הבית הזה: בלי מה שהמשתמש אמר שאינו הכנסה */
function incomeFilter(notes: Note[], incomes: Array<{ bankKey?: string }>) {
  const rejected = new Set(notes.filter((n) => n.effect === 'not_income').map((n) => n.ref))
  const linked = new Set(incomes.map((i) => i.bankKey))
  return (m: Movement): boolean => {
    if (m.pending || m.amount <= 0 || NEUTRAL_KINDS.includes(m.kind)) return false
    const key = incomeKey(m.description)
    return !rejected.has(key) && (linked.has(key) || !OWN_MONEY.test(m.description))
  }
}

/** האם הקנייה שייכת לאירוע שההקשר מתאר — כמו noteMatches ב-client/src/lib/contextNotes.ts */
function noteMatches(note: Note, t: Tx, chargeMonth: string): boolean {
  if (note.merchantKey ? t.merchantKey !== note.merchantKey : !note.category || t.category !== note.category) return false
  const covers = (month: string) =>
    !(note.fromMonth && month < note.fromMonth) && !(note.toMonth && month > note.toMonth)
  return covers(t.date.slice(0, 7)) || covers(chargeMonth)
}

function median(values: number[]): number {
  if (!values.length) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

const daysBetween = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / 86_400_000

/**
 * החודשים המלאים שכבר קרו — כמו settledMonths ב-client/src/lib/coverage.ts.
 *
 * קובץ כרטיס של היום כבר מכיל קניות שיחויבו רק בחודש הבא. בלי הבדיקה הזו החודש הבא
 * נחשב ל"אחרון", כל תקציב נראה בו ריק וכל קטגוריה נראית כאילו ירדה. החודש הראשון נבדק
 * באותו אופן, כי הקובץ מתחיל לרוב באמצע חודש חיוב.
 */
export function settledMonths(counts: Map<string, number>, current: string): Set<string> {
  const most = Math.max(0, ...counts.values())
  const earliest = [...counts.keys()].sort()[0]
  const full = [...counts].filter(([, n]) => n >= most * 0.3)
  const usual = (list: Array<[string, number]>) => {
    const sorted = list.map(([, n]) => n).sort((a, b) => a - b)
    return (sorted[Math.floor(sorted.length / 2)] ?? 0) * 0.7
  }
  const past = full.filter(([month]) => month < current)
  const later = past.filter(([month]) => month !== earliest)
  const whole = later.length ? past.filter(([month, n]) => month !== earliest || n >= usual(later)) : past
  const running = full.filter(([month, n]) => month === current && n >= usual(whole))
  return new Set([...whole, ...running].map(([month]) => month))
}

/** היום לפי השעון המקומי, לא לפי UTC */
const localDate = (now: Date) =>
  [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((n) => String(n).padStart(2, '0')).join('-')

export interface SpendingContext {
  version: number
  cycleStartDay: number
  /** החודש המלא האחרון. התקציבים מחושבים עליו */
  latestMonth: string | null
  /** הקטגוריה שאליה נופל כל בית עסק שעוד לא מוין. מה שיש בה הוא לא סוג של הוצאה */
  unsorted: string | null
  months: Array<{
    month: string
    /** חודש שעוד מצטבר, או שחסר בו קובץ. אין מה להשוות אליו */
    partial: boolean
    cardTotal: number
    oneOffTotal: number
    byCategory: Array<{ category: string; total: number; count: number; budget: number | null }>
    account: { expense: number; income: number; oneOff: number }
  }>
  budgets: Array<{ category: string; spent: number; budget: number; pct: number }>
  flagged: Array<{ date: string; merchant: string; amount: number; category: string; reason: 'large' | 'new_merchant' }>
  reconciliation: Array<{
    card: string
    date: string
    settled: number
    cardTotal: number
    diff: number
    status: 'matched' | 'mismatch' | 'no_card_data'
  }>
  /** מה שהמשפחה סיפרה, במילים שלה */
  context: Array<{
    text: string
    from: string | null
    to: string | null
    category: string | null
    /** אירוע ולא הרגל: הקניות שלו לא מייצגות חודש רגיל */
    oneTime: boolean
    planned: number | null
    /** כמה יצא בפועל על האירוע. null כשההערה לא מתארת קניות מסוימות */
    spent: number | null
  }>
  /** הצעות לקיצוץ שנדחו: הקטגוריה, ומה שהמשתמש כתב כסיבה */
  keep: Array<{ category: string | null; reason: string | null }>
}

/** העסקאות וההערות כפי שהמשתמש רואה אותן: אחרי שיוך ידני, ואחרי איחוד שמות של אותו בית עסק */
function asShown(state: ContextState): { txs: Tx[]; notes: Note[] } {
  const transactions = state.transactions as Tx[]
  const payees = groupPayees(transactions, state.merchantRules as Rule[])
  return {
    txs: applyPayees(transactions, payees),
    notes: ((state.contextNotes ?? []) as Note[]).map((n) =>
      n.merchantKey ? { ...n, merchantKey: payees.get(n.merchantKey)?.key ?? n.merchantKey } : n,
    ),
  }
}

/** החודשים שיוצאים: האחרונים שיש בהם נתון, מהישן לחדש */
function windowOf(txs: Tx[], movements: Movement[], cycleStartDay: number): string[] {
  const months = new Set([
    ...txs.map((t) => cycleMonth(t.chargeDate || t.date, cycleStartDay)),
    ...movements.filter((m) => !m.pending).map((m) => cycleMonth(m.date, cycleStartDay)),
  ])
  return [...months].sort().slice(-WINDOW_MONTHS)
}

export function buildSpendingContext(state: ContextState, version: number, now = new Date()): SpendingContext {
  const cycleStartDay = state.settings?.cycleStartDay || 1
  const categories = state.categories as Array<{ id: string; name: string; isFallback?: boolean }>
  const names = new Map(categories.map((c) => [c.id, c.name]))
  const categoryName = (id: string) => names.get(id) ?? id
  const { txs, notes } = asShown(state)
  const monthOf = (t: Tx) => cycleMonth(t.chargeDate || t.date, cycleStartDay)
  const movements = state.accountMovements as Movement[]
  const countsAsIncome = incomeFilter(notes, (state.incomes ?? []) as Array<{ bankKey?: string }>)
  const events = notes.filter((n) => n.effect === 'one_time')
  const isEvent = (t: Tx) => !!t.oneOff || events.some((n) => noteMatches(n, t, monthOf(t)))

  const window = windowOf(txs, movements, cycleStartDay)
  const counts = new Map<string, number>()
  for (const t of txs) counts.set(monthOf(t), (counts.get(monthOf(t)) ?? 0) + 1)
  const current = cycleMonth(localDate(now), cycleStartDay)
  const settled = settledMonths(counts, current)
  const latestMonth =
    window.filter((m) => settled.has(m)).pop() ?? window.filter((m) => m <= current).pop() ?? window[0] ?? null
  const budgetOf = new Map(
    (state.budgets as Array<{ category: string; limit: number }>).map((b) => [b.category, b.limit]),
  )

  const months = window.map((month) => {
    const rows = txs.filter((t) => monthOf(t) === month)
    const byCat = new Map<string, { total: number; count: number }>()
    let cardTotal = 0
    let oneOffTotal = 0
    for (const t of rows) {
      cardTotal += t.amount
      if (isEvent(t)) oneOffTotal += t.amount
      const entry = byCat.get(t.category) ?? { total: 0, count: 0 }
      entry.total += t.amount
      entry.count++
      byCat.set(t.category, entry)
    }
    const mv = movements.filter((m) => cycleMonth(m.date, cycleStartDay) === month)
    return {
      month,
      partial: !settled.has(month),
      cardTotal: round(cardTotal),
      oneOffTotal: round(oneOffTotal),
      byCategory: [...byCat.entries()]
        .map(([category, v]) => ({
          category: categoryName(category),
          total: round(v.total),
          count: v.count,
          budget: budgetOf.get(category) ?? null,
        }))
        .sort((a, b) => b.total - a.total),
      account: {
        expense: round(mv.filter(countsAsExpense).reduce((s, m) => s + Math.abs(m.amount), 0)),
        income: round(mv.filter(countsAsIncome).reduce((s, m) => s + m.amount, 0)),
        oneOff: round(mv.filter((m) => m.oneOff && !m.pending).reduce((s, m) => s + Math.abs(m.amount), 0)),
      },
    }
  })

  // תקציבים — רק לחודש המלא האחרון, כמו שהמסך נפתח
  const latest = months.find((m) => m.month === latestMonth)
  const budgets = latest
    ? [...budgetOf.entries()]
        .map(([category, budget]) => {
          const spent = latest.byCategory.find((c) => c.category === categoryName(category))?.total ?? 0
          return { category: categoryName(category), spent, budget, pct: budget > 0 ? round((spent / budget) * 100) : 0 }
        })
        .filter((b) => b.budget > 0 && b.pct >= 90)
        .sort((a, b) => b.pct - a.pct)
    : []

  /*
   * פריטים חריגים — רק משני החודשים המלאים האחרונים וממה שכבר מצטבר אחריהם, ורק
   * לפי כללים קבועים. המודל לא מחליט מה חריג: הוא מקבל רשימה מוכנה ומפרש אותה.
   */
  const recentMonths = new Set(window.slice(Math.max(0, window.indexOf(latestMonth ?? '') - 1)))
  const firstSeen = new Map<string, string>()
  for (const t of [...txs].sort((a, b) => a.date.localeCompare(b.date))) {
    if (!firstSeen.has(t.merchantKey)) firstSeen.set(t.merchantKey, monthOf(t))
  }
  const byCategoryAmounts = new Map<string, number[]>()
  for (const t of txs) {
    if (!window.includes(monthOf(t)) || t.amount <= 0) continue
    const list = byCategoryAmounts.get(t.category) ?? []
    list.push(t.amount)
    byCategoryAmounts.set(t.category, list)
  }
  const flaggedAll: SpendingContext['flagged'] = []
  for (const t of txs) {
    if (!recentMonths.has(monthOf(t)) || t.amount <= 0 || isEvent(t)) continue
    const threshold = Math.max(LARGE_MIN_ILS, LARGE_FACTOR * median(byCategoryAmounts.get(t.category) ?? []))
    const reason =
      t.amount >= threshold
        ? 'large'
        : firstSeen.get(t.merchantKey) === monthOf(t) && window.indexOf(monthOf(t)) > 0 && t.amount >= NEW_MERCHANT_MIN_ILS
          ? 'new_merchant'
          : null
    if (reason) {
      flaggedAll.push({
        date: t.date,
        merchant: t.merchant,
        amount: round(t.amount),
        category: categoryName(t.category),
        reason,
      })
    }
  }
  const flagged = flaggedAll.sort((a, b) => b.amount - a.amount).slice(0, MAX_FLAGGED)

  /*
   * התאמה: "חיוב לכרטיס 9687" בעו"ש מול סכום עסקאות אותו כרטיס סביב אותו
   * תאריך. אם אין עסקאות כרטיס מיובאות לתקופה, זה לא אי-התאמה — זה קובץ
   * כרטיס שעוד לא יובא, וזה מה שהסוכן צריך לומר.
   */
  const reconciliation = movements
    .filter((m) => m.kind === 'card_settlement' && !m.pending && window.includes(cycleMonth(m.date, cycleStartDay)))
    .map((m) => {
      const card = (m.description.match(/(\d{4})\s*$/) ?? [])[1] ?? ''
      const matching = txs.filter(
        (t) => card && cardLast4(t.card) === card && daysBetween(t.chargeDate || t.date, m.date) <= SETTLEMENT_WINDOW_DAYS,
      )
      const cardTotal = round(matching.reduce((s, t) => s + t.amount, 0))
      const settled = round(Math.abs(m.amount))
      const diff = round(settled - cardTotal)
      const status: 'matched' | 'mismatch' | 'no_card_data' = !matching.length
        ? 'no_card_data'
        : Math.abs(diff) <= ROUND_TOLERANCE_ILS
          ? 'matched'
          : 'mismatch'
      return { card, date: m.date, settled, cardTotal, diff, status }
    })
    .sort((a, b) => b.date.localeCompare(a.date))

  const recentNotes = [...notes].sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? ''))
  const context = recentNotes
    .filter((n) => (n.effect === 'info' || n.effect === 'one_time') && n.text.trim())
    .slice(0, MAX_NOTES)
    .map((n) => {
      const scoped = !!(n.merchantKey || n.category)
      return {
        text: n.text.trim().slice(0, MAX_NOTE_TEXT),
        from: n.fromMonth ?? null,
        to: n.toMonth ?? null,
        category: n.category ? categoryName(n.category) : null,
        oneTime: n.effect === 'one_time',
        planned: n.amount ?? null,
        spent: scoped ? round(txs.filter((t) => noteMatches(n, t, monthOf(t))).reduce((s, t) => s + t.amount, 0)) : null,
      }
    })
  // ref של הצעה על קטגוריה הוא habit:<id> או budget:<id>. הצעה על בית עסק נושאת את
  // המפתח שלו, והוא לא יוצא — רק הסיבה, אם המשתמש כתב אחת
  const keep = recentNotes
    .filter((n) => n.effect === 'dismiss')
    .map((n) => {
      const id = /^(?:habit|budget):(.+)$/.exec(n.ref ?? '')?.[1]
      return { category: id ? categoryName(id) : null, reason: n.text.trim().slice(0, MAX_NOTE_TEXT) || null }
    })
    .filter((k) => k.category || k.reason)
    .slice(0, MAX_NOTES)

  const unsorted = categories.find((c) => c.isFallback)?.name ?? null
  return { version, cycleStartDay, latestMonth, unsorted, months, budgets, flagged, reconciliation, context, keep }
}

export interface PlanContext {
  goals: Array<{ name: string; target: number; paid: number; due: string | null }>
  incomes: Array<{ name: string; amount: number; kind: string; month: string | null }>
  plannedChanges: Array<{ name: string; from: string; currentMonthly: number; futureMonthly: number }>
}

/**
 * יעדים, הכנסות ושינויים מתוכננים. יוצאים רק כשהבעלים הדליק את השיתוף במסך
 * השיחה — השער עצמו ב-osh.ts, וכאן רק הצורה: בלי מזהים ובלי שם של בן הבית.
 * הכנסה שהוקלדה לחודש ישן לא יוצאת, כמו שההוצאות של אותו חודש לא יוצאות.
 */
export function buildPlanContext(state: ContextState): PlanContext {
  const { txs } = asShown(state)
  const since = windowOf(txs, state.accountMovements as Movement[], state.settings?.cycleStartDay || 1)[0] ?? ''
  const assigned = (id: string) => (state.annotations?.[id] as { goalId?: string } | undefined)?.goalId
  return {
    goals: ((state.goals ?? []) as Goal[])
      .filter((g) => !g.done)
      .map((g) => {
        // עסקה ששויכה ליעד ידנית נספרת בו, והשיוך גובר על הקטגוריה — כמו transactionsForGoal
        const paid = txs
          .filter((t) => {
            const goalId = assigned(t.id)
            if (goalId) return goalId === g.id
            return !!g.linkedCategory && t.category === g.linkedCategory
          })
          .reduce((s, t) => s + t.amount, 0)
        return {
          name: g.name,
          target: round(g.targetAmount),
          paid: round(paid + g.paidManual),
          due: g.targetDate ?? g.targetMonth ?? null,
        }
      }),
    incomes: ((state.incomes ?? []) as Array<{ name: string; amount: number; kind: string; month?: string }>)
      .filter((i) => !i.month || i.month >= since)
      .map((i) => ({ name: i.name, amount: round(i.amount), kind: i.kind, month: i.month ?? null })),
    plannedChanges: (
      (state.plannedChanges ?? []) as Array<{ name: string; fromMonth: string; currentMonthly: number; futureMonthly: number }>
    ).map((c) => ({
      name: c.name,
      from: c.fromMonth,
      currentMonthly: round(c.currentMonthly),
      futureMonthly: round(c.futureMonthly),
    })),
  }
}
