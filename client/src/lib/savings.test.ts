import { describe, expect, it } from 'vitest'
import type { Category, ContextNote, Transaction } from '../types'
import { buildCategoryIndex } from './categories'
import { newNote, noteMatches, repeatingRows, splitEvents } from './contextNotes'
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
  category('utilities', 'mandatory'),
  category('communication', 'mandatory'),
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

  it('קובץ שמתחיל באמצע חודש חיוב: החודש הראשון חלקי, ולא מוריד את הממוצע', () => {
    const start = [tx('סופר', '2026-08-28', 400, groceries), tx('פיצה', '2026-08-30', 90), tx('קפה', '2026-08-31', 40)]
    const rows = [...start, ...ordinaryMonths()]
    expect(settledMonths(rows, NOW)).toEqual(['2026-11', '2026-10', '2026-09'])
    // כשאין אחר, הוא מה שיש
    expect(settledMonths(start, NOW)).toEqual(['2026-08'])
    // חודש ראשון קצת רגוע מהאחרים הוא חודש מלא
    expect(settledMonths([...ordinaryMonths().slice(2)], NOW)).toContain('2026-09')
  })
})

describe('חשבון שלא מגיע בכל חודש', () => {
  const bill = (months: string[], patch: Partial<Transaction> = {}) =>
    months.map((m) => tx('תאגיד המים אלון', `${m}-06`, 240, { category: 'utilities', necessity: 'mandatory', ...patch }))

  it('נספר לפי חלקו בחודש, ולא לפי מספר החיובים שנפלו בחודשים שנבדקים', () => {
    const base = ordinaryMonths(['2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11'])
    // שניים מתוך שלושת החודשים, או רק אחד
    for (const months of [['2026-05', '2026-07', '2026-09', '2026-11'], ['2026-06', '2026-08', '2026-10']]) {
      const report = savings([...base, ...bill(months)])
      expect(report.averages.utilities).toBeCloseTo(120)
      expect(report.monthlyAverage).toBeCloseTo(savings(base).monthlyAverage + 120)
    }
  })

  it('ביטוח שנתי שירד עכשיו לא נראה כמו שליש ממנו בכל חודש', () => {
    const yearly = ['2025-10-12', '2026-10-13'].map((d) => tx('מבטח לדוגמה', d, 1800, { category: 'utilities', necessity: 'mandatory' }))
    expect(savings([...ordinaryMonths(), ...yearly]).averages.utilities).toBeCloseTo(150)
  })

  it('תקציב שעומדים בו בממוצע אינו חריגה, והחיובים מופיעים בין הקניות של מי שחורג', () => {
    const rows = [...ordinaryMonths(), ...bill(['2026-05', '2026-07', '2026-09', '2026-11'])]
    expect(savings(rows, { budgets: [{ category: 'utilities', limit: 130 }] }).ideas.filter((i) => i.kind === 'budget')).toEqual([])
    const extra = ['2026-09-03', '2026-09-24', '2026-10-09', '2026-11-04', '2026-11-27'].map((d, i) =>
      tx(`כלי בית ${i}`, d, [120, 130, 270, 140, 160][i], { category: 'utilities', necessity: 'mandatory' }),
    )
    const [over] = savings([...rows, ...extra], { budgets: [{ category: 'utilities', limit: 300 }] }).ideas.filter((i) => i.kind === 'budget')
    // 250, 270 ו-300 בקניות, ועוד 120 בכל חודש על המים
    expect(over).toMatchObject({ monthlyCost: 390, facts: { over: 3, months: 3 } })
    expect(over.evidence.filter((t) => t.merchant === 'תאגיד המים אלון').map((t) => t.date)).toEqual(['2026-11-06', '2026-09-06'])
  })

  it('על חיובים קבועים ותשלומים שכבר נפרסו אין מה לצמצם', () => {
    const policy = ['09', '10', '11'].map((m) => tx('מבטח לדוגמה', `2026-${m}-02`, 400, { category: 'utilities', necessity: 'mandatory' }))
    const oven = ['09', '10', '11'].map((m, i) =>
      tx('תנור', '2026-09-14', 150, { chargeDate: `2026-${m}-10`, category: 'utilities', installment: { current: i + 1, total: 10 } }),
    )
    const over = (rows: Transaction[]) =>
      savings([...ordinaryMonths(), ...policy, ...oven, ...rows], { budgets: [{ category: 'utilities', limit: 100 }] }).ideas.filter((i) => i.kind === 'budget')
    expect(over([])).toEqual([])
    const shops = ['2026-09-20', '2026-10-05', '2026-11-28'].map((d, i) => tx(`חומרי בניין ${i}`, d, 200 + i * 40, { category: 'utilities' }))
    const [idea] = over(shops)
    expect(idea.monthlyCost).toBe(790)
    // רבע מ-240, ולא מ-790
    expect(idea.monthlySaving).toBeCloseTo(60)
    expect(idea.facts).toMatchObject({ capped: true, fixed: true })
  })

  it('כשהתאריכים סותרים את התדירות שנבחרה, נספר מה שבאמת ירד', () => {
    const rows = [...ordinaryMonths(), ...bill(['2026-08', '2026-09', '2026-10', '2026-11'])]
    expect(savings(rows, { frequencies: { 'תאגיד המים אלון': 'yearly' } }).averages.utilities).toBeCloseTo(240)
  })

  it('בלי קטגוריה הוא מחכה לה עם שאר בתי העסק, בעלות של חודש', () => {
    const rows = [...ordinaryMonths(), ...bill(['2026-06', '2026-08', '2026-10'], { category: 'other', necessity: 'semi' })]
    const report = savings(rows, { frequencies: { 'תאגיד המים אלון': 'bimonthly' } })
    expect(report.unsorted).toMatchObject([{ name: 'תאגיד המים אלון', monthly: 120 }])
    expect(report.unsorted[0].purchases.map((t) => t.date)).toEqual(['2026-10-06'])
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
    const report = savings(ordinaryMonths(), { budgets: [{ category: 'dining', limit: 320 }] })
    const dining = report.ideas.filter((i) => i.category === 'dining')
    expect(dining).toHaveLength(1)
    // החודשים עולים 390, 402 ו-414, והאמצעי קובע
    expect(dining[0]).toMatchObject({ kind: 'budget', monthlyCost: 402, facts: { limit: 320, over: 3, months: 3 } })
    expect(dining[0].monthlySaving).toBeCloseTo(82)
  })

  it('חודש אחד יקר אינו חריגה קבועה', () => {
    const rows = [...ordinaryMonths(), tx('מסעדת יום הולדת', '2026-11-18', 900), tx('עוגות', '2026-11-18', 300)]
    const report = savings(rows, { budgets: [{ category: 'dining', limit: 450 }] })
    expect(report.averages.dining).toBeGreaterThan(450)
    expect(report.ideas.filter((i) => i.kind === 'budget')).toEqual([])
  })

  it('תקציב שרחוק ממה שיוצא בפועל לא מבטיח את כל הפער, אלא רבע', () => {
    const [idea] = savings(ordinaryMonths(), { budgets: [{ category: 'groceries', limit: 300 }] }).ideas.filter((i) => i.kind === 'budget')
    expect(idea.facts).toMatchObject({ limit: 300, capped: true, fixed: false })
    expect(idea.monthlySaving).toBeCloseTo(idea.monthlyCost / 4)
  })

  it('הרשימה של תקציב כוללת כל מה שיצא בקטגוריה, גם חיוב קבוע שיש עליו הצעה משלו', () => {
    const gym = ['09', '10', '11'].map((m) => tx('מועדון', `2026-${m}-01`, 120))
    const report = savings([...ordinaryMonths(), ...gym], { budgets: [{ category: 'dining', limit: 350 }] })
    const budget = report.ideas.find((i) => i.kind === 'budget')!
    expect(budget.monthlyCost).toBe(522)
    expect(budget.evidence).toHaveLength(12)
    // 522 פחות 350, ופחות 120 שכבר נספרו בביטול של המועדון
    expect(budget.monthlySaving).toBeCloseTo(52)
  })

  it('על כסף בלי קטגוריה אין הצעה, ובמקומה רשימת בתי העסק הגדולים', () => {
    const rows = [
      ...ordinaryMonths(),
      ...['09', '10', '11'].flatMap((m, i) => [
        tx('חברה לא ידועה', `2026-${m}-04`, 700 + i * 90, { category: 'other', necessity: 'semi' }),
        tx('עסק אחר', `2026-${m}-14`, 150 + i * 40, { category: 'other', necessity: 'optional' }),
      ]),
    ]
    const report = savings(rows, { budgets: [{ category: 'other', limit: 100 }] })
    expect(report.ideas.filter((i) => i.category === 'other')).toEqual([])
    expect(report.unsorted.map((s) => [s.name, s.monthly])).toEqual([['חברה לא ידועה', 790], ['עסק אחר', 190]])
  })

  it('הצעה שנדחתה לא חוסכת כלום, ולכן לא מקטינה את החריגה מהתקציב', () => {
    const gym = ['09', '10', '11'].map((m) => tx('מועדון', `2026-${m}-01`, 120))
    const keep = newNote({ text: 'הספורט חשוב לנו', effect: 'dismiss', ref: 'cancel:מועדון', source: 'manual' })
    const report = savings([...ordinaryMonths(), ...gym], { budgets: [{ category: 'dining', limit: 430 }], notes: [keep] })
    expect(report.ideas.find((i) => i.kind === 'budget')?.monthlySaving).toBeCloseTo(92)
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

  it('אירוע על קטגוריה שלמה לא מוריד את הממוצע שלה, גם כשהוא חויב בחודש הבא', () => {
    const MONTHS = ['2026-08', '2026-09', '2026-10', '2026-11', '2026-12']
    const charged = (m: string) => (m === '2026-12' ? '2027-01-10' : `2026-${String(Number(m.slice(5)) + 1).padStart(2, '0')}-10`)
    const clothes = MONTHS.slice(0, 4).map((m, i) => tx('בגדים', `${m}-05`, 300 + i, { category: 'shopping', chargeDate: charged(m) }))
    const rows = [...ordinaryMonths(MONTHS), ...clothes, bed[0]]
    const november = { ...note, toMonth: '2026-11' }
    expect(savings(rows, { notes: [november] }).averages.shopping).toBeCloseTo(301)
  })

  it('הקשר על קטגוריה לא עוצר את החשבון הקבוע שבאותה קטגוריה', () => {
    const cell = ['07', '08', '09', '10', '11'].map((m) => tx('ספק סלולר', `2026-${m}-15`, 120, { category: 'communication', necessity: 'mandatory' }))
    const phone = tx('חנות טלפונים', '2026-11-18', 3400, { category: 'communication', necessity: 'mandatory' })
    const bought = { ...note, text: 'טלפון חדש', category: 'communication', toMonth: '2026-11' }
    const rows = [...ordinaryMonths(), ...cell, phone]
    const report = savings(rows, { notes: [bought] })
    expect(report.recurring.find((r) => r.merchant === 'ספק סלולר')).toMatchObject({ monthlyCost: 120, ended: false })
    expect(report.averages.communication).toBeCloseTo(120)
    // קנייה שסומנה ביד כחד-פעמית, ובית עסק שהופיע רק באירוע, אינם חיוב קבוע
    const marked = rows.map((t) => (t === cell[4] ? { ...t, oneOff: true } : t))
    const kept = repeatingRows(marked, splitEvents(marked, [bought]))
    expect(kept.filter((t) => t.category === 'communication')).toEqual(cell.slice(0, 4))
  })

  it('שיפוץ שנמשך כמה חודשים לא נראה כמו מנוי', () => {
    const contractor = ['09', '10', '11'].map((m) => tx('קבלן שיפוצים', `2026-${m}-12`, 5000, { category: 'shopping' }))
    const work = { ...note, text: 'שיפוץ', fromMonth: '2026-09', toMonth: '2026-11' }
    expect(savings([...ordinaryMonths(), ...contractor], { notes: [work] }).recurring).toEqual([])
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
