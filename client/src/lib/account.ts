import type { AccountMovement, Frequency } from '../types'
import { countsAsExpense } from '../types'
import { cycleMonth } from './cycle'
import { monthlyEquivalent } from './frequency'
import { accountCoverage, incomeKey } from './income'
import { payeeKey } from './payee'
import { addMonths } from './plan'
import { isAlive, median, readRhythm } from './recurring'

/** חיוב שיורד מהחשבון עצמו שוב ושוב: שכירות, הלוואה, ועד בית */
export interface AccountCharge {
  key: string
  /** התיאור האחרון, כפי שהוא בקובץ */
  name: string
  frequency: Frequency
  /** הסכום האופייני של חיוב אחד */
  amount: number
  /** כמה זה עולה בחודש: חיוב דו-חודשי נחלק לשניים */
  monthly: number
  /** מהחדשה לישנה */
  movements: AccountMovement[]
  /** החודשים שבהם חויב, מהישן לחדש */
  months: string[]
  lastDate: string
}

/** מגיע כמעט בכל חודש שהקובץ מכסה, ועוד לא הפסיק. פעמיים מספיקות רק ברצף ובאותו סכום */
function everyMonth(months: string[], full: string[], steady: boolean): boolean {
  const possible = full.filter((m) => m >= months[0])
  const arrived = possible.filter((m) => months.includes(m)).length
  const regular = (arrived >= 3 && arrived / possible.length >= 0.7) || (arrived === 2 && possible.length === 2 && steady)
  return regular && months[months.length - 1] >= full[full.length - 1]
}

/** מגיע פעם בחודשיים, ברבעון, בחצי שנה או בשנה, לפי המרווח בין התאריכים */
function onceInAWhile(
  charges: Array<{ month: string; date: string }>,
  full: string[],
  steady: boolean,
  until: string,
): Frequency | null {
  const frequency = readRhythm(charges.map((c) => c.date), true)
  if (!frequency || frequency === 'monthly') return null
  // שלוש העברות לאותו אדם יכולות לצאת במרווח שווה במקרה, אבל לא באותו סכום
  if (charges.length < (steady ? 3 : 4) && !(frequency === 'yearly' && steady)) return null
  const last = charges[charges.length - 1]
  if (!isAlive(last.date, frequency, until)) return null

  // חודש בלי חיוב אומר משהו רק כשהקובץ מכסה אותו. הלוואה חודשית מקבצים חלקיים נראית דו-חודשית
  const silent: string[] = []
  for (let month = charges[0].month; month < last.month; month = addMonths(month, 1)) {
    if (!charges.some((c) => c.month === month)) silent.push(month)
  }
  return silent.filter((m) => full.includes(m)).length >= silent.length * 0.7 ? frequency : null
}

/**
 * ההתחייבויות שלא עוברות דרך הכרטיס.
 *
 * מסך החיובים הקבועים הכיר רק את הכרטיס, ולכן השכירות וההלוואה, שהן לרוב הגדולות
 * מכולן, לא הופיעו בו. מזומן ושיק אינם כאן: אותו תיאור חוזר בהם על דברים שונים.
 */
export function accountCharges(movements: AccountMovement[]): AccountCharge[] {
  const full = [...accountCoverage(movements)].filter(([, status]) => status === 'full').map(([month]) => month).sort()
  const until = movements.reduce((last, m) => (!m.pending && m.date > last ? m.date : last), '')
  const groups = new Map<string, AccountMovement[]>()
  for (const m of movements) {
    if (!countsAsExpense(m) || m.oneOff || m.kind === 'cash' || m.kind === 'cheque') continue
    const key = payeeKey(incomeKey(m.description))
    groups.set(key, [...(groups.get(key) ?? []), m])
  }

  const result: AccountCharge[] = []
  for (const [key, list] of groups) {
    const sorted = list.sort((a, b) => b.date.localeCompare(a.date))
    // כמה חיובים באותו חודש הם התחייבות אחת, והתאריך שלה הוא של הראשון
    const byMonth = new Map<string, { month: string; date: string; amount: number }>()
    for (const m of [...sorted].reverse()) {
      const month = cycleMonth(m.date)
      const seen = byMonth.get(month)
      byMonth.set(month, { month, date: seen?.date ?? m.date, amount: (seen?.amount ?? 0) + Math.abs(m.amount) })
    }
    const charges = [...byMonth.values()].sort((a, b) => a.month.localeCompare(b.month))
    const months = charges.map((c) => c.month)
    const amount = median(charges.slice(-3).map((c) => c.amount))
    const steady = charges.every((c) => Math.abs(c.amount - amount) <= amount * 0.15)
    const frequency = everyMonth(months, full, steady) ? 'monthly' : onceInAWhile(charges, full, steady, until)
    if (!frequency) continue
    const [latest] = sorted
    const monthly = monthlyEquivalent(amount, frequency)
    result.push({ key, name: latest.description, frequency, amount, monthly, movements: sorted, months, lastDate: latest.date })
  }
  return result.sort((a, b) => b.monthly - a.monthly)
}
