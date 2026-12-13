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
 * הסכום הצפוי. הטווח של כל קובץ הוא מהתנועה הראשונה שלו עד האחרונה, וטווחים שנוגעים
 * זה בזה מתאחדים.
 */
export function accountCoverage(movements: AccountMovement[]): Map<string, 'full' | 'partial'> {
  const files = new Map<string, { from: string; to: string }>()
  for (const m of movements) {
    if (m.pending) continue
    const range = files.get(m.sourceFile)
    if (!range) files.set(m.sourceFile, { from: m.date, to: m.date })
    else {
      if (m.date < range.from) range.from = m.date
      if (m.date > range.to) range.to = m.date
    }
  }
  const ranges: Array<{ from: string; to: string }> = []
  for (const range of [...files.values()].sort((a, b) => a.from.localeCompare(b.from))) {
    const last = ranges[ranges.length - 1]
    if (last && range.from <= shiftDays(last.to, 7)) {
      if (range.to > last.to) last.to = range.to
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
  /** הגיע גם בחודש המלא האחרון. משכורת שהפסיקה לא נספרת קדימה */
  alive: boolean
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
  lines: (month: string) => IncomeLine[]
  total: (month: string) => number
  /** מה שצפוי להיכנס בחודש רגיל */
  regular: number
  /** התנועה האחרונה בקובץ, או null כשעוד לא יובא קובץ */
  until: string | null
}

/**
 * משכורת שנכנסה ב-31 כי ה-1 יצא בשבת שייכת לחודש הבא. בלי זה חודש אחד מציג שתי
 * משכורות והבא אחריו אפס.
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
        alive: !lastFull || months[months.length - 1] >= lastFull,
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

/** כמה סביר שההכנסה שהוקלדה היא המקור הזה. 0 = לא */
function likeness(income: Income, source: IncomeSource): number {
  const gap = income.amount > 0 ? Math.abs(income.amount - source.typical) / Math.max(income.amount, source.typical) : 1
  const sourceWords = words(source.name)
  const named = words(income.name).some((w) => sourceWords.includes(w))
  const salaries = source.salary && isSalaryName(income.name)
  if (!named && !(salaries && (gap <= 0.5 || !income.amount)) && gap > 0.05) return 0
  return (named ? 3 : 0) + (salaries ? 2 : 0) + (1 - gap) * 3
}

/**
 * איזו הכנסה שהוקלדה היא איזה מקור בקובץ.
 *
 * בלי ההתאמה הזו המשכורת נספרת פעמיים: פעם כמו שהוקלדה ופעם כמו שנכנסה. בחירה של
 * המשתמש (bankKey) קודמת לכול, וכל מקור מתאים להכנסה אחת לכל היותר.
 */
function matchIncomes(incomes: Income[], sources: IncomeSource[]): Map<string, IncomeSource> {
  const result = new Map<string, IncomeSource>()
  const taken = new Set<string>()
  for (const income of incomes) {
    const source = income.bankKey ? sources.find((s) => s.key === income.bankKey) : undefined
    if (!source || taken.has(source.key)) continue
    result.set(income.id, source)
    taken.add(source.key)
  }

  const options = incomes
    .filter((i) => !i.bankKey && i.kind === 'recurring')
    .flatMap((income) =>
      sources
        .filter((s) => s.regular && !s.excluded)
        .map((source) => ({ income, source, score: likeness(income, source) })),
    )
    .filter((o) => o.score > 0)
    .sort((a, b) => b.score - a.score)
  for (const { income, source } of options) {
    if (result.has(income.id) || taken.has(source.key)) continue
    result.set(income.id, source)
    taken.add(source.key)
  }
  return result
}

export function readIncome(incomes: Income[], movements: AccountMovement[], notes: ContextNote[]): IncomeBook {
  const linked = new Set(incomes.map((i) => i.bankKey).filter((k): k is string => !!k && k !== NOT_IN_BANK))
  const sources = incomeSources(movements, notes, linked)
  const coverage = accountCoverage(movements)
  const matches = matchIncomes(incomes, sources)
  const firstCovered = [...coverage.keys()].sort()[0]
  const matchedKeys = new Set([...matches.values()].map((s) => s.key))

  /** מה לצפות מהמקור בחודש שהקובץ עוד לא מכסה */
  const expects = (source: IncomeSource, month: string) =>
    source.regular && source.alive && !!firstCovered && month >= firstCovered && coverage.get(month) !== 'full'

  /** הכנסה חד-פעמית שהוקלדה וגם נכנסה לחשבון באותו חודש היא אותו כסף */
  const alreadyInBank = (income: Income, month: string) =>
    income.bankKey !== NOT_IN_BANK &&
    sources.some(
      (s) =>
        !s.excluded &&
        !matchedKeys.has(s.key) &&
        s.movements.some((m) => cycleMonth(m.date) === month && Math.abs(m.amount - income.amount) <= income.amount * 0.02),
    )

  const lines = (month: string): IncomeLine[] => {
    const result: IncomeLine[] = []
    for (const income of incomes) {
      const base = { key: income.id, name: income.name, owner: income.owner || undefined, regular: income.kind === 'recurring', income }
      const source = matches.get(income.id)
      if (source && !source.excluded) {
        const actual = source.byMonth.get(month)
        if (actual) result.push({ ...base, source, amount: actual, origin: 'bank' })
        else if (expects(source, month)) result.push({ ...base, source, amount: source.typical, origin: 'expected' })
        else if (firstCovered && month < firstCovered && activeInMonth(income, month)) {
          result.push({ ...base, source, amount: income.amount, origin: 'typed' })
        }
        continue
      }
      if (!activeInMonth(income, month)) continue
      if (income.kind === 'oneoff' && alreadyInBank(income, month)) continue
      result.push({ ...base, amount: income.amount, origin: 'typed' })
    }
    for (const source of sources) {
      if (source.excluded || matchedKeys.has(source.key)) continue
      const base = { key: source.key, name: source.name, regular: source.regular, source }
      const actual = source.byMonth.get(month)
      if (actual) result.push({ ...base, amount: actual, origin: 'bank' })
      else if (expects(source, month)) result.push({ ...base, amount: source.typical, origin: 'expected' })
    }
    return result
  }

  const regular =
    incomes
      .filter((i) => i.kind === 'recurring' && !matches.has(i.id) && !i.toMonth)
      .reduce((s, i) => s + i.amount, 0) +
    sources
      .filter((s) => s.regular && s.alive && !s.excluded)
      .reduce((s, source) => s + source.typical, 0)

  const until = movements.reduce<string | null>((last, m) => (m.pending || (last && m.date <= last) ? last : m.date), null)
  return { sources, coverage, matches, lines, total: (month) => lines(month).reduce((s, l) => s + l.amount, 0), regular, until }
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
export function enteredByHand(movements: AccountMovement[], transactions: Transaction[]): Set<string> {
  const manual = transactions.filter((t) => t.manual)
  const used = new Set<string>()
  const result = new Set<string>()
  for (const m of movements) {
    if (!countsAsExpense(m)) continue
    const month = cycleMonth(m.date)
    const amount = Math.abs(m.amount)
    const twin = manual.find(
      (t) => !used.has(t.id) && transactionMonth(t) === month && Math.abs(t.amount - amount) <= Math.max(2, amount * 0.03),
    )
    if (!twin) continue
    used.add(twin.id)
    result.add(m.id)
  }
  return result
}
