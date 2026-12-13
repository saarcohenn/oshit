import type { AppState, Category, CategoryId, Necessity } from '../types'
import { budgetsForCategories } from './budgets'

export const NECESSITY_LABEL: Record<Necessity, string> = {
  mandatory: 'חובה',
  semi: 'חצי-חובה',
  optional: 'מותרות',
}

export const NECESSITY_COLOR: Record<Necessity, string> = {
  mandatory: '#2e9e6b',
  semi: '#d18f2e',
  optional: '#d94f70',
}

export const NECESSITY_HELP: Record<Necessity, string> = {
  mandatory: 'הוצאה שאי אפשר לוותר עליה — שכר דירה, חשבונות, ביטוח, מזון בסיסי',
  semi: 'הוצאה נחוצה שאפשר להוזיל — דלק, חניה, קניות שוטפות',
  optional: 'הוצאה שאפשר לוותר עליה או לצמצם — מסעדות, מנויים, בילויים',
}

export const NECESSITIES: Necessity[] = ['mandatory', 'semi', 'optional']

/** הקטגוריה שאליה נופלות עסקאות שקטגוריית המקור שלהן נמחקה */
export const FALLBACK_CATEGORY: CategoryId = 'other'

/** ממלא מקום לקטגוריה שנמחקה, כדי שעסקה ישנה לא תפיל את המסך */
export function unknownCategory(id: CategoryId): Category {
  return {
    id,
    name: id === FALLBACK_CATEGORY ? 'שונות' : `קטגוריה שנמחקה (${id})`,
    emoji: '❓',
    color: '#9aa0a6',
    necessity: 'semi',
    keywords: [],
    sortOrder: 999,
  }
}

export interface CategoryIndex {
  /** הקטגוריות לפי סדר התצוגה שנקבע */
  list: Category[]
  byId: (id: CategoryId) => Category
}

export function buildCategoryIndex(categories: Category[]): CategoryIndex {
  const map = new Map(categories.map((c) => [c.id, c]))
  return {
    list: [...categories].sort((a, b) => a.sortOrder - b.sortOrder),
    byId: (id) => map.get(id) ?? map.get(FALLBACK_CATEGORY) ?? unknownCategory(id),
  }
}

/**
 * מזהה קטגוריה לפי שם בית העסק.
 * סדר התצוגה קובע גם קדימות: הקטגוריה הראשונה שאחת ממילות המפתח שלה מוכלת
 * בשם בית העסק מנצחת. כך אפשר להציב חריגים לפני כללים רחבים — למשל
 * "חשמל ומיזוג" (חנות) לפני "חשמל" (חשבון התשתית).
 */
export function guessCategory(merchant: string, categories: Category[]): CategoryId {
  const m = merchant.toLowerCase().trim()
  const ordered = [...categories].sort((a, b) => a.sortOrder - b.sortOrder)
  for (const category of ordered) {
    for (const keyword of category.keywords) {
      const needle = keyword.trim().toLowerCase()
      if (needle && m.includes(needle)) return category.id
    }
  }
  return FALLBACK_CATEGORY
}

/**
 * מעביר לקטגוריה אחרת את העסקאות של קטגוריה שנמחקת: גם את אלה שסווגו אליה
 * אוטומטית, וגם את כללי בית העסק שמפנים אליה (שם נשמר כל שיוך ידני).
 * יעדים ותקציבים לא עוברים — withCategories מטפל בהם כשהקטגוריה יוצאת מהערכה.
 */
export function reassignTransactions(state: AppState, from: CategoryId, to: CategoryId): AppState {
  return {
    ...state,
    transactions: state.transactions.map((t) => (t.category === from ? { ...t, category: to } : t)),
    merchantRules: state.merchantRules.map((r) => (r.category === from ? { ...r, category: to } : r)),
    contextNotes: state.contextNotes.map((n) => (n.category === from ? { ...n, category: to } : n)),
  }
}

/**
 * שומר ערכת קטגוריות חדשה, ומנתק את מה שעוד הצביע על קטגוריה שיצאה ממנה.
 *
 * - תקציב של קטגוריה שאינה קיימת נמחק. לא היה לו מקום במסך, אבל הוא נספר בסך.
 * - יעד שהיה מקושר אליה מתנתק, וממשיך לספור רק עסקאות ששויכו אליו ידנית.
 *   הוא לא עובר לקטגוריית ההעברה: ברירת המחדל שלה היא "שונות", ושם הוא היה
 *   סופר כל עסקה כתשלום עבורו.
 * - הקשר שתיאר אותה נשאר עם הטקסט שלו, ומפסיק להוציא קניות מהממוצעים.
 * - כלל בית עסק שעוד מפנה אליה מאבד את הקטגוריה, והעסקאות הבאות של בית העסק
 *   יסווגו אוטומטית. כלל שיש מאחוריו עסקאות כבר הועבר ב-reassignTransactions,
 *   ולכן נשארים כאן רק כללים של בתי עסק שאין להם עסקאות.
 *
 * יעדים וכללים מתנתקים רק מקטגוריות שהוסרו בשינוי הזה. קישור ישן לקטגוריה
 * שנמחקה מזמן עוד סופר עסקאות שכללים ישנים מפנים לאותו מזהה, ושינוי של צבע
 * או של שם בקטגוריה אחרת לא אמור לנתק אותו בשקט.
 */
export function withCategories(state: AppState, categories: Category[]): AppState {
  const kept = new Set(categories.map((c) => c.id))
  const removed = new Set(state.categories.map((c) => c.id).filter((id) => !kept.has(id)))
  const next: AppState = {
    ...state,
    categories,
    budgets: budgetsForCategories(state.budgets, categories),
  }
  if (!removed.size) return next
  return {
    ...next,
    goals: state.goals.map((g) =>
      g.linkedCategory && removed.has(g.linkedCategory) ? { ...g, linkedCategory: undefined } : g,
    ),
    merchantRules: state.merchantRules.map((r) =>
      r.category && removed.has(r.category) ? { ...r, category: undefined } : r,
    ),
    contextNotes: state.contextNotes.map((n) =>
      n.category && removed.has(n.category) ? { ...n, category: undefined } : n,
    ),
  }
}
