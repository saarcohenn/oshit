import type { AppState, Transaction } from '../types'
import { betterMerchantName, mergeSightings } from './identity'
import { normalizeMerchant } from './merchant'
import { moveNotes } from './payee'

/** תוצאת מיזוג של קובץ אחד לתוך הנתונים הקיימים */
export interface ImportSummary {
  added: number
  updated: number
  unchanged: number
  /** כבר היו במערכת, אך הגיעו הפעם ממקור אחר — נמנעה ספירה כפולה */
  alsoSeen: number
  /** סכום העסקאות החדשות בלבד */
  newTotal: number
}

type Lists = Pick<AppState, 'transactions' | 'merchantRules' | 'contextNotes'>

/**
 * עסקה שכבר קיימת ומגיעה שוב, מאותו קובץ או ממקור אחר.
 *
 * הסכום ותאריך החיוב הם של הקובץ החדש, כי הם נעשים סופיים עם הזמן. השם הארוך יותר
 * מנצח, כי הבנק מקצר ל-14 תווים, והמפתח והקטגוריה הולכים איתו: שניהם נגזרים ממנו,
 * ושני בתי עסק שמתחילים באותן מילים היו מתאחדים לפי השם הקצר. סימון חד-פעמי ושיוך
 * לאדם נעשו ביד, ולא קיימים באף קובץ.
 */
function mergeRow(was: Transaction, now: Transaction): Transaction {
  const merchant = betterMerchantName(was.merchant, now.merchant)
  const { category, necessity } = merchant === now.merchant.trim() ? now : was
  return {
    ...now,
    merchant,
    merchantKey: normalizeMerchant(merchant),
    category,
    necessity,
    sightings: mergeSightings(was.sightings, now.sightings),
    oneOff: was.oneOff,
    person: was.person,
  }
}

/**
 * ממזג קובץ חדש לתוך הנתונים ומדווח מה בדיוק קרה.
 *
 * הזיהוי הוא לפי מזהה העסקה, ולכן ייבוא של אותו חודש שוב מוסיף רק את מה שהתווסף
 * מאז. כשקובץ משלים שם שנחתך, מה שהגדרתם על השם הקצר עובר גם לשם המלא: אחרת הוא
 * היה נשאר על שם שאין לו עסקאות.
 */
export function mergeImport(state: Lists, incoming: Transaction[]): { summary: ImportSummary; merged: Lists } {
  const summary: ImportSummary = { added: 0, updated: 0, unchanged: 0, alsoSeen: 0, newTotal: 0 }
  const rows = new Map(state.transactions.map((t) => [t.id, t]))
  const rules = new Map(state.merchantRules.map((r) => [r.merchantKey, r]))
  const movedTo = new Map<string, string>()

  for (const t of incoming) {
    const was = rows.get(t.id)
    if (!was) {
      summary.added++
      summary.newTotal += t.amount
      rows.set(t.id, t)
      continue
    }
    const now = mergeRow(was, t)
    rows.set(t.id, now)
    if (was.amount !== now.amount || was.chargeDate !== now.chargeDate || was.category !== now.category) {
      summary.updated++
    } else {
      summary.unchanged++
      // כבר הייתה, אבל מקובץ אחר — זה מה שמונע ספירה כפולה בין מקורות
      if ((now.sightings?.length ?? 0) > (was.sightings?.length ?? 0)) summary.alsoSeen++
    }
    if (was.merchantKey === now.merchantKey) continue
    if (!movedTo.has(was.merchantKey)) movedTo.set(was.merchantKey, now.merchantKey)
    const rule = rules.get(was.merchantKey)
    if (rule && !rules.has(now.merchantKey)) rules.set(now.merchantKey, { ...rule, merchantKey: now.merchantKey })
  }

  const transactions = [...rows.values()]
  const inUse = new Set(transactions.map((t) => t.merchantKey))
  return {
    summary,
    merged: {
      transactions,
      merchantRules: rules.size > state.merchantRules.length ? [...rules.values()] : state.merchantRules,
      // הערה נשארת על השם הקצר כל עוד יש לו עסקאות
      contextNotes: moveNotes(state.contextNotes, (key) => (inUse.has(key) ? key : (movedTo.get(key) ?? key))),
    },
  }
}
