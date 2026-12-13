import { describe, expect, it } from 'vitest'
import type { AppState, Category, Goal, Transaction } from '../types'
import { reassignTransactions, withCategories } from './categories'
import { EMPTY_STATE } from './storage'

const cat = (id: string, extra: Partial<Category> = {}): Category => ({
  id,
  name: id,
  emoji: '🏷️',
  color: '#9aa0a6',
  necessity: 'semi',
  keywords: [],
  sortOrder: 0,
  ...extra,
})

const tx = (id: string, merchantKey: string, category: string): Transaction => ({
  id,
  card: '1234',
  merchant: merchantKey,
  merchantKey,
  date: '2026-12-03',
  chargeDate: '2026-12-03',
  amount: 100,
  originalAmount: 100,
  currency: 'ILS',
  kind: 'רגילה',
  installment: null,
  category,
  necessity: 'semi',
  source: 'בדיקה',
})

const goal = (id: string, linkedCategory?: string): Goal => ({
  id,
  name: id,
  emoji: '🎁',
  targetAmount: 10_000,
  paidManual: 0,
  ...(linkedCategory ? { linkedCategory } : {}),
})

/*
 * "גינה" נוצרה ידנית, ולכן אין לה מילות מפתח: המשתלה סווגה אוטומטית ל"שונות",
 * והשיוך לגינה נשמר בכלל בית העסק. כך נראית כל קטגוריה שהמשתמש יצר.
 */
const CATEGORIES = [cat('groceries'), cat('garden'), cat('travel'), cat('other', { isFallback: true })]
const without = (id: string) => CATEGORIES.filter((c) => c.id !== id)

const state = (): AppState => ({
  ...EMPTY_STATE,
  categories: CATEGORIES,
  transactions: [tx('t1', 'NURSERY', 'other'), tx('t2', 'SUPER', 'groceries'), tx('t3', 'CAFE', 'other')],
  merchantRules: [
    { merchantKey: 'NURSERY', category: 'garden', frequency: 'monthly' },
    // בית עסק שאין לו עסקאות, אבל הכלל שלו עוד מפנה ל"טיולים"
    { merchantKey: 'AIRLINE', category: 'travel', alias: 'טיסות' },
  ],
  budgets: [
    { category: 'groceries', limit: 2000 },
    { category: 'garden', limit: 300 },
    { category: 'travel', limit: 1500 },
  ],
  goals: [goal('wedding', 'garden'), goal('trip', 'travel'), goal('food', 'groceries'), goal('manual')],
  contextNotes: [
    { id: 'n1', text: 'שתלנו עצים', effect: 'one_time', category: 'garden', source: 'manual', createdAt: '2026-12-01' },
    { id: 'n2', text: 'חופשה', effect: 'one_time', category: 'travel', source: 'chat', createdAt: '2026-12-02' },
  ],
})

describe('מחיקת קטגוריה שיש לה עסקאות, עם העברה', () => {
  // כמו remove() ב-CategoriesPanel: קודם מעבירים, אחר כך שומרים את הערכה בלעדיה
  const deleteWithMove = (s: AppState, id: string, to: string) =>
    withCategories(reassignTransactions(s, id, to), without(id))

  it('העסקאות וכללי בית העסק עוברים לקטגוריית ההעברה', () => {
    const next = deleteWithMove(state(), 'garden', 'other')
    expect(next.merchantRules[0]).toEqual({ merchantKey: 'NURSERY', category: 'other', frequency: 'monthly' })
    expect(next.transactions.map((t) => t.category)).toEqual(['other', 'groceries', 'other'])
  })

  it('יעד שהיה מקושר מתנתק, ולא עובר ל"שונות" שבה הוא היה סופר כל עסקה', () => {
    const next = deleteWithMove(state(), 'garden', 'other')
    expect(next.goals.find((g) => g.id === 'wedding')?.linkedCategory).toBeUndefined()
    expect(next.goals.find((g) => g.id === 'food')?.linkedCategory).toBe('groceries')
    expect(next.budgets.map((b) => b.category)).toEqual(['groceries', 'travel'])
  })

  it('ההקשר שתיאר את הקטגוריה עובר יחד עם הקניות שלו', () => {
    const next = deleteWithMove(state(), 'garden', 'groceries')
    expect(next.contextNotes.map((n) => n.category)).toEqual(['groceries', 'travel'])
  })

  it('העברה לקטגוריה קיימת אחרת משאירה את היעדים שלה כמו שהם', () => {
    const next = deleteWithMove(state(), 'garden', 'groceries')
    expect(next.merchantRules[0].category).toBe('groceries')
    expect(next.goals.find((g) => g.id === 'food')?.linkedCategory).toBe('groceries')
    expect(next.goals.find((g) => g.id === 'wedding')?.linkedCategory).toBeUndefined()
  })
})

describe('מחיקת קטגוריה בלי עסקאות', () => {
  it('התקציב נמחק, היעד מתנתק, והכלל של בית עסק בלי עסקאות מאבד את הקטגוריה', () => {
    const next = withCategories(state(), without('travel'))
    expect(next.budgets.map((b) => b.category)).toEqual(['groceries', 'garden'])
    expect(next.goals.find((g) => g.id === 'trip')?.linkedCategory).toBeUndefined()
    // הכינוי נשאר; רק הקטגוריה המתה יוצאת, וייבוא עתידי יסווג אוטומטית
    expect(next.merchantRules[1]).toEqual({ merchantKey: 'AIRLINE', category: undefined, alias: 'טיסות' })
    expect(next.merchantRules[0]).toEqual(state().merchantRules[0])
  })

  it('הקשר על הקטגוריה נשאר עם הטקסט שלו, בלי לתפוס קניות', () => {
    const next = withCategories(state(), without('travel'))
    expect(next.contextNotes[1]).toMatchObject({ text: 'חופשה', category: undefined })
    expect(next.contextNotes[0]).toEqual(state().contextNotes[0])
  })

  it('יעד בלי קטגוריה מקושרת לא משתנה', () => {
    const next = withCategories(state(), without('travel'))
    expect(next.goals.find((g) => g.id === 'manual')).toEqual(goal('manual'))
  })
})

describe('עריכה שלא מוחקת קטגוריה', () => {
  it('שם, צבע או סדר לא נוגעים ביעדים ובכללים', () => {
    const before = state()
    const renamed = before.categories.map((c) => (c.id === 'garden' ? { ...c, name: 'גינה ומרפסת' } : c))
    const next = withCategories(before, renamed)
    expect(next.categories).toBe(renamed)
    expect(next.goals).toBe(before.goals)
    expect(next.merchantRules).toBe(before.merchantRules)
  })

  it('קישור ישן לקטגוריה שנמחקה מזמן לא מתנתק במחיקה של קטגוריה אחרת', () => {
    const old = { ...state(), goals: [goal('legacy', 'c_deleted_long_ago')] }
    const next = withCategories(old, without('travel'))
    expect(next.goals).toEqual([goal('legacy', 'c_deleted_long_ago')])
  })
})
