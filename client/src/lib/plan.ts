import type { Goal, Income, PlannedChange, Transaction, TxAnnotation } from '../types'

/** האם ההכנסה שהוקלדה חלה על החודש. כמה באמת נכנס קובע קובץ העו"ש (lib/income.ts) */
export function activeInMonth(i: Income, month: string): boolean {
  if (i.kind !== 'recurring') return i.month === month
  // הכנסה קבועה חלה מהחודש שהוגדר ואילך. בלי גבולות היא חלה תמיד,
  // וזו ההתנהגות שהייתה קודם — נשמרת כברירת מחדל לנתונים ישנים
  if (i.fromMonth && month < i.fromMonth) return false
  if (i.toMonth && month > i.toMonth) return false
  return true
}

/**
 * הכנסה חדשה, לפני שהמשתמש מילא אותה.
 *
 * המקור מתחיל ריק. קודם הוא התחיל כ"משכורת", וערך מוכן מראש נראה כמו תווית
 * קבועה ולא כמו שדה: כל שורה שנוספה נשארה "משכורת", גם כשהייתה מענק,
 * שכר דירה או המשכורת של בן הזוג. שדה ריק מציג רמז ומזמין למלא אותו.
 */
export function newIncome(id: string): Income {
  return { id, name: '', amount: 0, kind: 'recurring', owner: '' }
}

/**
 * החודש שאליו היעד מכוון, בין אם נקבע לו תאריך מדויק ובין אם רק חודש.
 * כל חישוב שמסתכל על "מתי" חייב לעבור דרך כאן — אחרת יעד עם תאריך מדויק
 * ייראה כאילו אין לו מועד בכלל.
 */
export function goalDueMonth(goal: Goal): string | undefined {
  return goal.targetDate ? goal.targetDate.slice(0, 7) : goal.targetMonth
}

export interface GoalProgress {
  goal: Goal
  /** תשלומים שאותרו בעסקאות בפועל דרך הקטגוריה המקושרת או שיוך ידני */
  paidFromTransactions: number
  /** סך ששולם — אוטומטי + ידני */
  paid: number
  remaining: number
  percent: number
  /** מספר החודשים שנותרו עד חודש היעד, כולל החודש הנוכחי */
  monthsLeft: number | null
  /** כמה צריך להפריש כל חודש כדי להגיע ליעד בזמן */
  monthlyNeeded: number | null
  overdue: boolean
}

/**
 * מחשב התקדמות ליעד.
 * תשלומים נספרים משני מקורות: עסקאות ששויכו ליעד ידנית, ועסקאות בקטגוריה המקושרת.
 * שיוך ידני גובר — עסקה ששויכה ליעד אחר לא תיספר כאן גם אם הקטגוריה מתאימה.
 */
export function goalProgress(
  goal: Goal,
  transactions: Transaction[],
  goalIdByTx: Record<string, string | undefined>,
  currentMonth: string,
): GoalProgress {
  const related = transactionsForGoal(goal, transactions, goalIdByTx)
  const paidFromTransactions = related.reduce((s, t) => s + t.amount, 0)

  const paid = paidFromTransactions + goal.paidManual
  // יעד שסומן כהושלם אינו דורש עוד הפרשה, גם אם על הנייר נותרה יתרה —
  // לרוב סימן שההפרש שולם ממקור שאינו מנוהל כאן
  const remaining = goal.done ? 0 : Math.max(0, goal.targetAmount - paid)
  const percent = goal.targetAmount > 0 ? Math.min(100, Math.round((paid / goal.targetAmount) * 100)) : 0

  let monthsLeft: number | null = null
  let overdue = false
  const due = goalDueMonth(goal)
  if (due && !goal.done) {
    monthsLeft = monthsBetween(currentMonth, due)
    if (monthsLeft < 0) {
      overdue = true
      monthsLeft = 0
    }
  }

  const monthlyNeeded =
    monthsLeft === null ? null : monthsLeft > 0 ? Math.ceil(remaining / monthsLeft) : remaining

  return { goal, paidFromTransactions, paid, remaining, percent, monthsLeft, monthlyNeeded, overdue }
}

/** כמה צריך להפריש בחודש כדי להגיע לכל היעדים בזמן */
export function goalsMonthlyNeeded(
  goals: Goal[],
  transactions: Transaction[],
  annotations: Record<string, TxAnnotation>,
  month: string,
): number {
  const goalIdByTx = Object.fromEntries(Object.entries(annotations).map(([id, a]) => [id, a.goalId]))
  return goals.reduce((sum, g) => sum + (goalProgress(g, transactions, goalIdByTx, month).monthlyNeeded ?? 0), 0)
}

/**
 * העסקאות שנספרות ליעד.
 * שני מקורות: עסקה ששויכה ליעד ידנית, ועסקה בקטגוריה המקושרת שלא שויכה לשום יעד אחר.
 * לכן הוצאות ירח דבש יכולות להגיע מקטגוריות שונות — טיסה, מלון, וגם עסקה
 * שסווגה כ"מסעדות" אבל שויכה ידנית ליעד.
 */
export function transactionsForGoal(
  goal: Goal,
  transactions: Transaction[],
  goalIdByTx: Record<string, string | undefined>,
): Transaction[] {
  return transactions.filter((t) => {
    const assigned = goalIdByTx[t.id]
    if (assigned) return assigned === goal.id
    return !!goal.linkedCategory && t.category === goal.linkedCategory
  })
}

/** מספר החודשים מ-from עד to ועד בכלל. אותו חודש => 1 */
export function monthsBetween(from: string, to: string): number {
  const [fy, fm] = from.split('-').map(Number)
  const [ty, tm] = to.split('-').map(Number)
  if (!fy || !ty) return 0
  return (ty - fy) * 12 + (tm - fm) + 1
}

export function addMonths(month: string, count: number): string {
  const [y, m] = month.split('-').map(Number)
  const total = y * 12 + (m - 1) + count
  const year = Math.floor(total / 12)
  const monthIdx = total % 12
  return `${year}-${String(monthIdx + 1).padStart(2, '0')}`
}

/** ההפרש החודשי שהשינוי המתוכנן ייצור. חיובי = חיסכון */
export function changeSaving(change: PlannedChange): number {
  return change.currentMonthly - change.futureMonthly
}

/** ההוצאה החודשית מהשינויים המתוכננים, כפי שהיא בחודש מסוים */
export function plannedChangeCost(changes: PlannedChange[], month: string): number {
  return changes.reduce(
    (sum, c) => sum + (month >= c.fromMonth ? c.futureMonthly : c.currentMonthly),
    0,
  )
}

export interface MonthlyPicture {
  income: number
  expenses: number
  /** מה שנשאר בסוף החודש לפני הפרשה ליעדים */
  net: number
  /** סך ההפרשה החודשית הדרושה לכל היעדים */
  goalsMonthly: number
  /** מה שנשאר אחרי ההפרשה ליעדים */
  free: number
  savingRate: number
}

export function monthlyPicture(income: number, expenses: number, goalsMonthly: number): MonthlyPicture {
  const net = income - expenses
  return {
    income,
    expenses,
    net,
    goalsMonthly,
    free: net - goalsMonthly,
    savingRate: income > 0 ? Math.round((net / income) * 100) : 0,
  }
}
