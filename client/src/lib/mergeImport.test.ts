import { describe, expect, it } from 'vitest'
import type { ContextNote, MerchantRule, Transaction } from '../types'
import { normalizeMerchant } from './merchant'
import { mergeImport } from './mergeImport'
import { groupPayees } from './payee'

/** שורה מחברת האשראי, עם השם המלא */
const cal = (id: string, merchant: string, patch: Partial<Transaction> = {}): Transaction => ({
  id,
  card: 'ויזה 0000',
  date: '2026-11-03',
  chargeDate: '2026-12-10',
  merchant,
  merchantKey: normalizeMerchant(merchant),
  amount: 120,
  originalAmount: 120,
  currency: 'ILS',
  kind: 'רגילה',
  installment: null,
  category: 'health',
  necessity: 'mandatory',
  source: 'cal.xlsx',
  sightings: [{ file: 'cal.xlsx', format: 'cal', importedAt: 'x' }],
  ...patch,
})
/** אותה שורה בקובץ הבנק: השם נחתך ב-14 תווים, ולכן גם הקטגוריה לא מזוהה */
const bank = (t: Transaction): Transaction => {
  const merchant = t.merchant.slice(0, 14).trim()
  return {
    ...t,
    merchant,
    merchantKey: normalizeMerchant(merchant),
    category: 'other',
    necessity: 'semi',
    sightings: [{ file: 'bank.xlsx', format: 'bank', importedAt: 'x' }],
  }
}

const state = (transactions: Transaction[] = [], merchantRules: MerchantRule[] = [], contextNotes: ContextNote[] = []) => ({
  transactions,
  merchantRules,
  contextNotes,
})
const stores = (s: ReturnType<typeof state>) =>
  [...new Set(groupPayees(s.transactions, s.merchantRules).values())].filter((p) => p.names.some((n) => n.count)).map((p) => p.name).sort()

describe('מיזוג של קובץ', () => {
  const north = cal('a', 'בית מרקחת הדר צפון')
  const south = cal('b', 'בית מרקחת הדר דרום', { amount: 300 })

  it('הקובץ הקצר לא מאחד שני בתי עסק שמתחילים באותן מילים, ולא מוחק להם את הקטגוריה', () => {
    const first = mergeImport(state(), [north, south]).merged
    const { merged, summary } = mergeImport(first, [bank(north), bank(south)])
    expect(stores(merged)).toEqual(['בית מרקחת הדר דרום', 'בית מרקחת הדר צפון'])
    expect(merged.transactions.map((t) => [t.category, t.necessity, t.sightings?.length])).toEqual([
      ['health', 'mandatory', 2],
      ['health', 'mandatory', 2],
    ])
    expect(summary).toEqual({ added: 0, updated: 0, unchanged: 2, alsoSeen: 2, newTotal: 0 })
  })

  it('כשהשם המלא מגיע אחרי הקצר, מה שהגדרתם והערות עוברים אליו', () => {
    const rule: MerchantRule = { merchantKey: 'בית מרקחת הדר', category: 'kids', frequency: 'monthly' }
    const note = { id: 'n', createdAt: '', text: 'תרופות', effect: 'one_time', merchantKey: 'בית מרקחת הדר' } as ContextNote
    const kept = { id: 'k', createdAt: '', text: '', effect: 'dismiss', ref: 'cancel:בית מרקחת הדר' } as ContextNote
    const { merged, summary } = mergeImport(state([bank(north), bank(south)], [rule], [note, kept]), [north, south])
    expect(merged.merchantRules).toEqual([
      rule,
      { ...rule, merchantKey: 'בית מרקחת הדר צפון' },
      { ...rule, merchantKey: 'בית מרקחת הדר דרום' },
    ])
    expect(merged.contextNotes).toMatchObject([{ merchantKey: 'בית מרקחת הדר צפון' }, { ref: 'cancel:בית מרקחת הדר צפון' }])
    expect(summary.updated).toBe(2)
  })

  it('הגדרה שכבר יש לשם המלא נשארת, והערה נשארת על השם הקצר כל עוד יש לו עסקאות', () => {
    const rules: MerchantRule[] = [
      { merchantKey: 'בית מרקחת הדר', category: 'kids' },
      { merchantKey: 'בית מרקחת הדר צפון', category: 'health' },
    ]
    const note = { id: 'n', createdAt: '', text: 'תרופות', effect: 'info', merchantKey: 'בית מרקחת הדר' } as ContextNote
    const before = state([bank(north), bank(cal('c', 'בית מרקחת הדר'))], rules, [note])
    const { merged } = mergeImport(before, [north])
    expect(merged.merchantRules).toBe(rules)
    expect(merged.contextNotes[0].merchantKey).toBe('בית מרקחת הדר')
  })

  it('אותו קובץ שוב: סכום וקטגוריה מתעדכנים, ומה שסומן ביד נשאר', () => {
    const marked = { ...north, oneOff: true, person: 'נועה' }
    const again = cal('a', 'בית מרקחת הדר צפון', { amount: 130, category: 'kids' })
    const { merged, summary } = mergeImport(state([marked]), [again, cal('d', 'גן ילדים הדקל', { amount: 900 })])
    expect(merged.transactions[0]).toMatchObject({ amount: 130, category: 'kids', oneOff: true, person: 'נועה' })
    expect(summary).toEqual({ added: 1, updated: 1, unchanged: 0, alsoSeen: 0, newTotal: 900 })
  })
})
