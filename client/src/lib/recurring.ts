import type { CategoryId, Frequency, Necessity, Transaction } from '../types'
import { transactionMonth } from './analytics'
import { cycleMonth } from './cycle'
import { monthlyEquivalent, MONTHS_PER_PERIOD, nextChargeMonth } from './frequency'
import { cardLast4 } from './identity'

/**
 * זיהוי חיובים קבועים.
 *
 * עד עכשיו "קבוע" היה כל בית עסק שחייב בשני חודשים שונים בסכום דומה. שתי
 * ארוחות באותה המבורגריה, באוקטובר ובנובמבר, עמדו בתנאי — והמסך הציע "לבטל"
 * אותן כמו מנוי.
 *
 * חיוב קבוע הוא התחייבות, ולהתחייבות יש סימנים שאין לביקור: היא מגיעה פעם אחת
 * בכל תקופה, במרווח קבוע, ובאותו מחיר. לכן צריך אחד משלושה:
 *  1. המשתמש אמר (תדירות שנבחרה לבית העסק).
 *  2. חברת האשראי אמרה (סוג העסקה הוא הוראת קבע).
 *  3. הדפוס אומר: מרווחים קבועים, ומחיר שלא זז — או קטגוריה שהיא חוזה מטבעה.
 */
export type RecurringBasis = 'user' | 'standing_order' | 'pattern'

/** החיוב האחרון התייקר: ממה, למה, ומתי */
export interface PriceRise {
  from: number
  to: number
  /** תאריך החיוב הראשון במחיר החדש */
  date: string
  /** בכמה גדלה העלות בחודש. חיוב רבעוני שהתייקר ב-30 ₪ עולה 10 ₪ יותר בחודש */
  monthly: number
}

export interface Recurring {
  merchantKey: string
  merchant: string
  category: CategoryId
  necessity: Necessity
  basis: RecurringBasis
  frequency: Frequency
  /** כמה חיובים שמגיעים כל אחד במרווח אחר. אין להם תדירות אחת, והעלות היא הסכום שלהם בחודש */
  mixed: boolean
  /** מה שהתאריכים מראים, כשהוא סותר את התדירות שנבחרה ביד */
  arrives?: Frequency
  /** החיובים שעוד נמשכים: כל כמה זמן כל אחד מגיע, ומתי ירד מהחשבון (מהישן לחדש) */
  rhythms: Array<{ frequency: Frequency; dates: string[] }>
  /** החיובים עצמם, מהחדש לישן — כדי שהמסך יראה על מה הוא מסתמך */
  charges: Transaction[]
  /** החודשים שבהם חויב, מהישן לחדש */
  months: string[]
  /** סכום חיוב אופייני לתקופה אחת */
  average: number
  lastDate: string
  lastMonth: string
  /** כמה זה עולה בחודש, לפי המחיר של היום — חיוב דו-חודשי נחלק לשניים */
  monthlyCost: number
  yearly: number
  /** הסכום זהה מתקופה לתקופה. חשבון חשמל הוא קבוע, אבל לא יציב */
  steady: boolean
  rise?: PriceRise
  /** החיוב היה אמור להגיע שוב ולא הגיע — כנראה הופסק */
  ended: boolean
}

/**
 * קטגוריות שהן חוזה מטבען: מי שמופיע בהן במרווח קבוע הוא חיוב קבוע גם כשהסכום
 * משתנה (חשמל, סלולר), וגם אחרי שני חיובים בלבד אם המחיר זהה.
 */
const CONTRACT_CATEGORIES = new Set<CategoryId>([
  'subscriptions', 'communication', 'insurance', 'utilities', 'housing', 'rent', 'loans', 'fees',
  'taxes', 'professional',
])

const PERIODS: Array<{ frequency: Frequency; days: number; slack: number }> = [
  { frequency: 'monthly', days: 30.4, slack: 6 },
  { frequency: 'bimonthly', days: 61, slack: 10 },
  { frequency: 'quarterly', days: 91, slack: 14 },
  { frequency: 'semiannual', days: 182, slack: 20 },
  { frequency: 'yearly', days: 365, slack: 25 },
]

const DAY = 86_400_000
const daysBetween = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / DAY
const sum = (values: number[]) => values.reduce((s, v) => s + v, 0)

export function median(values: number[]): number {
  if (!values.length) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

export const isStandingOrder = (t: Transaction) => /הוראת\s*קבע|הו["״']?ק/.test(t.kind)

/**
 * אותו מחיר. מנוי במטבע חוץ נגבה בשקלים לפי השער, ולכן ההשוואה היא במחיר
 * המקורי כשהוא ידוע: ‎$20 הם ‎$20 גם כשהשקל זז.
 */
function samePrice(a: Transaction, b: Transaction, tolerance: number): boolean {
  const foreign = a.currency === b.currency && a.currency !== 'ILS' && a.originalAmount > 0 && b.originalAmount > 0
  const [x, y] = foreign ? [a.originalAmount, b.originalAmount] : [a.amount, b.amount]
  return Math.abs(x - y) <= Math.max(0.5, Math.max(x, y) * tolerance)
}

interface Series {
  frequency: Frequency
  /** מהישן לחדש */
  charges: Transaction[]
  steady: boolean
}

const datesOf = (charges: Transaction[]) => charges.map((t) => t.date)

/**
 * כל כמה זמן מגיעים חיובים בתאריכים האלה (מהישן לחדש), או null כשהמרווח לא קבוע.
 *
 * ביקור נוסף באמצע התקופה פוסל: להתחייבות יש חיוב אחד. maySkip מתיר תקופה אחת
 * שדולגה (כרטיס שהוחלף, קובץ שלא יובא).
 */
export function readRhythm(dates: string[], maySkip: boolean): Frequency | null {
  if (dates.length < 2) return null
  const gaps = dates.slice(1).map((date, i) => daysBetween(dates[i], date))
  const typical = median(gaps)
  const period = PERIODS.find((p) => Math.abs(typical - p.days) <= p.slack)
  if (!period) return null
  const steps = maySkip ? [1, 2] : [1]
  const regular = gaps.every((g) => steps.some((k) => Math.abs(g - period.days * k) <= period.slack * k))
  return regular ? period.frequency : null
}

/** קורא רצף חיובים (מהישן לחדש) כסדרה במרווח קבוע, או מחזיר null כשאין כזה */
function readSeries(charges: Transaction[], contract: boolean): Series | null {
  const frequency = readRhythm(datesOf(charges), contract)
  if (!frequency) return null

  const tolerance = contract ? 0.04 : 0.005
  const changes = charges.slice(1).filter((t, i) => !samePrice(charges[i], t, tolerance)).length
  const n = charges.length

  if (contract) {
    // שני חיובים מספיקים רק כשהמחיר זהה; סכום משתנה דורש שלושה
    if (n === 2 && changes) return null
    return { frequency, charges, steady: changes <= Math.floor(n / 4) || changes === 0 }
  }
  // מחוץ לחוזים: שלושה חיובים זהים, או ארבעה ומעלה עם התייקרות אחת
  if (n < 3 || changes > (n >= 4 ? 1 : 0)) return null
  return { frequency, charges, steady: true }
}

/** קבוצות של אותו מחיר — כמה שירותים אצל אותו בית עסק (Apple, חברת ביטוח) */
function byPrice(charges: Transaction[], tolerance: number): Transaction[][] {
  const groups: Transaction[][] = []
  for (const t of charges) {
    const group = groups.find((g) => samePrice(g[g.length - 1], t, tolerance))
    if (group) group.push(t)
    else groups.push([t])
  }
  return groups
}

/** סך החיובים של כל חודש כחיוב אחד — מבטח שגובה כמה פוליסות בסכומים משתנים */
function monthTotals(charges: Transaction[]): Transaction[] {
  const map = new Map<string, Transaction>()
  for (const t of charges) {
    const month = transactionMonth(t)
    const seen = map.get(month)
    map.set(month, seen ? { ...seen, amount: seen.amount + t.amount, currency: 'ILS' } : { ...t, currency: 'ILS' })
  }
  return [...map.values()]
}

/**
 * הסדרות הקבועות אצל בית עסק אחד.
 *
 * ספק אחד גובה לפעמים כמה שירותים, ורק לחלקם יש מחיר משלהם: שני קווי סלולר זהים ביום
 * אחד ולצדם אינטרנט, או פוליסה קבועה ליד פרמיה שמשתנה. אסור שמה שנשאר ייעלם מהעלות,
 * ומצד שני קנייה מזדמנת אצל אותו ספק אינה עוד חיוב קבוע.
 */
function findSeries(charges: Transaction[], contract: boolean): Series[] {
  const whole = readSeries(charges, contract)
  if (whole) return [whole]
  const groups = byPrice(charges, contract ? 0.04 : 0.005).map((group) => readSeries(group, contract))
  const services = groups.filter((s): s is Series => s !== null)
  // בחנות, שלוש קניות באותו מחיר בתוך עשרים הן צירוף מקרים. רק מי שכל החיובים
  // שלו הם סדרות קבועות הוא ספק של כמה מנויים
  if (services.length && services.length === groups.length) return services
  if (!contract) return []

  const totals = monthTotals(charges)
  const merged = readSeries(totals, true)
  if (!services.length) return merged ? [merged] : []

  const beside = (known: Series[]) => {
    const used = new Set(known.flatMap((s) => s.charges))
    return monthTotals(charges.filter((t) => !used.has(t)))
  }
  // שני סכומים קרובים בתוך פרמיה שמשתנה הם צירוף מקרים, ולכן בטוחים רק בשלושה ומעלה
  const sure = services.filter((s) => s.charges.length >= 3)
  const last = lastOf(charges).date
  const extra = beside(sure)
  if (
    sure.length &&
    sure.every((s) => isAlive(lastOf(s.charges).date, s.frequency, last)) &&
    extra.length <= totals.length / 3 &&
    !readSeries(extra, true)
  ) {
    return sure
  }
  // כשסך החודש כמעט לא זז, הוא עצמו החיוב. אחרת: השירותים הקבועים, ולידם מה שמשתנה
  const middle = median(totals.map((t) => t.amount))
  if (merged && totals.every((t) => Math.abs(t.amount - middle) <= middle * 0.35)) return [merged]
  for (const known of [sure, services]) {
    const rest = known.length ? readSeries(beside(known), true) : null
    if (rest) return [...known, rest]
  }
  return services
}

/**
 * סכום אחד שחוזר במרווח קבוע בין קניות אחרות, כמו דמי המנוי של שירות משלוחים בין
 * ההזמנות. שלוש פעמים לפחות, ואף חיוב באותו סכום מחוץ למרווח.
 */
function feeAmong(charges: Transaction[], category: CategoryId): Pick<Series, 'frequency' | 'charges'> | null {
  const groups = byPrice(charges, CONTRACT_CATEGORIES.has(category) ? 0.04 : 0.005)
    .filter((group) => group.length >= 3 && group.length < charges.length)
    .sort((a, b) => b.length - a.length)
  for (const group of groups) {
    const frequency = readRhythm(datesOf(group), false)
    if (frequency) return { frequency, charges: group }
  }
  return null
}

/** התייקרות מהחודשים האחרונים. ירידת מחיר או תנודה של שער חליפין אינן עניין לטפל בו */
function findRise(series: Series, dataEnd: string): PriceRise | undefined {
  if (!series.steady) return undefined
  const { charges } = series
  for (let i = charges.length - 1; i > 0; i--) {
    const before = charges[i - 1]
    const after = charges[i]
    if (samePrice(before, after, 0.03)) continue
    const rose = after.amount - before.amount
    if (rose < 3 || rose < before.amount * 0.03 || daysBetween(after.date, dataEnd) > 150) return undefined
    const to = lastOf(charges).amount
    return { from: before.amount, to, date: after.date, monthly: monthlyEquivalent(to - before.amount, series.frequency) }
  }
  return undefined
}

/**
 * החיובים של כל בית עסק, מהישן לחדש, ועד איזה תאריך יש נתונים בכרטיס שלו. בלי
 * התאריך הזה, כרטיס שהקובץ שלו עוד לא יובא היה נראה כאילו כל המנויים שלו הופסקו.
 */
function chargesByMerchant(transactions: Transaction[]) {
  const groups = new Map<string, Transaction[]>()
  const cardEnd = new Map<string, string>()
  const cardOf = (t: Transaction) => cardLast4(t.card) || t.card
  for (const t of transactions) {
    if (!t.manual && t.date > (cardEnd.get(cardOf(t)) ?? '')) cardEnd.set(cardOf(t), t.date)
    // תשלומים הם קנייה אחת שנפרסה. יש להם סוף, והם מוצגים לחוד
    if (t.installment || t.amount <= 0) continue
    const list = groups.get(t.merchantKey) ?? []
    list.push(t)
    groups.set(t.merchantKey, list)
  }
  for (const list of groups.values()) list.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id))
  // תשלום שמוקלד ביד מוקלד לפעמים באיחור, ולכן הוא מקבל חודש יותר מחיוב בכרטיס
  const newest = [...cardEnd.values()].sort().pop()
  const typedEnd = newest ? new Date(Date.parse(newest) - 30 * DAY).toISOString().slice(0, 10) : ''
  const dataEnd = (t: Transaction) => (t.manual ? (typedEnd > t.date ? typedEnd : t.date) : (cardEnd.get(cardOf(t)) ?? t.date))
  return { groups, dataEnd }
}

/** הסדרה עוד נמשכת: לא עברה יותר מתקופה וחצי מאז החיוב האחרון */
export function isAlive(lastDate: string, frequency: Frequency, dataEnd: string): boolean {
  const period = PERIODS.find((p) => p.frequency === frequency)!
  return daysBetween(lastDate, dataEnd) <= period.days * 1.5 + 5
}

const lastOf = (charges: Transaction[]) => charges[charges.length - 1]

/** התדירות שהתאריכים מראים בבירור, או undefined כשאין מספיק חיובים כדי לסתור את המשתמש */
function plainRhythm(charges: Transaction[]): Frequency | undefined {
  const frequency = readRhythm(datesOf(charges), true) ?? undefined
  return charges.length >= 3 || frequency === 'yearly' ? frequency : undefined
}

/**
 * כל החיובים הקבועים, מהיקר לזול.
 *
 * מקבל את העסקאות השוטפות בלבד: קנייה שסומנה כחד-פעמית, או ששייכת לאירוע
 * שתיארתם, לא אמורה להגיע לכאן (ראו splitEvents ב-contextNotes.ts).
 */
export function findRecurring(
  transactions: Transaction[],
  frequencies: Record<string, Frequency> = {},
): Recurring[] {
  const { groups, dataEnd } = chargesByMerchant(transactions)
  const result: Recurring[] = []
  for (const [merchantKey, charges] of groups) {
    const chosen = frequencies[merchantKey]
    if (chosen === 'oneoff') continue
    const latest = charges[charges.length - 1]

    let basis: RecurringBasis
    let series: Series[]
    let arrives: Frequency | undefined
    if (chosen) {
      basis = 'user'
      // כשהחיובים אומרים בדיוק את מה שנבחר, הם יודעים יותר ממנו: מה המחיר היום ומה הופסק
      const found = findSeries(charges, CONTRACT_CATEGORIES.has(latest.category))
      const total = (list: Transaction[]) => sum(list.map((t) => t.amount))
      const explained = Math.abs(total(found.flatMap((s) => s.charges)) - total(charges)) < 0.01
      if (found.length && found.every((s) => s.frequency === chosen) && explained) series = found
      else {
        // סכום קבוע שחוזר בין הקניות הוא החיוב, והשאר קניות רגילות אצל אותו בית עסק
        const fee = feeAmong(charges, latest.category)
        const totals = fee?.frequency === chosen ? fee.charges : monthTotals(charges)
        const steady = totals.slice(1).every((t, i) => samePrice(totals[i], t, 0.04))
        series = [{ frequency: chosen, charges: totals, steady }]
        const real = plainRhythm(totals)
        if (real !== chosen) arrives = real
      }
    } else if (charges.filter(isStandingOrder).length * 2 > charges.length) {
      basis = 'standing_order'
      series = findSeries(charges, true)
      // שני סכומים שונים עוד לא סדרה, אבל המרווח ביניהם כבר אומר כל כמה זמן
      const frequency = readRhythm(datesOf(charges), true) ?? 'monthly'
      if (!series.length) series = [{ frequency, charges: monthTotals(charges), steady: charges.length === 1 }]
    } else {
      basis = 'pattern'
      series = findSeries(charges, CONTRACT_CATEGORIES.has(latest.category))
      if (!series.length) continue
    }

    const end = dataEnd(latest)
    // חשבון דו-חודשי שסומן חודשי לא הופסק: בין חיוב לחיוב הוא רק נראה באיחור
    const alive = series.filter((s) => [s.frequency, arrives].some((f) => f && isAlive(lastOf(s.charges).date, f, end)))
    // סדרה שהופסקה לא נספרת בעלות של היום. אם כולן הופסקו — מציגים מה היה
    const counted = alive.length ? alive : series
    const priceNow = (s: Series) =>
      s.steady ? lastOf(s.charges).amount : sum(s.charges.slice(-6).map((t) => t.amount)) / Math.min(6, s.charges.length)
    const monthlyCost = sum(counted.map((s) => monthlyEquivalent(priceNow(s), s.frequency)))

    // ברמת בית העסק, החיובים המקוריים ולא הסכומים שאוחדו לחודש
    const used = new Set(series.flatMap((s) => s.charges.map((t) => t.id)))
    const merged = series.some((s) => s.charges.some((t) => !charges.includes(t)))
    const evidence = merged ? charges : charges.filter((t) => used.has(t.id))
    const newest = lastOf(evidence)
    const mixed = counted.some((s) => s.frequency !== counted[0].frequency)

    result.push({
      merchantKey,
      merchant: latest.merchant,
      category: latest.category,
      necessity: latest.necessity,
      basis,
      frequency: mixed ? 'monthly' : counted[0].frequency,
      mixed,
      arrives,
      rhythms: counted.map((s) => ({ frequency: s.frequency, dates: s.charges.map((t) => t.chargeDate || t.date).sort() })),
      charges: [...evidence].reverse(),
      months: [...new Set(evidence.map(transactionMonth))].sort(),
      average: sum(counted.map((s) => sum(s.charges.map((t) => t.amount)) / s.charges.length)),
      lastDate: newest.date,
      lastMonth: transactionMonth(newest),
      monthlyCost,
      yearly: monthlyCost * 12,
      steady: counted.every((s) => s.steady),
      rise: alive.map((s) => findRise(s, end)).find(Boolean),
      ended: !alive.length,
    })
  }

  return result.sort((a, b) => b.yearly - a.yearly)
}

/** כמה יורד בכל פעם: 900 ₪ כל חודשיים הם 450 ₪ בחודש */
export const chargeAmount = (r: Pick<Recurring, 'monthlyCost' | 'frequency'>) => r.monthlyCost * MONTHS_PER_PERIOD[r.frequency]

/**
 * החודש שבו ירד החיוב הבא.
 *
 * מה שכבר נקנה ועוד לא ירד מהחשבון הוא החיוב הבא. אחרת סופרים תקופה מהחיוב האחרון,
 * וכשעברו כמה בלי חיוב (קובץ שלא יובא) ממשיכים עד החודש: העבר אינו תחזית.
 */
export function nextCharge(rhythms: Recurring['rhythms'], today: string): string {
  const expected = rhythms.map(({ frequency, dates }) => {
    const known = dates.find((date) => date > today)
    if (known) return cycleMonth(known)
    let month = nextChargeMonth(cycleMonth(dates[dates.length - 1]), frequency)!
    while (month < cycleMonth(today)) month = nextChargeMonth(month, frequency)!
    return month
  })
  return expected.sort()[0]
}

/**
 * למה אי אפשר לדעת לבד:
 *  few    — אותו סכום במרווח קבוע, אבל רק פעמיים
 *  gap    — אותו סכום במרווח קבוע, וחסר חיוב באמצע
 *  varies — מרווח קבוע, וסכום אחר בכל פעם
 *  among  — סכום אחד חוזר במרווח קבוע, לצד קניות אחרות
 *  new    — חיוב ראשון או שני בקטגוריה שהיא בדרך כלל מנוי
 */
export type MaybeReason = 'few' | 'gap' | 'varies' | 'among' | 'new'

/** בית עסק שנראה כמו חיוב קבוע, ואין מספיק כדי לקבוע. ההחלטה של המשתמש */
export interface MaybeRecurring {
  merchantKey: string
  merchant: string
  reason: MaybeReason
  /** התדירות שתירשם אם תאשרו */
  frequency: Frequency
  /** החיובים שנראים קבועים, מהחדש לישן */
  charges: Transaction[]
  /** סכום של חיוב אחד: האחרון כשהוא חוזר על עצמו, והממוצע כשהוא משתנה */
  amount: number
}

/** קטגוריות שכמעט תמיד הן מנוי. בחיוב הראשון הן הרמז היחיד שיש */
const LIKELY_CATEGORIES = new Set<CategoryId>(['subscriptions', 'communication', 'insurance'])
const NEW_DAYS = 45

/**
 * קטגוריות של ביקורים. מי שחוזר לאותה מסעדה פעם בחודש לא התחייב לה, ולכן כאן
 * מרווח קבוע לבדו אינו סימן, וגם לא שתי ארוחות באותו מחיר.
 */
const VISIT_CATEGORIES = new Set<CategoryId>([
  'dining', 'groceries', 'shopping', 'entertainment', 'travel', 'car', 'meals', 'supplies', 'equipment',
])

/** הסימן החזק ביותר לכך שהחיובים (מהישן לחדש) הם התחייבות, או null */
function suspect(
  charges: Transaction[],
  category: CategoryId,
): Pick<MaybeRecurring, 'reason' | 'frequency' | 'charges'> | null {
  const contract = CONTRACT_CATEGORIES.has(category)
  const visits = VISIT_CATEGORIES.has(category)
  const tolerance = contract ? 0.04 : 0.005
  const n = charges.length

  const frequency = readRhythm(datesOf(charges), true)
  if (frequency) {
    const samePrices = charges.slice(1).every((t, i) => samePrice(charges[i], t, tolerance))
    if (samePrices && n >= (visits ? 3 : 2)) return { reason: n === 2 ? 'few' : 'gap', frequency, charges }
    // שלוש קניות במרווח של חודשיים-שלושה הן לרוב צירוף מקרים, ושלוש במרווח של חודש כבר פחות
    const enough = contract ? 2 : frequency === 'monthly' ? 3 : 4
    if (!visits && n >= enough) return { reason: 'varies', frequency, charges }
  }

  const fee = feeAmong(charges, category)
  return fee && { reason: 'among', ...fee }
}

/**
 * בתי עסק שאולי מחייבים באופן קבוע, מהיקר לזול.
 *
 * ‏findRecurring מעדיף לפספס מאשר לקרוא לארוחה מנוי. מה שהוא פספס מחכה כאן לשאלה
 * אחת, ויוצא מהרשימה ברגע שמישהו ענה עליה, בכל אחד מהכיוונים.
 */
export function findMaybeRecurring(
  transactions: Transaction[],
  recurring: Recurring[],
  frequencies: Record<string, Frequency> = {},
): MaybeRecurring[] {
  const known = new Set(recurring.map((r) => r.merchantKey))
  const { groups, dataEnd } = chargesByMerchant(transactions)
  const result: MaybeRecurring[] = []
  for (const [merchantKey, charges] of groups) {
    if (frequencies[merchantKey] || known.has(merchantKey)) continue
    const latest = charges[charges.length - 1]
    const end = dataEnd(latest)
    let guess = suspect(charges, latest.category)
    if (guess && !isAlive(lastOf(guess.charges).date, guess.frequency, end)) guess = null
    if (!guess && LIKELY_CATEGORIES.has(latest.category) && charges.length <= 2 && daysBetween(latest.date, end) <= NEW_DAYS) {
      guess = { reason: 'new', frequency: 'monthly', charges }
    }
    if (!guess) continue
    const recent = guess.charges.slice(-6)
    result.push({
      ...guess,
      merchantKey,
      merchant: latest.merchant,
      charges: [...guess.charges].reverse(),
      amount:
        guess.reason === 'varies'
          ? sum(recent.map((t) => t.amount)) / recent.length
          : lastOf(guess.charges).amount,
    })
  }
  return result.sort(byMonthlyAmount)
}

/** הסדר שבו שואלים: מה שעולה יותר בחודש קודם */
export const byMonthlyAmount = (a: MaybeRecurring, b: MaybeRecurring) =>
  monthlyEquivalent(b.amount, b.frequency) - monthlyEquivalent(a.amount, a.frequency)
