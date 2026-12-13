import type { Budget, CategoryId, ContextNote, Frequency, Transaction } from '../types'
import { availableMonths, transactionMonth } from './analytics'
import type { CategoryIndex } from './categories'
import { noteCovers, splitEvents, type EventGroup } from './contextNotes'
import { settledMonths } from './coverage'
import { findRecurring, median, type PriceRise, type Recurring, type RecurringBasis } from './recurring'

/**
 * מנוע הצעות החיסכון.
 *
 * ארבעה עקרונות, וכל אחד מהם הוא תיקון למה שהטעה במסך הקודם:
 *  - הבסיס הוא ממוצע של חודשים מלאים, ולא החודש שפתוח על המסך. חודש עם 15 עסקאות
 *    נתן "47% מההוצאה החודשית".
 *  - כל עסקה נספרת בהצעה אחת לכל היותר, כך שהסכום למעלה הוא סכום שבאמת אפשר לחסוך.
 *  - כל הצעה נושאת את העסקאות שמהן היא נבנתה, כדי שאפשר יהיה לבדוק אותה.
 *  - אירוע (ספה חדשה, חתונה) אינו הרגל. הוא יוצא מהחישוב ומוצג לחוד.
 *
 * כאן מחושבים מספרים בלבד. הניסוח נעשה במסך, כדי שיעבור תרגום.
 */

export const SAVINGS_WINDOWS = [3, 6, 12] as const
export type SavingsWindow = (typeof SAVINGS_WINDOWS)[number]

export type IdeaKind = 'cancel' | 'price' | 'budget' | 'habit' | 'small'

export interface SavingIdea {
  /** יציב מחישוב לחישוב: הצעה שדחיתם לא חוזרת רק כי הסכום זז */
  key: string
  kind: IdeaKind
  /** בית העסק או הקטגוריה. ריק בהצעה שחוצה קטגוריות */
  name: string
  emoji: string
  category: CategoryId | null
  merchantKey?: string
  /** כמה זה עולה היום, בחודש */
  monthlyCost: number
  monthlySaving: number
  yearlySaving: number
  /** העסקאות שההצעה נשענת עליהן, מהחדשה לישנה */
  evidence: Transaction[]
  facts: {
    frequency?: Frequency
    /** כמה חיובים, כל אחד במרווח אחר */
    mixed?: boolean
    basis?: RecurringBasis
    rise?: PriceRise
    /** תקרת התקציב שקבעתם */
    limit?: number
    /** פעמים בחודש, בממוצע */
    visits?: number
    /** סכום ממוצע לפעם */
    ticket?: number
    /** כמה פעמים פחות בחודש */
    cut?: number
    /** הסכום זהה מחיוב לחיוב */
    steady?: boolean
  }
}

/** חודש אחד, מפוצל למה שחוזר ולמה שלא */
export interface MonthSplit {
  month: string
  everyday: number
  oneTime: number
  /** האם החודש נכנס לממוצע */
  counted: boolean
}

export interface SavingsReport {
  /** החודשים שמהם חושב הממוצע, מהחדש לישן */
  months: string[]
  /** אין אף חודש מלא, והמספרים נשענים על חודש חלקי */
  partial: boolean
  /** עד שנה אחורה, מהישן לחדש */
  history: MonthSplit[]
  /** ההוצאה השוטפת הממוצעת בחודש בכל קטגוריה */
  averages: Record<CategoryId, number>
  /** ההוצאה השוטפת הממוצעת בחודש, בלי האירועים */
  monthlyAverage: number
  ideas: SavingIdea[]
  /** הצעות שסימנתם כלא רלוונטיות, לצד ההקשר שמחזיק את ההחלטה */
  dismissed: Array<{ idea: SavingIdea; note: ContextNote }>
  monthlySaving: number
  yearlySaving: number
  /** מה לא נספר בממוצעים: אירועים שתיארתם, קניות שסומנו כחד-פעמיות */
  events: EventGroup[]
  /**
   * קניות גדולות שקרו פעם אחת, מתחילת הבסיס ועד היום. לא נספרו, ומזמינות הסבר —
   * גם כשהן מהחודש הזה, שעוד לא נכנס לממוצע.
   */
  oneTimeGuess: Transaction[]
  recurring: Recurring[]
}

/** כמה חודשים אחורה מציגים לצד ההצעות */
const HISTORY_MONTHS = 12
const LARGE_MIN = 1000
const LARGE_FACTOR = 3
const SMALL_MAX = 60

const sum = (rows: Transaction[]) => rows.reduce((s, t) => s + t.amount, 0)
const newestFirst = (rows: Transaction[]) =>
  [...rows].sort((a, b) => b.date.localeCompare(a.date) || b.amount - a.amount)

/**
 * קניות גדולות שנראות חד-פעמיות גם בלי שמישהו הסביר אותן: פי שלושה מקנייה רגילה
 * בקטגוריה, ובית העסק לא גבה סכום כזה באף חודש אחר. סופר גדול פעם בחודש לא נתפס
 * כאן, כי הוא חוזר.
 */
export function guessOneTime(rows: Transaction[], history: Transaction[], recurringKeys: Set<string>): Transaction[] {
  return newestFirst(
    rows.filter((t) => {
      if (t.amount < LARGE_MIN || t.installment || recurringKeys.has(t.merchantKey)) return false
      // בלי הקנייה עצמה: בקטגוריה עם מעט קניות היא הייתה מושכת אליה את החציון ומסתתרת בו
      const others = history.filter((o) => o.category === t.category && o.id !== t.id && o.amount > 0)
      if (t.amount < LARGE_FACTOR * median(others.map((o) => o.amount))) return false
      const months = new Set(
        history.filter((o) => o.merchantKey === t.merchantKey && o.amount >= t.amount / 2).map(transactionMonth),
      )
      return months.size <= 1
    }),
  )
}

export function buildSavings({
  transactions,
  notes,
  budgets,
  frequencies,
  cats,
  window = 3,
  now = new Date(),
}: {
  transactions: Transaction[]
  notes: ContextNote[]
  budgets: Budget[]
  frequencies: Record<string, Frequency>
  cats: CategoryIndex
  window?: SavingsWindow
  now?: Date
}): SavingsReport {
  const settled = settledMonths(transactions, now)
  // אין אף חודש מלא (ייבוא ראשון, חודש אחד חלקי) — עדיף לעבוד עם מה שיש ולומר על מה
  const known = (settled.length ? settled : availableMonths(transactions)).slice(0, HISTORY_MONTHS)
  const months = known.slice(0, window)
  const inBasis = new Set(months)
  const monthTotal = (list: Transaction[], month: string) => sum(list.filter((t) => transactionMonth(t) === month))

  const { everyday, events } = splitEvents(transactions, notes)
  const recurring = findRecurring(everyday, frequencies)
  const recurringKeys = new Set(recurring.filter((r) => !r.ended).map((r) => r.merchantKey))

  const since = known[known.length - 1] ?? ''
  const guesses = guessOneTime(everyday.filter((t) => transactionMonth(t) >= since), everyday, recurringKeys)
  const guessed = new Set(guesses.map((t) => t.id))
  const routine = everyday.filter((t) => !guessed.has(t.id))
  const rows = routine.filter((t) => inBasis.has(transactionMonth(t)))
  const perMonth = (total: number, divisor = months.length) => (divisor ? total / divisor : 0)

  const ideas: SavingIdea[] = []
  const claimed = new Set<string>()
  const add = (idea: Omit<SavingIdea, 'yearlySaving'>) =>
    ideas.push({ ...idea, yearlySaving: idea.monthlySaving * 12 })

  /* ---------- חיובים קבועים: לבטל, או להחזיר את המחיר הקודם ---------- */
  for (const r of recurring) {
    // התחייבות אינה הרגל: גם כשאין מה להציע עליה, היא לא נספרת בהצעות שלמטה
    for (const t of r.charges) claimed.add(t.id)
    if (r.ended) continue
    const base = {
      name: r.merchant,
      emoji: cats.byId(r.category).emoji,
      category: r.category,
      merchantKey: r.merchantKey,
      monthlyCost: r.monthlyCost,
      evidence: r.charges,
      facts: { frequency: r.frequency, mixed: r.mixed, basis: r.basis, rise: r.rise, steady: r.steady },
    }
    if (r.necessity === 'optional') {
      add({ ...base, key: `cancel:${r.merchantKey}`, kind: 'cancel', monthlySaving: r.monthlyCost })
    } else if (r.rise) {
      add({ ...base, key: `price:${r.merchantKey}`, kind: 'price', monthlySaving: r.rise.monthly })
    }
  }
  const savedIn = (category: CategoryId) =>
    ideas.filter((i) => i.category === category).reduce((s, i) => s + i.monthlySaving, 0)

  /*
   * חודש שבו אירוע מכסה את כל הקטגוריה אינו חודש של אפס הוצאות בה, אלא חודש
   * שאין עליו תשובה. לכן הוא יוצא גם מהמכנה, ולא מוריד את הממוצע.
   */
  const monthsFor = (category: CategoryId) =>
    months.filter(
      (m) => !notes.some((n) => n.effect === 'one_time' && !n.merchantKey && n.category === category && noteCovers(n, m)),
    )
  const averages = Object.fromEntries(
    cats.list.map(({ id }) => {
      const counted = monthsFor(id)
      const mine = rows.filter((t) => t.category === id && counted.includes(transactionMonth(t)))
      return [id, perMonth(sum(mine), counted.length)]
    }),
  )

  /* ---------- חריגה קבועה מתקציב: המספר הוא של המשתמש, לא שלנו ---------- */
  const overBudget = new Set<CategoryId>()
  for (const { category, limit } of budgets) {
    const counted = monthsFor(category)
    if (!(limit > 0) || !counted.length || !cats.list.some((c) => c.id === category)) continue
    const all = rows.filter((t) => t.category === category && counted.includes(transactionMonth(t)))
    const average = perMonth(sum(all), counted.length)
    const saving = average - limit - savedIn(category)
    if (saving < 50 || saving < limit * 0.05) continue
    overBudget.add(category)
    const evidence = all.filter((t) => !claimed.has(t.id))
    for (const t of rows) if (t.category === category) claimed.add(t.id)
    add({
      key: `budget:${category}`,
      kind: 'budget',
      name: cats.byId(category).name,
      emoji: cats.byId(category).emoji,
      category,
      monthlyCost: average,
      monthlySaving: saving,
      evidence: newestFirst(evidence.length ? evidence : all),
      facts: { limit },
    })
  }

  /* ---------- הרגלים: קטגוריות מותרות שחוזרות חודש אחרי חודש ---------- */
  for (const cat of cats.list) {
    if (cat.necessity !== 'optional' && !rows.some((t) => t.category === cat.id && t.necessity === 'optional')) continue
    if (overBudget.has(cat.id)) continue
    const counted = monthsFor(cat.id)
    const mine = rows.filter(
      (t) =>
        t.category === cat.id &&
        t.necessity === 'optional' &&
        !claimed.has(t.id) &&
        !t.installment &&
        counted.includes(transactionMonth(t)),
    )
    // קנייה בחודש אחד בלבד היא לא הרגל, גם כשהיא גדולה
    const present = new Set(mine.map(transactionMonth)).size
    if (present < Math.min(2, counted.length)) continue
    const average = perMonth(sum(mine), counted.length)
    const visits = mine.length / counted.length
    if (average < 100) continue

    const ticket = average / visits
    const cut = visits >= 3 ? Math.max(1, Math.round(visits / 4)) : undefined
    for (const t of mine) claimed.add(t.id)
    add({
      key: `habit:${cat.id}`,
      kind: 'habit',
      name: cat.name,
      emoji: cat.emoji,
      category: cat.id,
      monthlyCost: average,
      monthlySaving: cut ? cut * ticket : average * 0.25,
      evidence: newestFirst(mine),
      facts: { visits, ticket, cut },
    })
  }

  /* ---------- קניות קטנות שלא נכנסו לאף הצעה ---------- */
  const small = rows.filter(
    (t) => !claimed.has(t.id) && !t.installment && t.necessity !== 'mandatory' && t.amount > 0 && t.amount <= SMALL_MAX,
  )
  if (months.length && small.length / months.length >= 5) {
    const average = perMonth(sum(small))
    add({
      key: 'small',
      kind: 'small',
      name: '',
      emoji: '🪙',
      category: null,
      monthlyCost: average,
      monthlySaving: average / 2,
      evidence: newestFirst(small),
      facts: { visits: small.length / months.length, ticket: sum(small) / small.length },
    })
  }

  const decisions = new Map(notes.filter((n) => n.effect === 'dismiss' && n.ref).map((n) => [n.ref!, n]))
  const sorted = ideas.filter((i) => i.monthlySaving >= 10).sort((a, b) => b.monthlySaving - a.monthlySaving)
  const active = sorted.filter((i) => !decisions.has(i.key))
  const monthlySaving = active.reduce((s, i) => s + i.monthlySaving, 0)

  const basisStart = months[months.length - 1] ?? ''
  return {
    months,
    partial: !settled.length,
    history: [...known].reverse().map((month) => {
      const kept = monthTotal(routine, month)
      return { month, everyday: kept, oneTime: monthTotal(transactions, month) - kept, counted: inBasis.has(month) }
    }),
    averages,
    monthlyAverage: perMonth(sum(rows)),
    ideas: active,
    dismissed: sorted.filter((i) => decisions.has(i.key)).map((idea) => ({ idea, note: decisions.get(idea.key)! })),
    monthlySaving,
    yearlySaving: monthlySaving * 12,
    events,
    oneTimeGuess: guesses.filter((t) => transactionMonth(t) >= basisStart),
    recurring,
  }
}
