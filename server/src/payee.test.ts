import { describe, expect, it } from 'vitest'
import * as client from '../../client/src/lib/payee'
import type { MerchantRule, Transaction } from '../../client/src/types'
import { applyPayees, groupPayees, payeeKey } from './payee.js'

/*
 * הכללים כתובים פעמיים: אצל הלקוח, שמציג את בתי העסק, וכאן, בשביל הסוכנים. הבדיקה
 * הזו היא מה ששומר עליהם זהים: היא מריצה את שניהם על אלפי צירופים של שמות מומצאים.
 */

const TOWNS = ['אלון', 'האלון', 'ברוש', 'נווה אלון']
const NAMES = [
  ...TOWNS.flatMap((t) => [`עירית ${t} מיסים`, `עיריית ${t} - ארנונה`, `עירית ${t}`, `ארנונה ${t}`, `עיריית ${t} אגף הגבייה`]),
  'בית מרקחת הדר', 'בית מרקחת הדר צפון', 'בית מרקחת הדר דרום', 'בית מרקחת הדרים', 'סלולר אחד בע"מ', 'סלולר אחד',
  'סלולר אחד עסקים', 'חברת חשמל', 'חברת החשמל לישראל בע״מ', 'Stream.com/Bill', 'STREAM COM BILL', 'משלוחי ערב 8840121',
  'משלוחי ערב 9310077', '1234567', '***', 'ועד הבית',
]
const ALIASES = [
  'ארנונה', 'הארנונה שלנו', 'סלולר', 'סלולר אחד', 'ועד הבית', 'עירית אלון ארנונה', 'ביטוח רכב 1234567', 'ביטוח רכב 7654321',
  'משלוחי ערב', 'משלוחי ערב 8840121', 'עירית האלון מי',
]

/** מחולל קבוע, כדי שכישלון יחזור על עצמו */
function dice(seed: number) {
  let x = seed
  return (n: number) => {
    x = (x * 1103515245 + 12345) % 2147483648
    return Math.floor((x / 2147483648) * n)
  }
}

function household(seed: number) {
  const roll = dice(seed)
  const pick = <T>(list: T[]) => list[roll(list.length)]
  const normalize = (name: string) => name.toLowerCase().replace(/[?*"'׳״]/g, '').replace(/\s+/g, ' ').trim()
  // הבנק חותך ב-14 תווים, וחברת האשראי לא
  const bankName = () => (roll(3) ? pick(NAMES) : pick(NAMES).slice(0, 14).trim())
  const transactions = Array.from({ length: 4 + roll(24) }, () => {
    const merchant = bankName()
    const full = roll(8) ? merchant : pick(NAMES)
    return {
      merchant,
      merchantKey: normalize(full),
      date: `2026-${String(1 + roll(12)).padStart(2, '0')}-${String(1 + roll(28)).padStart(2, '0')}`,
      category: pick(['other', 'housing', 'shopping', 'communication']),
      necessity: 'semi',
      ...(roll(6) ? {} : { manual: true }),
      ...(roll(3) ? {} : { sightings: ['cal', 'bank', 'unknown'].filter(() => roll(2)).map((format) => ({ file: format, format, importedAt: '' })) }),
    } as Transaction
  })
  const keys = [...new Set([...transactions.map((t) => t.merchantKey), normalize(bankName())])]
  const rules: MerchantRule[] = keys.filter(() => !roll(3)).map((merchantKey) => ({
    merchantKey,
    ...(roll(2) ? { alias: pick(ALIASES) } : {}),
    ...(roll(2) ? {} : { category: pick(['housing', 'shopping']) }),
    ...(roll(4) ? {} : { store: pick(keys) }),
  }))
  return { transactions, rules }
}

describe('השרת והלקוח מסכימים מי הוא מי', () => {
  it('אותו מפתח לכל שם', () => {
    const names = [...NAMES, ...ALIASES, ...NAMES.map((n) => n.slice(0, 14).trim())]
    expect(names.map(payeeKey)).toEqual(names.map(client.payeeKey))
  })

  it('אותם בתי עסק ואותן קטגוריות, ב-2,000 משקי בית מומצאים', () => {
    for (let seed = 1; seed <= 2000; seed++) {
      const { transactions, rules } = household(seed)
      const ours = applyPayees(transactions, groupPayees(transactions, rules))
      const theirs = client.applyPayees(transactions, client.groupPayees(transactions, rules))
      const seen = (list: Transaction[]) => list.map((t) => [t.merchantKey, t.category])
      expect(seen(ours), `משק בית ${seed}`).toEqual(seen(theirs))
    }
  })
})
