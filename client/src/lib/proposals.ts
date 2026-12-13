import type { AppState, CategoryId, ContextNote, Goal, Income, OshProposal, Transaction } from '../types'
import { newNote } from './contextNotes'
import { normalizeMerchant } from './merchant'
import { groupPayees, withStoreRule } from './payee'

/**
 * ההצעות של Osh, מתורגמות לשינוי בנתונים.
 *
 * Osh מכיר שמות ולא מזהים, ולכן ההתאמה לקטגוריה ולבית העסק נעשית כאן. מה שלא
 * נמצא לא מנוחש: ההצעה מוצגת בלי כפתור הוספה, עם הסבר מה חסר.
 */

export interface ResolvedProposal {
  /** השינוי עצמו. ‏null כשחסר משהו שבלעדיו אין מה להוסיף */
  apply: ((state: AppState) => AppState) | null
  /** מה לא נמצא: קטגוריה, בית עסק, או כמה בתי עסק שמתאימים לאותו שם */
  problem?: 'category' | 'merchant' | 'merchants'
  /** ההקשר שייכנס, כדי שאפשר יהיה לערוך אותו קודם */
  note?: ContextNote
  /** בית העסק כפי שהוא מופיע באפליקציה */
  merchant?: string
  /** פריט באותו שם כבר קיים, ויתעדכן במקום להיכנס פעם שנייה */
  updates?: boolean
}

const id = () => Math.random().toString(36).slice(2, 10)
const plain = (text: string) => normalizeMerchant(text).replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim()

export function findCategory(name: string | null, state: AppState): CategoryId | undefined {
  if (!name) return undefined
  return state.categories.find((c) => plain(c.name) === plain(name))?.id
}

/** בית עסק לפי שם שאדם כתב. שם זהה קודם; אחרת שם שמכיל אותו, ורק אם יש אחד כזה */
export function findMerchant(
  name: string,
  transactions: Transaction[],
): { merchantKey: string; merchant: string } | 'none' | 'many' {
  const wanted = plain(name)
  if (wanted.length < 2) return 'none'
  const names = new Map<string, { merchant: string; forms: Set<string> }>()
  for (const t of transactions) {
    const entry = names.get(t.merchantKey) ?? { merchant: t.merchant, forms: new Set([plain(t.merchantKey)]) }
    entry.forms.add(plain(t.merchant))
    if (t.bankName) entry.forms.add(plain(t.bankName))
    names.set(t.merchantKey, entry)
  }
  const find = (test: (form: string) => boolean) =>
    [...names].filter(([, { forms }]) => [...forms].some((f) => f && test(f))).map(([merchantKey, { merchant }]) => ({ merchantKey, merchant }))

  const exact = find((f) => f === wanted)
  if (exact.length) return exact[0]
  // הבנק מקצר שמות ל-14 תווים, ולכן גם הכיוון ההפוך הוא התאמה
  const close = find((f) => f.includes(wanted) || (f.length >= 5 && wanted.includes(f)))
  return close.length === 1 ? close[0] : close.length ? 'many' : 'none'
}

/** מעדכן את הפריט שההצעה מדברת עליו, או מוסיף חדש בראש הרשימה */
function upsert<T>(list: T[], isSame: (x: T) => boolean, patch: Partial<T>, fresh: () => T): T[] {
  const index = list.findIndex(isSame)
  return index < 0 ? [fresh(), ...list] : list.map((x, i) => (i === index ? { ...x, ...patch } : x))
}

export type Undo = (state: AppState) => AppState

/** הרשימות שהצעה יכולה לשנות, ומה מזהה פריט בכל אחת */
const LISTS = {
  contextNotes: 'id',
  goals: 'id',
  plannedChanges: 'id',
  incomes: 'id',
  budgets: 'category',
  merchantRules: 'merchantKey',
} as const

type Item = Record<string, unknown>

/**
 * ביטול של הצעה שנוספה: מה שנוצר נמחק, ומה שהשתנה חוזר לערך הקודם שלו.
 * שדה שנערך ביד אחרי ההוספה נשאר כמו שהוא.
 */
export function undoOf(before: AppState, after: AppState): Undo {
  const steps = Object.entries(LISTS).flatMap(([list, key]) => {
    const old = new Map((before[list as keyof typeof LISTS] as unknown as Item[]).map((x) => [x[key], x]))
    return (after[list as keyof typeof LISTS] as unknown as Item[])
      .filter((x) => old.get(x[key]) !== x)
      .map((now) => ({ list: list as keyof typeof LISTS, key, was: old.get(now[key]), now }))
  })
  const back = (item: Item, was: Item, now: Item): Item => {
    const next = { ...item }
    for (const field of new Set([...Object.keys(was), ...Object.keys(now)])) {
      if (was[field] === now[field] || item[field] !== now[field]) continue
      if (was[field] === undefined) delete next[field]
      else next[field] = was[field]
    }
    return next
  }
  return (state) =>
    steps.reduce((s, { list, key, was, now }) => {
      // כלל של בית עסק שנוצר כאן עשוי לקבל בינתיים גם שם או קטגוריה, והם לא חלק מההצעה
      const origin = was ?? (list === 'merchantRules' ? { [key]: now[key] } : null)
      const items = (s[list] as unknown as Item[]).flatMap((x) => {
        if (x[key] !== now[key]) return [x]
        if (!origin) return []
        const restored = back(x, origin, now)
        return was || Object.keys(restored).length > 1 ? [restored] : []
      })
      return { ...s, [list]: items }
    }, state)
}

export function resolveProposal(p: OshProposal, state: AppState, transactions: Transaction[]): ResolvedProposal {
  switch (p.type) {
    case 'context_note': {
      const found = p.merchant ? findMerchant(p.merchant, transactions) : 'none'
      const note = newNote({
        text: p.text,
        effect: p.effect,
        fromMonth: p.fromMonth ?? undefined,
        toMonth: p.toMonth ?? undefined,
        amount: p.amount ?? undefined,
        category: findCategory(p.category, state),
        merchantKey: typeof found === 'string' ? undefined : found.merchantKey,
        source: 'chat',
      })
      /*
       * אירוע שדיבר על בית עסק אחד שלא נמצא היה חל על כל הקטגוריה שלו, ומוציא מהממוצעים
       * קניות שלא קשורות אליו. בעריכה רואים אילו קניות הוא תופס, ובוחרים.
       */
      if (p.merchant && typeof found === 'string' && p.effect === 'one_time') {
        return { apply: null, problem: found === 'many' ? 'merchants' : 'merchant', note }
      }
      return {
        apply: (prev) => ({ ...prev, contextNotes: [...prev.contextNotes, note] }),
        note,
        merchant: typeof found === 'string' ? undefined : found.merchant,
      }
    }

    case 'merchant_frequency': {
      const found = findMerchant(p.merchant, transactions)
      if (typeof found === 'string') return { apply: null, problem: found === 'many' ? 'merchants' : 'merchant' }
      const { merchantKey, merchant } = found
      return {
        merchant,
        apply: (prev) => ({
          ...prev,
          merchantRules: withStoreRule(prev.merchantRules, groupPayees(prev.transactions, prev.merchantRules), merchantKey, {
            frequency: p.frequency,
          }),
        }),
      }
    }

    case 'goal': {
      const patch = { targetAmount: p.amount, ...(p.month ? { targetMonth: p.month, targetDate: undefined } : {}) }
      // "חופשה" שהושגה בשנה שעברה היא יעד אחר, והכסף ששולם עליה לא נספר בחדש
      const isSame = (g: Goal) => !g.done && plain(g.name) === plain(p.name)
      return {
        updates: state.goals.some(isSame),
        apply: (prev) => ({
          ...prev,
          goals: upsert(prev.goals, isSame, patch, () => ({
            id: id(),
            name: p.name,
            emoji: p.emoji,
            paidManual: 0,
            ...patch,
          })),
        }),
      }
    }

    case 'planned_change': {
      const { name, currentMonthly, futureMonthly, fromMonth } = p
      const patch = { currentMonthly, futureMonthly, fromMonth }
      const isSame = (c: { name: string }) => plain(c.name) === plain(name)
      return {
        updates: state.plannedChanges.some(isSame),
        apply: (prev) => ({
          ...prev,
          plannedChanges: upsert(prev.plannedChanges, isSame, patch, () => ({ id: id(), name, ...patch })),
        }),
      }
    }

    case 'income': {
      const patch = { amount: p.amount, kind: p.kind, month: p.kind === 'oneoff' ? (p.month ?? undefined) : undefined }
      // בונוס ביוני ובונוס בדצמבר הם שתי הכנסות
      const isSame = (i: Income) =>
        plain(i.name) === plain(p.name) && i.kind === p.kind && (p.kind === 'recurring' || i.month === patch.month)
      return {
        updates: state.incomes.some(isSame),
        apply: (prev) => ({
          ...prev,
          incomes: upsert(prev.incomes, isSame, patch, () => ({ id: id(), name: p.name, ...patch })),
        }),
      }
    }

    case 'budget': {
      const category = findCategory(p.category, state)
      if (!category) return { apply: null, problem: 'category' }
      return {
        updates: state.budgets.some((b) => b.category === category),
        apply: (prev) => ({
          ...prev,
          budgets: [...prev.budgets.filter((b) => b.category !== category), { category, limit: p.amount }],
        }),
      }
    }
  }
}
