import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { db } from './db.js'
import { DEFAULT_CATEGORIES } from './defaultCategories.js'
import { changeKind } from './households.js'
import { readState, writeState } from './state.js'

/*
 * תקציב קיים רק לצד הקטגוריה שלו.
 *
 * הנתונים סינתטיים והמסד זמני (vitest.config.ts). משק הבית נמחק בסוף,
 * ואיתו בשרשור כל מה שנכתב עליו.
 */

const HH = 'h_state_budgets'

/** הקטגוריות של בית רגיל, כמו שהלקוח שולח אותן */
const homeCategories = () => DEFAULT_CATEGORIES.map((c, i) => ({ ...c, sortOrder: i }))
const without = (id: string) => homeCategories().filter((c) => c.id !== id)

const BUDGETS = [
  { category: 'groceries', limit: 2000 },
  { category: 'travel', limit: 1500 },
]

/** מה ששמור בטבלה בפועל — לא מה ש-readState מסכים להחזיר */
const storedBudgets = () =>
  (
    db.prepare('SELECT category FROM budgets WHERE household_id = ? ORDER BY category').all(HH) as Array<{
      category: string
    }>
  ).map((r) => r.category)

beforeEach(() => {
  db.prepare('DELETE FROM households WHERE id = ?').run(HH)
  db.prepare(`INSERT INTO households (id, name) VALUES (?, 'בדיקה')`).run(HH)
  writeState(HH, { categories: homeCategories(), budgets: BUDGETS })
})

afterAll(() => {
  db.prepare('DELETE FROM households WHERE id = ?').run(HH)
})

describe('תקציב של קטגוריה שנמחקה', () => {
  it('לקוח ישן שמוחק קטגוריה ועדיין שולח את התקציב שלה — התקציב לא נשמר', () => {
    writeState(HH, { categories: without('travel'), budgets: BUDGETS })
    expect(readState(HH).budgets).toEqual([{ category: 'groceries', limit: 2000 }])
    expect(storedBudgets()).toEqual(['groceries'])
  })

  it('שמירה של הקטגוריות בלבד מוחקת גם את התקציב של מה שהוסר', () => {
    writeState(HH, { categories: without('travel') })
    expect(storedBudgets()).toEqual(['groceries'])
  })

  it('תקציב יתום שכבר שמור לא יוצא לאף אחד, ונמחק בשמירה הבאה', () => {
    // כך זה נשאר בשרת לפני התיקון: הקטגוריה נמחקה, השורה של התקציב שלה לא
    db.prepare(`DELETE FROM categories WHERE household_id = ? AND id = 'travel'`).run(HH)
    expect(storedBudgets()).toEqual(['groceries', 'travel'])
    expect(readState(HH).budgets).toEqual([{ category: 'groceries', limit: 2000 }])

    // הלקוח שומר בחזרה את מה שקיבל
    writeState(HH, readState(HH))
    expect(storedBudgets()).toEqual(['groceries'])
  })

  it('קטגוריית ברירת מחדל שנמחקה וחוזרת בהחלפת סוג חוזרת בלי התקציב הישן', () => {
    writeState(HH, { categories: without('travel'), budgets: BUDGETS })
    expect(changeKind(HH, 'home')).toBe(1)

    const state = readState(HH)
    expect((state.categories as Array<{ id: string }>).map((c) => c.id)).toContain('travel')
    expect(state.budgets).toEqual([{ category: 'groceries', limit: 2000 }])
  })

  it('תקציב של קטגוריה שנוספה באותה שמירה נשמר', () => {
    const garden = { id: 'c_גינה_ab12', name: 'גינה', emoji: '🌱', color: '#1baf7a', necessity: 'semi', keywords: [], sortOrder: 99 }
    writeState(HH, {
      categories: [...homeCategories(), garden],
      budgets: [...BUDGETS, { category: garden.id, limit: 300 }],
    })
    expect(storedBudgets()).toEqual(['c_גינה_ab12', 'groceries', 'travel'])
  })
})
