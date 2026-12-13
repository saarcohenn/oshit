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

describe('הקשר', () => {
  const full = {
    id: 'n_1',
    text: 'ספה חדשה ושיפוץ בסלון',
    effect: 'one_time',
    fromMonth: '2026-12',
    toMonth: '2027-01',
    amount: 9000,
    category: 'home',
    source: 'chat',
    createdAt: '2026-12-13T08:00:00.000Z',
  }
  const bare = { id: 'n_2', text: '', effect: 'dismiss', ref: 'cancel:gym', source: 'manual', createdAt: '2026-12-14T08:00:00.000Z' }

  it('הערות נשמרות וחוזרות בדיוק כמו שנשלחו, בלי שדות ריקים', () => {
    writeState(HH, { contextNotes: [full, bare] })
    expect(readState(HH).contextNotes).toEqual([full, bare])
  })

  it('לקוח ישן שלא מכיר הערות לא מוחק אותן', () => {
    writeState(HH, { contextNotes: [full] })
    writeState(HH, { budgets: BUDGETS })
    expect(readState(HH).contextNotes).toEqual([full])
    writeState(HH, { contextNotes: [] })
    expect(readState(HH).contextNotes).toEqual([])
  })

  it('ההחלטה לאיזה בית עסק שם שייך נשמרת', () => {
    const rules = [
      { merchantKey: 'עירית אלון', store: 'ארנונה אלון' },
      { merchantKey: 'ארנונה אלון', alias: 'הארנונה שלנו', frequency: 'bimonthly', store: 'ארנונה אלון' },
    ]
    writeState(HH, { merchantRules: rules })
    expect(readState(HH).merchantRules).toEqual(expect.arrayContaining(rules))
  })

  it('הקישור של הכנסה למקור בעו"ש נשמר', () => {
    const linked = { id: 'i_1', name: 'משכורת', amount: 12000, kind: 'recurring', bankKey: 'משכורת' }
    const typed = { id: 'i_2', name: 'קצבה', amount: 170, kind: 'recurring' }
    writeState(HH, { incomes: [linked, typed] })
    const incomes = readState(HH).incomes as Array<{ id: string; bankKey?: string }>
    expect(incomes.map((i) => [i.id, i.bankKey])).toEqual([
      ['i_1', 'משכורת'],
      ['i_2', undefined],
    ])
  })
})
