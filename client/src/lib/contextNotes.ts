import type { ContextNote, Transaction } from '../types'
import { transactionMonth } from './analytics'

/**
 * ההקשר שהמשתמש סיפר, ומה הוא עושה לחישובים.
 *
 * "קנינו ספה וסידרנו את הסלון" מסביר למה דצמבר נראה ככה. בלי זה האפליקציה
 * רואה קפיצה בקניות, ומציעה לקצץ רבע ממשהו שלא יחזור.
 */

/** האם ההקשר חל על החודש. גבול ריק הוא גבול פתוח */
export function noteCovers(note: ContextNote, month: string): boolean {
  if (note.fromMonth && month < note.fromMonth) return false
  if (note.toMonth && month > note.toMonth) return false
  return true
}

/**
 * האם הקנייה שייכת לאירוע שההקשר מתאר.
 *
 * צריך קטגוריה או בית עסק: הקשר בלעדיהם מסביר חודש שלם, ואין דרך לדעת אילו
 * מהקניות בו הן האירוע. החודש נבדק גם לפי יום הקנייה וגם לפי החיוב — ספה
 * שנקנתה בדצמבר מחויבת בינואר, ושניהם "החודש" בעיני מי שקנה.
 */
export function noteMatches(note: ContextNote, t: Transaction): boolean {
  if (note.merchantKey ? t.merchantKey !== note.merchantKey : !note.category || t.category !== note.category) {
    return false
  }
  return noteCovers(note, t.date.slice(0, 7)) || noteCovers(note, transactionMonth(t))
}

export function transactionsOfNote(note: ContextNote, transactions: Transaction[]): Transaction[] {
  return transactions
    .filter((t) => noteMatches(note, t))
    .sort((a, b) => b.date.localeCompare(a.date) || b.amount - a.amount)
}

/** קבוצת קניות שאינה שגרה: אירוע שתיארתם, או קניות שסומנו אחת-אחת כחד-פעמיות */
export interface EventGroup {
  note: ContextNote | null
  transactions: Transaction[]
  total: number
}

/**
 * מפריד בין השגרה לבין האירועים.
 *
 * כל מה ששואל "כמה אנחנו מוציאים בדרך כלל" מסתכל על everyday בלבד. הכסף של
 * האירוע לא נעלם: הוא נספר בחודש שלו, ומוצג לחוד כדי שיהיה ברור מה לא נכלל.
 */
export function splitEvents(
  transactions: Transaction[],
  notes: ContextNote[],
): { everyday: Transaction[]; events: EventGroup[] } {
  const active = notes.filter((n) => n.effect === 'one_time')
  const groups = new Map<ContextNote | null, Transaction[]>()
  const everyday: Transaction[] = []

  for (const t of transactions) {
    const note = active.find((n) => noteMatches(n, t))
    if (!note && !t.oneOff) {
      everyday.push(t)
      continue
    }
    const list = groups.get(note ?? null) ?? []
    list.push(t)
    groups.set(note ?? null, list)
  }

  const events = [...groups.entries()]
    .map(([note, list]) => ({
      note,
      transactions: list.sort((a, b) => b.date.localeCompare(a.date) || b.amount - a.amount),
      total: list.reduce((s, t) => s + t.amount, 0),
    }))
    .sort((a, b) => b.total - a.total)
  return { everyday, events }
}

/**
 * ממה קוראים חיובים קבועים: השגרה, ובתוך אירוע גם בית עסק שמחייב אתכם מחוץ לו.
 *
 * הקשר על קטגוריה שלמה ("טלפון חדש" בתקשורת) לוקח מהשגרה גם את חשבון הסלולר של אותו
 * חודש, ובלי זה הוא נראה כאילו הופסק.
 */
export function repeatingRows(
  transactions: Transaction[],
  { everyday, events }: Pick<ReturnType<typeof splitEvents>, 'everyday' | 'events'>,
): Transaction[] {
  const kept = new Set(everyday)
  const usual = new Set(everyday.map((t) => t.merchantKey))
  for (const { note, transactions: list } of events) {
    if (!note || note.merchantKey) continue
    for (const t of list) if (!t.oneOff && usual.has(t.merchantKey)) kept.add(t)
  }
  return transactions.filter((t) => kept.has(t))
}

/** ההקשרים שמסבירים את החודש — מה שמוצג לצד המספרים שלו */
export function notesForMonth(notes: ContextNote[], month: string): ContextNote[] {
  return notes.filter((n) => (n.effect === 'info' || n.effect === 'one_time') && noteCovers(n, month))
}

export function newNote(patch: Omit<ContextNote, 'id' | 'createdAt'>, now = new Date()): ContextNote {
  return {
    id: `ctx_${now.getTime().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    createdAt: now.toISOString(),
    ...patch,
  }
}
