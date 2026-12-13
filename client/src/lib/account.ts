import type { AccountMovement, Frequency, Transaction } from '../types'
import { countsAsExpense } from '../types'
import { cycleMonth } from './cycle'
import { monthlyEquivalent } from './frequency'
import { transactionMonth } from './analytics'
import { accountCoverage, incomeKey, lastDone, notLateYet, typedTwins } from './income'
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
function everyMonth(months: string[], covered: string[], steady: boolean, waiting: boolean): boolean {
  const latest = months[months.length - 1]
  // החיוב הבא עוד לא איחר, ולכן חודש שהוא חסר בו עוד לא אומר כלום
  const full = waiting ? covered.filter((m) => m <= latest) : covered
  const possible = full.filter((m) => m >= months[0])
  const arrived = possible.filter((m) => months.includes(m)).length
  const regular = (arrived >= 3 && arrived / possible.length >= 0.7) || (arrived === 2 && possible.length === 2 && steady)
  return regular && latest >= full[full.length - 1]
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

/** העברה לאדם: אותו תיאור חוזר על דברים שונים, ולכן רק סכום קבוע אומר שזו התחייבות */
const isTransfer = (description: string) =>
  /העבר[הת](?!\p{L})|(?<!\p{L})(?:ביט|פייבוקס|bit|paybox)(?!\p{L})/iu.test(description)

/** מספר החשבון או ההלוואה שבתיאור, או '' כשאין. תאריך אינו כזה */
const numberIn = (description: string) =>
  (description.replace(/\d{1,2}[./]\d{1,2}([./]\d{2,4})?/g, ' ').match(/\d[\d-]*/g) ?? [])
    .map((n) => n.replace(/-/g, ''))
    .find((n) => n.length >= 5) ?? ''

const groupBy = (movements: AccountMovement[], keyOf: (m: AccountMovement) => string) => {
  const groups = new Map<string, AccountMovement[]>()
  for (const m of movements) groups.set(keyOf(m), [...(groups.get(keyOf(m)) ?? []), m])
  return groups
}

/**
 * ההתחייבויות שלא עוברות דרך הכרטיס.
 *
 * מסך החיובים הקבועים הכיר רק את הכרטיס, ולכן השכירות וההלוואה, שהן לרוב הגדולות
 * מכולן, לא הופיעו בו. מזומן ושיק אינם כאן: אותו תיאור חוזר בהם על דברים שונים.
 */
export function accountCharges(movements: AccountMovement[]): AccountCharge[] {
  const full = [...accountCoverage(movements)].filter(([, status]) => status === 'full').map(([month]) => month).sort()
  const until = lastDone(movements)

  const chargeOf = (key: string, list: AccountMovement[]): (AccountCharge & { steady: boolean }) | null => {
    const sorted = [...list].sort((a, b) => b.date.localeCompare(a.date))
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
    const [latest] = sorted
    if (!steady && isTransfer(latest.description)) return null
    const frequency = everyMonth(months, full, steady, notLateYet(latest.date, until))
      ? 'monthly'
      : onceInAWhile(charges, full, steady, until)
    if (!frequency) return null
    const monthly = monthlyEquivalent(amount, frequency)
    return { key, name: latest.description, frequency, amount, monthly, movements: sorted, months, lastDate: latest.date, steady }
  }

  const rows = movements.filter((m) => countsAsExpense(m) && !m.oneOff && m.kind !== 'cash' && m.kind !== 'cheque')
  const result: AccountCharge[] = []
  for (const [key, list] of groupBy(rows, (m) => payeeKey(incomeKey(m.description)))) {
    const together = chargeOf(key, list)
    // שתי הלוואות, או העברות לשני אנשים, נבדלות רק במספר. כשהסכום שלהן יחד לא יציב, כל אחת לעצמה
    const numbers = groupBy(list, (m) => numberIn(m.description))
    const apart = together?.steady || numbers.size < 2 ? [] : [...numbers].flatMap(([n, part]) => chargeOf(`${key} ${n}`, part) ?? [])
    if (apart.length) result.push(...apart)
    else if (together) result.push(together)
  }
  return result.sort((a, b) => b.monthly - a.monthly)
}

/**
 * תשלומים שהוקלדו ביד ונמצאים גם בקובץ הבנק: לכל בית עסק כזה, החיוב שבבנק.
 *
 * שכירות שהוזנה כל חודש ויורדת גם בהוראת קבע הופיעה פעמיים, וההתחייבות החודשית הייתה
 * כפולה. השורה מהבנק היא שמתעדכנת לבד, ולכן היא הנספרת.
 */
export function typedTwice(
  charges: AccountCharge[],
  movements: AccountMovement[],
  transactions: Transaction[],
): Map<string, AccountCharge> {
  const twins = typedTwins(movements, transactions)
  const result = new Map<string, AccountCharge>()
  for (const charge of charges) {
    const same = charge.movements.flatMap((m) => twins.get(m.id) ?? [])
    for (const merchantKey of new Set(same.map((t) => t.merchantKey))) {
      const mine = transactions.filter((t) => t.merchantKey === merchantKey)
      // מי שרק מעט ממה שהוקלד עליו נמצא בבנק הוא משהו אחר, שהסכום שלו דומה במקרה
      const here = mine.filter((t) => charge.months.includes(transactionMonth(t)))
      const matched = same.filter((t) => t.merchantKey === merchantKey).length
      if (mine.every((t) => t.manual) && matched >= here.length / 2) result.set(merchantKey, charge)
    }
  }
  return result
}
