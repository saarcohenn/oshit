import type { Budget, Category } from '../types'

/**
 * התקציבים של הקטגוריות שקיימות עכשיו.
 *
 * תקציב נשמר לפי מזהה הקטגוריה, ולכן קטגוריה שנמחקה יכלה להשאיר אחריה
 * תקציב יתום: במסך התקציבים אין לו שורה, אבל הסכום, הספירה והניצול כללו
 * אותו, ולא הייתה דרך לראות אותו או למחוק אותו משם.
 */
export function budgetsForCategories(
  budgets: Budget[],
  categories: Array<Pick<Category, 'id'>>,
): Budget[] {
  const ids = new Set(categories.map((c) => c.id))
  return budgets.filter((b) => ids.has(b.category))
}
