import { describe, expect, it } from 'vitest'
import type { Category, MerchantRule, Transaction } from '../types'
import { buildCategoryIndex } from './categories'
import { chargeType, groupMerchants, merchantRows, passesFilter, passesQuery, sortMerchants } from './merchants'
import { applyPayees, groupPayees } from './payee'
import { findMaybeRecurring, findRecurring } from './recurring'

let next = 0
/** עסקה מומצאת. נתונים אמיתיים אינם נכנסים למאגר */
function tx(merchant: string, date: string, amount: number, patch: Partial<Transaction> = {}): Transaction {
  return {
    id: `t${next++}`,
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

const category = (id: string, sortOrder: number): Category => ({
  id,
  name: id,
  emoji: '',
  color: '#000000',
  necessity: 'semi',
  keywords: [],
  sortOrder,
})
const cats = buildCategoryIndex([category('groceries', 1), category('dining', 2), category('kids', 3), category('other', 4)])

const groceries = { category: 'groceries', necessity: 'mandatory' } as const
const transactions = [
  tx('סופר הבוסתן', '2026-09-03', 400, groceries),
  tx('סופר הבוסתן', '2026-09-20', 350, groceries),
  tx('סופר הבוסתן', '2026-11-02', 420, groceries),
  tx('פיצה רומא', '2026-10-11', 90),
  tx('חוג ציור', '2026-10-05', 180, { category: 'kids', necessity: 'mandatory' }),
  tx('חוג ציור', '2026-11-05', 180, { category: 'kids', necessity: 'mandatory' }),
  ...['09', '10', '11'].map((m) => tx('מוזיקה', `2026-${m}-01`, 20, { category: 'subscriptions' })),
  tx('א.ב. שיווק', '2026-11-12', 60, { category: 'other', necessity: 'semi' }),
  tx('ג.ד. סחר', '2026-11-13', 70, { category: 'other', necessity: 'semi' }),
]

function rowsWith(rules: MerchantRule[] = [], list = transactions) {
  // כמו ב-App: השם, הקטגוריה והנחיצות כבר על העסקה, והשם מהבנק נשמר לצדם
  const payees = groupPayees(list, rules)
  const shown = applyPayees(list, payees)
  const frequencies = Object.fromEntries(rules.filter((r) => r.frequency).map((r) => [r.merchantKey, r.frequency!]))
  const recurring = findRecurring(shown, frequencies)
  return merchantRows({
    transactions: shown,
    payees,
    recurring,
    maybe: findMaybeRecurring(shown, recurring, frequencies),
  })
}
const names = (rows: { merchantKey: string }[]) => rows.map((r) => r.merchantKey)
const row = (key: string, rules?: MerchantRule[]) => rowsWith(rules).find((r) => r.merchantKey === key)!

describe('מה יודעים על כל בית עסק', () => {
  it('סך הכל, חודשים, והקנייה האחרונה', () => {
    expect(row('סופר הבוסתן')).toMatchObject({ total: 1170, months: 2, lastDate: '2026-11-02' })
    expect(row('סופר הבוסתן').purchases.map((t) => t.date)).toEqual(['2026-11-02', '2026-09-20', '2026-09-03'])
  })

  it('שם שנתתם מוצג, והשם מהבנק נשמר ונמצא בחיפוש', () => {
    const renamed = row('א.ב. שיווק', [{ merchantKey: 'א.ב. שיווק', alias: 'המוסך של דני' }])
    expect(renamed).toMatchObject({ display: 'המוסך של דני', original: 'א.ב. שיווק', alias: 'המוסך של דני' })
    expect(passesQuery(renamed, 'מוסך')).toBe(true)
    expect(passesQuery(renamed, 'שיווק')).toBe(true)
    expect(passesQuery(renamed, 'פיצה')).toBe(false)
  })

  it('שני שמות של אותו גוף הם שורה אחת, וכל אחד מהם נמצא בחיפוש', () => {
    const rows = rowsWith([], [
      ...transactions,
      tx('עירית אלון מיסים', '2026-07-03', 900, { category: 'housing' }),
      tx('עיריית אלון - ארנונה', '2026-09-03', 900, { category: 'housing' }),
      tx('עיריית אלון - ארנונה', '2026-11-03', 900, { category: 'housing' }),
    ])
    const tax = rows.filter((r) => r.category === 'housing')
    expect(tax).toHaveLength(1)
    expect(tax[0]).toMatchObject({ display: 'עיריית אלון - ארנונה', total: 2700, months: 3, names: ['עיריית אלון - ארנונה', 'עירית אלון מיסים'] })
    expect(passesQuery(tax[0], 'מיסים')).toBe(true)
  })

  it('שם שנתתם לשניים מאחד אותם לשורה אחת עם ההגדרות של שניהם', () => {
    const rows = rowsWith([
      { merchantKey: 'א.ב. שיווק', alias: 'המוסך', category: 'kids' },
      { merchantKey: 'ג.ד. סחר', alias: 'המוסך' },
    ])
    expect(rows.filter((r) => r.alias === 'המוסך')).toMatchObject([{ total: 130, category: 'kids', sorted: true }])
  })
})

describe('סינון', () => {
  const only = (filter: Parameters<typeof passesFilter>[1], rules?: MerchantRule[]) =>
    names(rowsWith(rules).filter((r) => passesFilter(r, filter)))

  it('אולי קבועים וקבועים הם שתי רשימות נפרדות', () => {
    expect(only('maybe')).toEqual(['חוג ציור'])
    expect(only('recurring')).toEqual(['מוזיקה'])
  })

  it('תשובה מעבירה מרשימה לרשימה, או מוציאה משתיהן', () => {
    const yes: MerchantRule[] = [{ merchantKey: 'חוג ציור', frequency: 'monthly' }]
    expect(only('maybe', yes)).toEqual([])
    expect(only('recurring', yes).sort()).toEqual(['חוג ציור', 'מוזיקה'])
    const no: MerchantRule[] = [{ merchantKey: 'חוג ציור', frequency: 'oneoff' }]
    expect(only('maybe', no)).toEqual([])
    expect(only('recurring', no)).toEqual(['מוזיקה'])
  })

  it('"שונות" שנבחרה ביד אינה חוסר בקטגוריה', () => {
    expect(only('unsorted')).toEqual(['א.ב. שיווק', 'ג.ד. סחר'])
    expect(only('unsorted', [{ merchantKey: 'ג.ד. סחר', category: 'other' }])).toEqual(['א.ב. שיווק'])
  })

  it('מי שקיבל שם יוצא מהרשימה של מי שלא', () => {
    expect(only('unnamed')).toHaveLength(6)
    expect(only('unnamed', [{ merchantKey: 'מוזיקה', alias: 'מוזיקה ברכב' }])).not.toContain('מוזיקה')
  })
})

describe('סידור וקיבוץ', () => {
  it('לפי סכום, לפי שם, ובשני הכיוונים', () => {
    expect(names(sortMerchants(rowsWith(), 'total', true, cats))).toEqual([
      'סופר הבוסתן', 'חוג ציור', 'פיצה רומא', 'ג.ד. סחר', 'א.ב. שיווק', 'מוזיקה',
    ])
    expect(names(sortMerchants(rowsWith(), 'name', false, cats))[0]).toBe('א.ב. שיווק')
    expect(names(sortMerchants(rowsWith(), 'name', true, cats))[0]).toBe('פיצה רומא')
  })

  it('באותה קטגוריה הגדול קודם, גם כשהסדר הפוך', () => {
    const order = names(sortMerchants(rowsWith(), 'category', true, cats))
    expect(order.indexOf('ג.ד. סחר')).toBeLessThan(order.indexOf('א.ב. שיווק'))
    expect(order.indexOf('א.ב. שיווק')).toBeLessThan(order.indexOf('סופר הבוסתן'))
  })

  it('לפי תדירות: מה שקבוע, אחריו מה שאולי, ואז השאר', () => {
    const order = sortMerchants(rowsWith(), 'frequency', false, cats)
    expect(order.slice(0, 3).map(chargeType)).toEqual(['monthly', 'maybe', 'none'])
  })

  it('קבוצה לכל קטגוריה, מהיקרה לזולה, והסדר שבתוכה נשמר', () => {
    const groups = groupMerchants(sortMerchants(rowsWith(), 'name', false, cats), 'category')
    expect(groups.map((g) => [g.key, g.total])).toEqual([
      ['groceries', 1170], ['kids', 360], ['other', 130], ['dining', 90], ['subscriptions', 60],
    ])
    expect(names(groups[2].rows)).toEqual(['א.ב. שיווק', 'ג.ד. סחר'])
  })

  it('בלי קיבוץ יש קבוצה אחת עם כולם, ורשימה ריקה היא בלי קבוצות', () => {
    expect(groupMerchants(rowsWith(), 'none')).toHaveLength(1)
    expect(groupMerchants([], 'category')).toEqual([])
  })
})
