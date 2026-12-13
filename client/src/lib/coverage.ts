import type { Transaction } from '../types'
import { transactionMonth } from './analytics'
import { cycleMonth } from './cycle'
import { addMonths } from './plan'

export type MonthStatus = 'full' | 'partial' | 'missing'

export interface MonthCoverage {
  month: string
  status: MonthStatus
  count: number
  total: number
}

export interface Coverage {
  /** כל החודשים בטווח, כולל אלה שאין בהם נתונים */
  months: MonthCoverage[]
  earliest: string | null
  latest: string | null
  missing: string[]
  partial: string[]
}

/**
 * בודק אילו חודשים באמת מכוסים בנתונים.
 * קובץ של חודש אחד גורר איתו כמה עסקאות בודדות מחודשים קודמים
 * (עסקאות חו"ל שחויבו מיידית), ולכן חודש עם מעט מאוד עסקאות מסומן כחלקי
 * ולא כחודש מלא — אחרת נראה כאילו יש היסטוריה שאין.
 */
export function monthCoverage(transactions: Transaction[]): Coverage {
  if (!transactions.length) {
    return { months: [], earliest: null, latest: null, missing: [], partial: [] }
  }

  const stats = new Map<string, { count: number; total: number }>()
  for (const t of transactions) {
    const m = transactionMonth(t)
    const entry = stats.get(m) ?? { count: 0, total: 0 }
    entry.count++
    entry.total += t.amount
    stats.set(m, entry)
  }

  const present = [...stats.keys()].sort()
  const earliest = present[0]
  const latest = present[present.length - 1]
  const maxCount = Math.max(...[...stats.values()].map((s) => s.count))

  const months: MonthCoverage[] = []
  for (let m = earliest; m <= latest; m = addMonths(m, 1)) {
    const entry = stats.get(m)
    if (!entry) {
      months.push({ month: m, status: 'missing', count: 0, total: 0 })
    } else {
      months.push({
        month: m,
        status: entry.count < maxCount * 0.3 ? 'partial' : 'full',
        count: entry.count,
        total: entry.total,
      })
    }
  }

  return {
    months,
    earliest,
    latest,
    missing: months.filter((m) => m.status === 'missing').map((m) => m.month),
    partial: months.filter((m) => m.status === 'partial').map((m) => m.month),
  }
}

/** היום לפי השעון המקומי. ‏toISOString הוא UTC, ובחצות בישראל הוא עוד באתמול */
export function todayIso(now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

/**
 * החודשים שאפשר ללמוד מהם: מלאים, ושכבר קרו. מהחדש לישן.
 *
 * קובץ כרטיס שיובא היום כבר מכיל קניות שיחויבו רק בחודש הבא. החודש הזה נראה
 * בנתונים כמו כל חודש אחר, אבל יש בו רבע מהקניות — וכל ממוצע או אחוז שנשען
 * עליו יוצא עקום. החודש הנוכחי נכנס רק כשכבר יש בו בערך מה שיש בחודש רגיל, וכך גם
 * החודש הראשון: קובץ שמתחיל באמצע חודש חיוב מביא ממנו רק את הסוף.
 *
 * השרת מחזיק עותק של הכלל (settledMonths ב-server/src/agentContext.ts).
 */
export function settledMonths(transactions: Transaction[], now = new Date()): string[] {
  const { months, earliest } = monthCoverage(transactions)
  const current = cycleMonth(todayIso(now))
  const full = months.filter((m) => m.status === 'full')
  const usual = (list: MonthCoverage[]) => {
    const counts = list.map((m) => m.count).sort((a, b) => a - b)
    return (counts[Math.floor(counts.length / 2)] ?? 0) * 0.7
  }
  const past = full.filter((m) => m.month < current)
  const later = past.filter((m) => m.month !== earliest)
  const whole = later.length ? past.filter((m) => m.month !== earliest || m.count >= usual(later)) : past
  const running = full.filter((m) => m.month === current && m.count >= usual(whole))
  return [...whole, ...running].map((m) => m.month).reverse()
}

/** החודש שהאפליקציה נפתחת עליו: האחרון שיש עליו תמונה מלאה */
export function defaultMonth(transactions: Transaction[], now = new Date()): string {
  const settled = settledMonths(transactions, now)[0]
  if (settled) return settled
  const current = cycleMonth(todayIso(now))
  const present = monthCoverage(transactions).months.filter((m) => m.count > 0).map((m) => m.month)
  return present.filter((m) => m <= current).pop() ?? present[0] ?? ''
}

/** רשימת החודשים מ-from עד to ועד בכלל */
export function monthRange(from: string, to: string): string[] {
  const out: string[] = []
  for (let m = from; m <= to; m = addMonths(m, 1)) out.push(m)
  return out
}
