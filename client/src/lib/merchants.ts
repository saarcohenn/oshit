import type { CategoryId, Frequency, Necessity, Transaction } from '../types'
import { transactionMonth } from './analytics'
import { FALLBACK_CATEGORY, NECESSITIES, type CategoryIndex } from './categories'
import { FREQUENCIES } from './frequency'
import { bankNames, type Payee } from './payee'
import type { MaybeRecurring, Recurring } from './recurring'

/**
 * רשימת בתי העסק: מה יודעים על כל אחד, ואיך מסדרים מאות כאלה.
 *
 * כאן רק חישוב. הבחירות של המשתמש (סינון, סידור, קיבוץ) מגיעות מהמסך.
 */
export interface MerchantRow {
  merchantKey: string
  payee?: Payee
  /** השם שמוצג: הכינוי אם נתתם, אחרת השם מהבנק */
  display: string
  /** השם שיוצג אם הכינוי יימחק */
  original: string
  /** כל השמות שהוא מגיע בהם מהבנק */
  names: string[]
  alias?: string
  total: number
  /** בכמה חודשים שונים חויב */
  months: number
  category: CategoryId
  /** הקטגוריה נבחרה ביד, ולא נוחשה מהשם */
  sorted: boolean
  necessity: Necessity
  /** התדירות שנבחרה ביד */
  chosen?: Frequency
  recurring?: Recurring
  maybe?: MaybeRecurring
  lastDate: string
  /** כל הקניות, מהחדשה לישנה */
  purchases: Transaction[]
}

export function merchantRows({
  transactions,
  payees,
  recurring,
  maybe,
}: {
  /** אחרי כללי בית העסק: עם הכינוי, הקטגוריה והנחיצות שנבחרו */
  transactions: Transaction[]
  payees: Map<string, Payee>
  recurring: Recurring[]
  maybe: MaybeRecurring[]
}): MerchantRow[] {
  const recurringOf = new Map(recurring.map((r) => [r.merchantKey, r]))
  const maybeOf = new Map(maybe.map((m) => [m.merchantKey, m]))

  const groups = new Map<string, Transaction[]>()
  for (const t of transactions) {
    const list = groups.get(t.merchantKey)
    if (list) list.push(t)
    else groups.set(t.merchantKey, [t])
  }

  return [...groups].map(([merchantKey, list]) => {
    const purchases = [...list].sort((a, b) => b.date.localeCompare(a.date) || b.amount - a.amount)
    const [latest] = purchases
    const payee = payees.get(merchantKey)
    const rule = payee?.rule
    return {
      merchantKey,
      payee,
      display: latest.merchant,
      original: payee?.bankName ?? latest.merchant,
      names: payee ? bankNames(payee).map((n) => n.name) : [],
      alias: rule?.alias,
      total: purchases.reduce((s, t) => s + t.amount, 0),
      months: new Set(purchases.map(transactionMonth)).size,
      category: latest.category,
      sorted: !!rule?.category,
      necessity: latest.necessity,
      chosen: rule?.frequency,
      recurring: recurringOf.get(merchantKey),
      maybe: maybeOf.get(merchantKey),
      lastDate: latest.date,
      purchases,
    }
  })
}

/* ---------- סינון ---------- */

export const MERCHANT_FILTERS = ['all', 'maybe', 'recurring', 'unsorted', 'unnamed'] as const
export type MerchantFilter = (typeof MERCHANT_FILTERS)[number]

export function passesFilter(row: MerchantRow, filter: MerchantFilter): boolean {
  switch (filter) {
    case 'maybe':
      return !!row.maybe
    case 'recurring':
      return !!row.recurring && !row.recurring.ended
    case 'unsorted':
      return row.category === FALLBACK_CATEGORY && !row.sorted
    case 'unnamed':
      return !row.alias
    default:
      return true
  }
}

/** החיפוש עובד גם על השם מהבנק, כי הוא זה שמופיע בדוח */
export function passesQuery(row: MerchantRow, query: string): boolean {
  const q = query.trim().toLowerCase()
  return !q || [row.display, ...row.names].some((name) => name.toLowerCase().includes(q))
}

/* ---------- סידור ---------- */

export const MERCHANT_SORTS = ['total', 'name', 'count', 'months', 'last', 'category', 'necessity', 'frequency'] as const
export type MerchantSort = (typeof MERCHANT_SORTS)[number]

/** הכיוון שמתחילים ממנו: הגדול, החדש והנפוץ קודם. שמות לפי האלף-בית */
export const STARTS_DESCENDING: Record<MerchantSort, boolean> = {
  total: true,
  name: false,
  count: true,
  months: true,
  last: true,
  category: false,
  necessity: false,
  frequency: false,
}

/** 'monthly'..'yearly' למה שקבוע, 'maybe' למה שמחכה לתשובה, 'none' לכל השאר */
export function chargeType(row: MerchantRow): Frequency | 'maybe' | 'none' {
  if (row.chosen && row.chosen !== 'oneoff') return row.chosen
  if (row.recurring && !row.recurring.ended) return row.recurring.frequency
  return row.maybe ? 'maybe' : 'none'
}

const CHARGE_TYPES: string[] = [...FREQUENCIES.filter((f) => f !== 'oneoff'), 'maybe', 'none']

export function sortMerchants(
  rows: MerchantRow[],
  by: MerchantSort,
  descending: boolean,
  cats: CategoryIndex,
): MerchantRow[] {
  const place = new Map(cats.list.map((c, i) => [c.id, i]))
  const byName = (a: MerchantRow, b: MerchantRow) => a.display.localeCompare(b.display, 'he')
  const compare: Record<MerchantSort, (a: MerchantRow, b: MerchantRow) => number> = {
    total: (a, b) => a.total - b.total,
    name: byName,
    count: (a, b) => a.purchases.length - b.purchases.length,
    months: (a, b) => a.months - b.months,
    last: (a, b) => a.lastDate.localeCompare(b.lastDate),
    category: (a, b) => (place.get(a.category) ?? 999) - (place.get(b.category) ?? 999),
    necessity: (a, b) => NECESSITIES.indexOf(a.necessity) - NECESSITIES.indexOf(b.necessity),
    frequency: (a, b) => CHARGE_TYPES.indexOf(chargeType(a)) - CHARGE_TYPES.indexOf(chargeType(b)),
  }
  const turn = descending ? -1 : 1
  // בתוך אותה קטגוריה או תדירות הגדול תמיד קודם, גם כשהסדר הפוך
  return [...rows].sort((a, b) => turn * compare[by](a, b) || b.total - a.total || byName(a, b))
}

/* ---------- קיבוץ ---------- */

export const MERCHANT_GROUPINGS = ['none', 'category', 'necessity', 'frequency'] as const
export type MerchantGrouping = (typeof MERCHANT_GROUPINGS)[number]

export interface MerchantGroup {
  key: string
  rows: MerchantRow[]
  total: number
}

/** מחלק רשימה מסודרת לקבוצות. הסדר בתוך כל קבוצה נשמר */
export function groupMerchants(rows: MerchantRow[], by: MerchantGrouping): MerchantGroup[] {
  const keyOf = (row: MerchantRow) =>
    by === 'category' ? row.category : by === 'necessity' ? row.necessity : by === 'frequency' ? chargeType(row) : ''
  const groups = new Map<string, MerchantGroup>()
  for (const row of rows) {
    const key = keyOf(row)
    const group = groups.get(key) ?? { key, rows: [], total: 0 }
    group.rows.push(row)
    group.total += row.total
    groups.set(key, group)
  }
  const list = [...groups.values()]
  if (by === 'category') return list.sort((a, b) => b.total - a.total)
  const order: string[] = by === 'necessity' ? NECESSITIES : CHARGE_TYPES
  return list.sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key))
}
