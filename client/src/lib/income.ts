import type { AccountMovement, ContextNote, Income, Transaction } from '../types'
import { countsAsExpense, countsAsIncome } from '../types'
import { transactionMonth } from './analytics'
import { cycleMonth, getCycleStartDay } from './cycle'
import { activeInMonth, addMonths } from './plan'
import { median } from './recurring'

/**
 * ההכנסות, כפי שהן באמת נכנסות.
 *
 * ההכנסה הוקלדה פעם אחת ומאז לא זזה, גם כשקובץ העו"ש שמיובא כל חודש אומר במדויק
 * כמה נכנס. כאן הקובץ קובע: חודש שהוא מכסה מציג את הסכום שהגיע, וחודש שעוד לא
 * מציג את הסכום הצפוי לפי מה שהגיע קודם. מה שהוקלד נשאר למה שלא מגיע לחשבון הזה,
 * ולחודשים שלפני הקובץ הראשון.
 */

/** 'none' ב-Income.bankKey: ההכנסה הזו לא מגיעה לחשבון, ואין מה לחפש אותה בקובץ */
export const NOT_IN_BANK = 'none'

const MONTH_NAMES = new Set([
  'ינואר', 'פברואר', 'מרץ', 'מרס', 'אפריל', 'מאי', 'יוני', 'יולי', 'אוגוסט', 'ספטמבר', 'אוקטובר', 'נובמבר', 'דצמבר',
])

/**
 * המפתח של מקור הכנסה: התיאור בלי מה שמשתנה מחודש לחודש — מספרי חשבון, תאריכים
 * ושם החודש. "אימונים אוגוסט" ו"אימונים ספטמבר" הם אותו מקור.
 */
export function incomeKey(description: string): string {
  const words = description
    .toLowerCase()
    .replace(/[^\p{L}\s]+/gu, ' ')
    .split(/\s+/)
    .filter((w) => w && !MONTH_NAMES.has(w) && !MONTH_NAMES.has(w.replace(/^[בלמה]/, '')))
  return words.join(' ') || description.trim().toLowerCase()
}

/** זיכויים שאינם הכנסה לפי התיאור שלהם: כסף שלכם שזז, או כסף שצריך להחזיר */
function notIncomeByName(description: string): 'own_transfer' | 'loan' | null {
  if (/ח\.?\s?נוסף|חשבון נוסף|בין חשבונות|העברה עצמית/.test(description)) return 'own_transfer'
  if (/הלוואה|הלואה/.test(description)) return 'loan'
  return null
}

const DAY = 86_400_000
const shiftDays = (iso: string, days: number) => new Date(Date.parse(iso) + days * DAY).toISOString().slice(0, 10)
const monthStart = (month: string) => `${month}-${String(getCycleStartDay()).padStart(2, '0')}`

/**
 * אילו חודשים הקובץ מכסה עד הסוף.
 *
 * ההבדל בין "המשכורת לא הגיעה" ל"הקובץ נגמר לפני המשכורת" הוא ההבדל בין 0 לבין
 * הסכום הצפוי. הטווח של כל ייבוא הוא מהתנועה הראשונה שלו עד האחרונה, וטווחים שנוגעים
 * זה בזה מתאחדים. הבנק נותן לפעמים את אותו שם לכל קובץ, ולכן השם לבדו לא אומר שזה
 * אותו ייבוא, אבל הוא מרשה רווח גדול יותר בין שניים: כך נראה חשבון שקורה בו מעט.
 */
export function accountCoverage(movements: AccountMovement[]): Map<string, 'full' | 'partial'> {
  const files = new Map<string, { file: string; from: string; to: string }>()
  for (const m of movements) {
    if (m.pending) continue
    const key = `${m.sourceFile}|${m.importedAt}`
    const range = files.get(key)
    if (!range) files.set(key, { file: m.sourceFile, from: m.date, to: m.date })
    else {
      if (m.date < range.from) range.from = m.date
      if (m.date > range.to) range.to = m.date
    }
  }
  const ranges: Array<{ file: string; from: string; to: string }> = []
  for (const range of [...files.values()].sort((a, b) => a.from.localeCompare(b.from))) {
    const last = ranges[ranges.length - 1]
    if (last && range.from <= shiftDays(last.to, range.file === last.file ? 20 : 7)) {
      if (range.to > last.to) Object.assign(last, { file: range.file, to: range.to })
    } else ranges.push({ ...range })
  }

  const result = new Map<string, 'full' | 'partial'>()
  for (const { from, to } of ranges) {
    for (let month = cycleMonth(from); month <= cycleMonth(to); month = addMonths(month, 1)) {
      const full = from <= shiftDays(monthStart(month), 6) && to >= shiftDays(monthStart(addMonths(month, 1)), -5)
      if (full || !result.has(month)) result.set(month, full ? 'full' : 'partial')
    }
  }
  return result
}

/** התנועה האחרונה שכבר בוצעה, או '' כשאין */
export const lastDone = (movements: AccountMovement[]) =>
  movements.reduce((last, m) => (!m.pending && m.date > last ? m.date : last), '')

/** מה שמגיע כל חודש עוד לא איחר: חודש מההגעה האחרונה, ועוד כמה ימים של סוף שבוע או חג */
export const notLateYet = (lastArrival: string, until: string) =>
  Date.parse(until) - Date.parse(lastArrival) <= 35 * DAY

export type IncomeExclusion = 'user' | 'own_transfer' | 'loan'

export interface IncomeSource {
  key: string
  /** התיאור האחרון, כפי שהוא בקובץ */
  name: string
  salary: boolean
  /** כמה נכנס בכל חודש */
  byMonth: Map<string, number>
  /** התנועות שמאחורי כל חודש */
  rows: Map<string, AccountMovement[]>
  /** מהחדשה לישנה */
  movements: AccountMovement[]
  /** מגיע כמעט בכל חודש, ולכן אפשר לצפות לו גם בחודש הבא */
  regular: boolean
  /** לא החסיר אף חודש שהקובץ מכסה. בקובץ הראשון, עם חודש אחד, זה כל מה שאפשר לדעת */
  unbroken: boolean
  /** הגיע גם בחודש המלא האחרון, או שעוד לא איחר. משכורת שהפסיקה לא נספרת קדימה */
  alive: boolean
  /** כמה זיכויים מגיעים ממנו בחודש רגיל. שתי משכורות באותו תיאור הן שתי הכנסות */
  perMonth: number
  /** הסכום האופייני: חציון שלושת החודשים האחרונים שבהם הגיע */
  typical: number
  /** למה המקור לא נספר, או null כשהוא נספר */
  excluded: IncomeExclusion | null
  /** ההחלטה "לא הכנסה" של המשתמש, כדי שאפשר יהיה לבטל אותה */
  note?: ContextNote
}

export interface IncomeLine {
  key: string
  name: string
  owner?: string
  amount: number
  /** bank = נכנס בפועל לפי הקובץ · expected = צפוי לפי החודשים הקודמים · typed = הסכום שהוקלד */
  origin: 'bank' | 'expected' | 'typed'
  /** חוזר מדי חודש */
  regular: boolean
  income?: Income
  source?: IncomeSource
}

export interface IncomeBook {
  sources: IncomeSource[]
  coverage: Map<string, 'full' | 'partial'>
  /** הכנסה שהוקלדה → המקור בקובץ שהיא מתארת */
  matches: Map<string, IncomeSource>
  /** ההכנסות שהותאמו לפי הסכום בלבד. המסך שואל אם זה באמת אותו כסף */
  unsure: Set<string>
  lines: (month: string) => IncomeLine[]
  total: (month: string) => number
  /** מה שצפוי להיכנס בחודש רגיל */
  regular: number
  /** התנועה האחרונה בקובץ, או null כשעוד לא יובא קובץ */
  until: string | null
}

/**
 * משכורת שנכנסה ב-31 כי ה-1 יצא בשבת שייכת לחודש הבא. בלי זה חודש אחד מציג שתי
 * משכורות והבא אחריו אפס. שתיים קרובות יותר הן שתי משכורות של אותו חודש.
 */
function monthsOf(movements: AccountMovement[], salary: boolean): Map<string, AccountMovement[]> {
  const rows = new Map<string, AccountMovement[]>()
  for (const m of [...movements].sort((a, b) => a.date.localeCompare(b.date))) {
    const month = cycleMonth(m.date)
    rows.set(month, [...(rows.get(month) ?? []), m])
  }
  if (salary || movements.length >= 3) {
    const typical = median(movements.map((m) => m.amount))
    const ordinary = (m: AccountMovement) => Math.abs(m.amount - typical) <= typical * 0.35
    for (const month of [...rows.keys()].sort()) {
      const pair = rows.get(month)!
      if (pair.length !== 2 || !pair.every(ordinary)) continue
      if (Date.parse(pair[1].date) - Date.parse(pair[0].date) < 24 * DAY) continue
      const next = addMonths(month, 1)
      const previous = addMonths(month, -1)
      if (!rows.has(next) && cycleMonth(shiftDays(pair[1].date, 5)) === next) {
        rows.set(month, [pair[0]])
        rows.set(next, [pair[1]])
      } else if (!rows.has(previous) && cycleMonth(shiftDays(pair[0].date, -5)) === previous) {
        rows.set(month, [pair[1]])
        rows.set(previous, [pair[0]])
      }
    }
  }
  return rows
}

export function incomeSources(movements: AccountMovement[], notes: ContextNote[], linked: Set<string>): IncomeSource[] {
  const coverage = accountCoverage(movements)
  const full = [...coverage].filter(([, status]) => status === 'full').map(([month]) => month).sort()
  const lastFull = full[full.length - 1]
  const until = lastDone(movements)
  const decisions = new Map(notes.filter((n) => n.effect === 'not_income' && n.ref).map((n) => [n.ref!, n]))

  const groups = new Map<string, AccountMovement[]>()
  for (const m of movements) {
    if (!countsAsIncome(m)) continue
    const key = incomeKey(m.description)
    groups.set(key, [...(groups.get(key) ?? []), m])
  }

  return [...groups]
    .map(([key, list]): IncomeSource => {
      const sorted = list.sort((a, b) => b.date.localeCompare(a.date))
      const salary = sorted.some((m) => m.kind === 'salary')
      const rows = monthsOf(sorted, salary)
      const byMonth = new Map([...rows].map(([month, list]) => [month, list.reduce((s, m) => s + m.amount, 0)]))
      const months = [...byMonth.keys()].sort()
      const amounts = months.map((m) => byMonth.get(m)!)
      const typical = median(amounts.slice(-3))

      const possible = full.filter((m) => m >= months[0])
      const arrived = possible.filter((m) => byMonth.has(m)).length
      const steady = amounts.every((a) => Math.abs(a - typical) <= typical * 0.1)
      const note = decisions.get(key)
      return {
        key,
        name: sorted[0].description,
        salary,
        byMonth,
        rows,
        movements: sorted,
        regular:
          salary ||
          (arrived >= 3 && arrived / possible.length >= 0.7) ||
          (arrived === 2 && possible.length === 2 && steady),
        unbroken: full.every((m) => byMonth.has(m)),
        alive: !lastFull || months[months.length - 1] >= lastFull || notLateYet(sorted[0].date, until),
        perMonth: Math.max(1, Math.floor(median([...rows.values()].map((r) => r.length)))),
        typical,
        excluded: note ? 'user' : linked.has(key) ? null : notIncomeByName(sorted[0].description),
        note,
      }
    })
    .sort((a, b) => Number(b.regular) - Number(a.regular) || b.typical - a.typical)
}

const GENERIC_WORDS = new Set(['משכורת', 'שכר', 'הכנסה', 'העברה', 'העברת', 'חשבון', 'בנק', 'salary', 'income'])
const words = (text: string) => incomeKey(text).split(' ').filter((w) => w.length >= 3 && !GENERIC_WORDS.has(w))
const isSalaryName = (name: string) => /משכורת|שכר עבודה|salary|paycheck|wage/i.test(name)
/** הכנסה ששמה אומר שהיא לא משכורת */
const isOtherIncome = (name: string) =>
  /דירה|שכירות|קצבה|קצבת|קצבאות|גמלה|גמלאות|קופת גמל|פנסי|מי?לג[הת]|מזונות|דיבידנד|ריבית|\b(?:rent|rental|pension|allowance|dividends?|interest)\b/i.test(name)

/** תוספת שהמעסיק משלם: "משכורת 13" (לא 13/11, שהוא תאריך), בונוס, מענק */
const isBonus = (name: string) => /(?<![\d/.])1[34](?!\d|[/.-]\d)|בונוס|מענק|\b(?:bonus|grant)\b/i.test(name)
/** כסף שבא נוסף על המשכורת, ואינו היא */
const isExtra = (name: string) => isBonus(name) || /מתנה|החזר|פיצוי|\b(?:gift|refund)\b/i.test(name)

const ownerOf = (income: Income) => (income.owner ?? '').trim().toLowerCase()
/** שתי רשומות עם אותו שם ואותו בעלים הן אותה הכנסה. בלי בעלים "משכורת" יכולה להיות של כל אחד */
const isSameIncome = (a: Income, b: Income) =>
  !!ownerOf(a) && ownerOf(a) === ownerOf(b) && incomeKey(a.name) === incomeKey(b.name) && isExtra(a.name) === isExtra(b.name)

/** המרחק בין שני סכומים: 0 = אותו סכום, 1 = אין מה להשוות */
const gapOf = (a: number, b: number) => (a > 0 && b > 0 ? Math.abs(a - b) / Math.max(a, b) : 1)
/** עד כאן זה אותו סכום, שהוקלד בלי האגורות */
const EXACT = 0.02
/** עד כאן כנראה, ולכן נספר פעם אחת ושואלים */
const NEAR = 0.05
/** עד כאן זו אותה הכנסה שהסכום שלה זז, כשגם השם אומר את זה */
const CLOSE = 0.3

const sharesWord = (income: Income, source: IncomeSource) => {
  const known = words(source.name)
  return words(income.name).some((w) => known.includes(w))
}
const isPlainSalary = (income: Income, source: IncomeSource) =>
  source.salary && isSalaryName(income.name) && !isExtra(income.name)

/** המרחק מהסכום של המקור בחודש רגיל, או מאחד הזיכויים שלו כשיש בו כמה */
function nearest(income: Income, source: IncomeSource): number {
  const single = source.perMonth > 1 ? source.movements.slice(0, source.perMonth * 3).map((m) => m.amount) : []
  return Math.min(...[source.typical, ...single].map((amount) => gapOf(income.amount, amount)))
}

/** כמה סביר שההכנסה הקבועה שהוקלדה היא המקור הזה. 0 = לא */
function likeness(income: Income, source: IncomeSource): number {
  const gap = nearest(income, source)
  const named = sharesWord(income, source)
  const salaries = source.salary && isSalaryName(income.name)
  // זיכוי שלא מגיע בכל חודש הוא אותה הכנסה רק כשגם השם וגם הסכום אומרים את זה
  if (!source.regular && !(named && gap <= 0.5)) return 0
  if (!named && !(salaries && (gap <= CLOSE || !income.amount)) && gap > NEAR) return 0
  // מי שהחליף עבודה התכוון למשכורת שעדיין נכנסת
  return (named ? 3 : 0) + (salaries ? 2 : 0) + (source.alive ? 1 : 0) + (1 - gap) * 3
}

/**
 * אולי אותה הכנסה, בשם שלא כתוב בקובץ: "נועה, 17,000" מול משכורת של 19,000. משכורת
 * יכולה להיות רחוקה עד כדי חצי, כי יש מי שהקליד שורה אחת לשתי המשכורות.
 */
function maybeSame(income: Income, source: IncomeSource): number {
  if (!source.alive) return 0
  const gap = nearest(income, source)
  // מהקובץ הראשון, עם חודש אחד, אי אפשר לדעת מה קבוע. אותו סכום בדיוק הוא הסימן היחיד
  if (!source.regular) return source.unbroken && gap <= EXACT ? 1 - gap : 0
  return gap <= (source.salary ? 0.55 : 0.25) ? 1 - gap : 0
}

/** סכום שמי שהקליד הכנסה לחודש אחד יכול היה להתכוון אליו */
interface Offer {
  amount: number
  /** מה נתפס כשהסכום נבחר, כדי שאותו כסף לא יתאר שתי הכנסות */
  uses: string[]
  /** כל מה שהגיע מהמקור בחודש, ולכן ההכנסה נותנת לשורה שלו את שמה */
  whole: boolean
  /** usual, extra = בונוס שנכנס בתוך ההעברה של המשכורת: מה שרגיל בה, ומה שמעליו. expected = עוד לא הגיע */
  part?: 'usual' | 'extra' | 'expected'
}

/** מה נכנס מהמקור בחודש, על כל הדרכים להקליד אותו */
function offersIn(source: IncomeSource, month: string): Offer[] {
  const rows = source.rows.get(month)
  const total = source.byMonth.get(month)
  if (!rows || !total) return []
  const uses = rows.map((r) => r.id)
  const offers: Offer[] = [{ amount: total, uses, whole: true }]
  if (rows.length > 1) offers.push(...rows.map((r) => ({ amount: r.amount, uses: [r.id], whole: false })))

  const others = [...source.byMonth].filter(([m]) => m !== month).sort(([a], [b]) => a.localeCompare(b))
  const before = others.filter(([m]) => m < month).slice(-3)
  const usual = median((before.length ? before : others.slice(0, 3)).map(([, amount]) => amount))
  if (source.regular && usual && total > usual && rows.length <= source.perMonth) {
    offers.push({ amount: usual, uses, whole: true, part: 'usual' })
    offers.push({ amount: total - usual, uses: [`${source.key}|${month}`], whole: false, part: 'extra' })
  }
  return offers
}

/** השם שהוקלד אומר בעצמו שזה המקור */
const isNamed = (income: Income, source: IncomeSource) => sharesWord(income, source) || isPlainSalary(income, source)

/**
 * כמה סביר שמה שהוקלד לחודש אחד הוא מה שהמקור הביא בו. 0 = לא
 *
 * מי שמקליד סכום לחודש מסוים יודע כמה נכנס, ולכן הסכום צריך להיות כמעט זהה. מותר לו
 * להיות רחוק יותר כשהשם מסכים, ועוד יותר כשכבר ידוע של מי הרשומה (known).
 */
function claim(income: Income, source: IncomeSource, { amount, part }: Offer, known: boolean): number {
  const named = isNamed(income, source)
  // בונוס בגובה משכורת, בחודש שעוד אין עליו קובץ, אינו המשכורת עצמה
  if (part === 'expected' && source.salary && isExtra(income.name)) return 0
  if (part === 'usual' && !known && !named) return 0
  // משכורת זזה קצת מחודש לחודש. רק קפיצה של ממש היא כסף שמישהו הקליד בשם אחר
  if (part === 'extra' && !named && !isBonus(income.name) && amount < source.typical * 0.15) return 0
  const gap = gapOf(income.amount, amount)
  const allowed =
    part === 'extra' ? (isBonus(income.name) ? CLOSE : NEAR) : known ? CLOSE : named ? 2 * NEAR : part === 'expected' ? EXACT : NEAR
  if (gap > allowed) return 0
  const exact = gap <= EXACT && part !== 'usual' && part !== 'expected'
  return (
    (exact ? 10 : 0) +
    (known ? 3 : 0) +
    (sharesWord(income, source) ? 3 : 0) +
    (isPlainSalary(income, source) ? 2 : 0) +
    (1 - gap) * 3
  )
}

/** ההתאמה נשענת על הסכום בלבד, או שהסכום רק קרוב. נספרת פעם אחת, והמסך שואל */
function isGuess(income: Income, source: IncomeSource, { amount, part }: Offer): boolean {
  const gap = gapOf(income.amount, amount)
  // גם המשכורת שמתחת לבונוס זזה קצת, ולכן ההפרש הוא אף פעם לא בדיוק הבונוס
  if (part === 'extra') return gap > 2 * NEAR || !(isBonus(income.name) || isNamed(income, source))
  return gap > EXACT || (part === 'expected' && !isNamed(income, source))
}

/**
 * האם עוד אפשר לצפות למקור בחודש שהוא לא הגיע בו, או שהקובץ כבר אומר שלא הגיע.
 *
 * גם חודש שהקובץ מכסה כמעט כולו לא תמיד אומר: מי שמקבל משכורת ב-9 ומייבא ב-5 היה רואה
 * הכנסה של אפס עד הייבוא הבא.
 */
function whenExpected(movements: AccountMovement[], coverage: Map<string, 'full' | 'partial'>) {
  const until = lastDone(movements)
  const from = movements.reduce((first, m) => (!m.pending && (!first || m.date < first) ? m.date : first), '')
  const dayOf = (date: string) => Date.parse(date) - Date.parse(monthStart(cycleMonth(date)))
  return (source: IncomeSource, month: string): boolean => {
    if (source.byMonth.has(month)) return false
    if (coverage.get(month) !== 'full') return true
    const startsAfterIt = cycleMonth(from) === month && median(source.movements.map((m) => dayOf(m.date))) < dayOf(from)
    const [latest] = source.movements
    const notYet = [...source.byMonth.keys()].every((m) => m < month) && notLateYet(latest.date, until)
    return startsAfterIt || notYet
  }
}

/**
 * מה שהוקלד מול מה שבקובץ: איזו הכנסה היא איזה מקור.
 *
 * בלי ההתאמה הזו המשכורת נספרת פעמיים: פעם כמו שהוקלדה ופעם כמו שנכנסה. אותה משכורת
 * יכולה להופיע שלוש פעמים: כקבועה, כסכום שהוקלד לחודש עצמו, ובקובץ. לכן לכל מקור יש
 * בכל חודש שורה אחת, ומי שמתאר אותה הוא קודם כול מה שהוקלד לאותו חודש (monthly) ורק
 * אחריו מה שהוקלד לכל החודשים (always). בחירה של המשתמש (bankKey) קודמת לכול.
 *
 * התאמה שנשענת רק על הסכום נחשבת גם היא, כי הכנסה כפולה היא הטעות היקרה יותר, אבל
 * היא נרשמת ב-unsure והמסך שואל עליה.
 */
function matchIncomes(
  incomes: Income[],
  sources: IncomeSource[],
  isExpected: (source: IncomeSource, month: string) => boolean,
) {
  const matches = new Map<string, IncomeSource>()
  const unsure = new Set<string>()
  /** יותר מאחת רק כשמגיעות מהמקור כמה הכנסות, כמו בני זוג שהבנק כותב על שניהם "משכורת" */
  const always = new Map<string, Income[]>()
  const monthly = new Map<string, Income>()
  const slot = (source: IncomeSource, month: string) => `${source.key}|${month}`
  const usable = sources.filter((s) => !s.excluded)
  const fits = (income: Income, source: IncomeSource) => !(source.salary && isOtherIncome(income.name))
  const chosen = (income: Income) => (income.bankKey ? sources.find((s) => s.key === income.bankKey) : undefined)
  const fixed = incomes.filter((i) => i.kind === 'recurring')
  const dated = incomes.filter((i): i is Income & { month: string } => i.kind !== 'recurring' && !!i.month)

  const takeAlways = (income: Income, source: IncomeSource) => {
    const others = always.get(source.key) ?? []
    const together = [...others, income].reduce((s, i) => s + i.amount, 0)
    const room = !others.length || (others.length < source.perMonth && together <= source.typical * 1.1)
    if (matches.has(income.id) || !room) return false
    matches.set(income.id, source)
    always.set(source.key, [...others, income])
    return true
  }
  // שתי הכנסות שנבחר להן אותו מקור הן אותו כסף: הראשונה נותנת לו שם, והשנייה לא נוספת
  for (const income of fixed) {
    const source = chosen(income)
    if (!source) continue
    matches.set(income.id, source)
    if (!always.has(source.key)) always.set(source.key, [income])
  }
  for (const income of dated) {
    const source = chosen(income)
    if (!source) continue
    matches.set(income.id, source)
    if (!monthly.has(slot(source, income.month))) monthly.set(slot(source, income.month), income)
  }

  /* ---------- מה שהוקלד לחודש, מול מה שנכנס בו ---------- */
  const used = new Set<string>()
  const takeMonth = (known: (income: Income, source: IncomeSource) => boolean, expected: boolean) =>
    dated
      .filter((income) => !income.bankKey && !matches.has(income.id))
      .flatMap((income) =>
        usable.filter((source) => fits(income, source)).flatMap((source) => {
          const offers: Offer[] =
            expected && source.regular && isExpected(source, income.month)
              ? [{ amount: source.typical, uses: [], whole: true, part: 'expected' }]
              : offersIn(source, income.month)
          const isKnown = known(income, source)
          return offers.map((offer) => ({ income, source, offer, isKnown, score: claim(income, source, offer, isKnown) }))
        }),
      )
      .filter((o) => o.score > 0)
      .sort((a, b) => b.score - a.score)
      .forEach(({ income, source, offer, isKnown }) => {
        const place = slot(source, income.month)
        if (matches.has(income.id) || offer.uses.some((id) => used.has(id)) || (offer.whole && monthly.has(place))) return
        matches.set(income.id, source)
        for (const id of offer.uses) used.add(id)
        if (offer.whole) monthly.set(place, income)
        if (!isKnown && isGuess(income, source, offer)) unsure.add(income.id)
      })
  takeMonth(() => false, false)

  /* ---------- מה שהוקלד לכל החודשים ---------- */
  const told = (source: IncomeSource) => dated.filter((i) => matches.get(i.id) === source)
  /** המקור כבר ידוע כהכנסה של מישהו אחר */
  const isOthers = (income: Income, source: IncomeSource) => {
    const owners = told(source).map(ownerOf).filter(Boolean)
    return !!ownerOf(income) && owners.length > 0 && !owners.includes(ownerOf(income))
  }
  const pair = (rule: (income: Income, source: IncomeSource) => number) =>
    fixed
      .filter((income) => !income.bankKey)
      .flatMap((income) =>
        usable
          .filter((source) => fits(income, source) && !isOthers(income, source))
          .map((source) => ({ income, source, score: rule(income, source) })),
      )
      .filter((o) => o.score > 0)
      .sort((a, b) => b.score - a.score)
      .filter(({ income, source }) => takeAlways(income, source))
  pair(likeness)
  for (const { income } of pair(maybeSame)) unsure.add(income.id)

  /* ---------- ומה שהוקלד לחודש שעוד אין עליו קובץ, של מי שכבר זוהה ---------- */
  const tellers = new Map(usable.map((s) => [s.key, [...told(s), ...(always.get(s.key) ?? [])]]))
  const isKnown = (income: Income, source: IncomeSource) =>
    tellers.get(source.key)!.some((t) => t !== income && !unsure.has(t.id) && isSameIncome(t, income))
  // סכום שהוקלד בעיגול, של מי שכבר ידוע שזה המקור שלו, אינו שאלה
  for (const income of dated) if (unsure.has(income.id) && isKnown(income, matches.get(income.id)!)) unsure.delete(income.id)
  takeMonth(isKnown, true)

  return {
    matches,
    unsure,
    alwaysOf: (source: IncomeSource) => always.get(source.key) ?? [],
    monthlyOf: (source: IncomeSource, month: string) => monthly.get(slot(source, month)),
  }
}

export function readIncome(incomes: Income[], movements: AccountMovement[], notes: ContextNote[]): IncomeBook {
  const linked = new Set(incomes.map((i) => i.bankKey).filter((k): k is string => !!k && k !== NOT_IN_BANK))
  const sources = incomeSources(movements, notes, linked)
  const coverage = accountCoverage(movements)
  const isExpected = whenExpected(movements, coverage)
  const { matches, unsure, alwaysOf, monthlyOf } = matchIncomes(incomes, sources, isExpected)
  const firstCovered = [...coverage.keys()].sort()[0]

  /** השם שניתן למקור בחודש אחד נשאר עליו גם בחודשים שבהם לא הוקלד כלום */
  const names = new Map<string, Income>()
  for (const income of [...incomes].sort((a, b) => (a.month ?? '').localeCompare(b.month ?? ''))) {
    const source = matches.get(income.id)
    if (!source || !income.month || unsure.has(income.id) || monthlyOf(source, income.month) !== income) continue
    // שני זיכויים מאותו גורם יכולים להיות שני דברים שונים, אלא אם המקור קבוע או נבחר ביד
    if (source.regular || income.bankKey) names.set(source.key, income)
  }

  /** לצפות לסכום הרגיל של המקור בחודש שהקובץ עוד לא אומר עליו כלום */
  const expects = (source: IncomeSource, month: string) =>
    source.regular && source.alive && !!firstCovered && month >= firstCovered && isExpected(source, month)

  /** מתי הסכום שהוקלד לכל החודשים עוד קובע: לפני הקובץ הראשון, ובזיכוי לא סדיר עד שהקובץ של החודש מגיע */
  const typedCounts = (source: IncomeSource, month: string) =>
    !!firstCovered && (month < firstCovered || (!source.regular && source.alive && coverage.get(month) !== 'full'))

  /** השורה של המקור בחודש: מה שנכנס, ואם עוד לא נכנס אז מה שהוקלד או מה שצפוי */
  const lineOf = (source: IncomeSource, month: string): IncomeLine | null => {
    const once = monthlyOf(source, month)
    const [fixed, ...more] = alwaysOf(source)
    const income = once ?? fixed
    const teller = income ?? names.get(source.key)
    const base = {
      key: income?.id ?? source.key,
      name: teller?.name || source.name,
      owner: teller?.owner || undefined,
      regular: source.regular || !!fixed,
      income,
      source,
    }
    // הזיכויים של שני בני הזוג הם שורה אחת, והיא נקראת על שם שניהם
    const all =
      once || !more.length
        ? base
        : { ...base, name: namesOf([fixed, ...more], 'name') || source.name, owner: namesOf([fixed, ...more], 'owner') || undefined }
    const actual = source.byMonth.get(month)
    if (actual) return { ...all, amount: actual, origin: 'bank' }
    if (once) return { ...base, amount: once.amount, origin: 'typed' }
    if (expects(source, month)) return { ...all, amount: source.typical, origin: 'expected' }
    if (fixed && typedCounts(source, month) && activeInMonth(fixed, month)) return { ...base, amount: fixed.amount, origin: 'typed' }
    return null
  }

  /** מה שהוקלד לחודש עצמו מחליף בו את ההכנסה הקבועה של אותו אדם באותו שם */
  const replaced = (income: Income, month: string) =>
    income.kind === 'recurring' &&
    incomes.some((o) => o.kind !== 'recurring' && o.month === month && isSameIncome(o, income) && gapOf(o.amount, income.amount) <= CLOSE)

  /** הכנסה שנייה מאותו מקור, בחודש שיש עליו רק מה שהוקלד: כל אחת נספרת לעצמה */
  const countsAlone = (income: Income, source: IncomeSource, month: string) =>
    alwaysOf(source).indexOf(income) > 0 && lineOf(source, month)?.origin === 'typed' && !monthlyOf(source, month)

  const lines = (month: string): IncomeLine[] => {
    const result: IncomeLine[] = []
    const fromBank = new Map(sources.filter((s) => !s.excluded).map((s) => [s.key, lineOf(s, month)]))
    for (const income of incomes) {
      const source = matches.get(income.id)
      if (source && !source.excluded) {
        const line = fromBank.get(source.key)
        if (line?.income === income) {
          result.push(line)
          fromBank.delete(source.key)
          continue
        }
        if (!countsAlone(income, source, month)) continue
      }
      if (!activeInMonth(income, month) || replaced(income, month)) continue
      const { id: key, name, owner, amount } = income
      result.push({ key, name, owner: owner || undefined, amount, origin: 'typed', regular: income.kind === 'recurring', income })
    }
    for (const line of fromBank.values()) if (line) result.push(line)
    return result
  }

  const regular =
    incomes
      .filter((i) => i.kind === 'recurring' && !matches.has(i.id) && !i.toMonth)
      .reduce((s, i) => s + i.amount, 0) +
    sources
      .filter((s) => s.regular && s.alive && !s.excluded)
      .reduce((s, source) => s + source.typical, 0)

  const total = (month: string) => lines(month).reduce((s, l) => s + l.amount, 0)
  return { sources, coverage, matches, unsure, lines, total, regular, until: lastDone(movements) || null }
}

/** "דנה, יוני": השמות או הבעלים של כמה הכנסות, כל אחד פעם אחת */
const namesOf = (incomes: Income[], field: 'name' | 'owner') =>
  [...new Set(incomes.map((i) => (i[field] ?? '').trim()).filter(Boolean))].join(', ')

/** השורה שכבר סופרת את ההכנסה הזו בחודש, כשהיא עצמה לא מופיעה בו */
export function countedIn(income: Income, lines: IncomeLine[], book: IncomeBook): IncomeLine | undefined {
  const source = book.matches.get(income.id)
  return lines.find((l) => l.income !== income && ((source && l.source === source) || (l.income && isSameIncome(l.income, income))))
}

/**
 * מה שיצא מהחשבון ישירות ולא דרך הכרטיס: שכירות בהוראת קבע, עמלות, מזומן.
 *
 * ברגע שההכנסה מגיעה מהקובץ, גם הצד השני שלו חייב להיספר — אחרת "נשאר בסוף החודש"
 * סופר את המשכורת ולא את השכירות.
 */
export function directExpenses(movements: AccountMovement[], transactions: Transaction[]): Map<string, number> {
  const twins = enteredByHand(movements, transactions)
  const result = new Map<string, number>()
  for (const m of movements) {
    if (!countsAsExpense(m) || twins.has(m.id)) continue
    const month = cycleMonth(m.date)
    result.set(month, (result.get(month) ?? 0) + Math.abs(m.amount))
  }
  return result
}

/** תנועות שכבר נרשמו ידנית: אותו חודש ואותו סכום הם אותו תשלום, ולא נספרים פעמיים */
export const enteredByHand = (movements: AccountMovement[], transactions: Transaction[]): Set<string> =>
  new Set(typedTwins(movements, transactions).keys())

/** לכל תנועה כזו, התשלום שנרשם */
export function typedTwins(movements: AccountMovement[], transactions: Transaction[]): Map<string, Transaction> {
  const manual = transactions.filter((t) => t.manual)
  const used = new Set<string>()
  const result = new Map<string, Transaction>()
  for (const m of movements) {
    if (!countsAsExpense(m)) continue
    const month = cycleMonth(m.date)
    const amount = Math.abs(m.amount)
    const twin = manual.find(
      (t) => !used.has(t.id) && transactionMonth(t) === month && Math.abs(t.amount - amount) <= Math.max(2, amount * 0.03),
    )
    if (!twin) continue
    used.add(twin.id)
    result.set(m.id, twin)
  }
  return result
}
