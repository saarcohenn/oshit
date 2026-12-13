import { describe, expect, it } from 'vitest'
import type { Category, ContextNote, Transaction } from '../types'
import { buildCategoryIndex } from './categories'
import { newNote, noteMatches, splitEvents } from './contextNotes'
import { defaultMonth, settledMonths } from './coverage'
import { buildSavings } from './savings'

let next = 0
function tx(merchant: string, date: string, amount: number, patch: Partial<Transaction> = {}): Transaction {
  return {
    id: `s${next++}`,
    card: 'ויזה 0000',
    date,
    chargeDate: date,
    merchant,
    merchantKey: merchant,
    amount,
    originalAmount: amount,
    currency: 'ILS',
    kind: 'רגילה',
    installment: null,
    category: 'dining',
    necessity: 'optional',
    source: 'test.xlsx',
    ...patch,
  } as Transaction
}

const category = (id: string, necessity: Category['necessity'], patch: Partial<Category> = {}): Category => ({
  id, name: id, emoji: '•', color: '#888', necessity, keywords: [], sortOrder: 0, ...patch,
})
const cats = buildCategoryIndex([
  category('groceries', 'mandatory'),
  category('dining', 'optional'),
  category('shopping', 'optional'),
  category('subscriptions', 'optional'),
  category('other', 'semi', { isFallback: true }),
])
const NOW = new Date(2026, 11, 13)
const groceries = { category: 'groceries', necessity: 'mandatory' } as const

/** חודשים רגילים: סופר, ושלוש יציאות למסעדות בכל חודש */
function ordinaryMonths(months = ['2026-09', '2026-10', '2026-11']): Transaction[] {
  return months.flatMap((m, i) => [
    tx('סופר', `${m}-02`, 410 + i, groceries),
    tx('סופר', `${m}-09`, 380 + i * 3, groceries),
    tx('סופר', `${m}-16`, 395 + i * 2, groceries),
    tx('סופר', `${m}-23`, 402 + i * 5, groceries),
    tx('פיצה', `${m}-05`, 100 + i),
    tx('סושי', `${m}-13`, 200 + i * 7),
    tx('קפה', `${m}-27`, 90 + i * 4),
  ])
}

const savings = (transactions: Transaction[], patch: Partial<Parameters<typeof buildSavings>[0]> = {}) =>
  buildSavings({ transactions, notes: [], budgets: [], frequencies: {}, cats, now: NOW, ...patch })

describe('על אילו חודשים מסתמכים', () => {
  it('חודש עתידי שרק התחיל להצטבר אינו הבסיס, וגם לא החודש שנפתח', () => {
    // קניות מדצמבר שיחויבו ב-10 בינואר: בנתונים זה כבר "ינואר 2027"
    const rows = [
      ...ordinaryMonths(['2026-09', '2026-10', '2026-11', '2026-12']),
      ...Array.from({ length: 5 }, (_, i) => tx('קפה', `2026-12-1${i}`, 30, { chargeDate: '2027-01-10' })),
    ]
    expect(settledMonths(rows, NOW)).toEqual(['2026-12', '2026-11', '2026-10', '2026-09'])
    expect(defaultMonth(rows, NOW)).toBe('2026-12')
    expect(savings(rows).months).toEqual(['2026-12', '2026-11', '2026-10'])
  })

  it('החודש הנוכחי נכנס רק כשיש בו בערך מה שיש בחודש רגיל', () => {
    const rows = [...ordinaryMonths(), ...Array.from({ length: 4 }, (_, i) => tx('קפה', `2026-12-0${i + 1}`, 30))]
    expect(settledMonths(rows, NOW)[0]).toBe('2026-11')
  })
})

describe('הצעות החיסכון', () => {
  it('שתי ארוחות במסעדה אינן "מנוי לביטול"', () => {
    const rows = [...ordinaryMonths(), tx('בורגר הפינה', '2026-10-18', 140), tx('בורגר הפינה', '2026-11-21', 140)]
    const report = savings(rows)
    expect(report.ideas.filter((i) => i.kind === 'cancel')).toEqual([])
    const habit = report.ideas.find((i) => i.key === 'habit:dining')!
    expect(habit.evidence.filter((t) => t.merchant === 'בורגר הפינה')).toHaveLength(2)
  })

  it('כל עסקה נספרת בהצעה אחת לכל היותר', () => {
    const rows = [
      ...ordinaryMonths(),
      ...['09', '10', '11'].flatMap((m, month) => [
        tx('Netflix', `2026-${m}-05`, 54.9, { category: 'subscriptions' }),
        ...Array.from({ length: 6 }, (_, i) =>
          tx('קיוסק', `2026-${m}-1${i}`, 18 + i * 3 + month, { category: 'other', necessity: 'semi' }),
        ),
      ]),
    ]
    const report = savings(rows)
    expect(report.ideas.map((i) => i.kind).sort()).toEqual(['cancel', 'habit', 'small'])
    const seen = report.ideas.flatMap((i) => i.evidence.map((t) => t.id))
    expect(new Set(seen).size).toBe(seen.length)
    expect(report.monthlySaving).toBeLessThan(report.monthlyAverage)
  })

  it('חיוב חובה שהתייקר: החיסכון הוא ההפרש בחודש, גם כשהחיוב רבעוני', () => {
    const saved = (months: string[], amounts: number[]) => {
      const bills = months.map((m, i) => tx('חשבון', `${m}-15`, amounts[i], { category: 'communication', necessity: 'mandatory' }))
      return savings([...ordinaryMonths(), ...bills]).ideas.find((i) => i.kind === 'price')?.monthlySaving
    }
    expect(saved(['2026-08', '2026-09', '2026-10', '2026-11'], [50, 50, 65, 65])).toBeCloseTo(15)
    expect(saved(['2026-02', '2026-05', '2026-08', '2026-11'], [300, 300, 300, 330])).toBeCloseTo(10)
  })

  it('החיסכון מהרגל הוא פעמים שלמות כפול הסכום לפעם', () => {
    const habit = savings(ordinaryMonths()).ideas.find((i) => i.key === 'habit:dining')!
    expect(habit.facts.visits).toBe(3)
    expect(habit.facts.cut).toBe(1)
    expect(habit.monthlySaving).toBeCloseTo(habit.facts.ticket!)
    expect(habit.evidence).toHaveLength(9)
  })

  it('חריגה קבועה מתקציב מוצעת לפי התקרה שנקבעה, ולא פעמיים', () => {
    const report = savings(ordinaryMonths(), { budgets: [{ category: 'dining', limit: 200 }] })
    const dining = report.ideas.filter((i) => i.category === 'dining')
    expect(dining).toHaveLength(1)
    expect(dining[0]).toMatchObject({ kind: 'budget', facts: { limit: 200 } })
    expect(dining[0].monthlySaving).toBeCloseTo(dining[0].monthlyCost - 200)
  })

  it('הצעה שנדחתה יוצאת מהסכום ונשמרת בצד', () => {
    const note = newNote({ text: 'המסעדות הן הזמן שלנו', effect: 'dismiss', ref: 'habit:dining', source: 'manual' })
    const report = savings(ordinaryMonths(), { notes: [note] })
    expect(report.ideas).toEqual([])
    expect(report.monthlySaving).toBe(0)
    expect(report.dismissed[0]).toMatchObject({ idea: { key: 'habit:dining' }, note: { id: note.id } })
  })
})

describe('אירוע אינו הרגל', () => {
  const bed = [
    tx('רשת ספות', '2026-11-20', 5200, { category: 'shopping', chargeDate: '2026-12-10' }),
    tx('וילונות', '2026-11-24', 640, { category: 'shopping', chargeDate: '2026-12-10' }),
  ]
  const note: ContextNote = newNote({
    text: 'קנינו ספה וסידרנו את הסלון',
    effect: 'one_time',
    category: 'shopping',
    fromMonth: '2026-11',
    toMonth: '2026-12',
    source: 'manual',
  })

  it('הקשר תופס את הקנייה לפי יום הקנייה או לפי יום החיוב', () => {
    expect(bed.every((t) => noteMatches(note, t))).toBe(true)
    expect(noteMatches({ ...note, fromMonth: '2026-12' }, bed[0])).toBe(true)
    expect(noteMatches({ ...note, fromMonth: '2027-01', toMonth: undefined }, bed[0])).toBe(false)
  })

  it('הקשר בלי קטגוריה ובלי בית עסק הוא הסבר בלבד, ולא מוציא כלום מהחישוב', () => {
    const { everyday, events } = splitEvents(bed, [{ ...note, category: undefined }])
    expect(everyday).toHaveLength(2)
    expect(events).toEqual([])
  })

  it('מה שהאירוע מכסה לא נספר בממוצע, ומוצג לחוד עם הסכום שלו', () => {
    const rows = [...ordinaryMonths(['2026-09', '2026-10', '2026-11', '2026-12']), ...bed]
    const before = savings(rows)
    const after = savings(rows, { notes: [note] })
    expect(after.events).toHaveLength(1)
    expect(after.events[0]).toMatchObject({ note: { id: note.id }, total: 5840 })
    expect(after.monthlyAverage).toBeLessThan(before.monthlyAverage)
  })

  it('קנייה גדולה שקרתה פעם אחת לא נספרת גם בלי הסבר, ומוצגת כדי שיהיה אפשר להסביר', () => {
    const rows = [...ordinaryMonths(['2026-09', '2026-10', '2026-11', '2026-12']), ...bed]
    const report = savings(rows)
    expect(report.oneTimeGuess.map((t) => t.merchant)).toEqual(['רשת ספות'])
    expect(report.ideas.some((i) => i.evidence.some((t) => t.merchant === 'רשת ספות'))).toBe(false)
  })

  it('קנייה שסומנה כחד-פעמית יוצאת מהחישוב', () => {
    const rows = [...ordinaryMonths(), tx('בורגר הפינה', '2026-11-21', 480, { oneOff: true })]
    const report = savings(rows)
    expect(report.events).toMatchObject([{ note: null, total: 480 }])
    expect(report.ideas.flatMap((i) => i.evidence).some((t) => t.merchant === 'בורגר הפינה')).toBe(false)
  })
})
