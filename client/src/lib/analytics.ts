import type { CategoryId, Necessity, Transaction } from '../types'
import { cycleMonth } from './cycle'

export interface CategoryTotal {
  category: CategoryId
  total: number
  count: number
}

export interface MerchantTotal {
  merchantKey: string
  merchant: string
  total: number
  count: number
  category: CategoryId
  necessity: Necessity
}

export interface MonthSummary {
  month: string
  total: number
  byNecessity: Record<Necessity, number>
  byCategory: CategoryTotal[]
  count: number
}

/**
 * העסקאות משויכות למחזור לפי תאריך החיוב — זה הכסף שיוצא מהחשבון בפועל.
 * גבול המחזור נקבע לפי יום ההתחלה שהוגדר, ולא בהכרח ב-1 לחודש.
 */
export function transactionMonth(t: Transaction): string {
  return cycleMonth(t.chargeDate || t.date)
}

export function availableMonths(transactions: Transaction[]): string[] {
  const set = new Set(transactions.map(transactionMonth))
  return [...set].sort().reverse()
}

/**
 * קובץ של חודש אחד מכיל גם כמה עסקאות בודדות מחודשים קודמים
 * (עסקאות חו"ל שחויבו מיידית). חודש כזה אינו מייצג הוצאה חודשית מלאה,
 * והשוואה אליו תיתן תמונה מעוותת — לכן הוא מסומן כחלקי.
 */
export function partialMonths(transactions: Transaction[]): Set<string> {
  const counts = new Map<string, number>()
  for (const t of transactions) {
    const m = transactionMonth(t)
    counts.set(m, (counts.get(m) ?? 0) + 1)
  }
  const max = Math.max(...counts.values(), 0)
  const partial = new Set<string>()
  for (const [month, count] of counts) {
    if (count < max * 0.3) partial.add(month)
  }
  return partial
}

export function summarize(transactions: Transaction[], month?: string): MonthSummary {
  const rows = month ? transactions.filter((t) => transactionMonth(t) === month) : transactions

  const byNecessity: Record<Necessity, number> = { mandatory: 0, semi: 0, optional: 0 }
  const catMap = new Map<CategoryId, CategoryTotal>()
  let total = 0

  for (const t of rows) {
    total += t.amount
    byNecessity[t.necessity] += t.amount
    const entry = catMap.get(t.category) ?? { category: t.category, total: 0, count: 0 }
    entry.total += t.amount
    entry.count++
    catMap.set(t.category, entry)
  }

  return {
    month: month ?? 'all',
    total,
    byNecessity,
    byCategory: [...catMap.values()].sort((a, b) => b.total - a.total),
    count: rows.length,
  }
}

export function monthlySeries(transactions: Transaction[]): MonthSummary[] {
  return availableMonths(transactions)
    .map((m) => summarize(transactions, m))
    .reverse()
}

export function topMerchants(transactions: Transaction[], month?: string, limit = 10): MerchantTotal[] {
  const rows = month ? transactions.filter((t) => transactionMonth(t) === month) : transactions
  const map = new Map<string, MerchantTotal>()
  for (const t of rows) {
    const entry = map.get(t.merchantKey) ?? {
      merchantKey: t.merchantKey,
      merchant: t.merchant,
      total: 0,
      count: 0,
      category: t.category,
      necessity: t.necessity,
    }
    entry.total += t.amount
    entry.count++
    map.set(t.merchantKey, entry)
  }
  return [...map.values()].sort((a, b) => b.total - a.total).slice(0, limit)
}

export interface Commitment {
  merchant: string
  category: CategoryId
  /** תשלום חודשי */
  monthly: number
  paid: number
  total: number
  remaining: number
  remainingAmount: number
  lastChargeMonth: string
}

/** התחייבויות עתידיות מעסקאות בתשלומים — כמה כסף כבר "תפוס" בחודשים הבאים */
export function openCommitments(transactions: Transaction[]): Commitment[] {
  const map = new Map<string, Commitment>()

  for (const t of transactions) {
    if (!t.installment) continue
    const key = `${t.merchantKey}|${t.installment.total}|${t.amount.toFixed(2)}`
    const existing = map.get(key)
    // נשמר רק התשלום המאוחר ביותר של אותה עסקה, ממנו נגזרת היתרה
    if (existing && existing.paid >= t.installment.current) continue
    const remaining = Math.max(0, t.installment.total - t.installment.current)
    map.set(key, {
      merchant: t.merchant,
      category: t.category,
      monthly: t.amount,
      paid: t.installment.current,
      total: t.installment.total,
      remaining,
      remainingAmount: remaining * t.amount,
      lastChargeMonth: transactionMonth(t),
    })
  }

  return [...map.values()]
    .filter((c) => c.remaining > 0)
    .sort((a, b) => b.remainingAmount - a.remainingAmount)
}
