import { describe, expect, it } from 'vitest'
import * as coverage from '../../client/src/lib/coverage'
import type { Transaction } from '../../client/src/types'
import { buildPlanContext, buildSpendingContext, cycleMonth, incomeKey, settledMonths, type ContextState } from './agentContext.js'

/*
 * נתונים מומצאים. "חנות שקטה" היא בית עסק שקונים בו סכומים קטנים כל חודש —
 * בדיוק מה שאסור שייצא למודל, ולכן היא העוגן של בדיקת הפרטיות.
 */

let seq = 0
const tx = (merchantKey: string, merchant: string, chargeDate: string, amount: number, category: string, card = 'ויזה 9687') => ({
  id: `tx_secret_${++seq}`,
  card,
  merchant,
  merchantKey,
  date: chargeDate,
  chargeDate,
  amount,
  category,
})

const mv = (date: string, description: string, amount: number, kind: string, pending = false) => ({
  date,
  description,
  amount,
  kind,
  pending,
})

function state(overrides: Partial<ContextState> = {}): ContextState {
  const transactions = [
    // שלושה חודשים של שגרה
    ...['2026-07-10', '2026-08-10', '2026-09-10'].flatMap((d) => [
      tx('super', 'סופר שכונתי', d, 600, 'food'),
      tx('super', 'סופר שכונתי', d, 550, 'food'),
      tx('quietshop', 'חנות שקטה', d, 40, 'misc'),
      tx('cafe', 'קפה פינתי', d, 300, 'restaurants'),
    ]),
    // פיצה ממוינת ב"שונות" אצל הבנק — כלל בית העסק מעביר אותה למסעדות.
    // מכירים אותה מיולי, ולכן היא לא "בית עסק חדש" ולא אמורה לצאת למודל
    tx('pizza', 'פיצה', '2026-07-10', 100, 'misc'),
    tx('pizza', 'פיצה', '2026-09-10', 900, 'misc'),
    // חריג: חיוב גדול
    tx('electronics', 'חנות מחשבים', '2026-09-10', 4500, 'misc'),
    // חריג: בית עסק חדש בחודש האחרון
    tx('newgym', 'חדר כושר חדש', '2026-09-10', 450, 'misc'),
  ]
  const cardTotalSep = transactions
    .filter((t) => t.chargeDate === '2026-09-10')
    .reduce((s, t) => s + t.amount, 0)

  return {
    settings: { cycleStartDay: 1 },
    categories: [
      { id: 'food', name: 'מזון' },
      { id: 'restaurants', name: 'מסעדות' },
      { id: 'misc', name: 'שונות' },
    ],
    transactions,
    budgets: [
      { category: 'restaurants', limit: 1000 },
      { category: 'food', limit: 5000 },
    ],
    merchantRules: [{ merchantKey: 'pizza', category: 'restaurants' }],
    accountMovements: [
      // החיוב בעו"ש יום לפני תאריך החיוב בקובץ הכרטיס — כמו במציאות
      mv('2026-09-09', 'חיוב לכרטיס ויזה 9687', -cardTotalSep, 'card_settlement'),
      mv('2026-09-09', 'חיוב לכרטיס ויזה 2906', -1200, 'card_settlement'),
      mv('2026-09-07', 'משכורת', 19000, 'salary'),
      mv('2026-09-01', 'הע. למיטב טרייד', -5500, 'investment'),
      mv('2026-09-05', 'ביטוח', -85, 'expense'),
      mv('2026-09-12', 'חיוב לכרטיס ויזה 9687', -999, 'card_settlement', true),
    ],
    ...overrides,
  }
}

describe('חודש לפי מחזור', () => {
  it('יום התחלה 1 הוא חודש קלנדרי', () => {
    expect(cycleMonth('2026-09-05', 1)).toBe('2026-09')
  })

  it('יום התחלה 10 מעביר את תחילת החודש למחזור הקודם, כמו בלקוח', () => {
    expect(cycleMonth('2026-09-05', 10)).toBe('2026-08')
    expect(cycleMonth('2026-09-12', 10)).toBe('2026-09')
    expect(cycleMonth('2026-01-03', 10)).toBe('2025-12')
  })
})

describe('אילו חודשים מלאים', () => {
  it('הכלל כתוב גם אצל הלקוח, והשניים מסכימים על אלפי צירופים', () => {
    let seed = 11
    const roll = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648
      return Math.floor((seed / 2147483648) * n)
    }
    for (let round = 0; round < 2000; round++) {
      const counts = new Map<string, number>()
      for (let m = 1 + roll(6); m <= 12; m++) if (roll(6)) counts.set(`2026-${String(m).padStart(2, '0')}`, 1 + roll(roll(3) ? 12 : 4))
      const rows = [...counts].flatMap(([month, n]) => Array.from({ length: n }, () => ({ date: `${month}-05`, chargeDate: `${month}-05` }) as Transaction))
      const now = new Date(2026, 5 + roll(7), 13)
      const current = `2026-${String(now.getMonth() + 1).padStart(2, '0')}`
      expect([...settledMonths(counts, current)].sort().reverse()).toEqual(coverage.settledMonths(rows, now))
    }
  })
})

describe('סיכומים', () => {
  it('מחזיר חודשים בסדר עולה ומזהה את האחרון', () => {
    const ctx = buildSpendingContext(state(), 7)
    expect(ctx.months.map((m) => m.month)).toEqual(['2026-07', '2026-08', '2026-09'])
    expect(ctx.latestMonth).toBe('2026-09')
    expect(ctx.version).toBe(7)
  })

  it('חודש שעוד מצטבר מסומן כחלקי, והתקציבים והחריגים לא נשענים עליו', () => {
    const s = state()
    // בקובץ של ספטמבר כבר יש קנייה שתחויב באוקטובר
    s.transactions = [...s.transactions, tx('cafe', 'קפה פינתי', '2026-10-10', 20, 'restaurants')]
    const ctx = buildSpendingContext(s, 1, new Date(2026, 8, 20))
    expect(ctx.months.map((m) => [m.month, m.partial])).toEqual([
      ['2026-07', false],
      ['2026-08', false],
      ['2026-09', false],
      ['2026-10', true],
    ])
    expect(ctx.latestMonth).toBe('2026-09')
    expect(ctx.budgets).toEqual([{ category: 'מסעדות', spent: 1200, budget: 1000, pct: 120 }])
    expect(ctx.flagged.map((f) => f.merchant)).toEqual(['חנות מחשבים', 'חדר כושר חדש'])
  })

  it('החודש הנוכחי נחשב מלא רק כשיש בו בערך מה שיש בחודש רגיל', () => {
    const s = state()
    s.transactions = [...s.transactions, ...[1, 2].map(() => tx('cafe', 'קפה פינתי', '2026-10-04', 20, 'restaurants'))]
    expect(buildSpendingContext(s, 1, new Date(2026, 9, 5)).latestMonth).toBe('2026-09')
    s.transactions = [...s.transactions, ...[1, 2, 3].map(() => tx('super', 'סופר שכונתי', '2026-10-20', 600, 'food'))]
    expect(buildSpendingContext(s, 1, new Date(2026, 9, 25)).latestMonth).toBe('2026-10')
  })

  it('כשיש רק תנועות עו"ש, החודש האחרון שלהן נשאר, ומסומן כחלקי', () => {
    const ctx = buildSpendingContext(state({ transactions: [] }), 1, new Date(2026, 8, 20))
    expect(ctx.latestMonth).toBe('2026-09')
    expect(ctx.months).toMatchObject([{ month: '2026-09', partial: true }])
    expect(buildSpendingContext(state({ transactions: [], accountMovements: [] }), 1).latestMonth).toBeNull()
  })

  it('מחיל את כלל בית העסק — כמו המסך', () => {
    const sep = buildSpendingContext(state(), 1).months.at(-1)!
    expect(sep.byCategory.find((c) => c.category === 'מסעדות')?.total).toBe(1200)
  })

  it('מעו"ש: התחשבנות כרטיס והשקעה אינן הוצאה, עתידי אינו נספר', () => {
    const sep = buildSpendingContext(state(), 1).months.at(-1)!
    expect(sep.account.expense).toBe(85)
    expect(sep.account.income).toBe(19000)
  })

  it('מסמן קטגוריה שעברה את התקציב', () => {
    const { budgets } = buildSpendingContext(state(), 1)
    expect(budgets).toEqual([{ category: 'מסעדות', spent: 1200, budget: 1000, pct: 120 }])
  })
})

describe('פריטים חריגים', () => {
  it('מסמן חיוב גדול ובית עסק חדש', () => {
    const { flagged } = buildSpendingContext(state(), 1)
    expect(flagged.map((f) => [f.merchant, f.reason])).toEqual([
      ['חנות מחשבים', 'large'],
      ['חדר כושר חדש', 'new_merchant'],
    ])
  })

  it('חיוב שסומן חד-פעמי אינו חריג — המשתמש כבר יודע עליו', () => {
    const s = state()
    ;(s.transactions as Array<{ merchantKey: string; oneOff?: boolean }>).find((t) => t.merchantKey === 'electronics')!.oneOff = true
    expect(buildSpendingContext(s, 1).flagged.map((f) => f.merchant)).not.toContain('חנות מחשבים')
  })

  it('לא יותר מ-15 פריטים, גם כשיש יותר', () => {
    const many = Array.from({ length: 40 }, (_, i) => tx(`big${i}`, `גדול ${i}`, '2026-09-10', 5000 + i, 'misc'))
    const s = state()
    s.transactions = [...(s.transactions as unknown[]), ...many]
    expect(buildSpendingContext(s, 1).flagged).toHaveLength(15)
  })
})

describe('בית עסק שמגיע בכמה שמות', () => {
  const twoNames = () => {
    const s = state()
    s.transactions = [
      ...s.transactions,
      tx('עירית אלון מיסים', 'עירית אלון מיסים', '2026-07-10', 800, 'misc'),
      tx('עיריית אלון - ארנונה', 'עיריית אלון - ארנונה', '2026-09-10', 800, 'misc'),
    ]
    return s
  }

  it('כתיב אחר של מי שכבר מכירים אינו בית עסק חדש', () => {
    expect(buildSpendingContext(twoNames(), 1).flagged.map((f) => f.merchant)).toEqual(['חנות מחשבים', 'חדר כושר חדש'])
  })

  it('הקטגוריה שנבחרה לשם אחד חלה על כולם, והערה על אחד מהם סופרת את שניהם', () => {
    const s = twoNames()
    s.merchantRules = [{ merchantKey: 'עירית אלון מיסים', category: 'food', alias: 'הארנונה שלנו' }]
    s.contextNotes = [{ text: 'ארנונה', effect: 'info', merchantKey: 'עיריית אלון - ארנונה', createdAt: '' }]
    const ctx = buildSpendingContext(s, 1)
    expect(ctx.months.at(-1)!.byCategory.find((c) => c.category === 'מזון')?.total).toBe(600 + 550 + 800)
    expect(ctx.context[0].spent).toBe(1600)
    // השם שנתתם נשאר באפליקציה
    expect(JSON.stringify(ctx)).not.toContain('הארנונה שלנו')
  })
})

describe('התאמת חיובי כרטיס', () => {
  it('חיוב שתואם את סכום עסקאות הכרטיס, גם בהפרש של יום', () => {
    const r = buildSpendingContext(state(), 1).reconciliation.find((x) => x.card === '9687')!
    expect(r.status).toBe('matched')
    expect(r.diff).toBe(0)
  })

  it('כרטיס בלי עסקאות מיובאות אינו "אי-התאמה" — הוא קובץ שחסר', () => {
    const r = buildSpendingContext(state(), 1).reconciliation.find((x) => x.card === '2906')!
    expect(r.status).toBe('no_card_data')
  })

  it('מזהה פער אמיתי', () => {
    const s = state()
    ;(s.accountMovements as Array<{ description: string; amount: number; pending: boolean }>).find(
      (m) => m.description.endsWith('9687') && !m.pending,
    )!.amount = -9999
    const r = buildSpendingContext(s, 1).reconciliation.find((x) => x.card === '9687')!
    expect(r.status).toBe('mismatch')
  })

  it('חיוב עתידי אינו נכלל בהתאמה', () => {
    const recs = buildSpendingContext(state(), 1).reconciliation
    expect(recs.filter((r) => r.card === '9687')).toHaveLength(1)
  })
})

describe('מה שהמשפחה סיפרה', () => {
  const note = (patch: Record<string, unknown>) => ({ text: '', effect: 'info', createdAt: '2026-09-20T10:00:00.000Z', ...patch })

  it('אירוע חד-פעמי: הקניות שלו אינן חריגות, נספרות כחד-פעמיות, והסכום שיצא מצורף', () => {
    const s = state({
      contextNotes: [note({ text: 'מחליפים מחשב לעבודה', effect: 'one_time', category: 'misc', fromMonth: '2026-09', toMonth: '2026-09', amount: 5000 })],
    })
    const ctx = buildSpendingContext(s, 1)
    expect(ctx.flagged).toEqual([])
    // פיצה ממוינת למסעדות לפי כלל, ולכן אינה חלק מהאירוע
    expect(ctx.months.at(-1)!.oneOffTotal).toBe(40 + 4500 + 450)
    expect(ctx.months.at(-2)!.oneOffTotal).toBe(0)
    expect(ctx.context).toEqual([
      { text: 'מחליפים מחשב לעבודה', from: '2026-09', to: '2026-09', category: 'שונות', oneTime: true, planned: 5000, spent: 4990 },
    ])
  })

  it('הערה על בית עסק: הסכום יוצא, השם והמפתח שלו לא', () => {
    const s = state({ contextNotes: [note({ text: 'קניות לכבוד הלידה', effect: 'one_time', merchantKey: 'quietshop' })] })
    const ctx = buildSpendingContext(s, 1)
    expect(ctx.context[0]).toMatchObject({ text: 'קניות לכבוד הלידה', category: null, spent: 120 })
    expect(JSON.stringify(ctx)).not.toMatch(/חנות שקטה|quietshop/)
  })

  it('הערה כללית יוצאת בלי סכום שיצא — אין לה קניות משלה', () => {
    const ctx = buildSpendingContext(state({ contextNotes: [note({ text: 'עוברים דירה באביב' })] }), 1)
    expect(ctx.context).toEqual([
      { text: 'עוברים דירה באביב', from: null, to: null, category: null, oneTime: false, planned: null, spent: null },
    ])
  })

  it('הצעה שנדחתה: הקטגוריה והסיבה יוצאות, בית העסק לא', () => {
    const s = state({
      contextNotes: [
        note({ effect: 'dismiss', ref: 'habit:restaurants' }),
        note({ effect: 'dismiss', ref: 'cancel:quietshop', text: 'זה לסבתא' }),
        note({ effect: 'dismiss', ref: 'cancel:pizza' }),
      ],
    })
    const ctx = buildSpendingContext(s, 1)
    expect(ctx.keep).toEqual([
      { category: 'מסעדות', reason: null },
      { category: null, reason: 'זה לסבתא' },
    ])
    expect(JSON.stringify(ctx)).not.toMatch(/quietshop|cancel:/)
  })

  it('טקסט ארוך נחתך, ולא יותר מ-40 הערות', () => {
    const many = Array.from({ length: 60 }, (_, i) => note({ text: `${i} ${'א'.repeat(900)}` }))
    const { context } = buildSpendingContext(state({ contextNotes: many }), 1)
    expect(context).toHaveLength(40)
    expect(Math.max(...context.map((c) => c.text.length))).toBe(500)
  })
})

describe('מה נספר כהכנסה', () => {
  const withMoves = (extra: unknown[], overrides: Partial<ContextState> = {}) => {
    const s = state(overrides)
    s.accountMovements = [...s.accountMovements, ...extra]
    return buildSpendingContext(s, 1).months.at(-1)!.account.income
  }

  it('העברה מחשבון נוסף שלכם אינה הכנסה, אלא אם קישרתם אותה להכנסה', () => {
    const own = mv('2026-09-08', 'העברה מח.נוסף', 3000, 'income')
    expect(withMoves([own])).toBe(19000)
    expect(withMoves([own], { incomes: [{ bankKey: incomeKey(own.description) }] })).toBe(22000)
  })

  it('מקור שסומן "לא הכנסה" יורד מהסכום, והתיאור שלו לא יוצא', () => {
    const gift = mv('2026-09-08', 'זיכוי מישראל ישראלי', 700, 'income')
    expect(withMoves([gift])).toBe(19700)
    const notes = [{ text: '', effect: 'not_income', ref: incomeKey(gift.description), createdAt: '' }]
    expect(withMoves([gift], { contextNotes: notes })).toBe(19000)
    expect(JSON.stringify(buildSpendingContext(state({ contextNotes: notes }), 1))).not.toContain('ישראלי')
  })

  it('המפתח של מקור הכנסה לא תלוי בחודש או במספרים שבתיאור', () => {
    expect(incomeKey('משכורת ספטמבר 09/26')).toBe(incomeKey('משכורת אוקטובר 10/26'))
    expect(incomeKey('12345')).toBe('12345')
  })
})

describe('יעדים, הכנסות ושינויים', () => {
  it('בלי מזהים ובלי שם בן הבית, והתשלומים ליעד נספרים כמו במסך', () => {
    const s = state({
      goals: [
        { id: 'g_secret', name: 'חופשה', targetAmount: 8000, paidManual: 100, linkedCategory: 'restaurants', targetMonth: '2027-06' },
        { id: 'g_other', name: 'מחשב', targetAmount: 4500, paidManual: 0 },
        { id: 'g_done', name: 'הושלם', targetAmount: 1, paidManual: 1, done: true },
      ],
      incomes: [{ id: 'i_secret', name: 'משכורת', owner: 'דנה', amount: 12000, kind: 'recurring' }],
      plannedChanges: [{ id: 'p_secret', name: 'גן', emoji: '🧸', currentMonthly: 3000, futureMonthly: 0, fromMonth: '2027-09' }],
    })
    const electronics = (s.transactions as Array<{ id: string; merchantKey: string }>).find((t) => t.merchantKey === 'electronics')!
    s.annotations = { [electronics.id]: { goalId: 'g_other' } }
    const plan = buildPlanContext(s)
    // 3 ארוחות של 300, ופיצה שהכלל מעביר למסעדות
    expect(plan.goals).toEqual([
      { name: 'חופשה', target: 8000, paid: 900 + 1000 + 100, due: '2027-06' },
      { name: 'מחשב', target: 4500, paid: 4500, due: null },
    ])
    expect(plan.plannedChanges).toEqual([{ name: 'גן', from: '2027-09', currentMonthly: 3000, futureMonthly: 0 }])
    expect(JSON.stringify(plan)).not.toMatch(/secret|דנה|tx_/)
  })

  it('הכנסה שהוקלדה לחודש מסוים יוצאת רק אם החודש בין אלה שיוצאים', () => {
    const typed = (name: string, month?: string) => ({ id: name, name, amount: 100, kind: month ? 'oneoff' : 'recurring', month })
    const s = state({ incomes: [typed('קבועה'), typed('לפני שנה', '2025-09'), typed('באוגוסט', '2026-08'), typed('בחודש הבא', '2026-10')] })
    expect(buildPlanContext(s).incomes.map((i) => i.name)).toEqual(['קבועה', 'באוגוסט', 'בחודש הבא'])
  })
})

describe('כסף שעוד לא מוין', () => {
  it('הסיכום אומר לאיזו קטגוריה נופל מה שלא מוין, בשם שהמשפחה נתנה לה', () => {
    const categories = [...(state().categories as object[]).slice(0, 2), { id: 'misc', name: 'כל השאר', isFallback: true }]
    expect(buildSpendingContext(state({ categories }), 1).unsorted).toBe('כל השאר')
    expect(buildSpendingContext(state(), 1).unsorted).toBeNull()
  })
})

/*
 * הבדיקה החשובה בקובץ. סער החליט שרק סיכומים יוצאים ל-Anthropic. אם שם
 * של בית עסק שלא סומן, מזהה של עסקה, או מחרוזת כרטיס מלאה מופיעים בפלט —
 * הגבול נפרץ, גם אם כל שאר הבדיקות עוברות.
 */
describe('גבול הפרטיות', () => {
  const json = JSON.stringify(buildSpendingContext(state(), 1))

  it('בית עסק שלא סומן כחריג אינו מופיע בשום מקום', () => {
    for (const name of ['חנות שקטה', 'סופר שכונתי', 'קפה פינתי', 'פיצה']) {
      expect(json).not.toContain(name)
    }
  })

  it('אין מזהי עסקאות', () => {
    expect(json).not.toMatch(/tx_secret_/)
  })

  it('אין מחרוזת כרטיס מלאה — רק ארבע ספרות', () => {
    expect(json).not.toContain('ויזה')
    expect(json).toContain('"9687"')
  })

  it('אין שדה של רשימת עסקאות', () => {
    expect(json).not.toMatch(/"transactions"|"merchantKey"|"id"/)
  })
})
