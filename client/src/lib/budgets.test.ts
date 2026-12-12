import { describe, expect, it } from 'vitest'
import type { Budget } from '../types'
import { budgetsForCategories } from './budgets'
import { pct } from './format'

const categories = (...ids: string[]) => ids.map((id) => ({ id }))
const total = (budgets: Budget[]) => budgets.reduce((s, b) => s + b.limit, 0)

describe('תקציבים של קטגוריות קיימות', () => {
  it('משמיט תקציב של קטגוריה שנמחקה ושומר על השאר כמו שהם', () => {
    const budgets: Budget[] = [
      { category: 'groceries', limit: 2000 },
      { category: 'c_גינה_ab12', limit: 1500 },
      { category: 'fuel', limit: 800 },
    ]
    expect(budgetsForCategories(budgets, categories('groceries', 'fuel', 'other'))).toEqual([
      { category: 'groceries', limit: 2000 },
      { category: 'fuel', limit: 800 },
    ])
  })

  /*
   * הדיווח מינואר 2027: הכרטיס הראה ₪14,650 ו-14 קטגוריות מתוקצבות, והשורות
   * עצמן הסתכמו ב-₪10,650 על פני 12. ההפרש הוא שני תקציבים של קטגוריות
   * שנמחקו בלי עסקאות — ולכן גם הניצול ירד ל-9% במקום כ-12%.
   */
  it('הסכום והספירה הם של השורות שבמסך בלבד', () => {
    const kept = ['groceries', 'fuel', 'restaurants', 'pharm', 'clothing', 'home', 'kids', 'subs', 'gifts', 'transport', 'health', 'other']
    const budgets: Budget[] = [
      ...kept.map((category, i) => ({ category, limit: i < 11 ? 900 : 750 })),
      { category: 'pets', limit: 1500 },
      { category: 'c_גינה_ab12', limit: 2500 },
    ]
    const spent = 1315
    expect(budgets).toHaveLength(14)
    expect(total(budgets)).toBe(14_650)
    expect(pct(spent, total(budgets))).toBe(9)

    const live = budgetsForCategories(budgets, categories(...kept, 'insurance'))
    expect(live).toHaveLength(12)
    expect(total(live)).toBe(10_650)
    expect(pct(spent, total(live))).toBe(12)
  })

  it('בלי קטגוריות אין תקציבים, ובלי תקציבים אין מה להשמיט', () => {
    expect(budgetsForCategories([{ category: 'groceries', limit: 2000 }], [])).toEqual([])
    expect(budgetsForCategories([], categories('groceries'))).toEqual([])
  })
})
